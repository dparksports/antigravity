// ── chronicler.js ── Stage 3: The Chronicler — Execution & Telemetry ──
// v1.2.3: Telemetry Stitching, Intelligent Fast-Forward, Branch State Continuity
// Walks the DAG in topological order, executing steps against the
// WorldSimulator. Emits structured telemetry events to the Ledger.
// THE GOLDEN RULE: Every action is logged, including skips and reorders.
//
// TRAP #1 FIX (Velocity vs. Chaos): The Heartbeat.
// 1500ms artificial latency between each node gives the Director
// a human-scale window to inject Chaos Deck mutations mid-flight.
//
// v1.2 P2: Durable HITL Checkpointing.
// When a hard constraint causes AWAITING_DIRECTOR, the engine serializes
// the cursor (node UUID) to IndexedDB and exits cleanly. No volatile Promises.

import { uuid, sleep, topologicalSort, deepClone } from './utils.js';
import { WorldSimulator } from './world-simulator.js'; // Static import (no hot-loop penalty)
import { saveToStorage } from './utils.js'; // v2.0: Persist debug RAM edits

const HEARTBEAT_MS = 1500; // Per-node execution window

export class Chronicler {
  constructor(worldSimulator, ledger) {
    this.world = worldSimulator;
    this.ledger = ledger;
    this._isRunning = false;
    this._isPaused = false;
    this._onStepStart = null;
    this._onStepComplete = null;
    this._onDivergence = null;
    this._onComplete = null;
    this._onAwaitingDirector = null; // P2: HITL callback
    this._onAwaitingDebug = null;    // v2.0: Breakpoint callback
    this._debugResolver = null;      // v2.0: Volatile debug Promise resolver
    this._isStepping = false;        // v2.0: Step-over mode (pause after each node)
    this._onAwaitingAutonomy = null;  // v2.0 P3: Auto-heal callback
    this._autonomyResolver = null;   // v2.0 P3: Volatile auto-heal Promise resolver
    this._onAwaitingEvent = null;     // v3.0 P3: Event trigger callback
    this._eventResolver = null;      // v3.0 P3: Volatile event Promise resolver
    this._executionLog = [];
    this._stepIndex = 0;
  }

  onStepStart(cb) { this._onStepStart = cb; }
  onStepComplete(cb) { this._onStepComplete = cb; }
  onDivergence(cb) { this._onDivergence = cb; }
  onComplete(cb) { this._onComplete = cb; }
  onAwaitingDirector(cb) { this._onAwaitingDirector = cb; } // P2
  onAwaitingDebug(cb) { this._onAwaitingDebug = cb; }       // v2.0
  onAwaitingAutonomy(cb) { this._onAwaitingAutonomy = cb; }  // v2.0 P3
  onAwaitingEvent(cb) { this._onAwaitingEvent = cb; }        // v3.0 P3

  get isRunning() { return this._isRunning; }
  get isPaused() { return this._isPaused; }
  get executionLog() { return [...this._executionLog]; }
  get currentStepIndex() { return this._stepIndex; }

