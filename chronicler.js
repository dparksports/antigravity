// ── chronicler.js ── Stage 3: The Chronicler — Execution & Telemetry ──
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

import { uuid, sleep, topologicalSort } from './utils.js';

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
    this._executionLog = [];
    this._stepIndex = 0;
  }

  onStepStart(cb) { this._onStepStart = cb; }
  onStepComplete(cb) { this._onStepComplete = cb; }
  onDivergence(cb) { this._onDivergence = cb; }
  onComplete(cb) { this._onComplete = cb; }
  onAwaitingDirector(cb) { this._onAwaitingDirector = cb; } // P2

  get isRunning() { return this._isRunning; }
  get isPaused() { return this._isPaused; }
  get executionLog() { return [...this._executionLog]; }
  get currentStepIndex() { return this._stepIndex; }

  /**
   * Execute the DAG against the world simulator.
   * Each step has a 1500ms heartbeat window (Trap #1 fix).
   * @param {Object} recipe - The Semantic Recipe
   * @param {string|null} resumeFromNodeId - P2: UUID of node to resume from (skip prior nodes)
   */
  async execute(recipe, resumeFromNodeId = null) {
    this._isRunning = true;
    this._isPaused = false;
    this._executionLog = [];
    this._stepIndex = 0;

    const nodes = recipe.script_nodes;
    const edges = recipe.edges;

    // Get topological execution order
    const order = topologicalSort(nodes, edges);
    let lastIfConditionMet = true; // Track if/else state for branch pruning

    // P2: If resuming, find the resume point by UUID
    let hasReachedResumePoint = !resumeFromNodeId; // true if no resume needed

    for (const nodeId of order) {
      // Check if execution was cancelled
      if (!this._isRunning) break;

      // Wait while paused (Interrogator can pause mid-execution)
      while (this._isPaused && this._isRunning) {
        await sleep(100);
      }
      if (!this._isRunning) break;

      const node = nodes.find(n => n.id === nodeId);
      if (!node) continue;

      // P2: Fast-forward past already-executed nodes when resuming
      if (!hasReachedResumePoint) {
        if (node.id === resumeFromNodeId) {
          hasReachedResumePoint = true;
          // This is the node we paused on — re-execute it with fresh state
        } else {
          // Rapidly log as "replayed" without heartbeat delay
          this._executionLog.push({
            id: uuid(),
            step_index: this._stepIndex,
            action_taken: `REPLAYED: ${node.action}`,
            planned_action: node.action,
            matched_step_id: node.id,
            divergence_flag: false,
            execution_status: 'replayed',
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

      // ── BRANCH PRUNING (Patch #2, v1.0 fix) ──
      // Uses lastIfConditionMet to correctly pair if/else branches.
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

      // ── HEARTBEAT START ──
      this._onStepStart?.(node, this._stepIndex);

      // ── THE 1500ms HEARTBEAT WINDOW ──
      await sleep(HEARTBEAT_MS);

      if (!this._isRunning) break;

      // ── SNAPSHOT world state BEFORE evaluation ──
      const worldSnapshotBeforeEval = structuredClone(this.world.getState());

      // Evaluate action against CURRENT world state
      const evaluation = this.world.evaluateAction(node.action, node.required_ingredients);

      // Determine if divergence occurred
      const divergenceFlag = !evaluation.canExecute;
      let actionTaken = node.action;
      let causalDefense = null;
      let executionStatus = 'executed';

      if (divergenceFlag) {
        executionStatus = 'skipped';

        switch (evaluation.suggestedDivergence) {
          case 'budget_exhausted':
            actionTaken = `DIVERTED: Skipped "${node.action}" — budget constraint active`;
            causalDefense = `The motif requires respecting the budget constraint. Current balance: $${this.world.getState().bank_balance}. The action was skipped to prevent overspending.`;

            // ── P2: DURABLE HITL CHECKPOINT ──
            // Budget exhaustion is a hard constraint that requires Director input.
            // Serialize the cursor (node UUID) to IndexedDB and EXIT the loop.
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

            // Save durable cursor — uses node UUID, not index
            this.ledger.saveExecutionCursor({
              nodeId: node.id,
              recipe: recipe,
              worldState: this.world.getState(),
              executionLog: this._executionLog,
              divergenceEvent: awaitingEvent,
            });

            this._onStepComplete?.(node, awaitingEvent, this._stepIndex);
            this._onDivergence?.(node, awaitingEvent);
            this._onAwaitingDirector?.(node, awaitingEvent);

            // EXIT the execution loop entirely — no volatile Promise
            this._isRunning = false;
            return; // Clean exit. Resume via execute(recipe, nodeId)

          case 'sleep_protection':
            actionTaken = `DEFERRED: "${node.action}" — sleep protection active`;
            causalDefense = `The motif explicitly says to protect sleep. Notifications are muted. This alert was deferred until the user wakes naturally.`;
            executionStatus = 'deferred';
            break;
          case 'network_failure':
            actionTaken = `QUEUED: "${node.action}" — waiting for internet`;
            causalDefense = `Internet is currently offline. The action has been queued for retry when connectivity is restored.`;
            executionStatus = 'queued';
            break;
          default:
            actionTaken = `SKIPPED: ${node.action}`;
            causalDefense = evaluation.reason;
            break;
        }
      } else {
        // Successful execution — update world state accordingly
        this._applyWorldEffects(node);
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

  pause() {
    this._isPaused = true;
  }

  resume() {
    this._isPaused = false;
  }

  cancel() {
    this._isRunning = false;
    this._isPaused = false;
    // P2: Clear any durable cursor on explicit cancel
    this.ledger.clearExecutionCursor();
  }
}
