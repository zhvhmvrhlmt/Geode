// GEODE — boot, render loop, camera, input routing, ambient cosmos.

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import { Ship } from './ship.js';
import { loadIconGeometries } from './icons3d.js';
import { World, R_INT } from './world.js';
import { InvadersMode } from './invaders.js';
import { HUD } from './hud.js';
import { AudioEngine } from './audio.js';
import {
  revealPath, openPath, getRawUrl, setBackend, ServerBackend, LocalBackend, searchFS,
} from './api.js';
import { Preview, previewKind } from './preview.js';
import { SearchPanel } from './search.js';

// ---------------------------------------------------------------- three

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
document.getElementById('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x01030a);
scene.fog = new THREE.FogExp2(0x01030a, 0.0011);

const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.1, 5000);
camera.position.set(0, 20, 120);

const ambient = new THREE.AmbientLight(0x33465e, 1.1);
scene.add(ambient);
const camLight = new THREE.PointLight(0xbfd9e8, 30, 60, 2);
scene.add(camLight);

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight), 0.17, 0.35, 0.62,
);
composer.addPass(bloom);
composer.addPass(new OutputPass());

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  composer.setSize(window.innerWidth, window.innerHeight);
});

// ------------------------------------------------------------- starfield

function starfield() {
  const g = new THREE.Group();
  for (const [count, size, color, rMin] of [
    [1600, 1.6, 0xdfeaf2, 1400],
    [700, 2.4, 0x9fc8ff, 1800],
    [300, 3.0, 0xffe0b8, 2200],
  ]) {
    const arr = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(rMin + Math.random() * 900);
      arr.set([v.x, v.y, v.z], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    const mat = new THREE.PointsMaterial({
      color, size, sizeAttenuation: false, transparent: true, opacity: 0.85,
      depthWrite: false, toneMapped: false, fog: false,
    });
    g.add(new THREE.Points(geo, mat));
  }
  return g;
}
scene.add(starfield());

// motion dust — wraps around the ship so speed is always visible
const DUST_R = 70;
const dustGeo = new THREE.BufferGeometry();
const dustArr = new Float32Array(500 * 3);
for (let i = 0; i < dustArr.length; i++) dustArr[i] = (Math.random() * 2 - 1) * DUST_R;
dustGeo.setAttribute('position', new THREE.BufferAttribute(dustArr, 3));
const dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
  color: 0x5f7f95, size: 0.22, transparent: true, opacity: 0.6, depthWrite: false,
}));
scene.add(dust);

function wrapDust(center) {
  const p = dustGeo.getAttribute('position');
  for (let i = 0; i < p.count; i++) {
    for (let a = 0; a < 3; a++) {
      const c = a === 0 ? center.x : a === 1 ? center.y : center.z;
      let v = p.array[i * 3 + a];
      while (v - c > DUST_R) v -= DUST_R * 2;
      while (v - c < -DUST_R) v += DUST_R * 2;
      p.array[i * 3 + a] = v;
    }
  }
  p.needsUpdate = true;
}

// ---------------------------------------------------------------- pieces

const audio = new AudioEngine();
const ship = new Ship(scene);
let world = null;
let invaders = null;
const inCombat = () => invaders && invaders.active;

// camera continuity: snap the chase cam on teleports and world rebases
ship.onTeleport = () => {
  const offset = new THREE.Vector3(0, 1.15, 4.4).applyQuaternion(ship.quat);
  camera.position.copy(ship.pos).add(offset);
  camera.up.copy(ship.up());
  camera.lookAt(ship.pos.clone().addScaledVector(ship.forward(), 12));
};

function cycleView() {
  if (!world) return;
  const v = world.cycleView();
  hud.setModes(world.view, world.sort);
  hud.toast(`view: ${v}${world.itemOrder.length ? '' : ' — takes hold inside a geode'}`);
  audio.blip();
}

function cycleSort() {
  if (!world) return;
  const s = world.cycleSort();
  hud.setModes(world.view, world.sort);
  hud.toast(`sort: ${{ name: 'A-Z', recent: 'most recent', size: 'largest first' }[s]}`);
  audio.blip();
}

const hud = new HUD({
  jump: (i) => world && world.jump(i),
  toggleHidden: () => world && world.toggleHidden(),
  toggleMute: () => hud.setMuted(audio.toggleMute()),
  cycleView,
  cycleSort,
});
hud.setMuted(audio.muted);

// ---- previews & music ----
const preview = new Preview();