  /**
   * Execute the DAG against the world simulator.
   * Each step has a 1500ms heartbeat window (Trap #1 fix).
   * @param {Object} recipe - The Semantic Recipe
   * @param {Object|null} resumeCursor - P2: Full cursor object from ledger (not just nodeId)
   */
  async execute(recipe, resumeCursor = null) {
    this._isRunning = true;
    this._isPaused = false;
    this._currentRecipe = recipe; // v2.0 P3: Stash for resumeAutonomy() access
    this._healTracker = new Set(); // Trap 1 fix: Ephemeral heal state (never persisted to snapshots)

    // v3.0 Pre-Flight: Clear ephemeral trigger states on fresh execution.
    // Without this, _triggerFired survives across runs and bypasses AWAITING_EVENT.
    if (!resumeCursor && recipe && recipe.script_nodes) {
      for (const n of recipe.script_nodes) {
        delete n._triggerFired;
      }
    }

    // ── P2 PATCH 1: TELEMETRY STITCHING ──
    // Hydrate from historical log instead of generating fake events
    if (resumeCursor) {
      this._executionLog = deepClone(resumeCursor.executionLog || []);
      // Pop the 'awaiting_director' event so we can cleanly overwrite with success
      if (this._executionLog.length > 0 &&
          this._executionLog[this._executionLog.length - 1].execution_status === 'awaiting_director') {
        this._executionLog.pop();
      }
      this._stepIndex = this._executionLog.length;
    } else {
      this._executionLog = [];
      this._stepIndex = 0;
    }

    const nodes = recipe.script_nodes;
    const edges = recipe.edges;

    // Get topological execution order
    const order = topologicalSort(nodes, edges);

    // Restore branch state from cursor (prevents else-branch corruption on resume)
    let lastIfConditionMet = resumeCursor ? (resumeCursor.lastIfConditionMet ?? true) : true;

    // P2: Build set of historically executed node IDs for intelligent fast-forward
    let hasReachedResumePoint = !resumeCursor;
    const historicalNodeIds = resumeCursor
      ? new Set(this._executionLog.map(e => e.matched_step_id))
      : new Set();

    // ── FIX: Use indexed loop so auto-heal can rewind with i-- ──
    for (let i = 0; i < order.length; i++) {
      const nodeId = order[i];
      if (!this._isRunning) break;

      while (this._isPaused && this._isRunning) {
        await sleep(100);
      }
      if (!this._isRunning) break;

      const node = nodes.find(n => n.id === nodeId);
      if (!node) continue;

      // ── P2 PATCH 2: INTELLIGENT FAST-FORWARD ──
      // Only skip nodes that exist in the historical log.
      // Newly inserted upstream nodes (from Director's Note mutations) fall through to execute.
      if (!hasReachedResumePoint) {
        if (node.id === resumeCursor.nodeId) {
          hasReachedResumePoint = true;
          // Target reached — resume normal execution from this node
        } else if (historicalNodeIds.has(node.id)) {
          // Node was historically executed — silently skip (real telemetry preserved)
          continue;
        }
        // If not in history AND not the target, this is a newly injected node.
        // Fall through to normal execution below.
      }

      // ── P3: TEMPORAL FAST-FORWARD (Must run BEFORE Branch Pruning) ──
      // If node has a temporal condition ("wait until 10 AM", "wait 30 minutes"),
      // fast-forward time in discrete 5-minute ticks FIRST, so that
      // evaluateCondition in the Branch Pruning block sees the correct time.
      if (node.condition && node.condition.condition) {
        const condStr = node.condition.condition.toLowerCase();
        const timeMatch = condStr.match(/(?:wait|delay|pause|after|at)\s+(.+)/i);
        if (timeMatch) {
          const targetMinutes = WorldSimulator.parseTimeToMinutes(
            timeMatch[1], this.world.state.time_minutes
          );
          if (targetMinutes !== null && this.world.state.time_minutes < targetMinutes) {
            this._onStepStart?.(node, this._stepIndex);
            const triggeredEvents = await this.world.advanceToTime(targetMinutes, (time, triggers) => {
              if (triggers.length > 0) {
                this._onDivergence?.({ action: `Scheduled trigger at ${time}` }, triggers[0]);
              }
            });
            for (const evt of triggeredEvents) this.ledger.logEvent(evt);
          }
        }
      }

      // ── BRANCH PRUNING (Patch #2, v1.0 fix) ──
      // Because temporal fast-forward has already advanced time,
      // evaluateCondition will now correctly return TRUE for temporal conditions.
      if (node.condition) {
        let shouldExecute = true;

        if (node.condition.type === 'if') {
          const conditionMet = this.world.evaluateCondition(node.condition);
          lastIfConditionMet = conditionMet;
          shouldExecute = conditionMet;
        } else if (node.condition.type === 'else') {
          shouldExecute = !lastIfConditionMet;
        }

        if (!shouldExecute) {
          this._executionLog.push({
            id: uuid(),
            step_index: this._stepIndex,
            action_taken: `BYPASSED: ${node.condition.type} branch not taken`,
            planned_action: node.action,
            matched_step_id: node.id,
            divergence_flag: false,
            execution_status: 'bypassed',
            causal_defense: null,
            world_state_before: structuredClone(this.world.getState()),
            world_state_after: structuredClone(this.world.getState()),
            timestamp: new Date().toISOString(),
            origin_quote: node.origin_quote,
            is_assumption: node.is_assumption,
          });

          this._onStepComplete?.(node, this._executionLog[this._executionLog.length - 1], this._stepIndex);
          this._stepIndex++;
          continue;
        }
      }

      // ── v2.0: VISUAL BREAKPOINT CHECK ──
      // Ephemeral session pause via volatile Promise (NOT a durable cursor).
      // If F5 is hit, the Promise evaporates and execution reverts to last checkpoint.
      // Patch 4: Also triggers on _isStepping (step-over mode).
      if (node.isBreakpoint || this._isStepping) {
        this._isStepping = false; // Reset immediately — single-step only
        this._onStepStart?.(node, this._stepIndex);
        this._onAwaitingDebug?.(node, this.world.getState().context_bus);

        // Suspend execution until resumeDebug() is called
        await new Promise(resolve => { this._debugResolver = resolve; });
        this._debugResolver = null;

        if (!this._isRunning) break;
      }

      // ── v3.0 P3: EVENT-DRIVEN TRIGGER SUSPENSION ──
      // If this node is a trigger (event listener), suspend execution
      // until the Director or MCP Relay pushes an event payload.
      if (node.is_trigger && !node._triggerFired) {
        this._onAwaitingEvent?.(node);
        await new Promise(resolve => { this._eventResolver = resolve; });
        this._eventResolver = null;
        if (!this._isRunning) break;
      }

      // ── HEARTBEAT START ──
      this._onStepStart?.(node, this._stepIndex);

      // ── THE 1500ms HEARTBEAT WINDOW ──
      await sleep(HEARTBEAT_MS);

      if (!this._isRunning) break;

      // ── SNAPSHOT world state BEFORE evaluation ──
      const worldSnapshotBeforeEval = structuredClone(this.world.getState());

      // ── P4/P5 Gap 1 Fix: MCP TOOL EXECUTION ──
      // If node maps to an MCP tool AND the relay is connected, execute for real.
      // Otherwise fall back to the mock WorldSimulator.evaluateAction().

      let divergenceFlag = false;
      let actionTaken = node.action;
      let causalDefense = null;
      let executionStatus = 'executed';
      let mcpToolResult = null;

      if (node.mcp_tool && typeof globalThis !== 'undefined' && globalThis._mcpRelay?.readyState === 1) {
        // ── LIVE MCP TOOL EXECUTION ──
        try {
          // P6: Hydrate ContextBus variables in parameters via {{nodeId.output.key}} templates
          const params = this._hydrateParams(node.parameters || {});

          const mcpResult = await new Promise((resolve, reject) => {
            const reqId = uuid();
            const handler = (event) => {
              try {
                const msg = JSON.parse(event.data);
                if (msg.type === 'tool_result' && msg.request_id === reqId) {
                  globalThis._mcpRelay.removeEventListener('message', handler);
                  resolve(msg);
                }
              } catch (e) { /* ignore parse errors from other messages */ }
            };
            globalThis._mcpRelay.addEventListener('message', handler);
            globalThis._mcpRelay.send(JSON.stringify({
              type: 'execute_tool',
              tool: node.mcp_tool,
              request_id: reqId,
              parameters: params,
            }));

            // 15s timeout to prevent hanging
            setTimeout(() => {
              globalThis._mcpRelay.removeEventListener('message', handler);
              reject(new Error('MCP Tool Execution Timeout (15s)'));
            }, 15000);
          });

          if (mcpResult.success) {
            // Trap 2 fix: Flag healed nodes in telemetry for Director transparency
            const healPrefix = node._wasHealed ? '[🤖 AUTO-HEALED] ' : '';
            delete node._wasHealed;
            actionTaken = `${healPrefix}[REAL-WORLD: ${node.mcp_tool}] Executed`;
            divergenceFlag = false;
            executionStatus = 'executed';
            mcpToolResult = mcpResult.result;

            // P6: Store output in ContextBus for downstream data flow
            if (mcpToolResult) {
              const ctxBus = this.world.state.context_bus || {};
              ctxBus[node.id] = { output: mcpToolResult };
              this.world.mutate('context_bus', ctxBus, 'mcp_tool_output');
            }

            // 🔒 P5: LOCK NON-IDEMPOTENT NODES IN THE MULTIVERSE
            if (mcpResult.idempotent === false || node.idempotent === false) {
              this.ledger.lockNode(node.id);
            }

            this._applyWorldEffects(node);
          } else {
            // ── v2.0 P3: AUTONOMOUS HEALING ATTEMPT ──
            // If the tool fails and we haven't retried yet, ask the LLM to auto-correct.
            // Trap 1 fix: Use ephemeral Set instead of mutating node directly
            // (node mutations persist to DurableCache snapshots → poisoned on Undo/Redo)
            if (!this._healTracker.has(node.id)) {
              this._healTracker.add(node.id);
              this._onAwaitingAutonomy?.(node, mcpResult.error, this.world.getState().context_bus);

              // Suspend execution until resumeAutonomy() is called
              await new Promise(resolve => { this._autonomyResolver = resolve; });
              this._autonomyResolver = null;

              if (!this._isRunning) break;

              // If auto-heal provided new parameters, retry this node
              if (node._healedParams) {
                node.parameters = node._healedParams;
                delete node._healedParams;
                // Trap 2 fix: Flag for telemetry transparency
                node._wasHealed = true;
                // FIX: Rewind the actual loop index, NOT _stepIndex.
                i--;
                continue; // Loop back to retry the EXACT SAME node
              }
            }

            // Auto-heal exhausted or not attempted — fall through to divergence
            divergenceFlag = true;
            executionStatus = 'skipped';
            causalDefense = `MCP Tool '${node.mcp_tool}' failed: ${mcpResult.error}`;
          }
        } catch (err) {
          divergenceFlag = true;
          executionStatus = 'skipped';
          causalDefense = err.message;
        }
      } else {
        // ── FALLBACK: Mock WorldSimulator evaluation ──
        const evaluation = this.world.evaluateAction(node.action, node.required_ingredients);
        divergenceFlag = !evaluation.canExecute;

        if (divergenceFlag) {
          executionStatus = 'skipped';

          switch (evaluation.suggestedDivergence) {
            case 'budget_exhausted':
              actionTaken = `DIVERTED: Skipped "${node.action}" — budget constraint active`;
              causalDefense = `The motif requires respecting the budget constraint. Current balance: $${this.world.getState().bank_balance}. The action was skipped to prevent overspending.`;

              // ── P2: DURABLE HITL CHECKPOINT ──
              executionStatus = 'awaiting_director';
              actionTaken = `AWAITING DIRECTOR: "${node.action}" — budget exhausted ($${this.world.getState().bank_balance})`;

              const awaitingEvent = {
                id: uuid(),
                step_index: this._stepIndex,
                action_taken: actionTaken,
                planned_action: node.action,
                matched_step_id: node.id,
                divergence_flag: true,
                execution_status: 'awaiting_director',
                causal_defense: causalDefense,
                world_state_before: worldSnapshotBeforeEval,
                world_state_after: structuredClone(this.world.getState()),
                timestamp: new Date().toISOString(),
                origin_quote: node.origin_quote,
                is_assumption: node.is_assumption,
              };

              this._executionLog.push(awaitingEvent);
              this.ledger.logEvent(awaitingEvent);

              this.ledger.saveExecutionCursor({
                nodeId: node.id,
                recipe: recipe,
                worldState: this.world.getState(),
                executionLog: this._executionLog,
                divergenceEvent: awaitingEvent,
                lastIfConditionMet: lastIfConditionMet,
              });

              this._onStepComplete?.(node, awaitingEvent, this._stepIndex);
              this._onDivergence?.(node, awaitingEvent);
              this._onAwaitingDirector?.(node, awaitingEvent);

              this._isRunning = false;
              return;

            case 'sleep_protection':
              actionTaken = `DEFERRED: "${node.action}" — sleep protection active`;
              causalDefense = `The motif explicitly says to protect sleep. Notifications are muted.`;
              executionStatus = 'deferred';
              break;
            case 'network_failure':
              actionTaken = `QUEUED: "${node.action}" — waiting for internet`;
              causalDefense = `Internet is currently offline. The action has been queued for retry.`;
              executionStatus = 'queued';
              break;
            default:
              actionTaken = `SKIPPED: ${node.action}`;
              causalDefense = evaluation.reason;
              break;
          }
        } else {
          this._applyWorldEffects(node);
        }
      }

      // ── EMIT TELEMETRY EVENT (THE GOLDEN RULE) ──
      const telemetryEvent = {
        id: uuid(),
        step_index: this._stepIndex,
        action_taken: actionTaken,
        planned_action: node.action,
        matched_step_id: node.id,
        divergence_flag: divergenceFlag,
        execution_status: executionStatus,
        causal_defense: causalDefense,
        world_state_before: worldSnapshotBeforeEval,
        world_state_after: structuredClone(this.world.getState()),
        timestamp: new Date().toISOString(),
        origin_quote: node.origin_quote,
        is_assumption: node.is_assumption,
        tool_result: mcpToolResult,  // P4: Store API response for compensating txns
      };

      this._executionLog.push(telemetryEvent);
      this.ledger.logEvent(telemetryEvent);

      this._onStepComplete?.(node, telemetryEvent, this._stepIndex);

      if (divergenceFlag) {
        this._onDivergence?.(node, telemetryEvent);
      }

      this._stepIndex++;
    }

    this._isRunning = false;
    this._onComplete?.(this._executionLog);
  }

