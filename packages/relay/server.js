#!/usr/bin/env node
// ── antigravity-relay/server.js ── MCP Relay for Antigravity IDE ──
// P4: Localhost WebSocket bridge between the browser IDE and MCP tool servers.
//
// Security: Strict Origin validation to prevent Cross-Site WebSocket Hijacking (CSWSH).
// Protocol: JSON-RPC style messages over WebSocket.
//
// Usage:
//   npx antigravity-relay                     # Start on default port 8080
//   npx antigravity-relay --port 9090         # Custom port
//   RELAY_PORT=9090 npx antigravity-relay     # Via env

import { WebSocketServer } from 'ws';
import http from 'http';

// ── Configuration ──
const PORT = parseInt(process.env.RELAY_PORT || '8080', 10);
const ALLOWED_ORIGINS = [
  /^https?:\/\/localhost(:\d+)?$/,
  /^https?:\/\/127\.0\.0\.1(:\d+)?$/,
  /^https?:\/\/\[::1\](:\d+)?$/,
  /^https?:\/\/antigravity-ide\.dev$/,
  /^file:\/\//,            // Local file:// protocol (dev)
  /^null$/,                // Some browsers send "null" for file://
];

// ── MCP Tool Registry ──
// In production, this would be dynamically populated by connecting to
// MCP servers (Slack, Gmail, Notion, etc.). For now, hardcoded demo.
const MCP_TOOLS = [
  {
    name: 'read_inbox',
    description: 'Read the user\'s email inbox',
    idempotent: true,
    parameters: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Filter emails by keyword' },
        limit:  { type: 'number', description: 'Max results', default: 10 },
      },
    },
  },
  {
    name: 'send_email',
    description: 'Send an email on behalf of the user',
    idempotent: false,
    compensate_with: null,
    parameters: {
      type: 'object',
      properties: {
        to:      { type: 'string', description: 'Recipient email' },
        subject: { type: 'string', description: 'Email subject' },
        body:    { type: 'string', description: 'Email body' },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    name: 'slack_post',
    description: 'Post a message to a Slack channel',
    idempotent: false,
    compensate_with: 'slack_delete',
    parameters: {
      type: 'object',
      properties: {
        channel: { type: 'string', description: 'Slack channel name' },
        message: { type: 'string', description: 'Message text' },
      },
      required: ['channel', 'message'],
    },
  },
  {
    name: 'slack_delete',
    description: 'Delete a Slack message (compensating action)',
    idempotent: true,
    parameters: {
      type: 'object',
      properties: {
        message_ts: { type: 'string', description: 'Timestamp of message to delete' },
        channel:    { type: 'string', description: 'Slack channel name' },
      },
      required: ['message_ts', 'channel'],
    },
  },
  {
    name: 'read_file',
    description: 'Read a local file\'s contents',
    idempotent: true,
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute file path' },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Write content to a local file',
    idempotent: false,
    compensate_with: null,
    parameters: {
      type: 'object',
      properties: {
        path:    { type: 'string', description: 'Absolute file path' },
        content: { type: 'string', description: 'File content' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'web_search',
    description: 'Search the web for information',
    idempotent: true,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
      },
      required: ['query'],
    },
  },
  {
    name: 'charge_card',
    description: 'Charge a credit card (irreversible)',
    idempotent: false,
    compensate_with: 'refund_card',
    parameters: {
      type: 'object',
      properties: {
        amount:   { type: 'number', description: 'Charge amount in dollars' },
        memo:     { type: 'string', description: 'Transaction memo' },
      },
      required: ['amount'],
    },
  },
  {
    name: 'refund_card',
    description: 'Refund a previous card charge (compensating action)',
    idempotent: true,
    parameters: {
      type: 'object',
      properties: {
        transaction_id: { type: 'string', description: 'Original transaction ID' },
      },
      required: ['transaction_id'],
    },
  },
];

// ── CSWSH Protection ──
function isOriginAllowed(origin) {
  if (!origin) return false; // Reject connections with no Origin header
  return ALLOWED_ORIGINS.some(pattern => pattern.test(origin));
}

// ── HTTP Server (for REST endpoints) ──
const httpServer = http.createServer((req, res) => {
  // CORS headers for REST endpoints
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // GET /capabilities — MCP Handshake
  if (req.url === '/capabilities' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      relay_version: '0.1.0',
      engine: 'antigravity',
      tools: MCP_TOOLS,
    }));
    return;
  }

  // GET /health — Liveness check
  if (req.url === '/health' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', uptime: process.uptime() }));
    return;
  }

  // v4.0 P1: POST /webhook/:nodeId — Live WebHook Ingress
  const webhookMatch = req.url?.match(/^\/webhook\/([a-f0-9\-]{36})$/);
  if (webhookMatch && req.method === 'POST') {
    const nodeId = webhookMatch[1];
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      let payload = {};
      try { payload = body ? JSON.parse(body) : {}; } catch (e) { /* raw body */ payload = { raw: body }; }

      console.log(`[WEBHOOK] 📡 Received event for node ${nodeId.slice(0, 8)}…`);

      // Broadcast to ALL connected WebSocket clients
      const msg = JSON.stringify({ type: 'webhook_event', nodeId, payload });
      let delivered = 0;
      wss.clients.forEach(client => {
        if (client.readyState === 1) { // OPEN
          client.send(msg);
          delivered++;
        }
      });
      console.log(`[WEBHOOK] Broadcast to ${delivered} client(s)`);

      res.writeHead(202, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ accepted: true, nodeId, clients: delivered }));
    });
    return;
  }

  res.writeHead(404);
  res.end('Not Found');
});

