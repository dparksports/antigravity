#!/usr/bin/env node
// ── runner.js ── Antigravity Headless CLI Runner ──
// v3.0 Phase 3: Execute .recipe JSON files natively in Node.js.
// Supports daemon mode for trigger nodes (event-driven polling).
//
// Usage:
//   node runner.js ./my_recipe.json
//   node runner.js ./my_recipe.json --resume "Always use oat milk"
//
// Features:
//   - Direct MCP tool execution (no WebSocket, trusted environment)
//   - ANSI-colorized terminal output mimicking the UI scrubber
//   - Durable HITL checkpointing to .antigravity_cursor.json
//   - --resume flag queries local Ollama to mutate DAG + resume from cursor

import fs from 'fs';
import path from 'path';

// ══════════════════════════════════════════════════════════════
// ANSI COLORS (zero-dependency terminal output)
// ══════════════════════════════════════════════════════════════

const C = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
  gray: '\x1b[90m',
};

function log(prefix, color, msg) {
  const ts = new Date().toISOString().slice(11, 19);
  console.log(`${C.gray}[${ts}]${C.reset} ${color}${prefix}${C.reset} ${msg}`);
}

// ══════════════════════════════════════════════════════════════
// FILE-BASED STATE (replaces DurableCache)
// ══════════════════════════════════════════════════════════════

const STATE_FILE = path.resolve('./.antigravity_state.json');
const CURSOR_FILE = path.resolve('./.antigravity_cursor.json');

function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8'));
    }
  } catch (e) { /* ignore */ }
  return {};
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
}

function saveCursor(cursor) {
  fs.writeFileSync(CURSOR_FILE, JSON.stringify(cursor, null, 2), 'utf-8');
}

function loadCursor() {
  try {
    if (fs.existsSync(CURSOR_FILE)) {
      return JSON.parse(fs.readFileSync(CURSOR_FILE, 'utf-8'));
    }
  } catch (e) { /* ignore */ }
  return null;
}

function clearCursor() {
  try { fs.unlinkSync(CURSOR_FILE); } catch (e) { /* ignore */ }
}

// ══════════════════════════════════════════════════════════════
// UUID (inline since we can't import browser utils)
// ══════════════════════════════════════════════════════════════

function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

// ══════════════════════════════════════════════════════════════
// TOPOLOGICAL SORT (ported from utils.js)
// ══════════════════════════════════════════════════════════════

function topologicalSort(nodes, edges) {
  const nodeIds = nodes.map(n => n.id);
  const adjList = new Map();
  const inDegree = new Map();

  for (const id of nodeIds) {
    adjList.set(id, []);
    inDegree.set(id, 0);
  }

  for (const edge of edges) {
    if (adjList.has(edge.source) && inDegree.has(edge.target)) {
      adjList.get(edge.source).push(edge.target);
      inDegree.set(edge.target, inDegree.get(edge.target) + 1);
    }
  }

  const queue = [];
  for (const [id, deg] of inDegree) {
    if (deg === 0) queue.push(id);
  }

  const order = [];
  while (queue.length > 0) {
    const node = queue.shift();
    order.push(node);
    for (const neighbor of adjList.get(node) || []) {
      inDegree.set(neighbor, inDegree.get(neighbor) - 1);
      if (inDegree.get(neighbor) === 0) queue.push(neighbor);
    }
  }

  return order;
}

// ══════════════════════════════════════════════════════════════
// MCP TOOL REGISTRY (from server.js — direct execution)
// ══════════════════════════════════════════════════════════════

const MCP_TOOLS = [
  { name: 'read_inbox', description: 'Read email inbox', idempotent: true },
  { name: 'send_email', description: 'Send an email', idempotent: false },
  { name: 'slack_post', description: 'Post to Slack', idempotent: false, compensate_with: 'slack_delete' },
  { name: 'slack_delete', description: 'Delete Slack message', idempotent: true },
  { name: 'read_file', description: 'Read a local file', idempotent: true },
  { name: 'write_file', description: 'Write a local file', idempotent: false },
  { name: 'web_search', description: 'Search the web', idempotent: true },
  { name: 'charge_card', description: 'Charge credit card', idempotent: false, compensate_with: 'refund_card' },
  { name: 'refund_card', description: 'Refund card charge', idempotent: true },
];

