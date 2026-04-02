// ── scrubber.js ── Stage 3: Dual-Track Scrubber UI ──
// Renders Track A (The Script) and Track B (The Chronicler's actual logs)
// side-by-side with connectors showing matches, divergences, and skips.
//
// TRAP #2 FIX (Scrubber Spatial Alignment):
// When the Chronicler skips a step, Track B inserts a transparent SPACER
// node to hold physical position, ensuring vertical alignment with Track A.
// The divergence connector cleanly cuts across the empty space.

import { escapeHtml } from './utils.js';

export class DualTrackScrubber {
  constructor(containerEl, options = {}) {
    this.container = containerEl;
    this.onDivergenceClick = options.onDivergenceClick || (() => {});
    this.onNodeClick = options.onNodeClick || (() => {});
    this._playbackSpeed = 1;
    this._isPlaying = false;
    this._currentStep = 0;
    this._totalSteps = 0;
    this._sliderEl = options.sliderEl;
    this._speedEl = options.speedEl;
    this._timeEl = options.timeEl;
    this._playBtn = options.playBtn;
    this._rows = []; // Aligned rows for playback
  }

  /**
   * Render the Dual-Track Scrubber with Sparse Array alignment.
   * Uses node IDs to match Track A ↔ Track B, inserting spacers for skips.
   */
  render(scriptNodes, executionLog) {
    this.container.innerHTML = '';

    // ── Build aligned rows by matching on matched_step_id ──
    // Each row = { planned, actual, connectorType }
    this._rows = [];

    // Index execution log by matched_step_id for O(1) lookup
    const logByNodeId = new Map();
    for (const evt of executionLog) {
      logByNodeId.set(evt.matched_step_id, evt);
    }

    for (const node of scriptNodes) {
      const actual = logByNodeId.get(node.id) || null;

      let connectorType = 'pending'; // Not yet reached
      if (actual) {
        if (actual.divergence_flag) {
          connectorType = actual.execution_status === 'skipped' ? 'skipped' :
                          actual.execution_status === 'deferred' ? 'deferred' :
                          actual.execution_status === 'queued' ? 'queued' :
                          actual.execution_status === 'awaiting_director' ? 'awaiting_director' :
                          'divergent';
        } else if (actual.execution_status === 'bypassed') {
          connectorType = 'bypassed';
        } else {
          connectorType = 'match';
        }
      }

      this._rows.push({ planned: node, actual, connectorType });
    }

    this._totalSteps = this._rows.length;

    // ── Render DOM ──
    const trackA = document.createElement('div');
    trackA.className = 'track track-a';
    trackA.innerHTML = '<div class="track-label">Track A — The Script</div>';

    const connectors = document.createElement('div');
    connectors.className = 'track-connectors';

    const trackB = document.createElement('div');
    trackB.className = 'track track-b';
    trackB.innerHTML = '<div class="track-label">Track B — The Chronicler</div>';

    for (let i = 0; i < this._rows.length; i++) {
      const row = this._rows[i];

      // ── Track A node (always present) ──
      const nodeA = this._createTrackNode(row.planned.action, {
        isAssumption: row.planned.is_assumption,
        index: i,
        side: 'script',
        data: row.planned,
        status: 'planned',
      });
      trackA.appendChild(nodeA);

      // ── Connector ──
      const connector = this._createConnector(row, i);
      connectors.appendChild(connector);

      // ── Track B node (or SPACER if skipped) ──
      if (row.actual && !row.actual.divergence_flag) {
        // Executed successfully — green match
        const nodeB = this._createTrackNode(row.actual.action_taken, {
          index: i,
          side: 'chronicler',
          data: row.actual,
          status: 'executed',
        });
        trackB.appendChild(nodeB);
      } else if (row.actual && row.actual.divergence_flag) {
        // Diverged — show what actually happened (with red styling)
        const nodeB = this._createTrackNode(row.actual.action_taken, {
          isDivergent: true,
          index: i,
          side: 'chronicler',
          data: row.actual,
          status: row.actual.execution_status,
        });
        trackB.appendChild(nodeB);
      } else if (row.actual && !row.actual.divergence_flag && row.actual.execution_status === 'bypassed') {
        // Bypassed branch — show with reduced opacity
        const nodeB = this._createTrackNode(row.actual.action_taken, {
          index: i,
          side: 'chronicler',
          data: row.actual,
          status: 'bypassed',
        });
        trackB.appendChild(nodeB);
      } else {
        // SPACER NODE — execution hasn't reached this step yet
        const spacer = this._createSpacerNode(i);
        trackB.appendChild(spacer);
      }
    }

    this.container.appendChild(trackA);
    this.container.appendChild(connectors);
    this.container.appendChild(trackB);

    // ── Bind controls ──
    this._bindSlider();
    this._bindSpeed();
    this._bindPlay();
    this._updateTimeDisplay();
  }

