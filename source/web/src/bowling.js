// Bowling in a room that has lanes (set.json "bowling", #3910 9287): pick a ball up, roll it, the pins fall and
// knock each other, and they stand again for the next throw. No score.
//
// The set says where things are, in its own metres and axes:
//   bowling: { pin: {height_m, radius_m, mass_kg},
//              lanes: [{ id, foul_line: [x,y,z], direction_deg, length_m, width_m, gutter_width_m, pit_depth_m,
//                        pins: [{node?, position: [x,y,z]}] }],
//              balls: [{ node?, radius_m, mass_kg, home: [x,y,z] }] }
// sounds: {roll, hit, reset} name files in the room's zip: roll loops while a ball is on a lane (louder the faster),
// hit is the crash at the first pin, reset the pinsetter (the pins stand 1.25 s into it).
// A pin or ball with a node is the room's own mesh (origin at the pin's base centre, the ball's centre); one without
// is drawn here. Each lane is its own small rigid-body world in the lane's frame: origin at the middle of the foul
// line on the lane, +Z down the lane, +Y up. A ball let go over a lane (hands.js asks `take`) rolls in that world;
// when it reaches the pit or stops, the pins are stood up again and the ball goes home.
import * as THREE from 'three';
import * as CANNON from 'cannon-es';

const STEP = 1 / 240, RESET_AFTER = 2.5, THROW_MAX = 14, PIN_ROW = 0.2635;  // PIN_ROW: back rows sit 3 x this behind the head pin
const D = Math.PI / 180;

// A lane's ten pin spots in its own frame (a 12 inch triangle), for a lane whose set gives none.
export function pinSpots(length) {
  const out = [], s = 0.3048;
  for (let row = 0; row < 4; row++) for (let i = 0; i <= row; i++) out.push([(i - row / 2) * s, 0, length + row * PIN_ROW]);
  return out;
}

function pinMesh(h, r) {
  // The outline of a pin, base to crown, as fractions of its height and widest radius.
  const prof = [[0.42, 0], [0.5, 0.02], [0.85, 0.2], [1, 0.3], [0.9, 0.42], [0.55, 0.6], [0.4, 0.68], [0.45, 0.78], [0.55, 0.88], [0.45, 0.97], [0, 1]];
  const body = new THREE.Mesh(new THREE.LatheGeometry(prof.map(([x, y]) => new THREE.Vector2(x * r, y * h)), 20), new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.35 }));
  const band = new THREE.Mesh(new THREE.CylinderGeometry(0.42 * r, 0.47 * r, 0.035 * h, 20, 1, true), new THREE.MeshStandardMaterial({ color: 0xc8202a, roughness: 0.4 }));
  band.position.y = 0.7 * h;
  const g = new THREE.Group(); g.add(body, band); g.name = 'bowling_pin';
  g.traverse((o) => { o.castShadow = true; });
  return g;
}

function ballMesh(r, i) {
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 28, 20), new THREE.MeshStandardMaterial({ color: [0x1c2f6b, 0x7a1420, 0x1d5a3a, 0x2a2a2e][i % 4], roughness: 0.18, metalness: 0.1 }));
  m.name = 'bowling_ball'; m.castShadow = true;
  return m;
}

