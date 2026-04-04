// ── app.js ── Main Controller — Finite State Machine Router ──
// Orchestrates all 5 stages of the Storyboard Engine.
// Manages view transitions between Studio, Theater, Control Room, and Director's Cut.

import { NarrativeEditor } from './editor.js';
import { DAGRenderer } from './renderer.js';
import { CompanionVoice } from './speech-synth.js';
import { WorldSimulator } from './world-simulator.js';
import { Ledger } from './ledger.js';
import { Chronicler } from './chronicler.js';
import { DualTrackScrubber } from './scrubber.js';
import { Interrogator } from './interrogator.js';
import { ContinuityEditor } from './continuity.js';
import { downloadLangGraphScript } from './export-langgraph.js';
import * as Forecaster from './forecaster.js';
import {
  uuid, showToast, downloadFile, copyToClipboard, deepClone, escapeHtml,
  initDurableCache
} from './utils.js';

// v5.0 P3: Collaborative Multiplayer via Yjs CRDTs
import * as Y from 'https://esm.sh/yjs@13.6.1';
import { WebrtcProvider } from 'https://esm.sh/y-webrtc@10.3.0?deps=yjs@13.6.1';

let ydoc, yprovider, yState, yAwareness;

// ══════════════════════════════════════════════════════════════
// FSM VIEW MODES
// ══════════════════════════════════════════════════════════════

const MODES = {
  BOOTING: 'mode-booting',         // v1.2: DurableCache loading phase
  STUDIO: 'mode-studio',           // Stage 1: 3-panel layout
  THEATER: 'mode-theater',         // Stage 2: Cinematic trailer overlay
  CONTROL_ROOM: 'mode-control',    // Stage 3: Scrubber bottom drawer
  DIRECTORS_CUT: 'mode-cut',       // Stage 5: Retroactive diff overlay
  MULTIVERSE: 'mode-multiverse',   // P5: Timeline branch tree view
  DEBUGGER: 'mode-debugger',       // v2.0: Visual Breakpoint introspection
};

// ══════════════════════════════════════════════════════════════
// APPLICATION STATE
// ══════════════════════════════════════════════════════════════

let currentMode = MODES.STUDIO;
let currentStage = 1;
let currentRecipe = null;
let originalRecipe = null; // Before mutations

// Module instances
let editor, renderer, voice, world, ledger, chronicler, scrubber, interrogator, continuity;
let worker;

// v5.0 P3: Expose refreshBranchSelector for remote Ledger updates
window._refreshBranchSelector = null;

// ══════════════════════════════════════════════════════════════
// INITIALIZATION
// ══════════════════════════════════════════════════════════════

document.addEventListener('DOMContentLoaded', async () => {
  // ── v1.2 BOOT PHASE: Load DurableCache before anything else ──
  const bootOverlay = document.getElementById('boot-overlay');
  const bootBar = document.getElementById('boot-progress-bar');
  const bootStatus = document.getElementById('boot-status');

  try {
    bootStatus.textContent = 'Loading persistent state from IndexedDB…';
    bootBar.style.width = '20%';
    await initDurableCache();

    bootStatus.textContent = 'Initializing modules…';
    bootBar.style.width = '50%';
    await initModules();

    bootStatus.textContent = 'Wiring event handlers…';
    bootBar.style.width = '80%';
  } catch (e) {
    console.error('Boot failed:', e);
    bootStatus.textContent = 'Boot error — falling back to defaults';
    await initModules();
  }

  // Boot complete — fade out overlay
  bootBar.style.width = '100%';
  bootStatus.textContent = 'Ready.';
  await new Promise(r => setTimeout(r, 400)); // Let animation finish
  bootOverlay.classList.remove('active');

  // Engine Bay boot sequence
  setupEngineBay();

  // v5.0 P3: Initialize Network Swarm AFTER modules are ready
  initMultiplayer();
  ledger.setYDoc(ydoc);
  window._refreshBranchSelector = refreshBranchSelector;

  // Restore previous session from DurableCache, or load demo
  if (ledger.snapshotCount > 0) {
    const lastSession = ledger.getSnapshot(ledger.currentIndex);
    if (lastSession && lastSession.recipe) {
      currentRecipe = lastSession.recipe;
      renderer.render(currentRecipe);
      updateInspector(currentRecipe);
      editor.setText(rebuildNarrativeText(currentRecipe));
      document.getElementById('btn-preview').disabled = false;
      updateUndoRedoButtons();
      updateHUD('> Previous session restored from DurableCache.');
    } else {
      loadDemoNarrative();
    }
  } else {
    loadDemoNarrative();
  }

  // v1.2 P2: Check for suspended execution (HITL checkpoint)
  const suspendedCursor = ledger.loadExecutionCursor();
  if (suspendedCursor) {
    showToast('⏸ Suspended execution detected — resuming checkpoint', 'warning', 5000);
    updateHUD('> Durable checkpoint detected. Restoring execution context…');

    // Restore world state from the checkpoint
    const savedState = suspendedCursor.worldState;
    if (savedState) {
      for (const [key, value] of Object.entries(savedState)) {
        world.mutate(key, value, 'checkpoint_restore');
      }
    }

    // Restore the recipe and render the DAG
    if (suspendedCursor.recipe) {
      currentRecipe = suspendedCursor.recipe;
      renderer.render(currentRecipe);
      updateInspector(currentRecipe);
      editor.setText(rebuildNarrativeText(currentRecipe));
    }

    // Open Interrogator with the divergence context
    setTimeout(() => {
      const node = currentRecipe?.script_nodes?.find(n => n.id === suspendedCursor.nodeId);
      const evt = suspendedCursor.divergenceEvent;
      if (node && evt) {
        chronicler._onAwaitingDirector?.(node, evt);
      }
    }, 1000);
  }

  // Setup event listeners
  setupTopBarEvents();
  setupCanvasEvents();
  setupInspectorEvents();
  setupDragAndDrop();
  setupKeyboardManager();
  setupDebuggerEvents(); // v2.0: Visual Breakpoints
});