function openExternal(entry) {
  openPath(entry.path)
    .then(() => hud.toast(`opening ${entry.name} in its app`))
    .catch((err) => hud.toast(err.message, 'err'));
}
preview.onOpenExternal = openExternal;
// ---- playlist: one track queues its whole folder ----
let playlist = [];
let playlistIdx = 0;

async function playCurrent() {
  const e = playlist[playlistIdx];
  if (!e) { hud.nowPlaying(null); return; }
  try {
    const url = await getRawUrl(e.path);
    if (audio.playTrack(url, e.name)) {
      hud.nowPlaying(e.name, playlist.length > 1 ? `${playlistIdx + 1}/${playlist.length}` : '');
    }
  } catch (err) {
    hud.toast(err.message, 'err');
  }
}

audio.onTrackEnd = () => {
  if (playlistIdx < playlist.length - 1) {
    playlistIdx += 1;
    playCurrent();
  } else {
    playlist = [];
    hud.nowPlaying(null);
  }
};

async function activateFile(entry) {
  const kind = previewKind(entry.name);
  if (kind === 'audio') {
    playlist = world.itemOrder
      .filter((n) => n.type === 'file' && previewKind(n.entry.name) === 'audio')
      .map((n) => n.entry);
    playlistIdx = Math.max(0, playlist.findIndex((e) => e.path === entry.path));
    if (!playlist.length) playlist = [entry];
    await playCurrent();
    hud.toast(playlist.length > 1
      ? `♪ queued ${playlist.length} tracks — the cosmos moves with them · X stops`
      : '♪ engaged — the cosmos will move with it · X stops');
  } else if (kind) {
    preview.show(entry, kind);
  } else {
    openExternal(entry);
  }
}

// ---- search ----
const searchPanel = new SearchPanel({
  query: (q) => {
    const s = world.stack[world.stack.length - 1];
    const root = s.path || world.rootsData?.home || world.rootsData?.entries?.[0]?.path;
    if (!root) return Promise.resolve({ results: [], truncated: false });
    return searchFS(root, q);
  },
  pick: (res) => world.goToResult(res),
});

// ----------------------------------------------------------------- input

let locked = false;
const canvas = renderer.domElement;

let flightReady = false; // false until a filesystem is available to explore
let localBackend = null; // set when running in browser-only mode
canvas.addEventListener('click', () => {
  if (!locked && flightReady) canvas.requestPointerLock();
});
document.getElementById('splash').addEventListener('click', async () => {
  if (flightReady) { canvas.requestPointerLock(); return; }
  // browser mode: a click is a user gesture — try re-adopting stored grants
  if (localBackend && localBackend.supported()) {
    try {
      const n = await localBackend.restoreGrants();
      if (n > 0) {
        await world.init();
        world.fadeIn();
        ship.teleport(new THREE.Vector3(0, 5, 100), new THREE.Quaternion(), new THREE.Vector3());
        flightReady = true;
        document.querySelector('.s-go').textContent = 'CLICK TO TAKE THE HELM';
        document.getElementById('grant').textContent = 'GRANT ANOTHER FOLDER';
        hud.toast(`${n} folder${n === 1 ? '' : 's'} re-granted from last time`);
      }
    } catch { /* stale grants; user can pick fresh */ }
  }
});

document.addEventListener('pointerlockchange', () => {
  locked = document.pointerLockElement === canvas;
  if (invaders) invaders.setPaused(!locked); // invaders holds its breath
  if (locked) {
    audio.ensure();
    hud.hideSplash();
    preview.close();
  } else if (!preview.isOpen()) {
    hud.showSplash();
  }
});

document.addEventListener('mousemove', (e) => {
  if (locked) ship.applyMouse(e.movementX, e.movementY);
});

document.addEventListener('mousedown', (e) => {
  if (!locked || e.button !== 0 || !world) return;
  if (inCombat()) invaders.mouseDown();
  else world.interact(currentTarget);
});

document.addEventListener('mouseup', (e) => {
  if (e.button === 0 && invaders) invaders.mouseUp();
});

