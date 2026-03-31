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

      const utterance = new SpeechSynthesisUtterance(text);
      if (this._voice) utterance.voice = this._voice;
      utterance.rate = this._rate;
      utterance.pitch = this._pitch;

      utterance.onstart = () => {
        this.isSpeaking = true;
        this._onSpeakingChange?.(true);
      };

      utterance.onend = () => {
        this.isSpeaking = false;
        this._onSpeakingChange?.(false);
        resolve();
      };

      utterance.onerror = () => {
        this.isSpeaking = false;
        this._onSpeakingChange?.(false);
        resolve();
      };

      this.synth.speak(utterance);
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