async function initModules() {
  // Editor (CodeMirror or fallback)
  editor = new NarrativeEditor(
    document.getElementById('narrative-editor'),
    {
      micBtn: document.getElementById('btn-mic'),
      statusDot: document.querySelector('#parse-status .dot'),
      statusText: document.getElementById('parse-status-text'),
      wordCountEl: document.getElementById('word-count'),
      onInput: (text) => requestParse(text),
    }
  );
  await editor.init();

  // DAG Renderer (Cytoscape.js)
  renderer = new DAGRenderer(
    document.getElementById('cy-container'),
    {
      onNodeHover: handleNodeHover,
      onNodeClick: handleNodeClick,
      onAssumptionDblClick: handleAssumptionDblClick,
      onNodeAltClick: handleNodeAltClick, // v2.0: Breakpoint toggle
    }
  );
  renderer.init();

  // Companion Voice
  voice = new CompanionVoice();

  // World Simulator
  world = new WorldSimulator();

  // Trap 20 fix: Sync ContextBus to network on every world mutation
  world.onChange(state => {
    if (yState && state.context_bus) {
      const local = JSON.stringify(state.context_bus);
      const remote = JSON.stringify(yState.get('context_bus'));
      if (local !== remote) {
        yState.set('context_bus', deepClone(state.context_bus));
      }
    }
  });

  // Ledger
  ledger = new Ledger();

  // Chronicler
  chronicler = new Chronicler(world, ledger);

  // Heartbeat: pulse the executing node on the canvas
  chronicler.onStepStart((node, stepIndex) => {
    renderer.setExecuting(node.id);
    updateHUD(`> Executing step ${stepIndex + 1}: ${node.action}`);
    // Update execution progress
    const total = currentRecipe?.script_nodes?.length || 1;
    updateExecutionProgress(stepIndex + 1, total);
  });

  chronicler.onStepComplete((node, evt, stepIndex) => {
    if (evt.divergence_flag) {
      // Flash the node red briefly before moving on
      renderer.setExecuting(null);
    } else {
      renderer.setExecuting(null);
    }
  });

  chronicler.onDivergence((node, evt) => {
    showToast(`⚠ Divergence: ${node.action}`, 'warning', 4000);
    // Flash toast with causal defense
    if (evt.causal_defense) {
      setTimeout(() => showToast(evt.causal_defense, 'error', 5000), 500);
    }
  });

  chronicler.onComplete((log) => {
    renderer.setExecuting(null);
    hideExecutionProgress();
    updateHUD('> Execution complete. Opening Scrubber…');
    showToast('Execution complete — review the timeline', 'success');
    // Short delay before showing scrubber so user sees the final state
    setTimeout(() => renderScrubber(log), 800);
  });

  // P2: HITL Checkpoint — execution suspended, awaiting Director input
  chronicler.onAwaitingDirector((node, evt) => {
    renderer.setExecuting(null);
    hideExecutionProgress();

    // Show persistent amber notification
    showToast('⏸ Execution paused — Director input required', 'warning', 0);
    updateHUD(`> AWAITING DIRECTOR: ${node.action}`);
    updateStage(4); // Jump to Interrogator stage

    // Pre-populate and open the Interrogator
    const defenseEl = document.getElementById('interrogator-defense');
    if (defenseEl) {
      defenseEl.innerHTML = `
        <div style="background: var(--bg-elevated); padding: 16px; border-radius: 8px; margin-bottom: 12px; border-left: 3px solid #f59e0b;">
          <div style="font-weight: 600; color: #f59e0b; margin-bottom: 8px;">⏸ Execution Suspended</div>
          <div style="font-size: 0.9rem; color: var(--text-trailer); margin-bottom: 8px;">
            <strong>Blocked Step:</strong> ${escapeHtml(node.action)}
          </div>
          <div style="font-size: 0.85rem; color: var(--text-muted);">
            ${escapeHtml(evt.causal_defense || 'A hard constraint was hit. Provide a Director\'s Note to unblock.')}
          </div>
          <div style="font-size: 0.75rem; color: var(--text-dimmed); margin-top: 8px;">
            This checkpoint is durable — you can close the browser and return later.
          </div>
        </div>
      `;
    }

    // Store context for the resume handler
    window._awaitingDirectorContext = { node, evt };

    // Open the Interrogator modal
    document.getElementById('interrogator-modal')?.classList.add('active');
  });

  // v2.0: Visual Breakpoint — execution paused before node
  chronicler.onAwaitingDebug((node, contextBus) => {
    renderer.setExecuting(node.id);
    updateHUD(`> 🛑 BREAKPOINT: ${node.action}`);
    showToast('🛑 Breakpoint hit — Debugger open', 'warning', 0);

    // Open the Debugger Panel
    const panel = document.getElementById('debugger-panel');
    const actionEl = document.getElementById('debugger-node-action');
    const idEl = document.getElementById('debugger-node-id');
    const jsonEl = document.getElementById('debugger-json');
    const errorEl = document.getElementById('debugger-error');

    if (actionEl) actionEl.textContent = node.action;
    if (idEl) idEl.textContent = `UUID: ${node.id}`;
    if (jsonEl) jsonEl.value = JSON.stringify(contextBus || {}, null, 2);
    if (errorEl) errorEl.textContent = '';

    panel?.classList.add('open');
    setMode(MODES.DEBUGGER);
  });

  // v2.0 P3: Autonomous Healing — LLM attempts auto-correction before Director intervention
  chronicler.onAwaitingAutonomy((node, error, contextBus) => {
    updateHUD(`> 🤖 Attempting Autonomous Heal: ${node.action}`);
    showToast('🤖 Auto-healing tool failure…', 'info', 3000);
    worker.postMessage({
      type: 'auto_heal',
      node: { id: node.id, action: node.action, mcp_tool: node.mcp_tool, parameters: node.parameters },
      error,
      contextBus,
    });
  });

  // v3.0 P3: Event-Driven Trigger (suspend until external event fires)
  chronicler.onAwaitingEvent((node) => {
    updateHUD(`> 📡 Awaiting Event: "${node.action}" — Trigger node suspended. Waiting for event…`);
    showToast(`📡 Trigger: ${node.action} — awaiting event`, 'info', 0); // Persistent toast
    renderer.cy.$(`#${node.id}`).addClass('pulsing');
  });

  // Scrubber
  scrubber = new DualTrackScrubber(
    document.getElementById('scrubber-tracks'),
    {
      sliderEl: document.getElementById('scrubber-slider'),
      speedEl: document.getElementById('playback-speed'),
      timeEl: document.getElementById('scrubber-time'),
      playBtn: document.getElementById('btn-play-scrubber'),
      onDivergenceClick: handleDivergenceClick,
      onNodeClick: handleScrubberNodeClick,
    }
  );

  // Interrogator
  interrogator = new Interrogator(
    document.getElementById('interrogator-modal'),
    {
      defenseContainer: document.getElementById('interrogator-defense'),
      noteInput: document.getElementById('directors-note-input'),
      closeBtn: document.getElementById('interrogator-close'),
      submitBtn: document.getElementById('btn-submit-note'),
      dismissBtn: document.getElementById('btn-dismiss-interrogator'),
      companionVoice: voice,
    }
  );
  interrogator.onDirectorsNote = handleDirectorsNote;

  // Continuity Editor
  continuity = new ContinuityEditor(world);

  // Web Worker
  worker = new Worker('ai-orchestrator-worker.js');
  worker.onmessage = handleWorkerMessage;
  worker.onerror = (e) => {
    console.error('Worker error:', e);
    editor.setIdle();
    showToast('Parser error', 'error');
  };

  // v3.0 P2: Auto-hydrate worker with saved Swarm settings on F5 refresh.
  const savedEndpoint = localStorage.getItem('antigravity_local_llm_endpoint');
  if (savedEndpoint) {
    const models = {
      parser: localStorage.getItem('antigravity_llm_parser') || localStorage.getItem('antigravity_local_llm_model') || 'llama3',
      mutator: localStorage.getItem('antigravity_llm_mutator') || 'llama3',
      healer: localStorage.getItem('antigravity_llm_healer') || 'qwen2.5-coder',
    };
    worker.postMessage({
      type: 'set_engine',
      engine: 'local_llm',
      endpoint: savedEndpoint,
      models,
    });
    const engineLabel = document.getElementById('setting-engine');
    if (engineLabel) engineLabel.textContent = `Local Swarm (3 Models)`;
  }
}

// ══════════════════════════════════════════════════════════════
// ENGINE BAY BOOT SEQUENCE
// ══════════════════════════════════════════════════════════════