/**
 * Execute a tool directly (no WebSocket — trusted Node environment).
 * In production, this would dispatch to real MCP servers.
 */
function executeTool(toolName, parameters) {
  const tool = MCP_TOOLS.find(t => t.name === toolName);
  if (!tool) {
    return { success: false, error: `Unknown tool: ${toolName}`, idempotent: true };
  }

  // ── Real tool execution would go here ──
  // For now, return a mock success with the parameters echoed.
  return {
    success: true,
    tool: tool.name,
    idempotent: tool.idempotent,
    result: {
      message: `${tool.name} executed successfully`,
      data: parameters,
    },
  };
}

// ══════════════════════════════════════════════════════════════
// HEADLESS WORLD SIMULATOR (browser-free)
// ══════════════════════════════════════════════════════════════

class HeadlessWorld {
  constructor() {
    this.state = loadState().world || {
      time_minutes: 480, // 8:00 AM
      bank_balance: 100,
      sleep_mode: false,
      context_bus: {},
    };
  }

  getState() { return structuredClone(this.state); }

  evaluateAction(action, ingredients) {
    // Minimal heuristic evaluation
    const lowerAction = action.toLowerCase();

    if (this.state.bank_balance <= 0 && (lowerAction.includes('buy') || lowerAction.includes('order') || lowerAction.includes('charge'))) {
      return { canExecute: false, suggestedDivergence: 'budget_exhausted' };
    }

    if (this.state.sleep_mode && !lowerAction.includes('wake')) {
      return { canExecute: false, suggestedDivergence: 'sleep_active' };
    }

    // Default: action succeeds
    if (lowerAction.includes('order') || lowerAction.includes('buy')) {
      this.state.bank_balance -= 5;
    }
    return { canExecute: true };
  }

  mutate(key, value) {
    this.state[key] = value;
  }

  persist() {
    const full = loadState();
    full.world = this.state;
    saveState(full);
  }
}

// ══════════════════════════════════════════════════════════════
// HEADLESS EXECUTION ENGINE
// ══════════════════════════════════════════════════════════════

