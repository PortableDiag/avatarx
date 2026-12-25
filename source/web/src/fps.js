// Play on the screen, first person, with keyboard and mouse (the owner, 2026-12-18: "some people don't have VR yet, or
// like me get nausea from too much VR, but I still need to test and play"). Not a second game: the page's own VR,
// with a headset emulator (IWER, /assets/iwer.js) standing in for the headset and both hands. The mouse turns the
// head, WASD pushes the walk stick, the buttons press the hands' own buttons, so everything VR does (guns, scopes,
// grenades, the watch, vehicles, the enemies) works the same, drawn on the screen as one flat view.
import * as THREE from 'three';
import { FpsMenu } from './fpsmenu.js';
import { healthColor } from './watch.js';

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
// The keys, each action's own and his to change (the owner, 2026-12-19: "we should allow key mapping/settings").
// Shift, Ctrl and Alt on the right count as the left ones.
export const ACTIONS = [
  ['forward', 'Walk ahead', 'KeyW'], ['back', 'Walk back', 'KeyS'], ['left', 'Step left', 'KeyA'], ['right', 'Step right', 'KeyD'],
  ['sprint', 'Run (hold)', 'ShiftLeft'], ['jump', 'Jump', 'Space'], ['crouch', 'Crouch (hold)', 'ControlLeft'], ['crouchToggle', 'Crouch (on / off)', 'KeyC'],
  ['use', 'Use / pick up / eat', 'KeyE'], ['drop', 'Drop', 'KeyQ'], ['throw', 'Throw', 'KeyT'], ['flashlight', 'Flashlight', 'KeyF'],
  ['reload', 'Reload', 'KeyR'], ['grenade', 'Grenade (again: next kind)', 'KeyG'], ['fireMode', 'Fire mode', 'KeyX'], ['park', 'Park in the air', 'KeyB'], ['turret', 'Turret: put down / take up', 'KeyY'],
  ['attack', 'Attack: start / stop', 'KeyP'], ['vmode', 'Vehicle: next mode (drive, fly, water)', 'KeyM'], ['stay', 'Agent: stay by my side on / off', 'KeyJ'], ['pilot', 'Vehicle: the agent drives / you drive', 'KeyL'], ['recover', 'Vehicle: reset upright (stuck, flipped)', 'KeyO'],
  ['photo', 'Photo of your view', 'F8'], ['record', 'Record your view (again: stop)', 'F9'], ['gunner', 'Vehicle: the agent on its gun / off it', 'KeyU'], ['passenger', 'Agent into / out of the vehicle', 'KeyN'], ['seat', 'Vehicle: next seat (not the driver\'s)', 'KeyZ'], ['hatch', 'Vehicle: windshield or saucer top down / up (else doors and hatches)', 'KeyI'], ['field', 'Saucer: force field on / off', 'Backquote'], ['watch', 'Menu', 'Tab'], ['view', 'First / third person', 'KeyV'], ['help', 'Show the keys', 'KeyH'], ['keys', 'Key settings', 'KeyK'],
  ...Array.from({ length: 9 }, (_, i) => [`slot${i + 1}`, `Weapons ${i + 1}`, `Digit${i + 1}`]),
  ['slot0', '0: Tools', 'Digit0'],
];
const MAP_KEY = 'avatarx.fps.keys';
const SAME = { ShiftRight: 'ShiftLeft', ControlRight: 'ControlLeft', AltRight: 'AltLeft', MetaRight: 'MetaLeft' };
export function keyMap() {
  let mine = {};
  try { mine = JSON.parse(localStorage.getItem(MAP_KEY) || '{}') || {}; } catch { /* defaults */ }
  return Object.fromEntries(ACTIONS.map(([id, , k]) => [id, typeof mine[id] === 'string' ? mine[id] : k]));
}
const keyName = (c) => (c || '-').replace(/^Key/, '').replace(/^Digit/, '').replace(/Left$/, '').replace(/^Arrow/, '↑ ').replace('Space', 'Space').replace(/^Backquote$/, '`');
// Stamina (the owner: "a stamina bar that rebuilds, should be generous to start"): a sprint of about 14 s, back in
// about 4 s once he stops; run dry, it waits for a fifth before he can run again.
const STAMINA = { max: 100, drain: 7, back: 25, wait: 0.5, again: 20 };
const WALK_PACE = 1, RUN_PACE = 3.3, CROUCH_PACE = 0.5;
// A jump: up and down in 0.65 s, half a metre (his eyes; the walk keeps his feet on the ground under him).
const JUMP_V = 3.2, G = 9.8;
const HIP = new THREE.Vector3(0.21, -0.27, -0.4);       // the gun hand at rest: low right, held out
const LEFT_DOWN = new THREE.Vector3(-0.22, -0.5, -0.15);
const LEFT_WATCH = new THREE.Vector3(-0.06, -0.11, -0.36); // the watch wrist raised before the face, mid-view
const TYPING = (t) => t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

