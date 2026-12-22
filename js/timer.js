// Gym Rest Timer with timestamp accuracy, Gain+Limiter Web Audio playback, and background sync
import { clampTimerGain } from './core.js';

const DEFAULT_FINISH_SOUND_URL = './assets/bipzatajmer.mp3.mp4';

export class RestTimer {
  constructor({ onTick, onComplete, onStateChange, getSettings, soundUrl = DEFAULT_FINISH_SOUND_URL }) {
    this.onTick = onTick;
    this.onComplete = onComplete;
    this.onStateChange = onStateChange;
    this.getSettings = getSettings;
    this.soundUrl = soundUrl;

    this.durationSeconds = 90;
    this.remainingSeconds = 90;
    this.endTimestamp = null;
    this.running = false;
    this._interval = null;
    this._audioCtx = null;
    this._audioUnlocked = false;
    this._finishAudioBuffer = null;
    this._bufferLoadPromise = null;
    this._audioEl = null;
    this._elUnlocked = false;
  }

  _getGainValue() {
    const settings = this.getSettings ? this.getSettings() : {};
    return clampTimerGain(settings?.timerGain);
  }

  _createOutputChain(ctx) {
    const gainNode = ctx.createGain();
    gainNode.gain.value = this._getGainValue();

    if (typeof ctx.createDynamicsCompressor === 'function') {
      const compressor = ctx.createDynamicsCompressor();
      if (compressor.threshold) compressor.threshold.value = -3;
      if (compressor.knee) compressor.knee.value = 6;
      if (compressor.ratio) compressor.ratio.value = 12;
      if (compressor.attack) compressor.attack.value = 0.003;
      if (compressor.release) compressor.release.value = 0.15;
      gainNode.connect(compressor);
      compressor.connect(ctx.destination);
    } else {
      gainNode.connect(ctx.destination);
    }
    return gainNode;
  }

  _decodeAudioData(ctx, arrayBuffer) {
    return new Promise((resolve, reject) => {
      try {
        const result = ctx.decodeAudioData(arrayBuffer, resolve, reject);
        if (result && typeof result.then === 'function') {
          result.then(resolve, reject);
        }
      } catch (err) {
        reject(err);
      }
    });
  }

  _preloadAudioBuffer() {
    if (this._finishAudioBuffer || this._bufferLoadPromise || !this.soundUrl) {
      return this._bufferLoadPromise;
    }
    if (typeof fetch !== 'function' || !this._audioCtx) return null;

    const ctx = this._audioCtx;
    this._bufferLoadPromise = fetch(this.soundUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
      })
      .then((arr) => this._decodeAudioData(ctx, arr))
      .then((decoded) => {
        this._finishAudioBuffer = decoded;
        return decoded;
      })
      .catch(() => {
        this._bufferLoadPromise = null;
        return null;
      });

