// ── editor.js ── Narrative Editor (CodeMirror 6 + Textarea Fallback) ──
// Attempts to load CM6 from esm.sh for rich editing.
// Falls back to the proven textarea+overlay technique if CM6 fails.
//
// FIX #3 (CodeMirror Horizon):
// Uses CM6's StateField + Decoration API for Thread Puller highlights.
// Absolute offsets feed in via setHighlightsEffect.
// tr.changes.mapPos() handles auto-shift when the user types above
// a highlight — no manual DOM manipulation needed.

import { debounce, showToast } from './utils.js';

// ══════════════════════════════════════════════════════════════
// CM6 DYNAMIC LOADER
// ══════════════════════════════════════════════════════════════

let CM6 = null; // Will hold { EditorState, EditorView, ... } if loaded

async function loadCM6() {
  try {
    // Pin all packages to the SAME @codemirror/state instance using esm.sh's ?deps= 
    // This prevents the "multiple instances" crash.
    const stateVer = '@codemirror/state@6.4.1';
    const deps = `?deps=${stateVer}`;

    const [
      { EditorState, StateField, StateEffect },
      { EditorView, Decoration, keymap, placeholder: cmPlaceholder },
      { defaultKeymap, history, historyKeymap },
      { defaultHighlightStyle, syntaxHighlighting },
    ] = await Promise.all([
      import(`https://esm.sh/${stateVer}`),
      import(`https://esm.sh/@codemirror/view@6.26.3${deps}`),
      import(`https://esm.sh/@codemirror/commands@6.5.0${deps}`),
      import(`https://esm.sh/@codemirror/language@6.10.1${deps}`),
    ]);

    CM6 = {
      EditorState, StateField, StateEffect,
      EditorView, Decoration, keymap, cmPlaceholder,
      defaultKeymap, history, historyKeymap,
      defaultHighlightStyle, syntaxHighlighting,
    };
    return true;
  } catch (err) {
    console.warn('CM6 load failed, using textarea fallback:', err);
    return false;
  }
}

