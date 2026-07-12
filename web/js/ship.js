// GEODE — the ship: a little glowing dart, full 6DOF newtonian-ish flight.
//
// Controls: mouse = pitch/yaw · W/S thrust · A/D strafe · SPACE/C lift
//           Q/E roll · SHIFT boost (with heat) · handled via key state here.

import * as THREE from 'three';
import { glowTexture } from './icons.js';

const ACC = 30;
const MAX_SPEED = 26;
const BOOST_MULT = 3.1;
const MOUSE_SENS = 0.0021;

const FWD = new THREE.Vector3(0, 0, -1);
const UP = new THREE.Vector3(0, 1, 0);
const RIGHT = new THREE.Vector3(1, 0, 0);

export class Ship {
  constructor(scene) {
    this.pos = new THREE.Vector3(0, 4, 60);
    this.vel = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.frozen = false;        // transitions freeze player input
    this.autopilot = null;      // world drives this
    this.boostHeat = 0;
    this.overheated = false;
    this.throttle = 0;          // smoothed |input| for audio/fx
    this.boosting = false;

    this.keys = new Set();
    this._bank = 0;

    // ---- visuals
    this.group = new THREE.Group();
    scene.add(this.group);

    const body = new THREE.BufferGeometry();
    const N = [0, 0, -1.5], L = [-1.0, 0, 1.1], R = [1.0, 0, 1.1], T = [0, 0.52, 0.92];
    body.setAttribute('position', new THREE.BufferAttribute(new Float32Array([
      ...N, ...L, ...T,
      ...N, ...T, ...R,
      ...N, ...R, ...L,
      ...L, ...R, ...T,
    ]), 3));
    body.computeVertexNormals();
    const bodyMat = new THREE.MeshStandardMaterial({
      color: 0x0c1118, metalness: 0.85, roughness: 0.4, flatShading: true,
    });
    this.body = new THREE.Mesh(body, bodyMat);
    this.group.add(this.body);

    const edges = new THREE.EdgesGeometry(body);
    this.edgeMat = new THREE.LineBasicMaterial({
      color: 0x7de3ff, transparent: true, opacity: 0.95, toneMapped: false,
    });
    this.group.add(new THREE.LineSegments(edges, this.edgeMat));

    // engine glow
    this.flameMat = new THREE.SpriteMaterial({
      map: glowTexture(), color: 0x69d8ff, transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.9,
    });
    this.flame = new THREE.Sprite(this.flameMat);
    this.flame.position.set(0, 0.12, 1.25);
    this.flame.scale.setScalar(0.7);
    this.group.add(this.flame);

    this.light = new THREE.PointLight(0x7de3ff, 8, 30, 2);
    this.light.position.set(0, 0.2, 1.0);
    this.group.add(this.light);

    this.group.scale.setScalar(0.55);

    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  hasMoveInput() {
    for (const k of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'KeyC']) {
      if (this.keys.has(k)) return true;
    }
    return false;
  }

  applyMouse(dx, dy) {
    if (this.frozen) return;
    const qYaw = new THREE.Quaternion().setFromAxisAngle(UP, -dx * MOUSE_SENS);
    const qPitch = new THREE.Quaternion().setFromAxisAngle(RIGHT, -dy * MOUSE_SENS);
    this.quat.multiply(qYaw).multiply(qPitch).normalize();
    if (this.autopilot) this.autopilot = null; // player takes over
  }

  teleport(pos, quat, vel) {
    this.pos.copy(pos);
    if (quat) this.quat.copy(quat);
    if (vel) this.vel.copy(vel);
    this.syncMesh(0);
    if (this.onTeleport) this.onTeleport(); // let the chase camera snap along
  }

  update(dt) {
    if (this.frozen) {
      // transitions own the ship; just settle visuals
      this.throttle += (0.6 - this.throttle) * (1 - Math.exp(-dt * 4));
      this.syncMesh(dt);
      return { speed: this.vel.length(), maxSpeed: MAX_SPEED * BOOST_MULT };
    }
    const k = this.keys;
    const thrust = new THREE.Vector3();
    let rollIn = 0;

    if (!this.autopilot) {
      if (k.has('KeyW')) thrust.z -= 1;
      if (k.has('KeyS')) thrust.z += 1;
      if (k.has('KeyA')) thrust.x -= 1;
      if (k.has('KeyD')) thrust.x += 1;
      if (k.has('Space')) thrust.y += 1;
      if (k.has('KeyC')) thrust.y -= 1;
      if (k.has('KeyQ')) rollIn += 1;
      if (k.has('KeyE')) rollIn -= 1;
    }

    // boost + heat
    const wantBoost = k.has('ShiftLeft') || k.has('ShiftRight');
    this.boosting = wantBoost && !this.overheated && thrust.lengthSq() > 0;
    if (this.boosting) {
      this.boostHeat = Math.min(1, this.boostHeat + dt / 2.4);
      if (this.boostHeat >= 1) this.overheated = true;
    } else {
      this.boostHeat = Math.max(0, this.boostHeat - dt / 3.2);
      if (this.overheated && this.boostHeat < 0.55) this.overheated = false;
    }

    if (rollIn !== 0) {
      const qRoll = new THREE.Quaternion().setFromAxisAngle(FWD, rollIn * dt * 2.2);
      this.quat.multiply(qRoll).normalize();
    }

    const boost = this.boosting ? BOOST_MULT : 1;
    if (thrust.lengthSq() > 0) {
      thrust.normalize().applyQuaternion(this.quat);
      this.vel.addScaledVector(thrust, ACC * boost * dt);
    }

    // drag — heavier when coasting so the ship settles
    const drag = thrust.lengthSq() > 0 ? 0.7 : 1.7;
    this.vel.multiplyScalar(Math.exp(-dt * drag));
    const maxV = MAX_SPEED * boost;
    if (this.vel.length() > maxV) this.vel.setLength(maxV);

    this.pos.addScaledVector(this.vel, dt);

    const target = Math.min(1, thrust.length() + (this.boosting ? 0.4 : 0));
    this.throttle += (target - this.throttle) * (1 - Math.exp(-dt * 6));

    // visual banking from lateral input
    const bankTarget = (k.has('KeyA') ? 1 : 0) - (k.has('KeyD') ? 1 : 0);
    this._bank += (bankTarget * 0.45 - this._bank) * (1 - Math.exp(-dt * 5));

    this.syncMesh(dt);
    return { speed: this.vel.length(), maxSpeed: maxV };
  }

  syncMesh(dt) {
    this.group.position.copy(this.pos);
    const visQuat = this.quat.clone();
    const bankQ = new THREE.Quaternion().setFromAxisAngle(FWD, this._bank);
    visQuat.multiply(bankQ);
    this.group.quaternion.copy(visQuat);

    const f = 0.35 + this.throttle * 1.5 + (this.boosting ? 1.2 : 0);
    this.flame.scale.set(f * 0.8, f * 0.8, 1);
    this.flameMat.opacity = 0.35 + this.throttle * 0.55;
    this.flameMat.color.setHex(this.boosting ? 0xb9f0ff : 0x69d8ff);
    this.light.intensity = 4 + this.throttle * 14 + (this.boosting ? 16 : 0);
  }

  forward() {
    return FWD.clone().applyQuaternion(this.quat);
  }

  up() {
    return UP.clone().applyQuaternion(this.quat);
  }
}