  _createTrackNode(text, options = {}) {
    const node = document.createElement('div');
    node.className = 'track-node';
    node.dataset.index = options.index;
    node.dataset.side = options.side;

    if (options.isDivergent) node.classList.add('divergent');
    if (options.status === 'executed') node.classList.add('matched');
    if (options.status === 'deferred') node.classList.add('deferred');
    if (options.status === 'queued') node.classList.add('queued');
    if (options.status === 'bypassed') {
      node.style.opacity = '0.5';
      node.style.borderStyle = 'dashed';
    }
    if (options.status === 'awaiting_director') {
      node.style.borderColor = '#f59e0b';
      node.style.animation = 'boot-pulse 2s ease-in-out infinite';
    }
    if (options.status === 'replayed') {
      node.style.opacity = '0.4';
      node.style.borderStyle = 'dotted';
    }
    if (options.isAssumption) node.style.borderLeftColor = 'var(--assumption-glow)';

    // Status icon
    const icon = options.status === 'executed' ? '✓' :
                 options.status === 'bypassed' ? '⤸' :
                 options.status === 'awaiting_director' ? '⏸' :
                 options.status === 'replayed' ? '⏩' :
                 options.status === 'skipped' ? '✕' :
                 options.status === 'deferred' ? '⏸' :
                 options.status === 'queued' ? '⏳' :
                 options.status === 'planned' ? '◆' : '◇';

    node.innerHTML = `
      <div class="track-node-header">
        <span class="track-node-icon">${icon}</span>
        <span class="track-node-step">Step ${options.index + 1}</span>
      </div>
      <div class="track-node-text">${escapeHtml(text)}</div>
    `;

    node.addEventListener('click', () => {
      this.onNodeClick(options.data, options.side);
    });

    return node;
  }

  _createSpacerNode(index) {
    const spacer = document.createElement('div');
    spacer.className = 'track-node track-node-spacer';
    spacer.dataset.index = index;
    spacer.innerHTML = `
      <div class="track-node-header">
        <span class="track-node-icon">⋯</span>
        <span class="track-node-step">Step ${index + 1}</span>
      </div>
      <div class="track-node-text" style="font-style: italic; opacity: 0.4;">Pending execution</div>
    `;
    return spacer;
  }

