// GEODE — in-app file previews: images, video, PDF, text/code.
// Audio doesn't open a panel — it goes to the ship's speakers (audio.js)
// and the whole cosmos pulses to it.

import { extOf } from './icons.js';
import { getRawUrl } from './api.js';

const IMG = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif']);
const AUD = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aiff', 'aif']);
const VID = new Set(['mp4', 'mov', 'webm', 'm4v']);
const TXT = new Set([
  'txt', 'md', 'log', 'json', 'yaml', 'yml', 'toml', 'xml', 'csv', 'tsv',
  'js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'rb', 'go', 'rs', 'c', 'h', 'cpp',
  'hpp', 'cs', 'java', 'kt', 'swift', 'sh', 'zsh', 'bash', 'lua', 'php',
  'html', 'css', 'scss', 'sql', 'tex', 'ini', 'cfg', 'conf', 'env',
]);
const TEXT_CAP = 262144; // preview at most 256 KB of text

export function previewKind(name) {
  const e = extOf(name);
  if (IMG.has(e)) return 'image';
  if (AUD.has(e)) return 'audio';
  if (VID.has(e)) return 'video';
  if (e === 'pdf') return 'pdf';
  if (TXT.has(e)) return 'text';
  return null;
}

export class Preview {
  constructor() {
    this.el = document.getElementById('preview');
    this.title = document.getElementById('p-title');
    this.body = document.getElementById('p-body');
    document.getElementById('p-close').addEventListener('click', () => this.close());
    this.onOpenExternal = null;
    document.getElementById('p-open').addEventListener('click', () => {
      if (this.onOpenExternal && this.entry) this.onOpenExternal(this.entry);
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this.isOpen()) this.close();
    });
  }

  isOpen() { return this.el.classList.contains('show'); }

  async show(entry, kind) {
    this.entry = entry;
    this.title.textContent = entry.name;
    this.body.innerHTML = '';
    this.el.classList.add('show');
    document.exitPointerLock();
    let url;
    try {
      url = await getRawUrl(entry.path);
    } catch (err) {
      this.body.textContent = err.message;
      return;
    }

    if (kind === 'image') {
      const img = document.createElement('img');
      img.src = url;
      img.onerror = () => { this.body.textContent = 'this image format won’t decode in-browser — try O to open it in its app'; };
      this.body.appendChild(img);
    } else if (kind === 'video') {
      const v = document.createElement('video');
      v.src = url;
      v.controls = true;
      v.autoplay = true;
      this.body.appendChild(v);
    } else if (kind === 'pdf') {
      const f = document.createElement('iframe');
      f.src = url;
      this.body.appendChild(f);
    } else if (kind === 'text') {
      const pre = document.createElement('pre');
      pre.textContent = 'reading…';
      this.body.appendChild(pre);
      fetch(url, { headers: { Range: `bytes=0-${TEXT_CAP - 1}` } })
        .then(async (r) => {
          const total = (r.headers.get('Content-Range') || '').split('/')[1];
          let text = await r.text();
          if (total && Number(total) > TEXT_CAP) {
            text += `\n\n… truncated (${total} bytes total)`;
          }
          pre.textContent = text;
        })
        .catch(() => { pre.textContent = 'could not read file'; });
    }
  }

  close() {
    this.el.classList.remove('show');
    // stop any playing video and drop big content
    this.body.innerHTML = '';
    this.entry = null;
  }
}
