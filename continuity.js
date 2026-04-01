// ── continuity.js ── Stage 5: The Continuity Editor — DAG Mutation ──
// Processes Director's Notes to mutate the DAG live.
// Supports Plot Anchors and generates Retroactive Diffs.
//
// TRAP #3 FIX (Shadow Simulation):
// The Retroactive Diff cannot run against the CURRENT world state
// (which has been altered by the divergence). Instead, it loads the
// HISTORICAL state snapshot from the Ledger (captured by the Chronicler
// right before the failure) and runs a headless "shadow" simulation
// of the mutated DAG against that pristine past state.

import { uuid, deepClone, escapeHtml } from './utils.js';

export class ContinuityEditor {
  constructor(worldSimulator = null) {
    this._plotAnchors = new Set();
    this._worldSimulator = worldSimulator;
  }

  /** Allow setting the world simulator after construction */
  setWorldSimulator(ws) {
    this._worldSimulator = ws;
  }

  /**
   * TASK 1: Process a Director's Note and mutate the DAG.
   */
  processDirectorsNote(recipe, noteText, targetNodeId) {
    const mutatedRecipe = deepClone(recipe);
    const note = noteText.toLowerCase();

    // Track the mutation
    if (!mutatedRecipe.metadata.revision_history) {
      mutatedRecipe.metadata.revision_history = [];
    }
    mutatedRecipe.metadata.revision_history.push({
      id: uuid(),
      type: 'directors_note',
      note: noteText,
      target_node_id: targetNodeId,
      timestamp: new Date().toISOString(),
    });

    // Find the target node
    const targetNode = mutatedRecipe.script_nodes.find(n => n.id === targetNodeId);
    if (targetNode) {
      if (!targetNode.directors_notes) targetNode.directors_notes = [];
      targetNode.directors_notes.push({
        id: uuid(),
        text: noteText,
        timestamp: new Date().toISOString(),
      });
    }

    // Analyze the note's semantic intent
    const mutations = this._analyzeNote(note, mutatedRecipe);

    // Apply mutations
    for (const mutation of mutations) {
      this._applyMutation(mutatedRecipe, mutation);
    }

    return mutatedRecipe;
  }

  _analyzeNote(note, recipe) {
    const mutations = [];

    // Constraint relaxation: "X doesn't violate Y"
    if (note.includes("doesn't violate") || note.includes('does not violate') || note.includes("don't need to")) {
      mutations.push({ type: 'relax_constraint', detail: note });
    }

    // New specification: "leave it on the porch", "deliver to", "use X instead"
    if (note.includes('leave') || note.includes('deliver') || note.includes('instead') || note.includes('use ')) {
      mutations.push({ type: 'add_specification', detail: note });
    }

    // Step modification: "do X before Y", "skip X"
    if (note.includes('before ') || note.includes('after ') || note.includes('skip ') || note.includes('always ')) {
      mutations.push({ type: 'modify_step', detail: note });
    }

    // Motif update
    if (note.includes('protect') || note.includes('prioritize') || note.includes('never') || note.includes('always')) {
      mutations.push({ type: 'update_motif', detail: note });
    }

    // If nothing detected, treat as a general constraint addition
    if (mutations.length === 0) {
      mutations.push({ type: 'add_constraint', detail: note });
    }

    return mutations;
  }

  _applyMutation(recipe, mutation) {
    switch (mutation.type) {
      case 'relax_constraint':
        recipe.ingredients.push({
          id: uuid(),
          type: 'constraint',
          definition: `Override: ${mutation.detail}`,
        });
        break;

      case 'add_specification':
        recipe.ingredients.push({
          id: uuid(),
          type: 'constraint',
          definition: `Specification: ${mutation.detail}`,
        });
        break;

      case 'modify_step': {
        const detail = mutation.detail;
        for (const node of recipe.script_nodes) {
          if (!this._plotAnchors.has(node.id)) {
            const firstWord = node.action.toLowerCase().split(' ')[0];
            if (detail.includes(firstWord)) {
              node.action = `${node.action} (Modified: ${detail})`;
            }
          }
        }
        break;
      }

      case 'update_motif':
        recipe.motif = `${recipe.motif} [Director's Override: ${mutation.detail}]`;
        break;

      case 'add_constraint':
        recipe.ingredients.push({
          id: uuid(),
          type: 'constraint',
          definition: `Director's Note: ${mutation.detail}`,
        });
        break;
    }
  }

  /**
   * TASK 2: Set a Plot Anchor — makes a step immutable to AI optimization.
   */
  setPlotAnchor(recipe, nodeId) {
    this._plotAnchors.add(nodeId);
    const node = recipe.script_nodes.find(n => n.id === nodeId);
    if (node) node.plot_anchor = true;
    return recipe;
  }

  removePlotAnchor(recipe, nodeId) {
    this._plotAnchors.delete(nodeId);
    const node = recipe.script_nodes.find(n => n.id === nodeId);
    if (node) node.plot_anchor = false;
    return recipe;
  }

