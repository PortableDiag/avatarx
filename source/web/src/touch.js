// Playing on a phone (the owner, 2026-12-23: "Start the mobile game mode now too, where people can play using their
// phone. Drive, shoot, move etc"): FPS mode's own actions by touch. The left thumb's stick walks (pushed to its rim it
// runs) and in a vehicle drives (up: go, down: brake then reverse, sideways: steer); a drag anywhere on the right half
// looks round (in a vehicle too: the held gun aims where he looks); buttons on the right fire (held), aim, jump, use
// (get in or out, pick up), reload, crouch, the next weapon, a grenade, the menu, the view, the next seat. The page is
// played sideways, full screen. Each touch is the page's own: none becomes a mouse click.
const BTN = [
  // [id, label, the Fps action (a key's) or 'fire' / 'aim', where: right, bottom in vmin]
  ['fire', 'FIRE', 'fire', 6, 8, 20],
  ['aim', 'AIM', 'aim', 28, 6, 13],
  ['jump', 'JUMP', 'jump', 6, 30, 13],
  ['use', 'USE', 'use', 22, 22, 12],
  ['reload', 'R', 'reload', 40, 5, 10],
  ['crouch', 'DUCK', 'crouchToggle', 21, 37, 10],
  ['weapon', 'GUN', 'nextWeapon', 6, 46, 11],
  ['grenade', 'NADE', 'grenade', 34, 19, 10],
  ['seat', 'SEAT', 'seat', 35, 33, 10],
  ['view', 'VIEW', 'view', 4, 64, 9],
  ['menu', 'MENU', 'watch', 16, 64, 9],
];

export function isTouchOnly() {
  try { return matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches; } catch { return false; }
}

export class TouchPlay {
  // fps: the Fps (fps.js); h: { riding() -> bool, slots() -> [n...] the hotbar's kinds, note(kind, text) }
  constructor(fps, h = {}) {
    this.fps = fps; this.h = h; this.stick = null; this.lookT = null; this.held = new Set(); this.count = { looks: 0, taps: 0, fires: 0 };
    this.lookSpeed = +(localStorage.getItem('avatarx.touch.look') || 1);
    this.build();
    fps.el.classList.add('fps-touch');
    // His thumbs, not the mouse: no pointer lock to ask for, and the help box's keys are no use to him.
    fps.touch = this;
  }

