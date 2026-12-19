// Vehicles he gets into and drives (#4784 796). A class is a model (build) and its handling numbers (CLASSES).
// The first was a clear cube with a chair. The second (the owner, 2026-12-18: "it should have the ability to drive on
// the ground, fly in the air and float in the water and go under water. like a ufos/spaceship. you can toggle it from
// drive to fly to water mode"): a saucer under a clear dome with two seats in front and two behind, in three modes:
// - drive: four wheels fold out from under it, headlights, each wheel on its own spring over the ground it is on;
// - fly: the wheels fold away, flying lights (red to its left, green to its right, a white strobe, a glow under it),
//   and the right stick climbs and dives;
// - water: four pods come out round it, each lit, and it floats on the water; the right stick takes it under and up.
// In VR only. It lives in the space that holds his rig and the room (h.space()), so it keeps its place when the room
// is turned. Nothing collides with it and no ray meets it (its own box is asked: hitBy).
import * as THREE from 'three';

export const CLASSES = {
  cube: { title: 'Clear cube', max: 8, reverse: 3, accel: 4, brake: 7, turn: 1.3, seat: 0.45, size: [1.3, 1.5, 1.6], seats: [[0, 0.02]] },
  // Seats: [x, z] on its deck, he drives from the first (front left). deck: the deck's height over its hull's bottom.
  craft: { title: 'Saucer', max: 10, reverse: 3, accel: 4, brake: 7, turn: 1.2, seat: 0.42, deck: 0.55, size: [3.4, 2.2, 3.4],
    seats: [[-0.42, -0.3], [0.42, -0.3], [-0.42, 0.55], [0.42, 0.55]], modes: ['drive', 'fly', 'water'],
    fly: { max: 16, climb: 4, floor: 0.8, ceiling: 150 }, water: { max: 6, dive: 1.6, draft: 0.3, bed: 0.9 }, ride: 0.58, wheel: 0.3, strut: 0.4 },
};
export const MODES = { drive: 'Drive', fly: 'Fly', water: 'Water' };
const EYES = 0.78;   // seated eyes above the seat
const Y = new THREE.Vector3(0, 1, 0);
const ease = (t) => t * t * (3 - 2 * t);

function seatMesh(flat, c, x, z) {
  const g = new THREE.Group(), box = (a, b, d, m) => new THREE.Mesh(new THREE.BoxGeometry(a, b, d), m);
  const seat = box(0.5, 0.08, 0.5, flat(0x3a4a66)); seat.position.set(0, c.seat - 0.04, 0);
  const back = box(0.5, 0.62, 0.08, flat(0x2c3950)); back.position.set(0, c.seat + 0.31, 0.27);
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, c.seat - 0.08, 12), flat(0x10151f)); post.position.set(0, (c.seat - 0.08) / 2, 0);
  g.add(seat, back, post); g.position.set(x, c.deck || 0.05, z);
  return g;
}

function buildCube(c) {
  const g = new THREE.Group(), [w, h, d] = c.size;
  const flat = (color, o = {}) => new THREE.MeshBasicMaterial({ color, ...o });
  const box = (x, y, z, m) => new THREE.Mesh(new THREE.BoxGeometry(x, y, z), m);
  const floor = box(w, 0.05, d, flat(0x1b2433)); floor.position.y = 0.025;
  const glassGeo = new THREE.BoxGeometry(w, h, d);
  const glass = new THREE.Mesh(glassGeo, flat(0x9fd8ff, { transparent: true, opacity: 0.09, side: THREE.DoubleSide, depthWrite: false })); glass.position.y = 0.05 + h / 2; glass.renderOrder = 5;
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(glassGeo), new THREE.LineBasicMaterial({ color: 0x7fe3ff, transparent: true, opacity: 0.85 })); edges.position.copy(glass.position);
  const chair = seatMesh(flat, c, 0, 0.02); chair.position.y = 0.05;
  const nose = box(w * 0.7, 0.03, 0.06, flat(0x7fe3ff)); nose.position.set(0, 0.065, -d / 2 + 0.06);
  g.add(floor, glass, edges, chair, nose);
  return { g, body: g };
}