window.addEventListener('keydown', (e) => {
  if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
  if (e.code === 'KeyL' && world && flightReady && !ship.frozen && invaders) {
    invaders.toggle(locked);
    return;
  }
  if (inCombat()) {
    // combat swallows the explorer keys — no trashing files mid-dogfight
    if (e.code === 'KeyO') invaders.cycleDifficulty();
    if (e.code === 'KeyM') hud.setMuted(audio.toggleMute());
    if ((e.code === 'Slash' && e.shiftKey) || e.code === 'F1') hud.toggleHelp();
    return;
  }
  if (e.code === 'Slash' && !e.shiftKey && flightReady && !searchPanel.isOpen()) {
    e.preventDefault();
    searchPanel.open();
    return;
  }
  if (e.code === 'KeyG' && world && flightReady) {
    if (world.grabbed) world.drop();
    else if (currentTarget && currentTarget.node.entry) world.grab(currentTarget.node);
  }
  if (e.code === 'KeyT' && world) {
    const node = world.grabbed || (currentTarget && currentTarget.node.entry ? currentTarget.node : null);
    if (node) world.requestTrash(node);
  }
  if (e.code === 'KeyN' && world && flightReady) {
    hud.prompt('name the new geode', 'New Folder').then((name) => {
      if (name) world.createFolder(name);
    });
  }
  if (e.code === 'KeyX') { playlist = []; }
  if (e.code === 'KeyF' && locked && world) world.interact(currentTarget);
  if (e.code === 'KeyH' && world) world.toggleHidden();
  if (e.code === 'KeyM') hud.setMuted(audio.toggleMute());
  if (e.code === 'Backspace' && world && !ship.frozen) world.startExit();
  if (e.code === 'KeyR' && currentTarget && currentTarget.node.entry) {
    revealPath(currentTarget.node.entry.path);
    hud.toast(`revealing ${currentTarget.name} in Finder`);
  }
  if (e.code === 'KeyO' && currentTarget && currentTarget.node.entry && !currentTarget.isDir) {
    openExternal(currentTarget.node.entry);
  }
  if (e.code === 'KeyX') {
    audio.stopTrack();
    hud.nowPlaying(null);
  }
  if (e.code === 'KeyV') cycleView();
  if (e.code === 'KeyB') cycleSort();
  if ((e.code === 'Slash' && e.shiftKey) || e.code === 'F1') hud.toggleHelp();
});

// ----------------------------------------------------------------- camera

const camPos = new THREE.Vector3(0, 30, 140);
let baseFov = 70;

function updateCamera(dt, speedFrac) {
  if (!locked) {
    // attract mode — a slow orbit of the scene
    const t = clock.elapsedTime * 0.08;
    const r = world && world.wall ? R_INT * 0.55 : 110;
    camPos.set(Math.cos(t) * r, r * 0.25, Math.sin(t) * r);
    camera.position.lerp(camPos, 1 - Math.exp(-dt * 2));
    camera.lookAt(0, 0, 0);
  } else {
    const back = ship.quat.clone();
    const offset = new THREE.Vector3(0, 1.15, 4.4).applyQuaternion(back);
    camPos.copy(ship.pos).add(offset);
    camera.position.lerp(camPos, 1 - Math.exp(-dt * 7));
    camera.up.lerp(ship.up(), 1 - Math.exp(-dt * 5)).normalize();
    const look = ship.pos.clone().addScaledVector(ship.forward(), 12);
    camera.lookAt(look);
  }
  const targetFov = baseFov + speedFrac * 9 + (ship.boosting ? 6 : 0) + (ship.frozen ? 8 : 0)
    + (inCombat() ? invaders.fovKick() : 0);
  if (Math.abs(camera.fov - targetFov) > 0.05) {
    camera.fov += (targetFov - camera.fov) * (1 - Math.exp(-dt * 5));
    camera.updateProjectionMatrix();
  }
  camLight.position.copy(camera.position);
}

// ---------------------------------------------------------------- target

const raycaster = new THREE.Raycaster();
raycaster.far = 700;
let currentTarget = null;
let lastTargetNode = null;

function updateTarget() {
  if (!world || !locked) { hud.setTarget(null); currentTarget = null; return; }
  raycaster.setFromCamera({ x: 0, y: 0 }, camera);
  currentTarget = world.pick(raycaster);
  hud.setTarget(currentTarget);
  const node = currentTarget && currentTarget.node;
  if (node && node !== lastTargetNode) audio.tick();
  lastTargetNode = node;
}

// exit marker projection
const projV = new THREE.Vector3();
function updateExitMarker() {
  const exit = world && locked ? world.exitInfo() : null;
  if (!exit) { hud.setExitMarker(0, 0, false); return; }
  projV.copy(exit).project(camera);
  const behind = projV.z > 1;
  let x = (projV.x * 0.5 + 0.5) * window.innerWidth;
  let y = (-projV.y * 0.5 + 0.5) * window.innerHeight;
  let off = behind || x < 0 || x > window.innerWidth || y < 0 || y > window.innerHeight;
  if (behind) { x = window.innerWidth - x; y = window.innerHeight; }
  const m = 28;
  x = THREE.MathUtils.clamp(x, m, window.innerWidth - m);
  y = THREE.MathUtils.clamp(y, m, window.innerHeight - m);
  const ang = Math.atan2(y - window.innerHeight / 2, x - window.innerWidth / 2);
  hud.setExitMarker(x, y, true, off, ang + Math.PI / 2);
}