  _applyWorldEffects(node) {
    const action = node.action.toLowerCase();

    if (action.includes('order') && action.includes('coffee')) {
      this.world.mutate('coffee_ordered', true, 'execution');
    }
    if (action.includes('wake') || action.includes('alarm')) {
      this.world.mutate('sleep_status', 'awake', 'execution');
      this.world.mutate('notifications_muted', false, 'execution');
    }
    if (action.includes('mute') || action.includes('silence') || action.includes('protect')) {
      this.world.mutate('notifications_muted', true, 'execution');
    }
    if (action.includes('monitor') || action.includes('check') || action.includes('scan')) {
      // Monitoring is a continuous action — no state mutation
    }
  }

  /**
   * P6: Hydrate {{nodeId.output.key}} templates in MCP tool parameters.
   * Reads from WorldSimulator's context_bus (persisted, survives F5).
   */
  _hydrateParams(params) {
    const ctxBus = this.world.state.context_bus || {};
    const json = JSON.stringify(params);

    const hydrated = json.replace(/\{\{([^}]+)\}\}/g, (match, path) => {
      // Path format: nodeId.output.key
      const parts = path.trim().split('.');
      let value = ctxBus;
      for (const part of parts) {
        if (value && typeof value === 'object') {
          value = value[part];
        } else {
          return match; // Can't resolve — leave template in place
        }
      }
      return typeof value === 'string' ? value : JSON.stringify(value);
    });