  build() {
    const el = document.createElement('div');
    el.id = 'touch-play';
    el.innerHTML = `<div class="tp-look"></div><div class="tp-stick"><i></i></div>
${BTN.map(([id, label, , r, b, s]) => `<button type="button" class="tp-btn tp-${id}" data-id="${id}" style="right:${r}vmin;bottom:${b}vmin;width:${s}vmin;height:${s}vmin">${label}</button>`).join('')}
<button type="button" class="tp-full">⛶</button>`;
    document.body.append(el);
    this.el = el;
    const style = document.createElement('style');
    style.textContent = `#touch-play{position:fixed;inset:0;z-index:2147483646;touch-action:none;user-select:none;-webkit-user-select:none}
#touch-play .tp-look{position:absolute;right:0;top:0;width:58%;height:100%}
#touch-play .tp-stick{position:absolute;left:6vmin;bottom:6vmin;width:34vmin;height:34vmin;border-radius:50%;background:rgba(255,255,255,.08);border:2px solid rgba(255,255,255,.25)}
#touch-play .tp-stick i{position:absolute;left:50%;top:50%;width:14vmin;height:14vmin;margin:-7vmin 0 0 -7vmin;border-radius:50%;background:rgba(255,255,255,.35)}
#touch-play .tp-btn{position:absolute;border-radius:50%;border:2px solid rgba(255,255,255,.4);background:rgba(20,24,32,.45);color:#fff;font:700 2.6vmin system-ui,sans-serif;padding:0}
#touch-play .tp-btn.on{background:rgba(56,189,248,.55)}
#touch-play .tp-fire{background:rgba(185,28,28,.5);font-size:3.4vmin}
#touch-play .tp-full{position:absolute;top:2vmin;width:9vmin;height:9vmin;border-radius:2vmin;border:1px solid rgba(255,255,255,.35);background:rgba(20,24,32,.45);color:#fff;font-size:4vmin}
#touch-play.menu-open{pointer-events:none;opacity:.15}
#fps-hud.fps-touch .fps-help{display:none}
#fps-hud.fps-touch .fps-prompt.drive{display:none}
#fps-hud.fps-touch .fps-health{left:170px;bottom:auto;top:8px;transform:scale(.75);transform-origin:left top}
#fps-hud.fps-touch .fps-veh{top:44px}
#fps-hud.fps-touch .fps-speed{left:170px;bottom:auto;top:80px;transform:scale(.75);transform-origin:left top}
#fps-hud.fps-touch .fps-ammo{right:210px;bottom:auto;top:8px;transform:scale(.8);transform-origin:right top}
#touch-play .tp-full{left:50%;margin-left:-4.5vmin}`;
    document.head.append(style);
    const stick = el.querySelector('.tp-stick'), look = el.querySelector('.tp-look');
    // The stick: where his thumb is from its middle, -1..1 each way.
    stick.addEventListener('touchstart', (e) => { e.preventDefault(); const t = e.changedTouches[0]; this.stick = { id: t.identifier, box: stick.getBoundingClientRect() }; this.moveStick(t); }, { passive: false });
    look.addEventListener('touchstart', (e) => { e.preventDefault(); const t = e.changedTouches[0]; this.lookT = { id: t.identifier, x: t.clientX, y: t.clientY }; }, { passive: false });
    el.addEventListener('touchmove', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (this.stick && t.identifier === this.stick.id) this.moveStick(t);
        else if (this.lookT && t.identifier === this.lookT.id) {
          const dx = t.clientX - this.lookT.x, dy = t.clientY - this.lookT.y;
          this.lookT.x = t.clientX; this.lookT.y = t.clientY;
          // A phone's pixels are small: a thumb across half the screen turns him about half way round.
          this.fps.look(dx * 1.6 * this.lookSpeed, dy * 1.6 * this.lookSpeed); this.count.looks++;
        }
      }
    }, { passive: false });
    const end = (e) => {
      for (const t of e.changedTouches) {
        if (this.stick && t.identifier === this.stick.id) { this.stick = null; this.setMove(0, 0); }
        if (this.lookT && t.identifier === this.lookT.id) this.lookT = null;
      }
    };
    el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
    for (const b of el.querySelectorAll('.tp-btn')) {
      const id = b.dataset.id, def = BTN.find((x) => x[0] === id);
      b.addEventListener('touchstart', (e) => { e.preventDefault(); e.stopPropagation(); b.classList.add('on'); this.press(def[2], true); }, { passive: false });
      const up = (e) => { e.preventDefault(); b.classList.remove('on'); this.press(def[2], false); };
      b.addEventListener('touchend', up); b.addEventListener('touchcancel', up);
    }
    el.querySelector('.tp-full').addEventListener('touchstart', (e) => { e.preventDefault(); this.sideways(); }, { passive: false });
    // Any first touch: full screen, sideways (the browser allows it only from a touch).
    el.addEventListener('touchstart', () => { if (!this.went) { this.went = true; this.sideways(); } }, { once: true });
  }

  async sideways() {
    try { if (!document.fullscreenElement) await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' }); } catch { /* not allowed */ }
    try { await screen.orientation?.lock?.('landscape'); } catch { /* the phone keeps its way */ }
  }

  moveStick(t) {
    const b = this.stick.box, r = b.width / 2;
    let x = (t.clientX - (b.left + r)) / r, y = (t.clientY - (b.top + r)) / r;
    const m = Math.hypot(x, y); if (m > 1) { x /= m; y /= m; }
    this.el.querySelector('.tp-stick i').style.transform = `translate(${x * r * 0.6}px, ${y * r * 0.6}px)`;
    this.setMove(x, y);
  }

  // The stick as the keys it stands for: a way held past a third of its push; pushed to the rim on foot, the run.
  setMove(x, y) {
    const f = this.fps, m = f.map, want = new Set();
    if (y < -0.33) want.add(m.forward); if (y > 0.33) want.add(m.back);
    if (x < -0.33) want.add(m.left); if (x > 0.33) want.add(m.right);
    if (Math.hypot(x, y) > 0.92 && y < -0.33 && !this.h.riding?.()) want.add(m.sprint);
    for (const k of [m.forward, m.back, m.left, m.right, m.sprint]) {
      if (want.has(k) && !this.held.has(k)) { f.keys.add(k); this.held.add(k); }
      if (!want.has(k) && this.held.has(k)) { f.keys.delete(k); this.held.delete(k); }
    }
    this.stickAt = [+x.toFixed(2), +y.toFixed(2)];
  }

  press(a, down) {
    const f = this.fps;
    if (a === 'fire') { f.button(0, down); if (down) this.count.fires++; return; }
    if (a === 'aim') { f.button(2, down); return; }
    // Held keys (jump on a craft: up while held) go in as the key itself; the rest are one press.
    const code = f.map[a];
    if (down) {
      this.count.taps++;
      if (a === 'nextWeapon') { this.nextWeapon(); return; }
      if (code) f.keys.add(code);
      f.key(a);
    } else if (code) f.keys.delete(code);
  }

  // GUN: the next kind of weapon he carries, after the one in his hand (1 to 9, round again); put away past the last.
  nextWeapon() {
    const kinds = (this.h.slots?.() || []).filter((n) => n >= 1).sort((a, b) => a - b);
    if (!kinds.length) { this.fps.toast?.('No weapons yet', 1200); return; }
    const now = this.fps.drawn?.slotN ?? this.last ?? 0, next = kinds.find((n) => n > now) ?? kinds[0];
    this.last = next;
    this.fps.slot(next);
  }

  // The menu up: the buttons step back so its own buttons take his taps.
  step() {
    const open = !!this.fps.flat?.open;
    if (open !== this.menuOpen) { this.menuOpen = open; this.el.classList.toggle('menu-open', open); }
  }

  snapshot() { return { stick: this.stickAt || [0, 0], held: [...this.held], ...this.count, menu: !!this.menuOpen }; }
}
