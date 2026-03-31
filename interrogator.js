// ── interrogator.js ── Stage 4: The Interrogator — Accountability Dialog ──
// Renders a radically transparent, plain-language defense when the user
// clicks a divergence in the Dual-Track Scrubber.

import { escapeHtml } from './utils.js';

export class Interrogator {
  constructor(modalEl, options = {}) {
    this.modal = modalEl;
    this.defenseContainer = options.defenseContainer;
    this.noteInput = options.noteInput;
    this.closeBtn = options.closeBtn;
    this.submitBtn = options.submitBtn;
    this.dismissBtn = options.dismissBtn;
    this.companionVoice = options.companionVoice;

    this._currentNodeId = null;
    this._currentPlanned = null;
    this._currentActual = null;
    this.onDirectorsNote = null;

    this._bindEvents();
  }

  _bindEvents() {
    this.closeBtn?.addEventListener('click', () => this.close());
    this.dismissBtn?.addEventListener('click', () => this.close());
    
    this.submitBtn?.addEventListener('click', () => {
      const note = this.noteInput?.value?.trim();
      if (note && this._currentNodeId) {
        this.onDirectorsNote?.({
          nodeId: this._currentNodeId,
          note,
          planned: this._currentPlanned,
          actual: this._currentActual,
        });
        this.close();
      }
    });
  }

  /**
   * Open the Interrogation Dialog for a divergence.
   * @param {Object} planned - The planned script node
   * @param {Object} actual - The actual telemetry event
   */
  open(planned, actual) {
    this._currentNodeId = planned?.id || actual?.matched_step_id;
    this._currentPlanned = planned;
    this._currentActual = actual;

    const defense = this.formatDefense(
      planned?.origin_quote || '',
      actual?.causal_defense || 'No specific reason recorded.',
      actual?.action_taken || ''
    );

    this._renderDefense(defense);

    if (this.noteInput) this.noteInput.value = '';
    this.modal?.classList.add('active');

    // Companion Voice: speak the defense aloud
    if (this.companionVoice?.available) {
      const speechText = `${defense.origin.text} ${defense.divergence.text} ${defense.fix.text}`;
      this.companionVoice.speak(speechText);
    }
  }

  close() {
    this.modal?.classList.remove('active');
    this.companionVoice?.silence();
    this._currentNodeId = null;
  }

  /**
   * Format the three-part defense:
   * The Origin, The Divergence, The Fix
   */
  formatDefense(originQuote, causalDefense, actionTaken) {
    return {
      origin: {
        label: 'The Origin',
        text: originQuote
          ? `I took this action because in your original recipe, you explicitly said: "${originQuote}".`
          : 'I was following a step in your recipe.',
      },
      divergence: {
        label: 'The Divergence',
        text: `However, I did not execute it exactly as planned because ${causalDefense}`,
      },
      fix: {
        label: 'The Fix',
        text: 'If you want to override my logic in the future, please issue a Director\'s Note below.',
      },
    };
  }

  _renderDefense(defense) {
    if (!this.defenseContainer) return;

    this.defenseContainer.innerHTML = `
      <div class="defense-section defense-origin">
        <div class="defense-label">${defense.origin.label}</div>
        <div class="defense-text">${escapeHtml(defense.origin.text)}</div>
      </div>
      <div class="defense-section defense-divergence">
        <div class="defense-label">${defense.divergence.label}</div>
        <div class="defense-text">${escapeHtml(defense.divergence.text)}</div>
      </div>
      <div class="defense-section defense-fix">
        <div class="defense-label">${defense.fix.label}</div>
        <div class="defense-text">${escapeHtml(defense.fix.text)}</div>
      </div>
    `;
  }
}