// A kick's shape over its time (0 to 1): up fast (the first 15%), then back down easing out.
const kickCurve = (x) => (x < 0.15 ? x / 0.15 : (1 - (x - 0.15) / 0.85) ** 2);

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
    this.crouch = false; this.throwT = -1; this.swingT = -1; this.wheelT = 0; this.wheelY = 0;
    this.adsFix = new THREE.Vector3();
    // First or third person (V): third draws the view from behind his own body (the page's chase draw); aiming and
    // the watch come back to his eyes while they last.
    try { this.third = localStorage.getItem('avatarx.fps.view') === 'third'; } catch { this.third = false; }
    this.count = { shots: 0, grabs: 0, throws: 0, looks: 0, jumps: 0, slots: 0, grenades: 0, eaten: 0 };
    this.map = keyMap();
    this.stamina = STAMINA.max; this.restT = 0; this.winded = false; this.running = false;
    this.jumpY = 0; this.jumpV = 0; this.crouchHeld = false; this.light = false;
    this.hud();
    this.bind();
  }

  hud() {
    const el = document.createElement('div');
    el.id = 'fps-hud';
    el.innerHTML = `<div class="fps-cross"></div>
<div class="fps-help"><b>FPS mode</b> · click the view to play, Esc frees the mouse<br><span class="fps-keys"></span>
<button type="button" id="fps-view">Third person</button>
<button type="button" id="fps-keyset">Keys</button>
<button type="button" id="fps-leave">Leave FPS</button></div>
<div class="fps-health"><b></b><i><u></u></i></div>
<div class="fps-health fps-veh" hidden><b></b><i><u></u></i></div>
<div class="fps-stamina"><i></i></div>
<div class="fps-ammo" hidden><b></b><span></span></div>
<div class="fps-speed" hidden><b>0</b><span>km/h</span><small></small></div>
<div class="fps-rate" aria-hidden="true"></div>
<div class="fps-prompt" hidden></div>
<div class="fps-wave" hidden><b></b><span></span><i><u></u></i></div>
<div class="fps-bar"></div>
<div class="fps-toast" hidden></div>
<div class="fps-keypage" hidden></div>`;
    document.body.append(el);
    this.el = el;
    el.querySelector('#fps-leave').addEventListener('click', () => this.h.leave?.());
    el.querySelector('#fps-view').addEventListener('click', () => this.setThird(!this.third));
    el.querySelector('#fps-keyset').addEventListener('click', () => this.keyPage(true));
    this.setThird(this.third, true);
    this.helpText();
    // Tab's menu: flat on the screen, the watch's own (its 3D self and the floating panel kept away meanwhile).
    this.flat = new FpsMenu(document.body, () => this.h.watchState?.() || null, () => this.openMenu(false));
    // The keys in full for a while, then a line that says where they are (H shows them again).
    setTimeout(() => { if (!this.helpShown) this.help(false); }, 20000);
  }

  helpText() {
    const m = this.map, k = (id) => `<kbd>${keyName(m[id])}</kbd>`;
    this.el.querySelector('.fps-keys').innerHTML = `${k('forward')}${k('left')}${k('back')}${k('right')} walk · ${k('sprint')} run · ${k('jump')} jump · ${k('crouch')} crouch (${k('crouchToggle')} stays down) · mouse look ·
click fire / use · right-click aim · <kbd>1</kbd>-<kbd>9</kbd> weapons, melee up to launchers (again: the next of that kind) · <kbd>0</kbd> tools · ${k('use')} use / pick up / eat · ${k('drop')} drop · ${k('throw')} throw ·
${k('flashlight')} flashlight · ${k('reload')} reload · ${k('grenade')} grenade (again: next kind) · ${k('fireMode')} fire mode · ${k('park')} park in the air · ${k('turret')} turret down / up (${k('use')} at one: man it) · ${k('attack')} attack start / stop · ${k('stay')} agent by your side on / off ·
wheel zoom · ${k('watch')} menu · ${k('view')} first / third person · ${k('keys')} keys · ${k('help')} hide this`;
  }

  // The key settings: each action and its key; click one, press the new key (Esc keeps the old one).
  keyPage(open) {
    const pg = this.el.querySelector('.fps-keypage');
    this.keysOpen = open;
    pg.hidden = !open;
    if (!open) { this.waiting = null; return; }
    if (document.pointerLockElement) document.exitPointerLock?.();
    const rows = ACTIONS.map(([id, label]) => `<button type="button" data-act="${id}"><span>${label}</span><kbd>${this.waiting === id ? 'press a key…' : keyName(this.map[id])}</kbd></button>`).join('');
    pg.innerHTML = `<b>Keys</b> <span>click one, then press its new key · Esc keeps it</span><div class="fps-keygrid">${rows}</div>
<button type="button" id="fps-keyreset">Back to the usual keys</button> <button type="button" id="fps-keyclose">Done</button>`;
    pg.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => { this.waiting = b.dataset.act; this.keyPage(true); }));
    pg.querySelector('#fps-keyreset').addEventListener('click', () => { try { localStorage.removeItem(MAP_KEY); } catch { /* */ } this.map = keyMap(); this.helpText(); this.keyPage(true); });
    pg.querySelector('#fps-keyclose').addEventListener('click', () => this.keyPage(false));
  }

  setKey(id, code) {
    // A key does one thing: the action that had it before gets the old key of this one.
    const was = this.map[id], other = Object.keys(this.map).find((a) => a !== id && this.map[a] === code);
    this.map[id] = code; if (other) this.map[other] = was;
    try { localStorage.setItem(MAP_KEY, JSON.stringify(this.map)); } catch { /* private mode */ }
    this.helpText();
    this.h.note?.('fps', `key ${id}: ${code}${other ? ` (${other} now ${was})` : ''}`);
  }

  // What a key code does now (null: nothing).
  act(code) { const c = SAME[code] || code; return Object.keys(this.map).find((a) => this.map[a] === c) || null; }
  held(id) { const c = this.map[id]; for (const k of this.keys) if ((SAME[k] || k) === c) return true; return false; }

  bind() {
    const c = this.h.canvas;
    const onView = (e) => e.target === c || e.target?.tagName === 'CANVAS';
    addEventListener('mousedown', (e) => {
      if (this.touch) return;   // a phone: its thumbs play (touch.js), no mouse to lock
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
      if (this.waiting) { e.preventDefault(); if (k !== 'Escape') this.setKey(this.waiting, SAME[k] || k); this.waiting = null; this.keyPage(true); return; }
      if (this.keysOpen) { if (k === 'Escape') this.keyPage(false); return; }
      // The menu up: Tab or Esc shuts it; nothing else plays.
      if (this.flat?.open) { if (k === 'Escape' || this.act(k) === 'watch') { e.preventDefault(); this.openMenu(false); } return; }
      // The browser's own keys left alone (Ctrl+W closes the tab), the game's taken: Tab, Space, Ctrl+key while playing.
      if (k === 'Tab' || (document.pointerLockElement && (k === 'Space' || e.ctrlKey))) e.preventDefault();
      if (e.repeat) return;
      this.keys.add(k);
      const a = this.act(k);
      if (a) this.key(a);
    });
    // Ctrl held to crouch, then W: Ctrl+W, the browser's "close the tab". While playing the page asks before it goes
    // (and in full screen the keyboard is the page's own, Ctrl+W included, where the browser allows it).
    addEventListener('beforeunload', (e) => { if (document.pointerLockElement || this.keys.size) { e.preventDefault(); e.returnValue = ''; } });
    document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement) navigator.keyboard?.lock?.().catch?.(() => {}); });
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
    // Driving: the click is the vehicle's own gun (none free: nothing; his hands are on the wheel).
    if (b === 0 && this.h.ride?.state?.()?.in && !this.h.ride.parked?.() && this.h.ride.fire?.(down)) return;
    // On a turret: the click is its trigger, the hand's own gun left alone.
    if (this.h.turret?.manned?.()) { if (b === 0) this.h.turret.fire(down); return; }
    // A melee weapon in hand: a click swings it (the owner: "no melee swing animation for the user").
    if (b === 0 && this.grip && this.h.holding?.()?.melee) { if (down && this.swingT < 0) { this.swingT = 0; this.count.swings = (this.count.swings || 0) + 1; } else if (down) this.swingNext = true; return; }
    if (b === 0) {
      r.updateButtonValue('trigger', down ? 1 : 0); if (down) this.count.shots++;
      // A grenade: the trigger pulls its pin; then it goes, the hand swung out, and what was held before comes back.
      if (down && this.drawn?.grenade && this.grip && this.throwT < 0) { setTimeout(() => { this.throwT = 0; this.count.throws++; }, 120); this.afterThrow = this.before; }
    }
    // A rangefinder: right-click raises it to his eyes or takes it down; a click raises it, and up, steps its zoom.
    const lens = this.grip && this.h.holding?.()?.lens;
    if (lens && b === 2) { if (down) this.lensUp = !this.lensUp; return; }
    if (lens && b === 0) {
      if (down && !this.lensUp) { this.lensUp = true; return; }
      r.updateButtonValue('trigger', down ? 1 : 0); return;
    }
    if (!lens) this.lensUp = false;
    if (b === 2) this.adsHeld = down;
  }

  // A shot from the gun in his hand (the owner, 2026-12-20: "the weapons should have some recoil in the fps so its
  // realistic"), by the store's own figures for the gun (fire_control.recoil: pitch_deg, yaw_deg, recovery_s): the
  // view and the gun jump up and to a side and come back over the recovery, all but a third of the climb, which stays
  // (a burst walks up, as a real one does, till he pulls it down); the gun pushed back into his hand. A heavier
  // kick held longer: a 50-cal's 6 deg over 0.35 s, a pistol's 2.5 deg over 0.14 s.
  recoil(k) {
    const p = Math.min(0.2, Math.max(0, k.pitch || 0)), y = THREE.MathUtils.clamp(k.yaw || 0, -0.05, 0.05);
    this.pitch = Math.min(1.45, this.pitch + p * 0.3);
    this.yaw += y * 0.3;
    this.rk = { t: 0, rec: THREE.MathUtils.clamp((k.rec || 0.1) * 1.8, 0.12, 0.6), p: p * 0.7, y: y * 0.7, back: Math.min(0.06, 0.012 + p * 0.35) };
    this.count.kicks = (this.count.kicks || 0) + 1;
  }

  // A press: the hands' own buttons, a moment down.
  tap(hand, name) {
    const c = this.d.controllers[hand];
    c.updateButtonValue(name, 1);
    setTimeout(() => c.updateButtonValue(name, 0), 120);
  }

  // An action pressed (by its key in the map).
  key(a) {
    const r = this.d.controllers.right;
    if (a === 'use') this.use();
    else if (a === 'turret') { const r2 = this.h.turret?.key?.(); if (r2 === 'none') this.toast('No turret: the store sells them', 2000); else if (r2) this.toast(r2 === 'packed' ? 'Turret taken up' : 'Turret down', 1500); }
    else if (a === 'park' && this.h.ride?.state?.()?.in) { const on = this.h.ride.park?.(); this.toast(on ? 'Parked: hands free, your own weapon fires' : 'Driving again', 1800); }
    else if (a === 'pilot' && this.h.ride?.state?.()?.in) { const r = this.h.ride.pilot?.(); this.toast(!r?.ok ? `The agent can't drive: ${r?.why}` : r.pilot === 'agent' ? 'The agent drives: G sends it where you look, L takes the wheel back' : 'You have the wheel', 2400); }
    else if (a === 'field' && this.h.ride?.state?.()?.in) { const r = this.h.ride.field?.(); this.toast(r == null ? 'No force field on this vehicle' : r ? 'Force field on' : 'Force field off', 1800); }
    else if (a === 'hatch' && this.h.ride?.state?.()?.in) { const r = this.h.ride.hatch?.(); this.toast(!r?.ok ? `No: ${r?.why}` : r.label); }
    else if (a === 'gunner' && this.h.ride?.state?.()?.in) { const r = this.h.ride.gunner?.(); this.toast(!r?.ok ? `No: ${r?.why}` : r.gun === 'agent' ? 'The agent mans the gun' : 'The agent is off the gun', 2000); }
    else if (a === 'grenade' && this.h.ride?.state?.()?.in && this.h.ride.crew?.().pilot === 'agent') { const r = this.h.ride.there?.(); this.toast(r?.ok ? 'The agent drives there' : r?.why, 1800); }
    else if (a === 'recover' && this.h.ride?.state?.()?.in) { const r = this.h.recover?.(); this.toast(r?.ok ? 'Reset upright' : `Can't reset: ${r?.why}`, 1500); }
    else if (a === 'photo') { this.h.photo?.(); this.toast('Photo saved to your captures', 1500); }
    else if (a === 'record') { const on = this.h.record?.(); this.toast(on ? 'Recording your view (again to stop, 60 s at most)' : 'Recording stopped: saved to your captures', 2000); }
    else if (a === 'stay') { const on = this.h.stay?.(); this.toast(on ? 'The agent stays by your side' : 'The agent walks freely', 1800); }
    else if (a === 'vmode' && this.h.ride?.state?.()?.in) { const m = this.h.ride.next?.(); this.toast(m ? `${m[0].toUpperCase()}${m.slice(1)} mode` : 'This vehicle has one mode', 1500); }
    else if (this.h.turret?.manned?.() && (a === 'drop' || a === 'reload' || a === 'fireMode' || a === 'throw' || a === 'grenade' || a === 'park' || a?.startsWith('slot'))) return;
    else if (a === 'drop') this.dropHeld();
    else if (a === 'throw') { if (this.grip && this.throwT < 0) { this.throwT = 0; this.count.throws++; } }
    else if (a === 'reload') this.tap('right', 'b-button');
    else if (a === 'park') { this.tap('right', 'a-button'); if (this.grip) { this.grip = false; setTimeout(() => r.updateButtonValue('squeeze', 0), 150); } }
    else if (a === 'fireMode') this.tap('right', 'thumbstick');
    else if (a === 'crouchToggle') this.crouch = !this.crouch;
    // Driving: B steps the saucer through its modes (drive, fly, water); Space is the horn on the ground, and up in
    // the air and the water (held, below), Control down (the owner: "saucer needs up/down buttons for fps").
    else if (a === 'jump' && this.h.ride?.state?.()?.in) { if (!this.rideUpDown()) this.h.ride.horn?.(); }
    else if (a === 'jump') { if (this.jumpY <= 0.001 && this.jumpV === 0) { this.jumpV = JUMP_V; this.count.jumps++; } }
    else if (a === 'flashlight') { this.light = !this.light; this.h.light?.(this.light); this.toast(`Flashlight ${this.light ? 'on' : 'off'}`, 1500); }
    else if (a === 'grenade') this.grenade();
    else if (a === 'attack') { const r3 = this.h.attack?.(); this.toast(r3 === 'on' ? 'Attack started: waves come for you' : r3 === 'off' ? 'Attack stopped: enemies cleared' : 'No enemies on this page yet', 2000); }
    else if (a === 'seat') { const r = this.h.ride?.seat?.(); this.toast(r?.ok ? `Seat ${r.seat + 1}: ${r.role}` : `Can't move: ${r?.why || 'not in a vehicle'}`, 1500); }
    else if (a === 'passenger') { const r = this.h.ride?.agent?.(); this.toast(r === 'in' ? 'The agent gets in beside you' : r === 'out' ? 'The agent gets out' : r === 'none' ? 'No vehicle out' : `The agent stays out: ${r}`, 2500); }
    else if (a === 'view') this.setThird(!this.third);
    else if (a === 'help') { this.helpShown = true; this.help(this.el.classList.contains('fps-short')); }
    else if (a === 'keys') this.keyPage(!this.keysOpen);
    else if (a?.startsWith('slot')) this.slot(+a.slice(4));
    else if (a === 'watch') this.openMenu(!this.flat.open);
  }

  // His health bottom left (the owner, 2026-12-20: "the watch and the fps hud need a health indicator"): a heart and
  // the number, a bar green to amber to red, a red flash round the screen when he is hit.
  drawHealth() {
    // The vehicle he is in, over his own (its health; amber smoke, red fire; WRECKED).
    const vh = this.h.vehicleHp?.(), ve = this.el.querySelector('.fps-veh');
    if (ve) {
      const vk = vh ? `${vh.hp}/${vh.max}/${vh.wrecked}` : '';
      if (vk !== this.vhKey) {
        this.vhKey = vk; ve.hidden = !vh;
        if (vh) {
          const f = Math.max(0, Math.min(1, vh.hp / vh.max)), c = healthColor(f);
          ve.querySelector('b').textContent = vh.wrecked ? 'WRECKED' : `\u25A3 ${vh.hp}`; ve.querySelector('b').style.color = c;
          const u = ve.querySelector('u'); u.style.width = `${f * 100}%`; u.style.background = c;
        }
      }
    }
    const hp = this.h.health?.(); if (!hp) return;
    const key = `${hp.hp}/${hp.max}`;
    if (key === this.hpKey) return;
    const el = this.el.querySelector('.fps-health'), f = Math.max(0, Math.min(1, hp.hp / hp.max)), c = healthColor(f);
    el.querySelector('b').textContent = `\u2665 ${hp.hp}`; el.querySelector('b').style.color = c;
    const u = el.querySelector('u'); u.style.width = `${f * 100}%`; u.style.background = c; u.style.boxShadow = `0 0 8px ${c}`;
    if (this.hpLast != null && hp.hp < this.hpLast) { this.el.classList.remove('fps-hit'); void this.el.offsetWidth; this.el.classList.add('fps-hit'); this.count.hits = (this.count.hits || 0) + 1; }
    this.hpLast = hp.hp; this.hpKey = key;
  }

  // The 2D menu open or shut: the mouse freed to click it, the keys let go (he is not walking while he chooses);
  // shut, the view takes the mouse back.
  openMenu(on) {
    if (on === this.flat.open) return;
    this.keys.clear(); this.button(0, false);
    this.el.classList.toggle('fps-menu-open', !!on);   // the help box and the cross off the menu
    if (on) {
      this.h.toggleWatch?.(true, true);
      this.flat.show(true);
      if (document.pointerLockElement) document.exitPointerLock?.();
      this.count.menus = (this.count.menus || 0) + 1;
    } else {
      this.flat.show(false);
      this.h.toggleWatch?.(false, true);
      try { const p = this.h.canvas.requestPointerLock?.(); p?.catch?.(() => {}); } catch { /* the next click on the view takes it */ }
    }
  }

  // Into the right hand, held (as the grip held down): a hotbar thing or a grenade. The one held before is put away.
  async equip(entry) {
    const r = this.d.controllers.right;
    if (this.grip) { this.grip = false; r.updateButtonValue('squeeze', 0); }
    const ok = await this.h.equip?.(entry);
    if (!ok) return false;
    this.grip = true; r.updateButtonValue('squeeze', 1);
    this.drawn = entry;
    return true;
  }

  // 1 to 9: his weapons by kind, the stronger the higher; 0 his tools. A number's key again: the next of that kind,
  // and past the last (or the only one) put away.
  slot(n) {
    const cat = (this.h.hotbar?.() || []).find((c) => c.n === n);
    if (!cat) { this.toast(`Nothing on ${n}`, 1200); return; }
    this.count.slots++;
    const at = this.h.holding?.() ? cat.items.findIndex((e) => e.id === this.drawn?.id) : -1;
    if (at >= 0 && at === cat.items.length - 1) { this.dropHeld(true); this.drawn = null; this.toast(`${cat.items[at].label}: put away`, 1200); this.drawBar(); return; }
    const e = cat.items[at + 1];
    this.equip(e).then((ok) => { this.toast(ok ? `${e.label}${cat.items.length > 1 ? ` (${at + 2} of ${cat.items.length})` : ''}` : `${e.label}: not to hand`, 1200); this.drawBar(); });
  }

  // G: a grenade to hand; G again, the next kind. A click then pulls its pin and throws it.
  grenade() {
    const kinds = this.h.grenades?.() || [];
    if (!kinds.length) { this.toast('No grenades: the store has them', 2500); return; }
    const now = this.drawn?.grenade ? kinds.findIndex((k) => k.id === this.drawn.id) : -1;
    const next = kinds[(now + 1) % kinds.length];
    this.before = this.drawn?.grenade ? this.before : this.drawn;
    this.count.grenades++;
    this.equip({ ...next, grenade: true }).then((ok) => { if (ok) this.toast(`${next.label}${kinds.length > 1 ? ` (${(now + 1) % kinds.length + 1} of ${kinds.length}, ${keyName(this.map.grenade)} for the next)` : ''} · click: pin out and throw`, 2500); this.drawBar(); });
  }

  // E: with something held that is eaten, eaten; a tool, used (its trigger); empty-handed, what the cross is on
  // taken (as the grip in VR).
  use() {
    const r = this.d.controllers.right;
    // At one of his manned turrets: E takes it (the cross aims it, a click fires), E again lets go.
    const was = this.h.turret?.manned?.();
    // In a vehicle (its gunner's seat too) E gets out of it, not off its gun alone.
    if (this.h.ride?.state?.()?.in) { const ride = this.h.ride.use(); if (ride) { this.toast(`Out of the ${ride.title} · ${keyName(this.map.use)} beside it gets back in`, 2500); return; } }
    if (this.h.turret?.use?.()) { this.count.manned = (this.count.manned || 0) + (was ? 0 : 1); this.toast(was ? 'Off the turret' : 'On the turret · click fires · E lets go', 1800); return; }
    // In a vehicle: E gets out. Beside one: E gets in, and how to drive it shows (the owner, 2026-12-20: "how do I get
    // in? the expected E button doesn't work and it should have a pop saying how to get in/out and how to operate it").
    const ride = this.h.ride?.use?.();
    if (ride) { this.toast(ride.in ? `${ride.title} · ${this.driveHelp()}` : `Out of the ${ride.title} · ${keyName(this.map.use)} beside it gets back in`, ride.in ? 7000 : 2500); return; }
    const what = this.h.holding?.();
    if (what?.eat) { if (this.h.eat?.()) { this.count.eaten++; this.grip = false; r.updateButtonValue('squeeze', 0); this.drawn = null; } return; }
    if (what && !what.weapon) { this.tap('right', 'trigger'); return; }
    if (what?.weapon) { this.toast('Click fires it · R reloads', 1500); return; }
    // Empty: take what is there.
    this.grip = true; r.updateButtonValue('squeeze', 1); this.count.grabs++;
    setTimeout(() => { if (!this.h.holding?.()) { this.grip = false; r.updateButtonValue('squeeze', 0); } }, 250);
  }

  // Q: let go (it falls); put away (from the hotbar): gone from the hand.
  dropHeld(away = false) {
    const r = this.d.controllers.right;
    if (away) this.h.putAway?.();
    this.grip = false; r.updateButtonValue('squeeze', 0);
    if (!away) this.drawn = null;
  }

  // The attack, top right (the owner, 2026-12-20: "the fps version needs a wave indicator"): the wave and of how
  // many, the enemies left in it or the seconds to the next, and his health as a bar; hidden with no attack on.
  drawWave() {
    const w = this.h.wave?.(), el = this.el.querySelector('.fps-wave');
    if (!w) { el.hidden = true; this.waveStamp = ''; return; }
    const big = w.done ? 'ALL WAVES BEATEN' : `WAVE ${w.wave}${w.waves ? `<small> / ${w.waves}</small>` : ''}`;
    const sub = w.done ? (w.left ? `${w.left} left` : `${keyName(this.map.attack)} to stop`) : w.next ? `next wave in ${w.next} s` : `${w.left} ${w.left === 1 ? 'enemy' : 'enemies'} left`;
    const hp = Math.max(0, Math.min(1, w.health / (w.max || 100)));
    const stamp = `${big}|${sub}|${w.health}`;
    if (stamp !== this.waveStamp) {
      this.waveStamp = stamp;
      el.querySelector('b').innerHTML = big; el.querySelector('span').textContent = sub;
      el.querySelector('u').style.width = `${(hp * 100).toFixed(0)}%`;
      el.querySelector('i').title = `health ${w.health}`;
      el.classList.toggle('hurt', hp < 0.35); el.classList.toggle('wait', !!w.next);
    }
    el.hidden = false;
  }

  // The rounds in the gun in hand, bottom right: rounds / what it holds, its mode; RELOADING while it reloads.
  drawAmmo() {
    const a = this.h.ammo?.(), el = this.el.querySelector('.fps-ammo');
    this.ammoNow = a;
    if (!a) { el.hidden = true; return; }
    const low = !a.reloading && a.rounds <= Math.max(1, Math.ceil(a.cap * 0.2));
    const big = a.reloading && !a.tube ? 'RELOADING' : `${a.rounds}<small> / ${a.cap}</small>`;
    const mode = a.rounds === 0 && !a.reloading ? `${keyName(this.map.reload)} to reload` : a.mode || '';
    const stamp = `${big}|${mode}|${low}`;
    if (stamp !== this.ammoStamp) {
      this.ammoStamp = stamp;
      el.querySelector('b').innerHTML = big; el.querySelector('span').textContent = mode;
      el.classList.toggle('low', low); el.classList.toggle('busy', a.reloading);
    }
    el.hidden = false;
  }

  // The hotbar along the bottom: each number with something on it, the one in hand named and lit.
  drawBar() {
    const list = this.h.hotbar?.() || [], bar = this.el.querySelector('.fps-bar');
    const hold = this.h.holding?.();
    // Each slot's picture (the one in hand, else the first of its kind), once drawn.
    this.barUrls ||= new WeakMap();
    const pic = (e) => { const im = e?.image; if (!im?.width) return ''; let u = this.barUrls.get(im); if (!u) { try { u = im.toDataURL(); } catch { u = ''; } this.barUrls.set(im, u); } return u; };
    const shown = (c) => (hold && c.items.find((e) => e.id === this.drawn?.id)) || c.items[0];
    const stamp = JSON.stringify([list.map((c) => [c.n, c.items.map((e) => e.id), !!pic(shown(c))]), this.drawn?.id, !!hold]);
    if (stamp === this.barStamp) return;
    this.barStamp = stamp;
    bar.innerHTML = list.map((c) => {
      const inHand = hold && c.items.find((e) => e.id === this.drawn?.id);
      const name = inHand ? inHand.label : c.items.length > 1 ? `${c.label} ×${c.items.length}` : c.items[0].label;
      const u = pic(shown(c));
      return `<span class="${inHand ? 'on' : ''}" title="${c.label}"><kbd>${c.n}</kbd>${u ? `<img src="${u}" alt="">` : ''}${name}</span>`;
    }).join('');
  }

  help(full) { this.el.classList.toggle('fps-short', !full); }

  // Third person needs his own body to show: without one chosen it says so and stays in first person.
  setThird(on, quiet = false) {
    if (on && !this.h.hasBody?.() && !this.h.ride?.state?.()?.in) {
      this.third = false;
      if (!quiet) this.toast('Third person needs your own avatar. Choose one in the menu: Me › My body (Tab, then click it). Staying in first person.');
    } else this.third = !!on;
    try { localStorage.setItem('avatarx.fps.view', this.third ? 'third' : 'first'); } catch { /* private mode */ }
    const b = this.el.querySelector('#fps-view');
    if (b) b.textContent = this.third ? 'First person' : 'Third person';
    if (!quiet) this.h.note?.('fps', `view: ${this.third ? 'third' : 'first'} person`);
  }

  // How a vehicle is driven, by his keys.
  // Driving a saucer flying or under water: Space and Control take it up and down.
  rideUpDown() { const m = this.h.ride?.state?.()?.in && this.h.ride.mode?.(); return m === 'fly' || m === 'water' || m === 'heli' || m === 'plane' || (!!m && (!!this.h.ride.rider?.() || !!this.h.ride.implement?.())); }
  driveHelp() {
    const k = (id) => keyName(this.map[id]), gun = this.h.ride?.gun?.();
    if (this.h.ride?.parked?.()) return `parked, hands free: click fires your own weapon · ${k('park')} drive again · ${k('use')} gets out`;
    const crew = this.h.ride?.crew?.() || {};
    if (crew.pilot === 'agent' || crew.seat) {
      const g = crew.agentGun ? 'the agent mans the gun' : gun ? `click fires its ${gun.name} gun` : 'click: your own weapon or camera';
      return `${crew.pilot === 'agent' ? `the agent drives · ${k('grenade')} drive where you look · ${k('pilot')} take the wheel` : 'a passenger'} · ${g}${crew.gun ? ` · ${k('gunner')} agent ${crew.agentGun ? 'off' : 'on'} the gun` : ''} · ${k('use')} gets out`;
    }
    // A motorcycle or a quad: gas, brakes, lean into the turns, his weight on Space (back) and Control (forward).
    // A dozer (an implement): Space raises its blade, Control lowers it, held; let go it stays.
    // A helicopter: the stick tips it to go, the pedals turn it (at speed it banks into the turn), the collective climbs.
    if (this.h.ride?.mode?.() === 'heli') return `${gun ? `click fires its ${gun.name} · ` : ''}${k('forward')} nose down, go · ${k('back')} nose up, slow · ${k('left')} ${k('right')} turn (bank at speed) · ${k('jump')} climb · ${k('crouch')} descend (let go: it holds its height; the rotor winds up first) · ${k('use')} gets out`;
    // A plane: the throttle stays where he leaves it, the stick banks and pitches it; on the ground S at idle brakes.
    if (this.h.ride?.mode?.() === 'plane') return `${gun ? `click fires its ${gun.name} · ` : ''}${k('forward')} throttle up · ${k('back')} throttle down (at idle on the ground: brakes) · ${k('left')} ${k('right')} bank and turn (on the ground: steer) · ${k('jump')} nose up (lift off past its stall speed) · ${k('crouch')} nose down · ${k('use')} gets out`;
    // A space craft: hover thrusters and main engines (it rests on its hull with them off).
    if (this.h.ride?.mode?.() === 'fly' && this.h.ride?.state?.()?.space) return `${gun ? `click fires its ${gun.name} · ` : ''}${k('forward')} ahead · ${k('back')} back · ${k('left')} ${k('right')} turn · ${k('jump')} lift off, climb · ${k('crouch')} descend, land (let go: it holds its height) · ${k('use')} gets out`;
    const imp = this.h.ride?.implement?.();
    if (imp) return `${k('forward')} go · ${k('back')} brake, then reverse · ${k('left')} ${k('right')} steer · ${k('jump')} ${imp.kind} up · ${k('crouch')} ${imp.kind} down (held) · ${k('park')} park · ${k('use')} gets out`;
    if (this.h.ride?.rider?.()) return `${k('forward')} gas · ${k('back')} brakes · ${k('left')} ${k('right')} lean and turn · ${k('sprint')} rear brake (slide) · ${k('jump')} weight back (wheelie; in the air, nose up) · ${k('crouch')} weight forward (in the air, nose down) · ${k('recover')} pick it up · ${k('use')} gets off`;
    return `${gun ? `click fires its ${gun.name} gun (look aims) · ` : ''}${k('forward')} go · ${k('back')} brake, then reverse · ${k('left')} ${k('right')} steer · ${k('sprint')} handbrake · ${this.rideUpDown() ? `${k('jump')} up · ${k('crouch')} down` : `${k('jump')} horn`}${this.h.ride?.modes?.() > 1 ? ` · ${k('vmode')} mode` : ''}${this.h.ride?.hasField?.() ? ` · ${k('field')} force field` : ''}${this.h.ride.hasField?.() ? ` · ${k('field')} force field` : ''}${this.h.ride.hasHatch?.() ? ` · ${k('hatch')} ${this.h.ride.hasHatch()}` : ''} · ${k('park')} park · ${k('pilot')} the agent drives${this.h.ride?.crew?.().gun ? ` · ${k('gunner')} agent on the gun` : ''} · ${k('passenger')} agent in / out · ${k('view')} chase view · ${k('use')} gets out`;
  }

  // The prompt by the cross: beside a vehicle, how to get in; in one, how to drive and get out.
  drawRide() {
    const r = this.h.ride?.state?.(), el = this.el.querySelector('.fps-prompt');
    const text = !r ? '' : r.in ? this.driveHelp() : r.near ? `${keyName(this.map.use)}: get in the ${r.title}${r.role && r.role !== 'driver' ? `, the ${r.role}'s seat${r.role === 'gunner' ? ' (its gun)' : ''}` : ''} (the agent rides with you)` : '';
    if (text !== this.rideText) { this.rideText = text; el.textContent = text; el.hidden = !text; el.classList.toggle('drive', !!r?.in); }
  }

  toast(text, ms = 6000) {
    const t = this.el.querySelector('.fps-toast');
    t.textContent = text; t.hidden = false;
    clearTimeout(this.toastT);
    this.toastT = setTimeout(() => { t.hidden = true; }, ms);
    this.toasts = (this.toasts || 0) + 1;
  }

  // The view drawn from behind him now (third person, not aiming, the watch down).
  chase() { return this.third && this.ads < 0.3 && !this.menu; }

  // Every frame, before the page reads the hands: the head, the hands and the sticks.
  step(dt) {
    // Frames a second, bottom right in red (the owner, 2026-12-21): counted over half a second of real time.
    const fr = this.rate || (this.rate = { n: 0, t0: performance.now(), el: null });
    fr.n++; const now = performance.now();
    // His vehicle's speed over its armour bar while he is in it (the owner, 2026-12-21: "add a speedometer to the hud
    // above armor when in the vehicles"), with its gear.
    const sp = this.h.vehicleSpeed?.(), se = (this.spEl ||= this.el?.querySelector('.fps-speed'));
    if (se) { se.hidden = !sp; if (sp) { const k = String(Math.round(sp.mps * 3.6)); if (se.firstChild.textContent !== k) se.firstChild.textContent = k; const g = sp.gear ?? ''; if (se.lastChild.textContent !== g) se.lastChild.textContent = g; } }
    if (now - fr.t0 >= 500) { (fr.el ||= this.el?.querySelector('.fps-rate')) && (fr.el.textContent = `${Math.round((fr.n * 1000) / (now - fr.t0))} fps`); fr.n = 0; fr.t0 = now; }
    dt = Math.min(dt || 0.016, 0.05);
    this.flat?.draw();
    this.drawHealth();
    const d = this.d;
    // The head, with a shot's kick on it (recoil(): up and to a side, back over the gun's recovery).
    const rk = this.rk, kf = rk ? kickCurve(Math.min(1, (rk.t += dt) / rk.rec)) : 0;
    if (rk && rk.t >= rk.rec) this.rk = null;
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.pitch + (rk ? rk.p * kf : 0), this.yaw + (rk ? rk.y * kf : 0), 0, 'YXZ'));
    const ks0 = this.keys;
    const down = this.crouch || this.held('crouch');
    // The run: held with a way pressed, while the stamina lasts; the bar fills again a moment after.
    const moving = ['forward', 'back', 'left', 'right'].some((x) => this.held(x));
    const wantRun = this.held('sprint') && moving && !down;
    if (this.winded && this.stamina >= STAMINA.again) this.winded = false;
    this.running = wantRun && !this.winded && this.stamina > 0;
    if (this.running) { this.stamina = Math.max(0, this.stamina - STAMINA.drain * dt); this.restT = 0; if (this.stamina === 0) { this.winded = true; this.toast('Out of breath', 1500); } }
    else { this.restT += dt; if (this.restT > STAMINA.wait) this.stamina = Math.min(STAMINA.max, this.stamina + STAMINA.back * dt); }
    this.pace = this.running ? RUN_PACE : down ? CROUCH_PACE : WALK_PACE;
    const bar = this.el.querySelector('.fps-stamina');
    bar.firstElementChild.style.width = `${this.stamina}%`;
    bar.classList.toggle('full', this.stamina >= STAMINA.max); bar.classList.toggle('low', this.winded);
    // The jump: his eyes up and down (the ground under his feet stays where the walk puts it).
    if (this.jumpV !== 0 || this.jumpY > 0) { this.jumpY += this.jumpV * dt; this.jumpV -= G * dt; if (this.jumpY <= 0) { this.jumpY = 0; this.jumpV = 0; } }
    const y = (down ? CROUCH : STAND);
    const base = d.position.y - (this.jumpLast || 0);
    const hy = base + (y - base) * Math.min(1, dt * 10) + this.jumpY;
    this.jumpLast = this.jumpY;
    void ks0;
    d.position.set(d.position.x, hy, d.position.z);
    d.quaternion.set(q.x, q.y, q.z, q.w);
    const head = new THREE.Vector3(d.position.x, hy, d.position.z);
    // The walk stick (left) by WASD; the right stick by the wheel (zoom, a list's pages).
    // (A phone's stick: as far as it is pushed, not all or nothing.)
    const ax = this.touch?.axes, mx = ax ? ax[0] : (this.held('right') ? 1 : 0) - (this.held('left') ? 1 : 0), my = ax ? ax[1] : (this.held('back') ? 1 : 0) - (this.held('forward') ? 1 : 0);
    // Driving, the run key is the handbrake.
    this.h.ride?.hand?.(this.held('sprint') && !!this.h.ride?.state?.()?.in);
    // On a motorcycle or a quad, A and D come on over a third of a second and let go in a sixth, as a hand on the bars
    // does (#3910 10454, the owner: "the motorcycle handling in FPS is a little squirrely"): a key is all or nothing,
    // and a tap asked for its whole lean at once.
    const rider = !!this.h.ride?.rider?.();
    let sx = mx;
    if (rider && !ax) { const k = Math.abs(mx) > Math.abs(this.kx || 0) && Math.sign(mx) === Math.sign(this.kx || mx) ? 3 : 6; this.kx = (this.kx || 0) + Math.max(-k * dt, Math.min(k * dt, mx - (this.kx || 0))); sx = this.kx; }
    else this.kx = 0;
    d.controllers.left.updateAxes('thumbstick', sx, my);
    this.wheelT -= dt;
    // (On a motorcycle or a quad they are his weight: Space back, a wheelie, the nose up in the air; Control forward.)
    const ud = this.rideUpDown() ? ((this.held('crouch') ? 1 : 0) - (this.held('jump') ? 1 : 0)) * (rider ? -1 : 1) : 0;
    d.controllers.right.updateAxes('thumbstick', 0, ud || (this.wheelT > 0 ? this.wheelY : 0));
    // The right hand: at the hip, or raised to the eye (right-click) with what it holds on his line of sight; with the
    // watch up, pointed by the mouse.
    if (this.lensUp && !this.h.holding?.()?.lens) this.lensUp = false;
    this.ads += (((this.adsHeld || this.lensUp) && !this.menu ? 1 : 0) - this.ads) * Math.min(1, dt * 12);
    // With the watch up the hand comes back to the chest: from out at the hip its line started past the menu.
    const off = (this.menu ? new THREE.Vector3(0.1, -0.16, -0.05) : HIP.clone()).lerp(new THREE.Vector3(0, -0.08, -0.3), this.ads);
    if (this.ads > 0.5) {
      // Nudge the hand till the sight is on the line of his eye (each gun's sight sits its own way above the grip).
      const s = this.h.sight?.(), cam = this.h.camera?.();
      if (s && cam) {
        const inv = new THREE.Matrix4().copy(cam.matrixWorld).invert();
        const local = s.at.clone().applyMatrix4(inv);   // the sight in the head's own frame
        const want = new THREE.Vector3(0, 0, s.iron ? -0.2 : s.gun ? -0.16 : -0.04);
        this.ironSight = !!s.iron;
        const scale = cam.getWorldScale(new THREE.Vector3()).x || 1;
        this.adsFix.addScaledVector(want.sub(local).divideScalar(scale), Math.min(1, dt * 8));
        // As far as a long gun needs (the Barrett's scope eye sits 0.7 m ahead of where the hand first brings it: held
        // to 0.3 m it stayed 5 cm off his eye line and never lined up).
        this.adsFix.clampLength(0, 1.0);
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
        if (this.grip) { this.grip = false; d.controllers.right.updateButtonValue('squeeze', 0); this.h.release?.(); }
        if (t > 0.45) {
          this.throwT = -1;
          if (this.drawn?.grenade) { this.drawn = null; const b = this.afterThrow; this.afterThrow = null; if (b) setTimeout(() => this.equip(b).then(() => this.drawBar()), 300); }
        }
      }
    }
    // A reload (the owner: "it would be nice if the reload animation worked for the user"): the gun comes down and in,
    // tipped on its side toward him, while the magazine goes out and in, and back up as it ends.
    const rl = this.ammoNow?.p;
    this.reloadW = rl != null ? Math.sin(Math.PI * Math.min(1, rl * 1.15)) : Math.max(0, (this.reloadW || 0) - dt * 6);
    if (this.reloadW > 0.001) off.lerp(new THREE.Vector3(0.1, -0.24, -0.33), this.reloadW);
    // A swing: up and out to the right, then down and across to the left through where he looks, then back.
    let swingDir = null;
    if (this.swingT >= 0) {
      this.swingT += dt;
      const t = this.swingT, ease = (x) => x * x * (3 - 2 * x);
      const UP = new THREE.Vector3(0.3, 0.12, -0.1), DOWN = new THREE.Vector3(-0.14, -0.2, -0.42);
      const D_UP = new THREE.Vector3(0.45, 0.85, -0.3), D_DOWN = new THREE.Vector3(-0.55, -0.55, -0.62);
      const rest = off.clone(), dRest = new THREE.Vector3(0, 0, -1);
      if (t < 0.14) { const k = ease(t / 0.14); off.lerp(UP, k); swingDir = dRest.lerp(D_UP, k); }
      else if (t < 0.32) { const k = ease((t - 0.14) / 0.18); off.copy(UP).lerp(DOWN, k); swingDir = D_UP.clone().lerp(D_DOWN, k); }
      else if (t < 0.6) { const k = ease((t - 0.32) / 0.28); off.copy(DOWN).lerp(rest, k); swingDir = D_DOWN.clone().lerp(dRest, k); }
      // (A click during it is kept: the next swing follows at once, not lost.)
      else if (this.swingNext) { this.swingNext = false; this.swingT = 0; this.count.swings = (this.count.swings || 0) + 1; }
      else this.swingT = -1;
      swingDir?.normalize().applyQuaternion(q);
    }
    // The kick in the hand: the gun pushed back into it and its muzzle up a little more than the view.
    if (rk) { off.z += rk.back * kf; off.y += rk.back * 0.3 * kf; }
    const rp = head.clone().add(off.applyQuaternion(q));
    const dir = swingDir || (this.menu ? new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(this.aimY, this.aimX, 0, 'YXZ')).applyQuaternion(q) : new THREE.Vector3(0, 0, -1).applyQuaternion(q));
    // The hand points at what the middle of the view is on (what the eye's line meets, else 25 m out), so the shot
    // lands under the cross, near as well as far: from the hip a fixed 25 m missed an enemy a metre off.
    if (!this.menu) { this.aimAge = (this.aimAge || 0) + 1; if (this.aimAge >= 3) { this.aimAge = 0; this.aimD = this.h.aimDist?.() ?? 25; } }
    // Aimed (iron sights or a scope): the barrel parallel to his look, so the sights' line, and a scope's picture down
    // the barrel, are on what the cross was on (the owner: the moon under the cross came out below it in the scope).
    const aimed = this.ads > 0.5 && !swingDir && !this.menu;
    const at = swingDir ? rp.clone().addScaledVector(dir, 3) : aimed ? rp.clone().addScaledVector(dir, 100) : this.menu ? rp.clone().addScaledVector(dir, 3) : head.clone().addScaledVector(dir, THREE.MathUtils.clamp(this.aimD ?? 25, 0.8, 400));
    const rq = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(rp, at, new THREE.Vector3(0, 1, 0).applyQuaternion(q)));
    // The barrel's own way in the hand, measured on what was drawn last frame and turned out, so it lies along the look.
    const gd = this.h.barrel?.(), c = d.controllers.right.quaternion;
    const always = !!gd?.always;
    if (gd && this.barrelFor === this.drawn?.id && c) {
      // The barrel in the hand's own frame (as the hand was last drawn), and the turn that brings it to the hand's -Z.
      // In the world: the hand's turn in the headset's space, times that space's own turn (snap turns, the room's).
      // Without the space's, a rig turned 90 deg left the gun 90 deg off his look (the owner: "it makes the gun like
      // rotate in mid air").
      const was = (this.h.space?.() || new THREE.Quaternion()).multiply(new THREE.Quaternion(c.x, c.y, c.z, c.w));
      const g = gd.clone().applyQuaternion(was.clone().invert());
      const fix = new THREE.Quaternion().setFromUnitVectors(g.normalize(), new THREE.Vector3(0, 0, -1));
      this.barrelFix = (this.barrelFix || new THREE.Quaternion()).slerp(fix, Math.min(1, dt * 10));
    } else if (this.barrelFor !== this.drawn?.id) { this.barrelFix = null; this.barrelFor = this.drawn?.id; }
    if (this.barrelFix && (always || this.ads > 0.01)) rq.multiply(new THREE.Quaternion().slerp(this.barrelFix, always ? 1 : this.ads));
    if (rk) rq.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(rk.p * 0.8 * kf, 0, 0)));
    if (this.reloadW > 0.001) rq.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.35 * this.reloadW, 0.25 * this.reloadW, 0.9 * this.reloadW)));
    d.controllers.right.position.set(rp.x, rp.y, rp.z);
    d.controllers.right.quaternion.set(rq.x, rq.y, rq.z, rq.w);
    // The left hand: down out of sight, or the watch raised before the face, its face turned up to him.
    const lo = (this.menu ? LEFT_WATCH : LEFT_DOWN).clone().applyQuaternion(q);
    const lp = head.clone().add(lo);
    const lq = q.clone().multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(this.menu ? 0.9 : 0, this.menu ? -1.2 : 0, this.menu ? 1.4 : 0, 'YXZ')));
    d.controllers.left.position.set(lp.x, lp.y, lp.z);
    d.controllers.left.quaternion.set(lq.x, lq.y, lq.z, lq.w);
    this.el.querySelector('.fps-cross').hidden = this.menu || this.ads > 0.5;
    if (this.light) this.h.light?.(true);
    this.drawBar();
    this.drawAmmo();
    this.drawWave();
    this.drawRide();
    // The hands' laser lines: the cross is the aim; the pointing hand's line shows only with the watch up.
    this.h.rays?.(this.menu);
    // The emulator's view is laid over the whole page when it starts: the help and the cross go back on top of it.
    if (this.el.nextElementSibling || this.el.parentNode !== document.body) document.body.append(this.el);
  }

  snapshot() {
    return { ...this.count, menuOpen: !!this.flat?.open, third: this.third, chase: this.chase(), toasts: this.toasts || 0, yaw: +this.yaw.toFixed(3), pitch: +this.pitch.toFixed(3), grip: this.grip, ads: +this.ads.toFixed(2), menu: this.menu, crouch: this.crouch, crouching: this.crouch || this.held('crouch'), locked: !!document.pointerLockElement,
      stamina: +this.stamina.toFixed(1), running: this.running, winded: this.winded, pace: this.pace, jumpY: +this.jumpY.toFixed(2), light: this.light, drawn: this.drawn?.id || null, map: this.map };
  }
}