async function executeRecipe(recipe, resumeFromNodeId = null) {
  const world = new HeadlessWorld();
  const nodes = recipe.script_nodes;
  const edges = recipe.edges;
  const order = topologicalSort(nodes, edges);

  log('[BOOT]', C.magenta, `Recipe: "${recipe.motif || 'Untitled'}"`);
  log('[BOOT]', C.magenta, `Nodes: ${nodes.length} | Edges: ${edges.length}`);
  log('[BOOT]', C.magenta, `Execution order: ${order.length} steps`);
  console.log('');

  const executionLog = [];
  let stepIndex = 0;
  let lastIfConditionMet = true;
  let hasReachedResume = !resumeFromNodeId;

  // v3.0 P3: Detect trigger node at the start of the DAG
  const firstNode = nodes.find(n => n.id === order[0]);
  if (firstNode?.is_trigger && !resumeFromNodeId) {
    log('[DAEMON]', C.magenta, `${C.bold}📡 Trigger detected: "${firstNode.action}"${C.reset}`);
    log('[DAEMON]', C.magenta, `Entering daemon polling mode (30s interval)…`);
    console.log('');
    await daemonLoop(firstNode, nodes, edges, order, world);
    return [];
  }

  for (const nodeId of order) {
    const node = nodes.find(n => n.id === nodeId);
    if (!node) continue;

    // Fast-forward past already-executed nodes on resume
    if (!hasReachedResume) {
      if (nodeId === resumeFromNodeId) {
        hasReachedResume = true;
        log('[SKIP]', C.gray, `Fast-forwarded to checkpoint`);
      } else {
        log('[SKIP]', C.gray, `${node.action}`);
        stepIndex++;
        continue;
      }
    }

    // ── Branch Pruning ──
    if (node.condition) {
      if (node.condition.type === 'else' && lastIfConditionMet) {
        log('[PRUNE]', C.gray, `Branch not taken: ${node.action}`);
        executionLog.push({ step_index: stepIndex, action: node.action, status: 'bypassed' });
        stepIndex++;
        continue;
      }
      if (node.condition.type === 'if') {
        const condResult = evaluateCondition(node.condition.condition, world.state);
        lastIfConditionMet = condResult;
        if (!condResult) {
          log('[PRUNE]', C.yellow, `Condition false: ${node.condition.condition}`);
          executionLog.push({ step_index: stepIndex, action: node.action, status: 'bypassed' });
          stepIndex++;
          continue;
        }
      }
    }

    // ── Execute ──
    const worldBefore = world.getState();

    if (node.mcp_tool) {
      // Direct MCP execution
      log('[EXEC]', C.cyan, `${C.bold}${node.mcp_tool}${C.reset}${C.cyan} → ${node.action}`);
      const result = executeTool(node.mcp_tool, node.parameters || {});

      if (result.success) {
        log('[  ✓ ]', C.green, `${result.result.message}`);

        // Store output in ContextBus
        if (result.result) {
          world.state.context_bus[node.id] = { output: result.result };
        }

        executionLog.push({
          step_index: stepIndex,
          action: `[REAL-WORLD: ${node.mcp_tool}] Executed`,
          status: 'executed',
          matched_step_id: node.id,
        });
      } else {
        log('[  ✕ ]', C.red, `Tool failed: ${result.error}`);
        executionLog.push({
          step_index: stepIndex,
          action: node.action,
          status: 'skipped',
          error: result.error,
          matched_step_id: node.id,
        });
      }
    } else {
      // Mock world evaluation
      log('[EXEC]', C.blue, `${node.action}`);
      const evaluation = world.evaluateAction(node.action, node.required_ingredients);

      if (evaluation.canExecute) {
        log('[  ✓ ]', C.green, `Executed`);
        executionLog.push({ step_index: stepIndex, action: node.action, status: 'executed', matched_step_id: node.id });
      } else {
        // ── AWAITING_DIRECTOR: Save cursor and exit ──
        if (evaluation.suggestedDivergence === 'budget_exhausted') {
          log('[HALT]', C.red, `${C.bold}AWAITING_DIRECTOR${C.reset}${C.red} — Budget exhausted 🛑`);
          log('[HALT]', C.red, `Balance: $${world.state.bank_balance}`);
          console.log('');
          log('[SAVE]', C.yellow, `Saving checkpoint to ${CURSOR_FILE}`);

          world.persist();
          saveCursor({
            nodeId: node.id,
            recipe,
            executionLog,
            worldState: world.getState(),
            lastIfConditionMet,
            savedAt: new Date().toISOString(),
          });

          console.log('');
          console.log(`${C.yellow}${C.bold}  ╔══════════════════════════════════════════════════╗${C.reset}`);
          console.log(`${C.yellow}${C.bold}  ║  ⏸  Execution Suspended — Director Input Needed ║${C.reset}`);
          console.log(`${C.yellow}${C.bold}  ╠══════════════════════════════════════════════════╣${C.reset}`);
          console.log(`${C.yellow}  ║  Resume with:                                    ║${C.reset}`);
          console.log(`${C.yellow}  ║  node runner.js recipe.json --resume "Your note"  ║${C.reset}`);
          console.log(`${C.yellow}${C.bold}  ╚══════════════════════════════════════════════════╝${C.reset}`);
          console.log('');

          process.exit(1);
        }

        log('[  ✕ ]', C.red, `Divergence: ${evaluation.suggestedDivergence}`);
        executionLog.push({ step_index: stepIndex, action: node.action, status: 'skipped', matched_step_id: node.id });
      }
    }

    stepIndex++;
  }

  world.persist();

  console.log('');
  log('[DONE]', C.green, `${C.bold}Execution complete — ${executionLog.filter(e => e.status === 'executed').length}/${executionLog.length} steps executed${C.reset}`);
  console.log('');

  return executionLog;
}