// The saucer: its hull's bottom at its own y 0 (the wheels reach below that), its front -Z.
function buildCraft(c) {
  const g = new THREE.Group(), body = new THREE.Group(); g.add(body);
  const flat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.35, ...o });
  const glow = (color) => new THREE.MeshStandardMaterial({ color: 0x111111, emissive: color, emissiveIntensity: 2.2, roughness: 0.4 });
  const R = c.size[0] / 2, deck = c.deck;
  // The hull: a lathe of its outline, a rim round its widest part.
  const outline = [[0, 0], [0.9, 0.02], [1.45, 0.14], [R, 0.33], [R - 0.06, 0.42], [1.35, deck], [0, deck]].map(([x, y]) => new THREE.Vector2(x, y));
  const hull = new THREE.Mesh(new THREE.LatheGeometry(outline, 48), flat(0xc3cede, { metalness: 0.3, roughness: 0.4, side: THREE.DoubleSide }));
  const rim = new THREE.Mesh(new THREE.TorusGeometry(R - 0.02, 0.035, 8, 64), glow(0x7fe3ff)); rim.rotation.x = Math.PI / 2; rim.position.y = 0.34;
  const deckM = new THREE.Mesh(new THREE.CircleGeometry(1.36, 48), flat(0x1b2433)); deckM.rotation.x = -Math.PI / 2; deckM.position.y = deck + 0.005;
  // The dome, clear, over all four seats.
  const domeGeo = new THREE.SphereGeometry(1.36, 40, 20, 0, Math.PI * 2, 0, Math.PI / 2);
  const dome = new THREE.Mesh(domeGeo, new THREE.MeshBasicMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false }));
  dome.scale.y = 1.05; dome.position.y = deck; dome.renderOrder = 5;
  const domeRing = new THREE.Mesh(new THREE.TorusGeometry(1.36, 0.025, 8, 64), glow(0x7fe3ff)); domeRing.rotation.x = Math.PI / 2; domeRing.position.y = deck + 0.01;
  // Its dash in front of the driver: says the mode.
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
  const dashTex = new THREE.CanvasTexture(cv); dashTex.colorSpace = THREE.SRGBColorSpace;
  const dash = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.175), new THREE.MeshBasicMaterial({ map: dashTex }));
  dash.position.set(0, deck + 0.72, -0.95); dash.rotation.x = -0.5;
  const dashStand = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.7, 0.12), flat(0x2c3950)); dashStand.position.set(0, deck + 0.35, -1.0);
  body.add(hull, rim, deckM, dome, domeRing, dashStand, dash);
  for (const [x, z] of c.seats) body.add(seatMesh(flat, c, x, z));
  // Drive: four wheels, each on a strut that folds up under the hull (t 0) and down (t 1), and two headlights.
  const wheels = [];
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const pivot = new THREE.Group(); pivot.position.set(x * 0.95, 0.12, z * 0.95);
    // Down, the tyre's bottom is ride below the hull: 0.12 - strut - wheel.
    const strut = new THREE.Mesh(new THREE.BoxGeometry(0.08, c.strut, 0.08), flat(0x444c5c)); strut.position.y = -c.strut / 2;
    const hub = new THREE.Group(); hub.position.y = -c.strut;
    const tyre = new THREE.Mesh(new THREE.CylinderGeometry(c.wheel, c.wheel, 0.2, 24), flat(0x15181f, { metalness: 0.1, roughness: 0.9 }));
    tyre.rotation.z = Math.PI / 2;
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(c.wheel * 0.55, c.wheel * 0.55, 0.21, 16), flat(0xc0c8d8, { metalness: 0.9, roughness: 0.2 })); cap.rotation.z = Math.PI / 2;
    const spin = new THREE.Group(); spin.add(tyre, cap);
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.05, c.wheel * 1.6), flat(0x7a8496)); spin.add(spoke);
    hub.add(spin); pivot.add(strut, hub); pivot.userData = { x, z, side: x, spin, hub, comp: 0 };
    body.add(pivot); wheels.push(pivot);
  }
  const headL = new THREE.Group();
  for (const x of [-0.45, 0.45]) {
    const lamp = new THREE.Mesh(new THREE.CircleGeometry(0.09, 20), glow(0xfff4d6)); lamp.position.set(x, 0.3, -R + 0.08); lamp.lookAt(x, 0.22, -R - 1);
    headL.add(lamp);
  }
  const beam = new THREE.SpotLight(0xfff4d6, 40, 40, 0.45, 0.5, 1.2); beam.position.set(0, 0.35, -R + 0.1);
  const beamAt = new THREE.Object3D(); beamAt.position.set(0, -0.6, -R - 8); beam.target = beamAt;
  headL.add(beam, beamAt);
  body.add(headL);
  // Fly: red to its left, green to its right, a white strobe at its back, a blue glow under it.
  const flyL = new THREE.Group();
  const nav = (color, x, z) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), glow(color)); m.position.set(x, 0.36, z); return m; };
  const strobe = nav(0xffffff, 0, R - 0.02);
  const under = new THREE.Mesh(new THREE.RingGeometry(0.6, 1.1, 48), new THREE.MeshBasicMaterial({ color: 0x4fa8ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }));
  under.rotation.x = Math.PI / 2; under.position.y = -0.01;
  const underLight = new THREE.PointLight(0x4fa8ff, 6, 8, 1.5); underLight.position.y = -0.4;
  flyL.add(nav(0xff2a2a, -R + 0.02, 0), nav(0x2aff5a, R - 0.02, 0), strobe, under, underLight);
  body.add(flyL);
  // Water: four pods that come out from under its rim on the diagonals, each with a lit nose and a turning screw.
  const pods = [];
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const arm = new THREE.Group(), out = new THREE.Vector3(x, 0, z).normalize();
    const pod = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.7, 6, 16), flat(0xf0a020, { metalness: 0.3, roughness: 0.4 }));
    pod.rotation.x = Math.PI / 2;
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), glow(0x3fe0ff)); nose.position.z = -0.55;
    const screw = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.05, 0.03), flat(0x8a8f99)); screw.position.z = 0.6;
    const boom = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.5), flat(0x444c5c)); boom.position.set(-x * 0.2, 0.1, -z * 0.2);
    const podG = new THREE.Group(); podG.add(pod, nose, screw);
    arm.add(podG, boom);
    arm.userData = { out, screw, home: new THREE.Vector3(x * 0.8, 0.14, z * 0.8), far: new THREE.Vector3(x * 1.45, 0.14, z * 1.45) };
    body.add(arm); pods.push(arm);
  }
  const podLight = new THREE.PointLight(0x3fe0ff, 5, 10, 1.5); podLight.position.y = 0.1; body.add(podLight);
  g.traverse((o) => { o.frustumCulled = false; });
  return { g, body, wheels, headL, beam, flyL, strobe, under, underLight, pods, podLight, rim, domeRing, dash: { cv, tex: dashTex } };
}