class Lane {
  constructor(def, pinDef, toWorld) {
    this.def = def;
    this.L = def.length_m || 18.29; this.W = def.width_m || 1.05; this.GW = def.gutter_width_m || 0.23; this.pit = def.pit_depth_m || 1;
    this.deckEnd = this.L + 3 * PIN_ROW + 0.15;       // the deck ends a little behind the back row
    this.frame = toWorld;                             // lane frame -> world
    this.inv = toWorld.clone().invert();
    const w = this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) });
    w.allowSleep = true; w.solver.iterations = 12;
    const wood = this.wood = new CANNON.Material('wood'), pin = this.pinMat = new CANNON.Material('pin'), ball = this.ballMat = new CANNON.Material('ball');
    w.addContactMaterial(new CANNON.ContactMaterial(wood, ball, { friction: 0.06, restitution: 0.05 }));
    w.addContactMaterial(new CANNON.ContactMaterial(wood, pin, { friction: 0.22, restitution: 0.3 }));
    w.addContactMaterial(new CANNON.ContactMaterial(ball, pin, { friction: 0.05, restitution: 0.68 }));
    w.addContactMaterial(new CANNON.ContactMaterial(pin, pin, { friction: 0.15, restitution: 0.65 }));
    const box = (hx, hy, hz, x, y, z) => { const b = new CANNON.Body({ mass: 0, material: wood, shape: new CANNON.Box(new CANNON.Vec3(hx, hy, hz)) }); b.position.set(x, y, z); w.addBody(b); return b; };
    const back = 3, len = this.deckEnd + back, mid = (this.deckEnd - back) / 2, half = this.W / 2, out = half + this.GW;
    box(half, 0.25, len / 2, 0, -0.25, mid);                                    // the lane and the deck (its top at 0)
    for (const s of [-1, 1]) {
      box(this.GW / 2, 0.25, len / 2, s * (half + this.GW / 2), -0.25 - 0.045, mid);   // a gutter, 4.5 cm down
      box(0.05, 0.6, (len + this.pit) / 2, s * (out + 0.05), 0.1, mid + this.pit / 2); // its outer wall, up past the pins by the deck
    }
    box(out, 0.25, this.pit / 2, 0, -0.25 - 0.25, this.deckEnd + this.pit / 2);  // the pit, a step down
    box(out, 0.8, 0.05, 0, 0.3, this.deckEnd + this.pit + 0.05);                 // its back cushion
    this.h = pinDef.height_m || 0.381; this.r = pinDef.radius_m || 0.0605; this.m = pinDef.mass_kg || 1.5;
    this.com = this.h * 0.385;                                                   // a pin's weight sits low
    this.pins = [];
    this.balls = new Set();
    this.t = 0; this.acc = 0; this.resetAt = null; this.throws = 0; this.fallen = 0;
  }

  addPin(node, at) {
    const b = new CANNON.Body({ mass: this.m, material: this.pinMat, allowSleep: true, sleepSpeedLimit: 0.08, sleepTimeLimit: 0.6, angularDamping: 0.05, linearDamping: 0.02 });
    const up = new CANNON.Quaternion().setFromAxisAngle(new CANNON.Vec3(1, 0, 0), 0);
    // A pin's own shape about its centre of mass: a narrow foot widening to the belly, the belly narrowing, the neck.
    // The narrow foot is what lets a real pin tip.
    for (const [top, bottom, from, to, seg] of [[1, 0.47, 0, 0.3, 12], [0.5, 1, 0.3, 0.6, 12], [0.45, 0.42, 0.6, 1, 8]]) {
      b.addShape(new CANNON.Cylinder(this.r * top, this.r * bottom, this.h * (to - from), seg), new CANNON.Vec3(0, this.h * (from + to) / 2 - this.com, 0), up);
    }
    const home = new CANNON.Vec3(at.x, this.com + 0.001, at.z);
    b.position.copy(home); b.sleep();
    this.world.addBody(b);
    this.pins.push({ node, body: b, home, down: false });
  }

  // world position and velocity of a ball let go: over this lane (or its approach), heading down it?
  wants(p, v) {
    const l = p.clone().applyMatrix4(this.inv), lv = v.clone().transformDirection(this.inv).multiplyScalar(v.length());
    const side = this.W / 2 + this.GW + 0.35;
    if (Math.abs(l.x) > side || l.z < -4 || l.z > this.L || l.y < -0.3 || l.y > 2.2) return null;
    if (lv.z < 0.3 && l.z < 0) return null;            // set down or tossed back on the approach: not a throw
    return { l, lv };
  }

  roll(ball, l, lv) {
    if (lv.length() > THROW_MAX) lv.setLength(THROW_MAX);
    const half = this.W / 2 + this.GW - ball.r;
    const b = ball.body = new CANNON.Body({ mass: ball.mass, material: this.ballMat, shape: new CANNON.Sphere(ball.r), linearDamping: 0.02, angularDamping: 0.02, allowSleep: false });
    b.position.set(Math.max(-half, Math.min(half, l.x)), Math.max(ball.r, l.y), l.z);
    b.velocity.set(lv.x, lv.y, lv.z);
    b.angularVelocity.set(lv.z / ball.r, 0, -lv.x / ball.r);   // rolling from the hand: none of the throw is lost to a skid
    this.world.addBody(b);
    ball.lane = this; ball.t = 0; ball.still = 0;
    this.balls.add(ball);
    this.hitHeard = false; this.resetHeard = false;
    this.resetAt = null; this.throws++;
    for (const p of this.pins) p.body.wakeUp();
  }

  // A pin is down when it leans past 30 degrees, has left its spot, or is off the deck.
  count() {
    let n = 0;
    const up = new CANNON.Vec3();
    for (const p of this.pins) {
      p.body.quaternion.vmult(CANNON.Vec3.UNIT_Y, up);
      p.down = up.y < 0.866 || p.body.position.y < this.com - 0.05 || Math.hypot(p.body.position.x - p.home.x, p.body.position.z - p.home.z) > 0.08;
      if (p.down) n++;
    }
    return n;
  }

  reset() {
    for (const p of this.pins) {
      p.body.position.copy(p.home); p.body.quaternion.set(0, 0, 0, 1);
      p.body.velocity.setZero(); p.body.angularVelocity.setZero(); p.body.sleep(); p.down = false;
    }
    this.resetAt = null;
  }

  // dt of the page's frame; done(ball) when a ball's throw is over (it goes home).
  step(dt, done) {
    if (!this.balls.size && this.resetAt == null) return false;
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= STEP) {
      this.world.step(STEP); this.acc -= STEP; this.t += STEP;
      for (const ball of this.balls) {
        const b = ball.body; ball.t += STEP;
        const speed = b.velocity.length();
        // Over when it is in the pit, has all but stopped, or, once among the pins, no longer goes forward (a ball
        // that the pins stopped rolls slowly back up the lane or along a gutter for a long time).
        const spent = b.position.z > this.L - 0.6 ? b.velocity.z < 0.4 : speed < 0.25;
        ball.still = spent ? ball.still + STEP : 0;
        if (b.position.z > this.deckEnd + 0.1 || ball.still > 0.8 || ball.t > 20 || b.position.y < -2) {
          this.balls.delete(ball); this.world.removeBody(b);
          this.fallen = this.count();
          this.resetAt = this.t + RESET_AFTER;
          done(ball, this);
        }
      }
      if (this.resetAt != null && !this.balls.size && this.t >= this.resetAt) { this.fallen = this.count(); this.last = this.fallen; this.reset(); }
    }
    return true;
  }
}