    try {
      return JSON.parse(hydrated);
    } catch {
      return params; // If hydration broke JSON, return original
    }
  }

  /**
   * v2.0: Resume from a Visual Breakpoint.
   * Forcefully overwrites the ContextBus RAM and persists to IndexedDB
   * (Pre-Flight Trap #3: Amnesia Trap — prevents cache desync).
   * @param {Object} newContextBus - The edited ContextBus JSON
   * @param {boolean} stepOver - If true, pause again on the NEXT node (step-over mode)
   */
  resumeDebug(newContextBus, stepOver = false) {
    this.world.state.context_bus = newContextBus;
    // Force the DurableCache to flush this manual edit to disk
    saveToStorage('world_state', this.world.state);
    this.world._notify?.(); // Update UI subscribers

    // Patch 4: Step-over mode — pause again on the very next node
    this._isStepping = stepOver;

    if (this._debugResolver) {
      this._debugResolver();
      this._debugResolver = null;
    }
  }

  pause() {
    this._isPaused = true;
  }

  resume() {
    this._isPaused = false;
  }

  /**
   * v2.0 P3: Resume from an Autonomous Healing attempt.
   * v2.0.1: Accept nodeId for exact-match targeting (Amnesiac Healer fix).
   */
  resumeAutonomy(newParameters, nodeId = null) {
    if (newParameters && nodeId) {
      // Exact-match: find the node by ID directly
      const node = this._currentRecipe?.script_nodes?.find(n => n.id === nodeId);
      if (node) {
        node._healedParams = newParameters;
      }
    } else if (newParameters) {
      // Fallback: first node in healTracker without params (legacy compat)
      const nodes = this._currentRecipe?.script_nodes;
      if (nodes) {
        for (const n of nodes) {
          if (this._healTracker.has(n.id) && !n._healedParams) {
            n._healedParams = newParameters;
            break;
          }
        }
      }
    }

    if (this._autonomyResolver) {
      this._autonomyResolver();
      this._autonomyResolver = null;
    }
  }

  cancel() {
    this._isRunning = false;
    this._isPaused = false;
    // Patch 1: Unblock suspended debug loops (Zombie Promise fix)
    if (this._debugResolver) {
      this._debugResolver();
      this._debugResolver = null;
    }
    // P3: Unblock autonomous heal Promises
    if (this._autonomyResolver) {
      this._autonomyResolver();
      this._autonomyResolver = null;
    }
    // v3.0 P3: Unblock event trigger Promises
    if (this._eventResolver) {
      this._eventResolver();
      this._eventResolver = null;
    }
    this._isStepping = false;
    // P2: Clear any durable cursor on explicit cancel
    this.ledger.clearExecutionCursor();
  }

  /**
   * v3.0 P3 / v4.0 P1: Resume from an event trigger suspension.
   * Called when the Director fires a mock event, or the MCP Relay delivers a webhook payload.
   * @param {Object} eventPayload - Data from the event source (stored in ContextBus)
   * @param {string|null} nodeId - Optional: validate that the webhook targets the correct trigger
   */
  resumeEvent(eventPayload = {}, nodeId = null) {
    // Trap 19 fix: Abort if the engine is not actively awaiting an event.
    // Without this, stale webhooks corrupt the ContextBus before execute() clears _triggerFired.
    if (!this._eventResolver) {
      console.warn('[WEBHOOK] Event received but engine is not listening. Dropping payload.');
      return;
    }

    // Store event data in ContextBus so downstream nodes can access it
    if (eventPayload && this._currentRecipe) {
      const triggerNode = this._currentRecipe.script_nodes?.find(n => n.is_trigger);
      if (!triggerNode) return;

      // v4.0.1: Validate nodeId if provided (prevents cross-node event injection)
      if (nodeId && triggerNode.id !== nodeId) {
        console.warn(`[WEBHOOK] nodeId mismatch: expected ${triggerNode.id}, got ${nodeId}. Ignoring.`);
        return;
      }

      const ctxBus = this.world.state.context_bus || {};
      ctxBus[triggerNode.id] = { output: eventPayload };
      this.world.mutate('context_bus', ctxBus, 'trigger_event');
      triggerNode._triggerFired = true;
    }

    if (this._eventResolver) {
      this._eventResolver();
      this._eventResolver = null;
    }
  }
}
