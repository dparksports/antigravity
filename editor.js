// ── editor.js ── Narrative Editor (Textarea + Overlay) + Director's Mic ──
// Uses the battle-tested textarea+overlay technique for Phase 1.
// The textarea handles input natively (no caret bugs).
// The overlay renders the same text with Thread Puller highlights.
// CodeMirror 6 can be integrated in Phase 2 once the core is proven.

import { debounce, showToast } from './utils.js';

export class NarrativeEditor {
  constructor(containerEl, options = {}) {
    this.container = containerEl;
    this.micBtn = options.micBtn;
    this.statusDot = options.statusDot;
    this.statusText = options.statusText;
    this.wordCountEl = options.wordCountEl;
    this.onInput = options.onInput || (() => {});

    this.recognition = null;
    this.isRecording = false;
    this._textarea = null;
    this._overlay = null;
    this._highlightRanges = []; // [{from, to, isAssumption}]
  }

  async init() {
    this._buildEditor();
    this._initSpeechRecognition();
    if (this.micBtn) {
      this.micBtn.addEventListener('click', () => this.toggleMic());
    }
  }

  _buildEditor() {
    // Wrapper
    const wrapper = document.createElement('div');
    wrapper.className = 'editor-wrapper';

    // Highlight overlay (visible text + highlights, no interaction)
    this._overlay = document.createElement('div');
    this._overlay.className = 'editor-overlay';
    this._overlay.setAttribute('aria-hidden', 'true');

    // Textarea (transparent text, receives all input)
    this._textarea = document.createElement('textarea');
    this._textarea.className = 'editor-textarea';
    this._textarea.placeholder = 'Dictate your intent here…';
    this._textarea.spellcheck = true;
    this._textarea.setAttribute('aria-label', 'Director\'s Narrative Input');

    wrapper.appendChild(this._overlay);
    wrapper.appendChild(this._textarea);
    this.container.appendChild(wrapper);

    // Debounced parse
    const debouncedParse = debounce((text) => {
      this.onInput(text);
    }, 800);

    // Input handler
    this._textarea.addEventListener('input', () => {
      const text = this._textarea.value;
      this._updateWordCount(text);
      this._syncOverlay();
      this._setStatus('thinking', 'Parsing…');
      debouncedParse(text);
    });

    // Keep overlay scroll in sync
    this._textarea.addEventListener('scroll', () => {
      this._overlay.scrollTop = this._textarea.scrollTop;
      this._overlay.scrollLeft = this._textarea.scrollLeft;
    });

    // Plain-text paste
    this._textarea.addEventListener('paste', (e) => {
      e.preventDefault();
      const text = e.clipboardData.getData('text/plain');
      const start = this._textarea.selectionStart;
      const end = this._textarea.selectionEnd;
      const before = this._textarea.value.substring(0, start);
      const after = this._textarea.value.substring(end);
      this._textarea.value = before + text + after;
      this._textarea.selectionStart = this._textarea.selectionEnd = start + text.length;
      this._textarea.dispatchEvent(new Event('input'));
    });
  }

  // ── Overlay Sync (renders text with highlights) ──

  _syncOverlay() {
    if (!this._overlay) return;
    const text = this._textarea.value;

    if (this._highlightRanges.length === 0) {
      this._overlay.textContent = text;
      // Trailing newline fix: textarea scrolls differently without trailing content
      if (text.endsWith('\n')) {
        this._overlay.textContent = text + ' ';
      }
      return;
    }

    // Sort highlights by start position
    const sorted = [...this._highlightRanges].sort((a, b) => a.from - b.from);

    let html = '';
    let cursor = 0;

    for (const range of sorted) {
      if (range.from > cursor) {
        html += this._escapeHtml(text.substring(cursor, range.from));
      }
      const cls = range.isAssumption ? 'hl-assumption' : 'hl-active';
      const highlighted = text.substring(range.from, range.to);
      html += `<mark class="${cls}">${this._escapeHtml(highlighted)}</mark>`;
      cursor = range.to;
    }

    if (cursor < text.length) {
      html += this._escapeHtml(text.substring(cursor));
    }

    this._overlay.innerHTML = html;
  }

