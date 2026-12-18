// The first vehicle (#4784 796, the owner: "we start with a chair, so I sit in it... just a cube, clear cube with a
// chair"): a clear cabin with a chair in it that he gets into and drives. The simplest thing that is still a vehicle,
// and the first of several classes: a class is a model (build) and its handling numbers (CLASSES).
// In VR only. It lives in the space that holds his rig and the room (h.space()), so it keeps its place when the room
// is turned. Nothing collides with it and no ray meets it (its own box is asked: hitBy).
import * as THREE from 'three';

export const CLASSES = {
  cube: { title: 'Clear cube', max: 8, reverse: 3, accel: 4, brake: 7, turn: 1.3, seat: 0.45, size: [1.3, 1.5, 1.6] },
};
const EYES = 0.78;   // seated eyes above the seat
const Y = new THREE.Vector3(0, 1, 0);

function build(c) {
  const g = new THREE.Group(), [w, h, d] = c.size;
  const flat = (color, o = {}) => new THREE.MeshBasicMaterial({ color, ...o });
  const box = (x, y, z, m) => new THREE.Mesh(new THREE.BoxGeometry(x, y, z), m);
  const floor = box(w, 0.05, d, flat(0x1b2433)); floor.position.y = 0.025;
  const glassGeo = new THREE.BoxGeometry(w, h, d);
  const glass = new THREE.Mesh(glassGeo, flat(0x9fd8ff, { transparent: true, opacity: 0.09, side: THREE.DoubleSide, depthWrite: false })); glass.position.y = 0.05 + h / 2; glass.renderOrder = 5;
  const edges = new THREE.LineSegments(new THREE.EdgesGeometry(glassGeo), new THREE.LineBasicMaterial({ color: 0x7fe3ff, transparent: true, opacity: 0.85 })); edges.position.copy(glass.position);
  // The chair: he faces -Z (the front), its back behind him.
  const seat = box(0.5, 0.08, 0.5, flat(0x3a4a66)); seat.position.set(0, c.seat - 0.04, 0.02);
  const back = box(0.5, 0.62, 0.08, flat(0x2c3950)); back.position.set(0, c.seat + 0.31, 0.29);
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, c.seat - 0.08, 12), flat(0x10151f)); post.position.set(0, 0.05 + (c.seat - 0.08) / 2, 0.02);
  const armL = box(0.06, 0.05, 0.4, flat(0x2c3950)); armL.position.set(-0.28, c.seat + 0.2, 0.04);
  const armR = armL.clone(); armR.position.x = 0.28;
  // Its nose: a lit bar along the front of the floor, so which way it goes reads from outside.
  const nose = box(w * 0.7, 0.03, 0.06, flat(0x7fe3ff)); nose.position.set(0, 0.065, -d / 2 + 0.06);
  g.add(floor, glass, edges, seat, back, post, armL, armR, nose);
  g.traverse((o) => { o.raycast = () => {}; o.userData.vehicle = true; o.frustumCulled = false; });
  return g;
}

export class Vehicle {
  // h: { space() -> the group his rig and the room are in (null out of VR), rig() -> his rig, head() -> his headset's
  //      camera, walk(at, step, feet) -> the step the room allows (world), ground(at, feet) -> the floor's height under
  //      a world point or null, body(seat|null) -> his own body seated ({pos, yaw, height, top} in the world, kept up
  //      to date here) or standing, note(text) }
  constructor(h) { this.h = h; this.g = null; this.cls = 'cube'; this.driving = false; this.speed = 0; this.in = { go: 0, steer: 0 }; this.anchor = null; this.groundAt = 0; this.wantY = null; this.seatObj = null; }

  get c() { return CLASSES[this.cls] || CLASSES.cube; }
  get shown() { return !!this.g?.parent; }

  // In front of him, on the ground there, facing the way he looks.
  spawn(cls = 'cube', ahead = 2) {
    const sp = this.h.space?.(), cam = this.h.head?.();
    if (!sp || !cam) return false;
    this.away();
    this.cls = CLASSES[cls] ? cls : 'cube';
    this.g = build(this.c);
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
    this.g.rotation.y = Math.atan2(-(to.x - p.x), -(to.z - p.z));   // its -Z along his look
    sp.add(this.g);
    this.speed = 0; this.wantY = null;
    this.h.note?.(`${this.c.title}: put ${ahead} m in front of him`);
    return true;
  }