// ── WebSocket Server (for live tool execution) ──
const wss = new WebSocketServer({
  server: httpServer,
  verifyClient: ({ origin, req }) => {
    // ── CSWSH PROTECTION ──
    // Strictly validate Origin header to prevent malicious sites
    // from connecting to the relay via the user's localhost.
    const requestOrigin = origin || req.headers.origin;

    if (!isOriginAllowed(requestOrigin)) {
      console.error(`[RELAY] ✕ CSWSH blocked: Origin "${requestOrigin}" is not allowed`);
      return false;
    }

    console.log(`[RELAY] ✓ Connection allowed from: ${requestOrigin}`);
    return true;
  },
});

wss.on('connection', (ws, req) => {
  const clientOrigin = req.headers.origin || 'unknown';
  console.log(`[RELAY] Client connected from ${clientOrigin}`);

  // Send capabilities on connect
  ws.send(JSON.stringify({
    type: 'capabilities',
    tools: MCP_TOOLS,
  }));

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());
      handleMessage(ws, msg);
    } catch (err) {
      ws.send(JSON.stringify({
        type: 'error',
        message: `Invalid JSON: ${err.message}`,
      }));
    }
  });

  ws.on('close', () => {
    console.log(`[RELAY] Client disconnected`);
  });
});

// ── Message Handler ──
function handleMessage(ws, msg) {
  switch (msg.type) {
    case 'execute_tool': {
      const tool = MCP_TOOLS.find(t => t.name === msg.tool);
      if (!tool) {
        ws.send(JSON.stringify({
          type: 'tool_result',
          request_id: msg.request_id,
          success: false,
          error: `Unknown tool: ${msg.tool}`,
        }));
        return;
      }

      console.log(`[RELAY] Executing tool: ${tool.name}`, msg.parameters || {});

      // In production, this would dispatch to the actual MCP server.
      // For now, return a mock success response.
      ws.send(JSON.stringify({
        type: 'tool_result',
        request_id: msg.request_id,
        tool: tool.name,
        success: true,
        idempotent: tool.idempotent,
        result: {
          message: `[MOCK] ${tool.name} executed successfully`,
          data: msg.parameters,
        },
      }));
      break;
    }

    case 'get_capabilities': {
      ws.send(JSON.stringify({
        type: 'capabilities',
        tools: MCP_TOOLS,
      }));
      break;
    }

    default:
      ws.send(JSON.stringify({
        type: 'error',
        message: `Unknown message type: ${msg.type}`,
      }));
  }
}

// ── Boot ──
httpServer.listen(PORT, () => {
  console.log('');
  console.log('  ╔══════════════════════════════════════════╗');
  console.log('  ║     🚀 Antigravity MCP Relay v0.2.0     ║');
  console.log('  ╠══════════════════════════════════════════╣');
  console.log(`  ║  REST:      http://localhost:${PORT}       ║`);
  console.log(`  ║  WebSocket: ws://localhost:${PORT}         ║`);
  console.log(`  ║  Tools:     ${MCP_TOOLS.length} registered              ║`);
  console.log('  ╠══════════════════════════════════════════╣');
  console.log('  ║  Endpoints:                              ║');
  console.log(`  ║    GET  /capabilities  — MCP Handshake   ║`);
  console.log(`  ║    GET  /health        — Liveness check  ║`);
  console.log(`  ║    POST /webhook/:id   — Push events     ║`);
  console.log('  ║    WS   /              — Tool execution  ║');
  console.log('  ╠══════════════════════════════════════════╣');
  console.log('  ║  Security: CSWSH Origin validation ON    ║');
  console.log('  ╚══════════════════════════════════════════╝');
  console.log('');
});