  _createConnector(row, index) {
    const connector = document.createElement('div');
    connector.className = `connector-line ${row.connectorType}`;
    connector.dataset.index = index;

    // Visual indicators per type — use glowing hitbox buttons for clickable divergences
    switch (row.connectorType) {
      case 'match':
        connector.innerHTML = '<span class="connector-icon">═</span>';
        break;
      case 'divergent':
      case 'skipped': {
        const btn = document.createElement('button');
        btn.className = 'divergence-hitbox-btn';
        btn.textContent = '✕';
        btn.title = row.actual?.causal_defense || 'Divergence detected — click to interrogate';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.onDivergenceClick(row.planned, row.actual);
        });
        connector.appendChild(btn);
        break;
      }
      case 'deferred': {
        const btn = document.createElement('button');
        btn.className = 'divergence-hitbox-btn deferred-btn';
        btn.textContent = '⏸';
        btn.title = row.actual?.causal_defense || 'Deferred — click to interrogate';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.onDivergenceClick(row.planned, row.actual);
        });
        connector.appendChild(btn);
        break;
      }
      case 'queued': {
        const btn = document.createElement('button');
        btn.className = 'divergence-hitbox-btn deferred-btn';
        btn.textContent = '⏳';
        btn.title = row.actual?.causal_defense || 'Queued — click to interrogate';
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          this.onDivergenceClick(row.planned, row.actual);
        });
        connector.appendChild(btn);
        break;
      }
      case 'awaiting_director':
        connector.innerHTML = '<span class="connector-icon" style="color: #f59e0b; animation: boot-pulse 2s ease-in-out infinite;">⏸</span>';
        break;
      case 'bypassed':
        connector.innerHTML = '<span class="connector-icon" style="color: var(--text-muted); opacity: 0.5;">⤸</span>';
        break;
      default:
        connector.innerHTML = '<span class="connector-icon">·</span>';
    }

    return connector;
  }

  // ── Playback Controls ──

  _bindSlider() {
    if (!this._sliderEl) return;
    this._sliderEl.max = Math.max(0, this._totalSteps - 1);
    this._sliderEl.value = 0;
    this._sliderEl.removeEventListener('input', this._sliderHandler);
    this._sliderHandler = (e) => {
      this._currentStep = parseInt(e.target.value);
      this._highlightStep(this._currentStep);
      this._updateTimeDisplay();
    };
    this._sliderEl.addEventListener('input', this._sliderHandler);

    // v1.1: Auto-pause when user grabs the slider to prevent play-loop jitter
    this._sliderEl.removeEventListener('mousedown', this._sliderPauseHandler);
    this._sliderPauseHandler = () => {
      if (this._isPlaying) this.pause();
    };
    this._sliderEl.addEventListener('mousedown', this._sliderPauseHandler);
    // Also handle touch for mobile
    this._sliderEl.removeEventListener('touchstart', this._sliderPauseHandler);
    this._sliderEl.addEventListener('touchstart', this._sliderPauseHandler);
  }

  _bindSpeed() {
    if (!this._speedEl) return;
    this._speedEl.removeEventListener('click', this._speedHandler);
    this._speedHandler = () => {
      const speeds = [1, 2, 4];
      const idx = speeds.indexOf(this._playbackSpeed);
      this._playbackSpeed = speeds[(idx + 1) % speeds.length];
      this._speedEl.textContent = `${this._playbackSpeed}×`;
    };
    this._speedEl.addEventListener('click', this._speedHandler);
  }

  _bindPlay() {
    if (!this._playBtn) return;
    this._playBtn.removeEventListener('click', this._playHandler);
    this._playHandler = () => {
      this._isPlaying ? this.pause() : this.play();
    };
    this._playBtn.addEventListener('click', this._playHandler);
  }

  _highlightStep(step) {
    // Remove all executing classes
    this.container.querySelectorAll('.track-node').forEach(n => n.classList.remove('executing'));
    this.container.querySelectorAll('.connector-line').forEach(c => c.classList.remove('executing'));

    // Highlight the row at the current step
    this.container.querySelectorAll(`[data-index="${step}"]`).forEach(el => {
      el.classList.add('executing');
    });
  }

  _updateTimeDisplay() {
    if (this._timeEl) {
      this._timeEl.textContent = `${this._currentStep + 1}/${this._totalSteps}`;
    }
  }

  async play() {
    this._isPlaying = true;
    if (this._playBtn) this._playBtn.textContent = '⏸';

    while (this._isPlaying && this._currentStep < this._totalSteps) {
      this._highlightStep(this._currentStep);
      if (this._sliderEl) this._sliderEl.value = this._currentStep;
      this._updateTimeDisplay();

      await new Promise(r => setTimeout(r, 1200 / this._playbackSpeed));
      this._currentStep++;
    }

    this._isPlaying = false;
    if (this._playBtn) this._playBtn.textContent = '▶';
  }

  pause() {
    this._isPlaying = false;
    if (this._playBtn) this._playBtn.textContent = '▶';
  }

  reset() {
    this._currentStep = 0;
    this._isPlaying = false;
    if (this._sliderEl) this._sliderEl.value = 0;
    if (this._playBtn) this._playBtn.textContent = '▶';
    this._updateTimeDisplay();
    // Remove all executing highlights
    this.container.querySelectorAll('.executing').forEach(el => el.classList.remove('executing'));
  }
}