export class Bowling {
  // h: { set (StageSet), scene, goHome(node), report(kind, note), sound?(name, worldPosition, gain) }
  constructor(h) { this.h = h; this.lanes = []; this.balls = []; this.made = []; }

  get on() { return this.lanes.length > 0; }

  clear() {
    for (const o of this.made) o.parent?.remove(o);
    for (const l of this.lanes) this.h.loop?.('roll', l.def.id, 0, null);
    this.lanes = []; this.balls = []; this.made = [];
  }

  // After a room is built: its lanes, pins and balls, if it has any.
  load() {
    this.clear();
    const set = this.h.set, def = set.doc?.bowling, room = set.world;
    if (!def || !room || !Array.isArray(def.lanes)) return;
    room.updateMatrixWorld(true);
    const local = (p) => new THREE.Vector3(...p);
    const pinDef = def.pin || {};
    for (const ld of def.lanes) {
      if (!Array.isArray(ld.foul_line)) continue;
      // The lane's frame in the room: at the foul line, +Z the way the ball rolls (facing_deg as on marks: 0 looks along -Z... the set's own +Z turned by direction_deg about Y).
      const m = new THREE.Matrix4().compose(local(ld.foul_line), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (ld.direction_deg || 0) * D), new THREE.Vector3(1, 1, 1));
      const lane = new Lane(ld, pinDef, new THREE.Matrix4().multiplyMatrices(room.matrixWorld, m));
      lane.roomFrame = m;
      const inv = m.clone().invert();
      const spots = Array.isArray(ld.pins) && ld.pins.length ? ld.pins : pinSpots(lane.L).map((p) => ({ lane: p }));
      for (const s of spots) {
        const at = s.lane ? new THREE.Vector3(...s.lane) : local(s.position).applyMatrix4(inv);
        let node = s.node ? set.nodeObject(s.node) : null;
        if (!node) { node = pinMesh(lane.h, lane.r); room.add(node); this.made.push(node); }
        lane.addPin(node, at);
      }
      this.lanes.push(lane);
    }
    (def.balls || []).forEach((bd, i) => {
      const r = bd.radius_m || 0.108;
      let node = bd.node ? set.nodeObject(bd.node) : null;
      if (!node) {
        node = ballMesh(r, i); node.position.copy(local(bd.home || [0, r, 0])); room.add(node); this.made.push(node);
        node.userData.name = `bowling_ball_${i + 1}`;
      }
      node.userData.home = node.userData.home || { parent: node.parent, pos: node.position.clone(), quat: node.quaternion.clone(), scale: node.scale.clone() };
      this.balls.push({ node, r, mass: bd.mass_kg || 6.3, g: { node: bd.node || node.userData.name, label: 'bowling ball', home: true }, body: null, lane: null });
    });
    this.place();
    this.h.report?.('bowling', `${this.lanes.length} lane(s), ${this.lanes.reduce((n, l) => n + l.pins.length, 0)} pins, ${this.balls.length} balls`);
  }

  // The balls, for the hands to pick up beside the room's other things.
  grabbables() { return this.balls.filter((b) => !b.body).map((b) => ({ g: b.g, node: b.node })); }

  ballOf(node) { return this.balls.find((b) => b.node === node) || null; }

  // A ball let go at world p with velocity v: rolled if it is over a lane. True when taken.
  take(node, p, v) {
    const ball = this.ballOf(node);
    if (!ball || ball.body) return false;
    for (const lane of this.lanes) {
      const w = lane.wants(p, v);
      if (!w) continue;
      (this.h.set.world || this.h.scene).attach(node);
      lane.roll(ball, w.l, w.lv);

      return true;
    }
    return false;
  }

  // On a screen: ball i down lane k from the foul line, `aim` metres off centre at the pins, at `speed` m/s.
  bowl(k = 0, aim = 0, speed = 7.5, i = null) {
    const lane = this.lanes[k], ball = (i != null ? this.balls[i] : this.balls.find((b) => !b.body));
    if (!lane || !ball || ball.body) return false;
    (this.h.set.world || this.h.scene).attach(ball.node);
    const from = new THREE.Vector3(0, ball.r, 0.3), dir = new THREE.Vector3(aim, 0, lane.L).sub(new THREE.Vector3(0, 0, 0.3)).normalize();
    lane.roll(ball, from, dir.multiplyScalar(Math.max(2, Math.min(THROW_MAX, speed))));
    return true;
  }

  // The lane and the aim (metres off its centre at the head pin) under a world point, or null: a click on a lane or its pins.
  aimAt(world) {
    for (let k = 0; k < this.lanes.length; k++) {
      const lane = this.lanes[k], l = world.clone().applyMatrix4(lane.inv);
      if (Math.abs(l.x) <= lane.W / 2 + lane.GW && l.z > 0.5 && l.z < lane.deckEnd + lane.pit && l.y > -0.5 && l.y < 1.5) {
        return { lane: k, aim: l.x * (lane.L / Math.max(1, l.z)) };
      }
    }
    return null;
  }

  // Bodies onto their meshes.
  place() {
    const q = new THREE.Quaternion(), p = new THREE.Vector3(), pm = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1), m = new THREE.Matrix4(), s = new THREE.Vector3();
    const put = (node, body, lane, down) => {
      q.set(body.quaternion.x, body.quaternion.y, body.quaternion.z, body.quaternion.w);
      p.set(0, -down, 0).applyQuaternion(q).add(body.position);            // the mesh's origin (a pin's base) from the body's centre
      m.compose(p, q, one).premultiply(lane.frame);
      node.parent.updateWorldMatrix(true, false);
      m.premultiply(pm.copy(node.parent.matrixWorld).invert());
      const keep = node.scale.clone();
      m.decompose(node.position, node.quaternion, s);
      node.scale.copy(keep);
    };
    for (const lane of this.lanes) {
      for (const pin of lane.pins) put(pin.node, pin.body, lane, lane.com);
      for (const ball of lane.balls) put(ball.node, ball.body, lane, 0);
    }
  }

  update(dt) {
    let moved = false;
    for (const lane of this.lanes) {
      const before = lane.count ? lane.pins.filter((p) => p.down).length : 0;
      const live = lane.step(dt, (ball, ln) => {
        ball.body = null; ball.lane = null;
        this.h.goHome(ball.node);
        this.h.report?.('bowling', `throw ${ln.throws}: ${ln.fallen} of ${ln.pins.length} pins down`);
      });
      if (live) {
        moved = true;
        const now = lane.count();
        // The crash, once a throw, at the first pin to go.
        if (now > before && lane.balls.size && !lane.hitHeard) { lane.hitHeard = true; this.h.sound?.('hit', lane.pins[0].node.getWorldPosition(new THREE.Vector3()), 1); }
      }
      // The ball's rumble while one is on the lane, louder the faster it goes.
      const ball = [...lane.balls][0];
      const speed = ball?.body ? ball.body.velocity.length() : 0;
      if (speed > 0.3 || lane.rumble) { lane.rumble = speed > 0.3; this.h.loop?.('roll', lane.def.id, lane.rumble ? Math.min(1, 0.25 + speed / 9) : 0, ball?.node?.getWorldPosition(new THREE.Vector3()) || null); }
      // The pinsetter: its sound starts 1.25 s before the pins stand (they touch down 1.25 s into it).
      if (lane.resetAt != null && !lane.resetHeard && lane.t >= lane.resetAt - 1.25) { lane.resetHeard = true; this.h.sound?.('reset', lane.pins[0].node.getWorldPosition(new THREE.Vector3()), 1); }
    }
    if (moved) this.place();
  }

  snapshot() {
    return { lanes: this.lanes.map((l) => ({ id: l.def.id, pins: l.pins.length, down: l.count(), throws: l.throws, last: l.last ?? null, rolling: l.balls.size, resetting: l.resetAt != null,
      balls: [...l.balls].map((b) => [b.body.position.x, b.body.position.y, b.body.position.z].map((v) => +v.toFixed(2))) })),
      balls: this.balls.map((b) => ({ rolling: !!b.body, at: b.node.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(2)) })) };
  }
}
