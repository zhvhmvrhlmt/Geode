// GEODE — data backends.
// ServerBackend talks to server.py (full disk, open/reveal, streaming).
// LocalBackend runs fully in-browser off user-granted directory handles
// (File System Access API) — this is what GitHub Pages mode uses.

let backend = null;
export function setBackend(b) { backend = b; }
export function getBackend() { return backend; }

export const listDir = (path, hidden) => backend.listDir(path, hidden);
export const fetchRoots = () => backend.roots();
export const openPath = (path) => backend.open(path);
export const revealPath = (path) => backend.reveal(path);
export const getRawUrl = (path) => backend.raw(path); // async
export const thumbUrl = (path) => backend.thumb(path); // async -> string URL or null
export const searchFS = (root, q) => backend.search(root, q); // async -> {results, truncated}
export const movePath = (src, dstDir) => backend.move(src, dstDir); // async -> {path}
export const trashPath = (path) => backend.trash(path); // async
export const makeDir = (parent, name) => backend.mkdir(parent, name); // async -> {path}
export const backendCaps = () => backend.caps();

// --------------------------------------------------------------- server

async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) {
    let msg = `${r.status}`;
    try { msg = (await r.json()).error || msg; } catch { /* keep status */ }
    throw new Error(msg);
  }
  return r.json();
}

async function postJSON(url, body) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    let msg = `${r.status}`;
    try { msg = (await r.json()).error || msg; } catch { /* keep status */ }
    throw new Error(msg);
  }
  return r.json();
}

export class ServerBackend {
  listDir(path, hidden) {
    const q = `path=${encodeURIComponent(path)}&hidden=${hidden ? 1 : 0}`;
    return getJSON(`/api/list?${q}`).then((d) => {
      if (d.error) throw new Error(d.error);
      return d;
    });
  }

  roots() { return getJSON('/api/roots'); }
  open(path) { return postJSON('/api/open', { path }); }
  reveal(path) { return postJSON('/api/reveal', { path }); }
  async raw(path) { return `/api/raw?path=${encodeURIComponent(path)}`; }
  async thumb(path) { return `/api/thumb?path=${encodeURIComponent(path)}&size=256`; }

  search(root, q) {
    const qs = `root=${encodeURIComponent(root)}&q=${encodeURIComponent(q)}&limit=100`;
    return getJSON(`/api/search?${qs}`);
  }

  move(src, dstDir) { return postJSON('/api/mv', { src, dst_dir: dstDir }); }
  trash(path) { return postJSON('/api/trash', { path }); }
  mkdir(parent, name) { return postJSON('/api/mkdir', { parent, name }); }
  caps() { return { trash: 'finder', openApp: true }; }
}

// ---------------------------------------------------------------- local

const LIST_CAP = 500;
const TOTAL_CAP = 2000;
const COUNT_CAP = 200;

async function countDir(dir, cap) {
  let n = 0;
  try {
    for await (const k of dir.keys()) { // eslint-disable-line no-unused-vars
      n += 1;
      if (n >= cap) return { count: n, capped: true };
    }
  } catch { /* unreadable */ }
  return { count: n, capped: false };
}

// IndexedDB persistence for granted directory handles (Chromium-only in
// practice — structured-clone of FileSystemHandle). Failures never break
// the backend; every helper resolves gracefully.

function idbOpen() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open('geode', 1);
      req.onupgradeneeded = () => {
        try { req.result.createObjectStore('grants'); } catch { /* exists */ }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
}

async function idbPut(key, value) {
  const db = await idbOpen();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction('grants', 'readwrite');
      tx.objectStore('grants').put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch { resolve(); }
  });
  db.close();
}

async function idbGetAll() {
  const db = await idbOpen();
  if (!db) return [];
  const out = await new Promise((resolve) => {
    try {
      const req = db.transaction('grants', 'readonly').objectStore('grants').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    } catch { resolve([]); }
  });
  db.close();
  return out;
}

const SEARCH_VISIT_CAP = 4000;
const SEARCH_RESULT_CAP = 100;

export class LocalBackend {
  constructor() {
    this.handles = new Map(); // virtual path -> handle
    this.rootEntries = [];
  }

  supported() { return typeof window.showDirectoryPicker === 'function'; }

  async grantRoot() {
    const h = await window.showDirectoryPicker({ mode: 'readwrite' });
    const path = await this._registerRoot(h);
    try { await idbPut(h.name, h); } catch { /* persistence is best-effort */ }
    return path;
  }

  async _registerRoot(h) {
    const path = `/${h.name}`;
    this.handles.set(path, h);
    const { count, capped } = await countDir(h, LIST_CAP);
    this.rootEntries = this.rootEntries.filter((e) => e.path !== path);
    this.rootEntries.push({
      name: h.name, path, is_dir: true, is_link: false, size: 0, mtime: 0,
      items: count, items_capped: capped, denied: false,
    });
    return path;
  }