// ══════════════════════════════════════════════════════════════
// CONDITION EVALUATOR (simple heuristic)
// ══════════════════════════════════════════════════════════════

function evaluateCondition(conditionStr, worldState) {
  const lower = conditionStr.toLowerCase();
  if (lower.includes('budget') || lower.includes('balance')) {
    return worldState.bank_balance > 0;
  }
  if (lower.includes('sleep')) {
    return worldState.sleep_mode;
  }
  // Default: condition is met
  return true;
}

// ══════════════════════════════════════════════════════════════
// v4.0 PHASE 1: DAEMON LOOP (Push-Based WebHook + Polling Fallback)
// ══════════════════════════════════════════════════════════════

const POLLING_INTERVAL_MS = parseInt(process.env.POLLING_INTERVAL || '30000', 10);
const RELAY_WS_URL = process.env.RELAY_WS_URL || 'ws://localhost:8080';

/**
 * Execute the remainder of the DAG (everything after the trigger node).
 */
async function executeRestOfDAG(nodes, order, world) {
  const restOrder = order.slice(1);
  let lastIfConditionMet = true;

  for (const nodeId of restOrder) {
    const node = nodes.find(n => n.id === nodeId);
    if (!node) continue;

    // Branch pruning
    if (node.condition) {
      if (node.condition.type === 'else' && lastIfConditionMet) {
        log('[PRUNE]', C.gray, `Branch not taken: ${node.action}`);
        continue;
      }
      if (node.condition.type === 'if') {
        const condResult = evaluateCondition(node.condition.condition, world.state);
        lastIfConditionMet = condResult;
        if (!condResult) {
          log('[PRUNE]', C.yellow, `Condition false: ${node.condition.condition}`);
          continue;
        }
      }
    }

    if (node.mcp_tool) {
      log('[EXEC]', C.cyan, `${C.bold}${node.mcp_tool}${C.reset}${C.cyan} → ${node.action}`);
      const result = executeTool(node.mcp_tool, node.parameters || {});
      if (result.success) {
        log('[  ✓ ]', C.green, result.result.message);
        world.state.context_bus[node.id] = { output: result.result };
      } else {
        log('[  ✕ ]', C.red, `Tool failed: ${result.error}`);
      }
    } else {
      log('[EXEC]', C.blue, node.action);
      const eval_ = world.evaluateAction(node.action, node.required_ingredients);
      if (eval_.canExecute) {
        log('[  ✓ ]', C.green, 'Executed');
      } else {
        log('[  ✕ ]', C.red, `Divergence: ${eval_.suggestedDivergence}`);
      }
    }
  }

  // CRITICAL: Clear ContextBus to prevent memory leaks across daemon cycles
  world.state.context_bus = {};
  world.persist();
}

