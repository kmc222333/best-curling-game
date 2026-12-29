/**
 * audio.js — Procedural WebAudio synthesizer for PEBBLE & GRANITE.
 * Zero external files: pebble slide rumble, rhythmic broom swish,
 * granite stone clack, rule chimes, and end-scoring fanfare.
 */

export class CurlingAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.noiseBuf = null;
    this.slideNode = null;
    this.slideGain = null;
    this.slideFilter = null;
    this.sweepNode = null;
    this.sweepGain = null;
    this.sweepFilter = null;
    this.sweepPhase = 0;
  }

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    const sr = this.ctx.sampleRate;
    const len = sr * 2;
    this.noiseBuf = this.ctx.createBuffer(1, len, sr);
    const data = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      data[i] = Math.random() * 2 - 1;
    }

    // Continuous pebbled-ice slide rumble loop
    this.slideNode = this.ctx.createBufferSource();
    this.slideNode.buffer = this.noiseBuf;
    this.slideNode.loop = true;
    this.slideFilter = this.ctx.createBiquadFilter();
    this.slideFilter.type = 'bandpass';
    this.slideFilter.frequency.value = 180;
    this.slideFilter.Q.value = 1.4;
    this.slideGain = this.ctx.createGain();
    this.slideGain.gain.value = 0;
    this.slideNode.connect(this.slideFilter).connect(this.slideGain).connect(this.ctx.destination);
    this.slideNode.start();

    // Continuous broom sweeping hiss loop modulated by stroke rhythm
    this.sweepNode = this.ctx.createBufferSource();
    this.sweepNode.buffer = this.noiseBuf;
    this.sweepNode.loop = true;
    this.sweepFilter = this.ctx.createBiquadFilter();
    this.sweepFilter.type = 'bandpass';
    this.sweepFilter.frequency.value = 2100;
    this.sweepFilter.Q.value = 1.1;
    this.sweepGain = this.ctx.createGain();
    this.sweepGain.gain.value = 0;
    this.sweepNode.connect(this.sweepFilter).connect(this.sweepGain).connect(this.ctx.destination);
    this.sweepNode.start();
  }

  setMuted(muted) {
    this.muted = muted;
    if (muted && this.ctx) {
      const now = this.ctx.currentTime;
      if (this.slideGain) this.slideGain.gain.setTargetAtTime(0, now, 0.04);
      if (this.sweepGain) this.sweepGain.gain.setTargetAtTime(0, now, 0.03);
    }
  }

  updateContinuous(maxSpeed, sweepIntensity, dt) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    if (this.muted) {
      this.slideGain.gain.setTargetAtTime(0, now, 0.04);
      this.sweepGain.gain.setTargetAtTime(0, now, 0.03);
      return;
    }

    const speedNorm = Math.min(1, maxSpeed / 3.8);
    this.slideFilter.frequency.setTargetAtTime(140 + speedNorm * 190, now, 0.05);
    this.slideGain.gain.setTargetAtTime(speedNorm > 0.02 ? speedNorm * 0.085 : 0, now, 0.06);

    if (sweepIntensity > 0.05 && maxSpeed > 0.1) {
      this.sweepPhase += dt * (11 + sweepIntensity * 7);
      const pulse = 0.52 + 0.48 * Math.abs(Math.sin(this.sweepPhase));
      this.sweepFilter.frequency.setTargetAtTime(1600 + pulse * 1400, now, 0.02);
      this.sweepGain.gain.setTargetAtTime(sweepIntensity * pulse * 0.095, now, 0.02);
    } else {
      this.sweepGain.gain.setTargetAtTime(0, now, 0.04);
    }
  }

  playRelease() {
    if (!this.ctx || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(135, now);
    osc.frequency.exponentialRampToValueAtTime(72, now + 0.11);
    g.gain.setValueAtTime(0.08, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.12);
    osc.connect(g).connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + 0.13);
  }

  playGraniteClack(impulse = 1.5) {
    if (!this.ctx || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const amp = Math.min(1, Math.max(0.18, impulse / 3.4));

    // Dual modal granite ring
    [1820, 3140].forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq + (Math.random() - 0.5) * 90, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.92, now + 0.055);
      g.gain.setValueAtTime((idx === 0 ? 0.19 : 0.11) * amp, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + (idx === 0 ? 0.068 : 0.042));
      osc.connect(g).connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.075);
    });

    // Crisp transient crack
    if (this.noiseBuf) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuf;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'highpass';
      bp.frequency.value = 1800;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.22 * amp, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.022);
      src.connect(bp).connect(g).connect(this.ctx.destination);
      src.start(now, Math.random() * 0.5, 0.03);
    }
  }

  playRuleAlert(kind = 'info') {
    if (!this.ctx || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const freqs = kind === 'violation' ? [260, 195] : [340, 270];
    freqs.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sawtooth';
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 900;
      osc.frequency.setValueAtTime(f, now + idx * 0.11);
      g.gain.setValueAtTime(0.055, now + idx * 0.11);
      g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.12);
      osc.connect(lp).connect(g).connect(this.ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.13);
    });
  }

  playScoreChime(points = 1) {
    if (!this.ctx || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const notes = [523.25, 659.25, 783.99, 1046.5];
    const count = Math.min(4, Math.max(1, points + 1));
    for (let i = 0; i < count; i++) {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'triangle';
      const t = now + i * 0.085;
      osc.frequency.setValueAtTime(notes[i], t);
      g.gain.setValueAtTime(0.10, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
      osc.connect(g).connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 0.38);
    }
  }
}
