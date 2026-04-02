// ── forecaster.js ── Stage 2: The Forecaster — Simulation Trailer ──

import { sleep } from './utils.js';

/**
 * Simulate the execution timeline step-by-step.
 */
export function simulateTimeline(recipe) {
  const timeline = [];
  let cumulativeTime = 0;

  for (const node of recipe.script_nodes) {
    const estimatedDuration = estimateStepDuration(node);
    cumulativeTime += estimatedDuration;

    timeline.push({
      node_id: node.id,
      action: node.action,
      estimated_duration_sec: estimatedDuration,
      cumulative_time_sec: cumulativeTime,
      is_assumption: node.is_assumption,
      condition: node.condition,
      sub_recipe_id: node.sub_recipe_id || null,
    });
  }

  // P6: Bubble up sub-recipe totals
  const subRecipes = recipe.sub_recipes || [];
  for (const sr of subRecipes) {
    const childEntries = timeline.filter(t => t.sub_recipe_id === sr.id);
    sr.total_time = childEntries.reduce((sum, t) => sum + t.estimated_duration_sec, 0);
    // Cost is computed in detectConflicts and injected separately
  }

  return timeline;
}

/**
 * Detect conflicts between script_nodes and the motif/ingredients.
 */
/**
 * Detect conflicts between script_nodes and the motif/ingredients.
 * Accepts an optional WorldSimulator instance to use the canonical physics.
 */
export function detectConflicts(recipe, worldSimulator = null) {
  const conflicts = [];
  const motifLower = recipe.motif.toLowerCase();
  const budgetIngredients = recipe.ingredients.filter(i =>
    i.type === 'constraint' && i.definition.toLowerCase().includes('budget')
  );
  const timeIngredients = recipe.ingredients.filter(i =>
    i.type === 'constraint' && (i.definition.toLowerCase().includes('time') || i.definition.toLowerCase().includes('before') || i.definition.toLowerCase().includes('after'))
  );

  let estimatedCost = 0;

  for (const node of recipe.script_nodes) {
    const actionLower = node.action.toLowerCase();

    // Check motif violation
    if (motifLower.includes('protect') && motifLower.includes('sleep')) {
      if (actionLower.includes('wake') || actionLower.includes('alarm') || actionLower.includes('alert') || actionLower.includes('ring')) {
        if (!node.condition || node.condition.type !== 'if') {
          conflicts.push({
            node_id: node.id,
            conflict_type: 'motif_violation',
            description: `The action "${node.action}" may violate the motif to "protect sleep" unless it has a strict conditional guard.`,
            severity: 'warning'
          });
        }
      }
    }

    // Check budget constraints — use WorldSimulator's pure function if available (DRY)
    const costEstimate = worldSimulator
      ? (worldSimulator.evaluateActionAgainstState(node.action, worldSimulator.getState(), recipe.ingredients).cost || 0)
      : estimateActionCost(node);
    estimatedCost += costEstimate;
    
    for (const budget of budgetIngredients) {
      const budgetMatch = budget.definition.match(/\$(\d+(?:\.\d{2})?)/);
      if (budgetMatch) {
        const budgetLimit = parseFloat(budgetMatch[1]);
        if (estimatedCost > budgetLimit) {
          conflicts.push({
            node_id: node.id,
            conflict_type: 'budget_overrun',
            description: `Cumulative estimated cost ($${estimatedCost.toFixed(2)}) may exceed the ${budget.definition} by this step.`,
            severity: 'critical'
          });
        }
      }
    }

    // Check resource availability
    if (node.required_ingredients && node.required_ingredients.length > 0) {
      for (const req of node.required_ingredients) {
        const available = recipe.ingredients.find(i =>
          i.definition.toLowerCase().includes(req.toLowerCase())
        );
        if (!available) {
          conflicts.push({
            node_id: node.id,
            conflict_type: 'missing_resource',
            description: `The action "${node.action}" requires "${req}" but it was not found in the stated ingredients/resources.`,
            severity: 'info'
          });
        }
      }
    }

    // Check assumption risk
    if (node.is_assumption) {
      conflicts.push({
        node_id: node.id,
        conflict_type: 'unverified_assumption',
        description: `This step was assumed to make the logic work: "${node.action}". Please verify this is correct.`,
        severity: 'assumption'
      });
    }
  }

  // P6: Bubble up sub-recipe costs
  const subRecipes = recipe.sub_recipes || [];
  for (const sr of subRecipes) {
    const childNodes = recipe.script_nodes.filter(n => n.sub_recipe_id === sr.id);
    sr.total_cost = childNodes.reduce((sum, n) => {
      return sum + (worldSimulator
        ? (worldSimulator.evaluateActionAgainstState(n.action, worldSimulator.getState(), recipe.ingredients).cost || 0)
        : estimateActionCost(n));
    }, 0);
  }

  return conflicts;
}

// ... (rest of forecaster unchanged)

/**
 * Generate a conversational Simulation Trailer script.
 */
