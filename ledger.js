// ── ledger.js ── Telemetry Ledger + Multiverse Time-Travel ──
// v1.2.5 P5: DAG-based snapshot tree (Git for Reality).
// Snapshots have parentId pointers — abandoned futures survive.
// HEAD pointer navigates branches. No destructive slice().
//
// Uses DurableCache as Write-Behind KV store.
// Supports durable execution cursors for HITL checkpointing (P2).

import { uuid, deepClone, saveToStorage, loadFromStorage, removeFromStorage } from './utils.js';

export class Ledger {
  constructor() {
    // Load from DurableCache to survive F5 refresh
    this._events = loadFromStorage('telemetry_events') || [];

    // P5: DAG-based snapshot tree (replaces linear array)
    this._snapshotMap = new Map(); // id → snapshot object
    this._rootId = null;           // First snapshot in the tree
    this._headId = null;           // Current HEAD pointer (replaces _snapshotIndex)
    this._maxSnapshots = 100;

    // Hydrate from storage
    const saved = loadFromStorage('dag_snapshots_v2');
    if (saved && saved.snapshots) {
      for (const snap of saved.snapshots) {
        this._snapshotMap.set(snap.id, snap);
      }
      this._rootId = saved.rootId || null;
      this._headId = saved.headId || null;
    }

    // Backwards compatibility: migrate linear array if present
    if (this._snapshotMap.size === 0) {
      const legacy = loadFromStorage('dag_snapshots');
      if (legacy && legacy.length > 0) {
        this._migrateLinearSnapshots(legacy);
      }
    }

    // v4.0 P3: Branch Management (Git for Recipes)
    const branchData = loadFromStorage('dag_branches');
    this._branches = new Map(branchData?.entries || [['main', this._rootId]]);
    this._currentBranch = branchData?.current || 'main';
    // Ensure main always exists
    if (!this._branches.has('main')) {
      this._branches.set('main', this._rootId);
    }

    // v2.0 P2: Episodic Memory — global Director preferences (cross-recipe RAG)
    this._episodicMemories = loadFromStorage('episodic_memories') || [];

    // v5.0 P3: Yjs CRDT integration
    this.yMap = null;
  }

  // ── v5.0 P3: CRDT Network Sync ──

  /**
   * Bind this Ledger to a Yjs document for distributed replication.
   * Remote commits and branch ops automatically hydrate the local tree.
   */
  setYDoc(ydoc) {
    this.yMap = ydoc.getMap('ledger');
    this.yMap.observe(event => {
      if (event.keysChanged.has('snapshots')) {
        const remoteSnaps = this.yMap.get('snapshots');
        if (remoteSnaps) this._snapshotMap = new Map(remoteSnaps);
      }
      if (event.keysChanged.has('branches')) {
        const remoteBranches = this.yMap.get('branches');
        if (remoteBranches) {
          this._branches = new Map(remoteBranches);
          // Trap 22 fix: Sync local HEAD pointer to prevent undo from wrong position
          if (this._branches.has(this._currentBranch)) {
            this._headId = this._branches.get(this._currentBranch);
          }
          if (window._refreshBranchSelector) window._refreshBranchSelector();
        }
      }
    });
  }

  // ── v2.0: Episodic Memory (Global Director Preferences) ──

  /**
   * Save a Director's Note as a global episodic memory.
   * Enforces FIFO max size to prevent LLM context window bloat.
   */
  saveMemory(noteText) {
    const MAX_MEMORIES = 20;
    this._episodicMemories.push({
      text: noteText,
      savedAt: new Date().toISOString(),
    });
    // FIFO: prune oldest if over limit
    while (this._episodicMemories.length > MAX_MEMORIES) {
      this._episodicMemories.shift();
    }
    saveToStorage('episodic_memories', this._episodicMemories);
  }

  /**
   * Retrieve all episodic memories (for LLM prompt injection).
   */
  getMemories() {
    return [...this._episodicMemories];
  }

  /**
   * v2.0.1: Remove a single memory by index.
   */
  removeMemory(index) {
    if (index >= 0 && index < this._episodicMemories.length) {
      this._episodicMemories.splice(index, 1);
      saveToStorage('episodic_memories', this._episodicMemories);
    }
  }

  /**
   * v2.0.1: Clear all episodic memories.
   */
  clearMemories() {
    this._episodicMemories = [];
    saveToStorage('episodic_memories', this._episodicMemories);
  }

  // ── Telemetry Events ──

  logEvent(event) {
    const entry = {
      ...event,
      id: event.id || uuid(),
      logged_at: new Date().toISOString(),
    };
    this._events.push(entry);
    saveToStorage('telemetry_events', this._events);
    return entry;
  }

