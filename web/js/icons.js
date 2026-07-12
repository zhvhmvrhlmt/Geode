// GEODE — procedural textures: file-card icons, name labels, glow sprites.
// Everything is drawn on canvas at boot; zero image assets.

import * as THREE from 'three';

export const ACCENT = 0x7de3ff;
export const ACCENT_CSS = '#7de3ff';

export const KINDS = {
  code:    { color: '#48e08a', label: 'CODE' },
  image:   { color: '#c07bff', label: 'IMAGE' },
  audio:   { color: '#ff7bd4', label: 'AUDIO' },
  video:   { color: '#ffa94d', label: 'VIDEO' },
  doc:     { color: '#6db4ff', label: 'DOC' },
  sheet:   { color: '#7ee6c6', label: 'SHEET' },
  archive: { color: '#ffd84d', label: 'ARCHIVE' },
  pdf:     { color: '#ff6b6b', label: 'PDF' },
  app:     { color: '#9aa6ff', label: 'APP' },
  alias:   { color: '#7de3ff', label: 'ALIAS' },
  file:    { color: '#9fb4c8', label: 'FILE' },
};

const EXT_KIND = {
  js: 'code', mjs: 'code', ts: 'code', tsx: 'code', jsx: 'code', py: 'code',
  rb: 'code', go: 'code', rs: 'code', c: 'code', h: 'code', cpp: 'code',
  hpp: 'code', cs: 'code', java: 'code', kt: 'code', swift: 'code',
  sh: 'code', zsh: 'code', bash: 'code', lua: 'code', php: 'code',
  html: 'code', css: 'code', scss: 'code', json: 'code', yaml: 'code',
  yml: 'code', toml: 'code', xml: 'code', sql: 'code', spec: 'code',

  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image',
  svg: 'image', bmp: 'image', tiff: 'image', tif: 'image', ico: 'image',
  heic: 'image', psd: 'image', ase: 'image', aseprite: 'image', icns: 'image',

  mp3: 'audio', wav: 'audio', ogg: 'audio', flac: 'audio', m4a: 'audio',
  aiff: 'audio', aif: 'audio', mid: 'audio',

  mp4: 'video', mov: 'video', mkv: 'video', avi: 'video', webm: 'video',
  m4v: 'video',

  txt: 'doc', md: 'doc', rtf: 'doc', doc: 'doc', docx: 'doc', pages: 'doc',
  log: 'doc', tex: 'doc',

  csv: 'sheet', tsv: 'sheet', xls: 'sheet', xlsx: 'sheet', numbers: 'sheet',

  zip: 'archive', gz: 'archive', tgz: 'archive', tar: 'archive',
  bz2: 'archive', xz: 'archive', rar: 'archive', dmg: 'archive',
  iso: 'archive', pkg: 'archive', jar: 'archive',

  pdf: 'pdf',

  app: 'app', exe: 'app', command: 'app',
};

export function extOf(name) {
  const i = name.lastIndexOf('.');
  if (i <= 0) return '';
  return name.slice(i + 1).toLowerCase();
}

export function kindFor(entry) {
  if (entry.is_link) return 'alias';
  const ext = extOf(entry.name);
  return EXT_KIND[ext] || 'file';
}