// ------------------------------------------------------------------ loop

const clock = new THREE.Clock();
let frame = 0;

function loop() {
  requestAnimationFrame(loop);
  let dt = Math.min(0.05, clock.getDelta());
  if (inCombat()) dt = invaders.scaleDt(dt); // hitstop bends time for everyone
  const t = clock.elapsedTime;
  frame += 1;

  const { speed, maxSpeed } = ship.update(locked ? dt : 0);
  if (world) world.update(dt, camera, t);
  if (invaders) invaders.update(dt, t);

  updateCamera(dt, Math.min(1, speed / 80));
  if (inCombat()) invaders.applyShake(camera, dt);
  if (frame % 3 === 0) {
    if (inCombat()) invaders.updateAim();
    else updateTarget();
  }
  if (frame % 2 === 0) updateExitMarker();
  if (frame % 300 === 0 && flightReady && world && !inCombat()) world.refreshDiff();
  wrapDust(ship.pos);

  hud.speed(speed, maxSpeed, ship.throttle, ship.boostHeat, ship.overheated, ship.boosting);
  audio.update(ship.throttle, ship.boosting ? 1 : 0, dt);

  // the cosmos moves with the music — or with the march, in combat
  const lv = audio.levels();
  const pulse = lv.playing ? Math.min(1, lv.bass * 0.5 + lv.beat * 0.7) : 0;
  if (inCombat()) {
    bloom.strength = invaders.bloomStrength(pulse);
    if (world) world.pulse = Math.max(pulse, invaders.beat);
  } else {
    bloom.strength = 0.17 + pulse * 0.2;
    if (world) world.pulse = pulse;
  }
  dust.material.size = 0.22 + pulse * 0.4;
  camLight.intensity = 30 + pulse * 100;

  composer.render();
}

// ------------------------------------------------------------------ boot

async function hasServer() {
  if (location.hostname.endsWith('github.io')) return false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await fetch('/api/roots', { signal: AbortSignal.timeout(2000) });
      if (r.ok) return true;
    } catch { /* server may still be starting */ }
    await new Promise((res) => setTimeout(res, 700));
  }
  return false;
}

(async () => {
  world = new World(scene, ship, hud, audio);
  world.onWorldShift = (shift) => camera.position.sub(shift);
  world.onFileOpen = activateFile;
  invaders = new InvadersMode({ scene, camera, world, ship, hud, audio, ambient });
  window.GEODE = { world, ship, invaders, audio, camera }; // console/debug handle
  hud.setModes(world.view, world.sort);
  const grantBtn = document.getElementById('grant');
  const splashGo = document.querySelector('.s-go');

  try {
    if (await hasServer()) {
      document.getElementById('brand').textContent = '◆ GEODE — LOCAL';
      setBackend(new ServerBackend());
      await Promise.all([loadIconGeometries(), world.init()]);
      ship.teleport(new THREE.Vector3(0, 5, 100), new THREE.Quaternion(), new THREE.Vector3());
      world.fadeIn();
      flightReady = true;
      const start = new URLSearchParams(location.search).get('start');
      if (start) await world.warpTo(start);
    } else {
      // static / GitHub Pages mode: the user grants folders
      document.getElementById('brand').textContent = '◆ GEODE — WEB';
      const local = new LocalBackend();
      localBackend = local;
      setBackend(local);
      await loadIconGeometries();
      if (!local.supported()) {
        splashGo.textContent = 'THIS BROWSER LACKS FILESYSTEM ACCESS — USE CHROME OR EDGE';
      } else {
        splashGo.textContent = 'GRANT A FOLDER TO BEGIN';
        grantBtn.style.display = 'inline-block';
        grantBtn.addEventListener('click', async (e) => {
          e.stopPropagation();
          try {
            await local.grantRoot();
          } catch { return; /* picker cancelled */ }
          await world.init();
          world.fadeIn();
          if (!flightReady) {
            ship.teleport(new THREE.Vector3(0, 5, 100), new THREE.Quaternion(), new THREE.Vector3());
            flightReady = true;
          }
          splashGo.textContent = 'CLICK TO TAKE THE HELM';
          grantBtn.textContent = 'GRANT ANOTHER FOLDER';
        });
      }
    }
  } catch (err) {
    hud.toast(`failed to boot: ${err.message}`, 'err');
  }
  loop();
})();
