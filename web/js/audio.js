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

  // ================================================== INVADERS MODE KIT
  // A separate bus with a compressor: ten overlapping neon explosions
  // saturate musically instead of hard-clipping the master. Sub-buses let
  // explosions duck the laser/march so the payoff always owns the mix.

  _inv() {
    if (!this.ensure()) return null;
    if (this._invBus) return this._invBus;
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.value = 0.85;
    const dip = ctx.createBiquadFilter(); // whole-bus lowpass, dips on player hit
    dip.type = 'lowpass';
    dip.frequency.value = 18000;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18; comp.knee.value = 12; comp.ratio.value = 4;
    comp.attack.value = 0.003; comp.release.value = 0.15;
    out.connect(dip); dip.connect(comp); comp.connect(this.master);
    const sub = (v) => { const g = ctx.createGain(); g.gain.value = v; g.connect(out); return g; };
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(256);
    for (let i = 0; i < 256; i++) curve[i] = Math.tanh(((i / 255) * 2 - 1) * 30);
    shaper.curve = curve;
    // combo ladder gets a little slapback delay for arcade sparkle
    const delay = ctx.createDelay(0.3);
    delay.delayTime.value = 0.11;
    const fb = ctx.createGain(); fb.gain.value = 0.25;
    delay.connect(fb); fb.connect(delay);
    this._invBus = {
      out, dip, laser: sub(0.55), enemy: sub(0.8), boom: sub(1.0),
      ui: sub(0.7), marchBus: sub(0.9), shaper, delay,
      boomVoices: 0, boltVoices: 0, shotN: 0,
    };
    delay.connect(this._invBus.ui);
    return this._invBus;
  }

  _duck() {
    const b = this._invBus;
    const t = this.ctx.currentTime;
    for (const g of [b.laser, b.marchBus]) {
      g.gain.setTargetAtTime(g === b.laser ? 0.25 : 0.4, t, 0.02);
      g.gain.setTargetAtTime(g === b.laser ? 0.55 : 0.9, t + 0.06, 0.25);
    }
  }

  modeStinger(enter) {
    const b = this._inv();
    if (!b) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.Q.value = 8;
    const g = ctx.createGain();
    o.connect(lp); lp.connect(g); g.connect(b.ui);
    if (enter) {
      o.frequency.setValueAtTime(80, t);
      o.frequency.exponentialRampToValueAtTime(640, t + 0.7);
      lp.frequency.setValueAtTime(200, t);
      lp.frequency.exponentialRampToValueAtTime(4000, t + 0.7);
    } else {
      o.frequency.setValueAtTime(640, t);
      o.frequency.exponentialRampToValueAtTime(80, t + 0.5);
      lp.frequency.setValueAtTime(4000, t);
      lp.frequency.exponentialRampToValueAtTime(200, t + 0.5);
    }
    this._env(g, 0.14, 0.03, enter ? 0.75 : 0.5);
    o.start(t); o.stop(t + 0.9);
    // the march owns the soundtrack: duck any playing music hard
    if (this.trackGain) {
      this.trackGain.gain.setTargetAtTime(enter ? 0.12 : 0.9, t, 0.4);
    }
  }

  // 8/s without fatigue: detune per shot, pan follows the firing wingtip,
  // every 4th shot backs off — the ear never gets the same zap twice.
  zap(side = 1) {
    const b = this._inv();
    if (!b) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    b.shotN += 1;
    const soft = b.shotN % 4 === 0 ? 0.7 : 1;
    const det = 1 + (Math.random() * 2 - 1) * 0.02;
    const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    const dest = pan || b.laser;
    if (pan) { pan.pan.value = side * 0.35; pan.connect(b.laser); }
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 500;
    hp.connect(dest);
    const o1 = ctx.createOscillator();
    o1.type = 'square';
    o1.frequency.setValueAtTime(1760 * det, t);
    o1.frequency.exponentialRampToValueAtTime(440 * det, t + 0.07);
    const g1 = ctx.createGain();
    o1.connect(g1); g1.connect(hp);
    this._env(g1, 0.1 * soft, 0.002, 0.075);
    const o2 = ctx.createOscillator();
    o2.type = 'sawtooth';
    o2.frequency.setValueAtTime(880 * det, t);
    o2.frequency.exponentialRampToValueAtTime(220 * det, t + 0.07);
    const g2 = ctx.createGain();
    o2.connect(g2); g2.connect(hp);
    this._env(g2, 0.04 * soft, 0.002, 0.075);
    o1.start(t); o1.stop(t + 0.1);
    o2.start(t); o2.stop(t + 0.1);
  }

  hitTink() {
    const b = this._inv();
    if (!b) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.engine.noiseBuf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 3000; bp.Q.value = 2;
    const g = ctx.createGain();
    src.connect(bp); bp.connect(g); g.connect(b.enemy);
    this._env(g, 0.08, 0.001, 0.04);
    src.start(t); src.stop(t + 0.06);
  }

  // File pop is pitched by kind (code chirps high, pdfs thud low) with ±10%
  // scatter so a massacre never sounds like one sample on repeat.
  boom(big, kindHz = 1100) {
    const b = this._inv();
    if (!b || b.boomVoices >= 6) return;
    b.boomVoices += 1;
    setTimeout(() => { b.boomVoices -= 1; }, big ? 500 : 250);
    this._duck();
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const noise = ctx.createBufferSource();
    noise.buffer = this.engine.noiseBuf;
    noise.loop = true;
    const f = ctx.createBiquadFilter();
    const g = ctx.createGain();
    noise.connect(f); f.connect(g); g.connect(b.boom);
    if (big) {
      f.type = 'lowpass';
      f.frequency.setValueAtTime(900, t);
      f.frequency.exponentialRampToValueAtTime(120, t + 0.4);
      this._env(g, 0.34, 0.005, 0.38);
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(130, t);
      sub.frequency.exponentialRampToValueAtTime(32, t + 0.35);
      const sg = ctx.createGain();
      sub.connect(sg); sg.connect(b.boom);
      this._env(sg, 0.32, 0.005, 0.35);
      sub.start(t); sub.stop(t + 0.45);
      [220, 311].forEach((fr) => { // dissonant metal for the heavies
        const o = ctx.createOscillator();
        o.type = 'square';
        o.frequency.value = fr;
        const og = ctx.createGain();
        o.connect(og); og.connect(b.boom);
        this._env(og, 0.05, 0.005, 0.4);
        o.start(t); o.stop(t + 0.45);
      });
    } else {
      const hz = kindHz * (0.9 + Math.random() * 0.2);
      f.type = 'bandpass'; f.Q.value = 1.5;
      f.frequency.setValueAtTime(hz, t);
      f.frequency.exponentialRampToValueAtTime(300, t + 0.15);
      this._env(g, 0.26, 0.001, 0.18);
      const thump = ctx.createOscillator();
      thump.type = 'sine';
      thump.frequency.setValueAtTime(600, t);
      thump.frequency.exponentialRampToValueAtTime(80, t + 0.12);
      const tg = ctx.createGain();
      thump.connect(tg); tg.connect(b.boom);
      this._env(tg, 0.2, 0.001, 0.13);
      thump.start(t); thump.stop(t + 0.2);
    }
    noise.start(t); noise.stop(t + (big ? 0.5 : 0.22));
  }

  boltFire(pan = 0) {
    const b = this._inv();
    if (!b || b.boltVoices >= 3) return;
    b.boltVoices += 1;
    setTimeout(() => { b.boltVoices -= 1; }, 160);
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(1300, t);
    o.frequency.exponentialRampToValueAtTime(320, t + 0.15);
    const g = ctx.createGain();
    let dest = b.enemy;
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-0.8, Math.min(0.8, pan));
      p.connect(b.enemy);
      dest = p;
    }
    o.connect(g); g.connect(dest);
    this._env(g, 0.07, 0.005, 0.14);
    o.start(t); o.stop(t + 0.2);
  }

  hurt() {
    const b = this._inv();
    if (!b) return;
    this._duck();
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const noise = ctx.createBufferSource();
    noise.buffer = this.engine.noiseBuf;
    const g = ctx.createGain();
    noise.connect(b.shaper);
    b.shaper.connect(g); g.connect(b.boom);
    this._env(g, 0.22, 0.005, 0.22);
    noise.start(t); noise.stop(t + 0.28);
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(100, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.2);
    const og = ctx.createGain();
    o.connect(og); og.connect(b.boom);
    this._env(og, 0.28, 0.005, 0.2);
    o.start(t); o.stop(t + 0.26);
    // the world muffles for a beat — everything through the bus dips to 900Hz
    b.dip.frequency.cancelScheduledValues(t);
    b.dip.frequency.setValueAtTime(8000, t);
    b.dip.frequency.exponentialRampToValueAtTime(900, t + 0.06);
    b.dip.frequency.exponentialRampToValueAtTime(18000, t + 0.35);
  }

  // The engine of dread: 4-note descending bass locked to formation steps.
  // Note length rides the interval so top speed stays punchy, not smeared.
  march(step, interval = 0.8, contract = false, frantic = false) {
    const b = this._inv();
    if (!b) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const notes = [110, 98, 92.5, 87.31];
    const freq = (contract ? notes[step % 4] / 1.5 : notes[step % 4]);
    const decay = Math.max(0.07, Math.min(0.4, interval * 0.6));
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 260; lp.Q.value = 1;
    lp.connect(b.marchBus);
    const mk = (fr, gain, type = 'square') => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = fr;
      const g = ctx.createGain();
      o.connect(g); g.connect(lp);
      this._env(g, gain, 0.005, decay);
      o.start(t); o.stop(t + decay + 0.05);
    };
    mk(freq, 0.16);
    mk(freq / 2, 0.09, 'sine');
    if (frantic) mk(freq * 1.009, 0.1); // beating detune when few remain
    if (contract) {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = 40;
      const g = ctx.createGain();
      o.connect(g); g.connect(b.boom);
      this._env(g, 0.25, 0.008, 0.16);
      o.start(t); o.stop(t + 0.2);
    }
  }

  diveAlert() {
    const b = this._inv();
    if (!b) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(200, t);
    o.frequency.exponentialRampToValueAtTime(800, t + 0.45);
    const g = ctx.createGain();
    o.connect(g); g.connect(b.enemy);
    this._env(g, 0.06, 0.01, 0.42);
    o.start(t); o.stop(t + 0.5);
  }

  grazeWhoosh() {
    const b = this._inv();
    if (!b) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const noise = ctx.createBufferSource();
    noise.buffer = this.engine.noiseBuf;
    noise.playbackRate.setValueAtTime(1.4, t);
    noise.playbackRate.exponentialRampToValueAtTime(0.7, t + 0.16);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 0.8;
    const g = ctx.createGain();
    noise.connect(bp); bp.connect(g); g.connect(b.ui);
    this._env(g, 0.12, 0.01, 0.14);
    noise.start(t); noise.stop(t + 0.2);
  }

  // Peggle's trick: each chained kill climbs a pentatonic ladder. Caps at
  // +24 semitones and thickens DOWNWARD past the cap — sparkle, not siren.
  comboUp(n) {
    const b = this._inv();
    if (!b) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const steps = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];
    const idx = Math.min(steps.length - 1, n - 2);
    const freq = 660 * Math.pow(2, steps[idx] / 12);
    const mk = (fr) => {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = fr;
      const g = ctx.createGain();
      o.connect(g); g.connect(b.delay); g.connect(b.ui);
      this._env(g, 0.09, 0.001, 0.25);
      o.start(t); o.stop(t + 0.3);
    };
    mk(freq);
    if (idx === steps.length - 1) mk(freq / 2);
  }

  shieldLow() {
    const b = this._inv();
    if (!b) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    [0, 0.09].forEach((d) => {
      const o = ctx.createOscillator();
      o.type = 'sine';
      o.frequency.value = 880;
      const g = ctx.createGain();
      o.connect(g); g.connect(b.ui);
      const t0 = t + d;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.07, t0 + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.06);
      o.start(t0); o.stop(t0 + 0.08);
    });
  }

  waveFanfare() {
    const b = this._inv();
    if (!b) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    [261.6, 329.6, 392, 523.3, 659.3].forEach((f, i) => {
      ['square', 'triangle'].forEach((type, k) => {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = f;
        const g = ctx.createGain();
        o.connect(g); g.connect(b.ui);
        const t0 = t + i * 0.09;
        const last = i === 4;
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(k ? 0.05 : 0.07, t0 + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + (last ? 0.8 : 0.35));
        o.start(t0); o.stop(t0 + (last ? 0.85 : 0.4));
      });
    });
  }

  gameOver() {
    const b = this._inv();
    if (!b) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2000, t);
    lp.frequency.exponentialRampToValueAtTime(200, t + 1.2);
    lp.connect(b.boom);
    [220, 174.6, 146.8, 110].forEach((f, i) => {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      const g = ctx.createGain();
      o.connect(g); g.connect(lp);
      const t0 = t + i * 0.3;
      const last = i === 3;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.16, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + (last ? 1.5 : 0.34));
      o.start(t0); o.stop(t0 + (last ? 1.6 : 0.4));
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