  getEvents() { return [...this._events]; }

  getEventsForNode(nodeId) {
    return this._events.filter(e => e.matched_step_id === nodeId);
  }

  clearEvents() {
    this._events = [];
    saveToStorage('telemetry_events', this._events);
  }

  // ══════════════════════════════════════════════════════════════
  // P5: DAG-BASED SNAPSHOT TREE (Git for Reality)
  // ══════════════════════════════════════════════════════════════

  /**
   * Take a snapshot. Creates a new node in the DAG tree.
   * parentId = current HEAD. Abandoned futures are preserved.
   */
  snapshot(recipe, label = '') {
    // Trap 15 fix: Inherit temporal locks from parent so non-idempotent tool
    // executions survive across commits (prevents re-execution of charge_card etc.)
    const parentLocks = this._headId && this._snapshotMap.has(this._headId)
      ? (this._snapshotMap.get(this._headId).lockedNodeIds || [])
      : [];

    const snap = {
      id: uuid(),
      parentId: this._headId,  // Points to parent (null for root)
      childIds: [],             // Filled by children
      recipe: deepClone(recipe),
      label,
      timestamp: new Date().toISOString(),
      // P5: Track which nodes have been executed with non-idempotent tools
      lockedNodeIds: [...parentLocks],
    };

    // Link parent → child
    if (this._headId && this._snapshotMap.has(this._headId)) {
      const parent = this._snapshotMap.get(this._headId);
      if (!parent.childIds.includes(snap.id)) {
        parent.childIds.push(snap.id);
      }
    }

    this._snapshotMap.set(snap.id, snap);

    // Set root if first snapshot
    if (!this._rootId) {
      this._rootId = snap.id;
    }

    // Advance HEAD
    this._headId = snap.id;

    // v4.0 P3: Advance branch pointer
    this._branches.set(this._currentBranch, snap.id);
    this._persistBranches();

    // Enforce max size (prune oldest leaves, never prune ancestors of HEAD)
    this._enforceMaxSize();

    this._persist();
    return snap.id;
  }

  /**
   * Undo: move HEAD to parent. Returns the parent recipe or null.
   * Does NOT destroy the current snapshot (non-destructive).
   */
  undo() {
    if (!this._headId) return null;
    const current = this._snapshotMap.get(this._headId);
    if (!current || !current.parentId) return null;

    this._headId = current.parentId;

    // Trap 16 fix: Keep branch pointer attached to HEAD
    this._branches.set(this._currentBranch, this._headId);
    this._persistBranches();

    this._persist();

    const parent = this._snapshotMap.get(this._headId);
    return parent ? deepClone(parent.recipe) : null;
  }

  // ══════════════════════════════════════════════════════════════
  // v4.0 P3: BRANCH MANAGEMENT (Git for Recipes)
  // ══════════════════════════════════════════════════════════════

  /**
   * Create a new branch at the current HEAD.
   * @param {string} branchName - e.g., 'feature/morning-routine'
   */
  createBranch(branchName) {
    if (this._branches.has(branchName)) {
      return { success: false, error: `Branch '${branchName}' already exists` };
    }
    this._branches.set(branchName, this._headId);
    this._currentBranch = branchName;
    this._persistBranches();
    return { success: true, branch: branchName, headId: this._headId };
  }

  /**
   * Switch to a named branch. Returns the recipe at that branch's HEAD.
   * @param {string} branchName
   * @returns {{ recipe: Object, snapshotId: string } | null}
   */
  checkoutBranch(branchName) {
    if (!this._branches.has(branchName)) return null;
    const targetId = this._branches.get(branchName);
    this._currentBranch = branchName;
    this._headId = targetId;
    this._persist();
    this._persistBranches();

    const snap = this._snapshotMap.get(targetId);
    return snap ? { recipe: deepClone(snap.recipe), snapshotId: targetId } : null;
  }

  /**
   * List all branches and their HEAD pointers.
   * @returns {Array<{ name: string, headId: string, isCurrent: boolean }>}
   */
  getBranches() {
    return Array.from(this._branches.entries()).map(([name, headId]) => ({
      name,
      headId,
      isCurrent: name === this._currentBranch,
    }));
  }

  getCurrentBranch() { return this._currentBranch; }

  /** Persist branch state to storage */
  _persistBranches() {
    saveToStorage('dag_branches', {
      entries: Array.from(this._branches.entries()),
      current: this._currentBranch,
    });

    // v5.0 P3: Replicate branch pointers to network
    if (this.yMap) {
      this.yMap.set('branches', Array.from(this._branches.entries()));
    }
  }