  away() { if (this.driving) this.leave(); if (this.g) this.g.removeFromParent(); this.g = null; this.speed = 0; }
  clear() { this.driving = false; this.seatObj = null; if (this.g) this.g.removeFromParent(); this.g = null; this.speed = 0; this.anchor = null; }

  // The ray on its cabin (asked of its own box: nothing else meets it).
  hitBy(ray) {
    if (!this.shown || !ray?.ray) return false;
    this.g.updateMatrixWorld(true);
    const [w, h, d] = this.c.size, inv = new THREE.Matrix4().copy(this.g.matrixWorld).invert(), r = ray.ray.clone().applyMatrix4(inv);
    const p = r.intersectBox(new THREE.Box3(new THREE.Vector3(-w / 2, 0, -d / 2), new THREE.Vector3(w / 2, h + 0.05, d / 2)), new THREE.Vector3());
    return !!p && p.distanceTo(r.origin) < 12;
  }

  // He gets in: his eyes where a seated person's are, facing its front; the sticks drive it from here.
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
    this.h.note?.(`${this.c.title}: he got in`);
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
        // Its left side, else whichever side is clear (a wall or a table there: the room's own walk rule says).
        const [w, , d] = this.c.size, sp = this.g.parent; sp.updateMatrixWorld(true);
        const sides = [[-(w / 2 + 0.6), 0], [w / 2 + 0.6, 0], [0, d / 2 + 0.6], [0, -(d / 2 + 0.6)]].map(([x, z]) => new THREE.Vector3(x, 0, z).applyAxisAngle(Y, this.g.rotation.y));
        const a = sp.localToWorld(this.g.position.clone());
        const clear = (v) => { if (!this.h.walk) return true; const sw = sp.localToWorld(this.g.position.clone().add(v)).sub(a); return this.h.walk(a.clone().setY(a.y + 1.5), sw.clone(), a.y).setY(0).length() > sw.length() * 0.9; };
        rig.position.add(sides.find(clear) || sides[0]);
      }
      rig.position.y = this.g.position.y;
      this.h.put?.(this.g.getWorldPosition(new THREE.Vector3()).y);   // put there on purpose: no drop through a ground the look down misses
    }
    this.h.note?.(`${this.c.title}: he got out${where === 'side' ? '' : ' (stepped out of it)'}`);
    return true;
  }

  // His head in his own real room (the rig's space). From the page's own camera when it rides the rig: the headset
  // camera's world matrix is last frame's, and against a rig this code has just moved it read as metres off the seat.
  inRig(rig, cam) {
    const own = this.h.headLocal?.();
    if (own) return own.clone();
    rig.updateMatrixWorld(true);
    return rig.worldToLocal(new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld));
  }

  // The sticks, this frame: the left one goes (forward and back), either one steers. True while he drives.
  stick(hand, x, y) {
    if (!this.driving) return false;
    if (hand === 'left') { this.in.go = Math.abs(y) > 0.15 ? -y : 0; if (Math.abs(x) > 0.25) this.in.steer = x; }
    if (hand === 'right' && Math.abs(x) > 0.2) this.in.steer = x;
    return true;
  }

  // His rig set from the vehicle: the place in his real room he got in at stays over the seat, so he can lean.
  place() {
    const rig = this.h.rig(), a = this.anchor, g = this.g;
    rig.rotation.set(0, g.rotation.y, 0);
    const off = new THREE.Vector3(a.x, 0, a.z).applyEuler(rig.rotation), seat = new THREE.Vector3(0, 0, 0.02).applyAxisAngle(Y, g.rotation.y);
    rig.position.set(g.position.x + seat.x - off.x, g.position.y + this.c.seat + EYES - a.eye, g.position.z + seat.z - off.z);
  }
  seatWorld() {
    if (!this.seatObj || !this.g) return;
    this.g.updateMatrixWorld(true);
    const e = this.g.matrixWorld.elements;
    this.seatObj.pos.copy(this.g.localToWorld(new THREE.Vector3(0, 0, 0.02)));
    this.seatObj.yaw = Math.atan2(-e[8], -e[10]);   // the way it faces (its -Z), in the world
  }

  step(dt) {
    if (!this.shown) return;
    const sp = this.g.parent, c = this.c;
    if (!this.driving) { this.in.go = 0; this.in.steer = 0; return; }
    // Stepped out of it in his real room (0.9 m from the seat): he is out, where he stands.
    const cam = this.h.head?.(), rig = this.h.rig();
    if (cam) {
      const inRig = this.inRig(rig, cam);
      if (Math.hypot(inRig.x - this.anchor.x, inRig.z - this.anchor.z) > 0.9) { this.leave('walked'); return; }
    }
    // Its speed toward what the stick asks, sooner to stop than to go.
    const want = this.in.go >= 0 ? this.in.go * c.max : this.in.go * c.reverse;
    const rate = Math.abs(want) < Math.abs(this.speed) || Math.sign(want) !== Math.sign(this.speed) ? c.brake : c.accel;
    this.speed += THREE.MathUtils.clamp(want - this.speed, -rate * dt, rate * dt);
    if (Math.abs(this.speed) < 0.01 && !want) this.speed = 0;
    // It steers as it rolls, and turns on the spot when stood still (a first vehicle: no turning circle).
    this.g.rotation.y -= this.in.steer * c.turn * dt * (this.speed < -0.2 ? -1 : 1);
    if (this.speed) {
      sp.updateMatrixWorld(true);
      const fwd = new THREE.Vector3(0, 0, -1).applyAxisAngle(Y, this.g.rotation.y);
      const a = sp.localToWorld(this.g.position.clone()), b = sp.localToWorld(this.g.position.clone().addScaledVector(fwd, this.speed * dt));
      const stepW = b.clone().sub(a);
      const ok = this.h.walk ? this.h.walk(a.clone().setY(a.y + c.seat + EYES), stepW.clone(), a.y) : stepW;
      if (ok.lengthSq() < stepW.lengthSq() * 0.25) this.speed *= 0.5;   // against a wall: it stops
      const to = a.clone().add(ok);
      const now = performance.now();
      let edge = false;
      if (now - this.groundAt > 90) {
        this.groundAt = now;
        // The ground under where it is going, a little ahead of it. None there, or a drop of more than 2.5 m (a
        // cliff, the map's end, a slope too steep to be ground: the floor found was 900 m down): it stops short.
        const dirW = ok.lengthSq() > 1e-9 ? ok.clone().setY(0).normalize() : new THREE.Vector3();
        const gy = this.h.ground?.(to.clone().setY(a.y + 1.2), a.y), ahead = to.clone().addScaledVector(dirW, 0.9), ay = this.h.ground?.(ahead.setY(a.y + 1.2), a.y);
        edge = gy == null || gy < a.y - 2.5 || ay == null || ay < a.y - 2.5;
        if (!edge) this.wantY = sp.worldToLocal(new THREE.Vector3(to.x, gy, to.z)).y;
        else if (!this.edged) this.h.note?.(`${c.title}: stopped at an edge`);
        this.edged = edge;
      }
      if (edge) this.speed = 0;
      else { const p = sp.worldToLocal(to); this.g.position.x = p.x; this.g.position.z = p.z; }
    }
    if (this.wantY != null) this.g.position.y += (this.wantY - this.g.position.y) * Math.min(1, dt * 10);
    this.in.go = 0; this.in.steer = 0;
    this.place();
    this.seatWorld();
  }

  snapshot() {
    if (!this.shown) return { shown: false, driving: false };
    this.g.updateMatrixWorld(true);
    const w = this.g.getWorldPosition(new THREE.Vector3());
    return { shown: true, driving: this.driving, cls: this.cls, at: w.toArray().map((v) => +v.toFixed(3)), yaw: +this.g.rotation.y.toFixed(3), speed: +this.speed.toFixed(2) };
  }
}
