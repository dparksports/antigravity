// ── speech-synth.js ── Companion Voice (window.speechSynthesis) ──
// Implements Trap #4 fix: Auto-ducking. When the Director's Mic activates,
// the Companion is instantly silenced to prevent acoustic feedback loops.

export class CompanionVoice {
  constructor() {
    this.synth = window.speechSynthesis || null;
    this.isSpeaking = false;
    this._voice = null;
    this._rate = 1.0;
    this._pitch = 1.0;
    this._onSpeakingChange = null;
    
    if (this.synth) {
      this._selectVoice();
      // Voices may load async
      this.synth.addEventListener('voiceschanged', () => this._selectVoice());
    }
  }

  _selectVoice() {
    const voices = this.synth?.getVoices() || [];
    // Prefer a high-quality English voice
    this._voice = voices.find(v => v.name.includes('Google') && v.lang.startsWith('en')) ||
                  voices.find(v => v.lang.startsWith('en-US')) ||
                  voices.find(v => v.lang.startsWith('en')) ||
                  voices[0] || null;
  }

  /**
   * Speak text aloud. Returns a promise that resolves when speech ends.
   */
  speak(text) {
    if (!this.synth) return Promise.resolve();

    return new Promise((resolve) => {
      // Cancel any ongoing speech
      this.synth.cancel();

      // PATCH #3: Bind to class instance to prevent Chrome/Safari GC
      // from deleting the utterance mid-sentence (notorious browser bug).
      this._currentUtterance = new SpeechSynthesisUtterance(text);
      if (this._voice) this._currentUtterance.voice = this._voice;
      this._currentUtterance.rate = this._rate;
      this._currentUtterance.pitch = this._pitch;

      this._currentUtterance.onstart = () => {
        this.isSpeaking = true;
        this._onSpeakingChange?.(true);
      };

      this._currentUtterance.onend = () => {
        this.isSpeaking = false;
        this._onSpeakingChange?.(false);
        this._currentUtterance = null; // Free memory safely after completion
        resolve();
      };

      this._currentUtterance.onerror = () => {
        this.isSpeaking = false;
        this._onSpeakingChange?.(false);
        this._currentUtterance = null;
        resolve();
      };

      this.synth.speak(this._currentUtterance);
    });
  }

  /**
   * Speak text with segments that can be visually tracked.
   * Calls onSegment(segmentIndex) as each segment begins.
   */
  async speakSegments(segments, onSegment) {
    for (let i = 0; i < segments.length; i++) {
      if (!this.isSpeaking && i > 0) break; // Interrupted
      onSegment?.(i);
      await this.speak(segments[i]);
      // Brief pause between segments
      await new Promise(r => setTimeout(r, 200));
    }
  }

  /**
   * Trap #4: Auto-duck — instantly silence the companion.
   * Called when the Director's Mic activates.
   */
  silence() {
    if (this.synth) {
      this.synth.cancel();
    }
    this.isSpeaking = false;
    this._onSpeakingChange?.(false);
  }

  onSpeakingChange(cb) {
    this._onSpeakingChange = cb;
  }

  get available() {
    return !!this.synth;
  }
}