  /**
   * Redo: move HEAD to the most recent child.
   * If multiple children exist (branch point), picks the last-created.
   * Returns the child recipe or null.
   */
  redo() {
    if (!this._headId) return null;
    const current = this._snapshotMap.get(this._headId);
    if (!current || current.childIds.length === 0) return null;

    // Pick the most recently created child
    const lastChildId = current.childIds[current.childIds.length - 1];
    this._headId = lastChildId;

    // Trap 16 fix: Keep branch pointer attached to HEAD
    this._branches.set(this._currentBranch, this._headId);
    this._persistBranches();

    this._persist();

    const child = this._snapshotMap.get(lastChildId);
    return child ? deepClone(child.recipe) : null;
  }

  /**
   * Jump HEAD to any snapshot by ID. Used by Multiverse Tree UI.
   * Returns the recipe at that snapshot, or null.
   */
  jumpTo(snapshotId) {
    if (!this._snapshotMap.has(snapshotId)) return null;
    this._headId = snapshotId;

    // Trap 16 fix: Keep branch pointer attached to HEAD
    this._branches.set(this._currentBranch, this._headId);
    this._persistBranches();

    this._persist();
    return deepClone(this._snapshotMap.get(snapshotId).recipe);
  }

  /**
   * P5: Check if jumping to a target snapshot would cross a 🔒 locked node.
   * Returns the locked snapshot that blocks the jump, or null if safe.
   */
  findLockBlockingJump(targetId) {
    if (!targetId || !this._headId) return null;

    // Find the common ancestor between HEAD and target
    const headAncestors = this._getAncestorChain(this._headId);
    const targetAncestors = this._getAncestorChain(targetId);

    const headSet = new Set(headAncestors);
    let commonAncestor = null;
    for (const id of targetAncestors) {
      if (headSet.has(id)) { commonAncestor = id; break; }
    }

    // Check if any snapshot between HEAD and common ancestor has locked nodes
    let current = this._headId;
    while (current && current !== commonAncestor) {
      const snap = this._snapshotMap.get(current);
      if (snap && snap.lockedNodeIds && snap.lockedNodeIds.length > 0) {
        return snap; // This locked snapshot blocks the jump
      }
      current = snap?.parentId;
    }

    return null; // No locks blocking
  }

  /**
   * P5: Mark a node as locked (non-idempotent tool executed) on the current snapshot.
   */
  lockNode(nodeId) {
    if (!this._headId) return;
    const snap = this._snapshotMap.get(this._headId);
    if (snap && !snap.lockedNodeIds.includes(nodeId)) {
      snap.lockedNodeIds.push(nodeId);
      this._persist();
    }
  }

  /**
   * P5: Unlock a node (compensating transaction executed successfully).
   */
  unlockNode(nodeId) {
    if (!this._headId) return;
    const snap = this._snapshotMap.get(this._headId);
    if (snap) {
      snap.lockedNodeIds = snap.lockedNodeIds.filter(id => id !== nodeId);
      this._persist();
    }
  }

  /**
   * Get snapshot by ID.
   * Also supports legacy integer index for backwards compatibility.
   */
  getSnapshot(idOrIndex) {
    if (typeof idOrIndex === 'number') {
      // Legacy: convert index to ID by walking from root
      const chain = this._getMainlineChain();
      if (idOrIndex >= 0 && idOrIndex < chain.length) {
        return deepClone(chain[idOrIndex]);
      }
      return null;
    }
    const snap = this._snapshotMap.get(idOrIndex);
    return snap ? deepClone(snap) : null;
  }

  /**
   * P5: Get the full tree structure for Multiverse rendering.
   * Returns array of { id, parentId, childIds, label, timestamp, isCurrent, lockedNodeIds }
   */
  getMultiverseTree() {
    const tree = [];
    for (const [id, snap] of this._snapshotMap) {
      tree.push({
        id: snap.id,
        parentId: snap.parentId,
        childIds: [...snap.childIds],
        label: snap.label,
        timestamp: snap.timestamp,
        isCurrent: snap.id === this._headId,
        isRoot: snap.id === this._rootId,
        lockedNodeIds: snap.lockedNodeIds || [],
        branchCount: snap.childIds.length,
      });
    }
    return tree;
  }