export function generateTrailerScript(recipe, conflicts) {
  const parts = [];

  parts.push({
    type: 'intro',
    text: `I've analyzed your directive. Here's what I'm about to do:`
  });

  parts.push({ type: 'spacer' });

  // Walk through each step
  for (let i = 0; i < recipe.script_nodes.length; i++) {
    const node = recipe.script_nodes[i];
    const stepNum = i + 1;

    if (node.is_assumption) {
      // Glow yellow for assumptions
      parts.push({
        type: 'assumption',
        text: `⚡ Step ${stepNum}: I assumed you want me to "${node.action.toLowerCase()}". You didn't explicitly say this, but it's needed to make the logic work.`,
        node_id: node.id
      });
    } else if (node.condition) {
      // Conditional logic
      const condText = node.condition.type === 'else' 
        ? `Otherwise, I'll` 
        : `When ${node.condition.condition || 'the condition is met'}, I'll`;
      parts.push({
        type: 'step',
        text: `${condText} ${node.action.toLowerCase()}.`,
        node_id: node.id
      });
    } else {
      parts.push({
        type: 'step',
        text: `Step ${stepNum}: I will ${node.action.toLowerCase()}.`,
        node_id: node.id
      });
    }

    // Check for conflicts on this node
    const nodeConflicts = conflicts.filter(c => c.node_id === node.id && c.conflict_type !== 'unverified_assumption');
    for (const conflict of nodeConflicts) {
      parts.push({
        type: 'conflict',
        text: `⚠ I foresee a conflict: ${conflict.description}`,
        node_id: node.id,
        severity: conflict.severity
      });
    }
  }

  parts.push({ type: 'spacer' });

  // Summary
  const assumptionCount = recipe.script_nodes.filter(n => n.is_assumption).length;
  const conflictCount = conflicts.filter(c => c.conflict_type !== 'unverified_assumption').length;

  if (assumptionCount > 0 || conflictCount > 0) {
    let summary = 'Summary: ';
    if (assumptionCount > 0) {
      summary += `${assumptionCount} assumed step${assumptionCount > 1 ? 's' : ''} need${assumptionCount === 1 ? 's' : ''} your verification. `;
    }
    if (conflictCount > 0) {
      summary += `${conflictCount} potential conflict${conflictCount > 1 ? 's' : ''} detected. `;
    }
    parts.push({ type: 'summary', text: summary });
  } else {
    parts.push({ type: 'summary', text: 'No conflicts or assumptions detected. The recipe looks clean.' });
  }

  parts.push({ type: 'spacer' });
  parts.push({ type: 'prompt', text: 'Shall I proceed?' });

  return parts;
}

/**
 * Render the trailer with typewriter animation.
 */
export async function renderTrailer(trailerParts, containerEl, cursorEl, onComplete) {
  containerEl.innerHTML = '';
  
  for (const part of trailerParts) {
    if (part.type === 'spacer') {
      const br = document.createElement('div');
      br.style.height = '16px';
      containerEl.appendChild(br);
      await sleep(200);
      continue;
    }

    const span = document.createElement('span');
    
    if (part.type === 'assumption') {
      span.className = 'trailer-assumption';
    } else if (part.type === 'conflict') {
      span.className = 'trailer-conflict';
    } else if (part.type === 'step') {
      span.className = 'trailer-step';
    } else if (part.type === 'prompt') {
      span.style.fontWeight = '600';
      span.style.fontSize = '1.2rem';
    }

    // Typewriter effect
    const text = part.text;
    containerEl.appendChild(span);

    for (let i = 0; i < text.length; i++) {
      span.textContent += text[i];
      
      // Scroll container if needed
      containerEl.scrollTop = containerEl.scrollHeight;
      
      // Variable speed: faster for common chars, slower for punctuation
      const char = text[i];
      const delay = char === '.' || char === '!' || char === '?' ? 80 :
                    char === ',' || char === ':' ? 40 :
                    char === ' ' ? 15 : 20;
      await sleep(delay);
    }

    // Add line break after each part
    containerEl.appendChild(document.createElement('br'));
    await sleep(100);
  }

  // Hide cursor, show actions
  if (cursorEl) cursorEl.style.display = 'none';
  if (onComplete) onComplete();
}

// ── Helper functions ──

function estimateStepDuration(node) {
  const action = node.action.toLowerCase();
  
  if (action.includes('monitor') || action.includes('watch') || action.includes('scan')) return 0; // Continuous
  if (action.includes('check') || action.includes('read') || action.includes('fetch')) return 2;
  if (action.includes('send') || action.includes('post') || action.includes('notify')) return 3;
  if (action.includes('order') || action.includes('buy') || action.includes('book')) return 10;
  if (action.includes('analyze') || action.includes('evaluate') || action.includes('determine')) return 5;
  if (action.includes('wait') || action.includes('delay')) return 30;
  if (action.includes('wake') || action.includes('alarm') || action.includes('alert')) return 1;
  
  return 5; // Default
}

/** Fallback cost estimator (used when no WorldSimulator is available) */
function estimateActionCost(node) {
  const action = node.action.toLowerCase();
  
  if (action.includes('order') || action.includes('buy') || action.includes('purchase')) {
    if (action.includes('coffee')) return 5;
    if (action.includes('food') || action.includes('lunch') || action.includes('dinner')) return 15;
    return 10;
  }
  if (action.includes('subscribe')) return 10;
  if (action.includes('book') || action.includes('reserve')) return 20;
  
  return 0; // Free actions
}
