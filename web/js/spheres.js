// GEODE — geodesic sphere geometry with a circular entrance aperture.
//
// One unit-radius geometry is built once and every folder scales it, so the
// aperture stays proportional: hole radius = sin(HOLE_DEG), rim sits at
// z = cos(HOLE_DEG) on the sphere's local +Z axis.

import * as THREE from 'three';
import { glowTexture } from './icons.js';

export const HOLE_DEG = 26;
export const HOLE_COS = Math.cos(THREE.MathUtils.degToRad(HOLE_DEG));
export const HOLE_SIN = Math.sin(THREE.MathUtils.degToRad(HOLE_DEG));

const FRONT = new THREE.Vector3(0, 0, 1);

let unitCache = null;

function buildUnit() {
  if (unitCache) return unitCache;
  const ico = new THREE.IcosahedronGeometry(1, 2);
  const pos = ico.getAttribute('position');
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const mid = new THREE.Vector3();

  const edgeSet = new Map();
  const facePts = [];
  const key = (p, q) => {
    const kp = `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}`;
    const kq = `${q.x.toFixed(3)},${q.y.toFixed(3)},${q.z.toFixed(3)}`;
    return kp < kq ? kp + '|' + kq : kq + '|' + kp;
  };

  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    mid.copy(a).add(b).add(c).normalize();
    if (mid.dot(FRONT) > HOLE_COS) continue; // face is inside the aperture
    facePts.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const k = key(p, q);
      if (!edgeSet.has(k)) edgeSet.set(k, [p.clone(), q.clone()]);
    }
  }
  ico.dispose();

  const linePts = new Float32Array(edgeSet.size * 6);
  let o = 0;
  for (const [p, q] of edgeSet.values()) {
    linePts[o++] = p.x; linePts[o++] = p.y; linePts[o++] = p.z;
    linePts[o++] = q.x; linePts[o++] = q.y; linePts[o++] = q.z;
  }
  const lines = new THREE.BufferGeometry();
  lines.setAttribute('position', new THREE.BufferAttribute(linePts, 3));

  const faces = new THREE.BufferGeometry();
  faces.setAttribute('position', new THREE.BufferAttribute(new Float32Array(facePts), 3));
  faces.computeVertexNormals();

  const rim = new THREE.TorusGeometry(HOLE_SIN, 0.028, 8, 48);
  const collider = new THREE.SphereGeometry(1, 16, 12);

  unitCache = { lines, faces, rim, collider };
  return unitCache;
}

// A folder rendered as a geode. Returns a group scaled to `radius` whose
// local +Z axis is the aperture direction, plus the materials for fading.
export function makeGeode({ radius, color, items = 0, denied = false, interior = false }) {
  const unit = buildUnit();
  const group = new THREE.Group();

  const col = color.clone();
  const lineMat = new THREE.LineBasicMaterial({
    color: denied ? new THREE.Color(0x8a2a2a) : col,
    transparent: true,
    opacity: interior ? 0.5 : 0.85,
    toneMapped: false,
  });
  const lines = new THREE.LineSegments(unit.lines, lineMat);
  group.add(lines);

  const faceMat = new THREE.MeshBasicMaterial({
    color: denied ? new THREE.Color(0x551515) : col,
    transparent: true,
    opacity: interior ? 0.045 : 0.06,
    side: THREE.DoubleSide,
    depthWrite: false,
    toneMapped: false,
  });
  const faces = new THREE.Mesh(unit.faces, faceMat);
  group.add(faces);

  const rimMat = new THREE.MeshBasicMaterial({
    color: denied ? new THREE.Color(0xff4444) : col.clone().lerp(new THREE.Color(0xffffff), 0.35),
    transparent: true,
    opacity: 0.95,
    toneMapped: false,
  });
  const rim = new THREE.Mesh(unit.rim, rimMat);
  rim.position.z = HOLE_COS;
  group.add(rim);

  // halo behind the aperture — makes the entrance glow from a distance
  const haloMat = new THREE.SpriteMaterial({
    map: glowTexture(),
    color: denied ? new THREE.Color(0xff3333) : col,
    transparent: true,
    opacity: denied ? 0.07 : 0.12,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const halo = new THREE.Sprite(haloMat);
  halo.position.z = HOLE_COS;
  halo.scale.setScalar(HOLE_SIN * 2.6);
  group.add(halo);

  // inner starlight — density hints at how much the folder holds
  let dotsMat = null;
  if (!interior && items > 0) {
    const n = Math.min(items, 80);
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      // deterministic-ish scatter (hash the index) so rebuilds look stable
      const t1 = Math.sin(i * 12.9898) * 43758.5453;
      const t2 = Math.sin(i * 78.233) * 12543.2331;
      const t3 = Math.sin(i * 39.425) * 26251.4571;
      const r = 0.16 + (t1 - Math.floor(t1)) * 0.5;
      const th = (t2 - Math.floor(t2)) * Math.PI * 2;
      const ph = Math.acos(2 * (t3 - Math.floor(t3)) - 1);
      arr[i * 3] = r * Math.sin(ph) * Math.cos(th);
      arr[i * 3 + 1] = r * Math.cos(ph);
      arr[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    dotsMat = new THREE.PointsMaterial({
      color: col.clone().lerp(new THREE.Color(0xffffff), 0.5),
      size: 0.045,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      toneMapped: false,
    });
    const dots = new THREE.Points(g, dotsMat);
    group.add(dots);
    group.userData.dotsGeometry = g;
  }

  // raycast collider — invisible to the eye, visible to the picker
  const colliderMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  const collider = new THREE.Mesh(unit.collider, colliderMat);
  group.add(collider);

  group.scale.setScalar(radius);

  const mats = [lineMat, faceMat, rimMat, haloMat, colliderMat];
  if (dotsMat) mats.push(dotsMat);
  return { group, collider, rimMat, haloMat, mats };
}
