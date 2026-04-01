// ── world-simulator.js ── Mock Reality Sandbox + Chaos Deck ──
// Provides a state object representing "The Real World" that the
// Chronicler executes DAG steps against. The Chaos Deck lets users
// manually trigger events to force divergences.

import { uuid, showToast, saveToStorage, loadFromStorage } from './utils.js';

const DEFAULT_WORLD = {
  time: '08:00 AM',
  day: 'Monday',
  bank_balance: 100,
  inbox: [
    { from: 'newsletter@company.com', subject: 'Weekly Digest', priority: 'low' },
    { from: 'team@work.com', subject: 'Sprint Update', priority: 'normal' },
  ],
  sleep_status: 'sleeping',
  internet: 'online',
  location: 'home',
  coffee_ordered: false,
  alarm_triggered: false,
  notifications_muted: true,
  weather: 'clear',
  mood: 'rested',
};

export class WorldSimulator {
  constructor() {
    // v1.1: Load persisted state (survives F5) or use defaults
    this.state = loadFromStorage('world_state') || { ...DEFAULT_WORLD };
    this._listeners = [];
    this._chaosLog = [];
  }

  reset() {
    this.state = { ...DEFAULT_WORLD };
    this._chaosLog = [];
    saveToStorage('world_state', null); // Clear persisted state
    this._notify();
  }

  getState() {
    return { ...this.state };
  }

  /**
   * Update a world state property.
   * Returns a telemetry event describing what changed.
   */
  mutate(key, value, reason = 'system') {
    const oldValue = this.state[key];
    this.state[key] = value;

    const event = {
      id: uuid(),
      type: 'world_mutation',
      key,
      from: oldValue,
      to: value,
      reason,
      timestamp: new Date().toISOString(),
    };

    this._chaosLog.push(event);
    saveToStorage('world_state', this.state); // v1.1: Persist
    this._notify();
    return event;
  }

  /**
   * PURE FUNCTION: Evaluate whether an action can succeed against a given state snapshot.
   * DOES NOT MUTATE STATE. This is the single source of truth for world physics.
   * Used by: Chronicler (live), ContinuityEditor (shadow), Forecaster (preview).
   */
  evaluateActionAgainstState(action, stateSnapshot, ingredients = []) {
    const lower = action.toLowerCase();
    let cost = 0;

    // Check for Director's Note overrides in ingredients
    const hasOverride = ingredients.some(i => {
      const def = (i.definition || '').toLowerCase();
      return def.includes('override') || def.includes("doesn't violate") || def.includes('does not violate');
    });

    // Budget check
    if (lower.includes('order') || lower.includes('buy') || lower.includes('purchase')) {
      cost = lower.includes('coffee') ? 5 :
             lower.includes('food') || lower.includes('lunch') || lower.includes('dinner') ? 15 : 10;
      if (stateSnapshot.bank_balance < cost) {
        if (hasOverride) {
          return { canExecute: true, reason: 'Budget override active via Director\'s Note', suggestedDivergence: null, cost };
        }
        return {
          canExecute: false,
          reason: `Insufficient budget: $${stateSnapshot.bank_balance} remaining, action costs ~$${cost}`,
          suggestedDivergence: 'budget_exhausted',
          cost
        };
      }
    }

    // Internet check
    if (lower.includes('send') || lower.includes('email') || lower.includes('fetch') || lower.includes('sync') || lower.includes('post')) {
      if (stateSnapshot.internet === 'offline') {
        return {
          canExecute: false,
          reason: 'Internet is offline — cannot perform network action',
          suggestedDivergence: 'network_failure',
          cost: 0
        };
      }
    }

    // Sleep protection check
    if (lower.includes('wake') || lower.includes('alarm') || lower.includes('ring') || lower.includes('alert')) {
      if (stateSnapshot.sleep_status === 'sleeping' && stateSnapshot.notifications_muted) {
        // Check for sleep relaxation override
        const hasSleepRelax = ingredients.some(i => {
          const def = (i.definition || '').toLowerCase();
          return (def.includes("doesn't violate") && def.includes('sleep')) || hasOverride;
        });
        if (hasSleepRelax) {
          return { canExecute: true, reason: 'Sleep constraint relaxed by Director\'s Note', suggestedDivergence: null, cost: 0 };
        }
        return {
          canExecute: false,
          reason: 'Sleep protection is active — notifications are muted',
          suggestedDivergence: 'sleep_protection',
          cost: 0
        };
      }
    }

    // Check inbox for boss email
    if (lower.includes('boss') || lower.includes('manager') || lower.includes('priority')) {
      const inbox = stateSnapshot.inbox || [];
      const hasBossEmail = inbox.some(e =>
        e.from.toLowerCase().includes('boss') || e.priority === 'urgent'
      );
      if (!hasBossEmail) {
        return {
          canExecute: true,
          reason: 'No urgent/boss email found in inbox',
          suggestedDivergence: null,
          cost: 0
        };
      }
    }

    return { canExecute: true, reason: 'Action is feasible', suggestedDivergence: null, cost };
  }

