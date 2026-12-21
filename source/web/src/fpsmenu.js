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
    // Search (the owner, 2026-12-21: "add a search in the menu so i can search whatever im looking at in long lists"):
    // a box over the list; typing anywhere while the menu is up goes into it. Every word typed must be in the item's
    // name or its line; Enter takes the first found, Esc clears it (then closes as before).
    this.q = ''; this.qFor = null;
    this.el.innerHTML = '<div class="fpsm-box"><div class="fpsm-body"></div><label class="fpsm-search" hidden><input class="fpsm-q" type="search" placeholder="Search this list (type)" autocomplete="off" spellcheck="false"></label><div class="fpsm-list"></div><div class="fpsm-foot">Click to choose · type to search · Tab or Esc closes</div></div>';
    this.body = this.el.querySelector('.fpsm-body'); this.list = this.el.querySelector('.fpsm-list');
    this.search = this.el.querySelector('.fpsm-search'); this.input = this.el.querySelector('.fpsm-q');
    this.input.addEventListener('input', () => { this.q = this.input.value; this.stamp = ''; this.draw(); });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.q) { e.preventDefault(); e.stopPropagation(); this.setQ(''); return; }
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); this.list.querySelector('[data-i]')?.click(); return; }
      if (e.key === 'Tab' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.input.blur(); this.onClose?.(); return; }   // the menu's own close
      e.stopPropagation();   // letters are the search's, not WASD's
    });
    window.addEventListener('keydown', (e) => {
      if (this.el.hidden || this.search.hidden || document.activeElement === this.input || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length === 1 && e.key !== ' ') { e.stopPropagation(); this.input.focus(); }
      else if (e.key === 'Backspace' && this.q) { e.stopPropagation(); this.input.focus(); }
    }, true);
  }

  setQ(q) { this.q = q; this.input.value = q; this.stamp = ''; this.draw(); }

  get open() { return !this.el.hidden; }
  show(on) { this.el.hidden = !on; this.stamp = ''; if (!on) { this.input.blur(); this.setQ(''); } if (on) this.draw(); }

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
    // A different page (another menu opened): its own search, empty.
    const page = pj ? `pj:${pj.title}` : `m:${m?.title || ''}:${(m?.items || [])[0]?.label || ''}`;
    if (this.qFor !== page) { this.qFor = page; if (this.q) { this.q = ''; this.input.value = ''; } }
    if (JSON.stringify([stamp, this.q]) === this.stamp) return;
    this.stamp = JSON.stringify([stamp, this.q]);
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
      const words = this.q.toLowerCase().split(/\s+/).filter(Boolean);
      const all = m.items || [], shown = words.length ? all.filter((a) => { const t = `${a.label || ''} ${a.caption || ''}`.toLowerCase(); return words.every((w) => t.includes(w)); }) : all;
      this.search.hidden = all.length < 7;
      const tiles = shown.map((a) => {
        const img = this.src(a.image);
        return `<button class="fpsm-tile${a.on ? ' on' : ''}" data-i="${act(a.fn)}">${img ? `<img src="${esc(img)}" alt="">` : ''}<span class="fpsm-label">${esc(a.label)}</span>${a.caption ? `<span class="fpsm-cap">${esc(a.caption)}</span>` : ''}${a.badge ? `<span class="fpsm-badge">${esc(a.badge)}</span>` : ''}</button>`;
      }).join('');
      this.body.innerHTML = head;
      this.list.innerHTML = `<div class="fpsm-grid">${tiles || `<div class="fpsm-empty">${words.length ? `Nothing matches "${esc(this.q)}"` : 'Nothing here'}</div>`}</div>${words.length ? `<div class="fpsm-found">${shown.length} of ${all.length}</div>` : ''}`;
      return;
    }
    this.search.hidden = true;
    this.body.innerHTML = body; this.list.innerHTML = '';
  }
}