  _escapeHtml(str) {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ── Public API ──

  getText() {
    return this._textarea?.value || '';
  }

  setText(text) {
    if (this._textarea) {
      this._textarea.value = text;
      this._highlightRanges = [];
      this._syncOverlay();
      this._updateWordCount(text);
    }
  }

  /**
   * Thread Puller: Highlight a quote in the editor.
   * Uses indexOf on the CURRENT text (Trap #2 fix: async desync safety).
   */
  highlightRange(exactQuote, isAssumption = false) {
    this.clearHighlights();
    if (!exactQuote || !this._textarea) return;

    const text = this._textarea.value;
    const lower = text.toLowerCase();
    const quoteLower = exactQuote.toLowerCase();
    const idx = lower.indexOf(quoteLower);
    if (idx === -1) return;

    this._highlightRanges = [{
      from: idx,
      to: idx + exactQuote.length,
      isAssumption
    }];
    this._syncOverlay();

    // Scroll textarea to the highlight position
    this._scrollToOffset(idx);
  }

  clearHighlights() {
    this._highlightRanges = [];
    this._syncOverlay();
  }

  _scrollToOffset(offset) {
    if (!this._textarea) return;
    // Estimate line number from offset
    const text = this._textarea.value.substring(0, offset);
    const lines = text.split('\n').length;
    const lineHeight = parseFloat(getComputedStyle(this._textarea).lineHeight) || 25;
    const scrollTarget = (lines - 3) * lineHeight;
    this._textarea.scrollTop = Math.max(0, scrollTarget);
  }

  // ── Status Indicators ──

  _updateWordCount(text) {
    if (this.wordCountEl) {
      const words = text.trim().split(/\s+/).filter(w => w.length > 0).length;
      this.wordCountEl.textContent = `${words} word${words !== 1 ? 's' : ''}`;
    }
  }

  _setStatus(state, text) {
    if (this.statusDot) this.statusDot.className = `dot ${state}`;
    if (this.statusText) this.statusText.textContent = text;
  }

  setReady() { this._setStatus('ready', 'Parsed'); }
  setThinking() { this._setStatus('thinking', 'Parsing…'); }
  setIdle() { this._setStatus('', 'Ready'); }

  // ── Director's Mic (SpeechRecognition) ──

  _initSpeechRecognition() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      if (this.micBtn) this.micBtn.style.opacity = '0.3';
      return;
    }

    this.recognition = new SR();
    this.recognition.continuous = true;
    this.recognition.interimResults = true;
    this.recognition.lang = 'en-US';

    this.recognition.onresult = (event) => {
      let finalTranscript = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (event.results[i].isFinal) {
          finalTranscript += event.results[i][0].transcript;
        }
      }
      if (finalTranscript) {
        this.appendText(finalTranscript.trim());
        this._setStatus('thinking', 'Parsing…');
        this.onInput(this.getText());
      }
    };

    this.recognition.onerror = (e) => {
      console.warn('SpeechRecognition error:', e.error);
      if (e.error !== 'no-speech') this.stopMic();
    };

    this.recognition.onend = () => {
      if (this.isRecording) {
        try { this.recognition.start(); } catch(e) { this.stopMic(); }
      }
    };
  }

  toggleMic() {
    this.isRecording ? this.stopMic() : this.startMic();
  }

  startMic() {
    if (!this.recognition) return;
    // Trap #4: Auto-duck companion voice when mic starts
    window.speechSynthesis?.cancel();
    try {
      this.recognition.start();
      this.isRecording = true;
      this.micBtn?.classList.add('recording');
      showToast('Director\'s Mic active', 'info', 2000);
    } catch(e) {
      console.warn('Mic start failed:', e);
    }
  }

  stopMic() {
    this.isRecording = false;
    try { this.recognition?.stop(); } catch(e) {}
    this.micBtn?.classList.remove('recording');
  }

  appendText(text) {
    const current = this.getText();
    const sep = current.length > 0 && !current.endsWith(' ') ? ' ' : '';
    this.setText(current + sep + text);
  }
}