function setupEngineBay() {
  const modal = document.getElementById('engine-bay-modal');
  
  // WebLLM boot
  document.getElementById('btn-boot-webllm')?.addEventListener('click', async () => {
    // Check storage quota first
    if (navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      const availableMB = ((est.quota - est.usage) / (1024 * 1024)).toFixed(0);
      if (availableMB < 1200) {
        showToast(`Only ${availableMB}MB available. WebLLM needs ~1.2GB. Please use API key instead.`, 'warning', 5000);
        return;
      }
    }
    
    const progress = document.getElementById('webllm-progress');
    progress.style.display = 'block';
    
    // Simulated download (WebLLM integration point)
    showToast('WebLLM download would start here. Using heuristic engine for now.', 'info', 4000);
    setTimeout(() => closeEngineBay(), 2000);
  });

  // API key boot
  document.getElementById('btn-boot-api')?.addEventListener('click', () => {
    const key = document.getElementById('quick-api-key')?.value?.trim();
    if (key) {
      try { localStorage.setItem('antigravity_api_key', key); } catch(e) {}
      showToast('API key saved. Using cloud engine.', 'success');
    }
    closeEngineBay();
  });

  // v3.0 P2: BYOM Swarm — Connect to Local LLM Swarm (multi-model routing)
  document.getElementById('btn-boot-local-llm')?.addEventListener('click', () => {
    const endpoint = document.getElementById('local-llm-endpoint')?.value?.trim();
    const parserModel = document.getElementById('local-llm-model-parser')?.value?.trim() || 'deepseek-coder';
    const mutatorModel = document.getElementById('local-llm-model-mutator')?.value?.trim() || 'llama3';
    const healerModel = document.getElementById('local-llm-model-healer')?.value?.trim() || 'qwen2.5-coder';
    if (!endpoint) return showToast('Please enter an endpoint URL', 'warning');

    try {
      localStorage.setItem('antigravity_local_llm_endpoint', endpoint);
      localStorage.setItem('antigravity_llm_parser', parserModel);
      localStorage.setItem('antigravity_llm_mutator', mutatorModel);
      localStorage.setItem('antigravity_llm_healer', healerModel);
      // Legacy compat: keep the old key for F5 hydration fallback
      localStorage.setItem('antigravity_local_llm_model', parserModel);
    } catch(e) {}

    // Notify worker of Swarm configuration
    worker?.postMessage({
      type: 'set_engine',
      engine: 'local_llm',
      endpoint,
      models: { parser: parserModel, mutator: mutatorModel, healer: healerModel },
    });

    showToast(`Swarm connected: 🧠${parserModel} 🧬${mutatorModel} 🤖${healerModel}`, 'success');
    const engineLabel = document.getElementById('setting-engine');
    if (engineLabel) engineLabel.textContent = `Local Swarm (3 Models)`;
    closeEngineBay();
  });

  // v1.2 P1: Test connection to local LLM daemon
  document.getElementById('btn-test-local-llm')?.addEventListener('click', async () => {
    const endpoint = document.getElementById('local-llm-endpoint')?.value?.trim();
    const model = document.getElementById('local-llm-model')?.value?.trim() || 'llama3';
    const statusEl = document.getElementById('local-llm-status');
    if (!endpoint) return showToast('Enter an endpoint first', 'warning');

    statusEl.style.display = 'block';
    statusEl.textContent = 'Testing connection…';
    statusEl.style.color = 'var(--text-muted)';

    try {
      const resp = await fetch(`${endpoint}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Say "ok"' }],
          max_tokens: 5,
        }),
      });

      if (resp.ok) {
        const data = await resp.json();
        const reply = data.choices?.[0]?.message?.content || 'Connected';
        statusEl.textContent = `✓ Connected! Response: "${reply.substring(0, 30)}"`;
        statusEl.style.color = '#22c55e';
      } else {
        statusEl.textContent = `✕ HTTP ${resp.status}: ${resp.statusText}`;
        statusEl.style.color = '#ef4444';
      }
    } catch (e) {
      statusEl.textContent = `✕ Connection failed: ${e.message}`;
      statusEl.style.color = '#ef4444';
    }
  });

  // Heuristic fallback
  document.getElementById('btn-boot-heuristic')?.addEventListener('click', () => {
    closeEngineBay();
  });

  // ── v1.2.4 P4: MCP Relay Connection ──
  document.getElementById('btn-connect-relay')?.addEventListener('click', () => {
    const url = document.getElementById('mcp-relay-url')?.value?.trim();
    const statusEl = document.getElementById('mcp-relay-status');
    if (!url) return showToast('Enter a relay URL', 'warning');

    statusEl.style.display = 'block';
    statusEl.textContent = 'Connecting…';
    statusEl.style.color = 'var(--text-muted)';

    try {
      // Close existing connection if any
      if (window._mcpRelay) {
        window._mcpRelay.close();
        window._mcpRelay = null;
      }

      const ws = new WebSocket(url);

      ws.onopen = () => {
        statusEl.textContent = '✓ WebSocket connected. Awaiting capabilities…';
        statusEl.style.color = '#22c55e';
        window._mcpRelay = ws;
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);

          if (msg.type === 'capabilities') {
            const tools = msg.tools || [];
            const idempotentCount = tools.filter(t => t.idempotent).length;
            const lockedCount = tools.filter(t => !t.idempotent).length;

            statusEl.textContent = `✓ ${tools.length} tools loaded (${idempotentCount} safe, ${lockedCount} 🔒 locked)`;
            statusEl.style.color = '#22c55e';

            // Inject MCP tools into the Worker's system prompt
            worker?.postMessage({
              type: 'set_mcp_tools',
              tools: tools,
            });

            // Store tools globally for renderer (idempotency badges)
            window._mcpTools = tools;

            showToast(`MCP Relay connected: ${tools.length} tools available`, 'success');
            document.getElementById('setting-engine').textContent = `MCP Relay (${tools.length} tools)`;
            closeEngineBay();
          }

          if (msg.type === 'tool_result') {
            console.log('[MCP] Tool result:', msg);
          }

          // v4.0 P1: Live WebHook Ingress — auto-resume trigger nodes
          if (msg.type === 'webhook_event') {
            console.log('[WEBHOOK] Event received for node:', msg.nodeId);
            updateHUD(`> 📡 WebHook received — resuming trigger ${msg.nodeId?.slice(0, 8)}…`);
            showToast('📡 WebHook event received!', 'success', 2000);
            // v4.0.1: Pass nodeId for cross-node injection validation
            chronicler.resumeEvent(msg.payload || {}, msg.nodeId || null);
          }
        } catch (e) {
          console.error('[MCP] Parse error:', e);
        }
      };

      ws.onerror = (err) => {
        statusEl.textContent = '✕ WebSocket connection failed';
        statusEl.style.color = '#ef4444';
        showToast('MCP Relay connection failed. Is the relay running?', 'error');
      };

      ws.onclose = () => {
        if (window._mcpRelay === ws) {
          window._mcpRelay = null;
          showToast('MCP Relay disconnected', 'warning');
        }
      };
    } catch (e) {
      statusEl.textContent = `✕ ${e.message}`;
      statusEl.style.color = '#ef4444';
    }
  });

  // P4: Ping relay health
  document.getElementById('btn-test-relay')?.addEventListener('click', async () => {
    const url = document.getElementById('mcp-relay-url')?.value?.trim();
    const statusEl = document.getElementById('mcp-relay-status');
    if (!url) return showToast('Enter a relay URL first', 'warning');

    statusEl.style.display = 'block';
    statusEl.textContent = 'Pinging…';
    statusEl.style.color = 'var(--text-muted)';

    try {
      // Convert ws:// to http:// for REST ping
      const httpUrl = url.replace(/^ws:/, 'http:').replace(/^wss:/, 'https:');
      const resp = await fetch(`${httpUrl}/health`);
      if (resp.ok) {
        const data = await resp.json();
        statusEl.textContent = `✓ Relay alive (uptime: ${data.uptime?.toFixed(0)}s)`;
        statusEl.style.color = '#22c55e';

        // Also fetch capabilities for preview
        const capResp = await fetch(`${httpUrl}/capabilities`);
        if (capResp.ok) {
          const caps = await capResp.json();
          statusEl.textContent += ` — ${caps.tools?.length || 0} tools registered`;
        }
      } else {
        statusEl.textContent = `✕ HTTP ${resp.status}`;
        statusEl.style.color = '#ef4444';
      }
    } catch (e) {
      statusEl.textContent = `✕ ${e.message}`;
      statusEl.style.color = '#ef4444';
    }
  });

  // v2.0.1: Episodic Memory Manager
  renderMemoryList();

  document.getElementById('btn-clear-memories')?.addEventListener('click', () => {
    ledger.clearMemories();
    renderMemoryList();
    showToast('All global preferences cleared', 'info');
  });
}

function closeEngineBay() {
  const modal = document.getElementById('engine-bay-modal');
  if (modal) {
    modal.style.opacity = '0';
    setTimeout(() => modal.remove(), 300);
  }
}

/**
 * v2.0.1: Render episodic memories in the Engine Bay modal.
 */
function renderMemoryList() {
  const container = document.getElementById('memory-list');
  if (!container) return;

  const memories = ledger.getMemories();

  if (memories.length === 0) {
    container.innerHTML = '<p style="opacity: 0.5; font-style: italic;">No memories saved yet.</p>';
    return;
  }

  container.innerHTML = memories.map((m, i) => `
    <div style="display: flex; justify-content: space-between; align-items: center; padding: 6px 0; border-bottom: 1px solid var(--edge-color);">
      <span style="flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${m.text}</span>
      <button class="btn-memory-delete" data-index="${i}" style="
        background: none; border: none; color: #ef4444; cursor: pointer; font-size: 0.8rem;
        padding: 2px 6px; opacity: 0.6; transition: opacity 0.2s;
      " onmouseover="this.style.opacity=1" onmouseout="this.style.opacity=0.6">✕</button>
    </div>
  `).join('');

  // Wire delete buttons
  container.querySelectorAll('.btn-memory-delete').forEach(btn => {
    btn.addEventListener('click', (e) => {
      const idx = parseInt(e.target.dataset.index, 10);
      ledger.removeMemory(idx);
      renderMemoryList();
      showToast('Memory removed', 'info', 1500);
    });
  });
}

// ══════════════════════════════════════════════════════════════
// PARSING (Web Worker Communication)
// ══════════════════════════════════════════════════════════════

function requestParse(text) {
  if (!text || text.trim().length < 5) {
    currentRecipe = null;
    updateInspector(null);
    return;
  }
  
  editor.setThinking();
  updateHUD('> Dispatching to parser…');
  worker.postMessage({
    type: 'parse',
    text,
    memories: ledger.getMemories(), // v2.0: Episodic Memory injection
  });
}

function handleWorkerMessage(e) {
  const { type, recipe, text, error } = e.data;

  if (type === 'hud') {
    updateHUD(text);
  } else if (type === 'result') {
    editor.setReady();
    
    if (recipe) {
      currentRecipe = recipe;
      originalRecipe = deepClone(recipe);
      
      // Snapshot for time-travel
      ledger.snapshot(recipe, 'Initial parse');
      
      // Render DAG
      renderer.render(recipe);
      
      // Update inspector
      updateInspector(recipe);
      
      // Enable Preview button
      const previewBtn = document.getElementById('btn-preview');
      if (previewBtn) previewBtn.disabled = false;

      // Update node count
      const nodeCount = document.getElementById('node-count');
      if (nodeCount) {
        nodeCount.textContent = `${recipe.script_nodes.length} nodes`;
      }

      updateHUD('> Recipe ready.');
      updateStage(1);
      syncStateToNetwork(); // v5.0 P3
    } else {
      updateHUD('> No actionable content detected.');
    }
  } else if (type === 'error') {
    editor.setIdle();
    showToast(`Parse error: ${error}`, 'error');
  }

  // ── Fix #2: Handle UUID-preserving DAG mutation results ──
  else if (type === 'mutation_result') {
    const recipes = e.data.recipes || (recipe ? [recipe] : []);
    if (recipes.length === 0) return;

    // P2: Check if this mutation is from a HITL resume
    if (window._pendingResumeCursor) {
      const resumeCursor = window._pendingResumeCursor;
      window._pendingResumeCursor = null;

      ledger.clearExecutionCursor();

      currentRecipe = recipes[0];
      renderer.render(currentRecipe);
      updateInspector(currentRecipe);
      ledger.snapshot(currentRecipe, 'HITL Resume: Director\'s Note applied');

      showToast('DAG mutated — resuming execution from checkpoint', 'success', 3000);
      updateHUD(`> Resuming execution from node ${resumeCursor.nodeId}…`);

      setMode(MODES.STUDIO);
      updateStage(3);
      renderChaosDeck();
      showExecutionProgress();

      setTimeout(async () => {
        await chronicler.execute(currentRecipe, resumeCursor);
      }, 500);

      return;
    }

    // v4.0 P2: Shadow Simulation — generate diffs for each variant
    const variants = recipes.map((mutatedRecipe, i) => {
      const diff = continuity.generateRetroactiveDiff(
        originalRecipe || currentRecipe,
        mutatedRecipe,
        chronicler.executionLog,
        null
      );
      const fixedCount = diff.filter(d => d.hypotheticalStatus === 'fixed').length;
      const brokenCount = diff.filter(d => d.hypotheticalStatus === 'broken').length;
      const changedNodes = diff.filter(d => d.wasChanged).length;
      return { recipe: mutatedRecipe, diff, fixedCount, brokenCount, changedNodes, index: i };
    });

    setMode(MODES.DIRECTORS_CUT);
    updateStage(5);

    const diffContainer = document.getElementById('retro-diff-content');
    if (diffContainer) {
      if (variants.length === 1) {
        // Single variant: use original rendering
        continuity.renderDiff(variants[0].diff, diffContainer);
        window._pendingMutation = { mutatedRecipe: variants[0].recipe, diff: variants[0].diff };
      } else {
        // v4.0 Multi-variant: 3-column timeline selector
        const labels = ['🎯 Conservative', '⚡ Balanced', '🚀 Creative'];
        diffContainer.innerHTML = `
          <div style="display: grid; grid-template-columns: repeat(${variants.length}, 1fr); gap: 12px; margin-bottom: 16px;">
            ${variants.map((v, i) => `
              <div class="shadow-variant" data-variant="${i}" style="
                background: var(--bg-elevated); border: 1px solid var(--edge-color);
                border-radius: 10px; padding: 16px; cursor: pointer;
                transition: all 0.2s; position: relative;
              " onmouseover="this.style.borderColor='var(--accent-primary)';this.style.transform='translateY(-2px)'"
                 onmouseout="this.style.borderColor='var(--edge-color)';this.style.transform='none'">
                <div style="font-weight: 600; font-size: 0.9rem; margin-bottom: 8px;">${labels[i] || `Timeline ${i + 1}`}</div>
                <div style="display: flex; gap: 8px; margin-bottom: 10px; flex-wrap: wrap;">
                  <span style="font-size: 0.75rem; background: rgba(34,197,94,0.15); color: #22c55e; padding: 2px 8px; border-radius: 999px;">✓ ${v.fixedCount} fixed</span>
                  ${v.brokenCount > 0 ? `<span style="font-size: 0.75rem; background: rgba(239,68,68,0.15); color: #ef4444; padding: 2px 8px; border-radius: 999px;">✕ ${v.brokenCount} broken</span>` : ''}
                  <span style="font-size: 0.75rem; background: rgba(99,102,241,0.15); color: #818cf8; padding: 2px 8px; border-radius: 999px;">Δ ${v.changedNodes} changed</span>
                </div>
                <div style="font-size: 0.8rem; color: var(--text-muted); max-height: 120px; overflow-y: auto;">
                  ${v.diff.filter(d => d.wasChanged).map(d => `
                    <div style="padding: 4px 0; border-bottom: 1px solid var(--edge-color);">
                      <span style="text-decoration: line-through; opacity: 0.5;">${d.originalAction}</span><br>
                      <span style="color: #22c55e;">→ ${d.mutatedAction}</span>
                    </div>
                  `).join('') || '<p style="opacity: 0.5; font-style: italic;">No structural changes</p>'}
                </div>
                <button class="btn btn-primary btn-commit-timeline" data-variant="${i}" style="width: 100%; margin-top: 12px; justify-content: center; font-size: 0.8rem;">
                  Commit to this Timeline
                </button>
              </div>
            `).join('')}
          </div>
        `;

        // Wire commit buttons
        diffContainer.querySelectorAll('.btn-commit-timeline').forEach(btn => {
          btn.addEventListener('click', (evt) => {
            const idx = parseInt(evt.target.dataset.variant, 10);
            const chosen = variants[idx];
            currentRecipe = chosen.recipe;
            // Trap 14 fix: Reset diff baseline so next Director's Note diffs against committed state
            originalRecipe = structuredClone(currentRecipe);
            renderer.render(currentRecipe);
            updateInspector(currentRecipe);
            ledger.snapshot(currentRecipe, `Shadow Simulation: Timeline ${idx + 1} committed`);
            // Trap 13 fix: Clear pending mutation to prevent UI state leak
            window._pendingMutation = null;
            setMode(MODES.STUDIO);
            showToast(`Timeline ${idx + 1} committed`, 'success');
            syncStateToNetwork(); // v5.0 P3
          });
        });

        window._pendingMutation = { mutatedRecipe: variants[0].recipe, diff: variants[0].diff, variants };
      }
    }

    if (voice.available && variants[0]?.fixedCount > 0) {
      voice.speak(`${variants.length} timeline${variants.length > 1 ? 's' : ''} generated. ${variants[0].fixedCount} divergence${variants[0].fixedCount > 1 ? 's' : ''} would be fixed.`);
    }

    showToast(`${variants.length} timeline(s) ready — review the Shadow Simulation`, 'info');
  }

  // v2.0 P3: Handle Autonomous Healing result from worker
  else if (type === 'heal_result') {
    const { nodeId, newParameters, healError } = e.data;
    if (newParameters) {
      updateHUD('> 🤖 Auto-heal successful — retrying tool…');
      showToast('🤖 Auto-healed! Retrying…', 'success', 2000);
      chronicler.resumeAutonomy(newParameters, nodeId);
    } else {
      updateHUD(`> 🤖 Auto-heal failed: ${healError || 'No correction found'}`);
      showToast('Auto-heal failed — falling back to divergence', 'warning', 3000);
      chronicler.resumeAutonomy(null); // Fall through to standard flow
    }
  }
}

// ══════════════════════════════════════════════════════════════
// DIRECTOR'S HUD (Thinking Stream)
// ══════════════════════════════════════════════════════════════

function updateHUD(text) {
  let hud = document.getElementById('directors-hud');
  if (!hud) {
    hud = document.createElement('div');
    hud.id = 'directors-hud';
    hud.style.cssText = `
      position: absolute; bottom: 60px; left: 16px; right: 16px;
      font-family: var(--font-mono); font-size: 0.7rem;
      color: var(--accent-primary); opacity: 0.6;
      pointer-events: none; white-space: pre-wrap;
      max-height: 80px; overflow: hidden;
    `;
    document.getElementById('panel-canvas')?.appendChild(hud);
  }
  hud.textContent = text;
  
  // Auto-fade after 3 seconds
  clearTimeout(hud._fadeTimer);
  hud.style.opacity = '0.6';
  hud._fadeTimer = setTimeout(() => {
    hud.style.transition = 'opacity 1s';
    hud.style.opacity = '0';
  }, 3000);
}

// ══════════════════════════════════════════════════════════════
// THREAD PULLER (Bidirectional Highlighting)
// ══════════════════════════════════════════════════════════════

function handleNodeHover(nodeData, isHovering) {
  if (isHovering && nodeData.originQuote) {
    // Highlight the source text in the editor
    editor.highlightRange(nodeData.originQuote, nodeData.isAssumption);
  } else {
    editor.clearHighlights();
  }
}

function handleNodeClick(nodeData) {
  // Highlight the node's JSON in the inspector
  highlightInInspector(nodeData.id);
  
  // Also highlight in editor
  if (nodeData.originQuote) {
    editor.highlightRange(nodeData.originQuote, nodeData.isAssumption);
  }
}

/**
 * v2.0: Alt+Click on a Cytoscape node to toggle a Visual Breakpoint.
 * Syncs both the recipe data model AND the Cytoscape canvas state.
 */
function handleNodeAltClick(nodeData) {
  if (!currentRecipe) return;

  const node = currentRecipe.script_nodes.find(n => n.id === nodeData.id);
  if (!node) return;

  // Toggle breakpoint on the recipe data model
  node.isBreakpoint = !node.isBreakpoint;

  // Sync to Cytoscape canvas WITHOUT triggering full re-layout
  const cyNode = renderer.cy.$(`#${node.id}`);
  if (cyNode.length) {
    cyNode.data('isBreakpoint', node.isBreakpoint);
    // Update label: prepend/remove 🛑
    const baseLabel = (node.mcp_tool && node.idempotent === false ? '🔒 ' : '') +
      (node.action.length > 45 ? node.action.substring(0, 42) + '…' : node.action);
    cyNode.data('label', node.isBreakpoint ? `🛑 ${baseLabel}` : baseLabel);
  }

  showToast(
    node.isBreakpoint ? `🛑 Breakpoint set: ${node.action}` : `Breakpoint removed: ${node.action}`,
    node.isBreakpoint ? 'warning' : 'success',
    2000
  );
  syncStateToNetwork(); // Trap 23 fix: Broadcast breakpoint toggle
}

// ══════════════════════════════════════════════════════════════
// ASSUMPTION RESOLUTION (Interactive Canvas Mutation)
// ══════════════════════════════════════════════════════════════

function handleAssumptionDblClick(nodeData) {
  const modal = document.getElementById('assumption-modal');
  const textEl = document.getElementById('assumption-text');
  const refineContainer = document.getElementById('refine-input-container');
  
  if (textEl) textEl.textContent = nodeData.fullAction || nodeData.label;
  if (refineContainer) refineContainer.style.display = 'none';
  
  // Approve
  document.getElementById('btn-approve-assumption').onclick = () => {
    renderer.approveAssumption(nodeData.id);
    
    // Inject assumed context back into narrative
    if (currentRecipe) {
      const node = currentRecipe.script_nodes.find(n => n.id === nodeData.id);
      if (node) {
        node.is_assumption = false;
        editor.appendText(node.action + '.');
      }
    }
    
    modal.classList.remove('active');
    showToast('Assumption approved', 'success');
    updateInspector(currentRecipe);
    syncStateToNetwork(); // Trap 23 fix
  };
  
  // Refine
  document.getElementById('btn-refine-assumption').onclick = () => {
    refineContainer.style.display = 'block';
  };
  
  // Apply refinement
  document.getElementById('btn-apply-refinement').onclick = () => {
    const refinement = document.getElementById('refine-input')?.value?.trim();
    if (refinement && currentRecipe) {
      const node = currentRecipe.script_nodes.find(n => n.id === nodeData.id);
      if (node) {
        node.action = refinement;
        node.is_assumption = false;
        node.directors_notes.push({
          text: refinement,
          timestamp: new Date().toISOString(),
        });
      }
      renderer.render(currentRecipe);
      updateInspector(currentRecipe);
      ledger.snapshot(currentRecipe, `Refined assumption: ${refinement}`);
      syncStateToNetwork(); // Trap 23 fix
    }
    modal.classList.remove('active');
    showToast('Assumption refined', 'success');
  };
  
  // Reject
  document.getElementById('btn-reject-assumption').onclick = () => {
    if (currentRecipe) {
      currentRecipe.script_nodes = currentRecipe.script_nodes.filter(n => n.id !== nodeData.id);
      currentRecipe.edges = currentRecipe.edges.filter(e => e.source !== nodeData.id && e.target !== nodeData.id);
      renderer.render(currentRecipe);
      updateInspector(currentRecipe);
      ledger.snapshot(currentRecipe, 'Rejected assumption');
      syncStateToNetwork(); // Trap 23 fix
    }
    modal.classList.remove('active');
    showToast('Assumption rejected', 'info');
  };
  
  // Close
  document.getElementById('assumption-close').onclick = () => {
    modal.classList.remove('active');
  };
  
  modal.classList.add('active');
}

// ══════════════════════════════════════════════════════════════
// STAGE 2: THE FORECASTER (Simulation Trailer)
// ══════════════════════════════════════════════════════════════

function startPreview() {
  if (!currentRecipe) return;

  setMode(MODES.THEATER);
  updateStage(2);

  const timeline = Forecaster.simulateTimeline(currentRecipe);
  const conflicts = Forecaster.detectConflicts(currentRecipe, world);
  const trailerParts = Forecaster.generateTrailerScript(currentRecipe, conflicts);

  const trailerText = document.getElementById('trailer-text');
  const trailerCursor = document.getElementById('trailer-cursor');
  const trailerActions = document.getElementById('trailer-actions');

  if (trailerActions) trailerActions.style.display = 'none';
  if (trailerCursor) trailerCursor.style.display = 'inline-block';

  Forecaster.renderTrailer(trailerParts, trailerText, trailerCursor, () => {
    if (trailerActions) trailerActions.style.display = 'flex';
    
    // Speak the trailer summary
    if (voice.available) {
      const speechParts = trailerParts
        .filter(p => p.type !== 'spacer')
        .map(p => p.text);
      voice.speak(speechParts.join(' '));
    }
  });
}

// ══════════════════════════════════════════════════════════════
// STAGE 3: THE CHRONICLER (Execution)
// ══════════════════════════════════════════════════════════════

async function startExecution() {
  if (!currentRecipe) return;

  // Stay in Studio mode during execution so the DAG is visible
  // The Chaos Deck overlays on the canvas
  setMode(MODES.STUDIO);
  updateStage(3);
  
  world.reset();
  ledger.clearEvents();

  // Render Chaos Deck on the canvas
  renderChaosDeck();

  // Show execution progress bar
  showExecutionProgress();

  // Execute the DAG with the 1500ms heartbeat
  await chronicler.execute(currentRecipe);
}

function showExecutionProgress() {
  let bar = document.getElementById('execution-progress');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'execution-progress';
    bar.style.cssText = `
      position: absolute; bottom: 60px; left: 50%; transform: translateX(-50%);
      width: 300px; z-index: 60;
      background: rgba(17, 24, 39, 0.9); backdrop-filter: blur(8px);
      border: 1px solid var(--edge-color); border-radius: 12px;
      padding: 12px 16px;
    `;
    bar.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
        <span style="font-size: 0.65rem; text-transform: uppercase; letter-spacing: 1.5px; color: var(--text-muted); font-weight: 600;">Executing</span>
        <span id="exec-step-label" style="font-size: 0.75rem; color: var(--accent-primary); font-family: var(--font-mono);">0/0</span>
      </div>
      <div style="height: 4px; background: var(--bg-elevated); border-radius: 2px; overflow: hidden;">
        <div id="exec-progress-fill" style="height: 100%; width: 0%; background: linear-gradient(90deg, var(--accent-primary), #00b8d4); border-radius: 2px; transition: width 0.3s ease;"></div>
      </div>
    `;
    document.getElementById('panel-canvas')?.appendChild(bar);
  }
  bar.style.display = 'block';
}

function updateExecutionProgress(current, total) {
  const label = document.getElementById('exec-step-label');
  const fill = document.getElementById('exec-progress-fill');
  if (label) label.textContent = `${current}/${total}`;
  if (fill) fill.style.width = `${(current / total) * 100}%`;
}

function hideExecutionProgress() {
  const bar = document.getElementById('execution-progress');
  if (bar) {
    bar.style.transition = 'opacity 0.5s';
    bar.style.opacity = '0';
    setTimeout(() => bar.remove(), 500);
  }
}

function renderScrubber(executionLog) {
  // Clean up execution UI
  document.getElementById('chaos-deck')?.remove();

  // Transition to Control Room to show the scrubber
  setMode(MODES.CONTROL_ROOM);

  // Render the dual-track comparison
  scrubber.render(currentRecipe.script_nodes, executionLog);
}

function renderChaosDeck() {
  let deck = document.getElementById('chaos-deck');
  if (!deck) {
    deck = document.createElement('div');
    deck.id = 'chaos-deck';
    deck.style.cssText = `
      position: absolute; top: 16px; right: 16px; z-index: 60;
      background: rgba(17, 24, 39, 0.9); backdrop-filter: blur(8px);
      border: 1px solid var(--edge-color); border-radius: var(--radius-md);
      padding: 12px; min-width: 200px; max-width: 260px;
    `;
    deck.innerHTML = `<div style="font-size: 0.65rem; text-transform: uppercase; letter-spacing: 1.5px; color: var(--text-muted); margin-bottom: 8px; font-weight: 600;">Chaos Deck</div>`;
    document.getElementById('panel-canvas')?.appendChild(deck);
  } else {
    // Remove old triggers
    deck.querySelectorAll('.chaos-trigger').forEach(el => el.remove());
  }

  if (!currentRecipe) return;

  const triggers = world.generateChaosTriggers(currentRecipe);
  for (const trigger of triggers) {
    const btn = document.createElement('button');
    btn.className = 'btn btn-danger chaos-trigger';
    btn.style.cssText = 'width: 100%; margin-top: 4px; font-size: 0.75rem; justify-content: flex-start;';
    btn.textContent = trigger.label;
    btn.addEventListener('click', () => {
      trigger.action();
      showToast(`Chaos triggered: ${trigger.label}`, 'warning');
    });
    deck.appendChild(btn);
  }
}

// ══════════════════════════════════════════════════════════════
// STAGE 4: THE INTERROGATOR
// ══════════════════════════════════════════════════════════════

function handleDivergenceClick(planned, actual) {
  updateStage(4);

  // Pause the world simulator clock
  chronicler.pause();

  // Open the Interrogator modal
  interrogator.open(planned, actual);
}

function handleScrubberNodeClick(data, side) {
  // Show telemetry JSON in inspector
  updateInspector(data);
}

// ══════════════════════════════════════════════════════════════
// STAGE 5: THE CONTINUITY EDITOR
// ══════════════════════════════════════════════════════════════

function handleDirectorsNote({ nodeId, note, planned, actual }) {
  if (!currentRecipe) return;

  // v2.0 Phase 2: Save as global episodic memory if checkbox is checked
  const globalCheckbox = document.getElementById('save-global-rule');
  if (globalCheckbox?.checked) {
    ledger.saveMemory(note);
    globalCheckbox.checked = false; // Reset UI
    showToast('🧠 Saved as Global Director\'s Rule', 'success', 2000);
  }

  // P2: Check if this is a resume from a durable HITL checkpoint
  const isResumeFromCheckpoint = window._awaitingDirectorContext &&
    window._awaitingDirectorContext.node.id === nodeId;

  // Dispatch mutation to the Worker (Fix #2: UUID-preserving mutation)
  worker.postMessage({
    type: 'mutate_dag',
    recipe: currentRecipe,
    divergenceLog: actual,
    directorsNote: note,
    memories: ledger.getMemories(), // v2.0: Inject episodic memories
  });

  if (isResumeFromCheckpoint) {
    // P2 PATCH 3: Do NOT clear cursor yet — wait for verified mutation
    // Load the full cursor so we can pass it to chronicler.execute()
    window._pendingResumeCursor = ledger.loadExecutionCursor();
    window._awaitingDirectorContext = null;

    showToast('Director\'s Note accepted — engine will resume after mutation', 'success', 3000);
    updateHUD('> Processing Director\'s Note. Engine will resume from checkpoint…');
  } else {
    showToast('Processing Director\'s Note…', 'info', 2000);
  }
}

// ══════════════════════════════════════════════════════════════
// FSM VIEW MODE TRANSITIONS
// ══════════════════════════════════════════════════════════════

function setMode(mode) {
  const body = document.body;
  
  // Remove all mode classes
  Object.values(MODES).forEach(m => body.classList.remove(m));
  body.classList.add(mode);
  currentMode = mode;

  // Hide all stage overlays
  document.querySelectorAll('.stage-overlay').forEach(el => el.classList.remove('active'));

  switch (mode) {
    case MODES.STUDIO:
      // Standard 3-panel layout
      break;
    case MODES.THEATER:
      document.getElementById('trailer-overlay')?.classList.add('active');
      break;
    case MODES.CONTROL_ROOM:
      document.getElementById('scrubber-overlay')?.classList.add('active');
      break;
    case MODES.DIRECTORS_CUT:
      document.getElementById('retrodiff-overlay')?.classList.add('active');
      break;
    case MODES.DEBUGGER:
      // Debugger panel is managed via .open class, not stage-overlay
      break;
  }

  // Critical: Resize Cytoscape after layout shift (Trap #2 spatial distortion fix)
  setTimeout(() => {
    renderer?.cy?.resize();
    renderer?.cy?.fit(undefined, 40);
  }, 350);
}

function updateStage(stage) {
  currentStage = stage;
  
  const labels = {
    1: 'Stage 1 — The Scenarist',
    2: 'Stage 2 — The Forecaster',
    3: 'Stage 3 — The Chronicler',
    4: 'Stage 4 — The Interrogator',
    5: 'Stage 5 — The Continuity Editor',
  };

  const labelEl = document.getElementById('stage-label');
  if (labelEl) labelEl.textContent = labels[stage] || '';

  document.querySelectorAll('.stage-pip').forEach(pip => {
    const s = parseInt(pip.dataset.stage);
    pip.classList.remove('active', 'complete');
    if (s < stage) pip.classList.add('complete');
    if (s === stage) pip.classList.add('active');
  });
}

// ══════════════════════════════════════════════════════════════
// JSON INSPECTOR
// ══════════════════════════════════════════════════════════════
// v4.0 P3: BRANCH SELECTOR HYDRATION
// ══════════════════════════════════════════════════════════════

function refreshBranchSelector() {
  const sel = document.getElementById('branch-selector');
  if (!sel) return;
  const branches = ledger.getBranches();
  sel.innerHTML = branches.map(b =>
    `<option value="${b.name}" ${b.isCurrent ? 'selected' : ''}>${b.name}${b.isCurrent ? ' ●' : ''}</option>`
  ).join('');
}

// ══════════════════════════════════════════════════════════════

function updateInspector(data) {
  const el = document.getElementById('json-output');
  if (!el) return;

  if (!data) {
    el.innerHTML = '<span style="color: var(--text-muted); font-style: italic;">Parse a narrative to see the Semantic Recipe…</span>';
    return;
  }

  el.innerHTML = syntaxHighlightJSON(JSON.stringify(data, null, 2));
}

function highlightInInspector(nodeId) {
  const el = document.getElementById('json-output');
  if (!el) return;
  
  // Find and scroll to the node ID in the JSON
  const idPattern = `"${nodeId}"`;
  const content = el.textContent;
  const idx = content.indexOf(idPattern);
  if (idx !== -1) {
    // Simple scroll approximation
    const lineHeight = 19.2; // Approximate line height in px
    const lines = content.substring(0, idx).split('\n').length;
    el.scrollTop = (lines - 5) * lineHeight;
  }
}

function syntaxHighlightJSON(json) {
  return json.replace(
    /("(?:\\u[\da-fA-F]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,
    (match) => {
      let cls = 'json-number';
      if (/^"/.test(match)) {
        if (/:$/.test(match)) {
          cls = 'json-key';
          match = match.replace(/:$/, '') + ':';
        } else {
          cls = 'json-string';
        }
      } else if (/true|false/.test(match)) {
        cls = 'json-boolean';
      } else if (/null/.test(match)) {
        cls = 'json-null';
      }
      return `<span class="${cls}">${match}</span>`;
    }
  );
}

// ══════════════════════════════════════════════════════════════
// EVENT BINDINGS
// ══════════════════════════════════════════════════════════════

function setupTopBarEvents() {
  // Settings toggle
  document.getElementById('btn-settings')?.addEventListener('click', () => {
    const panel = document.getElementById('settings-panel');
    panel?.classList.toggle('open');
  });

  // New narrative
  document.getElementById('btn-new')?.addEventListener('click', () => {
    if (confirm('Start a new narrative? Current work will be lost.')) {
      resetAll();
    }
  });

  // v4.0 P3: Branch Selector
  document.getElementById('branch-selector')?.addEventListener('change', (e) => {
    const branchName = e.target.value;
    const result = ledger.checkoutBranch(branchName);
    if (result) {
      currentRecipe = result.recipe;
      // Trap 14 fix: Reset diff baseline so Director's Notes diff against the checked-out state
      originalRecipe = structuredClone(currentRecipe);
      renderer.render(currentRecipe);
      updateInspector(currentRecipe);
      // Trap 18 fix: Sync CodeMirror text editor to the checked-out branch
      editor.setText(rebuildNarrativeText(currentRecipe));
      refreshBranchSelector();
      showToast(`Switched to branch: ${branchName}`, 'success');
      updateHUD(`> Checked out branch: ${branchName}`);
      syncStateToNetwork(); // v5.0 P3
    } else {
      showToast(`Branch '${branchName}' has no snapshots yet`, 'warning');
    }
  });

  // v4.0 P3: New Branch Button
  document.getElementById('btn-new-branch')?.addEventListener('click', () => {
    const name = prompt('New branch name (e.g., feature/morning-routine):');
    if (!name || !name.trim()) return;
    const cleaned = name.trim().replace(/\s+/g, '-').toLowerCase();
    const result = ledger.createBranch(cleaned);
    if (result.success) {
      refreshBranchSelector();
      showToast(`Branch '${cleaned}' created`, 'success');
      updateHUD(`> Created branch: ${cleaned}`);
    } else {
      showToast(result.error, 'warning');
    }
  });

  refreshBranchSelector();

  // Live parse toggle
  document.getElementById('toggle-live-parse')?.addEventListener('click', (e) => {
    e.target.classList.toggle('active');
  });

  // Animate toggle
  document.getElementById('toggle-animate')?.addEventListener('click', (e) => {
    e.target.classList.toggle('active');
  });
}

function setupCanvasEvents() {
  // Preview button (Stage 2)
  document.getElementById('btn-preview')?.addEventListener('click', startPreview);

  // Fit to view
  document.getElementById('btn-fit')?.addEventListener('click', () => renderer?.fit());

  // Accept trailer → Execute (Stage 3)
  document.getElementById('btn-accept-trailer')?.addEventListener('click', () => {
    voice.silence();
    startExecution();
  });

  // Revise trailer → Back to Studio
  document.getElementById('btn-revise-trailer')?.addEventListener('click', () => {
    voice.silence();
    setMode(MODES.STUDIO);
    updateStage(1);
  });

  // Back to DAG from scrubber
  document.getElementById('btn-back-to-dag')?.addEventListener('click', () => {
    setMode(MODES.STUDIO);
    updateStage(1);
    // Clean up Chaos Deck
    document.getElementById('chaos-deck')?.remove();
  });

  // Replay scrubber
  document.getElementById('btn-replay')?.addEventListener('click', () => {
    scrubber.reset();
    scrubber.play();
  });

  // Accept mutation (Stage 5)
  document.getElementById('btn-accept-mutation')?.addEventListener('click', () => {
    if (window._pendingMutation) {
      // Trap 17 fix: Force column selection when Shadow Simulation has multiple variants
      if (window._pendingMutation.variants && window._pendingMutation.variants.length > 1) {
        showToast('Please select a specific timeline from the columns below.', 'warning', 3000);
        return;
      }
      currentRecipe = window._pendingMutation.mutatedRecipe;
      originalRecipe = structuredClone(currentRecipe);
      ledger.snapshot(currentRecipe, 'Director\'s Note applied');
      renderer.render(currentRecipe);
      updateInspector(currentRecipe);
      window._pendingMutation = null;
      syncStateToNetwork(); // v5.0 P3
    }
    setMode(MODES.STUDIO);
    updateStage(1);
    showToast('DAG mutation accepted', 'success');
  });

  // Undo mutation (Stage 5)
  document.getElementById('btn-undo-mutation')?.addEventListener('click', () => {
    window._pendingMutation = null;
    setMode(MODES.CONTROL_ROOM);
    updateStage(3);
    showToast('Mutation undone', 'info');
  });
}

function setupInspectorEvents() {
  // Download .recipe
  document.getElementById('btn-download')?.addEventListener('click', () => {
    if (!currentRecipe) return showToast('No recipe to download', 'warning');
    const json = JSON.stringify(currentRecipe, null, 2);
    downloadFile(json, 'storyboard.recipe');
    showToast('Downloaded storyboard.recipe', 'success');
  });

  // Copy JSON
  document.getElementById('btn-copy-json')?.addEventListener('click', () => {
    if (!currentRecipe) return showToast('No recipe to copy', 'warning');
    copyToClipboard(JSON.stringify(currentRecipe, null, 2));
  });

  // Export PNG
  document.getElementById('btn-export-png')?.addEventListener('click', () => {
    if (!renderer?.cy) return showToast('No DAG to export', 'warning');
    const blob = renderer.exportPNG();
    if (blob) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'storyboard.png';
      a.click();
      URL.revokeObjectURL(url);
      showToast('Exported as PNG', 'success');
    }
  });

  // Export to Python LangGraph (Patch #5)
  document.getElementById('btn-export-py')?.addEventListener('click', () => {
    if (!currentRecipe) return showToast('No recipe to export', 'warning');
    downloadLangGraphScript(currentRecipe);
    showToast('Exported as Python LangGraph script', 'success');
  });

  // ── v1.1: Global Undo/Redo ──
  document.getElementById('btn-undo')?.addEventListener('click', () => performUndo());
  document.getElementById('btn-redo')?.addEventListener('click', () => performRedo());
}

function performUndo() {
  const recipe = ledger.undo();
  if (!recipe) return showToast('Nothing to undo', 'info');
  currentRecipe = recipe;
  renderer.render(recipe);
  updateInspector(recipe);
  editor.setText(rebuildNarrativeText(recipe));
  updateUndoRedoButtons();
  showToast('Undone', 'info');
  syncStateToNetwork(); // v5.0 P3
}

function performRedo() {
  const recipe = ledger.redo();
  if (!recipe) return showToast('Nothing to redo', 'info');
  currentRecipe = recipe;
  renderer.render(recipe);
  updateInspector(recipe);
  editor.setText(rebuildNarrativeText(recipe));
  updateUndoRedoButtons();
  showToast('Redone', 'info');
  syncStateToNetwork(); // v5.0 P3
}

/** Rebuild narrative text from recipe nodes for editor sync */
function rebuildNarrativeText(recipe) {
  return recipe.script_nodes
    .filter(n => !n.is_assumption)
    .map(n => n.origin_quote || n.action)
    .join('. ');
}

function updateUndoRedoButtons() {
  const undoBtn = document.getElementById('btn-undo');
  const redoBtn = document.getElementById('btn-redo');
  if (undoBtn) undoBtn.disabled = !ledger.canUndo;
  if (redoBtn) redoBtn.disabled = !ledger.canRedo;
}

// ══════════════════════════════════════════════════════════════
// v5.0 P3: COLLABORATIVE MULTIPLAYER (CRDTs + WebRTC)
// ══════════════════════════════════════════════════════════════

function initMultiplayer() {
  ydoc = new Y.Doc();
  yprovider = new WebrtcProvider('antigravity-enterprise-studio-v5', ydoc, {
    signaling: ['wss://signaling.yjs.dev'],
  });
  yState = ydoc.getMap('antigravity');
  yAwareness = yprovider.awareness;

  // Assign random identity
  const colors = ['#f97316', '#0ea5e9', '#8b5cf6', '#10b981', '#f43f5e', '#eab308', '#00e5ff'];
  const myColor = colors[Math.floor(Math.random() * colors.length)];
  const myName = 'Director ' + Math.floor(Math.random() * 1000);
  yAwareness.setLocalStateField('user', { name: myName, color: myColor });

  // Update peer count badge + render cursors on awareness changes
  yAwareness.on('change', () => {
    const states = Array.from(yAwareness.getStates().values());
    const onlineCount = states.filter(s => s.user).length;
    const badge = document.getElementById('multiplayer-badge');
    if (badge) {
      badge.textContent = `👥 ${onlineCount} Online`;
      badge.style.borderColor = onlineCount > 1 ? 'rgba(0, 229, 255, 0.8)' : 'rgba(0, 229, 255, 0.3)';
    }
    renderRemoteCursors();
  });

  // Observe remote recipe mutations and patch local UI
  yState.observe(event => {
    if (event.keysChanged.has('recipe')) {
      const remoteRecipe = yState.get('recipe');
      if (remoteRecipe && JSON.stringify(remoteRecipe) !== JSON.stringify(currentRecipe)) {
        currentRecipe = deepClone(remoteRecipe);
        originalRecipe = structuredClone(currentRecipe);
        renderer.render(currentRecipe);
        updateInspector(currentRecipe);
        editor.setText(rebuildNarrativeText(currentRecipe));
        showToast('DAG synchronized with remote collaborator', 'info');
      }
    }

    // Trap 20 fix: Hydrate local ContextBus from remote peers
    if (event.keysChanged.has('context_bus')) {
      const remoteBus = yState.get('context_bus');
      if (remoteBus && JSON.stringify(remoteBus) !== JSON.stringify(world.state.context_bus)) {
        world.state.context_bus = deepClone(remoteBus);
        if (world._notify) world._notify();
      }
    }
  });

  // Trap 21 fix: Use Cytoscape model coordinates instead of screen pixels
  // This ensures cursors stay accurate across different zoom/pan levels
  if (renderer && renderer.cy) {
    renderer.cy.on('mousemove', e => {
      if (e.position) {
        yAwareness.setLocalStateField('cursor', { x: e.position.x, y: e.position.y });
      }
    });
    renderer.cy.on('mouseout', () => {
      yAwareness.setLocalStateField('cursor', null);
    });
  }
}

function renderRemoteCursors() {
  const container = document.getElementById('panel-canvas');
  if (!container || !yAwareness) return;

  const states = Array.from(yAwareness.getStates().entries());
  const myClientId = yAwareness.clientID;

  // Render or update each remote cursor
  states.forEach(([clientId, state]) => {
    if (clientId === myClientId || !state.user || !state.cursor) return;

    let cursorEl = document.getElementById(`cursor-${clientId}`);
    if (!cursorEl) {
      cursorEl = document.createElement('div');
      cursorEl.id = `cursor-${clientId}`;
      cursorEl.className = 'remote-cursor';

      const pointer = document.createElement('div');
      pointer.className = 'cursor-pointer';
      pointer.style.borderTopColor = state.user.color;

      const label = document.createElement('div');
      label.className = 'cursor-label';
      label.style.backgroundColor = state.user.color;
      label.textContent = state.user.name;

      cursorEl.appendChild(pointer);
      cursorEl.appendChild(label);
      container.appendChild(cursorEl);
    }

    // Trap 21 fix: Convert model coordinates to screen pixels via Cytoscape viewport
    if (renderer && renderer.cy) {
      const renderedPos = renderer.cy.renderedPosition(state.cursor);
      cursorEl.style.transform = `translate(${renderedPos.x}px, ${renderedPos.y}px)`;
    } else {
      cursorEl.style.transform = `translate(${state.cursor.x}px, ${state.cursor.y}px)`;
    }
  });

  // Cleanup disconnected or off-canvas cursors
  const activeIds = new Set(
    states.filter(([, s]) => s.cursor).map(([id]) => `cursor-${id}`)
  );
  container.querySelectorAll('.remote-cursor').forEach(el => {
    if (!activeIds.has(el.id)) el.remove();
  });
}

/** Push local recipe state to the Yjs network for all connected peers */
function syncStateToNetwork() {
  if (yState && currentRecipe) {
    yState.set('recipe', currentRecipe);
  }
}

// ══════════════════════════════════════════════════════════════
// P5: MULTIVERSE TREE VIEWER
// ══════════════════════════════════════════════════════════════

function openMultiverse() {
  // Remove existing overlay if present
  document.getElementById('multiverse-overlay')?.remove();

  const tree = ledger.getMultiverseTree();
  if (tree.length === 0) {
    showToast('No timeline history yet', 'info');
    return;
  }

  const overlay = document.createElement('div');
  overlay.id = 'multiverse-overlay';
  overlay.style.cssText = `
    position: fixed; inset: 0; z-index: 10000;
    background: rgba(0, 0, 0, 0.85); backdrop-filter: blur(12px);
    display: flex; flex-direction: column; align-items: center;
    padding: 40px; overflow-y: auto;
  `;

  // Build tree HTML
  const header = `
    <div style="text-align: center; margin-bottom: 24px;">
      <h2 style="color: #e2e8f0; font-size: 1.5rem; margin: 0;">🌌 Multiverse Timeline</h2>
      <p style="color: #94a3b8; font-size: 0.85rem; margin: 8px 0 0;">
        ${tree.length} snapshots · Click to jump · 🔒 = irreversible action
      </p>
    </div>
  `;

  // Sort tree by timestamp for display
  const sorted = [...tree].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

  let rows = '';
  for (const snap of sorted) {
    const isCurrent = snap.isCurrent;
    const isLocked = snap.lockedNodeIds.length > 0;
    const hasBranches = snap.childIds.length > 1;
    const depth = ledger._getAncestorChain ? 0 : 0; // Visual indent would need tree walk

    const bg = isCurrent ? 'rgba(99, 102, 241, 0.15)' : 'rgba(30, 41, 59, 0.6)';
    const border = isCurrent ? '#6366f1' : isLocked ? '#ef4444' : '#334155';
    const cursor = isCurrent ? 'default' : 'pointer';

    rows += `
      <div class="multiverse-node" data-snap-id="${snap.id}"
           style="background: ${bg}; border: 1px solid ${border}; border-radius: 10px;
                  padding: 12px 16px; margin: 4px 0; cursor: ${cursor};
                  display: flex; align-items: center; gap: 12px; min-width: 400px;
                  transition: all 0.2s; opacity: ${isCurrent ? 1 : 0.7};"
           onmouseenter="this.style.opacity='1'; this.style.transform='translateX(4px)'"
           onmouseleave="this.style.opacity='${isCurrent ? 1 : 0.7}'; this.style.transform='none'">
        <span style="font-size: 1.2rem; flex-shrink: 0;">
          ${isCurrent ? '▶️' : isLocked ? '🔒' : hasBranches ? '🌿' : '⏺'}
        </span>
        <div style="flex: 1; min-width: 0;">
          <div style="color: ${isCurrent ? '#a5b4fc' : '#e2e8f0'}; font-weight: ${isCurrent ? '600' : '400'}; font-size: 0.9rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
            ${snap.label || 'Unnamed snapshot'}
          </div>
          <div style="color: #64748b; font-size: 0.75rem; margin-top: 2px;">
            ${new Date(snap.timestamp).toLocaleString()}
            ${hasBranches ? ` · ${snap.childIds.length} branches` : ''}
            ${isLocked ? ` · ${snap.lockedNodeIds.length} locked` : ''}
          </div>
        </div>
        ${isCurrent ? '<span style="color: #6366f1; font-size: 0.75rem; font-weight: 600;">HEAD</span>' : ''}
      </div>
    `;
  }

  overlay.innerHTML = `
    ${header}
    <div style="width: 100%; max-width: 600px;">${rows}</div>
    <button id="multiverse-close" style="
      margin-top: 24px; padding: 10px 24px; border-radius: 8px;
      background: var(--bg-elevated, #1e293b); color: #e2e8f0;
      border: 1px solid #334155; cursor: pointer; font-size: 0.9rem;
    ">Close (Esc)</button>
  `;

  document.body.appendChild(overlay);

  // Wire click-to-jump
  overlay.querySelectorAll('.multiverse-node').forEach(el => {
    el.addEventListener('click', () => {
      const targetId = el.dataset.snapId;
      if (targetId === ledger.headId) return;

      // P5: Check for temporal paradox (locked nodes in the rewind path)
      const blocker = ledger.findLockBlockingJump(targetId);
      if (blocker) {
        handleTemporalParadox(targetId, blocker);
        return;
      }

      // Safe jump
      const recipe = ledger.jumpTo(targetId);
      if (recipe) {
        currentRecipe = recipe;
        renderer.render(recipe);
        updateInspector(recipe);
        editor.setText(rebuildNarrativeText(recipe));
        updateUndoRedoButtons();
        showToast('Jumped to timeline snapshot', 'success');
        closeMultiverse();
      }
    });
  });

  // Wire close
  document.getElementById('multiverse-close')?.addEventListener('click', closeMultiverse);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeMultiverse(); });
  document.addEventListener('keydown', function escHandler(e) {
    if (e.key === 'Escape') { closeMultiverse(); document.removeEventListener('keydown', escHandler); }
  });
}

function closeMultiverse() {
  document.getElementById('multiverse-overlay')?.remove();
}

/**
 * P5: Handle temporal paradox — user is trying to jump past a 🔒 locked node.
 * Opens Interrogator-style modal offering compensating transaction.
 */
function handleTemporalParadox(targetId, blockerSnapshot) {
  const lockedNodes = blockerSnapshot.lockedNodeIds;
  const toolNames = [];

  // Find the MCP tools used by the locked nodes
  if (currentRecipe) {
    for (const nodeId of lockedNodes) {
      const node = currentRecipe.script_nodes.find(n => n.id === nodeId);
      if (node?.mcp_tool) {
        const mcpTool = (window._mcpTools || []).find(t => t.name === node.mcp_tool);
        toolNames.push({
          nodeId: node.id,
          action: node.action,
          tool: node.mcp_tool,
          compensate: mcpTool?.compensate_with || null,
        });
      }
    }
  }

  const hasCompensation = toolNames.some(t => t.compensate);

  closeMultiverse();

  // Build the paradox warning
  const paradoxMsg = toolNames.map(t => {
    const comp = t.compensate ? `\nCompensating action: ${t.compensate}` : '\n⚠️ No compensating action available';
    return `🔒 ${t.action} (${t.tool})${comp}`;
  }).join('\n\n');

  // Use the Interrogator to present the paradox
  if (hasCompensation && window._mcpRelay) {
    const confirmed = confirm(
      `⚠️ Temporal Paradox\n\n` +
      `You are attempting to rewind past irreversible real-world actions:\n\n` +
      `${paradoxMsg}\n\n` +
      `Execute compensating transactions via MCP Relay to unlock this timeline branch?`
    );

    if (confirmed) {
      // ── Gap 2 Fix: Extract historical API data for compensating tools ──
      let pending = toolNames.filter(t => t.compensate).length;
      let hasFailures = false;
      const originalHandler = window._mcpRelay.onmessage;

      for (const t of toolNames) {
        if (!t.compensate) continue;

        // Fetch the original execution event to get the real API response data
        const historicalEvents = ledger.getEventsForNode(t.nodeId);
        const lastExec = historicalEvents.find(e => e.tool_result);
        const originalData = lastExec?.tool_result?.data || {};

        window._mcpRelay.send(JSON.stringify({
          type: 'execute_tool',
          tool: t.compensate,
          request_id: uuid(),
          parameters: originalData, // e.g., { transaction_id: "txn_123" }
        }));
      }

      // ── Gap 2 Fix: Decrement pending on BOTH success and failure ──
      window._mcpRelay.onmessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.type === 'tool_result') {
          pending--;

          if (msg.success) {
            showToast(`Compensating action complete: ${msg.tool}`, 'success');
          } else {
            showToast(`Compensating action failed: ${msg.error}`, 'error');
            hasFailures = true;
          }

          // ONLY restore handler when ALL pending requests have resolved
          if (pending <= 0) {
            window._mcpRelay.onmessage = originalHandler;

            if (!hasFailures) {
              // All compensations successful — unlock and jump
              for (const nodeId of lockedNodes) {
                ledger.unlockNode(nodeId);
              }

              const recipe = ledger.jumpTo(targetId);
              if (recipe) {
                currentRecipe = recipe;
                renderer.render(recipe);
                updateInspector(recipe);
                editor.setText(rebuildNarrativeText(recipe));
                updateUndoRedoButtons();
                showToast('Timeline unlocked — jumped to snapshot', 'success');
              }
            } else {
              showToast('Some compensations failed. Timeline remains locked.', 'error');
            }
          }
        } else {
          // Pass through other messages
          originalHandler?.(event);
        }
      };
    }
  } else {
    alert(
      `🔒 Temporal Paradox — Timeline Locked\n\n` +
      `Cannot rewind past irreversible real-world actions:\n\n` +
      `${paradoxMsg}\n\n` +
      (hasCompensation
        ? `Connect to the MCP Relay to execute compensating transactions.`
        : `No compensating actions are available for these operations.`)
    );
  }
}

// ══════════════════════════════════════════════════════════════
// v1.1 ADDITION #4: GLOBAL KEYBOARD MANAGER
// ══════════════════════════════════════════════════════════════

function setupKeyboardManager() {
  document.addEventListener('keydown', (e) => {
    // Don't intercept typing in inputs/textareas/CM6
    const tag = e.target.tagName;
    const isEditing = tag === 'INPUT' || tag === 'TEXTAREA' || e.target.closest('.cm-editor');

    // Escape — dismiss any open modal
    if (e.key === 'Escape') {
      e.preventDefault();
      // Close Engine Bay
      document.getElementById('modal-engine-bay')?.classList.remove('active');
      // Close Interrogator
      document.getElementById('modal-interrogator')?.classList.remove('active');
      // Close Settings
      document.getElementById('sidebar-settings')?.classList.remove('active');
      return;
    }

    // Ctrl+Z / Cmd+Z — Undo (only when not typing)
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === 'z' && !isEditing) {
      e.preventDefault();
      performUndo();
      return;
    }

    // Ctrl+Shift+Z / Cmd+Shift+Z — Redo
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'z' && !isEditing) {
      e.preventDefault();
      performRedo();
      return;
    }

    // Ctrl+M / Cmd+M — P5: Open Multiverse Tree
    if ((e.ctrlKey || e.metaKey) && e.key === 'm' && !isEditing) {
      e.preventDefault();
      openMultiverse();
      return;
    }

    // Ctrl+Shift+Z or Ctrl+Y — Redo (Windows convention)
    if ((e.ctrlKey || e.metaKey) && e.key === 'y' && !isEditing) {
      e.preventDefault();
      performRedo();
      return;
    }

    // Spacebar — Play/Pause scrubber (only in Control Room mode, not when editing)
    if (e.key === ' ' && !isEditing && currentMode === MODES.CONTROL_ROOM) {
      e.preventDefault();
      if (scrubber) {
        scrubber._isPlaying ? scrubber.pause() : scrubber.play();
      }
      return;
    }

    // Ctrl+Enter — Accept & Execute (when preview is visible)
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !isEditing) {
      const acceptBtn = document.getElementById('btn-accept-trailer');
      if (acceptBtn && !acceptBtn.hidden) {
        e.preventDefault();
        acceptBtn.click();
      }
      return;
    }
  });
}

// ══════════════════════════════════════════════════════════════
// v2.0: DEBUGGER PANEL (Visual Breakpoints)
// ══════════════════════════════════════════════════════════════

function setupDebuggerEvents() {
  const panel = document.getElementById('debugger-panel');
  const jsonEl = document.getElementById('debugger-json');
  const errorEl = document.getElementById('debugger-error');

  function closeDebugger() {
    panel?.classList.remove('open');
    if (currentMode === MODES.DEBUGGER) {
      setMode(MODES.STUDIO);
    }
  }

  // Step Forward (▶) — Pre-Flight Trap #2: Strict JSON parse guard
  document.getElementById('btn-debugger-step')?.addEventListener('click', () => {
    const raw = jsonEl?.value || '{}';

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      // Trap #2: Invalid JSON must NOT hang the _debugResolver Promise
      if (errorEl) errorEl.textContent = `⚠ JSON Syntax Error: ${err.message}`;
      showToast('Invalid JSON — fix before stepping', 'error');
      return;
    }

    if (errorEl) errorEl.textContent = '';

    // Resume execution with the edited ContextBus (Step Over — pause on next node)
    chronicler.resumeDebug(parsed, true); // stepOver = true
    closeDebugger();
    renderer.setExecuting(null);
    showToast('▶ Step Over — pausing on next node…', 'success', 1500);
  });

  // Patch 4: Resume All (⏩) — blast through remaining DAG at full speed
  document.getElementById('btn-debugger-resume')?.addEventListener('click', () => {
    const raw = jsonEl?.value || '{}';

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      if (errorEl) errorEl.textContent = `⚠ JSON Syntax Error: ${err.message}`;
      showToast('Invalid JSON — fix before resuming', 'error');
      return;
    }

    if (errorEl) errorEl.textContent = '';

    // Resume without step-over (full speed)
    chronicler.resumeDebug(parsed, false); // stepOver = false
    closeDebugger();
    renderer.setExecuting(null);
    showToast('⏩ Resuming full execution…', 'success', 1500);
  });

  // Close button (×)
  document.getElementById('btn-debugger-close')?.addEventListener('click', () => {
    // NOTE: Closing the panel does NOT resume execution —
    // the Chronicler remains suspended on the volatile Promise.
    // The Director can re-open via Alt+Click or the node will remain paused.
    closeDebugger();
    showToast('Debugger closed — execution still paused', 'warning', 3000);
  });

  // Clear All Breakpoints (🧹)
  document.getElementById('btn-debugger-remove-all')?.addEventListener('click', () => {
    if (!currentRecipe) return;

    let count = 0;
    for (const node of currentRecipe.script_nodes) {
      if (node.isBreakpoint) {
        node.isBreakpoint = false;
        const cyNode = renderer.cy.$(`#${node.id}`);
        if (cyNode.length) {
          cyNode.data('isBreakpoint', false);
          const baseLabel = (node.mcp_tool && node.idempotent === false ? '🔒 ' : '') +
            (node.action.length > 45 ? node.action.substring(0, 42) + '…' : node.action);
          cyNode.data('label', baseLabel);
        }
        count++;
      }
    }

    showToast(`Cleared ${count} breakpoint${count !== 1 ? 's' : ''}`, 'success', 2000);

    // Patch 3: Auto-resume if currently suspended at a breakpoint
    if (currentMode === MODES.DEBUGGER && chronicler._debugResolver) {
      chronicler.resumeDebug(world.getState().context_bus, false);
      document.getElementById('debugger-panel')?.classList.remove('open');
      setMode(MODES.STUDIO);
      renderer.setExecuting(null);
      showToast('▶ Resuming execution…', 'success', 1500);
    }
  });

  // Escape key closes debugger panel
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && panel?.classList.contains('open')) {
      closeDebugger();
      showToast('Debugger closed — execution still paused', 'warning', 3000);
    }
  });
}