export function fmtBytes(n) {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n;
  for (const u of units) {
    v /= 1024;
    if (v < 1024) return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u}`;
  }
  return `${Math.round(v)} PB`;
}

export function fmtDate(mtime) {
  if (!mtime) return '—';
  const d = new Date(mtime * 1000);
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

// Pastel-neon hue from a name — stable per folder.
export function hueFor(name) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return (h % 360) / 360;
}

export function colorFor(name, sat = 0.65, light = 0.62) {
  const c = new THREE.Color();
  c.setHSL(hueFor(name), sat, light);
  return c;
}

// ---------------------------------------------------------------- glyphs

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawGlyph(ctx, kind, cx, cy, s, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = s * 0.09;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  switch (kind) {
    case 'code':
      ctx.font = `700 ${s * 0.62}px ui-monospace, Menlo, monospace`;
      ctx.fillText('</>', cx, cy);
      break;
    case 'image': {
      roundRect(ctx, cx - s * 0.5, cy - s * 0.4, s, s * 0.8, s * 0.08);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx - s * 0.2, cy - s * 0.16, s * 0.09, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.42, cy + s * 0.3);
      ctx.lineTo(cx - s * 0.1, cy - s * 0.02);
      ctx.lineTo(cx + s * 0.12, cy + s * 0.18);
      ctx.lineTo(cx + s * 0.3, cy + 0);
      ctx.lineTo(cx + s * 0.42, cy + s * 0.3);
      ctx.stroke();
      break;
    }
    case 'audio': {
      ctx.beginPath();
      ctx.moveTo(cx + s * 0.28, cy - s * 0.38);
      ctx.lineTo(cx + s * 0.28, cy + s * 0.18);
      ctx.moveTo(cx - s * 0.12, cy - s * 0.28);
      ctx.lineTo(cx - s * 0.12, cy + s * 0.3);
      ctx.moveTo(cx + s * 0.28, cy - s * 0.38);
      ctx.lineTo(cx - s * 0.12, cy - s * 0.28);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx - s * 0.22, cy + s * 0.3, s * 0.13, 0, Math.PI * 2);
      ctx.arc(cx + s * 0.18, cy + s * 0.18, s * 0.13, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'video': {
      roundRect(ctx, cx - s * 0.5, cy - s * 0.36, s, s * 0.72, s * 0.1);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.12, cy - s * 0.17);
      ctx.lineTo(cx + s * 0.2, cy);
      ctx.lineTo(cx - s * 0.12, cy + s * 0.17);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case 'doc': {
      for (let i = -1; i <= 2; i++) {
        ctx.beginPath();
        ctx.moveTo(cx - s * 0.38, cy + i * s * 0.2 - s * 0.08);
        ctx.lineTo(cx + (i === 2 ? s * 0.05 : s * 0.38), cy + i * s * 0.2 - s * 0.08);
        ctx.stroke();
      }
      break;
    }
    case 'sheet': {
      roundRect(ctx, cx - s * 0.44, cy - s * 0.36, s * 0.88, s * 0.72, s * 0.06);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.44, cy);
      ctx.lineTo(cx + s * 0.44, cy);
      ctx.moveTo(cx - s * 0.08, cy - s * 0.36);
      ctx.lineTo(cx - s * 0.08, cy + s * 0.36);
      ctx.stroke();
      break;
    }
    case 'archive': {
      for (let i = 0; i < 4; i++) {
        const y = cy - s * 0.34 + i * s * 0.16;
        ctx.beginPath();
        ctx.moveTo(cx + (i % 2 ? -s * 0.12 : s * 0.02), y);
        ctx.lineTo(cx + (i % 2 ? -s * 0.02 : s * 0.12), y);
        ctx.stroke();
      }
      roundRect(ctx, cx - s * 0.1, cy + s * 0.16, s * 0.2, s * 0.2, s * 0.04);
      ctx.stroke();
      break;
    }
    case 'pdf':
      ctx.font = `800 ${s * 0.42}px -apple-system, sans-serif`;
      ctx.fillText('PDF', cx, cy);
      break;
    case 'app': {
      // hexagon
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 - Math.PI / 2;
        const px = cx + Math.cos(a) * s * 0.42;
        const py = cy + Math.sin(a) * s * 0.42;
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, s * 0.1, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'alias': {
      ctx.beginPath();
      ctx.moveTo(cx - s * 0.3, cy + s * 0.3);
      ctx.lineTo(cx + s * 0.26, cy - s * 0.26);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(cx + s * 0.26, cy + s * 0.02);
      ctx.lineTo(cx + s * 0.26, cy - s * 0.26);
      ctx.lineTo(cx - s * 0.02, cy - s * 0.26);
      ctx.stroke();
      break;
    }
    default: {
      for (let i = 0; i <= 1; i++) {
        ctx.beginPath();
        ctx.moveTo(cx - s * 0.3, cy + i * s * 0.2 - s * 0.05);
        ctx.lineTo(cx + s * 0.3, cy + i * s * 0.2 - s * 0.05);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------- card textures

const cardCache = new Map();

// A file card: portrait document with folded corner, kind glyph, ext badge.
export function cardTexture(kind, ext) {
  const key = `${kind}|${ext}`;
  if (cardCache.has(key)) return cardCache.get(key);

  const W = 192; const H = 256;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  const k = KINDS[kind] || KINDS.file;
  const fold = 44;

  // document silhouette with folded corner
  ctx.beginPath();
  ctx.moveTo(14, 10);
  ctx.lineTo(W - 14 - fold, 10);
  ctx.lineTo(W - 14, 10 + fold);
  ctx.lineTo(W - 14, H - 10);
  ctx.lineTo(14, H - 10);
  ctx.closePath();
  const grd = ctx.createLinearGradient(0, 0, 0, H);
  grd.addColorStop(0, 'rgba(16, 26, 38, 0.92)');
  grd.addColorStop(1, 'rgba(8, 13, 20, 0.92)');
  ctx.fillStyle = grd;
  ctx.fill();
  ctx.lineWidth = 5;
  ctx.strokeStyle = k.color;
  ctx.stroke();

  // fold
  ctx.beginPath();
  ctx.moveTo(W - 14 - fold, 10);
  ctx.lineTo(W - 14 - fold, 10 + fold);
  ctx.lineTo(W - 14, 10 + fold);
  ctx.stroke();

  drawGlyph(ctx, kind, W / 2, H * 0.42, 96, k.color);

  // extension badge
  const label = (ext || k.label).toUpperCase().slice(0, 6);
  ctx.font = '700 30px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = k.color;
  ctx.globalAlpha = 0.92;
  ctx.fillText(label, W / 2, H * 0.8);
  ctx.globalAlpha = 1;

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  cardCache.set(key, tex);
  return tex;
}

// ---------------------------------------------------------- label sprites

// Returns { texture, aspect } for a one-line name label.
export function labelTexture(text, { color = '#cfe8f5', px = 42, strong = false } = {}) {
  const cv = document.createElement('canvas');
  const pad = 18;
  const font = `${strong ? 700 : 500} ${px}px -apple-system, 'Helvetica Neue', sans-serif`;
  const mctx = cv.getContext('2d');
  mctx.font = font;
  const tw = Math.min(720, Math.ceil(mctx.measureText(text).width));
  cv.width = Math.max(2, tw + pad * 2);
  cv.height = px + pad * 2;
  const ctx = cv.getContext('2d');
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,0.9)';
  ctx.shadowBlur = 8;
  ctx.fillStyle = color;
  ctx.fillText(text, cv.width / 2, cv.height / 2, 720);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return { texture: tex, aspect: cv.width / cv.height };
}

// Soft radial glow (engine flames, suns, hole halos).
let glowTex = null;
export function glowTexture() {
  if (glowTex) return glowTex;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 128;
  const ctx = cv.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.45)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(cv);
  glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}