export class Vehicle {
  // h: { space() -> the group his rig and the room are in (null out of VR), rig() -> his rig, head() -> his headset's
  //      camera, walk(at, step, feet) -> the step the room allows (world), ground(at, feet) -> the solid floor's height
  //      under a world point or null (water is not ground), water(at, y) -> the height of water's top under or over a
  //      world point or null, cast(from, dir, far) -> the room's first surface along a ray, body(seat|null) -> his own
  //      body seated ({pos, yaw, height, top} in the world, kept up to date here) or standing, note(text) }
  constructor(h) {
    this.h = h; this.g = null; this.cls = 'craft'; this.driving = false; this.speed = 0; this.vy = 0; this.in = { go: 0, steer: 0, rise: 0 };
    this.anchor = null; this.groundAt = 0; this.wantY = null; this.seatObj = null; this.mode = 'drive'; this.t = { wheels: 1, pods: 0 };
    this.depth = 0; this.clock = 0;
    // Held (#4784 836): it stays as it is, the sticks do nothing to it, his hands are free; the left stick pushed all
    // the way for 0.4 s takes it again. Head steering (#4784 835): off unless he turns it on, kept on this device.
    this.hold = false; this.holdPush = 0;
    // How much it is turning, speeding up or slowing, climbing or diving now (0-1): the comfort ring closes with it.
    this.motion = 0; this.lastYaw = 0; this.lastSpeed = 0; this.lastY = 0;
    try { this.headSteer = localStorage.getItem('avatarx.vehicle.headSteer') === '1'; } catch { this.headSteer = false; }
  }

  setHold(on) {
    this.hold = !!on; this.holdPush = 0; this.speed = 0; this.vy = 0; this.in.go = 0; this.in.steer = 0; this.in.rise = 0;
    this.h.note?.(`${this.c.title}: ${this.hold ? 'held where it is (hands free)' : 'his to drive again'}`);
    return this.hold;
  }
  setHeadSteer(on) {
    this.headSteer = !!on;
    try { localStorage.setItem('avatarx.vehicle.headSteer', this.headSteer ? '1' : '0'); } catch { /* private window */ }
    this.h.note?.(`${this.c.title}: head steering ${this.headSteer ? 'on' : 'off'}`);
    return this.headSteer;
  }
  // Seat i's cushion in the world (0 front left: his; 1 front right; 2, 3 behind) and its front's yaw.
  seatAt(i) {
    if (!this.g) return null;
    this.g.updateMatrixWorld(true);
    const [x, z] = this.c.seats[i] || this.c.seats[0], e = this.g.matrixWorld.elements;
    return { pos: this.g.localToWorld(new THREE.Vector3(x, (this.c.deck || 0) + this.c.seat, z)), fwd: new THREE.Vector3(-e[8], 0, -e[10]).normalize() };
  }

  get c() { return CLASSES[this.cls] || CLASSES.craft; }
  get shown() { return !!this.g?.parent; }
  get craft() { return this.cls === 'craft'; }

  // In front of him, on the ground there, facing the way he looks. The saucer comes 3.5 m off (it is 3.4 m across).
  spawn(cls = 'craft', ahead = cls === 'craft' ? 3.5 : 2) {
    const sp = this.h.space?.(), cam = this.h.head?.();
    if (!sp || !cam) return false;
    this.away();
    this.cls = CLASSES[cls] ? cls : 'craft';
    this.parts = this.cls === 'craft' ? buildCraft(this.c) : buildCube(this.c);
    this.g = this.parts.g;
    this.g.traverse((o) => { o.raycast = () => {}; o.userData.vehicle = true; });
    sp.updateMatrixWorld(true);
    const e = cam.matrixWorld.elements, hp = new THREE.Vector3(e[12], e[13], e[14]), look = new THREE.Vector3(-e[8], 0, -e[10]);
    if (look.lengthSq() < 1e-6) look.set(0, 0, -1);
    look.normalize();
    const feet = this.h.rig().getWorldPosition(new THREE.Vector3()).y;
    const at = hp.clone().addScaledVector(look, ahead); at.y = feet;
    const gy = this.h.ground?.(at.clone().setY(feet + 1.2), feet);
    if (gy != null) at.y = gy;
    const to = sp.worldToLocal(at.clone().add(look)), p = sp.worldToLocal(at.clone());
    this.g.position.copy(p);
    if (this.craft) this.g.position.y += this.c.ride;
    this.g.rotation.y = Math.atan2(-(to.x - p.x), -(to.z - p.z));   // its -Z along his look
    sp.add(this.g);
    this.speed = 0; this.vy = 0; this.wantY = null; this.mode = 'drive'; this.t = { wheels: 1, pods: 0 }; this.depth = 0;
    this.show();
    this.h.note?.(`${this.c.title}: put ${ahead} m in front of him`);
    return true;
  }

  // Tests: put it at a world point (its hull's bottom there), facing yaw.
  putAt(at, yaw) { if (!this.g) return false; const sp = this.g.parent; sp.updateMatrixWorld(true); this.g.position.copy(sp.worldToLocal(at.clone())); if (yaw != null) this.g.rotation.y = yaw; this.vy = 0; this.wantY = null; return true; }

  away() { if (this.driving) this.leave(); if (this.g) this.g.removeFromParent(); this.g = null; this.speed = 0; }
  clear() { this.driving = false; this.seatObj = null; if (this.g) this.g.removeFromParent(); this.g = null; this.speed = 0; this.anchor = null; }

