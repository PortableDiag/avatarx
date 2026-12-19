// Play on the screen, first person, with keyboard and mouse (the owner, 2026-12-18: "some people don't have VR yet, or
// like me get nausea from too much VR, but I still need to test and play"). Not a second game: the page's own VR,
// with a headset emulator (IWER, /assets/iwer.js) standing in for the headset and both hands. The mouse turns the
// head, WASD pushes the walk stick, the buttons press the hands' own buttons, so everything VR does (guns, scopes,
// grenades, the watch, vehicles, the enemies) works the same, drawn on the screen as one flat view.
import * as THREE from 'three';

const KEY = 'avatarx.fps';
export const fpsWanted = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };
export function setFps(on) {
  try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* private mode */ }
  location.reload();
}

// The emulator, installed in place of the browser's WebXR before the page asks for a session.
export async function installFps() {
  if (!window.IWER) {
    await new Promise((ok, no) => {
      const s = document.createElement('script');
      s.src = '/assets/iwer.js';
      s.onload = ok;
      s.onerror = () => no(new Error('the first-person module did not load'));
      document.head.append(s);
    });
  }
  const d = new window.IWER.XRDevice(window.IWER.metaQuest3);
  d.installRuntime({ forceInstall: true });
  d.stereoEnabled = false;
  d.fovy = THREE.MathUtils.degToRad(70);
  d.position.set(0, STAND, 0);
  return d;
}

const STAND = 1.6, CROUCH = 1.05;
const HIP = new THREE.Vector3(0.21, -0.27, -0.4);       // the gun hand at rest: low right, held out
const LEFT_DOWN = new THREE.Vector3(-0.22, -0.5, -0.15);
const LEFT_WATCH = new THREE.Vector3(-0.06, -0.11, -0.36); // the watch wrist raised before the face, mid-view
const TYPING = (t) => t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

export class Fps {
  // h: { device, canvas, sight() -> null | { at: world Vector3, gun: bool } for what the right hand holds,
  //      camera() -> the XR camera (world), toggleWatch(), note(kind, text), leave() }
  constructor(h) {
    this.h = h;
    this.d = h.device;
    this.yaw = 0; this.pitch = 0;
    this.keys = new Set();
    this.grip = false; this.ads = 0; this.adsHeld = false;
    this.menu = false; this.aimX = 0; this.aimY = 0;  // with the watch up the mouse moves the pointing hand, not the head
    this.crouch = false; this.throwT = -1; this.wheelT = 0; this.wheelY = 0;
    this.adsFix = new THREE.Vector3();
    // First or third person (V): third draws the view from behind his own body (the page's chase draw); aiming and
    // the watch come back to his eyes while they last.
    try { this.third = localStorage.getItem('avatarx.fps.view') === 'third'; } catch { this.third = false; }
    this.count = { shots: 0, grabs: 0, throws: 0, looks: 0 };
    this.hud();
    this.bind();
  }

  hud() {
    const el = document.createElement('div');
    el.id = 'fps-hud';
    el.innerHTML = `<div class="fps-cross"></div>
<div class="fps-help"><b>FPS mode</b> · click the view to play, Esc frees the mouse<br>
WASD walk · mouse look · click fire / use · right-click aim · E grab / drop · F throw · R reload · Q park in the air ·
X fire mode · wheel zoom / scroll · Tab watch · C crouch · V first / third person · H hide this
<button type="button" id="fps-view">Third person</button>
<button type="button" id="fps-leave">Leave FPS</button></div>
<div class="fps-toast" hidden></div>`;
    document.body.append(el);
    this.el = el;
    el.querySelector('#fps-leave').addEventListener('click', () => this.h.leave?.());
    el.querySelector('#fps-view').addEventListener('click', () => this.setThird(!this.third));
    this.setThird(this.third, true);
    // The keys in full for a while, then a line that says where they are (H shows them again).
    setTimeout(() => { if (!this.helpShown) this.help(false); }, 20000);
  }

  bind() {
    const c = this.h.canvas;
    const onView = (e) => e.target === c || e.target?.tagName === 'CANVAS';
    addEventListener('mousedown', (e) => {
      if (!onView(e) && !document.pointerLockElement) return;
      if (!document.pointerLockElement) { try { const p = c.requestPointerLock?.(); p?.catch?.(() => {}); } catch { /* not allowed here */ } }
      e.preventDefault();
      this.button(e.button, true);
    });
    addEventListener('mouseup', (e) => this.button(e.button, false));
    addEventListener('contextmenu', (e) => { if (onView(e) || document.pointerLockElement) e.preventDefault(); });
    // Chrome reports the pointer's jump as it locks as one huge move: the first move after locking, and any single
    // move over 200 px, are not his hand.
    document.addEventListener('pointerlockchange', () => { this.fresh = true; });
    addEventListener('mousemove', (e) => {
      if (!document.pointerLockElement) return;
      if (this.fresh) { this.fresh = false; return; }
      if (Math.abs(e.movementX) > 200 || Math.abs(e.movementY) > 200) return;
      this.look(e.movementX, e.movementY);
    });
    addEventListener('wheel', (e) => { if (!document.pointerLockElement && !onView(e)) return; this.wheelY = Math.sign(e.deltaY); this.wheelT = 0.12; }, { passive: true });
    addEventListener('keydown', (e) => {
      if (TYPING(e.target)) return;
      const k = e.code;
      if (k === 'Tab') e.preventDefault();
      if (e.repeat) return;
      this.keys.add(k);
      this.key(k);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.button(0, false); this.button(2, false); });
  }