  /**
   * TASK 3: Shadow Simulation — Retroactive Diff
   *
   * TRAP #3 FIX: We cannot run the mutated DAG against the CURRENT world
   * state (which has been corrupted by the divergence). Instead, we load
   * the HISTORICAL world state snapshot from the Chronicler's telemetry,
   * captured right before the failed step, and run a headless "shadow"
   * simulation of the mutated DAG against that pristine past state.
   */
  generateRetroactiveDiff(originalRecipe, mutatedRecipe, executionLog, worldSimulatorClass) {
    const diff = [];

    for (let i = 0; i < originalRecipe.script_nodes.length; i++) {
      const original = originalRecipe.script_nodes[i];
      const mutated = mutatedRecipe.script_nodes.find(n => n.id === original.id);
      const logEntry = executionLog.find(e => e.matched_step_id === original.id);

      const entry = {
        nodeId: original.id,
        stepIndex: i,
        originalAction: original.action,
        mutatedAction: mutated?.action || original.action,
        wasChanged: false,
        isPlotAnchor: original.plot_anchor,
        originalExecution: logEntry?.action_taken || 'Not executed',
        originalStatus: logEntry?.execution_status || 'pending',
        originalDiverged: logEntry?.divergence_flag || false,
        hypotheticalExecution: '',
        hypotheticalStatus: 'unknown',
      };

      // Determine if the mutation changed this step
      entry.wasChanged = (mutated?.action !== original.action) ||
        (mutated?.directors_notes?.length !== (original.directors_notes?.length || 0));

      // ── SHADOW SIMULATION ──
      // Load the historical world state from RIGHT BEFORE this step was evaluated
      if (logEntry && logEntry.world_state_before) {
        const historicalWorldState = logEntry.world_state_before;

        // Run the MUTATED action against the HISTORICAL state
        // using the WorldSimulator's pure function (DRY: single physics source)
        let shadowResult;
        if (this._worldSimulator) {
          const evalResult = this._worldSimulator.evaluateActionAgainstState(
            mutated?.action || original.action,
            historicalWorldState,
            mutatedRecipe.ingredients
          );
          shadowResult = { wouldDiverge: !evalResult.canExecute, reason: evalResult.reason };
        } else {
          // Fallback: simple heuristic if no world simulator available
          shadowResult = { wouldDiverge: false, reason: 'No simulator available for shadow eval' };
        }

        if (logEntry.divergence_flag && !shadowResult.wouldDiverge) {
          // The mutation FIXES the divergence
          entry.hypotheticalExecution = `✓ Under the new rule, this step WOULD HAVE EXECUTED SUCCESSFULLY.`;
          entry.hypotheticalStatus = 'fixed';
        } else if (!logEntry.divergence_flag && shadowResult.wouldDiverge) {
          // The mutation introduces a NEW divergence (rare but possible)
          entry.hypotheticalExecution = `⚠ Under the new rule, this step would have DIVERGED: ${shadowResult.reason}`;
          entry.hypotheticalStatus = 'new_divergence';
        } else if (entry.wasChanged) {
          entry.hypotheticalExecution = `↻ Modified action: "${entry.mutatedAction}"`;
          entry.hypotheticalStatus = 'modified';
        } else {
          entry.hypotheticalExecution = `No change — same execution path.`;
          entry.hypotheticalStatus = 'unchanged';
        }
      } else {
        // No historical data available
        entry.hypotheticalExecution = entry.wasChanged
          ? `↻ Modified to: "${entry.mutatedAction}"`
          : `No change — same execution path.`;
        entry.hypotheticalStatus = entry.wasChanged ? 'modified' : 'unchanged';
      }

      diff.push(entry);
    }

    return diff;
  }

  /**
   * Render the Retroactive Diff with Onion Skinning.
   * Failed original path → opacity: 0.2 (ghost)
   * New successful path → --mutation-violet glow
   */
  renderDiff(diff, containerEl) {
    containerEl.innerHTML = '';

    const leftCol = document.createElement('div');
    leftCol.className = 'retro-column original';
    leftCol.innerHTML = '<div class="track-label">Original Execution (Ghost)</div>';

    const rightCol = document.createElement('div');
    rightCol.className = 'retro-column hypothetical';
    rightCol.innerHTML = '<div class="track-label">Under New Rule (Shadow)</div>';

    for (const entry of diff) {
      // ── Left column: Original execution (onion-skinned ghost) ──
      const origNode = document.createElement('div');
      origNode.className = `retro-node ${entry.originalDiverged ? 'diverged-ghost' : 'executed-ghost'}`;
      origNode.innerHTML = `
        <div class="retro-node-header">
          <span class="retro-step">Step ${entry.stepIndex + 1}</span>
          ${entry.isPlotAnchor ? '<span class="plot-anchor-badge">⚓ Anchored</span>' : ''}
          ${entry.originalDiverged ? '<span class="retro-badge retro-badge-red">✕ DIVERGED</span>' : '<span class="retro-badge retro-badge-green">✓</span>'}
        </div>
        <div class="retro-node-action">${escapeHtml(entry.originalAction)}</div>
        <div class="retro-node-result">${escapeHtml(entry.originalExecution)}</div>
      `;
      leftCol.appendChild(origNode);

      // ── Right column: Hypothetical execution (shadow path) ──
      const hypoNode = document.createElement('div');
      const hypoClass = entry.hypotheticalStatus === 'fixed' ? 'fixed-glow' :
                         entry.hypotheticalStatus === 'modified' ? 'modified-glow' :
                         entry.hypotheticalStatus === 'new_divergence' ? 'new-divergence' :
                         'unchanged';
      hypoNode.className = `retro-node ${hypoClass}`;
      hypoNode.innerHTML = `
        <div class="retro-node-header">
          <span class="retro-step">Step ${entry.stepIndex + 1}</span>
          ${entry.hypotheticalStatus === 'fixed' ? '<span class="retro-badge retro-badge-violet">✓ FIXED</span>' : ''}
          ${entry.hypotheticalStatus === 'modified' ? '<span class="retro-badge retro-badge-violet">↻ MODIFIED</span>' : ''}
        </div>
        <div class="retro-node-action">${escapeHtml(entry.mutatedAction)}</div>
        <div class="retro-node-result">${escapeHtml(entry.hypotheticalExecution)}</div>
      `;
      rightCol.appendChild(hypoNode);
    }

    containerEl.appendChild(leftCol);
    containerEl.appendChild(rightCol);
  }
}
