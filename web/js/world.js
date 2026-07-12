// GEODE — the world: builds scenes from directory listings, runs the
// balloon enter / shrink exit transitions, collisions, autopilot, picking.
//
// The trick at the heart of it: every folder is a unit geodesic sphere
// scaled to its radius. Entering one scales THAT sphere up around its
// aperture until it IS the room you're in (K = R_INT / r), then the scene
// swaps to the real interior with the ship at the matching spot. Bigger on
// the inside, always.

import * as THREE from 'three';
import { makeGeode, HOLE_COS } from './spheres.js';
import {
  colorFor, kindFor, extOf, labelTexture, glowTexture, KINDS, fmtBytes, fmtDate,
} from './icons.js';
import { iconGeometry } from './icons3d.js';
import {
  listDir, fetchRoots, openPath, thumbUrl, movePath, trashPath, makeDir, backendCaps,
} from './api.js';

// throttle thumbnail generation so a photo folder doesn't stampede the server
const thumbQ = [];
let thumbActive = 0;
function queueThumb(fn) {
  thumbQ.push(fn);
  pumpThumbs();
}
function pumpThumbs() {
  while (thumbActive < 6 && thumbQ.length) {
    const f = thumbQ.shift();
    thumbActive += 1;
    f().catch(() => {}).finally(() => { thumbActive -= 1; pumpThumbs(); });
  }
}

export const R_INT = 130;
const MAX_DIRS = 110;
const MAX_FILES = 240;
const Z = new THREE.Vector3(0, 0, 1);

const tmpV = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpQ2 = new THREE.Quaternion();
const tmpM = new THREE.Matrix4();
const UP_Y = new THREE.Vector3(0, 1, 0);
const FLIP_Y = new THREE.Quaternion().setFromAxisAngle(UP_Y, Math.PI);