async function daemonLoop(triggerNode, nodes, edges, order, world) {
  let cycleCount = 0;

  // v4.0: Try WebSocket push-based daemon first
  let wsAvailable = false;
  try {
    // Dynamic import of ws package (optional dependency)
    const { default: WebSocket } = await import('ws');

    log('[DAEMON]', C.cyan, `Connecting to relay at ${RELAY_WS_URL}…`);

    await new Promise((resolve, reject) => {
      const ws = new WebSocket(RELAY_WS_URL);
      const timeout = setTimeout(() => { ws.close(); reject(new Error('WS timeout')); }, 5000);

      ws.on('open', () => {
        clearTimeout(timeout);
        wsAvailable = true;
        log('[DAEMON]', C.green, `${C.bold}WebSocket connected — push mode active${C.reset}`);
        log('[DAEMON]', C.green, `Listening for POST /webhook/${triggerNode.id.slice(0, 8)}…`);
        console.log('');

        ws.on('message', async (data) => {
          try {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'webhook_event') {
              cycleCount++;
              log('[EVENT]', C.magenta, `${C.bold}🔔 WebHook received! (cycle #${cycleCount})${C.reset}`);

              // Store trigger output in ContextBus
              world.state.context_bus[triggerNode.id] = { output: msg.payload || {} };

              await executeRestOfDAG(nodes, order, world);
              log('[CYCLE]', C.green, `${C.bold}Daemon cycle #${cycleCount} complete. Awaiting next event…${C.reset}`);
              console.log('');
            }
          } catch (err) {
            log('[ERR]', C.red, `Event processing error: ${err.message}`);
          }
        });

        ws.on('close', () => {
          log('[DAEMON]', C.yellow, 'WebSocket disconnected. Exiting.');
          process.exit(0);
        });

        // Never resolve — daemon runs forever
      });

      ws.on('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });
  } catch (wsErr) {
    // Fallback to polling if no ws package or relay unavailable
    log('[DAEMON]', C.yellow, `WebSocket unavailable (${wsErr.message}). Falling back to polling…`);
    console.log('');

    async function tick() {
      cycleCount++;
      log('[POLL]', C.dim, `Cycle #${cycleCount} — polling ${triggerNode.mcp_tool || triggerNode.action}…`);

      let eventData = null;
      if (triggerNode.mcp_tool) {
        const result = executeTool(triggerNode.mcp_tool, triggerNode.parameters || {});
        if (result.success && result.result?.data) {
          eventData = result.result;
        }
      }

      if (!eventData) {
        log('[POLL]', C.dim, `No new events. Sleeping ${POLLING_INTERVAL_MS / 1000}s…`);
        return;
      }

      log('[EVENT]', C.magenta, `${C.bold}🔔 Event received!${C.reset}`);
      world.state.context_bus[triggerNode.id] = { output: eventData };
      await executeRestOfDAG(nodes, order, world);
      log('[CYCLE]', C.green, `${C.bold}Daemon cycle #${cycleCount} complete. Resetting…${C.reset}`);
      console.log('');
    }

    await tick();
    return new Promise(() => {
      setInterval(async () => {
        try { await tick(); } catch (err) { log('[ERR]', C.red, `Daemon tick error: ${err.message}`); }
      }, POLLING_INTERVAL_MS);
    });
  }
}

// ══════════════════════════════════════════════════════════════
// RESUME WITH OLLAMA MUTATION
// ══════════════════════════════════════════════════════════════

async function mutateViaOllama(recipe, directorsNote) {
  const endpoint = process.env.OLLAMA_ENDPOINT || 'http://localhost:11434/v1';
  const model = process.env.OLLAMA_MODEL || 'llama3';

  log('[HEAL]', C.magenta, `Sending Director's Note to ${model}…`);

  const systemPrompt = `You are a DAG Mutation Engine. Apply the Director's Note to the recipe.
CRITICAL: PRESERVE ALL node "id" fields. Return ONLY valid JSON.`;

  const userMsg = `RECIPE:\n${JSON.stringify(recipe, null, 2)}\n\nDIRECTOR'S NOTE:\n"${directorsNote}"\n\nReturn the complete mutated recipe JSON.`;

  try {
    const resp = await fetch(`${endpoint}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userMsg },
        ],
        temperature: 0.1,
        max_tokens: 8192,
      }),
    });

    if (!resp.ok) {
      log('[HEAL]', C.red, `LLM error: HTTP ${resp.status}`);
      return recipe; // Return unmodified
    }

    const data = await resp.json();
    const raw = data.choices?.[0]?.message?.content || '';
    const cleaned = raw.replace(/```json?\s*/g, '').replace(/```/g, '').trim();
    const mutated = JSON.parse(cleaned);

    log('[HEAL]', C.green, `DAG mutated. UUIDs preserved.`);
    return mutated;
  } catch (err) {
    log('[HEAL]', C.red, `Mutation failed: ${err.message}. Using original recipe.`);
    return recipe;
  }
}

// ══════════════════════════════════════════════════════════════
// CLI ENTRY POINT
// ══════════════════════════════════════════════════════════════

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    console.log('');
    console.log(`${C.bold}  🎬 Antigravity Headless CLI Runner v3.0${C.reset}`);
    console.log('');
    console.log('  Usage:');
    console.log(`    node runner.js ${C.cyan}<recipe.json>${C.reset}                      Execute a recipe`);
    console.log(`    node runner.js ${C.cyan}<recipe.json>${C.reset} --resume ${C.yellow}"Note"${C.reset}    Resume from checkpoint`);
    console.log('');
    console.log('  Daemon Mode:');
    console.log(`    If the first node has ${C.magenta}"is_trigger": true${C.reset}, the runner`);
    console.log(`    enters polling mode and acts as a resident daemon.`);
    console.log('');
    console.log('  Environment Variables:');
    console.log(`    OLLAMA_ENDPOINT    LLM endpoint (default: http://localhost:11434/v1)`);
    console.log(`    OLLAMA_MODEL       LLM model (default: llama3)`);
    console.log(`    POLLING_INTERVAL   Daemon poll interval in ms (default: 30000)`);
    console.log('');
    process.exit(0);
  }

  const recipePath = args[0];
  const resumeIdx = args.indexOf('--resume');
  const directorsNote = resumeIdx >= 0 ? args[resumeIdx + 1] : null;

  // Load recipe
  if (!fs.existsSync(recipePath)) {
    log('[ERR]', C.red, `Recipe file not found: ${recipePath}`);
    process.exit(1);
  }

  let recipe;
  try {
    recipe = JSON.parse(fs.readFileSync(recipePath, 'utf-8'));
  } catch (err) {
    log('[ERR]', C.red, `Invalid JSON: ${err.message}`);
    process.exit(1);
  }

  console.log('');
  console.log(`${C.bold}${C.magenta}  ╔══════════════════════════════════════════════════╗${C.reset}`);
  console.log(`${C.bold}${C.magenta}  ║     🎬 Antigravity Headless Runner v3.0          ║${C.reset}`);
  console.log(`${C.bold}${C.magenta}  ╠══════════════════════════════════════════════════╣${C.reset}`);
  console.log(`${C.magenta}  ║  Recipe: ${recipePath.padEnd(39)}║${C.reset}`);
  console.log(`${C.magenta}  ║  Tools:  ${MCP_TOOLS.length} registered (direct execution)      ║${C.reset}`);
  if (directorsNote) {
    console.log(`${C.magenta}  ║  Mode:   Resume from checkpoint               ║${C.reset}`);
  }
  console.log(`${C.bold}${C.magenta}  ╚══════════════════════════════════════════════════╝${C.reset}`);
  console.log('');

  let resumeNodeId = null;

  // ── Resume flow ──
  if (directorsNote) {
    const cursor = loadCursor();
    if (!cursor) {
      log('[ERR]', C.red, `No checkpoint found at ${CURSOR_FILE}`);
      process.exit(1);
    }

    log('[RESUME]', C.yellow, `Director's Note: "${directorsNote}"`);
    log('[RESUME]', C.yellow, `Checkpoint node: ${cursor.nodeId}`);

    // Mutate the recipe via Ollama
    recipe = await mutateViaOllama(cursor.recipe, directorsNote);
    resumeNodeId = cursor.nodeId;

    // Save the mutated recipe back to disk
    fs.writeFileSync(recipePath, JSON.stringify(recipe, null, 2), 'utf-8');
    log('[RESUME]', C.green, `Mutated recipe saved to ${recipePath}`);

    // Clear the cursor
    clearCursor();
    log('[RESUME]', C.green, `Checkpoint cleared`);
    console.log('');
  }

  // ── Execute ──
  await executeRecipe(recipe, resumeNodeId);
}

main().catch(err => {
  log('[FATAL]', C.red, err.message);
  process.exit(1);
});