// ══════════════════════════════════════════════════════════════
// NARRATIVE EDITOR CLASS
// ══════════════════════════════════════════════════════════════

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

    // CM6 instances (null if using fallback)
    this._editorView = null;
    this._highlightEffect = null;

    // Textarea fallback instances
    this._textarea = null;
    this._overlay = null;
    this._highlightRanges = [];

    this._useCM6 = false;
  }

  async init() {
    // Try to load CM6
    const cm6Loaded = await loadCM6();

    if (cm6Loaded) {
      try {
        this._buildCM6Editor();
        this._useCM6 = true;
        console.log('CM6 editor initialized');
      } catch (err) {
        console.warn('CM6 init error, falling back:', err);
        this._buildTextareaEditor();
      }
    } else {
      this._buildTextareaEditor();
    }

    this._initSpeechRecognition();
    if (this.micBtn) {
      this.micBtn.addEventListener('click', () => this.toggleMic());
    }
  }

  // ══════════════════════════════════════════════════════════════
  // CM6 EDITOR (Fix #3)
  // ══════════════════════════════════════════════════════════════

  _buildCM6Editor() {
    const {
      EditorState, StateField, StateEffect,
      EditorView, Decoration, keymap, cmPlaceholder,
      defaultKeymap, history, historyKeymap,
      defaultHighlightStyle, syntaxHighlighting,
    } = CM6;

    // 1. Define the Effect to receive highlight offsets from the UI
    this._highlightEffect = StateEffect.define();

    // 2. Define visual decoration styles
    const cyanHighlight = Decoration.mark({ class: 'hl-active' });
    const goldHighlight = Decoration.mark({ class: 'hl-assumption' });

    // 3. Create the StateField for semantic highlights
    const highlightEffect = this._highlightEffect;
    const semanticHighlightField = StateField.define({
      create() {
        return Decoration.none;
      },
      update(decorations, tr) {
        // AUTO-SHIFT: mapPos adjusts offsets when user types above a highlight
        decorations = decorations.map(tr.changes);

        // Apply new highlights from the Web Worker
        for (const e of tr.effects) {
          if (e.is(highlightEffect)) {
            if (e.value === null || e.value.length === 0) {
              decorations = Decoration.none;
            } else {
              let decos = e.value.map(node => {
                const mark = node.isAssumption ? goldHighlight : cyanHighlight;
                return mark.range(node.from, node.to);
              });
              // CRITICAL TRAP: CM6 crashes on unsorted decorations!
              decos.sort((a, b) => a.from - b.from);
              decorations = Decoration.set(decos, true);
            }
          }
        }
        return decorations;
      },
      provide: f => EditorView.decorations.from(f),
    });

    // 4. Debounced parse callback
    const debouncedParse = debounce((text) => {
      this.onInput(text);
    }, 800);

    // 5. Create the EditorView
    const self = this;
    this._editorView = new EditorView({
      state: EditorState.create({
        doc: '',
        extensions: [
          semanticHighlightField,
          history(),
          keymap.of([...defaultKeymap, ...historyKeymap]),
          cmPlaceholder('Dictate your intent here…'),
          syntaxHighlighting(defaultHighlightStyle),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              const text = update.state.doc.toString();
              self._updateWordCount(text);
              self._setStatus('thinking', 'Parsing…');
              debouncedParse(text);
            }
          }),
          // Theme overrides to match Antigravity design system
          EditorView.theme({
            '&': {
              fontSize: '0.95rem',
              fontFamily: 'var(--font-body)',
              height: '100%',
            },
            '.cm-content': {
              caretColor: 'var(--accent-primary)',
              color: 'var(--text-primary)',
              padding: '16px',
              lineHeight: '1.7',
            },
            '.cm-cursor': {
              borderLeftColor: 'var(--accent-primary)',
            },
            '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
              background: 'rgba(0, 229, 255, 0.15) !important',
            },
            '.cm-gutters': {
              display: 'none',
            },
            '.cm-activeLine': {
              backgroundColor: 'rgba(255, 255, 255, 0.02)',
            },
            '.cm-placeholder': {
              color: 'var(--text-muted)',
              fontStyle: 'italic',
            },
          }),
        ],
      }),
      parent: this.container,
    });
  }

  // ══════════════════════════════════════════════════════════════
  // TEXTAREA FALLBACK (Phase 1 proven implementation)
  // ══════════════════════════════════════════════════════════════

  _buildTextareaEditor() {
    const wrapper = document.createElement('div');
    wrapper.className = 'editor-wrapper';

    this._overlay = document.createElement('div');
    this._overlay.className = 'editor-overlay';
    this._overlay.setAttribute('aria-hidden', 'true');

    this._textarea = document.createElement('textarea');
    this._textarea.className = 'editor-textarea';
    this._textarea.placeholder = 'Dictate your intent here…';
    this._textarea.spellcheck = true;
    this._textarea.setAttribute('aria-label', 'Director\'s Narrative Input');

    wrapper.appendChild(this._overlay);
    wrapper.appendChild(this._textarea);
    this.container.appendChild(wrapper);

    const debouncedParse = debounce((text) => {
      this.onInput(text);
    }, 800);

    this._textarea.addEventListener('input', () => {
      const text = this._textarea.value;
      this._updateWordCount(text);
      this._syncOverlay();
      this._setStatus('thinking', 'Parsing…');
      debouncedParse(text);
    });

    this._textarea.addEventListener('scroll', () => {
      this._overlay.scrollTop = this._textarea.scrollTop;
      this._overlay.scrollLeft = this._textarea.scrollLeft;
    });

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

  _syncOverlay() {
    if (!this._overlay) return;
    const text = this._textarea.value;

    if (this._highlightRanges.length === 0) {
      this._overlay.textContent = text;
      if (text.endsWith('\n')) {
        this._overlay.textContent = text + ' ';
      }
      return;
    }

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

  // ══════════════════════════════════════════════════════════════
  // PUBLIC API (works with both CM6 and textarea)
  // ══════════════════════════════════════════════════════════════

  getText() {
    if (this._useCM6 && this._editorView) {
      return this._editorView.state.doc.toString();
    }
    return this._textarea?.value || '';
  }

  setText(text) {
    if (this._useCM6 && this._editorView) {
      this._editorView.dispatch({
        changes: { from: 0, to: this._editorView.state.doc.length, insert: text },
      });
      this._updateWordCount(text);
    } else if (this._textarea) {
      this._textarea.value = text;
      this._highlightRanges = [];
      this._syncOverlay();
      this._updateWordCount(text);
    }
  }

  /**
   * Thread Puller: Highlight a quote in the editor.
   * Uses indexOf on the CURRENT text (Trap #2 fix: async desync safety).
   * CM6: dispatches setHighlightsEffect with absolute offsets.
   * Textarea: updates overlay marks.
   */
  highlightRange(exactQuote, isAssumption = false) {
    this.clearHighlights();
    if (!exactQuote) return;

    const text = this.getText();
    const lower = text.toLowerCase();
    const quoteLower = exactQuote.toLowerCase();
    const idx = lower.indexOf(quoteLower);
    if (idx === -1) return;

    const from = idx;
    const to = idx + exactQuote.length;

    if (this._useCM6 && this._editorView && this._highlightEffect) {
      // CM6 path: dispatch highlight via StateField
      this._editorView.dispatch({
        effects: this._highlightEffect.of([{ from, to, isAssumption }]),
      });
    } else {
      // Textarea path: update overlay
      this._highlightRanges = [{ from, to, isAssumption }];
      this._syncOverlay();
      this._scrollToOffset(from);
    }
  }

  clearHighlights() {
    if (this._useCM6 && this._editorView && this._highlightEffect) {
      this._editorView.dispatch({
        effects: this._highlightEffect.of(null),
      });
    } else {
      this._highlightRanges = [];
      this._syncOverlay();
    }
  }

  _scrollToOffset(offset) {
    if (!this._textarea) return;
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