function lookQuat(from, to, up = new THREE.Vector3(0, 1, 0)) {
  const m = new THREE.Matrix4().lookAt(from, to, up);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

// C2 smootherstep: velocity AND acceleration hit zero at both ends, so the
// balloon transitions stop without the jerk that reads as a "skip".
function ease(t) { return t * t * t * (t * (t * 6 - 15) + 10); }

export class World {
  constructor(scene, ship, hud, audio) {
    this.scene = scene;
    this.ship = ship;
    this.hud = hud;
    this.audio = audio;
    this.group = new THREE.Group();
    scene.add(this.group);

    this.hidden = false;
    this.stack = [];          // [{name, path, quat}] — path null = galaxy
    this.nodes = [];          // interactable dir/file/sun nodes
    this.pickables = [];      // raycast targets
    this.labels = [];         // {spr, mat, base, near, far}
    this.spins = [];          // {obj, speed, axis}
    this.fadeables = [];      // {mat, base}
    this.disposables = [];    // geometries/materials/textures per scene
    this.wall = null;         // {quat, rimMat} when inside a folder
    this.transition = null;
    this.globalFade = 1;
    this.currentListing = null;
    this.host = 'COSMOS';
    this.oldScene = null;     // the world outside, kept visible through the panels
    this.wallNode = null;     // the geode group we're inside, when entered seamlessly
    this.lastStats = null;
    this.buildTarget = this.group;
    this.onWorldShift = null; // main hooks this to keep the camera continuous
    this.onFileOpen = null;   // main routes this to previews
    this.pulse = 0;           // music reactivity, driven by main
    this.combat = false;      // invaders mode: layout + traversal + file ops pause
    this.sunGlow = null;
    this.sunGroup = null;

    // layout engine: every node glides toward its current view's target
    const qs = new URLSearchParams(window.location.search);
    this.view = qs.get('view') || localStorage.getItem('geode.view') || 'orbit';
    this.sort = qs.get('sort') || localStorage.getItem('geode.sort') || 'name';
    if (!World.VIEWS.includes(this.view)) this.view = 'orbit';
    if (!World.SORTS.includes(this.sort)) this.sort = 'name';
    this.itemOrder = [];      // dir/file nodes in sorted order
    this.typeStars = [];      // type-mode group centers
    this.contentRoot = null;
    this.exitDir = new THREE.Vector3(0, 0, 1);
  }

  static VIEWS = ['orbit', 'grid', 'list'];
  static SORTS = ['name', 'recent', 'size'];

  // ---------------------------------------------------------------- setup

  async init() {
    const roots = await fetchRoots();
    this.rootsData = roots;
    this.host = (roots.host || 'Cosmos').replace(/\.local$/, '').replace(/-/g, ' ');
    this.stack = [{ name: this.host, path: null, quat: null }];
    this.buildGalaxy(roots);
    this.hud.setCrumbs(this.stack);
  }

  clearScene() {
    let os = this.oldScene; // release the whole diorama chain
    while (os) {
      const st = os.userData.state || {};
      for (const d of st.disposables || []) d.dispose();
      os = st.oldScene || null;
    }
    this.oldScene = null;
    this.wallNode = null;
    this.group.clear();
    this.group.position.set(0, 0, 0);
    this.group.scale.setScalar(1);
    this.buildTarget = this.group;
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    this.nodes = [];
    this.pickables = [];
    this.labels = [];
    this.spins = [];
    this.fadeables = [];
    this.wall = null;
    this.itemOrder = [];
    this.typeStars = [];
    this._typeGroups = null;
    this.sunGroup = null;
    this.sunGlow = null;
    this.contentRoot = null;
  }

  track(...items) { this.disposables.push(...items); }
  fade(mat) { this.fadeables.push({ mat, base: mat.opacity }); }

  makeLabel(text, { color, px, strong, scale = 6, near = 25, far = 85 } = {}) {
    const { texture, aspect } = labelTexture(text, { color, px, strong });
    const mat = new THREE.SpriteMaterial({
      map: texture, transparent: true, opacity: 0, depthWrite: false,
    });
    const spr = new THREE.Sprite(mat);
    spr.scale.set(scale * aspect * 0.28, scale * 0.28, 1);
    this.track(texture, mat);
    this.labels.push({ spr, mat, base: 0.95, near, far });
    return spr;
  }

  makeSun({ radius, color, name, sub }) {
    const g = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color, toneMapped: false });
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(radius, 1), mat);
    g.add(core);
    const glowMat = new THREE.SpriteMaterial({
      map: glowTexture(), color, transparent: true, opacity: 0.38,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const glow = new THREE.Sprite(glowMat);
    glow.scale.setScalar(radius * 5.5);
    g.add(glow);
    this.sunGlow = { spr: glow, base: radius * 5.5 };
    this.sunGroup = g;
    const light = new THREE.PointLight(color, 2600, 0, 2);
    g.add(light);
    const label = this.makeLabel(name, {
      strong: true, px: 52, scale: 14, near: 40, far: 400, color: '#eaf6ff',
    });
    label.position.y = radius + 4.5;
    g.add(label);
    if (sub) {
      const sl = this.makeLabel(sub, { px: 34, scale: 8, near: 40, far: 250, color: '#7fa3b8' });
      sl.position.y = radius + 2;
      g.add(sl);
    }
    this.track(mat, glowMat, core.geometry);
    this.fade(mat); this.fade(glowMat);
    this.spins.push({ obj: core, speed: 0.15, axis: new THREE.Vector3(0.3, 1, 0.1).normalize() });
    const node = { type: 'sun', name, group: g, radius };
    core.userData.node = node;
    this.pickables.push(core);
    this.buildTarget.add(g);
    return g;
  }

  addDirNode(entry, pos, faceOut = false) {
    const radius = THREE.MathUtils.clamp(3.6 + Math.log2(1 + (entry.items || 0)) * 1.05, 3.6, 8.5);
    const color = colorFor(entry.name);
    const geode = makeGeode({ radius, color, items: entry.items, denied: entry.denied });

    // holder carries position + label; the geode shell inside rotates to
    // keep its aperture facing the ship (so you never smack into the back)
    const holder = new THREE.Group();
    holder.position.copy(pos);
    holder.add(geode.group);
    geode.group.quaternion.copy(lookQuat(pos, tmpV.set(0, 0, 0)));
    if (!faceOut) {
      geode.group.quaternion.multiply(FLIP_Y);
    }
    for (const m of geode.mats) this.fade(m);
    if (geode.group.userData.dotsGeometry) this.track(geode.group.userData.dotsGeometry);
    this.track(...geode.mats);

    const label = this.makeLabel(entry.name, { strong: true, px: 44, scale: 7, far: 105 });
    label.position.y = -(radius + 2.2);
    holder.add(label);

    const node = {
      type: 'dir', entry, group: geode.group, holder, collider: geode.collider,
      radius, effR: radius, label, detail: null,
      rimMat: geode.rimMat, haloMat: geode.haloMat, mats: geode.mats,
      denied: entry.denied,
    };
    geode.collider.userData.node = node;
    this.nodes.push(node);
    this.pickables.push(geode.collider);
    this.buildTarget.add(holder); // ring groups may re-parent via .add()
    return node;
  }

  addFileNode(entry, pos, seed = 0) {
    const kind = kindFor(entry);
    const color = new THREE.Color(KINDS[kind].color);
    const group = new THREE.Group();
    group.position.copy(pos);

    const mat = new THREE.MeshStandardMaterial({
      color,
      metalness: 0.3,
      roughness: 0.42,
      emissive: color,
      emissiveIntensity: 0.22,
      transparent: true,
      opacity: 1,
    });
    const mesh = new THREE.Mesh(iconGeometry(kind), mat);
    mesh.rotation.y = seed * 0.9;
    group.add(mesh);
    this.track(mat);
    this.fade(mat);
    this.spins.push({
      obj: mesh,
      speed: 0.35 + ((seed * 7919) % 10) * 0.04,
      axis: new THREE.Vector3(0, 1, 0),
    });

    // picking / hover volume
    const colliderMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    const collider = new THREE.Mesh(new THREE.SphereGeometry(1.9, 10, 8), colliderMat);
    group.add(collider);
    this.track(colliderMat, collider.geometry);

    const short = entry.name.length > 26 ? entry.name.slice(0, 24) + '…' : entry.name;
    const label = this.makeLabel(short, { px: 34, scale: 3.6, far: 52 });
    label.position.y = -2.2;
    group.add(label);

    const node = {
      type: 'file', entry, group, kind, radius: 1.6, effR: 1.6, label, detail: null,
      collider,
    };
    collider.userData.node = node;
    this.nodes.push(node);
    this.pickables.push(collider);
    this.buildTarget.add(group);

    // real image thumbnails replace the generic icon once they arrive
    if (kind === 'image') {
      queueThumb(async () => {
        const url = await thumbUrl(entry.path);
        if (!url || node.dead) return;
        await new Promise((resolve) => {
          new THREE.TextureLoader().load(url, (tex) => {
            if (node.dead) { tex.dispose(); resolve(); return; }
            tex.colorSpace = THREE.SRGBColorSpace;
            const a = (tex.image.width || 1) / (tex.image.height || 1);
            const tmat = new THREE.SpriteMaterial({ map: tex, transparent: true, opacity: 0.98 });
            const spr = new THREE.Sprite(tmat);
            spr.scale.set(a >= 1 ? 3.6 : 3.6 * a, a >= 1 ? 3.6 / a : 3.6, 1);
            group.add(spr);
            mesh.visible = false;
            this.track(tmat, tex);
            this.fade(tmat);
            node.thumb = spr;
            resolve();
          }, undefined, () => resolve());
        });
      });
    }
    return node;
  }

  ringLayout(count, startRadius, capBase, step) {
    // returns array of {pos, ring} using ring groups of growing capacity
    const out = [];
    let placed = 0; let ring = 0;
    while (placed < count) {
      const r = startRadius + ring * step;
      const cap = Math.max(6, Math.floor((2 * Math.PI * r) / capBase));
      const inRing = Math.min(cap, count - placed);
      for (let i = 0; i < inRing; i++) {
        const a = (i / inRing) * Math.PI * 2 + ring * 0.7;
        out.push({
          pos: new THREE.Vector3(
            Math.cos(a) * r,
            Math.sin((placed + i) * 1.7) * (4 + ring * 1.5),
            Math.sin(a) * r,
          ),
          ring,
        });
      }
      placed += inRing;
      ring += 1;
    }
    return out;
  }

  buildGalaxy(roots) {
    this.clearScene();
    this.currentListing = null;
    this.makeSun({ radius: 4.5, color: new THREE.Color(0xfff3d6), name: this.host, sub: 'your machine' });

    const entries = roots.entries || [];
    const ringR = 58;
    entries.forEach((e, i) => {
      const a = (i / entries.length) * Math.PI * 2 - Math.PI / 2;
      const pos = new THREE.Vector3(Math.cos(a) * ringR, Math.sin(i * 2.4) * 8, Math.sin(a) * ringR);
      this.addDirNode(e, pos, true);
    });
    this.lastStats = { dirs: entries.length, files: 0, bytes: 0, total: entries.length, shown: entries.length };
    this.hud.setStats(this.lastStats);
  }

  buildFolder(listing, wallQuat) {
    this.clearScene();
    this.currentListing = listing;
    const color = colorFor(listing.name || listing.path);

    const wall = makeGeode({ radius: R_INT, color, interior: true });
    wall.group.quaternion.copy(wallQuat);
    for (const m of wall.mats) this.fade(m);
    this.track(...wall.mats);
    this.group.add(wall.group);
    this.wall = { quat: wallQuat.clone(), rimMat: wall.rimMat };

    this.exitDir = Z.clone().applyQuaternion(wallQuat);
    this.buildContent(listing);
  }

  // Suns, sub-geodes, file icons — into whatever this.buildTarget is.
  buildContent(listing) {
    const color = colorFor(listing.name || listing.path);
    const dirs = listing.entries.filter((e) => e.is_dir);
    const files = listing.entries.filter((e) => !e.is_dir);
    const shownDirs = dirs.slice(0, MAX_DIRS);
    const shownFiles = files.slice(0, MAX_FILES);

    this.makeSun({
      radius: 4.5, color, name: listing.name || listing.path,
      sub: listing.entries.length === 0 ? 'empty — nothing but stardust' : '',
    });

    this.contentRoot = this.buildTarget;
    shownDirs.forEach((e) => this.addDirNode(e, new THREE.Vector3()));
    shownFiles.forEach((e, i) => this.addFileNode(e, new THREE.Vector3(), i));
    this.assignLayout(true);

    const hiddenCount = (dirs.length - shownDirs.length) + (files.length - shownFiles.length)
      + (listing.total - listing.entries.length);
    if (hiddenCount > 0) {
      const more = this.makeLabel(
        `+ ${hiddenCount}${listing.total_capped ? '+' : ''} more not shown`,
        { px: 40, scale: 10, color: '#8899aa', near: 0, far: 500 },
      );
      more.position.set(0, -26, 0);
      this.buildTarget.add(more);
    }

    this.lastStats = {
      dirs: dirs.length,
      files: files.length,
      bytes: shownFiles.reduce((s, e) => s + (e.size || 0), 0),
      total: listing.total,
      shown: listing.entries.length,
    };
    this.hud.setStats(this.lastStats);
  }

  // ----------------------------------------------------- layout engine

  cycleView() {
    const v = World.VIEWS;
    this.view = v[(v.indexOf(this.view) + 1) % v.length];
    localStorage.setItem('geode.view', this.view);
    if (this.itemOrder.length) this.assignLayout(false);
    return this.view;
  }

  cycleSort() {
    const s = World.SORTS;
    this.sort = s[(s.indexOf(this.sort) + 1) % s.length];
    localStorage.setItem('geode.sort', this.sort);
    if (this.itemOrder.length) this.assignLayout(false);
    return this.sort;
  }

  _metric(n) {
    return n.entry.is_dir ? (n.entry.items || 0) * 4096 : (n.entry.size || 0);
  }

  // Sort items and compute every mode's target data on each node.
  assignLayout(snap) {
    const items = this.nodes.filter((n) => n.type === 'dir' || n.type === 'file');
    if (this.sort === 'recent') {
      items.sort((a, b) => (b.entry.mtime || 0) - (a.entry.mtime || 0));
    } else if (this.sort === 'size') {
      items.sort((a, b) => this._metric(b) - this._metric(a));
    } else {
      items.sort((a, b) => (a.entry.is_dir === b.entry.is_dir
        ? a.entry.name.toLowerCase().localeCompare(b.entry.name.toLowerCase())
        : (a.entry.is_dir ? -1 : 1)));
    }
    this.itemOrder = items;

    // basis facing the exit aperture, so grids/lists greet you on arrival
    const n = this.exitDir.clone().normalize();
    const up = Math.abs(n.y) > 0.98 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const right = new THREE.Vector3().crossVectors(up, n).normalize();
    const upG = new THREE.Vector3().crossVectors(n, right).normalize();
    this._basis = { n, right, upG };

    // ORBIT — dirs on inner rings, files outward (classic look)
    const orbitAssign = (list, startR, capBase, step, baseRing) => {
      let placed = 0; let ring = 0;
      while (placed < list.length) {
        const r = startR + ring * step;
        const cap = Math.max(6, Math.floor((2 * Math.PI * r) / capBase));
        const inRing = Math.min(cap, list.length - placed);
        for (let i = 0; i < inRing; i++) {
          const node = list[placed + i];
          const rr = baseRing + ring;
          // age physics: stale files drift toward dustier outer orbits
          const ageDays = (Date.now() / 1000 - (node.entry.mtime || 0)) / 86400;
          const drift = 1 + THREE.MathUtils.clamp(ageDays / 365, 0, 1) * 0.18;
          node.orbitT = {
            r: r * drift,
            phase: (i / inRing) * Math.PI * 2 + ring * 0.7,
            speed: (rr % 2 ? -1 : 1) * (0.015 + 0.012 / (rr + 1)),
            y: Math.sin((placed + i) * 1.7) * (4 + ring * 1.5),
          };
        }
        placed += inRing;
        ring += 1;
      }
      return ring;
    };
    const dirItems = items.filter((x) => x.type === 'dir');
    const fileItems = items.filter((x) => x.type === 'file');
    const dirRings = orbitAssign(dirItems, 42, 26, 17, 0);
    orbitAssign(fileItems, 44 + dirRings * 17, 10, 11, dirRings);

    // GRID — layered wall of cells facing the exit
    {
      const cell = 10.5; const rowH = 9.5;
      const perRow = Math.min(16, Math.max(4, Math.ceil(Math.sqrt(items.length) * 1.4)));
      const rowsPerLayer = 12;
      const perLayer = perRow * rowsPerLayer;
      items.forEach((node, i) => {
        const layer = Math.floor(i / perLayer);
        const idx = i % perLayer;
        const row = Math.floor(idx / perRow);
        const col = idx % perRow;
        const rowsThis = Math.min(rowsPerLayer, Math.ceil((Math.min(items.length - layer * perLayer, perLayer)) / perRow));
        node.gridPos = new THREE.Vector3()
          .addScaledVector(right, (col - (perRow - 1) / 2) * cell)
          .addScaledVector(upG, ((rowsThis - 1) / 2 - row) * rowH)
          .addScaledVector(n, 24 - layer * 34);
      });
    }

    // LIST — two columns per layer, details off to the right
    {
      const rowH = 6.2; const rowsPerCol = 20; const colX = [-46, 22];
      const perLayer = rowsPerCol * colX.length;
      items.forEach((node, i) => {
        const layer = Math.floor(i / perLayer);
        const idx = i % perLayer;
        const colI = Math.floor(idx / rowsPerCol);
        const row = idx % rowsPerCol;
        node.listPos = new THREE.Vector3()
          .addScaledVector(right, colX[colI])
          .addScaledVector(upG, ((rowsPerCol - 1) / 2 - row) * rowH)
          .addScaledVector(n, 26 - layer * 40);
      });
    }

    if (this.view === 'list') this.ensureDetails();

    if (snap) this.applyLayout(1, 0, true);
  }

  ensureDetails() {
    for (const node of this.itemOrder) {
      if (node.detail) continue;
      const e = node.entry;
      const type = e.is_dir ? 'FOLDER' : (extOf(e.name) || KINDS[node.kind || 'file'].label).toUpperCase();
      const text = e.is_dir
        ? `${type} · ${e.items}${e.items_capped ? '+' : ''} items · ${fmtDate(e.mtime)}`
        : `${type} · ${fmtBytes(e.size)} · ${fmtDate(e.mtime)}`;
      const spr = this.makeLabel(text, { px: 30, scale: 4.6, far: 60, color: '#7fa3b8' });
      (node.holder || node.group).add(spr);
      node.detail = spr;
      spr.visible = false;
    }
  }

  // Per-frame: glide every node (and its labels, and the sun) toward the
  // active view's target.
  applyLayout(dt, elapsed, snap = false) {
    if (!this.itemOrder.length || this.combat) return;
    const k = snap ? 1 : 1 - Math.exp(-dt * 3.5);
    const { right } = this._basis;
    const listMode = this.view === 'list';

    for (const node of this.itemOrder) {
      if (node === this.grabbed) continue;
      const obj = node.holder || node.group;
      const t = this._target(node, elapsed, tmpV2);
      if (snap) obj.position.copy(t);
      else obj.position.lerp(t, k);

      if (node.type === 'dir') {
        const targetR = this.view === 'grid' ? 3.2 : (listMode ? 2.2 : node.radius);
        const s = snap ? targetR : node.group.scale.x + (targetR - node.group.scale.x) * k;
        node.group.scale.setScalar(s);
        node.effR = s;
      }
      // labels: under the item, or off to the right in list mode
      const lt = listMode
        ? tmpV.copy(right).multiplyScalar(14)
        : tmpV.set(0, node.type === 'dir' ? -(node.effR + 2.2) : -2.2, 0);
      if (snap) node.label.position.copy(lt);
      else node.label.position.lerp(lt, k);
      if (node.detail) {
        node.detail.visible = listMode;
        node.detail.position.copy(right).multiplyScalar(44);
      }
    }

    if (this.sunGroup) {
      const st = tmpV.set(0, this.view === 'orbit' ? 0 : 82, 0);
      if (snap) this.sunGroup.position.copy(st);
      else this.sunGroup.position.lerp(st, k);
    }
  }

  _target(node, t, out) {
    if (this.view === 'grid' && node.gridPos) return out.copy(node.gridPos);
    if (this.view === 'list' && node.listPos) return out.copy(node.listPos);
    const o = node.orbitT;
    if (!o) return out.copy((node.holder || node.group).position);
    const a = o.phase + t * o.speed;
    return out.set(Math.cos(a) * o.r, o.y, Math.sin(a) * o.r);
  }

  // ------------------------------------------------------------ traversal

  // Seamless entry: the whole outer world scales up around the aperture
  // point while the player keeps flying. No teleport, no swap — at the end
  // we rebase coordinates (world + ship + camera together), which the eye
  // can't see.
  startEnter(node) {
    if (this.transition || node.denied) return;
    // deeper layers stay in memory (for seamless exits) but stop rendering
    if (this.oldScene) this.oldScene.visible = false;

    const enterR = node.effR || node.radius;
    const wp = node.group.getWorldPosition(new THREE.Vector3());
    const wq = node.group.getWorldQuaternion(new THREE.Quaternion());
    const H0 = wp.clone().add(tmpV.copy(Z).applyQuaternion(wq).multiplyScalar(enterR));

    // wrap the entire current scene so one transform scales it all,
    // stashing this level's interactivity so an exit can restore it intact
    const gOld = new THREE.Group();
    while (this.group.children.length) gOld.add(this.group.children[0]);
    this.group.add(gOld);
    gOld.userData.state = {
      nodes: this.nodes,
      pickables: this.pickables,
      labels: this.labels,
      spins: this.spins,
      fadeables: this.fadeables,
      wall: this.wall,
      wallNode: this.wallNode,
      currentListing: this.currentListing,
      stats: this.lastStats,
      oldScene: this.oldScene,
      disposables: this.disposables,
      itemOrder: this.itemOrder,
      typeStars: this.typeStars,
      typeGroups: this._typeGroups,
      sunGroup: this.sunGroup,
      sunGlow: this.sunGlow,
      contentRoot: this.contentRoot,
      exitDir: this.exitDir,
    };
    this.disposables = [];
    const oldLabelFade = this.labels.map((l) => ({ mat: l.mat, base: l.mat.opacity }));
    this.nodes = []; this.pickables = []; this.labels = [];
    this.spins = []; this.fadeables = [];
    this.wall = null;
    this.oldScene = null;
    this.itemOrder = []; this.typeStars = []; this._typeGroups = null;
    this.sunGroup = null; this.sunGlow = null; this.contentRoot = null;
    this._fadeInT = null;
    this.globalFade = 0;
    this.ship.autopilot = null;
    node.group.userData.haloMat = node.haloMat;
    node.group.userData.haloBase = node.haloMat ? node.haloMat.opacity : 0;

    this.transition = {
      type: 'enter', t: 0, dur: 1.2, node, H0, Q: wq,
      r: enterR, K: R_INT / enterR, gOld, oldLabelFade,
      fetchRes: null, contentBuilt: false,
      haloBase: node.haloMat ? node.haloMat.opacity : null,
    };
    this.audio.warp(false);
    listDir(node.entry.path, this.hidden)
      .then((l) => ({ ok: true, l }))
      .catch((err) => ({ ok: false, err }))
      .then((res) => {
        if (this.transition && this.transition.node === node) this.transition.fetchRes = res;
      });
  }

  // Build the interior as a child of the very sphere being entered, counter-
  // rotated and pre-scaled so it grows into exactly the final coordinates.
  buildEnterContent(tr, listing) {
    const content = new THREE.Group();
    content.scale.setScalar(1 / R_INT);
    content.quaternion.copy(tr.Q).invert();
    tr.node.group.add(content);
    tr.node.group.userData.content = content;
    this.buildTarget = content;
    this.currentListing = listing;
    this.exitDir = new THREE.Vector3(0, 0, 1); // design space: exit is +Z
    this.buildContent(listing);
    this.buildTarget = this.group;
    for (const fa of this.fadeables) fa.mat.opacity = 0;
    tr.contentBuilt = true;
  }

  // The invisible hand-off: shift world + ship + camera by the same vector.
  rebaseEnter(tr) {
    const node = tr.node;
    node.group.userData.origParent = node.group.parent; // for the way back
    node.group.userData.mats = node.mats;
    node.group.userData.dots = node.group.userData.dotsGeometry;
    const C1 = node.group.getWorldPosition(new THREE.Vector3());
    this.group.attach(node.group);
    node.group.position.sub(C1);
    tr.gOld.position.sub(C1);
    this.ship.pos.sub(C1);
    this.ship.syncMesh(0);
    if (this.onWorldShift) this.onWorldShift(C1);

    // this geode's GPU resources now belong to the current level, not the old
    const state = tr.gOld.userData.state;
    const keep = new Set([...(node.mats || []), node.group.userData.dotsGeometry].filter(Boolean));
    state.disposables = (state.disposables || []).filter((d) => !keep.has(d));
    this.disposables.push(...keep);

    // the world we left: huge, dim, hazy through the panels (reversible)
    const dim = [];
    tr.gOld.traverse((o) => {
      const m = o.material;
      if (!m) return;
      if (m.isSpriteMaterial) {
        dim.push({ mat: m, base: m.opacity, dimmed: 0 });
        m.opacity = 0;
      } else if (m.isLineBasicMaterial) {
        dim.push({ mat: m, base: m.opacity, dimmed: m.opacity * 0.4 });
        m.opacity *= 0.4;
      } else if (m.isMeshBasicMaterial && m.opacity > 0.5 && m.colorWrite) {
        dim.push({ mat: m, base: m.opacity, dimmed: 0.7 });
        m.transparent = true;
        m.opacity = 0.7;
      }
    });
    tr.gOld.userData.dim = dim;
    this.oldScene = tr.gOld;
    this.wallNode = node.group;
    this.wall = { quat: tr.Q.clone(), rimMat: node.rimMat };

    const e = node.entry;
    this.stack.push({ name: e.name, path: e.path, quat: tr.Q.clone() });
    this.hud.setCrumbs(this.stack);
    const l = this.currentListing;
    const dirCount = l.entries.filter((x) => x.is_dir).length;
    this.hud.showBanner(e.name, `${dirCount} geodes · ${l.entries.length - dirCount} files`);
    if (l.truncated) {
      this.hud.toast(`vast geode — showing first ${l.entries.length} of ${l.total}${l.total_capped ? '+' : ''}`);
    }
    for (const fa of this.fadeables) fa.mat.opacity = fa.base;
    this.globalFade = 1;
    this.transition = null;
  }

  // Entry fetch failed mid-growth: hard-reset to where we were.
  abortEnter(tr, err) {
    const state = tr.gOld.userData.state || {};
    this.disposables = state.disposables || [];
    this.oldScene = state.oldScene || null; // clearScene releases the chain
    this.transition = null;
    this.hud.toast(`can't open ${tr.node.entry.name}: ${err.message}`, 'err');
    this.audio.deny();
    this.rebuildCurrent();
    const back = this.nodeByPath(tr.node.entry.path);
    if (back) {
      const wp = back.group.getWorldPosition(new THREE.Vector3());
      const out = tmpV.copy(Z).applyQuaternion(back.group.getWorldQuaternion(tmpQ)).clone();
      this.ship.teleport(
        wp.clone().addScaledVector(out, back.radius * 2.2),
        lookQuat(this.ship.pos, wp),
        out.multiplyScalar(8),
      );
    }
  }

  startExit() {
    if (this.transition || this.stack.length < 2) {
      if (this.stack.length < 2 && !this.transition) this.hud.toast('top of the cosmos — nowhere further out', 'warn');
      return;
    }
    // seamless reverse whenever the parent world is still alive around us
    if (this.oldScene && this.oldScene.userData.state
        && this.wallNode && this.wallNode.userData.origParent) {
      return this.startExitSeamless();
    }
    // fallback (after deep-links / breadcrumb jumps): quick fade-through
    const parent = this.stack[this.stack.length - 2];
    this.transition = { type: 'exit', t: 0, dur: 0.7, oldFade: [] };
    this.ship.frozen = true;
    this.ship.autopilot = null;
    this.audio.warp(true);
    this.pending = (parent.path === null
      ? fetchRoots().then((r) => ({ ok: true, roots: r }))
      : listDir(parent.path, this.hidden).then((l) => ({ ok: true, l }))
    ).catch((err) => ({ ok: false, err }));
  }

  // Seamless exit: put the room back into the parent scene as the sphere it
  // was, then shrink the whole parent world around the aperture while the
  // player flies out. Ends with the same invisible rebase trick.
  startExitSeamless() {
    const gOld = this.oldScene;
    const wallNode = this.wallNode;
    const A = tmpV.copy(Z).applyQuaternion(this.wall.quat).multiplyScalar(R_INT).clone();
    wallNode.userData.origParent.attach(wallNode); // lands on its old spot exactly
    const L = gOld.worldToLocal(A.clone());
    this.transition = {
      type: 'exitSeam', t: 0, dur: 1.15, gOld, wallNode, A, L,
      K: gOld.scale.x, state: gOld.userData.state,
    };
    this.wall = null;
    this.oldScene = null;
    this.wallNode = null;
    this.ship.autopilot = null;
    this.audio.warp(true);
  }

  finishExitSeamless(tr) {
    const { gOld, state, wallNode } = tr;
    const D = tr.A.clone().sub(tr.L); // where gOld ended up; shift it to zero
    gOld.position.sub(D);
    gOld.scale.setScalar(1);
    this.ship.pos.sub(D);
    this.ship.syncMesh(0);
    if (this.onWorldShift) this.onWorldShift(D);
    while (gOld.children.length) this.group.add(gOld.children[0]);
    gOld.removeFromParent();

    // tear down the interior we just left; the shell itself survives
    if (wallNode.userData.content) {
      wallNode.remove(wallNode.userData.content);
      wallNode.userData.content = null;
    }
    const keep = new Set([...(wallNode.userData.mats || []), wallNode.userData.dots].filter(Boolean));
    for (const d of this.disposables) {
      if (!keep.has(d)) d.dispose();
    }
    this.disposables = state.disposables || [];
    this.disposables.push(...keep);

    // restore the parent level exactly as we left it
    this.nodes = state.nodes;
    this.pickables = state.pickables;
    this.labels = state.labels;
    this.spins = state.spins;
    this.fadeables = state.fadeables;
    this.wall = state.wall;
    this.wallNode = state.wallNode || null;
    this.currentListing = state.currentListing;
    this.oldScene = state.oldScene || null;
    this.itemOrder = state.itemOrder || [];
    this.typeStars = state.typeStars || [];
    this._typeGroups = state.typeGroups || null;
    this.sunGroup = state.sunGroup || null;
    this.sunGlow = state.sunGlow || null;
    this.contentRoot = state.contentRoot || null;
    this.exitDir = state.exitDir || new THREE.Vector3(0, 0, 1);
    if (this.itemOrder.length) this.assignLayout(false); // view/sort may have changed inside
    if (this.oldScene) this.oldScene.visible = true;
    for (const d of gOld.userData.dim || []) d.mat.opacity = d.base;
    for (const fa of this.fadeables) fa.mat.opacity = fa.base;
    if (wallNode.userData.haloMat) {
      wallNode.userData.haloMat.opacity = wallNode.userData.haloBase;
    }
    this.globalFade = 1;
    if (state.stats) this.hud.setStats(state.stats);

    this.stack.pop();
    const here = this.stack[this.stack.length - 1];
    this.hud.setCrumbs(this.stack);
    this.hud.showBanner(here.name);
    this.transition = null;
  }

  async finishExit() {
    const res = await this.pending;
    this.pending = null;
    const exited = this.stack[this.stack.length - 1];
    if (!res.ok) {
      this.hud.toast(`lost the way out: ${res.err.message}`, 'err');
      this.rebuildCurrent();
    } else {
      this.stack.pop();
      const here = this.stack[this.stack.length - 1];
      if (res.roots) this.buildGalaxy(res.roots);
      else this.buildFolder(res.l, here.quat || new THREE.Quaternion());
      const node = this.nodeByPath(exited.path);
      if (node) {
        const wp = node.group.getWorldPosition(new THREE.Vector3());
        const out = tmpV.copy(Z).applyQuaternion(node.group.getWorldQuaternion(tmpQ)).clone();
        const spawn = wp.clone().addScaledVector(out, node.radius * 2.4);
        this.ship.teleport(spawn, lookQuat(spawn, spawn.clone().addScaledVector(out, 20)), out.multiplyScalar(11));
      } else {
        this.ship.teleport(new THREE.Vector3(0, 5, 90), lookQuat(new THREE.Vector3(0, 5, 90), new THREE.Vector3()), new THREE.Vector3());
      }
      this.hud.showBanner(here.name);
      this.hud.setCrumbs(this.stack);
      this.fadeIn();
    }
    this.transition = null;
    this.ship.frozen = false;
  }

  // Deep-link straight into a folder (?start=/some/path).
  async warpTo(path) {
    const l = await listDir(path, this.hidden);
    const parts = path.split('/').filter(Boolean);
    this.stack = [this.stack[0]];
    let acc = '';
    for (const p of parts) {
      acc += '/' + p;
      this.stack.push({ name: p, path: acc, quat: new THREE.Quaternion() });
    }
    this.buildFolder(l, new THREE.Quaternion());
    const spawn = new THREE.Vector3(0, 0, R_INT * 0.88);
    this.ship.teleport(spawn, lookQuat(spawn, new THREE.Vector3()), new THREE.Vector3(0, 0, -8));
    this.hud.setCrumbs(this.stack);
    this.hud.showBanner(l.name || path);
    this.fadeIn();
  }

  nodeByPath(path) {
    return this.nodes.find((n) => n.entry && n.entry.path === path);
  }

  rebuildCurrent() {
    const here = this.stack[this.stack.length - 1];
    if (here.path === null) {
      fetchRoots().then((r) => { this.buildGalaxy(r); this.fadeIn(); });
    } else if (this.currentListing) {
      this.buildFolder(this.currentListing, here.quat || new THREE.Quaternion());
      this.fadeIn();
    }
  }

  async jump(index) {
    if (this.transition || index === this.stack.length - 1) return;
    const target = this.stack[index];
    this.audio.blip();
    try {
      if (target.path === null) {
        const r = await fetchRoots();
        this.stack = this.stack.slice(0, index + 1);
        this.buildGalaxy(r);
        this.ship.teleport(new THREE.Vector3(0, 5, 100), lookQuat(new THREE.Vector3(0, 5, 100), new THREE.Vector3()), new THREE.Vector3());
      } else {
        const l = await listDir(target.path, this.hidden);
        this.stack = this.stack.slice(0, index + 1);
        this.buildFolder(l, target.quat || new THREE.Quaternion());
        const spawn = tmpV.copy(Z).applyQuaternion(target.quat || tmpQ.identity()).multiplyScalar(R_INT * 0.8).clone();
        this.ship.teleport(spawn, lookQuat(spawn, new THREE.Vector3()), new THREE.Vector3());
      }
      this.hud.setCrumbs(this.stack);
      this.hud.showBanner(target.name);
      this.fadeIn();
    } catch (err) {
      this.hud.toast(`warp failed: ${err.message}`, 'err');
    }
  }

  async toggleHidden() {
    this.hidden = !this.hidden;
    this.hud.setHidden(this.hidden);
    this.hud.toast(this.hidden ? 'revealing hidden matter' : 'hidden matter cloaked');
    const here = this.stack[this.stack.length - 1];
    try {
      if (here.path === null) {
        this.buildGalaxy(await fetchRoots());
      } else {
        this.buildFolder(await listDir(here.path, this.hidden), here.quat || new THREE.Quaternion());
      }
      // keep the ship where it is, but inside the wall
      if (this.ship.pos.length() > R_INT * 0.9 && here.path !== null) {
        this.ship.pos.setLength(R_INT * 0.85);
      }
      this.fadeIn();
    } catch (err) {
      this.hud.toast(err.message, 'err');
    }
  }

  fadeIn() {
    for (const f of this.fadeables) f.mat.opacity = 0;
    this._fadeInT = 0;
  }

  // ------------------------------------------------------------- per-frame

  update(dt, camera, elapsed) {
    // scene fade-in after a rebuild
    if (this._fadeInT != null) {
      this._fadeInT += dt * 2.4;
      const f = Math.min(1, this._fadeInT);
      for (const fa of this.fadeables) fa.mat.opacity = fa.base * f;
      this.globalFade = f;
      if (f >= 1) this._fadeInT = null;
    }

    if (this.transition) this.updateTransition(dt);
    else this.updatePhysics(dt);

    this.applyLayout(dt, elapsed);

    // tractor beam: the grabbed item rides just ahead of the ship
    if (this.grabbed && !this.transition) {
      const obj = this.grabbed.holder || this.grabbed.group;
      if (obj.parent) {
        const desired = this.ship.pos.clone().addScaledVector(this.ship.forward(), 7);
        obj.parent.worldToLocal(desired);
        obj.position.lerp(desired, 1 - Math.exp(-dt * 9));
      }
    }

    for (const s of this.spins) s.obj.rotateOnAxis(s.axis, s.speed * dt);
    if (this.wall) {
      this.wall.rimMat.opacity = Math.min(1, 0.75 + Math.sin(elapsed * 2.2) * 0.2 + this.pulse * 0.5);
    }
    if (this.sunGlow) {
      this.sunGlow.spr.scale.setScalar(this.sunGlow.base * (1 + this.pulse * 0.45));
    }

    // label opacity by camera distance
    for (const l of this.labels) {
      l.spr.getWorldPosition(tmpV);
      const d = tmpV.distanceTo(camera.position);
      l.mat.opacity = l.base * this.globalFade
        * THREE.MathUtils.clamp((l.far - d) / Math.max(1, l.far - l.near), 0, 1);
    }

    this.updateAutopilot(dt);
  }

  updateTransition(dt) {
    const tr = this.transition;

    if (tr.type === 'enter') {
      if (tr.fetchRes && !tr.contentBuilt) {
        if (tr.fetchRes.ok) this.buildEnterContent(tr, tr.fetchRes.l);
        else return this.abortEnter(tr, tr.fetchRes.err);
      }
      tr.t = Math.min(1, tr.t + dt / tr.dur);
      const f = ease(tr.t);
      // log-space growth: zoom is perceived logarithmically, so K^f keeps the
      // apparent expansion rate steady instead of piling it up at the end
      const s = Math.exp(Math.log(tr.K) * f);
      tr.gOld.scale.setScalar(s);
      tr.gOld.position.copy(tr.H0).multiplyScalar(1 - s);
      for (const o of tr.oldLabelFade) o.mat.opacity = o.base * Math.max(0, 1 - tr.t * 4);
      if (tr.haloBase != null) {
        tr.node.haloMat.opacity = tr.haloBase * Math.max(0, 1 - tr.t * 2.5);
      }
      if (tr.contentBuilt) {
        const cf = THREE.MathUtils.clamp((tr.t - 0.15) / 0.65, 0, 1);
        for (const fa of this.fadeables) fa.mat.opacity = fa.base * cf;
        this.globalFade = cf;
      }
      if (tr.t >= 1 && tr.contentBuilt) this.rebaseEnter(tr);
      return;
    }

    if (tr.type === 'exitSeam') {
      tr.t = Math.min(1, tr.t + dt / tr.dur);
      const f = ease(tr.t);
      const s = Math.exp(Math.log(tr.K) * (1 - f)); // log-space shrink, same reason as enter
      tr.gOld.scale.setScalar(s);
      tr.gOld.position.copy(tr.A).addScaledVector(tr.L, -s);
      const out = Math.max(0, 1 - tr.t * 2); // interior contents fade behind you
      for (const fa of this.fadeables) fa.mat.opacity = fa.base * out;
      this.globalFade = out;
      for (const d of tr.gOld.userData.dim || []) {
        d.mat.opacity = d.dimmed + (d.base - d.dimmed) * f; // world un-dims
      }
      if (tr.t >= 1) this.finishExitSeamless(tr);
      return;
    }

    // exit fallback — shrink the room around its aperture, fade, rebuild
    tr.t += dt / tr.dur;
    const t = Math.min(1, tr.t);
    const f = ease(t);
    {
      if (this.wall) {
        const H = tmpV.copy(Z).applyQuaternion(this.wall.quat).multiplyScalar(R_INT);
        const s = 1 - f * 0.85;
        this.group.scale.setScalar(Math.max(0.15, s));
        this.group.position.copy(H).multiplyScalar(1 - Math.max(0.15, s));
      }
      const fadeK = Math.max(0, 1 - t * 1.4);
      for (const fa of this.fadeables) fa.mat.opacity = fa.base * fadeK;
      for (const fa of tr.oldFade || []) fa.mat.opacity = fa.base * fadeK;
      this.globalFade = fadeK;
      if (t >= 1 && !tr.holding) {
        tr.holding = true;
        this.group.scale.setScalar(1);
        this.group.position.set(0, 0, 0);
        this.finishExit();
      }
    }
  }

  updatePhysics(dt) {
    const ship = this.ship;

    const track = 1 - Math.exp(-dt * 2.5);

    // dir-sphere collisions & entries
    for (const n of this.nodes) {
      if (n.type !== 'dir' || n === this.grabbed) continue;
      if (n.holder && !n.holder.visible) continue; // shot down in invaders mode
      const wp = n.group.getWorldPosition(tmpV);
      const d = ship.pos.distanceTo(wp);
      const r = n.effR || n.radius;

      // heliotropic apertures: the mouth turns to face the ship
      if (n.holder && d > r) {
        tmpM.lookAt(wp, ship.pos, UP_Y);
        tmpQ.setFromRotationMatrix(tmpM).multiply(FLIP_Y); // +Z toward ship
        n.holder.getWorldQuaternion(tmpQ2).invert().multiply(tmpQ);
        n.group.quaternion.slerp(tmpQ2, track);
      }

      if (d < r * 1.03) {
        const local = n.group.worldToLocal(ship.pos.clone()).normalize();
        const inward = tmpV2.copy(wp).sub(ship.pos).normalize();
        const movingIn = ship.vel.dot(inward) > 0;
        if (local.z > HOLE_COS && movingIn && !n.denied && !this.combat) {
          this.startEnter(n);
          return;
        }
        if (d < r * 1.01) {
          // bounce off the lattice
          const nrm = ship.pos.clone().sub(wp).normalize();
          ship.pos.copy(wp).addScaledVector(nrm, r * 1.02);
          const vn = ship.vel.dot(nrm);
          if (vn < 0) {
            ship.vel.addScaledVector(nrm, -1.6 * vn);
            ship.vel.multiplyScalar(0.55);
            this.audio.thud();
            if (n.denied) {
              this.hud.toast(`${n.entry.name} is sealed — no permission`, 'err');
              this.audio.deny();
            }
          }
        }
      }
    }

    // interior wall: keep inside, or leave through the exit aperture
    if (this.wall) {
      const d = ship.pos.length();
      if (d > R_INT * 0.975) {
        const dir = ship.pos.clone().normalize();
        const localZ = dir.dot(tmpV.copy(Z).applyQuaternion(this.wall.quat));
        const vn = ship.vel.dot(dir);
        if (localZ > HOLE_COS && vn > 0 && !this.combat) {
          this.startExit();
        } else if (vn > 0) {
          ship.pos.setLength(R_INT * 0.97);
          ship.vel.addScaledVector(dir, -1.6 * vn);
          ship.vel.multiplyScalar(0.55);
          this.audio.thud();
        }
      }
    } else {
      // galaxy: soft leash so you can't get lost in the void
      const d = ship.pos.length();
      if (d > 400) ship.vel.addScaledVector(ship.pos.clone().normalize(), -dt * (d - 400) * 0.1);
    }
  }

  updateAutopilot(dt) {
    const ap = this.ship.autopilot;
    if (!ap || this.transition) return;
    if (this.ship.hasMoveInput()) { this.ship.autopilot = null; return; }
    const node = ap.node;
    const wp = node.group.getWorldPosition(new THREE.Vector3());
    let goal = wp;
    if (ap.mode === 'enter') {
      const out = tmpV.copy(Z).applyQuaternion(node.group.getWorldQuaternion(tmpQ)).clone();
      const approach = wp.clone().addScaledVector(out, (node.effR || node.radius) * 2.4);
      goal = ap.phase === 2 ? wp : approach;
      if (ap.phase !== 2 && this.ship.pos.distanceTo(approach) < 4) ap.phase = 2;
    }
    const to = goal.clone().sub(this.ship.pos);
    const dist = to.length();
    if (ap.mode === 'open' && dist < 12) {
      this.ship.autopilot = null;
      this.openFile(node);
      return;
    }
    if (ap.mode === 'goto' && dist < 11) {
      this.ship.autopilot = null;
      return;
    }
    const speed = THREE.MathUtils.clamp(dist * 0.9, 7, 36);
    const desired = to.normalize().multiplyScalar(speed);
    this.ship.vel.lerp(desired, 1 - Math.exp(-dt * 3));
    const face = lookQuat(this.ship.pos, goal, this.ship.up());
    this.ship.quat.slerp(face, 1 - Math.exp(-dt * 4));
  }

  openFile(node) {
    this.audio.chime();
    if (this.onFileOpen) {
      this.onFileOpen(node.entry);
      return;
    }
    this.hud.toast(`opening ${node.entry.name}`);
    openPath(node.entry.path).catch((err) => this.hud.toast(`open failed: ${err.message}`, 'err'));
  }

  // ------------------------------------------------------------- picking

  pick(raycaster) {
    if (this.transition) return null;
    const hits = raycaster.intersectObjects(this.pickables, false);
    for (const h of hits) {
      const node = h.object.userData.node;
      if (!node) continue;
      const wp = node.group.getWorldPosition(new THREE.Vector3());
      const dist = wp.distanceTo(this.ship.pos);
      if (node.type === 'sun') {
        return {
          node, name: node.name, isDir: false, kind: 'file', dist,
          size: null, mtime: null,
          hint: 'the heart of this geode',
          sun: true,
        };
      }
      const e = node.entry;
      return {
        node,
        name: e.name,
        isDir: node.type === 'dir',
        denied: e.denied,
        items: e.items,
        itemsCapped: e.items_capped,
        size: e.size,
        mtime: e.mtime,
        kind: node.kind,
        dist,
        hint: node.type === 'dir'
          ? (e.denied ? 'sealed — permission denied' : 'fly into the aperture · click = autopilot')
          : 'click / F = preview · O = open in app · R = reveal',
      };
    }
    return null;
  }

  interact(info) {
    if (!info || this.transition || this.combat) return;
    const node = info.node;
    if (info.sun) {
      const here = this.stack[this.stack.length - 1];
      this.hud.toast(here.path || 'the whole machine, from up here');
      return;
    }
    if (node.type === 'dir') {
      if (node.denied) {
        this.hud.toast(`${info.name} is sealed — no permission`, 'err');
        this.audio.deny();
        return;
      }
      this.audio.blip();
      this.ship.autopilot = { node, mode: 'enter', phase: 1 };
      this.hud.toast(`autopilot → ${info.name}`);
    } else if (info.dist < 14) {
      this.openFile(node);
    } else {
      this.audio.blip();
      this.ship.autopilot = { node, mode: 'open' };
      this.hud.toast(`autopilot → ${info.name}`);
    }
  }

  // ------------------------------------------------------- file operations

  // Tractor beam: grab a node; it rides ahead of the ship until dropped.
  grab(node) {
    if (this.transition || this.combat || !node || node.type === 'sun' || node.denied) return;
    this.ship.autopilot = null;
    this.grabbed = node;
    this.audio.blip();
    this.hud.toast(`⟟ ${node.entry.name} in tow — fly it into a geode and press G, or G in space to release`);
  }

  drop() {
    const node = this.grabbed;
    if (!node) return;
    this.grabbed = null;
    // near a geode's shell? that's a move
    let dst = null;
    for (const n of this.nodes) {
      if (n.type !== 'dir' || n === node || n.denied) continue;
      const wp = n.group.getWorldPosition(tmpV);
      if (this.ship.pos.distanceTo(wp) < (n.effR || n.radius) + 8) { dst = n; break; }
    }
    if (!dst) {
      this.hud.toast('released — returning to formation');
      return;
    }
    const name = node.entry.name;
    movePath(node.entry.path, dst.entry.path)
      .then(() => {
        this.removeNode(node);
        dst.entry.items = (dst.entry.items || 0) + 1;
        this.assignLayout(false);
        this.audio.chime();
        this.hud.toast(`${name} → ${dst.entry.name}`);
      })
      .catch((err) => {
        this.hud.toast(`move failed: ${err.message}`, 'err');
        this.audio.deny();
      });
  }

  // Double-press confirm, then off to the Trash (or gone, in browser mode).
  requestTrash(node) {
    if (this.transition || this.combat || !node || node.type === 'sun') return;
    const perm = backendCaps().trash === 'permanent';
    if (this._trashArm !== node || Date.now() > this._trashArmT) {
      this._trashArm = node;
      this._trashArmT = Date.now() + 3000;
      this.hud.toast(
        `press T again to ${perm ? 'PERMANENTLY DELETE' : 'trash'} ${node.entry.name}`,
        'warn',
      );
      return;
    }
    this._trashArm = null;
    const name = node.entry.name;
    trashPath(node.entry.path)
      .then(() => {
        if (this.grabbed === node) this.grabbed = null;
        this.removeNode(node);
        this.assignLayout(false);
        this.audio.thud();
        this.hud.toast(perm ? `${name} deleted` : `${name} → Trash`);
      })
      .catch((err) => {
        this.hud.toast(`trash failed: ${err.message}`, 'err');
        this.audio.deny();
      });
  }

  createFolder(name) {
    const here = this.stack[this.stack.length - 1];
    if (!here || here.path === null || !name) return;
    makeDir(here.path, name)
      .then((r) => {
        this.audio.chime();
        this.hud.toast(`✦ new geode: ${name}`);
        this.addEntryNode({
          name, path: r.path, is_dir: true, is_link: false,
          size: 0, mtime: Math.floor(Date.now() / 1000),
          items: 0, items_capped: false, denied: false,
        });
      })
      .catch((err) => this.hud.toast(`couldn't create: ${err.message}`, 'err'));
  }

  addEntryNode(entry) {
    this.buildTarget = this.contentRoot || this.group;
    const node = entry.is_dir
      ? this.addDirNode(entry, new THREE.Vector3(0, -12, 0))
      : this.addFileNode(entry, new THREE.Vector3(0, -12, 0), this.nodes.length);
    this.buildTarget = this.group;
    if (this.currentListing && !this.currentListing.entries.some((e) => e.path === entry.path)) {
      this.currentListing.entries.push(entry);
    }
    this.assignLayout(false);
    return node;
  }

  removeNode(node) {
    node.dead = true;
    if (this.grabbed === node) this.grabbed = null;
    (node.holder || node.group).removeFromParent();
    this.nodes = this.nodes.filter((n) => n !== node);
    this.itemOrder = this.itemOrder.filter((n) => n !== node);
    this.pickables = this.pickables.filter((o) => o.userData.node !== node);
    this.labels = this.labels.filter((l) => l.spr !== node.label && l.spr !== node.detail);
    if (this.currentListing) {
      this.currentListing.entries = this.currentListing.entries.filter((e) => e.path !== node.entry.path);
    }
  }

  // Quiet re-list of the current folder; new files materialize, gone ones
  // vanish. Runs on a timer from main.
  async refreshDiff() {
    if (this.transition || this.grabbed || this._diffBusy || this.combat || !this.currentListing) return;
    const here = this.stack[this.stack.length - 1];
    if (!here || here.path === null) return;
    this._diffBusy = true;
    try {
      const l = await listDir(here.path, this.hidden);
      if (this.transition || this.stack[this.stack.length - 1] !== here) return;
      const oldByPath = new Map(this.currentListing.entries.map((e) => [e.path, e]));
      const newByPath = new Map(l.entries.map((e) => [e.path, e]));
      let changed = 0;
      for (const [p, e] of newByPath) {
        if (!oldByPath.has(p)) {
          this.currentListing = l;
          this.addEntryNode(e);
          this.hud.toast(`✦ ${e.name} materialized`);
          changed += 1;
        }
      }
      for (const [p] of oldByPath) {
        if (!newByPath.has(p)) {
          const n = this.nodeByPath(p);
          if (n) { this.removeNode(n); changed += 1; }
        }
      }
      this.currentListing = l;
      if (changed) this.assignLayout(false);
    } catch { /* transient — keep flying */ } finally {
      this._diffBusy = false;
    }
  }

  // Warp to a search result: rebuild at its parent, then glide to it.
  async goToResult(res) {
    const parent = res.parent || res.path.slice(0, res.path.lastIndexOf('/')) || '/';
    await this.warpTo(parent);
    const node = this.nodeByPath(res.path);
    if (node) {
      this.ship.autopilot = { node, mode: 'goto' };
      this.hud.toast(`autopilot → ${res.name}`);
    } else {
      this.hud.toast(`${res.name} is here somewhere (beyond the display cap)`);
    }
  }

  // Where's the way out? For the HUD marker.
  exitInfo() {
    if (!this.wall) return null;
    return tmpV.copy(Z).applyQuaternion(this.wall.quat).multiplyScalar(R_INT).clone();
  }
}