  // The mouse moved by (dx, dy) screen pixels.
  look(dx, dy) {
    const s = 0.0022;
    if (this.menu) {
      this.aimX = THREE.MathUtils.clamp(this.aimX - dx * s, -0.9, 0.9);
      this.aimY = THREE.MathUtils.clamp(this.aimY - dy * s, -0.8, 0.8);
      return;
    }
    this.yaw -= dx * s;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * s, -1.45, 1.45);
    this.count.looks++;
  }

  button(b, down) {
    const r = this.d.controllers.right;
    if (b === 0) { r.updateButtonValue('trigger', down ? 1 : 0); if (down) this.count.shots++; }
    if (b === 2) this.adsHeld = down;
  }

  // A press: the hands' own buttons, a moment down.
  tap(hand, name) {
    const c = this.d.controllers[hand];
    c.updateButtonValue(name, 1);
    setTimeout(() => c.updateButtonValue(name, 0), 120);
  }

  key(k) {
    const r = this.d.controllers.right;
    if (k === 'KeyE') { this.grip = !this.grip; r.updateButtonValue('squeeze', this.grip ? 1 : 0); if (this.grip) this.count.grabs++; }
    else if (k === 'KeyF') { if (this.grip && this.throwT < 0) { this.throwT = 0; this.count.throws++; } }
    else if (k === 'KeyR') this.tap('right', 'b-button');
    else if (k === 'KeyQ') { this.tap('right', 'a-button'); if (this.grip) { this.grip = false; setTimeout(() => r.updateButtonValue('squeeze', 0), 150); } }
    else if (k === 'KeyX') this.tap('right', 'thumbstick');
    else if (k === 'KeyC') this.crouch = !this.crouch;
    else if (k === 'KeyV') this.setThird(!this.third);
    else if (k === 'KeyH') { this.helpShown = true; this.help(this.el.classList.contains('fps-short')); }
    else if (k === 'Tab') {
      this.menu = !this.menu;
      this.aimX = 0; this.aimY = 0;
      this.h.toggleWatch?.(this.menu);
    }
  }

  help(full) { this.el.classList.toggle('fps-short', !full); }

  // Third person needs his own body to show: without one chosen it says so and stays in first person.
  setThird(on, quiet = false) {
    if (on && !this.h.hasBody?.()) {
      this.third = false;
      if (!quiet) this.toast('Third person needs your own avatar. Choose one on the watch: Me › My body (Tab, then point and click). Staying in first person.');
    } else this.third = !!on;
    try { localStorage.setItem('avatarx.fps.view', this.third ? 'third' : 'first'); } catch { /* private mode */ }
    const b = this.el.querySelector('#fps-view');
    if (b) b.textContent = this.third ? 'First person' : 'Third person';
    if (!quiet) this.h.note?.('fps', `view: ${this.third ? 'third' : 'first'} person`);
  }

  toast(text) {
    const t = this.el.querySelector('.fps-toast');
    t.textContent = text; t.hidden = false;
    clearTimeout(this.toastT);
    this.toastT = setTimeout(() => { t.hidden = true; }, 6000);
    this.toasts = (this.toasts || 0) + 1;
  }

  // The view drawn from behind him now (third person, not aiming, the watch down).
  chase() { return this.third && this.ads < 0.3 && !this.menu; }

  // Every frame, before the page reads the hands: the head, the hands and the sticks.
  step(dt) {
    dt = Math.min(dt || 0.016, 0.05);
    const d = this.d;
    // The head.
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
    const y = this.crouch ? CROUCH : STAND;
    const hy = d.position.y + (y - d.position.y) * Math.min(1, dt * 10);
    d.position.set(d.position.x, hy, d.position.z);
    d.quaternion.set(q.x, q.y, q.z, q.w);
    const head = new THREE.Vector3(d.position.x, hy, d.position.z);
    // The walk stick (left) by WASD; the right stick by the wheel (zoom, a list's pages).
    const ks = this.keys;
    const mx = (ks.has('KeyD') ? 1 : 0) - (ks.has('KeyA') ? 1 : 0), my = (ks.has('KeyS') ? 1 : 0) - (ks.has('KeyW') ? 1 : 0);
    d.controllers.left.updateAxes('thumbstick', mx, my);
    this.wheelT -= dt;
    d.controllers.right.updateAxes('thumbstick', 0, this.wheelT > 0 ? this.wheelY : 0);
    // The right hand: at the hip, or raised to the eye (right-click) with what it holds on his line of sight; with the
    // watch up, pointed by the mouse.
    this.ads += ((this.adsHeld && !this.menu ? 1 : 0) - this.ads) * Math.min(1, dt * 12);
    // With the watch up the hand comes back to the chest: from out at the hip its line started past the menu.
    const off = (this.menu ? new THREE.Vector3(0.1, -0.16, -0.05) : HIP.clone()).lerp(new THREE.Vector3(0, -0.08, -0.3), this.ads);
    if (this.ads > 0.5) {
      // Nudge the hand till the sight is on the line of his eye (each gun's sight sits its own way above the grip).
      const s = this.h.sight?.(), cam = this.h.camera?.();
      if (s && cam) {
        const inv = new THREE.Matrix4().copy(cam.matrixWorld).invert();
        const local = s.at.clone().applyMatrix4(inv);   // the sight in the head's own frame
        const want = new THREE.Vector3(0, 0, s.gun ? -0.16 : -0.04);
        const scale = cam.getWorldScale(new THREE.Vector3()).x || 1;
        this.adsFix.addScaledVector(want.sub(local).divideScalar(scale), Math.min(1, dt * 8));
        this.adsFix.clampLength(0, 0.3);
      }
    } else this.adsFix.multiplyScalar(Math.max(0, 1 - dt * 10));
    off.addScaledVector(this.adsFix, this.ads);
    // A throw: the hand back, then out and up ahead, let go at the top of the swing.
    if (this.throwT >= 0) {
      this.throwT += dt;
      const t = this.throwT;
      if (t < 0.12) off.lerp(new THREE.Vector3(0.22, 0.05, 0.05), t / 0.12);
      else if (t < 0.24) off.copy(new THREE.Vector3(0.22, 0.05, 0.05)).lerp(new THREE.Vector3(0.12, 0.25, -0.65), (t - 0.12) / 0.12);
      else {
        off.set(0.12, 0.25, -0.65);
        if (this.grip) { this.grip = false; d.controllers.right.updateButtonValue('squeeze', 0); }
        if (t > 0.45) this.throwT = -1;
      }
    }
    const rp = head.clone().add(off.applyQuaternion(q));
    const dir = this.menu ? new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(this.aimY, this.aimX, 0, 'YXZ')).applyQuaternion(q) : new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    // The hand points at what the middle of the view is on (what the eye's line meets, else 25 m out), so the shot
    // lands under the cross, near as well as far: from the hip a fixed 25 m missed an enemy a metre off.
    if (!this.menu) { this.aimAge = (this.aimAge || 0) + 1; if (this.aimAge >= 3) { this.aimAge = 0; this.aimD = this.h.aimDist?.() ?? 25; } }
    const at = this.menu ? rp.clone().addScaledVector(dir, 3) : head.clone().addScaledVector(dir, THREE.MathUtils.clamp(this.aimD ?? 25, 0.8, 400));
    const rq = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(rp, at, new THREE.Vector3(0, 1, 0).applyQuaternion(q)));
    d.controllers.right.position.set(rp.x, rp.y, rp.z);
    d.controllers.right.quaternion.set(rq.x, rq.y, rq.z, rq.w);
    // The left hand: down out of sight, or the watch raised before the face, its face turned up to him.
    const lo = (this.menu ? LEFT_WATCH : LEFT_DOWN).clone().applyQuaternion(q);
    const lp = head.clone().add(lo);
    const lq = q.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(this.menu ? 0.9 : 0, this.menu ? -1.2 : 0, this.menu ? 1.4 : 0, 'YXZ')));
    d.controllers.left.position.set(lp.x, lp.y, lp.z);
    d.controllers.left.quaternion.set(lq.x, lq.y, lq.z, lq.w);
    this.el.querySelector('.fps-cross').hidden = this.menu || this.ads > 0.5;
    // The hands' laser lines: the cross is the aim; the pointing hand's line shows only with the watch up.
    this.h.rays?.(this.menu);
    // The emulator's view is laid over the whole page when it starts: the help and the cross go back on top of it.
    if (this.el.nextElementSibling || this.el.parentNode !== document.body) document.body.append(this.el);
  }

  snapshot() {
    return { ...this.count, third: this.third, chase: this.chase(), toasts: this.toasts || 0, yaw: +this.yaw.toFixed(3), pitch: +this.pitch.toFixed(3), grip: this.grip, ads: +this.ads.toFixed(2), menu: this.menu, crouch: this.crouch, locked: !!document.pointerLockElement };
  }
}
