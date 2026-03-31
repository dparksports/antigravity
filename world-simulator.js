// ── world-simulator.js ── Mock Reality Sandbox + Chaos Deck ──
// Provides a state object representing "The Real World" that the
// Chronicler executes DAG steps against. The Chaos Deck lets users
// manually trigger events to force divergences.

import { uuid, showToast } from './utils.js';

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
    this.state = { ...DEFAULT_WORLD };
    this._listeners = [];
    this._chaosLog = [];
  }

  reset() {
    this.state = { ...DEFAULT_WORLD };
    this._chaosLog = [];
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
    this._notify();
    return event;
  }

  /**
   * Evaluate whether a step's action can succeed given current world state.
   * Returns { canExecute, reason, suggestedDivergence }
   */
  evaluateAction(action, ingredients = []) {
    const lower = action.toLowerCase();

    // Budget check
    if (lower.includes('order') || lower.includes('buy') || lower.includes('purchase')) {
      const cost = lower.includes('coffee') ? 5 : 15;
      if (this.state.bank_balance < cost) {
        return {
          canExecute: false,
          reason: `Insufficient budget: $${this.state.bank_balance} remaining, action costs ~$${cost}`,
          suggestedDivergence: 'budget_exhausted'
        };
      }
      // Deduct cost
      this.state.bank_balance -= cost;
    }

    // Internet check
    if (lower.includes('send') || lower.includes('email') || lower.includes('fetch') || lower.includes('sync') || lower.includes('post')) {
      if (this.state.internet === 'offline') {
        return {
          canExecute: false,
          reason: 'Internet is offline — cannot perform network action',
          suggestedDivergence: 'network_failure'
        };
      }
    }

    // Sleep protection check
    if (lower.includes('wake') || lower.includes('alarm') || lower.includes('ring') || lower.includes('alert')) {
      if (this.state.sleep_status === 'sleeping' && this.state.notifications_muted) {
        return {
          canExecute: false,
          reason: 'Sleep protection is active — notifications are muted',
          suggestedDivergence: 'sleep_protection'
        };
      }
    }

    // Check inbox for boss email
    if (lower.includes('boss') || lower.includes('manager') || lower.includes('priority')) {
      const hasBossEmail = this.state.inbox.some(e => 
        e.from.toLowerCase().includes('boss') || e.priority === 'urgent'
      );
      if (!hasBossEmail) {
        return {
          canExecute: true, // Can still execute but no match found
          reason: 'No urgent/boss email found in inbox',
          suggestedDivergence: null
        };
      }
    }

    return { canExecute: true, reason: 'Action is feasible', suggestedDivergence: null };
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
