// Playing on a phone (the owner, 2026-12-23: "Start the mobile game mode now too, where people can play using their
// phone. Drive, shoot, move etc"): FPS mode's own actions by touch. The left thumb's stick walks (pushed to its rim it
// runs) and in a vehicle drives (up: go, down: brake then reverse, sideways: steer); the right thumb's stick looks round
// (in a vehicle too: the held gun aims where he looks), each stick put down where the thumb lands on its side; buttons on the right fire (held), aim, jump, use
// (get in or out, pick up), reload, crouch, the next weapon, a grenade, the menu, the view, the next seat. The page is
// played sideways, full screen. Each touch is the page's own: none becomes a mouse click.
// The layout (the owner, 2026-12-23: "the mobile ui is total slop, clean it up"): FIRE in the right thumb's corner,
// the four used most on a ring round it (AIM, reload, USE, JUMP), four more on a ring behind (DUCK, NADE, SEAT, GUN),
// each ring's buttons spaced so none touch; MENU, VIEW and full screen as small pills in the top right corner.
// Placed by angle round FIRE's middle (0: to its left, 90: above), in vmin from the screen's bottom right.
const FIRE_AT = [15, 15], FIRE_S = 20;
const RING = [
  // [id, label, the Fps action (a key's) or 'fire' / 'aim', angle, radius, size]
  ['aim', 'AIM', 'aim', 2, 26, 12],
  ['reload', 'R', 'reload', 32, 26, 11],
  ['use', 'USE', 'use', 61, 26, 11],
  ['jump', 'JUMP', 'jump', 92, 26, 12],
  ['crouch', 'DUCK', 'crouchToggle', 8, 43, 10],
  ['grenade', 'NADE', 'grenade', 32, 43, 10],
  ['seat', 'SEAT', 'seat', 56, 43, 10],
  ['weapon', 'GUN', 'nextWeapon', 80, 43, 10],
];
const BTN = [['fire', 'FIRE', 'fire', FIRE_AT[0] - FIRE_S / 2, FIRE_AT[1] - FIRE_S / 2, FIRE_S],
  ...RING.map(([id, label, act, deg, r, sz]) => { const a = (deg * Math.PI) / 180;
    return [id, label, act, +(FIRE_AT[0] + Math.cos(a) * r - sz / 2).toFixed(1), +(FIRE_AT[1] + Math.sin(a) * r - sz / 2).toFixed(1), sz]; })];
