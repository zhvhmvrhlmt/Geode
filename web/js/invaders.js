// GEODE — INVADERS MODE (L): your files fight back.
//
// The whole thing is a costume over the live scene: nodes keep their
// identities (labels, colors, colliders) but the layout engine lets go and
// this class drives them as a classic Space Invaders phalanx translated to
// 3D — a sphere of enemies that march in chunky synchronized steps around
// the center and contract inward on a beat that accelerates as they thin.
// Nothing here touches the filesystem: "kills" hide nodes, exit restores
// every material and position snapshot exactly.
//
// Feel rules (hard-won, don't regress):
// - hitstop NEVER stacks and file kills get none — only folders, every 5th
//   combo kill, and wave clear. Constant freeze reads as lag, not impact.
// - damage shake is small; big shake while aiming under pointer lock is a
//   death spiral (shake → miss → more damage).
// - enemies never hitscan; every bolt is visibly dodgeable.
// - only ~48 enemies are ARMED at once; the rest wait dim in the outer
//   shell and stream in, so a 240-file folder isn't a bullet hell slog.

import * as THREE from 'three';
import { KINDS, glowTexture } from './icons.js';
import { R_INT } from './world.js';

const DIFFS = [
  {
    name: 'CHILL', fireInt: 2.8, volleyMax: 2, boltSpeed: 18, spread: 5, lead: 0.3,
    dmg: 8, ramDmg: 15, regenDelay: 2.2, regenRate: 40, diveInt: 13,
    marchScale: 1.3, contractEvery: 10, scoreMult: 0.5,
  },
  {
    name: 'NORMAL', fireInt: 1.7, volleyMax: 3, boltSpeed: 28, spread: 3, lead: 0.55,
    dmg: 14, ramDmg: 22, regenDelay: 3.2, regenRate: 24, diveInt: 8,
    marchScale: 1.0, contractEvery: 8, scoreMult: 1,
  },
  {
    name: 'NIGHTMARE', fireInt: 0.95, volleyMax: 5, boltSpeed: 40, spread: 1.6, lead: 0.75,
    dmg: 25, ramDmg: 34, regenDelay: 5, regenRate: 15, diveInt: 4.5,
    marchScale: 0.8, contractEvery: 5, scoreMult: 2.5,
  },
];

const ARMED_CAP = 48;           // combatants at once; the rest are reinforcements
const MARCH_STEP = 0.09;        // rad per step around the sphere
const CONTRACT = 0.92;          // radius multiplier per descent
const MIN_RH = 16;              // the phalanx stops outside the engagement shell
const FIRE_CD = 0.125;          // player: 8 shots/s held
const COMBO_WINDOW = 2.5;
const THREAT = 0xff2d78;        // the one hostile color — no file kind uses it
const KILL_VERBS = ['VAPORIZED', 'ATOMIZED', 'DUSTED', 'SHREDDED', 'ZAPPED'];
const KIND_HZ = {               // explosion pop frequency by file kind
  code: 1600, image: 2400, audio: 2000, video: 1200, pdf: 900,
  doc: 1400, sheet: 1800, archive: 700, app: 1000, alias: 2200, file: 1100,
};

const tmpV = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();
const tmpV3 = new THREE.Vector3();
const tmpC = new THREE.Color();
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const X_AXIS = new THREE.Vector3(1, 0, 0);