    return this._bufferLoadPromise;
  }

  unlockAudio() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        if (!this._audioCtx) this._audioCtx = new AudioCtx();
        const ctx = this._audioCtx;
        if (ctx.state === 'suspended') {
          ctx.resume().catch(() => {});
        }
        if (!this._audioUnlocked) {
          const buffer = ctx.createBuffer(1, 1, 22050);
          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);
          source.start(0);
          if (ctx.state === 'running') {
            this._audioUnlocked = true;
          }
        }
        this._preloadAudioBuffer();
      }
    } catch {
      // AudioContext unavailable
    }

    try {
      if (typeof Audio !== 'undefined' && this.soundUrl && !this._elUnlocked) {
        if (!this._audioEl) {
          this._audioEl = new Audio(this.soundUrl);
          this._audioEl.preload = 'auto';
        }
        const el = this._audioEl;
        if (el.paused) {
          el.muted = true;
          const p = el.play();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              el.pause();
              el.currentTime = 0;
              el.muted = false;
              this._elUnlocked = true;
            }).catch(() => {
              el.muted = false;
            });
          } else {
            el.pause();
            el.currentTime = 0;
            el.muted = false;
            this._elUnlocked = true;
          }
        }
      }
    } catch {
      // HTMLAudioElement unavailable
    }
  }

  _tryPlayAudioBuffer() {
    try {
      const ctx = this._audioCtx;
      const buffer = this._finishAudioBuffer;
      if (!ctx || !buffer) return false;

      const startSource = () => {
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const output = this._createOutputChain(ctx);
        source.connect(output);
        source.start(0);
      };

      if (ctx.state === 'suspended') {
        ctx.resume().then(startSource).catch(() => this._playFallbackBeep());
      } else {
        startSource();
      }
      return true;
    } catch {
      return false;
    }
  }

  _tryPlayAudioElement() {
    try {
      if (typeof Audio === 'undefined' || !this.soundUrl) return false;
      if (!this._audioEl) {
        this._audioEl = new Audio(this.soundUrl);
        this._audioEl.preload = 'auto';
      }
      const el = this._audioEl;
      el.muted = false;
      el.volume = Math.min(1, Math.max(0.1, this._getGainValue()));
      el.currentTime = 0;
      const playPromise = el.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => this._playFallbackBeep());
      }
      return true;
    } catch {
      return false;
    }
  }

  _playFallbackBeep() {
    try {
      this.unlockAudio();
      const ctx = this._audioCtx;
      if (!ctx) return;

      const scheduleBeeps = () => {
        const now = ctx.currentTime;
        const output = this._createOutputChain(ctx);
        const freqs = [880, 880, 1175];
        freqs.forEach((freq, idx) => {
          const startAt = now + idx * 0.18;
          const osc = ctx.createOscillator();
          const envGain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, startAt);
          envGain.gain.setValueAtTime(0.001, startAt);
          envGain.gain.exponentialRampToValueAtTime(0.28, startAt + 0.015);
          envGain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.14);
          osc.connect(envGain);
          envGain.connect(output);
          osc.start(startAt);
          osc.stop(startAt + 0.15);
        });
      };

      if (ctx.state === 'suspended') {
        ctx.resume().then(scheduleBeeps).catch(() => {});
      } else {
        scheduleBeeps();
      }
    } catch {
      // Ignore audio errors
    }
  }

  playFinishChime() {
    const settings = this.getSettings ? this.getSettings() : {};
    if (settings.vibrateEnabled && typeof navigator !== 'undefined' && navigator.vibrate) {
      navigator.vibrate([180, 90, 180, 90, 260]);
    }
    if (!settings.soundEnabled) return;

    if (this._tryPlayAudioBuffer()) {
      return;
    }
    if (this._tryPlayAudioElement()) {
      return;
    }
    this._playFallbackBeep();
  }

  start(seconds = this.durationSeconds) {
    this.unlockAudio();
    const secs = Math.max(5, Math.round(seconds));
    this.durationSeconds = secs;
    this.remainingSeconds = secs;
    this.endTimestamp = Date.now() + secs * 1000;
    this.running = true;
    this._startLoop();
    this._emit();
    this._emitStateChange();
  }

  resume() {
    if (this.running) return;
    this.unlockAudio();
    if (this.remainingSeconds <= 0) {
      this.start(this.durationSeconds);
      return;
    }
    this.endTimestamp = Date.now() + this.remainingSeconds * 1000;
    this.running = true;
    this._startLoop();
    this._emit();
    this._emitStateChange();
  }

  pause() {
    if (!this.running) return;
    this.remainingSeconds = Math.max(0, Math.ceil((this.endTimestamp - Date.now()) / 1000));
    this.running = false;
    this.endTimestamp = null;
    this._stopLoop();
    this._emit();
    this._emitStateChange();
  }

  reset(seconds = this.durationSeconds) {
    this._stopLoop();
    this.running = false;
    this.endTimestamp = null;
    this.durationSeconds = Math.max(5, Math.round(seconds));
    this.remainingSeconds = this.durationSeconds;
    this._emit();
    this._emitStateChange();
  }

  adjust(deltaSeconds) {
    if (this.running) {
      const nextRemaining = Math.max(1, Math.ceil((this.endTimestamp - Date.now()) / 1000) + deltaSeconds);
      this.endTimestamp = Date.now() + nextRemaining * 1000;
      this.remainingSeconds = nextRemaining;
      this.durationSeconds = Math.max(this.durationSeconds, nextRemaining);
      this._emitStateChange();
    } else {
      const next = Math.max(5, this.remainingSeconds + deltaSeconds);
      this.remainingSeconds = next;
      this.durationSeconds = next;
    }
    this._emit();
  }

  syncFromClock() {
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
  }

  _startLoop() {
    this._stopLoop();
    this._interval = setInterval(() => this.syncFromClock(), 200);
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

  _emitStateChange() {
    if (this.onStateChange) {
      this.onStateChange({
        running: this.running,
        endTimestamp: this.endTimestamp,
        remainingSeconds: this.remainingSeconds
      });
    }
  }
}
