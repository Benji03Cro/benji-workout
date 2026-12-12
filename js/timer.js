// Gym Rest Timer with timestamp accuracy, Web Audio chime, and haptic vibration

export class RestTimer {
  constructor({ onTick, onComplete, getSettings }) {
    this.onTick = onTick;
    this.onComplete = onComplete;
    this.getSettings = getSettings;

    this.durationSeconds = 90;
    this.remainingSeconds = 90;
    this.endTimestamp = null;
    this.running = false;
    this._interval = null;
    this._audioCtx = null;
  }

  _ensureAudioUnlocked() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!this._audioCtx) this._audioCtx = new AudioCtx();
      if (this._audioCtx.state === 'suspended') {
        this._audioCtx.resume().catch(() => {});
      }
    } catch {
      // AudioContext unavailable
    }
  }

  playFinishChime() {
    const settings = this.getSettings();
    if (settings.vibrateEnabled && navigator.vibrate) {
      navigator.vibrate([180, 90, 180, 90, 260]);
    }
    if (!settings.soundEnabled) return;

    try {
      this._ensureAudioUnlocked();
      if (!this._audioCtx) return;
      const now = this._audioCtx.currentTime;
      const freqs = [660, 880, 1100];
      freqs.forEach((freq, idx) => {
        const osc = this._audioCtx.createOscillator();
        const gain = this._audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.14);
        gain.gain.setValueAtTime(0.001, now + idx * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.22, now + idx * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.22);
        osc.connect(gain);
        gain.connect(this._audioCtx.destination);
        osc.start(now + idx * 0.14);
        osc.stop(now + idx * 0.14 + 0.24);
      });
    } catch {
      // Ignore audio errors
    }
  }

  start(seconds = this.durationSeconds) {
    this._ensureAudioUnlocked();
    const secs = Math.max(5, Math.round(seconds));
    this.durationSeconds = secs;
    this.remainingSeconds = secs;
    this.endTimestamp = Date.now() + secs * 1000;
    this.running = true;
    this._startLoop();
    this._emit();
  }

  resume() {
    if (this.running) return;
    this._ensureAudioUnlocked();
    if (this.remainingSeconds <= 0) {
      this.start(this.durationSeconds);
      return;
    }
    this.endTimestamp = Date.now() + this.remainingSeconds * 1000;
    this.running = true;
    this._startLoop();
    this._emit();
  }

  pause() {
    if (!this.running) return;
    this.remainingSeconds = Math.max(0, Math.ceil((this.endTimestamp - Date.now()) / 1000));
    this.running = false;
    this.endTimestamp = null;
    this._stopLoop();
    this._emit();
  }

  reset(seconds = this.durationSeconds) {
    this._stopLoop();
    this.running = false;
    this.endTimestamp = null;
    this.durationSeconds = Math.max(5, Math.round(seconds));
    this.remainingSeconds = this.durationSeconds;
    this._emit();
  }

  adjust(deltaSeconds) {
    if (this.running) {
      const nextRemaining = Math.max(1, Math.ceil((this.endTimestamp - Date.now()) / 1000) + deltaSeconds);
      this.endTimestamp = Date.now() + nextRemaining * 1000;
      this.remainingSeconds = nextRemaining;
      this.durationSeconds = Math.max(this.durationSeconds, nextRemaining);
    } else {
      const next = Math.max(5, this.remainingSeconds + deltaSeconds);
      this.remainingSeconds = next;
      this.durationSeconds = next;
    }
    this._emit();
  }

  _startLoop() {
    this._stopLoop();
    this._interval = setInterval(() => {
      if (!this.running || !this.endTimestamp) return;
      const left = Math.ceil((this.endTimestamp - Date.now()) / 1000);
      if (left <= 0) {
        this.remainingSeconds = 0;
        this.running = false;
        this.endTimestamp = null;
        this._stopLoop();
        this._emit();
        this.playFinishChime();
        if (this.onComplete) this.onComplete();
      } else if (left !== this.remainingSeconds) {
        this.remainingSeconds = left;
        this._emit();
      }
    }, 200);
  }

  _stopLoop() {
    if (this._interval) {
      clearInterval(this._interval);
      this._interval = null;
    }
  }

  getProgress() {
    if (this.durationSeconds <= 0) return 0;
    return Math.min(1, Math.max(0, this.remainingSeconds / this.durationSeconds));
  }

  _emit() {
    if (this.onTick) {
      this.onTick({
        running: this.running,
        remainingSeconds: this.remainingSeconds,
        durationSeconds: this.durationSeconds,
        progress: this.getProgress()
      });
    }
  }
}
