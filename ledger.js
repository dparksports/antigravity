// ── ledger.js ── Telemetry Ledger + Time-Travel ──
// Uses localStorage as a simple Key-Value store for telemetry events
// and DAG revision history. Enables Time-Travel (undo/redo) on mutations.

import { uuid, deepClone } from './utils.js';

export class Ledger {
  constructor() {
    this._events = [];       // Telemetry event log
    this._snapshots = [];    // DAG state snapshots for time-travel
    this._snapshotIndex = -1;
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
}