  // Re-adopt handles persisted in IndexedDB. If any grant is in 'prompt'
  // state this calls requestPermission(), so invoke from a user gesture.
  async restoreGrants() {
    let stored = [];
    try { stored = await idbGetAll(); } catch { return 0; }
    let restored = 0;
    for (const h of stored) {
      try {
        let p = await h.queryPermission({ mode: 'readwrite' });
        if (p === 'prompt') p = await h.requestPermission({ mode: 'readwrite' });
        if (p !== 'granted') continue;
        await this._registerRoot(h);
        restored += 1;
      } catch { /* stale or unusable handle */ }
    }
    return restored;
  }

  roots() {
    return Promise.resolve({ entries: this.rootEntries, host: 'granted cosmos', home: null });
  }

  async listDir(path, hidden) {
    const dir = this.handles.get(path);
    if (!dir) throw new Error('folder handle lost — re-grant access');
    const raw = [];
    let total = 0;
    for await (const handle of dir.values()) {
      if (!hidden && handle.name.startsWith('.')) continue;
      total += 1;
      if (raw.length < LIST_CAP) raw.push(handle);
      if (total >= TOTAL_CAP) break;
    }
    const entries = await Promise.all(raw.map(async (handle) => {
      const p = `${path}/${handle.name}`;
      this.handles.set(p, handle);
      if (handle.kind === 'directory') {
        const { count, capped } = await countDir(handle, COUNT_CAP);
        return {
          name: handle.name, path: p, is_dir: true, is_link: false,
          size: 0, mtime: 0, items: count, items_capped: capped, denied: false,
        };
      }
      let size = 0; let mtime = 0;
      try {
        const f = await handle.getFile();
        size = f.size;
        mtime = Math.round(f.lastModified / 1000);
      } catch { /* locked file */ }
      return {
        name: handle.name, path: p, is_dir: false, is_link: false,
        size, mtime, items: 0, items_capped: false, denied: false,
      };
    }));
    entries.sort((a, b) => (a.is_dir === b.is_dir
      ? a.name.toLowerCase().localeCompare(b.name.toLowerCase())
      : (a.is_dir ? -1 : 1)));
    return {
      path,
      name: path.split('/').pop(),
      parent: null,
      entries,
      total,
      truncated: total > entries.length,
      total_capped: total >= TOTAL_CAP,
    };
  }

  async raw(path) {
    const h = this.handles.get(path);
    if (!h || h.kind !== 'file') throw new Error('file handle lost');
    const f = await h.getFile();
    return URL.createObjectURL(f); // session-lifetime; not revoked
  }

  async thumb(path) {
    const h = this.handles.get(path);
    if (!h || h.kind !== 'file') return null;
    const f = await h.getFile();
    return URL.createObjectURL(f); // browser downscales; session-lifetime
  }

  async search(root, q) {
    const start = this.handles.get(root);
    if (!start) throw new Error('folder handle lost — re-grant access');
    const needle = q.toLowerCase();
    const results = [];
    const queue = [[root, start]];
    let visited = 0;
    let truncated = false;
    while (queue.length) {
      const [dirPath, dir] = queue.shift();
      this.handles.set(dirPath, dir);
      try {
        for await (const handle of dir.values()) {
          if (handle.name.startsWith('.')) continue;
          visited += 1;
          const p = `${dirPath}/${handle.name}`;
          const isDir = handle.kind === 'directory';
          if (handle.name.toLowerCase().includes(needle)) {
            this.handles.set(p, handle);
            let size = 0; let mtime = 0;
            if (!isDir) {
              try {
                const f = await handle.getFile();
                size = f.size;
                mtime = Math.round(f.lastModified / 1000);
              } catch { /* locked file */ }
            }
            results.push({
              name: handle.name, path: p, parent: dirPath, is_dir: isDir, size, mtime,
            });
          }
          if (isDir) queue.push([p, handle]);
          if (visited >= SEARCH_VISIT_CAP || results.length >= SEARCH_RESULT_CAP) {
            truncated = true;
            return { results, truncated };
          }
        }
      } catch { /* unreadable dir */ }
    }
    return { results, truncated };
  }

  async move(src, dstDir) {
    const h = this.handles.get(src);
    const d = this.handles.get(dstDir);
    if (!h || !d) throw new Error('handle lost — re-grant access');
    if (typeof h.move !== 'function') throw new Error('move not supported in this browser');
    await h.move(d);
    const path = `${dstDir}/${h.name}`;
    this.handles.delete(src);
    this.handles.set(path, h);
    return { path };
  }

  async trash(path) { // PERMANENT delete — no OS trash in browser mode
    const i = path.lastIndexOf('/');
    const parent = this.handles.get(path.slice(0, i));
    if (!parent) throw new Error('parent handle lost — re-grant access');
    await parent.removeEntry(path.slice(i + 1), { recursive: true });
    this.handles.delete(path);
  }

  async mkdir(parent, name) {
    const d = this.handles.get(parent);
    if (!d) throw new Error('folder handle lost — re-grant access');
    const h = await d.getDirectoryHandle(name, { create: true });
    const path = `${parent}/${name}`;
    this.handles.set(path, h);
    return { path };
  }

  caps() { return { trash: 'permanent', openApp: false }; }

  open() { return Promise.reject(new Error('not available in browser mode')); }
  reveal() { return Promise.reject(new Error('not available in browser mode')); }
}
