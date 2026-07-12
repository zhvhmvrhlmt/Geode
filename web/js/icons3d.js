// GEODE — extruded 3D filetype icons.
// Bootstrap Icons SVGs (MIT) → SVGLoader shapes → beveled ExtrudeGeometry,
// one shared geometry per kind, normalized to ~2.6 units tall.

import * as THREE from 'three';
import { SVGLoader } from 'three/addons/loaders/SVGLoader.js';

const ICON_FILES = {
  code: 'file-earmark-code',
  image: 'file-earmark-image',
  audio: 'file-earmark-music',
  video: 'file-earmark-play',
  doc: 'file-earmark-text',
  sheet: 'file-earmark-spreadsheet',
  archive: 'file-earmark-zip',
  pdf: 'file-earmark-pdf',
  app: 'app',
  alias: 'link-45deg',
  file: 'file-earmark',
};

const SIZE = 2.6;
const cache = new Map();

export async function loadIconGeometries() {
  const loader = new SVGLoader();
  await Promise.all(Object.entries(ICON_FILES).map(async ([kind, name]) => {
    try {
      const data = await loader.loadAsync(`./assets/icons/${name}.svg`);
      const shapes = data.paths.flatMap((p) => SVGLoader.createShapes(p));
      const geo = new THREE.ExtrudeGeometry(shapes, {
        depth: 2.4,
        bevelEnabled: true,
        bevelThickness: 0.3,
        bevelSize: 0.22,
        bevelSegments: 2,
        curveSegments: 5,
      });
      geo.rotateX(Math.PI); // SVG y-axis points down
      geo.center();
      geo.computeBoundingBox();
      const bb = geo.boundingBox;
      const s = SIZE / Math.max(bb.max.x - bb.min.x, bb.max.y - bb.min.y);
      geo.scale(s, s, s);
      geo.center();
      cache.set(kind, geo);
    } catch (err) {
      console.warn(`icon ${name} failed to load:`, err);
    }
  }));
}

export function iconGeometry(kind) {
  return cache.get(kind) || cache.get('file') || new THREE.BoxGeometry(1.6, 2.2, 0.3);
}