function ringTexture() {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const g = c.getContext('2d');
  g.strokeStyle = 'rgba(255,255,255,1)';
  g.lineWidth = 7;
  g.shadowColor = 'rgba(255,255,255,0.9)';
  g.shadowBlur = 12;
  g.beginPath();
  g.arc(64, 64, 46, 0, Math.PI * 2);
  g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class InvadersMode {
  constructor({ scene, camera, world, ship, hud, audio, ambient }) {
    this.scene = scene;
    this.camera = camera;
    this.world = world;
    this.ship = ship;
    this.hud = hud;
    this.audio = audio;
    this.ambient = ambient;

    this.active = false;
    this.paused = false;
    this.dead = false;
    this.firing = false;
    this.beat = 0;              // 1 on march tick, decays — drives bloom/pulse
    this.diffIdx = Number(localStorage.getItem('geode.invaders.diff') || 1) % DIFFS.length;
    this.best = Number(localStorage.getItem('geode.invaders.best') || 0);

    this._flip = 0;             // neon grade blend 0..1
    this._shake = 0;
    this._fov = 0;
    this._hitstop = 0;
    this._sinceHitstop = 9;
    this._slowmo = 0;
    this._spreadHeat = 0;       // sustained fire blooms the shot cone
    this._shotSide = 1;
    this._raycaster = new THREE.Raycaster();
    this._raycaster.far = 700;

    this._buildPools();
  }

  get diff() { return DIFFS[this.diffIdx]; }

  // ---------------------------------------------------------------- pools

  _buildPools() {
    const g = new THREE.Group();
    g.visible = false;
    this.scene.add(g);
    this.fxGroup = g;

    // tracers: white-hot core + cyan sheath, wingtip → impact
    const cylGeo = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true);
    this.tracers = Array.from({ length: 16 }, () => {
      const grp = new THREE.Group();
      const coreMat = new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, opacity: 0, toneMapped: false,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const sheathMat = new THREE.MeshBasicMaterial({
        color: 0x7de3ff, transparent: true, opacity: 0, toneMapped: false,
        blending: THREE.AdditiveBlending, depthWrite: false,
      });
      const core = new THREE.Mesh(cylGeo, coreMat);
      core.scale.set(0.035, 1, 0.035);
      const sheath = new THREE.Mesh(cylGeo, sheathMat);
      sheath.scale.set(0.12, 1, 0.12);
      grp.add(core, sheath);
      grp.visible = false;
      g.add(grp);
      return { grp, coreMat, sheathMat, t: 0 };
    });

    // enemy bolts: white core inside a magenta halo — reads against bloom
    this.bolts = Array.from({ length: 56 }, () => {
      const grp = new THREE.Group();
      const haloMat = new THREE.SpriteMaterial({
        map: glowTexture(), color: THREAT, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      });
      const halo = new THREE.Sprite(haloMat);
      halo.scale.setScalar(1.8);
      const coreMat = new THREE.SpriteMaterial({
        map: glowTexture(), color: 0xffffff, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      });
      const core = new THREE.Sprite(coreMat);
      core.scale.setScalar(0.7);
      grp.add(halo, core);
      grp.visible = false;
      g.add(grp);
      return { grp, haloMat, coreMat, vel: new THREE.Vector3(), ttl: 0, grazed: false };
    });

    // explosion bursts: Points with per-particle velocity on the JS side
    const MAXP = 90;
    this.bursts = Array.from({ length: 10 }, () => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAXP * 3), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAXP * 3), 3));
      const mat = new THREE.PointsMaterial({
        size: 0.75, transparent: true, opacity: 1, vertexColors: true,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
        sizeAttenuation: true,
      });
      const p = new THREE.Points(geo, mat);
      p.visible = false;
      p.frustumCulled = false;
      g.add(p);
      return { p, vels: new Float32Array(MAXP * 3), n: 0, t: 0, life: 0.7 };
    });

    // shockwave rings (staggerable) + white flashes
    const ringTex = ringTexture();
    this.rings = Array.from({ length: 10 }, () => {
      const mat = new THREE.SpriteMaterial({
        map: ringTex, color: 0xffffff, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      });
      const s = new THREE.Sprite(mat);
      s.visible = false;
      g.add(s);
      return { s, t: 0, delay: 0, big: false };
    });
    this.flashes = Array.from({ length: 8 }, () => {
      const mat = new THREE.SpriteMaterial({
        map: glowTexture(), color: 0xffffff, transparent: true, opacity: 0,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      });
      const s = new THREE.Sprite(mat);
      s.visible = false;
      g.add(s);
      return { s, t: 0 };
    });

    // exactly two dynamic lights, ever: muzzle + folder-death
    this.muzzle = new THREE.PointLight(0xaef8ff, 0, 26, 2);
    this.muzzle.position.set(0, 0, -0.8);
    this.ship.group.add(this.muzzle);
    this.boomLight = new THREE.PointLight(0x29f5ff, 0, 40, 2);
    g.add(this.boomLight);

    // formation lattice: the closing sphere made visible
    const latGeo = new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(1, 1));
    this.latticeMat = new THREE.LineBasicMaterial({
      color: 0x2a1b5e, transparent: true, opacity: 0, toneMapped: false,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.lattice = new THREE.LineSegments(latGeo, this.latticeMat);
    this.lattice.visible = false;
    g.add(this.lattice);
    this._latticeR = 60;
  }

  // ------------------------------------------------------------ lifecycle

  toggle(locked) {
    if (this.active) { this.exit(); return; }
    if (!locked) { this.hud.toast('take the helm first — click to lock in', 'warn'); return; }
    if (this.world.transition) { this.hud.toast('mid-jump — try again in a second', 'warn'); return; }
    this.start();
  }

  start() {
    const items = this.world.nodes.filter((n) => n.type === 'dir' || n.type === 'file');
    if (!items.length) { this.hud.toast('empty sector — nothing to fight', 'warn'); return; }

    this.world.combat = true;
    this.world.grabbed = null;
    this.ship.autopilot = null;

    // snapshot the grade; the Neon Flip tweens toward the combat look
    this._sceneSnap = {
      bg: this.scene.background.clone(),
      fogColor: this.scene.fog.color.clone(),
      fogDensity: this.scene.fog.density,
      ambient: this.ambient ? this.ambient.intensity : null,
    };
    this._flip = 0;

    this.enemies = items.map((node, i) => this._makeEnemy(node, i));
    this._armedPool = Math.min(ARMED_CAP, this.enemies.length);
    this._rebuildColliders();

    this.score = 0;
    this.wave = 1;
    this.combo = 0;
    this._comboT = 0;
    this.shield = 100;
    this._lastHurt = 99;
    this._invulnT = 0;
    this._grazeStreak = 0;
    this._lowArmed = true;
    this.dead = false;
    this.paused = false;
    this.firing = false;
    this._fireCd = 0;
    this._spreadHeat = 0;
    this._hitstop = 0;
    this._slowmo = 0;
    this._marchT = 1.2;
    this._marchTick = 0;
    this._stepDir = 1;
    this._volleyT = this.diff.fireInt * 1.5;
    this._diveT = this.diff.diveInt;
    this._waveClearT = 0;

    this.lattice.visible = true;
    this._latticeR = this._avgArmedR();
    this.fxGroup.visible = true;
    this.active = true;
    this.hud.combatEnter();
    this.hud.setDifficulty(this.diff.name);
    this.hud.combatStats(this._stats());
    this.hud.bigText('INVADERS MODE', 'your files are hostile · hold click to fire · O difficulty · L bail out');
    this._bigTextT = 3.2;
    this.audio.modeStinger(true);
  }

  _makeEnemy(node, index) {
    const obj = node.holder || node.group;
    const wp = obj.getWorldPosition(new THREE.Vector3());
    const rh = Math.max(10, Math.hypot(wp.x, wp.z));
    const isDir = node.type === 'dir';
    const armed = index < ARMED_CAP;

    // material snapshot → neon costume (bodies stay ≤1.0 sat hexes; ACES
    // bleaches over-driven colors white and the kind coding would die)
    const snaps = [];
    let color;
    if (isDir) {
      for (const mat of [node.mats[0], node.mats[2], node.mats[3]]) { // line, rim, halo
        snaps.push({ mat, color: mat.color.getHex(), opacity: mat.opacity });
      }
      node.mats[0].opacity = armed ? 1 : 0.45;
      node.mats[2].opacity = 1;
      node.mats[3].opacity = 0.2;
      color = node.mats[0].color.clone();
    } else {
      const mesh = node.group.children[0];
      const mat = mesh.material;
      snaps.push({
        mat,
        color: mat.color.getHex(),
        emissive: mat.emissive.getHex(),
        emissiveIntensity: mat.emissiveIntensity,
      });
      const hsl = {};
      mat.color.getHSL(hsl);
      mat.color.setHSL(hsl.h, 1.0, 0.62);
      mat.emissive.copy(mat.color);
      mat.emissiveIntensity = armed ? 1.15 : 0.3;
      color = new THREE.Color(KINDS[node.kind]?.color || '#9fb4c8');
    }

    return {
      node, obj, isDir, snaps, color, armed,
      hpMax: isDir ? 3 : 1, hp: isDir ? 3 : 1,
      alive: true, state: 'march',
      az: Math.atan2(wp.z, wp.x), rh, baseRh: rh, y: wp.y, baseY: wp.y,
      bobPhase: Math.random() * Math.PI * 2,
      flashT: 0, spawnT: 1, diveT: 0, windupT: 0, strobeT: 0,
      firedA: false, firedB: false,
      p0: null, p1: null, p2: null,
      kindHz: KIND_HZ[node.kind] || 1100,
    };
  }

  _arm(e) {
    e.armed = true;
    if (e.isDir) {
      this._stageColor(e); // also restores full line opacity
    } else {
      e.node.group.children[0].material.emissiveIntensity = 1.15;
    }
  }

  _refillArmed() {
    let armed = 0;
    for (const e of this.enemies) if (e.alive && e.armed) armed += 1;
    for (const e of this.enemies) {
      if (armed >= this._armedPool) break;
      if (e.alive && !e.armed) { this._arm(e); armed += 1; }
    }
  }

  exit() {
    if (!this.active) return;
    this.active = false;
    this.dead = false;
    this.firing = false;

    // take the costume off — exact restore of everything we touched
    this.scene.background = this._sceneSnap.bg;
    this.scene.fog.color.copy(this._sceneSnap.fogColor);
    this.scene.fog.density = this._sceneSnap.fogDensity;
    if (this.ambient && this._sceneSnap.ambient != null) this.ambient.intensity = this._sceneSnap.ambient;
    for (const e of this.enemies) {
      for (const s of e.snaps) {
        s.mat.color.setHex(s.color);
        if (s.opacity !== undefined) s.mat.opacity = s.opacity;
        if (s.emissive !== undefined) s.mat.emissive.setHex(s.emissive);
        if (s.emissiveIntensity !== undefined) s.mat.emissiveIntensity = s.emissiveIntensity;
      }
      e.obj.visible = true;
      e.obj.scale.setScalar(1);
    }
    this.enemies = [];
    for (const b of this.bolts) { b.ttl = 0; b.grp.visible = false; }
    for (const t of this.tracers) { t.t = 0; t.grp.visible = false; }
    for (const b of this.bursts) { b.t = b.life; b.p.visible = false; }
    for (const r of this.rings) { r.t = 0; r.delay = 0; r.s.visible = false; }
    for (const f of this.flashes) { f.t = 0; f.s.visible = false; }
    this.muzzle.intensity = 0;
    this.boomLight.intensity = 0;
    this.lattice.visible = false;
    this.fxGroup.visible = false;

    this.world.combat = false;
    if (this.world.itemOrder.length) this.world.assignLayout(false); // glide home
    this.hud.combatExit();
    this._saveBest();
    this.hud.toast(`simulation over — score ${this.score.toLocaleString()} · best ${this.best.toLocaleString()}`);
    this.audio.modeStinger(false);
  }

  _saveBest() {
    if (this.score > this.best) {
      this.best = this.score;
      localStorage.setItem('geode.invaders.best', String(this.best));
    }
  }

  restart() {
    this.dead = false;
    this.score = 0;
    this.wave = 1;
    this.combo = 0;
    this.shield = 100;
    this._lastHurt = 99;
    this._invulnT = 0;
    this._grazeStreak = 0;
    this._marchTick = 0;
    this._stepDir = 1;
    this._marchT = 1.2;
    this._diveT = this.diff.diveInt;
    this._volleyT = this.diff.fireInt * 1.5;
    this._spreadHeat = 0;
    this._slowmo = 0;
    for (const b of this.bolts) { b.ttl = 0; b.grp.visible = false; }
    this._reviveAll();
    this.hud.hideBigText();
    this.hud.bigText('WAVE 01', 'again.');
    this._bigTextT = 1.6;
    this.audio.waveFanfare();
  }

  _reviveAll() {
    this.enemies.forEach((e, i) => {
      e.alive = true;
      e.hp = e.hpMax;
      e.state = 'march';
      e.rh = e.baseRh;
      e.y = e.baseY;
      e.spawnT = 0;
      e.armed = i < ARMED_CAP;
      e.obj.visible = true;
      if (e.isDir) this._stageColor(e);
      else {
        e.node.group.children[0].material.emissiveIntensity = e.armed ? 1.15 : 0.3;
      }
    });
    this._rebuildColliders();
  }

  _rebuildColliders() {
    this._colliders = this.enemies.filter((e) => e.alive).map((e) => e.node.collider);
  }

  cycleDifficulty() {
    this.diffIdx = (this.diffIdx + 1) % DIFFS.length;
    localStorage.setItem('geode.invaders.diff', String(this.diffIdx));
    this.hud.setDifficulty(this.diff.name);
    this.hud.toast(`difficulty: ${this.diff.name}`);
    this.audio.blip();
  }

  setPaused(p) {
    if (!this.active) return;
    this.paused = p;
    if (p) this.firing = false;
  }

  // --------------------------------------------------------------- input

  mouseDown() {
    if (!this.active) return;
    if (this.dead) { this.restart(); return; }
    this.firing = true;
  }

  mouseUp() { this.firing = false; }

  // ---------------------------------------------------------- per-frame

  // main routes its dt through here; hitstop/slow-mo bend time for everyone
  scaleDt(dt) {
    this._sinceHitstop += dt;
    if (this._slowmo > 0) {
      this._slowmo -= dt;
      return dt * 0.15;
    }
    if (this._hitstop > 0) {
      this._hitstop -= dt;
      return dt * 0.08;
    }
    return dt;
  }

  _tryHitstop(len) {
    // replace, never stack; and never twice within 100ms — freeze spam
    // reads as jank, not weight
    if (this._sinceHitstop < 0.1) return;
    this._hitstop = len;
    this._sinceHitstop = 0;
  }

  fovKick() { return this._fov * 7 - this.beat * 0.8; }

  bloomStrength(musicPulse) {
    return 0.17 + this._flip * (0.12 + this.beat * 0.11) + musicPulse * 0.08;
  }

  applyShake(camera, dt) {
    if (this._shake > 0.003) {
      camera.position.x += (Math.random() * 2 - 1) * this._shake * 0.35;
      camera.position.y += (Math.random() * 2 - 1) * this._shake * 0.35;
      camera.position.z += (Math.random() * 2 - 1) * this._shake * 0.35;
      camera.rotateZ((Math.random() * 2 - 1) * this._shake * 0.014);
    }
    this._shake *= Math.exp(-dt * 6.5);
  }

  updateAim() {
    if (!this.active || this.dead || this.paused) return;
    this._raycaster.setFromCamera({ x: 0, y: 0 }, this.camera);
    const hit = this._raycaster.intersectObjects(this._colliders, false)[0];
    this.hud.setAimLock(!!hit);
  }

  _avgArmedR() {
    let r = 0; let n = 0;
    for (const e of this.enemies) {
      if (e.alive && e.armed) { r += e.rh; n += 1; }
    }
    return n ? r / n : 40;
  }

  update(dt, elapsed) {
    if (!this.active) return;

    // the Neon Flip: one 0.6s grade tween sells the mode change
    const flipTarget = 1;
    if (this._flip < flipTarget) {
      this._flip = Math.min(1, this._flip + dt / 0.6);
      const f = this._flip;
      this.scene.background.copy(this._sceneSnap.bg).lerp(tmpC.setHex(0x040011), f);
      this.scene.fog.color.copy(this._sceneSnap.fogColor).lerp(tmpC.setHex(0x0a0018), f);
      this.scene.fog.density = this._sceneSnap.fogDensity + (0.0013 - this._sceneSnap.fogDensity) * f;
      if (this.ambient && this._sceneSnap.ambient != null) {
        this.ambient.intensity = this._sceneSnap.ambient * (1 - f * 0.6);
      }
    }

    this.beat *= Math.exp(-dt * 5.5);
    this._fov *= Math.exp(-dt * 9);
    this.muzzle.intensity *= Math.exp(-dt * 18);
    this.boomLight.intensity *= Math.exp(-dt * 14);
    this._spreadHeat = Math.max(0, this._spreadHeat - dt / 0.3);
    this._updateFx(dt);
    this._updateLattice(dt);
    if (this.paused || this.dead) return;

    if (this._bigTextT > 0) {
      this._bigTextT -= dt;
      if (this._bigTextT <= 0) this.hud.hideBigText();
    }

    this._invulnT = Math.max(0, this._invulnT - dt);

    // shield regen — generous by design; the graze system is what keeps
    // dodging worth doing anyway
    this._lastHurt += dt;
    if (this._lastHurt > this.diff.regenDelay && this.shield < 100) {
      this.shield = Math.min(100, this.shield + this.diff.regenRate * dt);
    }

    if (this._comboT > 0) {
      this._comboT -= dt;
      if (this._comboT <= 0) this.combo = 0;
    }

    const alive = this.enemies.filter((e) => e.alive);

    // wave clear → slow-mo breather → meaner revive
    if (!alive.length) {
      if (this._waveClearT === 0) {
        this._waveClearT = 1.6;
        const bonus = Math.round(500 * this.wave * this.diff.scoreMult);
        this.score += bonus;
        this.hud.bigText(`WAVE ${String(this.wave).padStart(2, '0')} CLEAR`, `+${bonus} · they're coming back angrier`);
        this._bigTextT = 2.6;
        this.audio.waveFanfare();
      } else {
        this._waveClearT -= dt;
        if (this._waveClearT <= 0) {
          this._waveClearT = 0;
          this.wave += 1;
          this._marchTick = 0;
          this._reviveAll();
        }
      }
      this.hud.combatStats(this._stats());
      this._updatePlayer(dt);
      return;
    }

    // ---- the march: chunky synchronized steps; tempo rides the ARMED
    // count so every kill in the front rank audibly speeds the beat
    let armedAlive = 0;
    for (const e of alive) if (e.armed) armedAlive += 1;
    const frac = armedAlive / Math.max(1, this._armedPool);
    const waveSpeed = Math.pow(0.94, this.wave - 1);
    const interval = Math.max(0.16, (0.17 + 0.73 * Math.pow(frac, 1.4)) * this.diff.marchScale * waveSpeed);
    this._marchT -= dt;
    if (this._marchT <= 0) {
      this._marchTick += 1;
      const contract = this._marchTick % this.diff.contractEvery === 0;
      const preContract = (this._marchTick + 1) % this.diff.contractEvery === 0;
      // the inhale: one stretched, silent-feeling beat before each descent
      this._marchT = interval * (preContract ? 1.6 : 1);
      if (contract) this._stepDir *= -1;
      let closeness = 0;
      for (const e of alive) {
        if (e.state !== 'march') continue;
        e.az += this._stepDir * MARCH_STEP;
        if (contract && e.armed) {
          e.rh = Math.max(MIN_RH, e.rh * CONTRACT);
          e.y *= CONTRACT;
        }
        if (e.armed) closeness += 1 - (e.rh - MIN_RH) / Math.max(1, e.baseRh - MIN_RH);
      }
      this._closeness = armedAlive ? closeness / armedAlive : 0;
      this.beat = 1;
      if (contract) this._shake = Math.min(1, this._shake + 0.15 + 0.35 * this._closeness);
      this.audio.march(this._marchTick % 4, interval, contract, armedAlive <= 5);
    }

    // ---- enemy volleys: files snipe, folders fire spreads; the closer the
    // phalanx, the faster the trigger
    this._volleyT -= dt;
    if (this._volleyT <= 0) {
      const close = 1 - (this._closeness || 0) * 0.45;
      this._volleyT = this.diff.fireInt * (0.75 + Math.random() * 0.5) * Math.pow(0.93, this.wave - 1) * close;
      const armed = alive.filter((e) => e.armed && e.state === 'march');
      const n = Math.min(armed.length, 1 + Math.floor(Math.random() * this.diff.volleyMax));
      const shooters = new Set();
      for (let i = 0; i < n; i++) shooters.add(armed[Math.floor(Math.random() * armed.length)]);
      for (const e of shooters) {
        if (e.isDir) {
          for (let i = -1; i <= 1; i++) this._enemyFire(e, i * 0.12);
        } else {
          this._enemyFire(e, 0);
        }
      }
    }

    // ---- dives: telegraph LOUDLY, then commit
    this._diveT -= dt;
    if (this._diveT <= 0 && alive.length > 3) {
      this._diveT = this.diff.diveInt * (0.7 + Math.random() * 0.6);
      const fwd = this.ship.forward();
      const candidates = alive.filter((e) => {
        if (e.isDir || !e.armed || e.state !== 'march') return false;
        // bias toward attackers you can see — rear ambushes feel unfair
        tmpV.copy(e.obj.getWorldPosition(tmpV2)).sub(this.ship.pos).normalize();
        return tmpV.dot(fwd) > -0.2;
      });
      if (candidates.length) {
        const e = candidates[Math.floor(Math.random() * candidates.length)];
        e.state = 'windup';
        e.windupT = 0.55;
        e.strobeT = 0;
        this.audio.diveAlert();
      }
    }

    for (const e of alive) this._updateEnemy(e, dt, elapsed);

    this._updatePlayer(dt);
    this.hud.combatStats(this._stats());
  }

  _updateEnemy(e, dt, elapsed) {
    if (e.spawnT < 1) {
      e.spawnT = Math.min(1, e.spawnT + dt * 3.2);
      const s = 0.2 + 0.8 * (1 - Math.pow(1 - e.spawnT, 3));
      e.obj.scale.setScalar(s);
    }

    if (e.flashT > 0) {
      e.flashT -= dt;
      if (e.flashT <= 0) this._setFlash(e, false);
    }

    if (e.state === 'march') {
      const bob = Math.sin(elapsed * 1.7 + e.bobPhase) * 1.6;
      tmpV.set(Math.cos(e.az) * e.rh, e.y + bob, Math.sin(e.az) * e.rh);
      this._glideTo(e.obj, tmpV, dt, 14);
    } else if (e.state === 'windup') {
      // 10Hz strobe + siren already playing: the player has half a second
      // of unmistakable warning before anything charges
      e.windupT -= dt;
      e.strobeT -= dt;
      if (e.strobeT <= 0) {
        e.strobeT = 0.1;
        this._setFlash(e, e.flashOn = !e.flashOn);
      }
      if (e.windupT <= 0) {
        this._setFlash(e, false);
        e.state = 'dive';
        e.diveT = 0;
        e.p0 = e.obj.getWorldPosition(new THREE.Vector3());
        const toShip = this.ship.pos.clone().sub(e.p0);
        const side = tmpV.crossVectors(toShip, Y_AXIS).normalize()
          .multiplyScalar((Math.random() > 0.5 ? 1 : -1) * toShip.length() * 0.45);
        e.p1 = e.p0.clone().add(toShip.clone().multiplyScalar(0.5)).add(side);
        e.p2 = this.ship.pos.clone().addScaledVector(this.ship.vel, 0.6)
          .addScaledVector(toShip.normalize(), 26); // overshoot past the player
      }
    } else if (e.state === 'dive') {
      e.diveT = Math.min(1, e.diveT + dt / 2.1);
      const t = e.diveT;
      const it = 1 - t;
      tmpV.copy(e.p0).multiplyScalar(it * it)
        .addScaledVector(e.p1, 2 * it * t)
        .addScaledVector(e.p2, t * t);
      this._glideTo(e.obj, tmpV, dt, 30);
      if ((t > 0.32 && !e.firedA) || (t > 0.55 && !e.firedB)) {
        if (t > 0.55) e.firedB = true; else e.firedA = true;
        this._enemyFire(e, 0);
      }
      if (t >= 1) {
        e.state = 'return';
        e.firedA = e.firedB = false;
      }
    } else if (e.state === 'return') {
      tmpV.set(Math.cos(e.az) * e.rh, e.y, Math.sin(e.az) * e.rh);
      const wp = e.obj.getWorldPosition(tmpV2);
      if (wp.distanceTo(tmpV) < 3) e.state = 'march';
      else this._glideTo(e.obj, tmpV, dt, 5);
    }

    // ram check — kamikaze: hurts you, kills them
    const wp = e.obj.getWorldPosition(tmpV2);
    const ramR = e.isDir ? (e.node.effR || e.node.radius) + 1.6 : 2.4;
    if (wp.distanceTo(this.ship.pos) < ramR) {
      this._damagePlayer(this.diff.ramDmg, wp);
      this._kill(e, wp, 'RAMMED YOU');
    }
  }

  _glideTo(obj, worldTarget, dt, k) {
    if (!obj.parent) return;
    tmpV3.copy(worldTarget);
    obj.parent.worldToLocal(tmpV3);
    obj.position.lerp(tmpV3, 1 - Math.exp(-dt * k));
  }

  _enemyFire(e, spreadBias) {
    const b = this._takeBolt();
    const from = e.obj.getWorldPosition(new THREE.Vector3());
    if (e.isDir) {
      tmpV.copy(this.ship.pos).sub(from).normalize();
      from.addScaledVector(tmpV, (e.node.effR || e.node.radius) + 1.2);
    }
    const d = this.diff;
    const aim = this.ship.pos.clone()
      .addScaledVector(this.ship.vel, d.lead * (from.distanceTo(this.ship.pos) / d.boltSpeed));
    aim.add(tmpV.randomDirection().multiplyScalar(d.spread * (0.4 + Math.random())));
    if (spreadBias) {
      tmpV.crossVectors(aim.clone().sub(from), Y_AXIS).normalize();
      aim.addScaledVector(tmpV, spreadBias * from.distanceTo(aim));
    }
    b.grp.position.copy(from);
    b.vel.copy(aim.sub(from).normalize().multiplyScalar(d.boltSpeed));
    b.ttl = 7;
    b.grazed = false;
    b.grp.visible = true;
    b.haloMat.opacity = 0.95;
    b.coreMat.opacity = 1;
    // pan the pew to where it came from
    tmpV.copy(from).sub(this.camera.position).normalize();
    tmpV2.copy(X_AXIS).applyQuaternion(this.camera.quaternion);
    this.audio.boltFire(tmpV.dot(tmpV2));
  }

  _takeBolt() {
    let oldest = this.bolts[0];
    for (const b of this.bolts) {
      if (b.ttl <= 0) return b;
      if (b.ttl < oldest.ttl) oldest = b;
    }
    return oldest;
  }

  // ---- the player's guns

  _updatePlayer(dt) {
    this._fireCd -= dt;
    if (this.firing && this._fireCd <= 0 && !this.dead) {
      this._fireCd = FIRE_CD;
      this._fire();
    }

    for (const b of this.bolts) {
      if (b.ttl <= 0) continue;
      b.ttl -= dt;
      b.grp.position.addScaledVector(b.vel, dt);
      if (b.ttl < 0.5) {
        b.haloMat.opacity = b.ttl * 1.9;
        b.coreMat.opacity = b.ttl * 2;
      }
      if (b.ttl <= 0 || (this.world.wall && b.grp.position.length() > R_INT * 0.97)) {
        b.ttl = 0;
        b.grp.visible = false;
        continue;
      }
      const dist = b.grp.position.distanceTo(this.ship.pos);
      if (dist < 1.8 && !this.dead) {
        b.ttl = 0;
        b.grp.visible = false;
        this._damagePlayer(this.diff.dmg, b.grp.position);
      } else if (dist < 2.8 && !b.grazed && !this.dead) {
        // graze: skimming fire pays — dodging stays fun even with a big shield
        b.grazed = true;
        this._grazeStreak += 1;
        const pts = Math.round(25 * this.diff.scoreMult);
        this.score += pts;
        this._comboT = Math.max(this._comboT, COMBO_WINDOW * 0.6);
        this._shake = Math.min(1.6, this._shake + 0.12);
        this.audio.grazeWhoosh();
        if (this._grazeStreak >= 5) {
          this._grazeStreak = 0;
          const bonus = Math.round(500 * this.diff.scoreMult);
          this.score += bonus;
          this.hud.killFeed('COLD BLOOD', bonus, '· 5 grazes ·');
          this.audio.comboUp(8);
        }
      }
    }
  }

  _fire() {
    this._raycaster.setFromCamera({ x: 0, y: 0 }, this.camera);
    // sustained fire blooms the cone: taps stay surgical, hosing gets sloppy
    if (this._spreadHeat > 0.001) {
      const a = this._spreadHeat * 0.03;
      this._raycaster.ray.direction.add(
        tmpV.randomDirection().multiplyScalar(Math.random() * a),
      ).normalize();
    }
    this._spreadHeat = Math.min(1, this._spreadHeat + 0.13);

    const hit = this._raycaster.intersectObjects(this._colliders, false)[0];
    const end = hit ? hit.point.clone()
      : this._raycaster.ray.at(140, new THREE.Vector3()); // converge close on a miss

    this._shotSide *= -1;
    const from = tmpV.set(this._shotSide * 0.95, -0.05, 0.55)
      .applyQuaternion(this.ship.quat).add(this.ship.pos).clone();
    this._spawnTracer(from, end);
    this.muzzle.intensity = 22;
    this._fov = Math.min(1, this._fov + 0.16);
    this.ship.vel.addScaledVector(this.ship.forward(), -0.45); // recoil nudge
    this.audio.zap(this._shotSide);

    if (hit) {
      const e = this.enemies.find((x) => x.node === hit.object.userData.node && x.alive);
      if (e) this._hitEnemy(e, hit.point);
    }
  }

  _spawnTracer(from, to) {
    const tr = this.tracers.find((t) => t.t <= 0) || this.tracers[0];
    const dir = tmpV2.copy(to).sub(from);
    const len = dir.length();
    tr.grp.position.copy(from).addScaledVector(dir, 0.5);
    tr.grp.quaternion.setFromUnitVectors(Y_AXIS, dir.normalize());
    tr.grp.scale.set(1, len, 1);
    tr.coreMat.opacity = 1;
    tr.sheathMat.opacity = 0.35;
    tr.grp.visible = true;
    tr.t = 0.07;
  }

  _hitEnemy(e, point) {
    e.hp -= 1;
    if (e.hp <= 0) {
      this._kill(e, point);
      return;
    }
    this._setFlash(e, true);
    e.flashT = 0.08;
    if (e.isDir) this._stageColor(e, true); // wireframe cyan→amber→red
    this._spawnBurst(point, new THREE.Color(0xffffff), 10, 8);
    this.audio.hitTink();
  }

  // folder damage stages: full → amber → red, applied under the flash
  _stageColor(e, deferred = false) {
    if (!e.isDir) return;
    const hex = e.hp === 1 ? 0xff4433 : (e.hp === 2 ? 0xffd84d : e.snaps[0].color);
    e.stageHex = e.hp === e.hpMax ? null : hex;
    if (!deferred) {
      e.node.mats[0].color.setHex(e.stageHex ?? e.snaps[0].color);
      e.node.mats[2].color.setHex(e.stageHex ?? e.snaps[1].color);
      e.node.mats[0].opacity = e.armed ? 1 : 0.45;
    }
  }

  _setFlash(e, on) {
    if (e.isDir) {
      if (on) {
        e.node.mats[0].color.setHex(0xffffff);
        e.node.mats[2].color.setHex(0xffffff);
      } else {
        e.node.mats[0].color.setHex(e.stageHex ?? e.snaps[0].color);
        e.node.mats[2].color.setHex(e.stageHex ?? e.snaps[1].color);
      }
    } else {
      const mat = e.node.group.children[0].material;
      if (on) {
        mat.emissive.setRGB(1, 1, 1);
        mat.emissiveIntensity = 2.6;
      } else {
        mat.emissive.copy(mat.color);
        mat.emissiveIntensity = e.armed ? 1.15 : 0.3;
      }
    }
  }

  _kill(e, point, verb) {
    e.alive = false;
    e.obj.visible = false;
    this._rebuildColliders();
    this._refillArmed(); // reinforcements stream in from the dim outer shell

    this.combo += 1;
    this._comboT = COMBO_WINDOW;
    const mult = Math.min(8, this.combo);
    const entry = e.node.entry || {};
    const base = e.isDir
      ? 400 + Math.min(300, (entry.items || 0) * 2)
      : 100 + Math.min(300, Math.round((entry.size || 0) / 1e6) * 10);
    const pts = Math.round(base * mult * this.diff.scoreMult);
    this.score += pts;
    this._saveBest();

    const name = entry.name || e.node.name || '???';
    this.hud.killFeed(name, pts, verb || (e.isDir ? 'CRACKED OPEN' : KILL_VERBS[Math.floor(Math.random() * KILL_VERBS.length)]));
    if (this.combo > 1) this.audio.comboUp(this.combo);

    // the payoff — hitstop is precious: folders and every 5th chain kill
    // only, or the whole fight turns to mush
    const aliveLeft = this._colliders.length;
    if (aliveLeft === 0) this._slowmo = 0.8;
    else if (e.isDir) this._tryHitstop(0.07);
    else if (this.combo > 0 && this.combo % 5 === 0) this._tryHitstop(0.09);

    if (aliveLeft === 0) {
      // wave over: live bolts vaporize into sparks during the slow-mo
      for (const b of this.bolts) {
        if (b.ttl > 0) {
          this._spawnBurst(b.grp.position, new THREE.Color(0xffffff), 8, 6);
          b.ttl = 0;
          b.grp.visible = false;
        }
      }
    }

    const dist = point.distanceTo(this.ship.pos);
    this._shake = Math.min(1.6, this._shake + Math.max(0.18, 1.3 - dist / 110) * (e.isDir ? 1.7 : 1));
    this._spawnBurst(point, e.color, e.isDir ? 90 : 36, e.isDir ? 26 : 17);
    this._spawnRing(point, e.color, e.isDir, 0);
    if (e.isDir) {
      this._spawnRing(point, e.color, true, 0.06);
      this._spawnRing(point, e.color, true, 0.12);
      this.boomLight.position.copy(point);
      this.boomLight.color.copy(e.color);
      this.boomLight.intensity = 40;
    }
    this._spawnFlash(point, e.isDir ? 9 : 5);
    this.audio.boom(e.isDir, e.kindHz);
  }

  // ---- FX plumbing

  _spawnBurst(point, color, count, speed) {
    const b = this.bursts.find((x) => x.t >= x.life) || this.bursts[0];
    const pos = b.p.geometry.getAttribute('position');
    const col = b.p.geometry.getAttribute('color');
    for (let i = 0; i < count; i++) {
      pos.setXYZ(i, point.x, point.y, point.z);
      tmpV.randomDirection().multiplyScalar(speed * (0.35 + Math.random()));
      b.vels[i * 3] = tmpV.x; b.vels[i * 3 + 1] = tmpV.y; b.vels[i * 3 + 2] = tmpV.z;
      tmpC.setRGB(1, 1, 1).lerp(color, 0.35 + Math.random() * 0.65);
      col.setXYZ(i, tmpC.r, tmpC.g, tmpC.b);
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    b.p.geometry.setDrawRange(0, count);
    b.n = count;
    b.t = 0;
    b.life = 0.7;
    b.p.material.opacity = 1;
    b.p.visible = true;
  }

  _spawnRing(point, color, big, delay) {
    const r = this.rings.find((x) => x.t <= 0 && x.delay <= 0) || this.rings[0];
    r.s.position.copy(point);
    r.s.material.color.copy(color).lerp(tmpC.setRGB(1, 1, 1), 0.4);
    r.s.material.opacity = 0;
    r.s.scale.setScalar(1.5);
    r.t = 0.45;
    r.delay = delay;
    r.big = big;
  }

  _spawnFlash(point, scale) {
    const f = this.flashes.find((x) => x.t <= 0) || this.flashes[0];
    f.s.position.copy(point);
    f.s.scale.setScalar(scale);
    f.s.material.opacity = 1;
    f.s.visible = true;
    f.t = 0.07;
  }

  _updateFx(dt) {
    for (const t of this.tracers) {
      if (t.t <= 0) continue;
      t.t -= dt;
      const f = Math.max(0, t.t / 0.07);
      t.coreMat.opacity = f;
      t.sheathMat.opacity = f * 0.35;
      if (t.t <= 0) t.grp.visible = false;
    }
    for (const b of this.bursts) {
      if (b.t >= b.life) continue;
      b.t += dt;
      const pos = b.p.geometry.getAttribute('position');
      const drag = Math.exp(-dt * 2.4);
      for (let i = 0; i < b.n; i++) {
        b.vels[i * 3] *= drag; b.vels[i * 3 + 1] *= drag; b.vels[i * 3 + 2] *= drag;
        pos.setXYZ(i,
          pos.getX(i) + b.vels[i * 3] * dt,
          pos.getY(i) + b.vels[i * 3 + 1] * dt,
          pos.getZ(i) + b.vels[i * 3 + 2] * dt);
      }
      pos.needsUpdate = true;
      b.p.material.opacity = Math.max(0, 1 - b.t / b.life);
      if (b.t >= b.life) b.p.visible = false;
    }
    for (const r of this.rings) {
      if (r.delay > 0) {
        r.delay -= dt;
        if (r.delay <= 0) { r.s.visible = true; }
        continue;
      }
      if (r.t <= 0) continue;
      r.s.visible = true;
      r.t -= dt;
      const f = 1 - r.t / 0.45;
      r.s.scale.setScalar(1.5 + f * (r.big ? 22 : 11));
      r.s.material.opacity = 0.9 * (1 - f);
      if (r.t <= 0) r.s.visible = false;
    }
    for (const f of this.flashes) {
      if (f.t <= 0) continue;
      f.t -= dt;
      f.s.material.opacity = Math.max(0, f.t / 0.07);
      if (f.t <= 0) f.s.visible = false;
    }
  }

  // the lattice makes the closing sphere readable: it breathes on the beat
  // and reddens as the phalanx closes in
  _updateLattice(dt) {
    if (!this.lattice.visible) return;
    const target = this._avgArmedR();
    this._latticeR += (target - this._latticeR) * (1 - Math.exp(-dt * 3));
    this.lattice.scale.setScalar(this._latticeR);
    this.latticeMat.opacity = (0.1 + this.beat * 0.3) * this._flip;
    this.latticeMat.color.setHex(0x2a1b5e).lerp(tmpC.setHex(0x7a1f4f), this._closeness || 0);
  }

  // ---- taking hits

  _damagePlayer(amount, srcPos) {
    if (this.dead || this._invulnT > 0) return;
    this._invulnT = 0.15; // a bolt cluster can't melt the shield in one frame
    const wasAbove = this.shield > 25;
    this.shield -= amount;
    this._lastHurt = 0;
    this._grazeStreak = 0;
    this._shake = Math.min(1.2, this._shake + 0.4);
    this.hud.hurtFlash();
    this.audio.hurt();
    if (wasAbove && this.shield <= 25 && this.shield > 0 && this.diffIdx > 0) this.audio.shieldLow();
    if (srcPos) {
      tmpV.copy(this.ship.pos).sub(srcPos).normalize();
      this.ship.vel.addScaledVector(tmpV, 9);
    }
    if (this.shield <= 0) {
      this.shield = 0;
      this.dead = true;
      this.firing = false;
      this._saveBest();
      this.hud.bigText('GAME OVER', `score ${this.score.toLocaleString()} · click to retry · L to flee`, true);
      this._bigTextT = 0; // stays up until restart/exit
      this.audio.gameOver();
      this._shake = 1.6;
    }
  }

  _stats() {
    return {
      score: this.score,
      best: this.best,
      wave: this.wave,
      combo: Math.min(8, this.combo),
      shield: this.shield,
      low: this.shield > 0 && this.shield <= 30,
    };
  }
}
