// The FPS view's menu: a flat 2D game menu over the screen, in the watch's own colours, showing what the watch would
// (the same menu, its pages and their actions, and the alerts list), clicked with the mouse. The owner, 2026-12-20:
// "use a better tab menu for the fps view, it's hard to navigate both floating ui and the watch in fps, just use a 2d
// game menu the same color as the watch". The watch itself and the floating panel stay hidden while it is up.

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export class FpsMenu {
  // state(): { menu: {items, title}, nav: {back, home, close}, pj: the alerts projection or null, color }.
  constructor(parent, state, onClose) {
    this.state = state; this.onClose = onClose;
    this.el = document.createElement('div');
    this.el.className = 'fpsm'; this.el.hidden = true;
    parent.appendChild(this.el);
    this.stamp = ''; this.acts = [];
    this.imgs = new WeakMap();
    this.el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (!b) return;
      e.preventDefault(); e.stopPropagation();
      const fn = this.acts[+b.dataset.i];
      try { fn?.(); } catch (err) { console.warn('menu', err); }
      this.stamp = '';   // drawn again from what the press changed
    });
    this.el.addEventListener('mousedown', (e) => e.stopPropagation());
    this.el.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
  }

  get open() { return !this.el.hidden; }
  show(on) { this.el.hidden = !on; this.stamp = ''; if (on) this.draw(); }

  // An item's picture as an image source (a canvas drawn once into one).
  src(im) {
    if (!im) return null;
    if (im.tagName === 'IMG') return im.complete && im.naturalWidth ? im.src : null;
    if (im.tagName === 'CANVAS' && im.width) { let u = this.imgs.get(im); if (!u) { try { u = im.toDataURL(); } catch { u = null; } if (u) this.imgs.set(im, u); } return u; }
    return null;
  }

  // Each frame: drawn again only when what it shows changed.
  draw() {
    if (this.el.hidden) return;
    const st = this.state() || {}, m = st.menu, nav = st.nav || {}, pj = st.pj;
    // Closed from inside (an item that closes the watch, its X): the menu goes too.
    if (!m && !pj) { this.onClose?.(); return; }
    const color = st.color || '#7fe3ff';
    const stamp = JSON.stringify([color, m?.title, (m?.items || []).map((a) => [a.label, a.caption, a.badge, a.on, !!this.src(a.image)]), !!nav.back,
      pj && [pj.title, pj.count, pj.page, (pj.rows || []).map((r) => [r.id, r.unread]), pj.open?.id, (pj.actions || []).map((a) => a.label)]]);
    if (stamp === this.stamp) return;
    this.stamp = stamp;
    this.acts = [];
    const act = (fn) => { this.acts.push(fn); return this.acts.length - 1; };
    this.el.style.setProperty('--wc', color);
    let body;
    if (pj) {
      const close = () => { pj.close?.(); };
      const head = `<div class="fpsm-head">${pj.back ? `<button class="fpsm-nav" data-i="${act(pj.back)}">‹ Back</button>` : ''}<div class="fpsm-title">${esc(pj.title)}${pj.count ? ` <span class="fpsm-count">${esc(pj.count)}</span>` : ''}</div><button class="fpsm-nav fpsm-x" data-i="${act(close)}" title="Close">✕</button></div>`;
      const rows = pj.open
        ? `<div class="fpsm-note"><div class="fpsm-from">${esc(pj.open.from)} · ${esc(pj.open.when)}</div><div class="fpsm-text">${esc(pj.open.text)}</div></div>`
        : (pj.rows || []).length ? `<div class="fpsm-rows">${pj.rows.map((r) => `<button class="fpsm-row${r.unread ? ' new' : ''}" data-i="${act(r.fn)}"><span class="fpsm-from">${esc(r.from)} · ${esc(r.when)}</span><span class="fpsm-text">${esc(r.text)}</span></button>`).join('')}</div>`
        : `<div class="fpsm-empty">${esc(pj.empty || 'Nothing here')}</div>`;
      const acts = (pj.actions || []).map((a) => `<button class="fpsm-btn" data-i="${act(a.fn)}">${esc(a.label)}</button>`).join('');
      body = `${head}${rows}${acts ? `<div class="fpsm-acts">${acts}</div>` : ''}`;
    } else {
      const head = `<div class="fpsm-head">${nav.back ? `<button class="fpsm-nav" data-i="${act(nav.back)}">‹ Back</button>` : ''}${nav.back ? `<button class="fpsm-nav" data-i="${act(nav.home)}">Home</button>` : ''}<div class="fpsm-title">${esc(m.title || 'Menu')}</div><button class="fpsm-nav fpsm-x" data-i="${act(nav.close || this.onClose)}" title="Close">✕</button></div>`;
      const tiles = (m.items || []).map((a) => {
        const img = this.src(a.image);
        return `<button class="fpsm-tile${a.on ? ' on' : ''}" data-i="${act(a.fn)}">${img ? `<img src="${esc(img)}" alt="">` : ''}<span class="fpsm-label">${esc(a.label)}</span>${a.caption ? `<span class="fpsm-cap">${esc(a.caption)}</span>` : ''}${a.badge ? `<span class="fpsm-badge">${esc(a.badge)}</span>` : ''}</button>`;
      }).join('');
      body = `${head}<div class="fpsm-grid">${tiles || '<div class="fpsm-empty">Nothing here</div>'}</div>`;
    }
    this.el.innerHTML = `<div class="fpsm-box">${body}<div class="fpsm-foot">Click to choose · Tab or Esc closes</div></div>`;
  }
}