  // The ray on it (asked of its own box: nothing else meets it).
  hitBy(ray) {
    if (!this.shown || !ray?.ray) return false;
    this.g.updateMatrixWorld(true);
    const [w, h, d] = this.c.size, inv = new THREE.Matrix4().copy(this.g.matrixWorld).invert(), r = ray.ray.clone().applyMatrix4(inv);
    const lo = this.craft ? -0.5 : 0;
    const p = r.intersectBox(new THREE.Box3(new THREE.Vector3(-w / 2, lo, -d / 2), new THREE.Vector3(w / 2, h + 0.05, d / 2)), new THREE.Vector3());
    return !!p && p.distanceTo(r.origin) < 12;
  }

  // Drive, fly or water: what it says is why when it cannot (no water under it).
  setMode(m) {
    if (!this.craft || !MODES[m]) return { ok: false, why: 'no such mode' };
    if (m === this.mode) return { ok: true, mode: m };
    if (m === 'water') {
      const w = this.waterHere();
      if (w == null) { this.h.note?.(`${this.c.title}: water mode refused, no water under it`); return { ok: false, why: 'no water under it: fly or drive it onto water first' }; }
    }
    // Wheels on a lake bed: no. Over water deeper than its wheels, drive waits for land.
    if (m === 'drive') {
      const top = this.waterHere(), sp = this.g.parent, w = sp.localToWorld(this.g.position.clone());
      const bed = top == null ? null : this.h.ground?.(w.clone().setY(top + 0.2), top);
      if (top != null && (bed == null || top - bed > 0.5)) { this.h.note?.(`${this.c.title}: drive mode refused over deep water`); return { ok: false, why: 'deep water under it: fly or swim it to land first' }; }
    }
    const was = this.mode; this.mode = m; this.vy = 0;
    if (m === 'water') this.depth = 0;
    this.show();
    this.h.note?.(`${this.c.title}: ${MODES[was].toLowerCase()} mode to ${MODES[m].toLowerCase()} mode`);
    return { ok: true, mode: m };
  }
  nextMode() {
    if (this.hold) return null;
    if (!this.craft) return null;
    const order = this.c.modes;
    for (let k = 1; k < order.length; k++) {
      const m = order[(order.indexOf(this.mode) + k) % order.length];
      if (this.setMode(m).ok) return m;
    }
    return null;
  }

  // Its lights and the dash for the mode (the wheels and pods move to theirs in step).
  show() {
    const P = this.parts;
    if (!this.craft || !P) return;
    P.headL.visible = this.mode === 'drive';
    P.flyL.visible = this.mode === 'fly';
    P.podLight.visible = this.mode === 'water';
    const col = { drive: 0xffd27f, fly: 0x7fe3ff, water: 0x3fe0ff }[this.mode];
    P.rim.material.emissive.setHex(col); P.domeRing.material.emissive.setHex(col);
    const g = P.dash.cv.getContext('2d');
    g.fillStyle = '#05070d'; g.fillRect(0, 0, 256, 64);
    g.fillStyle = `#${col.toString(16).padStart(6, '0')}`; g.font = '700 36px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(MODES[this.mode].toUpperCase(), 128, 34);
    P.dash.tex.needsUpdate = true;
  }

  // He gets in: his eyes where a seated person's are in the front left seat, facing its front; the sticks drive it.
  board() {
    const rig = this.h.rig?.(), cam = this.h.head?.();
    if (!this.shown || !rig || !cam || this.driving) return false;
    const inRig = this.inRig(rig, cam);
    this.anchor = { x: inRig.x, z: inRig.z, eye: inRig.y };
    this.driving = true; this.speed = 0;
    this.place();
    this.seatObj = { pos: new THREE.Vector3(), yaw: 0, height: this.c.seat, top: null, clip: null };
    this.seatWorld();
    this.h.body?.(this.seatObj);
    this.h.note?.(`${this.c.title}: he got in (front left seat, ${MODES[this.mode]?.toLowerCase() || 'drive'} mode)`);
    return true;
  }

  // He gets out: standing by its left side, on its ground. It stays where it is.
  leave(where = 'side') {
    const rig = this.h.rig?.();
    if (!this.driving) return false;
    this.driving = false; this.speed = 0; this.seatObj = null;
    this.h.body?.(null);
    if (rig && this.g) {
      if (where === 'side') {
        const [w, , d] = this.c.size, sp = this.g.parent; sp.updateMatrixWorld(true);
        const sides = [[-(w / 2 + 0.6), 0], [w / 2 + 0.6, 0], [0, d / 2 + 0.6], [0, -(d / 2 + 0.6)]].map(([x, z]) => new THREE.Vector3(x, 0, z).applyAxisAngle(Y, this.g.rotation.y));
        const a = sp.localToWorld(this.g.position.clone());
        const clear = (v) => { if (!this.h.walk) return true; const sw = sp.localToWorld(this.g.position.clone().add(v)).sub(a); return this.h.walk(a.clone().setY(a.y + 1.5), sw.clone(), a.y).setY(0).length() > sw.length() * 0.9; };
        rig.position.add(sides.find(clear) || sides[0]);
      }
      // On the ground beside it (it may be up on its wheels, in the air or on water: where he can stand, else level).
      const sp = this.g.parent, at = sp.localToWorld(rig.position.clone());
      const gy = this.h.ground?.(at.clone().setY(at.y + 2), at.y + 1);
      rig.position.y = gy != null && this.mode === 'drive' ? sp.worldToLocal(at.setY(gy)).y : this.g.position.y - (this.craft && this.mode === 'drive' ? this.c.ride : 0);
      this.h.put?.(sp.localToWorld(rig.position.clone()).y);
    }
    this.h.note?.(`${this.c.title}: he got out${where === 'side' ? '' : ' (stepped out of it)'}`);
    return true;
  }

