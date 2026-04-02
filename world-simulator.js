// ── world-simulator.js ── Mock Reality Sandbox + Chaos Deck ──
// v1.2.3 P3: Simulated Clock with discrete tick progression.
// Provides a state object representing "The Real World" that the
// Chronicler executes DAG steps against. The Chaos Deck lets users
// manually trigger events to force divergences.

import { uuid, showToast, saveToStorage, loadFromStorage } from './utils.js';

const DEFAULT_WORLD = {
  time_minutes: 480, // P3: Integer minutes-from-midnight (8:00 AM = 480)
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
  context_bus: {},  // P6: Scoped data flow between MCP tool nodes (persisted)
};

// P3: Scheduled triggers keyed by time_minutes
const SCHEDULED_TRIGGERS = [
  { at: 540, key: 'inbox', action: (state) => { // 9:00 AM
    state.inbox.push({ from: 'boss@company.com', subject: 'Morning standup', priority: 'normal' });
  }},
  { at: 720, key: 'mood', action: (state) => { // 12:00 PM
    state.mood = 'hungry';
  }},
];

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
   * P3: Get human-readable time string for UI rendering.
   * Internal state uses integer time_minutes for math.
   */
  getFormattedTime() {
    const mins = this.state.time_minutes;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    const ampm = h >= 12 ? 'PM' : 'AM';
    const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
    return `${h12}:${String(m).padStart(2, '0')} ${ampm}`;
  }

  /**
   * P3: Advance time by one discrete tick (5 minutes).
   * Fires scheduled triggers that fall within the tick window.
   * Returns array of triggered events.
   */
  tick(tickSize = 5) {
    const oldTime = this.state.time_minutes;
    const newTime = oldTime + tickSize;
    this.state.time_minutes = newTime;

    const triggered = [];

    // Fire any scheduled triggers in the [oldTime, newTime) window
    for (const trigger of SCHEDULED_TRIGGERS) {
      if (trigger.at > oldTime && trigger.at <= newTime) {
        trigger.action(this.state);
        triggered.push({
          id: uuid(),
          type: 'scheduled_trigger',
          key: trigger.key,
          at: trigger.at,
          time_formatted: this.getFormattedTime(),
          timestamp: new Date().toISOString(),
        });
      }
    }

    saveToStorage('world_state', this.state);
    this._notify();
    return triggered;
  }

  /**
   * P3: Fast-forward time to a target in discrete ticks.
   * Runs evaluateAction + chaos triggers at each tick to maintain temporal causality.
   * Returns all triggered events during the fast-forward.
   * @param {number} targetMinutes - Target time in minutes-from-midnight
   * @param {Function} onTick - Optional callback per tick for animation
   */
  async advanceToTime(targetMinutes, onTick = null) {
    const allTriggered = [];

    while (this.state.time_minutes < targetMinutes) {
      const triggered = this.tick(5);
      allTriggered.push(...triggered);

      if (onTick) {
        onTick(this.getFormattedTime(), triggered);
      }

      // Yield to UI for animation (50ms per tick = ~1 second per simulated hour)
      await new Promise(r => setTimeout(r, 50));
    }

    return allTriggered;
  }

  /**
   * P3: Parse a time string to minutes-from-midnight.
   * Handles "10 AM", "10:00 AM", "2:30 PM", "14:30", etc.
   */
  static parseTimeToMinutes(timeStr, currentTimeMinutes = 0) {
    if (!timeStr) return null;
    const clean = timeStr.trim().toUpperCase();

    // 1. Check relative time ("30 minutes", "2 hours", "1 hr", "45 mins")
    const relMatch = clean.match(/(\d+)\s*(MINUTES?|MINS?|HOURS?|HRS?)/);
    if (relMatch) {
      const amount = parseInt(relMatch[1], 10);
      const isHour = relMatch[2].startsWith('HOUR') || relMatch[2].startsWith('HR');
      return currentTimeMinutes + (isHour ? amount * 60 : amount);
    }

    // 2. Try "HH:MM AM/PM" or "H AM/PM"
    const ampmMatch = clean.match(/(\d{1,2})(?::(\d{2}))?\s*(AM|PM)/);
    if (ampmMatch) {
      let h = parseInt(ampmMatch[1], 10);
      const m = parseInt(ampmMatch[2] || '0', 10);
      if (ampmMatch[3] === 'PM' && h !== 12) h += 12;
      if (ampmMatch[3] === 'AM' && h === 12) h = 0;
      return h * 60 + m;
    }

    // 3. Try 24h "HH:MM"
    const h24Match = clean.match(/(\d{1,2}):(\d{2})/);
    if (h24Match) {
      return parseInt(h24Match[1], 10) * 60 + parseInt(h24Match[2], 10);
    }

    return null;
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

    // P3: Check temporal conditions ("wait until 10 AM", "wait 30 minutes", "after noon")
    const timeMatch = cond.match(/(?:wait|delay|pause|after|at)\s+(.+)/i);
    if (timeMatch) {
      const targetMinutes = WorldSimulator.parseTimeToMinutes(timeMatch[1], state.time_minutes);
      if (targetMinutes !== null) {
        return state.time_minutes >= targetMinutes;
      }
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
      action: () => this.mutate('time_minutes', 720, 'chaos_trigger'),
    });

    triggers.push({
      id: uuid(),
      label: '⚡ Advance 1 Hour',
      icon: '⏩',
      action: () => this.mutate('time_minutes', this.state.time_minutes + 60, 'chaos_trigger'),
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