function setupDragAndDrop() {
  const dropZone = document.getElementById('drop-zone');
  const canvas = document.getElementById('panel-canvas');

  canvas?.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropZone?.classList.add('active');
  });

  canvas?.addEventListener('dragleave', () => {
    dropZone?.classList.remove('active');
  });

  canvas?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone?.classList.remove('active');

    const file = e.dataTransfer?.files?.[0];
    if (file && (file.name.endsWith('.recipe') || file.name.endsWith('.json'))) {
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          const recipe = JSON.parse(ev.target.result);
          currentRecipe = recipe;
          originalRecipe = deepClone(recipe);
          renderer.render(recipe);
          updateInspector(recipe);
          ledger.snapshot(recipe, 'Loaded from file');

          // Reverse-engineer narrative from script nodes
          const narrative = recipe.script_nodes
            .filter(n => !n.is_assumption)
            .map(n => n.origin_quote || n.action)
            .join('. ');
          editor.setText(narrative);

          document.getElementById('btn-preview').disabled = false;
          showToast(`Loaded: ${file.name}`, 'success');
        } catch (err) {
          showToast('Invalid recipe file', 'error');
        }
      };
      reader.readAsText(file);
    } else {
      showToast('Please drop a .recipe or .json file', 'warning');
    }
  });
}

// ══════════════════════════════════════════════════════════════
// DEMO NARRATIVE
// ══════════════════════════════════════════════════════════════

function loadDemoNarrative() {
  const demo = `Monitor my inbox, protect my sleep, wake me up only for my boss, order coffee otherwise.`;
  editor.setText(demo);
  // Trigger initial parse
  setTimeout(() => requestParse(demo), 500);
}

function resetAll() {
  currentRecipe = null;
  originalRecipe = null;
  editor.setText('');
  editor.clearHighlights();
  editor.setIdle();
  renderer?.cy?.elements().remove();
  updateInspector(null);
  setMode(MODES.STUDIO);
  updateStage(1);
  world.reset();
  ledger.clearEvents();
  document.getElementById('btn-preview').disabled = true;
  document.getElementById('chaos-deck')?.remove();
  showToast('Reset complete', 'info');
}