// The pills along the top right: [id, label, action].
const TOP = [['menu', 'MENU', 'watch'], ['view', 'VIEW', 'view']];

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
    el.innerHTML = `<div class="tp-move"></div><div class="tp-look"></div><div class="tp-stick"><i></i></div><div class="tp-stick tp-lookstick"><i></i></div>
${BTN.map(([id, label, , r, b, s]) => `<button type="button" class="tp-btn tp-${id}" data-id="${id}" style="right:${r}vmin;bottom:${b}vmin;width:${s}vmin;height:${s}vmin">${label}</button>`).join('')}
<div class="tp-top">${TOP.map(([id, label]) => `<button type="button" class="tp-pill tp-${id}" data-id="${id}">${label}</button>`).join('')}<button type="button" class="tp-pill tp-full" aria-label="full screen">⛶</button></div>`;
    document.body.append(el);
    this.el = el;
    const style = document.createElement('style');
    style.textContent = `#touch-play{position:fixed;inset:0;z-index:2147483646;touch-action:none;user-select:none;-webkit-user-select:none;font-family:system-ui,sans-serif}
#touch-play .tp-move{position:absolute;left:0;top:14%;width:42%;height:86%}
#touch-play .tp-look{position:absolute;right:0;top:14%;width:58%;height:86%}
#touch-play .tp-stick{position:absolute;left:7vmin;bottom:7vmin;width:32vmin;height:32vmin;border-radius:50%;background:rgba(255,255,255,.06);border:1.5px solid rgba(255,255,255,.22);pointer-events:none;opacity:.6;transition:opacity .2s}
#touch-play .tp-stick i{position:absolute;left:50%;top:50%;width:13vmin;height:13vmin;margin:-6.5vmin 0 0 -6.5vmin;border-radius:50%;background:rgba(255,255,255,.3);box-shadow:0 1px 4px rgba(0,0,0,.3)}
#touch-play .tp-stick.live{opacity:1;transition:none}
#touch-play .tp-lookstick{width:26vmin;height:26vmin;opacity:0}
#touch-play .tp-lookstick i{width:10vmin;height:10vmin;margin:-5vmin 0 0 -5vmin}
#touch-play .tp-btn{position:absolute;box-sizing:border-box;border-radius:50%;border:1.5px solid rgba(255,255,255,.35);background:rgba(15,20,28,.42);color:rgba(255,255,255,.92);font-weight:700;font-size:2.4vmin;letter-spacing:.04em;padding:0;line-height:1;display:flex;align-items:center;justify-content:center;overflow:hidden;white-space:nowrap;-webkit-backdrop-filter:blur(2px);backdrop-filter:blur(2px);transition:transform .08s,background .08s}
#touch-play .tp-btn.on{background:rgba(56,189,248,.5);transform:scale(.94)}
#touch-play .tp-fire{background:rgba(220,38,38,.55);border-color:rgba(255,255,255,.5);font-size:3.2vmin}
#touch-play .tp-fire.on{background:rgba(248,113,113,.7)}
#touch-play .tp-jump,#touch-play .tp-btn.tp-aim{font-size:2.5vmin}
#touch-play .tp-crouch,#touch-play .tp-grenade,#touch-play .tp-seat,#touch-play .tp-weapon{font-size:2vmin;opacity:.85}
#touch-play .tp-top{position:absolute;top:2.5vmin;right:3vmin;display:flex;gap:2vmin}
#touch-play .tp-pill{height:8vmin;min-width:13vmin;padding:0 3vmin;border-radius:4vmin;box-sizing:border-box;border:1px solid rgba(255,255,255,.3);background:rgba(15,20,28,.5);color:#fff;font-weight:700;font-size:2.3vmin;letter-spacing:.05em;line-height:1}
#touch-play .tp-pill.on{background:rgba(56,189,248,.5)}
#touch-play .tp-full{min-width:8vmin;padding:0;font-size:3.6vmin}
#touch-play.menu-open{pointer-events:none;opacity:.15}
#fps-hud.fps-touch .fps-help{display:none}
#fps-hud.fps-touch .fps-rate{display:none}
#fps-hud.fps-touch .fps-prompt.drive{display:none}
#fps-hud.fps-touch .fps-radar{left:2.5vmin;top:2.5vmin;width:24vmin;height:24vmin}
#fps-hud.fps-touch .fps-health{left:29vmin;bottom:auto;top:2.5vmin;transform:scale(.7);transform-origin:left top}
#fps-hud.fps-touch .fps-veh{top:11.5vmin}
#fps-hud.fps-touch .fps-speed{left:29vmin;bottom:auto;top:21vmin;transform:scale(.7);transform-origin:left top}
#fps-hud.fps-touch .fps-ammo{right:3vmin;bottom:auto;top:13vmin;transform:scale(.75);transform-origin:right top}`;
    document.head.append(style);
    // Two sticks, each where his thumb lands on its side (the owner, 2026-12-23: "a joystick like control for both
    // hands"): the left walks (analog: a little push, a slow walk; to the rim, a run); the right looks two ways at once:
    // the thumb's own small moves turn the view by as much (fine aim), and held out past a third of its reach it keeps
    // turning, faster the further out (to turn round without lifting the thumb).
    const [stick, aim] = el.querySelectorAll('.tp-stick'), move = el.querySelector('.tp-move'), look = el.querySelector('.tp-look');
    this.sticks = { stick, aim };
    const place = (node, t) => { const r = node.offsetWidth / 2, W = innerWidth, H = innerHeight; const x = Math.min(W - r, Math.max(r, t.clientX)), y = Math.min(H - r, Math.max(r, t.clientY)); Object.assign(node.style, { left: `${x - r}px`, top: `${y - r}px`, right: 'auto', bottom: 'auto' }); node.classList.add('live'); return { cx: x, cy: y, r }; };
    move.addEventListener('touchstart', (e) => { e.preventDefault(); const t = e.changedTouches[0]; if (this.stick) return; this.stick = { id: t.identifier, ...place(stick, t) }; this.moveStick(t); }, { passive: false });
    look.addEventListener('touchstart', (e) => { e.preventDefault(); const t = e.changedTouches[0]; if (this.lookT) return; this.lookT = { id: t.identifier, x: t.clientX, y: t.clientY, ox: 0, oy: 0, ...place(aim, t) }; }, { passive: false });
    el.addEventListener('touchmove', (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        if (this.stick && t.identifier === this.stick.id) this.moveStick(t);
        else if (this.lookT && t.identifier === this.lookT.id) {
          const dx = t.clientX - this.lookT.x, dy = t.clientY - this.lookT.y;
          const L = this.lookT; L.x = t.clientX; L.y = t.clientY;
          // A phone's pixels are small: a thumb across half the screen turns him about half way round.
          this.fps.look(dx * 1.6 * this.lookSpeed, dy * 1.6 * this.lookSpeed); this.count.looks++;
          // Its stick: the thumb's place from its middle; dragged past its rim, the stick comes along.
          let ox = t.clientX - L.cx, oy = t.clientY - L.cy; const m = Math.hypot(ox, oy);
          if (m > L.r) { L.cx += (ox / m) * (m - L.r); L.cy += (oy / m) * (m - L.r); ox = (ox / m) * L.r; oy = (oy / m) * L.r; Object.assign(this.sticks.aim.style, { left: `${L.cx - L.r}px`, top: `${L.cy - L.r}px` }); }
          L.ox = ox / L.r; L.oy = oy / L.r;
          this.sticks.aim.querySelector('i').style.transform = `translate(${ox * 0.6}px, ${oy * 0.6}px)`;
        }
      }
    }, { passive: false });
    const end = (e) => {
      for (const t of e.changedTouches) {
        if (this.stick && t.identifier === this.stick.id) { this.stick = null; this.setMove(0, 0); this.rest(this.sticks.stick); }
        if (this.lookT && t.identifier === this.lookT.id) { this.lookT = null; this.rest(this.sticks.aim); }
      }
    };
    el.addEventListener('touchend', end); el.addEventListener('touchcancel', end);
    for (const b of el.querySelectorAll('.tp-btn, .tp-pill[data-id]')) {
      const id = b.dataset.id, def = BTN.find((x) => x[0] === id) || TOP.find((x) => x[0] === id);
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

  // A stick let go: back to its place, its knob to its middle.
  rest(node) { node.classList.remove('live'); Object.assign(node.style, { left: '', top: '', right: '', bottom: '' }); node.querySelector('i').style.transform = ''; }

  moveStick(t) {
    const S = this.stick, r = S.r;
    let x = (t.clientX - S.cx) / r, y = (t.clientY - S.cy) / r;
    const m = Math.hypot(x, y); if (m > 1) { x /= m; y /= m; }
    this.sticks.stick.querySelector('i').style.transform = `translate(${x * r * 0.6}px, ${y * r * 0.6}px)`;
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
    // And as itself: how far it is pushed is how fast he walks, or how hard the throttle and the steering go.
    this.axes = Math.hypot(x, y) > 0.12 ? [x, y] : null;
  }

  press(a, down) {
    const f = this.fps;
    if (a === 'fire') { f.button(0, down); if (down) this.count.fires++; return; }
    if (a === 'aim') { f.button(2, down); return; }
    // Held keys (jump on a craft: up while held) go in as the key itself; the rest are one press. On a motorcycle or a
    // quad DUCK is held (his weight forward), not a toggle.
    if (a === 'crouchToggle' && this.h.riding?.() && f.h.ride?.rider?.()) a = 'crouch';
    const code = f.map[a];
    if (down) {
      this.count.taps++;
      if (a === 'nextWeapon') { this.nextWeapon(); return; }
      if (code) f.keys.add(code);
      if (a !== 'crouch') f.key(a);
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
    const now = performance.now(), dt = Math.min(0.1, ((now - (this.lastStep || now)) / 1000)); this.lastStep = now;
    // The look stick held out: a steady turn, from nothing at a third of its reach to 240 degrees a second at its rim
    // (sideways; up and down at half that). One look() unit is about an eighth of a degree.
    const L = this.lookT;
    if (L && dt > 0) {
      const m = Math.hypot(L.ox, L.oy);
      if (m > 0.35) { const k = ((m - 0.35) / 0.65) ** 2 * this.lookSpeed / m; this.fps.look(L.ox * k * 1920 * dt, L.oy * k * 960 * dt); this.turned = (this.turned || 0) + 1; }
    }
    const open = !!this.fps.flat?.open;
    if (open !== this.menuOpen) { this.menuOpen = open; this.el.classList.toggle('menu-open', open); }
  }

  snapshot() { return { stick: this.stickAt || [0, 0], aim: this.lookT ? [+this.lookT.ox.toFixed(2), +this.lookT.oy.toFixed(2)] : null, turned: this.turned || 0, held: [...this.held], ...this.count, menu: !!this.menuOpen }; }
}