  inRig(rig, cam) {
    const own = this.h.headLocal?.();
    if (own) return own.clone();
    rig.updateMatrixWorld(true);
    return rig.worldToLocal(new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld));
  }

  // The sticks, this frame: the left one goes (forward and back), either one steers; the right one, up and down,
  // climbs and dives in the air and dives and comes up in the water. True while he drives.
  stick(hand, x, y) {
    if (!this.driving) return false;
    if (this.hold) {
      // Held: nothing reaches it but the left stick pushed all the way, kept there 0.4 s.
      if (hand === 'left') { this.holdPush = Math.hypot(x, y) > 0.9 ? this.holdPush + (this.dtLast || 0.016) : 0; if (this.holdPush > 0.4) this.setHold(false); }
      return true;
    }
    if (hand === 'left') { this.in.go = Math.abs(y) > 0.15 ? -y : 0; if (Math.abs(x) > 0.25) this.in.steer = x; }
    if (hand === 'right') { if (Math.abs(x) > 0.2) this.in.steer = x; if (Math.abs(y) > 0.3) this.in.rise = -y; }
    return true;
  }

  seatLocal() { const [x, z] = this.c.seats[0]; return new THREE.Vector3(x, this.c.deck || 0, z); }
  place() {
    const rig = this.h.rig(), a = this.anchor, g = this.g;
    rig.rotation.set(0, g.rotation.y, 0);
    const off = new THREE.Vector3(a.x, 0, a.z).applyEuler(rig.rotation), s = this.seatLocal(), seat = new THREE.Vector3(s.x, 0, s.z).applyAxisAngle(Y, g.rotation.y);
    rig.position.set(g.position.x + seat.x - off.x, g.position.y + s.y + this.c.seat + EYES - a.eye, g.position.z + seat.z - off.z);
  }
  seatWorld() {
    if (!this.seatObj || !this.g) return;
    this.g.updateMatrixWorld(true);
    const e = this.g.matrixWorld.elements;
    this.seatObj.pos.copy(this.g.localToWorld(this.seatLocal()));
    this.seatObj.yaw = Math.atan2(-e[8], -e[10]);
  }

  // Water's top under it now (world), else null.
  waterHere() {
    if (!this.g) return null;
    const sp = this.g.parent; sp.updateMatrixWorld(true);
    const w = sp.localToWorld(this.g.position.clone());
    return this.h.water?.(w, w.y) ?? null;
  }

  step(dt) {
    if (!this.shown) return;
    // A long frame is a short step (#4784 838/839: the lake room runs at 20-25 fps in his headset with frames up to
    // 7 s; each was one step, so a turn spun it round and round and a stride went into the hill). It goes slower
    // through a hitch, never further.
    dt = Math.min(dt, 0.05);
    this.clock += dt;
    this.animate(dt);
    if (!this.driving) {
      this.in.go = 0; this.in.steer = 0; this.in.rise = 0;
      // Not driven, the saucer keeps to its mode: it settles on its wheels, hovers, or floats.
      if (this.craft) this.settle(dt);
      return;
    }
    const cam = this.h.head?.(), rig = this.h.rig();
    if (cam) {
      const inRig = this.inRig(rig, cam);
      if (Math.hypot(inRig.x - this.anchor.x, inRig.z - this.anchor.z) > 0.9) { this.leave('walked'); return; }
    }
    const c = this.c, mode = this.craft ? this.mode : 'drive';
    this.dtLast = dt;
    if (this.hold) { this.in.go = 0; this.in.steer = 0; this.in.rise = 0; this.speed = 0; }
    // Head steering, when he has turned it on: his look off its front turns it, his look up or down climbs or dives.
    else if (this.headSteer && cam) {
      const e = cam.matrixWorld.elements, look = new THREE.Vector3(-e[8], -e[9], -e[10]), f = this.seatAt(0).fwd;
      const off = Math.atan2(f.x * look.z - f.z * look.x, f.x * look.x + f.z * look.z);
      if (Math.abs(off) > 0.25 && !this.in.steer) this.in.steer = THREE.MathUtils.clamp((Math.abs(off) - 0.25) * Math.sign(off) * 1.6, -1, 1);
      const up = Math.asin(THREE.MathUtils.clamp(look.y, -1, 1));
      if (mode !== 'drive' && Math.abs(up) > 0.3 && !this.in.rise) this.in.rise = THREE.MathUtils.clamp((Math.abs(up) - 0.3) * Math.sign(up) * 2, -1, 1);
    }
    const max = mode === 'fly' ? c.fly.max : mode === 'water' ? c.water.max : c.max;
    const want = this.in.go >= 0 ? this.in.go * max : this.in.go * c.reverse;
    const rate = Math.abs(want) < Math.abs(this.speed) || Math.sign(want) !== Math.sign(this.speed) ? c.brake : c.accel * (mode === 'fly' ? 1.5 : 1);
    this.speed += THREE.MathUtils.clamp(want - this.speed, -rate * dt, rate * dt);
    if (Math.abs(this.speed) < 0.01 && !want) this.speed = 0;
    // The saucer on its wheels steers like a car: by how fast it goes (a slow pivot when nearly still); in the air and
    // the water, and the cube always, it turns on the spot.
    const grip = mode === 'drive' && this.craft ? Math.max(0.3, Math.min(1, Math.abs(this.speed) / 4)) : 1;
    // The turn eases in and out (a quarter second), never a snap to full lock: a sudden spin is what makes him sick.
    this.steerNow = (this.steerNow || 0) + ((this.in.steer || 0) - (this.steerNow || 0)) * Math.min(1, dt * (this.craft ? 5 : 60));
    this.g.rotation.y -= this.steerNow * c.turn * grip * dt * (this.speed < -0.2 ? -1 : 1);
    if (mode === 'drive') this.drive(dt); else if (mode === 'fly') this.fly(dt); else this.swim(dt);
    this.lastSteer = this.in.steer;
    {
      const yawRate = Math.abs(Math.atan2(Math.sin(this.g.rotation.y - this.lastYaw), Math.cos(this.g.rotation.y - this.lastYaw))) / dt;
      const accel = Math.abs(this.speed - this.lastSpeed) / dt, climb = Math.abs(this.g.position.y - this.lastY) / dt;
      const want = Math.min(1, yawRate / 0.9 + accel / 8 + climb / 5);
      this.motion += (want - this.motion) * Math.min(1, dt * (want > this.motion ? 8 : 3));
      this.lastYaw = this.g.rotation.y; this.lastSpeed = this.speed; this.lastY = this.g.position.y;
    }
    this.in.go = 0; this.in.steer = 0; this.in.rise = 0;
    this.place();
    this.seatWorld();
  }

  // Where its next step takes it (world), as far as the room lets: walls stop it. On the ground the room's own walk
  // rule; in the air and the water, a ray along the way at its middle height.
  stepTo(rule) {
    const sp = this.g.parent, c = this.c; sp.updateMatrixWorld(true);
    const fwd = new THREE.Vector3(0, 0, -1).applyAxisAngle(Y, this.g.rotation.y);
    const a = sp.localToWorld(this.g.position.clone()), b = sp.localToWorld(this.g.position.clone().addScaledVector(fwd, this.speed * this.dt));
    const stepW = b.clone().sub(a);
    let ok = stepW;
    const feet = a.y - (this.craft ? c.ride : 0);
    if (rule === 'walk') ok = this.h.walk ? this.h.walk(a.clone().setY(feet + (c.deck || 0) + c.seat + EYES), stepW.clone(), feet) : stepW;
    else if (stepW.lengthSq() > 1e-10) {
      const dir = stepW.clone().normalize(), half = c.size[0] / 2;
      for (const up of [0.3, 1.2]) {
        const hit = this.h.cast?.(a.clone().setY(a.y + up), dir, stepW.length() + half + 0.3);
        if (hit) { ok = new THREE.Vector3(); break; }
      }
    }
    if (ok.lengthSq() < stepW.lengthSq() * 0.25 && stepW.lengthSq() > 1e-10) this.speed *= 0.5;
    return { a, to: a.clone().add(ok), ok };
  }

  // The ground under a world point, solid (a tree's leaves and the agents are not), looked for from `from` down
  // `far` metres: its height, or null. Water is not ground for its wheels.
  groundUnder(at, from, far) {
    const hit = this.h.cast?.(at.clone().setY(from), new THREE.Vector3(0, -1, 0), far);
    if (!hit || hit.normal.y < 0.5) return hit ? null : (this.h.cast ? null : this.h.ground?.(at.clone().setY(from), from - 1.2) ?? null);
    const wy = this.h.water?.(at, hit.point.y + 0.5);
    return wy != null && wy >= hit.point.y - 0.05 ? null : hit.point.y;
  }

  drive(dt) {
    this.dt = dt;
    const sp = this.g.parent, c = this.c;
    if (!this.craft) return this.driveCube(dt);
    sp.updateMatrixWorld(true);
    const w = sp.localToWorld(this.g.position.clone()), base = w.y - c.ride;
    // Off the ground (just out of fly mode, or over a drop it came off): it falls onto its wheels.
    const here = this.groundUnder(w, base + 1.2, 60);
    if (here != null && base > here + 0.05) {
      this.vy -= 9.8 * dt; const y = Math.max(here + c.ride, w.y + this.vy * dt);
      if (y <= here + c.ride + 1e-3) this.vy = 0;
      this.g.position.y = sp.worldToLocal(w.setY(y)).y;
      if (this.vy < -0.5) return;
    } else this.vy = 0;
    // Every step: the ground where it is going, and a little ahead of that. None, a drop over 2.5 m, water, or a
    // rise of more than 0.6 m in one step (a wall, a cliff face): it stops there. Else it goes, its wheels on that ground.
    let ground = here;
    if (this.speed) {
      const { to, ok } = this.stepTo('walk');
      const dirW = ok.lengthSq() > 1e-9 ? ok.clone().setY(0).normalize() : new THREE.Vector3(0, 0, -1).applyAxisAngle(Y, this.g.rotation.y).multiplyScalar(Math.sign(this.speed));
      const gy = this.groundUnder(to, base + 1.4, 4.5), ahead = to.clone().addScaledVector(dirW, c.size[2] / 2 + 0.3), ay = this.groundUnder(ahead, base + 1.6, 4.5);
      const wet = this.h.water?.(ahead, base + 1) != null && (ay == null || (this.h.water?.(ahead, base + 1) ?? -1e9) > ay + 0.15);
      const why = gy == null || ay == null ? 'an edge' : wet ? 'the water (water mode floats it)' : gy > base + 0.6 || ay > base + 1.4 ? 'something too steep' : '';
      if (why) { this.speed = 0; if (!this.edged) this.h.note?.(`${c.title}: stopped at ${why}`); this.edged = true; }
      else { this.edged = false; const p = sp.worldToLocal(to); this.g.position.x = p.x; this.g.position.z = p.z; ground = gy; }
    }
    // Its wheels on the ground: eased onto it, never under it.
    if (ground != null && this.vy === 0) {
      const at = sp.localToWorld(this.g.position.clone()), want = ground + c.ride;
      let y = at.y + (want - at.y) * Math.min(1, dt * 12);
      if (y < want - 0.03) y = want - 0.03;
      this.g.position.y = sp.worldToLocal(at.setY(y)).y;
    }
    this.wantY = null;
  }

  // The clear cube (the first vehicle): as it was.
  driveCube(dt) {
    const sp = this.g.parent, c = this.c;
    if (this.speed) {
      const { a, to, ok } = this.stepTo('walk');
      const now = performance.now();
      let edge = false;
      if (now - this.groundAt > 90) {
        this.groundAt = now;
        const dirW = ok.lengthSq() > 1e-9 ? ok.clone().setY(0).normalize() : new THREE.Vector3();
        const base = a.y, reach = 0.9;
        const gy = this.h.ground?.(to.clone().setY(base + 1.2), base), ahead = to.clone().addScaledVector(dirW, reach), ay = this.h.ground?.(ahead.clone().setY(base + 1.2), base);
        edge = gy == null || gy < base - 2.5 || ay == null || ay < base - 2.5;
        if (!edge) this.wantY = sp.worldToLocal(new THREE.Vector3(to.x, gy, to.z)).y;
        else if (!this.edged) this.h.note?.(`${c.title}: stopped at an edge`);
        this.edged = edge;
      }
      if (edge) this.speed = 0;
      else { const p = sp.worldToLocal(to); this.g.position.x = p.x; this.g.position.z = p.z; }
    }
    if (this.wantY != null) this.g.position.y += (this.wantY - this.g.position.y) * Math.min(1, dt * 10);
  }

  fly(dt) {
    this.dt = dt;
    const sp = this.g.parent, c = this.c, F = c.fly;
    // Its sticks only, and smooth (#4784 833, the owner: "make the flying less blocky"): what is under it is solid
    // ground, a roof or a rock, never a tree's leaves (it hopped up and down over each pine), and when that comes up
    // it eases up over it rather than jumping; something ahead in the air, it climbs over it, still going.
    let climb = (this.in.rise || 0) * F.climb, blocked = false;
    if (this.speed) {
      const { to, ok } = this.stepTo('ray'); blocked = ok.lengthSq() < 1e-12;
      if (!blocked) { const p = sp.worldToLocal(to); this.g.position.x = p.x; this.g.position.z = p.z; }
    }
    const w = sp.localToWorld(this.g.position.clone());
    const under = this.h.cast?.(w.clone().setY(w.y + 0.3), new THREE.Vector3(0, -1, 0), F.ceiling + 50), wy = this.h.water?.(w, w.y);
    const gy = under ? under.point.y : null, floor = Math.max(gy ?? -1e9, wy ?? -1e9);
    if (blocked) climb = Math.max(climb, F.climb);
    if (floor > -1e8 && w.y < floor + F.floor) climb = Math.max(climb, Math.min(F.climb * 1.5, (floor + F.floor - w.y) * 8));
    this.vy += (climb - this.vy) * Math.min(1, dt * 4);
    let y = w.y + this.vy * dt;
    if (floor > -1e8) { y = Math.max(y, floor + 0.25); y = Math.min(y, Math.max(w.y, floor + F.ceiling)); }
    // A ceiling over it (a cave, a roof): no higher than under it.
    if (this.vy > 0) { const up = this.h.cast?.(w.clone().setY(w.y + c.size[1] - 0.2), new THREE.Vector3(0, 1, 0), this.vy * dt + 0.3); if (up) { y = w.y; this.vy = 0; } }
    this.g.position.y = sp.worldToLocal(w.setY(y)).y;
  }

  swim(dt) {
    this.dt = dt;
    const sp = this.g.parent, c = this.c, W = c.water;
    const here = sp.localToWorld(this.g.position.clone());
    if (this.speed) {
      const { a, to } = this.stepTo('ray');
      // Water ahead too, or it stops at the shore.
      const dir = to.clone().sub(a).setY(0); if (dir.lengthSq() > 1e-10) dir.normalize();
      const ahead = to.clone().addScaledVector(dir, c.size[2] / 2), wa = this.h.water?.(ahead, here.y + 2);
      if (wa == null) { this.speed = 0; if (!this.shored) this.h.note?.(`${c.title}: at the shore (drive or fly it out)`); this.shored = true; }
      else { this.shored = false; const p = sp.worldToLocal(to); this.g.position.x = p.x; this.g.position.z = p.z; }
    }
    const w = sp.localToWorld(this.g.position.clone()), top = this.h.water?.(w, w.y + 2);
    if (top == null) return;
    // How deep it goes: the right stick takes it down and up, no lower than a little over the bed.
    const bed = this.h.ground?.(w.clone().setY(top), top + 0.1);
    const most = bed != null ? Math.max(0, top - W.draft - (bed + W.bed)) : 30;
    this.depth = THREE.MathUtils.clamp(this.depth - (this.in.rise || 0) * W.dive * dt, 0, most);
    const bob = this.depth < 0.05 ? Math.sin(this.clock * 1.6) * 0.04 : 0;
    const y = top - W.draft - this.depth + bob;
    this.g.position.y += (sp.worldToLocal(w.setY(y)).y - this.g.position.y) * Math.min(1, dt * 4);
  }

  // Not driven: in drive mode down onto its wheels; in water mode on the water; flying, it hovers where it is.
  settle(dt) {
    const sp = this.g.parent, c = this.c; sp.updateMatrixWorld(true);
    const w = sp.localToWorld(this.g.position.clone());
    if (this.mode === 'drive') {
      const gy = this.groundUnder(w, w.y - c.ride + 1.2, 60);
      if (gy != null && Math.abs(w.y - (gy + c.ride)) > 0.01) {
        this.vy = w.y > gy + c.ride ? this.vy - 9.8 * dt : 0;
        this.g.position.y = sp.worldToLocal(w.setY(Math.max(gy + c.ride, w.y + this.vy * dt))).y;
      }
      this.unsink();
    } else if (this.mode === 'water') { this.in.rise = 0; this.dt = dt; this.swim(dt); }
  }

  // The parts in step with the mode and its going: wheels fold, pods come out, springs, spin, lights blink, it banks.
  animate(dt) {
    const P = this.parts;
    if (!this.craft || !P) return;
    const k = Math.min(1, dt / 0.9);
    this.t.wheels += ((this.mode === 'drive' ? 1 : 0) - this.t.wheels) * Math.min(1, k * 3);
    this.t.pods += ((this.mode === 'water' ? 1 : 0) - this.t.pods) * Math.min(1, k * 3);
    const tw = ease(THREE.MathUtils.clamp(this.t.wheels, 0, 1)), tp = ease(THREE.MathUtils.clamp(this.t.pods, 0, 1));
    const sp = this.g.parent; sp?.updateMatrixWorld(true);
    // Suspension: each wheel reaches for the ground under it (none: hangs at full stretch), within its travel.
    const c = this.c;
    let pitch = 0, roll = 0;
    if (this.mode === 'drive' && sp && (!this.suspAt || performance.now() - this.suspAt > 90)) {
      this.suspAt = performance.now();
      this.g.updateMatrixWorld(true);
      for (const wh of P.wheels) {
        // Its ground against the level the hull rides over (ride under the hull): higher pushes the wheel up.
        const at = this.g.localToWorld(new THREE.Vector3(wh.userData.x * 0.95, 0, wh.userData.z * 0.95)), level = at.y - c.ride;
        const gy = this.h.ground?.(at.clone().setY(at.y + 0.6), level + 0.3);
        wh.userData.want = gy == null ? -0.12 : THREE.MathUtils.clamp(gy - level, -0.12, 0.15);
      }
    }
    for (const wh of P.wheels) {
      const u = wh.userData;
      u.comp += ((u.want ?? 0) - u.comp) * Math.min(1, dt * 12);
      wh.rotation.z = (1 - tw) * u.side * (Math.PI / 2) * 0.98;   // folded flat under the hull, out to the side
      wh.scale.setScalar(0.25 + 0.75 * tw);
      u.hub.position.y = -c.strut + (tw > 0.95 ? u.comp : 0);
      u.spin.rotation.x -= (this.speed / c.wheel) * dt;
      wh.visible = tw > 0.02;
    }
    if (this.mode === 'drive') {
      const [fl, fr, bl, br] = P.wheels.map((w) => w.userData.comp);
      pitch = THREE.MathUtils.clamp(((fl + fr) - (bl + br)) / 2 / 1.9, -0.25, 0.25);
      roll = THREE.MathUtils.clamp(((fr + br) - (fl + bl)) / 2 / 1.9, -0.25, 0.25);
    }
    // Banks into a turn in the air, rocks a little on the water.
    if (this.mode === 'fly') { roll = -(this.lastSteer || 0) * 0.25 * Math.min(1, Math.abs(this.speed) / 4); pitch = -this.vy * 0.04 + this.speed * 0.006; }
    if (this.mode === 'water' && this.depth < 0.05) { roll = Math.sin(this.clock * 1.3) * 0.03; pitch = Math.sin(this.clock * 1.1 + 1) * 0.025; }
    P.body.rotation.x += (pitch - P.body.rotation.x) * Math.min(1, dt * 6);
    P.body.rotation.z += (roll - P.body.rotation.z) * Math.min(1, dt * 6);
    for (const p of P.pods) {
      const u = p.userData; p.position.lerpVectors(u.home, u.far, tp); p.scale.setScalar(0.2 + 0.8 * tp); p.visible = tp > 0.02;
      u.screw.rotation.z += (2 + Math.abs(this.speed) * 3) * dt * (this.mode === 'water' ? 1 : 0);
    }
    P.strobe.visible = this.mode === 'fly' && (this.clock % 1.2) < 0.12;
    P.under.material.opacity = 0.35 + 0.25 * Math.sin(this.clock * 3);
  }

  snapshot() {
    if (!this.shown) return { shown: false, driving: false };
    this.g.updateMatrixWorld(true);
    const w = this.g.getWorldPosition(new THREE.Vector3()), P = this.parts;
    const out = { shown: true, driving: this.driving, cls: this.cls, at: w.toArray().map((v) => +v.toFixed(3)), yaw: +this.g.rotation.y.toFixed(3), speed: +this.speed.toFixed(2) };
    if (!this.craft) return out;
    const sp = this.g.parent, gy = this.h.ground?.(w.clone().setY(w.y + 0.5), w.y), wy = this.h.water?.(w, w.y + 2);
    const wheelsDown = P.wheels.map((x) => +x.userData.comp.toFixed(3));
    return { ...out, mode: this.mode, seats: this.c.seats.length, wheels: +this.t.wheels.toFixed(2), pods: +this.t.pods.toFixed(2), depth: +this.depth.toFixed(2),
      above_ground: gy == null ? null : +(w.y - gy).toFixed(2), water_top: wy == null ? null : +wy.toFixed(2),
      lights: { head: P.headL.visible, fly: P.flyL.visible, pods: P.podLight.visible }, tilt: [+P.body.rotation.x.toFixed(3), +P.body.rotation.z.toFixed(3)], springs: wheelsDown, space: !!sp, hold: this.hold, head_steer: this.headSteer, motion: +this.motion.toFixed(2) };
  }
}
