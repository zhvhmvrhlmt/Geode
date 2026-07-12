// GEODE — procedural audio. No samples; everything is synthesized.
// The context starts on the first user gesture (pointer-lock click).

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.muted = localStorage.getItem('geode.muted') === '1';
    this.engine = null;
    this._throttle = 0;
    this._boost = 0;
    this.trackEl = null;
    this.trackName = null;
    this._bassAvg = 0;
    this._bass = 0;
    this.onTrackEnd = null;
  }

  // ---- music playback with an analyser for scene reactivity ----
  playTrack(url, name) {
    if (!this.ensure()) return false;
    if (!this.trackEl) {
      this.trackEl = new Audio();
      const src = this.ctx.createMediaElementSource(this.trackEl);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.65;
      this.freq = new Uint8Array(this.analyser.frequencyBinCount);
      this.trackGain = this.ctx.createGain();
      this.trackGain.gain.value = 0.9;
      src.connect(this.analyser);
      this.analyser.connect(this.trackGain);
      this.trackGain.connect(this.master);
      this.trackEl.addEventListener('ended', () => {
        this.trackName = null;
        if (this.onTrackEnd) this.onTrackEnd();
      });
    }
    this.trackEl.src = url;
    this.trackEl.play().catch(() => {});
    this.trackName = name;
    return true;
  }

  stopTrack() {
    if (this.trackEl) {
      this.trackEl.pause();
      this.trackEl.removeAttribute('src');
      this.trackEl.load();
    }
    this.trackName = null;
    this._bass = 0;
  }

  // Smoothed bass + beat pulse in [0..1] for driving visuals.
  levels() {
    if (!this.analyser || !this.trackName || this.trackEl.paused) {
      return { bass: 0, beat: 0, playing: false };
    }
    this.analyser.getByteFrequencyData(this.freq);
    let bass = 0;
    for (let i = 1; i <= 8; i++) bass += this.freq[i];
    bass /= 8 * 255;
    this._bassAvg += (bass - this._bassAvg) * 0.02;
    const beat = Math.max(0, bass - this._bassAvg * 1.15) * 3;
    this._bass += (bass - this._bass) * 0.4;
    return { bass: this._bass, beat: Math.min(1, beat), playing: true };
  }

  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return true;
    }
    try {
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    } catch {
      return false;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.5;
    this.master.connect(ctx.destination);

    // ---- engine hum: two detuned saws through a lowpass
    const eGain = ctx.createGain();
    eGain.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 220;
    lp.Q.value = 0.8;
    const o1 = ctx.createOscillator();
    o1.type = 'sawtooth';
    o1.frequency.value = 40;
    const o2 = ctx.createOscillator();
    o2.type = 'sawtooth';
    o2.frequency.value = 53.7;
    o1.connect(lp); o2.connect(lp);
    lp.connect(eGain);
    eGain.connect(this.master);
    o1.start(); o2.start();

    // ---- boost: white noise through a bandpass swell
    const noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const nd = noiseBuf.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuf;
    noise.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 900;
    bp.Q.value = 0.6;
    const bGain = ctx.createGain();
    bGain.gain.value = 0;
    noise.connect(bp); bp.connect(bGain); bGain.connect(this.master);
    noise.start();

    this.engine = { eGain, lp, o1, o2, bGain, bp, noiseBuf };
    return true;
  }

  toggleMute() {
    this.muted = !this.muted;
    localStorage.setItem('geode.muted', this.muted ? '1' : '0');
    if (this.ctx && this.master) {
      this.master.gain.linearRampToValueAtTime(
        this.muted ? 0 : 0.5, this.ctx.currentTime + 0.1,
      );
    }
    return this.muted;
  }

  // Called every frame with smoothed throttle [0..1] and boost [0..1].
  update(throttle, boost, dt) {
    if (!this.engine) return;
    const k = 1 - Math.exp(-dt * 8);
    this._throttle += (throttle - this._throttle) * k;
    this._boost += (boost - this._boost) * k;
    const e = this.engine;
    e.eGain.gain.value = 0.012 + this._throttle * 0.05 + this._boost * 0.02;
    e.lp.frequency.value = 200 + this._throttle * 900 + this._boost * 900;
    e.o1.frequency.value = 38 + this._throttle * 26 + this._boost * 30;
    e.o2.frequency.value = 51 + this._throttle * 34 + this._boost * 42;
    e.bGain.gain.value = this._boost * 0.05;
    e.bp.frequency.value = 700 + this._boost * 1600;
  }

  _env(node, peak, attack, decay) {
    const t = this.ctx.currentTime;
    node.gain.cancelScheduledValues(t);
    node.gain.setValueAtTime(0.0001, t);
    node.gain.exponentialRampToValueAtTime(peak, t + attack);
    node.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  }

  // Entering a geode: rising sweep + noise whoosh.
  warp(down = false) {
    if (!this.ensure()) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    const g = ctx.createGain();
    o.connect(g); g.connect(this.master);
    if (down) {
      o.frequency.setValueAtTime(660, t);
      o.frequency.exponentialRampToValueAtTime(110, t + 0.7);
    } else {
      o.frequency.setValueAtTime(150, t);
      o.frequency.exponentialRampToValueAtTime(740, t + 0.45);
      o.frequency.exponentialRampToValueAtTime(220, t + 0.9);
    }
    this._env(g, 0.16, 0.05, 0.85);
    o.start(t); o.stop(t + 1);

    const noise = ctx.createBufferSource();
    noise.buffer = this.engine.noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(down ? 2400 : 400, t);
    bp.frequency.exponentialRampToValueAtTime(down ? 300 : 2800, t + 0.6);
    bp.Q.value = 1.2;
    const g2 = ctx.createGain();
    noise.connect(bp); bp.connect(g2); g2.connect(this.master);
    this._env(g2, 0.22, 0.08, 0.7);
    noise.start(t); noise.stop(t + 1);
  }

  thud() {
    if (!this.ensure()) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(110, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.16);
    const g = ctx.createGain();
    o.connect(g); g.connect(this.master);
    this._env(g, 0.3, 0.008, 0.18);
    o.start(t); o.stop(t + 0.25);
  }

  blip() {
    if (!this.ensure()) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = 880;
    const g = ctx.createGain();
    o.connect(g); g.connect(this.master);
    this._env(g, 0.05, 0.005, 0.07);
    o.start(t); o.stop(t + 0.1);
  }

  tick() {
    if (!this.ensure()) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = 1720;
    const g = ctx.createGain();
    o.connect(g); g.connect(this.master);
    this._env(g, 0.025, 0.003, 0.04);
    o.start(t); o.stop(t + 0.06);
  }

  chime() {
    if (!this.ensure()) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    [523.25, 783.99].forEach((f, i) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = f;
      const g = ctx.createGain();
      o.connect(g); g.connect(this.master);
      const t0 = t + i * 0.09;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.09, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.5);
      o.start(t0); o.stop(t0 + 0.55);
    });
  }

  deny() {
    if (!this.ensure()) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    [220, 174].forEach((f, i) => {
      const o = ctx.createOscillator();
      o.type = 'square';
      o.frequency.value = f;
      const g = ctx.createGain();
      o.connect(g); g.connect(this.master);
      const t0 = t + i * 0.12;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.06, t0 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);
      o.start(t0); o.stop(t0 + 0.2);
    });
  }
}
