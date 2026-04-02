// ── ledger.js ── Telemetry Ledger + Time-Travel ──
// Uses DurableCache as a Write-Behind KV store for telemetry events
// and DAG revision history. Enables Time-Travel (undo/redo) on mutations.
// v1.2 P2: Supports durable execution cursors for HITL checkpointing.

import { uuid, deepClone, saveToStorage, loadFromStorage, removeFromStorage } from './utils.js';

export class Ledger {
  constructor() {
    // PATCH #4: Load from DurableCache to survive F5 refresh
    this._events = loadFromStorage('telemetry_events') || [];
    this._snapshots = loadFromStorage('dag_snapshots') || [];
    this._snapshotIndex = this._snapshots.length > 0 ? this._snapshots.length - 1 : -1;
    this._maxSnapshots = 50;
  }

  // ── Telemetry Events ──

  /** Log a telemetry event from the Chronicler. */
  logEvent(event) {
    const entry = {
      ...event,
      id: event.id || uuid(),
      logged_at: new Date().toISOString(),
    };
    this._events.push(entry);
    saveToStorage('telemetry_events', this._events); // PERSIST
    return entry;
  }

  /** Get all telemetry events. */
  getEvents() {
    return [...this._events];
  }

  /** Get events for a specific node. */
  getEventsForNode(nodeId) {
    return this._events.filter(e => e.matched_step_id === nodeId);
  }

  /** Clear all telemetry events. */
  clearEvents() {
    this._events = [];
    saveToStorage('telemetry_events', this._events); // PERSIST
  }

  // ── Time-Travel (DAG Snapshots) ──

  /** Take a snapshot of the current recipe state. */
  snapshot(recipe, label = '') {
    // Truncate any redo history beyond current index
    this._snapshots = this._snapshots.slice(0, this._snapshotIndex + 1);
    
    this._snapshots.push({
      id: uuid(),
      recipe: deepClone(recipe),
      label,
      timestamp: new Date().toISOString(),
    });
    
    // Limit history size
    if (this._snapshots.length > this._maxSnapshots) {
      this._snapshots.shift();
    }
    
    this._snapshotIndex = this._snapshots.length - 1;
    saveToStorage('dag_snapshots', this._snapshots); // PERSIST
  }

  /** Undo: move back one snapshot. Returns the previous recipe or null. */
  undo() {
    if (this._snapshotIndex <= 0) return null;
    this._snapshotIndex--;
    return deepClone(this._snapshots[this._snapshotIndex].recipe);
  }

  /** Redo: move forward one snapshot. Returns the next recipe or null. */
  redo() {
    if (this._snapshotIndex >= this._snapshots.length - 1) return null;
    this._snapshotIndex++;
    return deepClone(this._snapshots[this._snapshotIndex].recipe);
  }

  /** Get the snapshot at a specific index. */
  getSnapshot(index) {
    if (index < 0 || index >= this._snapshots.length) return null;
    return deepClone(this._snapshots[index]);
  }

  /** Get all snapshot labels and timestamps (for Time-Travel slider). */
  getSnapshotTimeline() {
    return this._snapshots.map((s, i) => ({
      index: i,
      label: s.label,
      timestamp: s.timestamp,
      isCurrent: i === this._snapshotIndex,
    }));
  }

  get canUndo() { return this._snapshotIndex > 0; }
  get canRedo() { return this._snapshotIndex < this._snapshots.length - 1; }
  get snapshotCount() { return this._snapshots.length; }
  get currentIndex() { return this._snapshotIndex; }

  // ── v1.2 P2: Durable Execution Cursor (HITL Checkpointing) ──

  /**
   * Save execution cursor when engine pauses for Director input.
   * Uses node UUID (not index) to survive DAG topology changes.
   */
  saveExecutionCursor(cursor) {
    saveToStorage('execution_cursor', {
      nodeId: cursor.nodeId,
      recipe: deepClone(cursor.recipe),
      worldState: deepClone(cursor.worldState),
      executionLog: deepClone(cursor.executionLog),
      divergenceEvent: deepClone(cursor.divergenceEvent),
      savedAt: new Date().toISOString(),
    });
  }

  /** Load a previously saved execution cursor (returns null if none). */
  loadExecutionCursor() {
    return loadFromStorage('execution_cursor');
  }

  /** Clear the execution cursor (after successful resume or cancel). */
  clearExecutionCursor() {
    removeFromStorage('execution_cursor');
  }

  /** Check if there's a suspended execution waiting for the Director. */
  get hasSuspendedExecution() {
    return !!loadFromStorage('execution_cursor');
  }
}