  /**
   * STATEFUL wrapper: Evaluates AND mutates world state on success.
   * Used ONLY by the Chronicler during live execution.
   */
  evaluateAction(action, ingredients = []) {
    const result = this.evaluateActionAgainstState(action, this.state, ingredients);
    // Deduct cost only on successful execution — use mutate() to trigger events
    if (result.canExecute && result.cost) {
      this.mutate('bank_balance', this.state.bank_balance - result.cost, 'execution_cost');
    }
    return result;
  }

  /**
   * Evaluate a condition object against the current world state.
   * Used by Chronicler for branch pruning (Patch #2).
   */
  evaluateCondition(condition) {
    if (!condition || !condition.condition) return true;

    const cond = condition.condition.toLowerCase();
    const state = this.state;

    // Check boss/priority email conditions
    if (cond.includes('boss') || cond.includes('urgent') || cond.includes('priority')) {
      return (state.inbox || []).some(e =>
        e.from.toLowerCase().includes('boss') || e.priority === 'urgent'
      );
    }

    // Check sleep conditions
    if (cond.includes('sleep') || cond.includes('awake')) {
      return cond.includes('not') ? state.sleep_status !== 'sleeping' : state.sleep_status === 'sleeping';
    }

    // Check internet conditions
    if (cond.includes('online') || cond.includes('internet')) {
      return state.internet === 'online';
    }

    // Check budget conditions
    if (cond.includes('budget') || cond.includes('afford')) {
      return state.bank_balance > 0;
    }

    // Default: condition met (optimistic)
    return true;
  }

  /**
   * Generate Chaos Deck triggers based on recipe ingredients.
   */
  generateChaosTriggers(recipe) {
    const triggers = [];

    // Always available triggers
    triggers.push({
      id: uuid(),
      label: '⚡ Internet Offline',
      icon: '📡',
      action: () => this.mutate('internet', 'offline', 'chaos_trigger'),
    });

    triggers.push({
      id: uuid(),
      label: '⚡ Boss Sends Urgent Email',
      icon: '📧',
      action: () => {
        this.state.inbox.push({
          from: 'boss@company.com',
          subject: 'URGENT: Need you now',
          priority: 'urgent',
        });
        this._notify();
        return { type: 'world_mutation', key: 'inbox', reason: 'chaos_trigger' };
      },
    });

    // Budget-related triggers
    if (recipe.ingredients.some(i => i.definition.toLowerCase().includes('budget'))) {
      triggers.push({
        id: uuid(),
        label: '⚡ Exhaust Budget',
        icon: '💸',
        action: () => this.mutate('bank_balance', 0, 'chaos_trigger'),
      });
    }

    // Sleep-related triggers
    if (recipe.motif.toLowerCase().includes('sleep') || recipe.motif.toLowerCase().includes('protect')) {
      triggers.push({
        id: uuid(),
        label: '⚡ Wake Up Naturally',
        icon: '☀️',
        action: () => {
          this.mutate('sleep_status', 'awake', 'chaos_trigger');
          this.mutate('notifications_muted', false, 'chaos_trigger');
        },
      });
    }

    // Coffee/order triggers
    if (recipe.script_nodes.some(n => n.action.toLowerCase().includes('coffee') || n.action.toLowerCase().includes('order'))) {
      triggers.push({
        id: uuid(),
        label: '⚡ Coffee Already Ordered',
        icon: '☕',
        action: () => this.mutate('coffee_ordered', true, 'chaos_trigger'),
      });
    }

    // Time manipulation
    triggers.push({
      id: uuid(),
      label: '⚡ Advance to Noon',
      icon: '🕛',
      action: () => this.mutate('time', '12:00 PM', 'chaos_trigger'),
    });

    return triggers;
  }

  onChange(callback) {
    this._listeners.push(callback);
  }

  _notify() {
    for (const cb of this._listeners) {
      cb(this.getState());
    }
  }
}