  /**
   * Get timeline for the current branch (HEAD → root path).
   * Backwards compatible with existing Scrubber UI.
   */
  getSnapshotTimeline() {
    const chain = this._getAncestorChain(this._headId).reverse();
    return chain.map((id, i) => {
      const snap = this._snapshotMap.get(id);
      return {
        index: i,
        id: snap.id,
        label: snap.label,
        timestamp: snap.timestamp,
        isCurrent: snap.id === this._headId,
        hasBranches: snap.childIds.length > 1,
        isLocked: snap.lockedNodeIds && snap.lockedNodeIds.length > 0,
      };
    });
  }

  // ── Getters (backwards compatible) ──

  get canUndo() {
    if (!this._headId) return false;
    const current = this._snapshotMap.get(this._headId);
    return current && !!current.parentId;
  }

  get canRedo() {
    if (!this._headId) return false;
    const current = this._snapshotMap.get(this._headId);
    return current && current.childIds.length > 0;
  }

  get snapshotCount() { return this._snapshotMap.size; }

  get currentIndex() {
    // Legacy compatibility: return distance from root
    const chain = this._getAncestorChain(this._headId);
    return chain.length - 1;
  }

  get headId() { return this._headId; }

  // ── Internal Helpers ──

  /** Get ancestor chain from a snapshot to root (inclusive). */
  _getAncestorChain(snapshotId) {
    const chain = [];
    let current = snapshotId;
    while (current) {
      chain.push(current);
      const snap = this._snapshotMap.get(current);
      current = snap?.parentId;
    }
    return chain;
  }

  /** Get mainline chain (root → HEAD) for legacy index access. */
  _getMainlineChain() {
    return this._getAncestorChain(this._headId).reverse().map(id =>
      this._snapshotMap.get(id)
    );
  }

  /** Enforce max snapshot count by pruning oldest orphan leaves. */
  _enforceMaxSize() {
    while (this._snapshotMap.size > this._maxSnapshots) {
      // Find leaves (no children) that are not in HEAD's ancestor chain
      const headAncestors = new Set(this._getAncestorChain(this._headId));
      let pruned = false;

      for (const [id, snap] of this._snapshotMap) {
        if (snap.childIds.length === 0 && !headAncestors.has(id)) {
          // Remove this leaf
          if (snap.parentId) {
            const parent = this._snapshotMap.get(snap.parentId);
            if (parent) {
              parent.childIds = parent.childIds.filter(cid => cid !== id);
            }
          }
          this._snapshotMap.delete(id);
          pruned = true;
          break;
        }
      }

      if (!pruned) break; // Safety: avoid infinite loop
    }
  }

  /** Migrate linear snapshot array to DAG format. */
  _migrateLinearSnapshots(legacy) {
    let prevId = null;
    for (const snap of legacy) {
      const newSnap = {
        id: snap.id || uuid(),
        parentId: prevId,
        childIds: [],
        recipe: snap.recipe,
        label: snap.label || '',
        timestamp: snap.timestamp || new Date().toISOString(),
        lockedNodeIds: [],
      };

      if (prevId && this._snapshotMap.has(prevId)) {
        this._snapshotMap.get(prevId).childIds.push(newSnap.id);
      }

      this._snapshotMap.set(newSnap.id, newSnap);

      if (!this._rootId) this._rootId = newSnap.id;
      prevId = newSnap.id;
    }

    this._headId = prevId;
    this._persist();
    removeFromStorage('dag_snapshots'); // Clean up legacy key
  }

  /** Persist the DAG to DurableCache. */
  _persist() {
    saveToStorage('dag_snapshots_v2', {
      snapshots: Array.from(this._snapshotMap.values()),
      rootId: this._rootId,
      headId: this._headId,
    });

    // v5.0 P3: Replicate snapshot DAG tree to network
    if (this.yMap) {
      this.yMap.set('snapshots', Array.from(this._snapshotMap.entries()));
    }
  }

  // ══════════════════════════════════════════════════════════════
  // P2: Durable Execution Cursor (HITL Checkpointing)
  // ══════════════════════════════════════════════════════════════

  saveExecutionCursor(cursor) {
    saveToStorage('execution_cursor', {
      nodeId: cursor.nodeId,
      recipe: deepClone(cursor.recipe),
      worldState: deepClone(cursor.worldState),
      executionLog: deepClone(cursor.executionLog),
      divergenceEvent: deepClone(cursor.divergenceEvent),
      lastIfConditionMet: cursor.lastIfConditionMet,
      savedAt: new Date().toISOString(),
    });
  }

  loadExecutionCursor() {
    return loadFromStorage('execution_cursor');
  }

  clearExecutionCursor() {
    removeFromStorage('execution_cursor');
  }

  get hasSuspendedExecution() {
    return !!loadFromStorage('execution_cursor');
  }
}
