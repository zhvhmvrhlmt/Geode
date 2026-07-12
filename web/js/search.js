// GEODE — search: type "/", matches stream in, pick one to warp to it.

import { KINDS, kindFor, fmtBytes } from './icons.js';

export class SearchPanel {
  constructor(cb) {
    this.cb = cb; // { query(q) -> Promise<{results,truncated}>, pick(res), closed() }
    this.el = document.getElementById('search');
    this.input = document.getElementById('search-input');
    this.list = document.getElementById('search-results');
    this.status = document.getElementById('search-status');
    this.sel = 0;
    this.results = [];
    this._t = null;
    this._seq = 0;

    this.input.addEventListener('input', () => {
      clearTimeout(this._t);
      this._t = setTimeout(() => this.run(), 220);
    });
    this.input.addEventListener('keydown', (e) => {
      if (e.code === 'ArrowDown') { this.move(1); e.preventDefault(); }
      else if (e.code === 'ArrowUp') { this.move(-1); e.preventDefault(); }
      else if (e.code === 'Enter' && this.results[this.sel]) this.pick(this.results[this.sel]);
      else if (e.code === 'Escape') this.close();
      e.stopPropagation();
    });
    this.list.addEventListener('click', (e) => {
      const row = e.target.closest('[data-i]');
      if (row) this.pick(this.results[Number(row.dataset.i)]);
    });
  }

  isOpen() { return this.el.classList.contains('show'); }

  open() {
    this.el.classList.add('show');
    document.exitPointerLock();
    this.input.value = '';
    this.list.innerHTML = '';
    this.status.textContent = 'search this geode and everything inside it';
    setTimeout(() => this.input.focus(), 30);
  }

  close() {
    this.el.classList.remove('show');
    this.input.blur();
    if (this.cb.closed) this.cb.closed();
  }

  async run() {
    const q = this.input.value.trim();
    if (q.length < 2) {
      this.list.innerHTML = '';
      this.status.textContent = 'type at least 2 characters';
      return;
    }
    const seq = ++this._seq;
    this.status.textContent = 'scanning the cosmos…';
    try {
      const { results, truncated } = await this.cb.query(q);
      if (seq !== this._seq) return; // a newer query superseded us
      this.results = results;
      this.sel = 0;
      this.status.textContent = results.length
        ? `${results.length} found${truncated ? ' (there are more — narrow it down)' : ''}`
        : 'nothing out here by that name';
      this.list.innerHTML = results.map((r, i) => {
        const kind = r.is_dir ? { color: '#7de3ff', label: 'GEODE' } : (KINDS[kindFor(r)] || KINDS.file);
        return `<div class="s-row${i === 0 ? ' sel' : ''}" data-i="${i}">
          <i style="background:${kind.color}"></i>
          <span class="s-name">${esc(r.name)}</span>
          <span class="s-size">${r.is_dir ? '' : fmtBytes(r.size)}</span>
          <span class="s-path">${esc(r.parent || '')}</span>
        </div>`;
      }).join('');
    } catch (err) {
      if (seq === this._seq) this.status.textContent = `search failed: ${err.message}`;
    }
  }

  move(d) {
    if (!this.results.length) return;
    this.sel = (this.sel + d + this.results.length) % this.results.length;
    [...this.list.children].forEach((el, i) => el.classList.toggle('sel', i === this.sel));
    this.list.children[this.sel]?.scrollIntoView({ block: 'nearest' });
  }

  pick(res) {
    if (!res) return;
    this.close();
    this.cb.pick(res);
  }
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
