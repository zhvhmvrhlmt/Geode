// GEODE — DOM HUD: crumbs, target panel, gauges, banners, toasts.

import { KINDS, fmtBytes, fmtDate } from './icons.js';

export class HUD {
  constructor(cb) {
    this.cb = cb; // { jump(index), toggleHidden, toggleMute }
    const $ = (id) => document.getElementById(id);
    this.crumbs = $('crumbs');
    this.stats = $('stats');
    this.target = $('target');
    this.speedVal = $('speed-val');
    this.throttleBar = $('throttle-bar');
    this.boostBar = $('boost-bar');
    this.boostWrap = $('boost-wrap');
    this.banner = $('banner');
    this.toastEl = $('toast');
    this.reticle = $('reticle');
    this.splash = $('splash');
    this.help = $('help');
    this.exitMark = $('exit-marker');
    this.playing = $('nowplaying');
    this.btnHidden = $('btn-hidden');
    this.btnMute = $('btn-mute');
    this._bannerT = null;
    this._toastT = null;

    this.crumbs.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-idx]');
      if (chip) cb.jump(Number(chip.dataset.idx));
    });
    this.modes = $('modes');
    this.modes.addEventListener('click', (e) => {
      const seg = e.target.closest('[data-mode]');
      if (seg && cb[seg.dataset.mode]) cb[seg.dataset.mode]();
    });
    this.btnHidden.addEventListener('click', () => cb.toggleHidden());
    this.btnMute.addEventListener('click', () => cb.toggleMute());
    $('btn-help').addEventListener('click', () => this.toggleHelp());
  }

  setCrumbs(stack) {
    this.crumbs.innerHTML = stack
      .map((s, i) => `<span class="chip${i === stack.length - 1 ? ' here' : ''}" data-idx="${i}">${esc(s.name)}</span>`)
      .join('<span class="sep">▸</span>');
  }

  setStats({ dirs, files, bytes, total, shown }) {
    let s = `${dirs} geodes · ${files} files`;
    if (bytes) s += ` · ${fmtBytes(bytes)}`;
    if (shown < total) s += ` · showing ${shown}/${total}`;
    this.stats.textContent = s;
  }

  setModes(view, sort) {
    const sortLabel = { name: 'A-Z', recent: 'RECENT', size: 'SIZE' }[sort] || sort;
    this.modes.innerHTML = `<span data-mode="cycleView" title="V">VIEW ${view.toUpperCase()}</span>`
      + `<span data-mode="cycleSort" title="B">SORT ${sortLabel}</span>`;
  }

  setHidden(on) { this.btnHidden.classList.toggle('on', on); }
  setAimLock(on) { this.reticle.classList.toggle('lock', on); }
  setMuted(m) { this.btnMute.textContent = m ? '🔇' : '🔊'; }

  setTarget(t) {
    if (!t) {
      this.target.classList.remove('show');
      this.reticle.classList.remove('lock');
      return;
    }
    this.reticle.classList.add('lock');
    const kind = t.isDir ? { color: '#7de3ff', label: t.denied ? 'SEALED' : 'GEODE' }
      : (KINDS[t.kind] || KINDS.file);
    this.target.innerHTML = `
      <div class="t-name">${esc(t.name)}</div>
      <div class="t-meta">
        <span class="t-kind" style="color:${kind.color};border-color:${kind.color}">${kind.label}</span>
        ${t.isDir ? `<span>${t.items} item${t.items === 1 ? '' : 's'}${t.itemsCapped ? '+' : ''}</span>` : `<span>${fmtBytes(t.size)}</span>`}
        <span>${fmtDate(t.mtime)}</span>
        <span>${Math.round(t.dist)}u</span>
      </div>
      <div class="t-hint">${esc(t.hint)}</div>`;
    this.target.classList.add('show');
  }

  speed(spd, maxSpd, throttle, heat, overheated, boosting) {
    this.speedVal.textContent = String(Math.round(spd)).padStart(3, '0');
    this.throttleBar.style.width = `${Math.min(100, (spd / maxSpd) * 100)}%`;
    this.boostBar.style.width = `${(1 - heat) * 100}%`;
    this.boostWrap.classList.toggle('hot', overheated);
    this.boostWrap.classList.toggle('boosting', boosting);
  }

  showBanner(text, sub = '') {
    clearTimeout(this._bannerT);
    this.banner.innerHTML = `<div class="b-main">${esc(text)}</div>${sub ? `<div class="b-sub">${esc(sub)}</div>` : ''}`;
    this.banner.classList.remove('show');
    void this.banner.offsetWidth; // restart animation
    this.banner.classList.add('show');
    this._bannerT = setTimeout(() => this.banner.classList.remove('show'), 2600);
  }

  toast(text, tone = '') {
    clearTimeout(this._toastT);
    this.toastEl.textContent = text;
    this.toastEl.className = `show ${tone}`;
    this._toastT = setTimeout(() => this.toastEl.classList.remove('show'), 2400);
  }

  // Screen-space marker pointing at the exit aperture.
  setExitMarker(x, y, visible, offscreen, angle) {
    if (!visible) { this.exitMark.style.display = 'none'; return; }
    this.exitMark.style.display = 'block';
    this.exitMark.style.left = `${x}px`;
    this.exitMark.style.top = `${y}px`;
    this.exitMark.classList.toggle('edge', offscreen);
    this.exitMark.style.setProperty('--rot', `${angle}rad`);
  }

  nowPlaying(name, sub = '') {
    if (!name) {
      this.playing.classList.remove('show');
      return;
    }
    this.playing.innerHTML = `<span class="np-eq"><i></i><i></i><i></i></span> ${esc(name)}`
      + `${sub ? ` <span class="np-hint">${esc(sub)}</span>` : ''} <span class="np-hint">X stop</span>`;
    this.playing.classList.add('show');
  }

  // Modal text input (folder names). Resolves string or null.
  prompt(label, placeholder = '') {
    return new Promise((resolve) => {
      const wrap = document.getElementById('prompt');
      const input = document.getElementById('prompt-input');
      document.getElementById('prompt-label').textContent = label;
      input.value = '';
      input.placeholder = placeholder;
      wrap.classList.add('show');
      document.exitPointerLock();
      setTimeout(() => input.focus(), 30);
      const done = (val) => {
        wrap.classList.remove('show');
        input.onkeydown = null;
        resolve(val);
      };
      input.onkeydown = (e) => {
        e.stopPropagation();
        if (e.code === 'Enter') done(input.value.trim() || null);
        if (e.code === 'Escape') done(null);
      };
    });
  }

  hideSplash() { this.splash.classList.add('gone'); }
  showSplash() { this.splash.classList.remove('gone'); }
  toggleHelp() { this.help.classList.toggle('show'); }

  // ------------------------------------------------------ invaders mode

  combatEnter() {
    document.body.classList.add('invaders');
    this._kfN = 0;
  }

  combatExit() {
    document.body.classList.remove('invaders');
    document.getElementById('killfeed').innerHTML = '';
    this.hideBigText();
    const v = document.getElementById('c-vignette');
    v.className = '';
  }

  combatStats({ score, best, wave, combo, shield, low }) {
    const $ = (id) => document.getElementById(id);
    $('c-score').textContent = String(score).padStart(6, '0');
    $('c-best').textContent = String(best).padStart(6, '0');
    $('c-wave').textContent = String(wave).padStart(2, '0');
    const comboEl = $('c-combo');
    const txt = combo > 1 ? `×${combo}` : '';
    if (comboEl.textContent !== txt) {
      comboEl.textContent = txt;
      comboEl.classList.remove('pop');
      void comboEl.offsetWidth;
      comboEl.classList.add('pop');
    }
    document.getElementById('c-shield-bar').style.width = `${Math.max(0, shield)}%`;
    document.getElementById('c-shield').classList.toggle('low', !!low);
    const vig = document.getElementById('c-vignette');
    vig.classList.toggle('critical', !!low && shield > 0);
  }

  setDifficulty(name) {
    document.getElementById('c-diff').textContent = name;
  }

  killFeed(name, pts, verb = 'VAPORIZED') {
    const feed = document.getElementById('killfeed');
    const row = document.createElement('div');
    row.className = 'kf-row';
    row.innerHTML = `▸ <b>${esc(name)}</b> ${verb} <span class="kf-pts">+${pts}</span>`;
    feed.appendChild(row);
    while (feed.children.length > 6) feed.removeChild(feed.firstChild);
    setTimeout(() => row.remove(), 4000);
  }

  bigText(main, sub = '', glitch = false) {
    const el = document.getElementById('bigtext');
    el.innerHTML = `<div class="bt-main">${esc(main)}</div>${sub ? `<div class="bt-sub">${esc(sub)}</div>` : ''}`;
    el.className = glitch ? 'show glitch' : 'show';
    void el.offsetWidth;
  }

  hideBigText() {
    document.getElementById('bigtext').className = '';
  }

  hurtFlash() {
    const v = document.getElementById('c-vignette');
    v.classList.add('hurt');
    clearTimeout(this._hurtT);
    this._hurtT = setTimeout(() => v.classList.remove('hurt'), 160);
  }
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
