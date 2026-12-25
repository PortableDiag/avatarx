// A vehicle's body by real physics (the owner, 2026-12-19: "make them incredibly realistic ... slop won't be
// accepted"). One rigid body (mass, centre of mass, inertia) stepped at a fixed 120 Hz whatever the frame rate, the
// pose drawn between the last two steps (a 20 fps headset sees the same motion as a 90 fps one, only fewer frames of
// it; a long hitch is slow motion, never a jump). What moves it, by mode:
//  - drive: raycast wheels on spring/damper struts (bump and rebound damping, bump stops, anti-roll bars); tyres by
//    the magic formula on slip angle with a friction circle against the load each one carries (weight moves to the
//    outside of a turn, to the back under power, to the front under brakes, from the centre of mass's height);
//    Ackermann steering, its lock shortened with speed the way a driver does; an engine by its torque curve through
//    its gears (automatic shifts, the drive cut while shifting) or an electric motor (torque, then power); brakes by
//    torque with a front bias; rolling resistance; aero drag. Standing still with no throttle it holds on its brakes.
//  - fly: lift along its own up by thrusters; it tilts to go (forward to speed up, into a turn), the tilt by an
//    attitude controller, so it leans and settles like a real hovering craft; it keeps a floor over the ground.
//  - water: buoyancy at points over its hull, each by how deep it sits in the water (waves move the water); hull drag
//    long, across and up/down; its pods' thrust and their swivel to turn; ballast and vertical thrust to dive.
// Its hull meets the room: points on it against the surfaces near it, an impulse with friction and a little bounce.
// The world is asked by `w`: ray(from, dir, far) -> {point, normal, distance} | null (solid ground only, in this
// body's space), water(at) -> the water's top (y) at a point or null. No three.js scene here: tests run it bare.
import * as THREE from 'three';

export const HZ = 120;
const H = 1 / HZ;
const G = 9.81;
const RHO_AIR = 1.225, RHO_WATER = 1000;
// Which way is which, for a ridden machine (frame(): `side` is the level right of where it heads, fh x up): a turn
// about +Y swings its heading away from `side`; + on the sim's steering turns it toward `side` when STEER_TO_SIDE is +1
// (scripts/bike-test.mjs checks both).
const YAW_TO_SIDE = -1, STEER_TO_SIDE = 1;
const MAX_STEPS = 12;    // 0.1 s of motion a frame at most: past that a hitch is slow motion
const V = () => new THREE.Vector3();
const clamp = THREE.MathUtils.clamp;
const smooth = (t) => t * t * (3 - 2 * t);
const lerp = THREE.MathUtils.lerp;

// The magic formula (Pacejka): the share of the tyre's grip it gives at a slip angle (rad).
export function magic(a, B = 10, C = 1.9, E = 0.97) {
  const x = B * a;
  return Math.sin(C * Math.atan(x - E * (x - Math.atan(x))));
}

// An engine's torque at an rpm from its curve [[rpm, Nm], ...].
function curveAt(curve, rpm) {
  if (!curve?.length) return 0;
  if (rpm <= curve[0][0]) return curve[0][1];
  for (let i = 1; i < curve.length; i++) {
    const [r1, t1] = curve[i], [r0, t0] = curve[i - 1];
    if (rpm <= r1) return t0 + ((t1 - t0) * (rpm - r0)) / (r1 - r0);
  }
  return curve[curve.length - 1][1];
}

// A spec in SI with every number it needs (from a class here or the store's components.vehicle).
export function normalize(s) {
  // A ridden machine (a motorcycle or a quad): its rider is a fifth to two fifths of all it weighs and sits high on
  // it, so the pair's mass and centre of mass are the two together (the store's figures are the machine's alone).
  const ride = s.ride || (s.two_wheel ? 'bike' : null);
  const riderKg = ride ? s.rider_kg ?? 75 : 0;
  const mass = s.mass_kg + riderKg;
  const [w, h, l] = s.size_m;
  if (ride && !s.inertia_kgm2) {
    const c0 = s.center_of_mass || [0, h * 0.35, 0], seatY = s.rider_seat_y ?? h * 0.72;
    s = { ...s, center_of_mass: [c0[0], (c0[1] * s.mass_kg + (seatY + 0.3) * riderKg) / mass, c0[2]] };
  }
  const fwd = s.forward ?? 1;     // which way along z its front is (+1: +Z, the store's; -1: -Z)
  // (A rider on top makes it taller: his share at the height of his chest.)
  const hh = ride ? h + 0.5 : h;
  const inertia = s.inertia_kgm2 || [mass * (hh * hh + l * l) / 12, mass * (w * w + l * l) / 12, mass * (w * w + hh * hh) / 12];
  const wheels = (s.wheels || []).map((x) => ({
    at: new THREE.Vector3(...x.at), r: x.radius_m, steer: !!x.steer, driven: !!x.driven, brake: x.brake !== false,
    front: x.at[2] * fwd > 0, side: Math.sign(x.at[0]) || 1, hand: x.handbrake ?? !(x.at[2] * fwd > 0),
  }));
  const sp = s.suspension || {};
  const travel = sp.travel_m ?? 0.2;
  // A spring that sags 40% of its travel under its share of the weight, damped near a third of critical, unless given.
  const share = wheels.length ? mass / wheels.length : mass;
  const k = sp.spring_n_m ?? (share * G) / (0.4 * travel);
  const crit = 2 * Math.sqrt(k * share);
  // How far below its strut's top its tyre meets the ground at rest: the strut out by its travel less its sag, then
  // the wheel, then the tyre's squash. The ends' slopes start there (from the strut's top they started 10 cm high on
  // the store's jeep with 18 cm of travel, 2026-12-21, and a 0.6 m rock went in under its nose).
  const restDrop = travel - Math.min(travel, (share * G) / k) - (share * G) / (s.tyres?.vertical_stiffness_n_m ?? k * 3.5);
  return {
    mass, inertia: new THREE.Vector3(...inertia), com: new THREE.Vector3(...(s.center_of_mass || [0, h * 0.35, 0])), size: [w, h, l], fwd,
    cdA: (s.drag_cd ?? 0.5) * (s.frontal_area_m2 ?? w * h * 0.8),
    hull: (s.hull_points || (s.two_wheel ? bikeHull(w, h, l, s.ground_clearance_m ?? 0.3) : null) || shapeUnder(boxPoints(w, h, l, s.ground_clearance_m ?? 0.25), wheels, s.ground_clearance_m ?? 0.25, h, s.approach_deg ?? 38, s.departure_deg ?? 34, fwd, restDrop)).map((p) => new THREE.Vector3(...p))
      // (None inside a tyre: there the tyre meets the ground, on its springs. A point 0.18 m ahead of the jeep's front
      // hub at 0.22 m, inside its 0.36 m tyre, met a bank before the tyre did, rigid: 48 g in one step, 2026-12-23.)
      .filter((p) => s.two_wheel || !wheels.some((wh) => Math.abs(p.x - wh.at.x) < 0.3 && Math.hypot(p.z - wh.at.z, p.y - (wh.at.y - travel + restDrop)) < wh.r * 1.08)),
    wheels,
    // The tyre in series with the spring (the store's tyres.vertical_stiffness_n_m, else 3.5 times the spring, a
    // light truck's): the pair is softer (kEff), and a wheel past its strut's droop keeps the ground as long as its tyre
    // is still squashed (tyreE, its deflection at rest): a rigid tyre left the jeep's 5 cm of droop all it had.
    susp: (() => { const kt = s.tyres?.vertical_stiffness_n_m ?? k * 3.5; return { travel, k, kEff: (k * kt) / (k + kt), tyreE: (share * G) / kt, bump: sp.damper_bump_ns_m ?? crit * 0.25, rebound: sp.damper_rebound_ns_m ?? crit * 0.45, arb: sp.anti_roll_n_m ?? k * 0.5, stop: k * 4 }; })(),
    // Static grip along and across (mu_s) and the sliding grip once it breaks loose (mu_k: rubber on a dry road slides
    // on about three quarters of what holds it).
    tyre: { mu: s.tyres?.mu ?? 1.0, muL: s.tyres?.mu_long ?? s.tyres?.mu ?? 1.0, muY: s.tyres?.mu_lat ?? s.tyres?.mu ?? 1.0, muK: s.tyres?.mu_kinetic ?? null, B: s.tyres?.B ?? 10, C: s.tyres?.C ?? 1.9, E: s.tyres?.E ?? 0.97, crr: s.tyres?.crr ?? 0.015 },
    steer: { max: THREE.MathUtils.degToRad(s.steering?.max_deg ?? 34), ack: s.steering?.ackermann ?? 1, rate: THREE.MathUtils.degToRad(s.steering?.rate_deg_s ?? 110) },
    engine: s.engine || { kind: 'electric', torque_nm: 300, power_kw: 60 },
    gears: s.gearbox || { ratios: [8], reverse: 8, final_drive: 1, shift_s: 0 },
    // Brakes: the definition's torque, but never less than locks the tyres (a full stop is the grip's, as on any
    // car on a dry road; the store's jeep, 600 Nm, gave half a g and could not stop rolling back down a steep hill).
    brakes: { torque: Math.max(s.brakes?.torque_nm ?? 0, (mass * G * (s.tyres?.mu ?? 1.0) * 1.15 * (wheels[0]?.r || 0.3)) / Math.max(1, wheels.length)), bias: s.brakes?.front_bias ?? 0.6 },
    limit: s.max_speed_mps ?? null,
    fly: s.fly || null, water: s.water || null, heli: s.heli || null, plane: s.plane || null, walk: s.walk || null, clr: s.ground_clearance_m ?? 0.25,
    modes: s.modes || ['drive'], lift: s.origin_above_ground_m ?? 0.02,
    ride, rider: ride ? { kg: riderKg, shift: s.rider_shift_m ?? 0.28 } : null,
    // A motorcycle (the store's two_wheel): how far it leans and how fast, its countersteer, the speed under which it
    // is not self-stable (a foot down), its side stand, its tyres' crown (a round tyre: leaned, it rolls onto its side).
    bike: s.two_wheel ? (() => { const t = s.two_wheel, d = THREE.MathUtils.degToRad; return {
      maxLean: d(t.max_lean_deg ?? 50), leanRate: d(t.lean_rate_dps ?? 75), cs: d(t.countersteer_deg ?? 3), csS: t.countersteer_s ?? 0.25,
      balanceV: t.balance_speed_mps ?? 2.2, stand: t.stand_lean_deg != null ? d(t.stand_lean_deg) : null, crown: t.crown_m ?? 0.055,
      base: t.wheelbase_m ?? null }; })() : null,
  };
}

// A box's corners and edge middles, its floor at the clearance.
// Its hull's points: round its sides 0.35 m apart at its bottom edge and at half its height (where a rock meets it),
// 0.6 m apart under its belly and round its top. Corners and the middles of its edges only (16 points, 1.6 m apart on
// a jeep's side, none under the middle of its belly) let a rock in between them (the owner, 2026-12-20: "not clip me
// or the model or vehicles into rocks").
// Its underside past its axles: not flat at the belly's clearance to its bumpers (its nose would dig into any slope
// steeper than clearance over overhang, a few degrees), but rising from where the end tyres meet the ground at its
// approach angle in front and its departure angle behind (a real truck's 35-45 degrees), never over its middle height.
// (The owner, 2026-12-20: "all the vehicles should at least be powerful enough to get to the top of the hill".)
function shapeUnder(pts, wheels, clear, h, approach, departure, fwd, restDrop = 0) {
  if (!wheels.length) return pts;
  const zs = wheels.map((x) => x.at.z), lo = Math.min(...zs), hi = Math.max(...zs), mid = (clear + h) / 2;
  const ground = Math.min(...wheels.map((x) => x.at.y - x.r)) - restDrop;
  const ta = Math.tan(THREE.MathUtils.degToRad(approach)), td = Math.tan(THREE.MathUtils.degToRad(departure));
  return pts.map(([x, y, z]) => {
    if (y > clear + 1e-6) return [x, y, z];
    const past = z > hi ? z - hi : z < lo ? lo - z : 0;
    if (!past) return [x, y, z];
    const front = (z > hi) === (fwd > 0), rise = ground + past * (front ? ta : td);
    return [x, Math.min(mid, Math.max(y, rise)), z];
  });
}
// A motorcycle's hull: narrow along its middle (its frame, engine and exhaust: a handspan either side), its footpegs
// out at the side a little over the ground and its bar ends out wide up high: leaned past what its pegs allow (near
// 50 degrees) the pegs touch down first, as on a real one, then the bars (on its side).
function bikeHull(w, h, l, clear) {
  const out = [], half = l / 2;
  for (let i = 0; i <= 8; i++) { const z = -half + (l * i) / 8; out.push([0, clear + (i === 0 || i === 8 ? 0.15 : 0), z], [0, h * 0.62, z]); }
  for (const x of [-0.12, 0.12]) for (const z of [-half * 0.4, 0, half * 0.4]) out.push([x, clear + 0.05, z]);
  for (const x of [-0.17, 0.17]) out.push([x, clear + 0.04, 0.05]);                 // the pegs
  for (const x of [-w / 2, w / 2]) out.push([x, h * 0.9, -half * 0.55]);            // the bar ends (its front, -Z)
  out.push([0, h, -half * 0.5], [0, h * 0.8, half * 0.3]);
  return out;
}
function boxPoints(w, h, l, clear) {
  const span = (len, gap) => { const n = Math.max(2, Math.ceil(len / gap)); return Array.from({ length: n + 1 }, (_, i) => -len / 2 + (len * i) / n); };
  const ring = (y, gap) => { const out = []; for (const x of span(w, gap)) out.push([x, y, -l / 2], [x, y, l / 2]); for (const z of span(l, gap).slice(1, -1)) out.push([-w / 2, y, z], [w / 2, y, z]); return out; };
  const belly = []; for (const x of span(w, 0.6).slice(1, -1)) for (const z of span(l, 0.6).slice(1, -1)) if (Math.abs(x) > 1e-6 || Math.abs(z) > 1e-6) belly.push([x, clear, z]);
  // Its ends' undersides, 0.35 m across and 0.2 m back from each bumper (shapeUnder lays them on its approach and
  // departure slopes). With the belly's 0.6 m alone the slope under its nose had points only at its sides: on the store's
  // jeep with 18 cm of travel (2026-12-21) its nose stood above a 0.6 m rock, which went in under it between them.
  const ends = []; for (const x of span(w, 0.35).slice(1, -1)) for (const k of [1, 2, 3]) for (const e of [-1, 1]) ends.push([x, clear, e * (l / 2 - 0.2 * k)]);
  return [...ring(clear, 0.35), ...ring((clear + h) / 2, 0.35), ...ring(h, 0.6), ...belly, ...ends];
}

export class VehSim {
  constructor(spec, w) {
    this.s = spec.mass ? spec : normalize(spec);
    this.w = w;
    const s = this.s;
    this.p = V(); this.q = new THREE.Quaternion(); this.v = V(); this.av = V();   // centre of mass (local space), orientation, velocity, angular velocity (world)
    this.prev = { p: V(), q: new THREE.Quaternion() };
    this.acc = 0;
    this.mode = s.modes[0];
    this.in = { go: 0, steer: 0, rise: 0, lean: 0, rider: true };
    this.leanCmd = 0; this.csT = 0; this.air = 0; this.feather = 1; this.easeBrake = 1; this.crashed = null; this.airMax = 0;
    this.low = false; this.kick = 0; this.lastThrottle = 0; this.steer = 0; this.gear = 1; this.shiftT = 0; this.rpm = 0; this.throttle = 0; this.brake = 0; this.reverse = false;
    this.wheels = s.wheels.map(() => ({ c: 0, cv: 0, len: s.susp.travel, contact: false, plane: null, load: 0, spin: 0, slip: 0, angle: 0, skid: 0, slide: false, locked: false, spinning: false }));
    this.planes = [];
    this.asleep = 0; this.sleeping = false; this.ballast = 0; this.landing = false;
    this.contacts = 0; this.impact = 0; this.bump = 0; this.time = 0; this.steps = 0;
    this.invI = new THREE.Vector3(1 / s.inertia.x, 1 / s.inertia.y, 1 / s.inertia.z);
  }

  // Put it with its body origin at `at` (its ground point), facing yaw (about +Y), at rest.
  // `at` is the ground under it: its origin goes that far over it (the store's sit on the ground; the saucer's hull
  // bottom rides over its wheels), and it settles onto its wheels from there.
  place(at, yaw) {
    this.q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    this.p.copy(at).add(new THREE.Vector3(0, this.s.lift, 0)).add(this.s.com.clone().applyQuaternion(this.q));
    this.v.set(0, 0, 0); this.av.set(0, 0, 0);
    this.prev.p.copy(this.p); this.prev.q.copy(this.q);
    this.sleeping = false; this.asleep = 0;
    this.crashed = null; this.leanCmd = 0; this.air = 0;
  }

  // A walker (a store mech, movement.class mech_bipedal, #3910 10361): no wheels and no forces. It goes at the pace its
  // walk clip was made for (the page plays the clip at speed over that pace, so its planted feet never slide), turns on
  // the spot at its turn rate, and stands on the ground under its feet: its body at their mean height, upright. A
  // grade over its climb limit or a wall ahead stops it going that way; with nothing under it, it falls.
  walkGather() {
    const s = this.s, W = s.walk, Y = new THREE.Vector3(0, 1, 0), down = new THREE.Vector3(0, -1, 0);
    const base = this.p.clone().sub(s.com.clone().applyQuaternion(this.q));   // its root: the ground point under it
    const fwd = this.forward.setY(0).normalize(), dir = Math.sign(this.wv || this.in.go || 0) || 1;
    const groundAt = (pt) => { const h = this.w.ray(pt.clone().addScaledVector(Y, W.reach), down, W.reach + 3 + Math.max(0, -(this.vy || 0)) * 0.1); return h; };
    this.feet = W.feet.map(([x, z]) => groundAt(base.clone().add(new THREE.Vector3(x, 0, z).applyQuaternion(this.q))));
    // Ahead of it by a stride, the way it goes: the grade there, and anything at its hips in the way.
    const ah = groundAt(base.clone().addScaledVector(fwd, dir * W.stride));
    const here = this.feet.filter(Boolean), y0 = here.length ? here.reduce((a, f) => a + f.point.y, 0) / here.length : null;
    this.walkBlock = 0;
    if (ah && y0 != null && (ah.normal.dot(Y) < Math.cos(W.climb) || (ah.point.y - y0) / W.stride > Math.tan(W.climb))) this.walkBlock = dir;
    const wall = this.w.ray(base.clone().addScaledVector(Y, W.hip), fwd.clone().multiplyScalar(dir), W.half + 0.4);
    if (wall && Math.abs(wall.normal.y) < 0.6) this.walkBlock = dir;
    this.walkY = y0;
  }

  walkStep() {
    const s = this.s, W = s.walk, Y = new THREE.Vector3(0, 1, 0);
    const go = clamp(this.in.go || 0, -1, 1), steer = clamp(this.in.steer || 0, -1, 1);
    let want = go >= 0 ? go * W.mps : go * W.back;
    if (this.walkBlock && Math.sign(want) === this.walkBlock) want = 0;
    if (this.walkY == null) want = 0;   // in the air: its legs do nothing
    const a = W.accel * H;
    this.wv = (this.wv || 0) + clamp(want - (this.wv || 0), -a, a);
    // Turned on the spot (the right stick right: clockwise from above), upright always, about its root between its feet
    // (not its centre of mass, 0.3 m behind on the mech: the feet slid round as it turned).
    const yaw = new THREE.Euler().setFromQuaternion(this.q, 'YXZ').y - steer * W.turn * H;
    const root = this.p.clone().sub(s.com.clone().applyQuaternion(this.q));
    this.q.setFromAxisAngle(Y, yaw);
    this.p.copy(root).add(s.com.clone().applyQuaternion(this.q));
    const fwd = this.forward.setY(0).normalize();
    this.p.addScaledVector(fwd, this.wv * H);
    const comY = s.com.y + s.lift;
    if (this.walkY == null || this.p.y - comY > this.walkY + 0.05) {
      this.vy = (this.vy || 0) - G * H; this.p.y += this.vy * H;
      if (this.walkY != null && this.p.y - comY < this.walkY) { this.p.y = this.walkY + comY; this.impact = Math.abs(this.vy); this.vy = 0; }
    } else {
      // A foot down on a step up or down: the body follows over a fifth of a second, its weight on the planted leg.
      this.p.y += (this.walkY + comY - this.p.y) * Math.min(1, H * 6); this.vy = 0;
    }
    this.v.copy(fwd).multiplyScalar(this.wv).addScaledVector(Y, this.vy || 0);
    this.av.set(0, -steer * W.turn, 0);
    this.contacts = (this.feet || []).filter(Boolean).length;
    this.throttle = Math.abs(go); this.brake = 0; this.gear = this.wv < -0.01 ? -1 : 1; this.reverse = this.wv < -0.01;
    this.sleeping = false; this.asleep = 0;
  }

  // Its body origin and orientation for drawing: between the last two steps, by how far into the next one we are.
  pose(outP, outQ) {
    const a = this.acc / H;
    const p = V().lerpVectors(this.prev.p, this.p, a), q = this.prev.q.clone().slerp(this.q, a);
    outQ.copy(q);
    outP.copy(p).sub(this.s.com.clone().applyQuaternion(q));
  }

  get up() { return new THREE.Vector3(0, 1, 0).applyQuaternion(this.q); }
  get forward() { return new THREE.Vector3(0, 0, this.s.fwd).applyQuaternion(this.q); }
  get speed() { return this.v.dot(this.forward); }
  // Its heading: the yaw of its front on the level.
  get yaw() { const f = this.forward; return Math.atan2(f.x, f.z) + (this.s.fwd < 0 ? Math.PI : 0); }
  toWorld(b) { return b.clone().sub(this.s.com).applyQuaternion(this.q).add(this.p); }

  // A frame: as many fixed steps as fit (0.1 s at most), the world asked once for what is near.
  update(dt, input) {
    if (input) Object.assign(this.in, input);
    if (!(dt > 0)) return 0;
    this.acc += Math.min(dt, MAX_STEPS * H);
    let n = 0;
    if (this.acc >= H) this.gather(Math.min(this.acc, MAX_STEPS * H));
    while (this.acc >= H && n < MAX_STEPS) {
      this.prev.p.copy(this.p); this.prev.q.copy(this.q);
      this.step();
      this.acc -= H; n++;
    }
    return n;
  }

  // What the world has near it this frame: the ground under each wheel, the surfaces its hull may meet (each a plane:
  // a point and its normal), the water's top over its hull points.
  gather(ahead) {
    const s = this.s, up = this.up;
    if (s.walk) { this.walkGather(); return; }
    for (let i = 0; i < s.wheels.length; i++) {
      const wh = this.wheels[i], top = this.toWorld(s.wheels[i].at).addScaledVector(up, 0.3);
      const hit = this.w.ray(top, up.clone().negate(), 0.3 + s.susp.travel + s.wheels[i].r + 0.5 + Math.max(0, -this.v.dot(up)) * ahead);
      wh.plane = hit ? { p: hit.point.clone(), n: hit.normal.clone() } : null;
      // The tyre's front: a ray from its hub ahead and down (the way it rolls), for a face rising ahead of it. One ray
      // straight down saw a grade only once the hub was over it, and the hull just above the tyre's front met the face
      // first: a pickup at 25 m/s onto a 25 deg bank lost 5 m/s in one step at 54 g (the owner, 2026-12-23: "if i go
      // full speed and then hit a slope it slows WAYYY down unrealistically"). A real tyre climbs it on its springs.
      wh.face = null;
      const vh = this.v.clone().addScaledVector(up, -this.v.dot(up)), vs = vh.length();
      if (vs > 1 && !s.bike) {
        const r = s.wheels[i].r, hub = top.clone().addScaledVector(up, -(0.3 + (wh.len ?? s.susp.travel)));
        const dir = vh.divideScalar(vs).multiplyScalar(0.82).addScaledVector(up, -0.57).normalize();
        const f = this.w.ray(hub, dir, r * 1.5 + vs * ahead);
        if (f && f.normal.dot(dir) < -0.2 && f.normal.dot(up) > 0.35) wh.face = { p: f.point.clone(), n: f.normal.clone() };
      }
    }
    // The hull: from its centre out to each point, as far as it may get this frame and a little more.
    this.planes = [];
    const c = this.p.clone();
    // Nothing of the room inside the space its hull may sweep this frame (its points' box, grown by how far the fastest
    // of them moves): no ray from its centre to a point can meet anything, and none is cast. A truck's 200 points cast
    // at the whole room every frame were 20 ms of each frame in the forest standing still (the owner, 2026-12-25: a
    // tractor unit at 10-13 fps).
    if (this.hullOf !== s.hull) { this.hullOf = s.hull; this.hullBox = new THREE.Box3().setFromPoints(s.hull.map((b) => b.clone().sub(s.com))); this.hullR = Math.max(0, ...s.hull.map((b) => b.distanceTo(s.com))); }
    // (Grown along its own axes by its speed along each: driving on, it does not reach down into the ground it rides on.)
    const lv = this.v.clone().applyQuaternion(this.q.clone().invert()), spin = this.av.length() * this.hullR * ahead + 0.12;
    const sweepBox = this.hullBox.clone().expandByVector(new THREE.Vector3(Math.abs(lv.x), Math.abs(lv.y), Math.abs(lv.z)).multiplyScalar(ahead).addScalar(spin));
    const met = !s.hull.length || !this.w.touches ? true : this.w.touches(sweepBox, this.p, this.q);
    const only = Array.isArray(met) ? met : null;
    this.hullMet = only ? only.length : -1;
    if (met === true || only.length) for (const b of s.hull) {
      const at = this.toWorld(b), r = at.clone().sub(c);
      const vp = this.v.clone().add(this.av.clone().cross(r));
      const to = at.clone().addScaledVector(vp, ahead).addScaledVector(r.clone().normalize(), 0.08);
      const d = to.clone().sub(c), far = d.length();
      if (far < 1e-6) continue;
      const hit = this.w.ray(c, d.divideScalar(far), far, only);
      if (!hit) continue;
      if (this.planes.some((q) => q.n.dot(hit.normal) > 0.98 && Math.abs(q.n.dot(hit.point) - q.n.dot(q.p)) < 0.03)) continue;
      this.planes.push({ p: hit.point.clone(), n: hit.normal.clone() });
    }
    // Under it, for the flying floor and the water.
    const down = this.w.ray(this.p.clone(), new THREE.Vector3(0, -1, 0), s.plane || s.fly || s.heli ? 3000 : 200);
    this.groundY = down ? down.point.y : null;
    // (Every vehicle: one that cannot swim still meets the water it drives into: wadeForces.)
    this.waterTop = this.w.water?.(this.p) ?? null;
    if (this.sleeping && this.wheels.some((x, i) => !!x.plane !== x.contact)) this.wake();
  }

  wake() { this.sleeping = false; this.asleep = 0; }

  step() {
    const s = this.s;
    this.time += H; this.steps++;
    if (s.walk) { this.walkStep(); return; }
    const anyIn = Math.abs(this.in.go) > 0.02 || Math.abs(this.in.steer) > 0.02 || Math.abs(this.in.rise) > 0.02 || (!!s.bike && Math.abs(this.leanCmd - this.frame().lean) > 0.02) || (!!s.ride && this.in.rider === false && !this.parkedOnce);
    // (A helicopter's rotor winding up or down keeps it awake.)
    const spinning = !!s.heli && (this.in.pilot !== false ? (this.rotor ?? 0) < 1 : (this.rotor ?? 0) > 0);
    if (anyIn || spinning || (this.thr || 0) > 0.01 || (!!s.plane && this.v.lengthSq() > 0.25)) this.wake();
    if (this.sleeping) return;
    const F = new THREE.Vector3(0, -s.mass * G, 0), T = V();
    const add = (f, at) => { F.add(f); T.add(at.clone().sub(this.p).cross(f)); };
    this.lastContacts = this.contacts || 0; this.contacts = 0;
    if (this.mode === 'drive' || this.landing) this.wheelForces(add);
    if (this.mode === 'heli') this.heliForces(add, T);
    if (this.mode === 'plane') this.planeForces(add, T);
    if (this.mode === 'fly' || this.landing) this.flyForces(add, T);
    if (this.mode === 'water') this.waterForces(add, T); else this.wadeForces(add);
    if (s.ride && this.mode === 'drive') this.riderForces(T);
    // Air drag, its rotation damped a little (bearings, air).
    const sp = this.v.length();
    if (sp > 1e-4) F.addScaledVector(this.v, -0.5 * RHO_AIR * s.cdA * sp);
    T.addScaledVector(this.av, -0.02 * s.mass);
    // Integrate (semi-implicit): velocities from the forces, then the pose from the velocities.
    this.v.addScaledVector(F, H / s.mass);
    this.av.add(this.worldInvI(T.sub(this.gyro())).multiplyScalar(H));
    this.collide();
    this.p.addScaledVector(this.v, H);
    const w = this.av, dq = new THREE.Quaternion(w.x * H * 0.5, w.y * H * 0.5, w.z * H * 0.5, 0).multiply(this.q);
    this.q.set(this.q.x + dq.x, this.q.y + dq.y, this.q.z + dq.z, this.q.w + dq.w).normalize();
    // At rest with no one at the controls for a second: asleep, exactly still, till something changes.
    const still = this.v.lengthSq() < 0.0025 && this.av.lengthSq() < 0.0025 && !anyIn && (this.mode !== 'fly' || !!this.spaceParked) && (this.mode !== 'heli' || this.rotor < 0.02) && this.contacts >= (s.bike ? 2 : 3);
    this.asleep = still ? this.asleep + H : 0;
    if (this.asleep > 1) { this.sleeping = true; this.v.set(0, 0, 0); this.av.set(0, 0, 0); }
  }

  // I^-1 (world) applied to a vector, and the gyroscopic term w x Iw.
  worldInvI(t) {
    const qi = this.q.clone().invert(), b = t.clone().applyQuaternion(qi);
    b.multiply(this.invI);
    return b.applyQuaternion(this.q);
  }
  gyro() {
    const qi = this.q.clone().invert(), wb = this.av.clone().applyQuaternion(qi);
    const Iw = wb.clone().multiply(this.s.inertia);
    return wb.cross(Iw).applyQuaternion(this.q);
  }
  // The velocity of a point on it (world).
  velAt(at) { return this.v.clone().add(this.av.clone().cross(at.clone().sub(this.p))); }
  // How much a push at a point along n changes the speed there (1 / effective mass).
  kAt(at, n) {
    const r = at.clone().sub(this.p), rn = r.clone().cross(n);
    return 1 / this.s.mass + this.worldInvI(rn).cross(r).dot(n);
  }

  // --- the drive train and the stick
  // Throttle and brake from the left stick, as a two-pedal car is driven: the stick against the way it is going (its
  // real way, not the gear it was in) brakes; with it, or from a stop, goes (back from a stop is reverse). Let go at
  // a crawl: it holds on its brakes. Rolling back down a hill, back once threw it into reverse and drove it on down,
  // and forward only fought it with the engine (the owner, 2026-12-20: "the brakes ... don't work well").
  // Pulling away at a crawl it holds on its brakes against rolling back (a hill start, as a driver does with the
  // handbrake): without it, on a slope first gear let it roll back, the stick braked again, and it dithered at half a
  // metre a second instead of stopping.
  pedals() {
    const go = this.in.go, v = this.speed;
    this.hill = 0;
    // A plane's wheels roll free: its brakes only when he brakes (its engine pulls by its prop, planeForces).
    if (this.s.plane) { this.throttle = 0; this.brake = this.in.hand ? 1 : 0; this.reverse = false; return; }
    if (go > 0.02) {
      if (v < -0.15) { this.throttle = 0; this.brake = go; } else { this.reverse = false; this.throttle = go; this.brake = v < 1 ? 1 : 0; this.hill = v < 1 ? 1 : 0; }
    } else if (go < -0.02) {
      // (A motorcycle has no reverse: back holds it on its brakes.)
      if (v > 0.15 || this.s.ride === 'bike') { this.throttle = 0; this.brake = -go; } else { this.reverse = true; this.throttle = -go; this.brake = v > -1 ? 1 : 0; this.hill = v > -1 ? -1 : 0; }
    } else {
      this.throttle = 0;
      // Let go: an electric drive slows itself on its motor (one-pedal driving, about 0.09 g, more going downhill so it
      // never runs away) and holds at a stop; an engine coasts on its engine braking and holds only at a crawl.
      const down = Math.max(0, -this.v.clone().normalize().y);
      // (Its pull by what it slows, not a share of its brakes: a third of the H500's 9,000 Nm on eight wheels was 0.46 g,
      // a stop, not a coast, #3910 10373.)
      const S = this.s, nb = S.wheels.filter((x) => x.brake).length || 1, full = (S.brakes.torque * nb) / (S.wheels[0]?.r || 0.35);
      this.brake = Math.abs(v) < 0.6 ? 1 : S.engine.kind === 'electric' ? clamp(((0.09 + down * 1.4) * S.mass * G) / Math.max(1, full), 0, 1) : 0;
    }
    if (this.s.limit && Math.abs(v) > this.s.limit - 0.5) this.throttle *= clamp((this.s.limit - Math.abs(v)) / 0.5, 0, 1);
    if (this.s.ride) {
      this.throttle *= this.feather;
      // A rider squeezes the brakes on (a quarter of a second to all of them), he does not hit them.
      this.brakeRamp = this.brake > 0.02 ? Math.min(this.brake, (this.brakeRamp || 0) + H * 4) : 0;
      this.brake = Math.min(this.brake, this.brakeRamp);
    }
  }

  // The drive force at the driven wheels together (N, along its front; negative backwards), its rpm and gear kept.
  drive(wheelSpeed) {
    const s = this.s, e = s.engine, g = s.gears, r = s.wheels.find((x) => x.driven)?.r || 0.3;
    const dir = this.reverse ? -1 : 1;
    if (e.kind === 'electric') {
      const ratio = (g.ratios?.[0] || 8) * (g.final_drive || 1);
      this.rpm = Math.abs(wheelSpeed / r) * ratio * 60 / (2 * Math.PI);
      const fMax = (e.torque_nm * ratio) / r, p = (e.power_kw || 60) * 1000;
      const f = Math.min(fMax, p / Math.max(Math.abs(wheelSpeed), 0.5)) * this.throttle;
      // Off the throttle it slows itself a little (its motor recovering), as an electric car does.
      const regen = this.throttle < 0.02 && Math.abs(wheelSpeed) > 0.5 ? -Math.sign(wheelSpeed) * fMax * 0.06 : 0;
      return f * dir + regen;
    }
    // An engine through its gears.
    const ratios = g.ratios, idle = e.idle_rpm || 800, red = e.redline_rpm || 6000;
    if (this.reverse) this.gear = -1; else if (this.gear < 1) this.gear = 1;
    // The hill it is on, against the way it is driven (N): its weight along its own front.
    const dir0 = this.reverse ? -1 : 1, fy = new THREE.Vector3(0, 0, s.fwd).applyQuaternion(this.q).y;
    const climb = s.mass * G * fy * dir0, rr = s.wheels.find((x) => x.driven)?.r || 0.3;
    // A transfer case's low range (the store's transfer_low: the jeep's 1.97), taken as a driver would: in first, slow,
    // foot down, on a grade first in high cannot pull up well; back to high once it runs out of revs in low on easier
    // going. Without it the jeep stalled on Rock Hill (the owner, 2026-12-20: "it can't even climb that rock hill").
    if (g.low) {
      const peak = Math.max(...(e.torque_curve || [[0, 150]]).map((x) => x[1])), pullHigh1 = (peak * ratios[0] * (g.final_drive || 1) * 0.9) / rr;
      if (!this.low && this.throttle > 0.6 && Math.abs(wheelSpeed) < 2.5 && this.gear <= 1 && climb > pullHigh1 * 0.45) { this.low = true; this.gear = this.reverse ? -1 : 1; this.shiftT = g.shift_s ?? 0.5; return 0; }
      if (this.low && this.gear > 0 && climb < pullHigh1 * 0.3 && Math.abs(wheelSpeed) / rr * 60 / (2 * Math.PI) * ratios[0] * (g.final_drive || 1) * g.low > red * 0.85) { this.low = false; this.gear = 1; this.shiftT = g.shift_s ?? 0.5; return 0; }
    }
    const fin = (g.final_drive || 1) * (this.low && g.low ? g.low : 1);
    const ratio = this.gear < 0 ? g.reverse || ratios[0] : ratios[this.gear - 1];
    const wheelRpm = Math.abs(wheelSpeed / r) * 60 / (2 * Math.PI), rpm = wheelRpm * ratio * fin;
    // The clutch lets it pull away: the engine held near its launch speed until the wheels catch up.
    // Floored from a stop a driver revs it to three quarters of the redline and lets the clutch go: the flywheel's
    // spin is dumped into the wheels for a moment on top of the engine's torque (what peels the tyres out).
    const launch = idle + (red * 0.75 - idle) * this.throttle;
    if (this.throttle > 0.8 && (this.lastThrottle ?? 0) < 0.5 && Math.abs(wheelSpeed) < 1.5) this.kick = 0.35;
    this.lastThrottle = this.throttle;
    this.rpm = Math.max(rpm, this.throttle > 0.02 ? Math.min(launch, red) : idle);
    if (this.shiftT > 0) { this.shiftT -= H; return 0; }
    // Automatic: up near the redline, down when the next one down stays well under it.
    if (this.gear > 0 && !g.manual) {
      if (rpm > red * 0.92 && this.gear < ratios.length && !(climb > 0 && (curveAt(e.torque_curve, rpm * ratios[this.gear] / ratio) * ratios[this.gear] * fin * 0.9) / r < climb * 1.05)) { this.gear++; this.shiftT = g.shift_s ?? 0.3; return 0; }
      if (this.gear > 1 && wheelRpm * ratios[this.gear - 2] * fin < red * (this.throttle > 0.6 ? 0.78 : 0.6) && rpm < red * 0.45) { this.gear--; this.shiftT = (g.shift_s ?? 0.3) * 0.7; return 0; }
      // Down one on a hill this gear cannot hold (its pull at these revs under the grade's), while the one under
      // still has revs to spare: as a driver does on the way up, before it bogs down, not after it has stopped.
      if (this.gear > 1 && this.throttle > 0.6 && climb > 0 && wheelRpm * ratios[this.gear - 2] * fin < red * 0.9) {
        const pullNow = (curveAt(e.torque_curve, Math.max(rpm, idle)) * ratio * fin * 0.9) / r;
        if (pullNow < climb * 1.05) { this.gear--; this.shiftT = (g.shift_s ?? 0.3) * 0.7; return 0; }
      }
    }
    let tq = curveAt(e.torque_curve, this.rpm) * this.throttle;
    // An automatic pulls away through its torque converter, not a clutch: the engine at its stall speed and the
    // converter multiplying its torque (its stall ratio at a standstill, falling to 1 as the wheels catch up with the
    // engine: coupled at 85%). What gives a heavy truck its 60% grade from a stop (the M-ATV, the Stryker: 31 degrees).
    if (g.converter && this.gear > 0 && this.throttle > 0.02) {
      const sr = Math.min(1, rpm / Math.max(1, this.rpm));
      tq *= 1 + (g.converter - 1) * Math.max(0, 1 - sr / 0.85);
    }
    // The flywheel (about 0.25 kg m2 for an engine this size, by its peak torque) giving up its launch revs over the
    // clutch's bite: the drop to the wheels' rpm in that time, as torque.
    if (this.kick > 0) {
      const J = clamp(Math.max(...(e.torque_curve || [[0, 150]]).map((x) => x[1])) / 500, 0.1, 0.6);
      const drop = Math.max(0, launch - rpm) * 2 * Math.PI / 60;
      tq += this.throttle > 0.5 ? (J * drop) / 0.35 : 0;
      this.kick -= H;
    }
    if (rpm > red) tq = 0;   // the limiter
    // Off the throttle, in gear: the engine brakes it.
    // (Its motoring torque: friction and pumping, about 6% of its peak at idle rising to 20% at the redline, as a real
    // engine's; at 12% of the curve a heavy truck let go coasted on at 0.03 g, rolling as if on ice.)
    if (this.throttle < 0.02 && wheelRpm > 20) tq = -Math.max(...(e.torque_curve || [[0, 150]]).map((x) => x[1])) * (0.06 + 0.14 * Math.min(1, this.rpm / red));
    // Its engine, flywheel and gears spun up with it: to speed up, the drive moves more than the body's mass, by the
    // usual factor (1.04 + 0.0025 x the overall ratio squared: a jeep in first, 13:1, as 1.46 times its mass; in top,
    // 4.9:1, 1.1). Only the part of the pull that speeds it up: holding a grade at a steady speed takes the full pull
    // (dividing all of it left the jeep a third short on a climb).
    const f = (tq * ratio * fin * 0.9 / r) * dir * (this.throttle < 0.02 ? Math.sign(wheelSpeed) * dir : 1);
    if (this.throttle < 0.02) return f;
    const delta = 1.04 + 0.0025 * (ratio * fin) ** 2, pull = f * dir, hold = Math.max(0, climb);
    return (pull > hold ? hold + (pull - hold) / delta : pull) * dir;
  }

  wheelForces(add) {
    const s = this.s, up = this.up, fwdB = new THREE.Vector3(0, 0, s.fwd), qi = this.q;
    // Steering: the lock a driver would use at this speed (no more than takes the tyres a little past their grip),
    // eased in at the rack's speed; the inner wheel turned more (Ackermann).
    const v = Math.abs(this.speed), base = Math.abs(s.wheels[0].at.z - s.wheels[s.wheels.length - 1].at.z) || 2.4;
    const track = Math.abs(s.wheels[0].at.x * 2) || 1.6;
    // (A quad's rider turns no tighter than keeps it on its wheels: its track over twice its centre of mass's height,
    // and his hanging off, a little short of that, not its tyres' grip.)
    // (Any other: 85% of the lesser of its tyres' grip and what its track holds before it tips. At 1.15 times its grip a
    // key held at 20 m/s turned the 8 t TGX at 1.07 g, its inside wheels all but off the ground and its rear let go: the
    // owner, 2026-12-23, "the vehicles spin out too easily when you turn just a little, doesnt seem realistic".)
    const ssf = track / (2 * Math.max(0.3, s.com.y));
    const grip = s.ride === 'quad' ? Math.min(s.tyre.mu * 1.15, (ssf + 0.12) * 0.95) * G : Math.min(s.tyre.mu, ssf) * G * 0.85;
    const lock = v > 1 ? Math.min(s.steer.max, Math.atan((base * grip) / (v * v))) : s.steer.max;
    const want = s.bike ? this.bikeSteer(base) : clamp(this.in.steer, -1, 1) * lock;
    this.steer += clamp(want - this.steer, -s.steer.rate * H * (s.bike ? 3 : 1), s.steer.rate * H * (s.bike ? 3 : 1));
    this.pedals();
    const driven = s.wheels.map((x, i) => (x.driven && this.wheels[i].contact ? i : -1)).filter((i) => i >= 0);
    let wheelSpeed = 0;
    for (const i of driven) wheelSpeed += this.wheels[i].vlong || 0;
    wheelSpeed = driven.length ? wheelSpeed / driven.length : this.speed;
    // (Its engine drowned in deep water: no drive till it is out.)
    const driveF = this.mode === 'drive' && !this.drowned ? this.drive(wheelSpeed) : 0; this.lastDriveF = driveF;
    for (const w of this.wheels) w.lastLoad = w.load;
    const pitchUp = new THREE.Vector3(0, 0, s.fwd).applyQuaternion(this.q).y * Math.sign(driveF || 1);
    this.climbing = pitchUp > Math.sin(THREE.MathUtils.degToRad(10)) && Math.abs(this.speed) < 5 && Math.abs(driveF) > 1;
    // Each wheel: its strut's length to the ground, the load, then the tyre.
    const loads = [];
    for (let i = 0; i < s.wheels.length; i++) {
      const W = s.wheels[i], wh = this.wheels[i], top = this.toWorld(W.at);
      wh.contact = false; wh.load = 0;
      const pl = wh.plane;
      let len = s.susp.travel, rate = 0;
      if (pl) {
        const down = up.clone().negate(), den = down.dot(pl.n) * -1;
        if (den > 0.25) {
          const t = pl.p.clone().sub(top).dot(pl.n) / -den;   // along down from the top to the ground
          // A motorcycle's round tyre leaned over: it rolls onto its shoulder, its hub lower over the ground by its
          // lean (crown + (r - crown) cos lean), not along its leaned strut to a point under the rim's edge.
          let L = t - W.r;
          if (s.bike) { const ax = new THREE.Vector3(1, 0, 0).applyQuaternion(this.q), c2 = Math.sqrt(Math.max(0, 1 - ax.dot(pl.n) ** 2)); L = t - (s.bike.crown + (W.r - s.bike.crown) * c2) / den; }
          // A step taller than its wheel can roll up (past its travel by half its radius) is no road under it: its
          // hull meets it (collide). Taken as ground, its strut would be crushed in one step and throw it in the air.
          if (L < s.susp.travel + s.susp.tyreE && L > -0.5 * W.r) {
            wh.contact = true; len = L;
            // How fast its mount is closing on the ground (the damper's speed): the body's own motion there, not the
            // change of length between steps (a ledge met would read as metres a second).
            rate = -this.velAt(top).dot(pl.n) / den;
          }
        }
      }
      // The face ahead (gather): its hub kept a radius off that plane, along its strut. Where that is shorter than over
      // the ground below, the tyre is on the face: its spring takes it up the grade.
      if (wh.face) {
        const fp = wh.face, dn = -up.clone().negate().dot(fp.n);
        if (dn > 0.25) {
          const Lf = (top.clone().sub(fp.p).dot(fp.n) - W.r) / dn;
          if (Lf < len - 0.002 && Lf < s.susp.travel + s.susp.tyreE && Lf > -0.5 * W.r) {
            wh.contact = true; len = Lf; wh.plane = fp; rate = -this.velAt(top).dot(fp.n) / dn;
          }
        }
      }
      const c = s.susp.travel + (wh.contact ? s.susp.tyreE : 0) - len;
      wh.cv = wh.contact ? rate : 0; wh.c = c; wh.len = len;
      loads.push(c);
    }
    // Anti-roll: across each axle the bar pushes the more compressed side up and pulls the other down.
    const arb = new Array(s.wheels.length).fill(0);
    for (let i = 0; i < s.wheels.length; i++) for (let j = i + 1; j < s.wheels.length; j++) {
      if (Math.abs(s.wheels[i].at.z - s.wheels[j].at.z) < 0.05 && s.wheels[i].side !== s.wheels[j].side) {
        const f = (loads[i] - loads[j]) * s.susp.arb;
        if (this.wheels[i].contact) arb[i] += f;
        if (this.wheels[j].contact) arb[j] -= f;
      }
    }
    const nContact = this.wheels.filter((x) => x.contact).length || 1, mShare = s.mass / nContact;
    const g = new THREE.Vector3(0, -G, 0);
    for (let i = 0; i < s.wheels.length; i++) {
      const W = s.wheels[i], wh = this.wheels[i];
      // The wheel's own angle: steered ones by the rack (inner more), the others straight.
      let a = 0;
      if (W.steer && Math.abs(this.steer) > 1e-4) {
        const R = base / Math.tan(Math.abs(this.steer)), inner = Math.sign(this.steer) === -W.side * s.fwd;
        const ack = Math.atan(base / (R + (inner ? -1 : 1) * track / 2));
        a = -Math.sign(this.steer) * lerp(Math.abs(this.steer), ack, s.steer.ack) * (W.front ? 1 : -1);
        // A second steered axle (an 8x8's, #3910 10373: the H500's at about 55 % of the first) turns by its own distance
        // from the turn's pivot (the middle of the unsteered axles): every wheel rolls round the one centre, none scrubs.
        const ax = this.steerAxles ||= (() => {
          const free = s.wheels.filter((x) => !x.steer), st = s.wheels.filter((x) => x.steer);
          if (!free.length || new Set(st.map((x) => x.at.z.toFixed(2))).size < 2) return null;
          const pz = free.reduce((q, x) => q + x.at.z, 0) / free.length;
          return { pz, dmax: Math.max(...st.map((x) => Math.abs(x.at.z - pz))) };
        })();
        if (ax) {
          const d = Math.abs(W.at.z - ax.pz), R = ax.dmax / Math.tan(Math.max(1e-4, Math.abs(a)));
          a = Math.sign(a) * Math.atan(d / R);
        }
      }
      wh.angle = a;
      if (!wh.contact) { wh.spin = lerp(wh.spin, (W.driven ? driveF : 0) > 0 ? wh.spin + 0.5 : wh.spin * 0.99, 0.1); wh.skid = 0; continue; }
      this.contacts++;
      const top = this.toWorld(W.at), n = wh.plane.n;
      // The strut: spring, damper (stiffer one way than the other), a bump stop at the end of its travel.
      const damp = wh.cv > 0 ? s.susp.bump : s.susp.rebound;
      let fs = s.susp.kEff * wh.c + damp * wh.cv + arb[i];
      // Past its travel: the bump stop's rubber and the tyre squashing, stiff but giving, and damped (they soak a hit
      // up): a rigid stop threw the jeep's 10 cm of travel off every bump on rough ground, two wheels in the air half
      // the time.
      if (wh.len < 0) fs += s.susp.stop * -wh.len + (wh.cv > 0 ? s.susp.bump * 2 * wh.cv : 0);
      // Its bump stop is rubber, its tyre gives: no more than 8 g through one wheel. (At 4 g a pickup at 30 m/s onto a
      // 20 deg grade, 3.3 g of it the curve's, hit its stops' limit and its belly took the rest at 18 g in one step:
      // the owner, 2026-12-23, "if i go full speed and then hit a slope it slows WAYYY down unrealistically".)
      fs = clamp(fs, 0, mShare * G * (s.ride === 'bike' || s.two_wheel ? 4 : 8));   // (a bike: 4 g, its landings tuned so)
      wh.load = fs;
      // Along the ground's normal, not the body's up: the ground pushes only out of its face (the tyre's grip does the
      // rest). Along a body pitched 1 degree the strut pushed it on at 0.02 g with no one at the throttle: a 16 t APC
      // coasted as if on ice and crept on the flat (the owner, 2026-12-21: "they seem to slide and float more than drive").
      add(n.clone().multiplyScalar(fs), top);
      // The tyre at its contact patch, in the ground's plane.
      const patch = top.clone().addScaledVector(up, -(wh.len + W.r));
      const heading = fwdB.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), a).applyQuaternion(qi);
      const f = heading.addScaledVector(n, -heading.dot(n)).normalize(), l = n.clone().cross(f).normalize();
      const vc = this.velAt(patch), vlong = vc.dot(f), vlat = vc.dot(l);
      wh.vlong = vlong;
      const fz = Math.max(fs, 0), mu = s.tyre.mu, max = mu * fz;
      // What stops it sliding outright this step, gravity along the ground included (held on a slope, not creeping):
      // by the patch's own effective mass (its lever arm to the centre of mass turns the body too), shared between the
      // wheels on the ground and eased (each wheel does part, all together settle it without ringing step to step).
      const mLat = 1 / this.kAt(patch, l), mLong = 1 / this.kAt(patch, f), relax = 0.7 / nContact;
      const needLat = -(vlat / H) * mLat * relax - g.dot(l) * mShare, needLong = -(vlong / H) * mLong * relax - g.dot(f) * mShare;
      // Sideways: the magic formula on its slip angle at speed; at a crawl the patch simply holds (static grip).
      const alpha = Math.atan2(vlat, Math.max(Math.abs(vlong), 0.5));
      const mf = -Math.sign(vlat) * Math.abs(magic(alpha, s.tyre.B, s.tyre.C, s.tyre.E)) * max;
      const blend = clamp((Math.abs(vlong) - 1.5) / 3, 0, 1);
      let fy = lerp(clamp(needLat, -max, max), Math.sign(mf) * Math.min(Math.abs(mf), Math.abs(needLat)), blend);
      // Along: the drive (its share), the brakes (by torque, front biased), rolling resistance; never more than
      // stops the wheel's ground speed this step (a brake holds, it does not push back).
      // Its share of the drive, climbing: by the load on it (a driver locks its differentials for a hill: the pull goes
      // where the grip is), not evenly (up a steep grade the light front tyres were given the same push as the loaded back ones,
      // broke loose and slid while the back ones had grip to spare).
      const loadSum = driven.reduce((t, j) => t + Math.max(0, this.wheels[j].load || 0), 0);
      let fx = W.driven && driven.length ? (loadSum > 1 && this.climbing ? (driveF * Math.max(0, this.wheels[i].lastLoad ?? fz)) / Math.max(1, driven.reduce((t, j) => t + Math.max(0, this.wheels[j].lastLoad ?? this.wheels[j].load ?? 0), 0)) : driveF / driven.length) : 0;
      // Climbing slowly (a grade steeper than 10 degrees, under 5 m/s) the drive on each tyre is held just under its
      // grip: a driver feathering the throttle up a hill, or the traction control these trucks have; spun, a tyre slides
      // on its sliding grip and the climb stalls. On the flat it still peels out floored from a stop.
      if (W.driven && this.climbing && Math.abs(fx) > 0.98 * s.tyre.muL * fz) fx = Math.sign(fx) * 0.98 * s.tyre.muL * fz;
      // A rider works the throttle to the grip he has: leaned over, the drive kept inside what the rear tyre has left
      // along after what the turn takes across (the friction ellipse), so it drives out of a turn, not spins out of it.
      if (s.ride && W.driven && !this.in.hand && fx * (vlong || 1) > 0) {
        const sL0 = s.tyre.muL * fz, sY0 = s.tyre.muY * fz, room = sL0 * Math.sqrt(Math.max(0, 1 - (fy / Math.max(1, sY0)) ** 2));
        fx = clamp(fx, -0.95 * room, 0.95 * room);
      }
      const bias = W.front ? s.brakes.bias : 1 - s.brakes.bias, nAxle = s.wheels.filter((x) => x.front === W.front).length || 1;
      // Each wheel's brake up to its own grip under its load at the moment (a proportioning valve: the light end does
      // not lock while the loaded end is left with grip to spare; braking downhill the front of a jeep is light). The
      // trailing ones (the back going forward, the front rolling backwards) are kept short of locking, as the valve
      // does (a locked trailing end swaps ends); the leading ones lock with the pedal down hard (no ABS on these: a
      // hard stop skids it straight on, not steering).
      let brakeF2 = 0;
      // (A ridden machine's front: never past its own grip, and, unless he leans forward for a stoppie, no more than
      // stops it at the rate that just keeps its rear down: its centre of mass's reach to the front axle over its
      // height, in g, less a tenth: what a rider's hand feels for.)
      const stopCap = s.ride && W.front ? (s.mass * G * Math.abs(s.com.z - W.at.z) / Math.max(0.3, s.com.y)) * ((this.in.lean || 0) >= 0.3 ? 1.08 : 0.9) / Math.max(1, s.wheels.filter((x) => x.front).length) : Infinity;
      const brakeF = (s.ride && W.front ? this.easeBrake : 1) * Math.min(stopCap, s.ride && W.front ? s.tyre.muL * fz : Infinity,  Math.max((this.brake * s.brakes.torque * 2 * bias * (4 / s.wheels.length)) / W.r, this.brake * s.tyre.muL * fz * ((W.front === this.speed >= 0) ? 1.25 : 0.8))) + s.tyre.crr * fz;
      // The handbrake on its wheels (the back ones, or the definition's): pulled at speed, it locks them (a handbrake
      // turn: the back end, locked, loses its hold across and comes round).
      const hb = !!this.in.hand && W.hand;
      if (hb) brakeF2 = Math.max(brakeF, s.tyre.muL * fz * 1.5);
      // A hill hold stops it only going back, never holds it from going on.
      const bF = Math.max(brakeF, brakeF2);
      let holdF = clamp(needLong - fx, -bF, bF);
      if (this.hill && Math.sign(holdF) !== this.hill) holdF = 0;
      fx += holdF * (nAxle ? 1 : 1);
      // The grip: drive or brake and corner together share one, an ellipse of its static grip along (mu_long) and
      // across (mu_lat). Asked for more, the tyre breaks loose and slides on its sliding grip (mu_k) till what is asked
      // of it falls back under that: locked under the brakes it slides the way it is going and does not steer; spun
      // under power it pushes along and loses its hold across (the back steps out); sliding through a turn it scrubs
      // (the owner, 2026-12-20: "they should be able to peel out and skid, just like real ones, as well as operate
      // within its mu sub s range").
      const sL = s.tyre.muL * fz, sY = s.tyre.muY * fz, kR = s.tyre.muK ? s.tyre.muK / s.tyre.mu : 0.8;
      const ask = sL > 0 && sY > 0 ? Math.hypot(fx / sL, fy / sY) : 0, spd = Math.hypot(vlong, vlat);
      const braking = (this.brake > 0.05 || hb) && fx * vlong < 0, driving = W.driven && Math.abs(driveF) > 1 && !braking;
      // Cornering alone holds on its slip-angle curve (it peaks at mu_s and falls away past it); it breaks loose under
      // the brakes or the power (when they alone ask about all its grip along), or once it is sideways past a drift
      // (over 17 degrees of slip).
      if (!wh.slide && ask > 1 && (spd > 0.4 || driving) && (((braking || driving) && Math.abs(fx) > sL * 0.9) || Math.abs(alpha) > 0.3)) wh.slide = true;
      else if (wh.slide && (ask < kR * 0.95 || (spd < 0.3 && !driving))) wh.slide = false;
      wh.locked = wh.slide && braking; wh.spinning = wh.slide && driving && !wh.locked;
      if (wh.locked && spd > 0.05) {
        // A locked tyre: its sliding grip straight against the way its patch moves.
        const k = (kR * fz * s.tyre.muL) / spd;
        fx = -vlong * k; fy = -vlat * k;
      } else if (wh.spinning) {
        // A spinning tyre: its sliding grip along, a little across.
        fx = Math.sign(fx || driveF) * kR * sL * 0.95; fy = clamp(fy, -kR * sY * 0.3, kR * sY * 0.3);
      } else if (wh.slide) {
        if (ask > 0) { fx *= kR / ask; fy *= kR / ask; }
      } else if (ask > 1) { fx /= ask; fy /= ask; }
      wh.skid = wh.slide ? clamp(0.3 + (wh.spinning ? 0.5 : spd / 12), 0, 1) : ask > 0.9 ? (ask - 0.9) * 2 : 0;
      add(f.clone().multiplyScalar(fx).addScaledVector(l, fy), patch);
      // The wheel's turn for drawing: rolling, spinning up when it slips under power, locked under the brakes.
      const roll = vlong / W.r;
      wh.spin = wh.spinning ? roll + Math.sign(fx) * 25 : wh.locked ? 0 : roll;
      wh.slip = alpha;
    }
  }

  // --- a ridden machine (a motorcycle or a quad): its rider's balance and weight (the owner, 2026-12-23: "for the
  // physics, think motocross madness quality or better").
  // Its lean (rad, + toward `side`: the right of where it heads, on the level), the side, its nose's pitch up.
  frame() {
    const fw = this.forward, fh = new THREE.Vector3(fw.x, 0, fw.z), up = this.up;
    if (fh.lengthSq() < 1e-6) fh.set(0, 0, 1);
    fh.normalize();
    const side = fh.clone().cross(new THREE.Vector3(0, 1, 0)).normalize();
    return { fw, fh, side, up, lean: Math.atan2(up.dot(side), up.y), pitch: Math.asin(clamp(fw.y, -1, 1)) };
  }
  // + steer on the stick turns it toward `side` when this is + (the sim's own steering, its front's way).
  get steerToSide() { return STEER_TO_SIDE; }

  // A motorcycle's front wheel: the angle its lean needs (its steady turn, tan lean = v^2 / g R, so the turn and the
  // lean agree and it balances), plus the countersteer that starts a lean (the bars the other way for a moment), and
  // at walking pace the bars straight from the stick (feet down, no lean to speak of).
  bikeSteer(base) {
    const b = this.s.bike, v = Math.abs(this.speed), lean = this.frame().lean;
    const wb = b.base || base, u = clamp(this.in.steer, -1, 1) * this.steerToSide;   // + : toward side
    const turnFor = (phi) => { if (v < 0.5) return 0; const R = (v * v) / (G * Math.max(1e-3, Math.tan(Math.abs(phi)))); return Math.sign(phi) * Math.atan(wb / R); };
    const fast = clamp((v - b.balanceV * 0.6) / (b.balanceV * 0.8), 0, 1);
    let want = turnFor(lean) * fast + u * this.s.steer.max * (1 - fast);
    // Countersteer: while it is still short of the lean asked for, the front the other way (up to countersteer_deg,
    // for countersteer_s from the start of the lean), then into the turn.
    const gap = this.leanCmd - lean;
    if (this.csT > 0 && fast > 0.5) want -= Math.sign(gap) * Math.min(b.cs, Math.abs(gap) * 0.5) * (this.csT / b.csS);
    if (this.speed < 0) want = -want;
    return clamp(want, -this.s.steer.max, this.s.steer.max) * this.steerToSide;
  }

  // The rider: balance (a bike: to the lean its turn needs, a foot down at a crawl, on its stand parked), his weight
  // forward and back (lean: + forward; down on the bars or back over the rear wheel: a wheelie or a stoppie by the
  // machine's own torques), into the turn on a quad, and in the air he turns it (pitch by his weight, a whip, a turn).
  // Thrown (a bad landing, on its side, over the bars), he is off it: crashed till it is put right again.
  riderForces(T) {
    const s = this.s, b = s.bike, r = s.rider, f = this.frame(), v = Math.abs(this.speed);
    const onGround = this.wheels.some((x) => x.contact);
    const was = this.air;
    this.air = onGround ? 0 : this.air + H;
    if (!onGround) this.airMax = Math.max(this.airMax, this.air);
    const riding = this.in.rider !== false && !this.crashed;
    const lean = f.lean, rollRate = this.av.dot(f.fw), up = new THREE.Vector3(0, 1, 0);
    const Ir = s.inertia.z, Ip = s.inertia.x, Iy = s.inertia.y;
    // About its side: + lifts its nose.
    const pitchAxis = f.fw.clone().cross(f.up).normalize();   // (front x up: turning about it lifts the front)
    const pitchRate = this.av.dot(pitchAxis);
    const u = clamp(this.in.steer, -1, 1) * this.steerToSide, ln = clamp(this.in.lean || 0, -1, 1);
    // Landing: how it met the ground after a jump. Square on its wheels it rides on (its long travel soaks it up);
    // 50 degrees off the ground's slope, or a drop its springs cannot take, throws him.
    if (onGround && was > 0.35 && riding) {
      const n = this.wheels.find((x) => x.contact)?.plane?.n || up, off = THREE.MathUtils.radToDeg(Math.acos(clamp(f.up.dot(n), -1, 1)));
      const vIn = -this.v.dot(n);
      this.lastLanding = { off: +off.toFixed(1), vIn: +vIn.toFixed(2), air: +was.toFixed(2) };
      if (off > 50 || vIn > 13) this.crash(Math.abs(f.pitch) > 1.1 && this.airMax < 1.2 && !this.jumped ? 'looped out' : off > 50 ? 'landed crooked' : 'landed too hard');
    }
    // Over on its side, or over backwards or on its nose, on the ground: he is off.
    if (riding && (this.contacts > 0 || onGround) && (Math.abs(lean) > THREE.MathUtils.degToRad(b ? 72 : 65) || Math.abs(f.pitch) > THREE.MathUtils.degToRad(78))) this.crash(Math.abs(f.pitch) > THREE.MathUtils.degToRad(78) ? 'looped out' : 'fell over');
    if (onGround) {
      // His weight forward or back: a torque about its side (half of him moved by rider_shift_m). Up on a wheelie he
      // asked for, he moves to hold it at the height he leans for (back to raise it, forward as it passes).
      const fr0 = this.wheels.filter((x, i) => s.wheels[i].front), up0 = fr0.length && fr0.every((x) => !x.contact);
      // (He reads where it is going, not only where it is: the angle a third of a second on at the rate it rises.)
      const ahead = THREE.MathUtils.radToDeg(f.pitch - (this.pitch0 ?? 0) + pitchRate * 0.3);
      const held = riding && ln < -0.3 && up0, wantUp = 12 + (22 * (-ln - 0.3)) / 0.7;
      if (riding) T.addScaledVector(pitchAxis, held ? r.kg * G * r.shift * clamp((wantUp - ahead) / 8, -1, 1) : -ln * r.kg * G * r.shift);
      // Easing off as a rider does: the throttle on a wheelie (unless he leans back for one), the front brake on a
      // stoppie (unless he leans forward for one): a held throttle does not loop it, a hard stop does not flip it.
      // (Measured once a wheel is off the ground: from the pitch it had with both down, so a hill or the squat under
      // power is not taken for one.)
      const fronts = this.wheels.filter((x, i) => s.wheels[i].front), rears = this.wheels.filter((x, i) => !s.wheels[i].front);
      const frontUp = fronts.length && fronts.every((x) => !x.contact) && rears.some((x) => x.contact);
      const rearUp = rears.length && rears.every((x) => !x.contact) && fronts.some((x) => x.contact);
      if (!frontUp && !rearUp) this.pitch0 = f.pitch;
      const lift = THREE.MathUtils.radToDeg(f.pitch - (this.pitch0 ?? 0)), liftAhead = lift + THREE.MathUtils.radToDeg(pitchRate) * 0.3;
      this.wheelie = frontUp ? lift : 0; this.stoppie = rearUp ? -lift : 0;
      // He feels it coming before it lifts: the front's share of the weight going (under 8%), or the rear's (under
      // 12%). Not asking for a wheelie he rolls off and moves over the bars; leaning back he holds one, the throttle
      // worked to keep the front at the height he leans for (12 to 34 deg: short of its balance point, past which no
      // throttle brings it back: on a climb, or thrown up by a bump, it loops). Not asking for a stoppie, he eases the
      // front brake as the rear goes light.
      const all = this.wheels.reduce((t, x) => t + x.load, 0) || 1;
      const fShare = fronts.reduce((t, x) => t + x.load, 0) / all, rShare = rears.reduce((t, x) => t + x.load, 0) / all;
      if (riding && ln < -0.3) {
        const want = 12 + 22 * (-ln - 0.3) / 0.7;
        this.feather = frontUp ? clamp(1 - (liftAhead - want) / 5, 0, 1) : 1;
      } else this.feather = riding ? (frontUp ? clamp(1 - Math.max(0, liftAhead - 1) / 4, 0.03, 1) : clamp(fShare / 0.08, 0.25, 1)) : 1;
      this.easeBrake = riding && ln < 0.3 ? (rearUp ? clamp(1 - Math.max(0, -liftAhead) / 4, 0.1, 1) : clamp(rShare / 0.07, 0.55, 1)) : 1;
      if (riding && frontUp && ln > -0.3) T.addScaledVector(pitchAxis, -r.kg * G * r.shift * clamp(lift / 6, 0, 1));
      if (riding && rearUp && ln < 0.3) T.addScaledVector(pitchAxis, r.kg * G * r.shift * clamp(-lift / 6, 0, 1));
      if (b) {
        // The lean asked for: the stick's share of what grip and the bike allow at this speed, eased at lean_rate.
        const vb = b.balanceV, fast = clamp((v - vb * 0.6) / (vb * 0.8), 0, 1);
        // (Never past what its tyres hold across: nine tenths of tan-1 of their grip, the rest kept for the throttle and
        // the bumps, as a rider does. Asked for all of it, it washed out.)
        const gripLean = Math.min(b.maxLean, Math.atan(0.88 * s.tyre.muY), Math.atan((v * v) / (G * ((b.base || 1.4) / Math.tan(s.steer.max)))));
        let want = riding ? u * gripLean * fast : 0;
        const parked = !riding && !this.crashed && b.stand != null && v < 0.6;
        // Parked on its stand: it leans on it.
        if (parked) { want = b.stand; if (Math.abs(lean - b.stand) < 0.02) this.parkedOnce = true; }
        if (riding) this.parkedOnce = false;
        const before = this.leanCmd;
        this.leanCmd += clamp(want - this.leanCmd, -b.leanRate * H, b.leanRate * H);
        const dir = Math.sign(want - before);
        if (Math.abs(want - this.leanCmd) > 0.05 && dir && dir !== this.leanDir) { this.csT = b.csS; this.leanDir = dir; }
        if (Math.abs(want - this.leanCmd) < 0.01) this.leanDir = 0;
        this.csT = Math.max(0, this.csT - H);
        if (riding || parked) {
          // Held there: first what its turn and gravity do about the line its tyres touch the ground on (so at the lean
          // its turn needs it is in balance), then a stiff spring and damper to the lean asked for: the rider's balance,
          // and at a crawl his foot on the ground (stiffer). Never more than he could: hit hard, it goes over.
          const hc = Math.max(0.3, s.com.y), aLat = new THREE.Vector3(0, this.av.y, 0).cross(this.v).dot(f.side);
          const ff = s.mass * hc * (G * Math.sin(lean) - aLat * Math.cos(lean));
          // (Damped past critical, and past its most lean a firm stop, as a rider's knee and bars are (#3910 10454, the
          // owner: "the motorcycle handling in FPS is a little squirrely"): A then D flung it 17 degrees past its 45.)
          const wn = fast > 0.5 ? 9 : 14, over = Math.max(0, Math.abs(lean) - b.maxLean) * Math.sign(lean);
          T.addScaledVector(f.fw, clamp(-ff + Ir * (wn * wn * (this.leanCmd - lean - 3 * over) - 2 * 1.25 * wn * rollRate), -s.mass * G * 1.6, s.mass * G * 1.6));
        }
      } else if (riding) {
        // A quad: he hangs off into the turn (his body out over the inside wheels), keeping them down.
        T.addScaledVector(f.fw, u * r.kg * G * 0.45);
      }
    } else if (riding) {
      // In the air: his weight turns it about its side (forward: the nose down), the stick turns it about the up
      // (a turn) and lays it over (a whip), each to a rate he can make; let go, it comes back level under him.
      // (Left alone he keeps it lined up with its flight, as a rider does by feel, so it lands on its wheels the way it
      // flies; leaning, he turns it from there.)
      const path = Math.atan2(this.v.y, Math.hypot(this.v.x, this.v.z)) * Math.sign(this.speed || 1);
      const wantPitch = (path - f.pitch) * 2.5 * (1 - Math.abs(ln)) - ln * 2.4, wantYaw = u * 1.5 * (b ? 1 : 0.8) * YAW_TO_SIDE;
      T.addScaledVector(pitchAxis, (Ip * (wantPitch - pitchRate)) / 0.2);
      T.addScaledVector(up, (Iy * (wantYaw - this.av.dot(up))) / 0.3);
      const wantRoll = u * THREE.MathUtils.degToRad(b ? 35 : 15);
      T.addScaledVector(f.fw, (Ir * ((wantRoll - lean) * 6 - rollRate)) / 0.25);
    }
  }
  crash(why) {
    if (this.crashed) return;
    this.crashed = { why, at: this.p.clone(), v: +this.v.length().toFixed(2), t: this.time };
    this.feather = 1; this.easeBrake = 1;
  }

  // --- a plane (vehspecs planeSpec; the owner, 2026-12-23: "the user needs to be able to take off and land planes,
  // jets, choppers"): W and S set its throttle (it stays where it is put; S at idle on the ground holds the brakes),
  // A and D roll it (it turns by banking; on the ground the nose wheel steers), Space pulls the nose up and Control
  // pushes it down. Its wings lift by their angle of attack and the air's speed squared (thinner air higher up) and
  // stall past 15 deg; drag its own plus the lift's; its flaps come down by themselves slow and low. It weathervanes
  // into its flight path, holds its bank when let go a little, and levels slowly. A jet's thrust is the same at any
  // speed, a propeller's its power over its speed (capped at its static pull).
  planeForces(add, T) {
    const s = this.s, A = s.plane, m = s.mass, I = s.inertia, f = this.forward, up = this.up;
    const right = new THREE.Vector3().crossVectors(f, up).normalize();
    const go = clamp(this.in.go || 0, -1, 1), rise = clamp(this.in.rise || 0, -1, 1), steer = clamp(this.in.steer || 0, -1, 1);
    this.thr ??= 0;
    if (Math.abs(go) > 0.05) this.thr = clamp(this.thr + go * H * 1.0, 0, 1);   // (idle to full in a second, as a hand pushes it)
    if (this.in.pilot === false) this.thr = Math.max(0, this.thr - H * 0.5);
    const brake = go < -0.05 && this.thr <= 0.01;
    const keep = this.in; this.in = { ...keep, go: 0, steer, rise: 0, hand: brake };
    if (s.wheels.length) this.wheelForces(add); this.in = keep;
    const V = this.v.length(), rho = RHO_AIR * Math.exp(-Math.max(0, this.p.y) / 8500);
    const floor = this.groundY; this.planeH = floor == null ? 999 : this.p.y - this.s.com.y - floor;
    // Thrust along its nose (none past its ceiling).
    const tN = (A.jet ? A.static_n : Math.min(A.static_n, (A.P * 0.8) / Math.max(V, 1))) * this.thr * (rho / RHO_AIR) * (this.p.y > A.ceiling_m ? 0 : 1);
    add(f.clone().multiplyScalar(tN), this.p);
    this.stalled = false; this.aoa = 0;
    if (V > 0.5) {
      const vh = this.v.clone().divideScalar(V), along = this.v.dot(f), vUp = this.v.dot(up), vSide = this.v.dot(right);
      const alpha = Math.atan2(-vUp, Math.max(0.1, along)), beta = Math.atan2(vSide, Math.max(0.1, Math.abs(along)));
      this.aoa = alpha;
      const q = 0.5 * rho * V * V, flaps = A.flaps && V < A.vstall * 1.7 && this.planeH < 80 ? 1 : 0, stall = THREE.MathUtils.degToRad(A.stall_deg);
      this.flaps = flaps;
      let CL = A.cl0 + flaps * 0.4 + A.cla * alpha;
      if (Math.abs(alpha) > stall) { this.stalled = along > 0; CL = Math.sign(alpha) * (A.clmax + flaps * 0.4) * Math.max(0.3, 1 - (Math.abs(alpha) - stall) / THREE.MathUtils.degToRad(20)); }
      CL = clamp(CL, -A.clmax, A.clmax + flaps * 0.4);
      if (along <= 0) CL = 0;
      const liftDir = new THREE.Vector3().crossVectors(right, vh).normalize();
      add(liftDir.multiplyScalar(q * A.S * CL), this.p);
      const CD = A.cd0 + flaps * 0.03 + (CL * CL) / (Math.PI * A.e * A.AR) + (this.stalled ? 0.25 : 0);
      add(vh.clone().multiplyScalar(-q * A.S * CD), this.p);
      add(right.clone().multiplyScalar(-q * A.side_area * 0.8 * Math.sin(beta)), this.p);
      // Its controls by the air over them (none at a standstill: on the ground the wheels have it).
      const qn = clamp(q / (0.5 * RHO_AIR * A.vstall * A.vstall), 0, 1.5), qc = Math.min(qn, 1);
      const wp = this.av.dot(right), wr = this.av.dot(f), wy = this.av.dot(up);
      // Stall protection on every plane (he holds Space to climb, as he would in a game): the stick back never takes
      // it past 3 deg short of its stall...
      let pull = rise;
      if (pull > 0) pull *= clamp((stall - THREE.MathUtils.degToRad(3) - alpha) / THREE.MathUtils.degToRad(4), 0, 1);
      // ... nor, off the ground, lets a held pull climb it till it is slower than 1.1 x its stall speed (held back on
      // the stick a jet once went up near vertical, fell under its stall speed and sank back on to the field).
      if (pull > 0 && (this.planeH ?? 0) > 4) pull *= clamp((V - 1.1 * A.vstall) / (0.3 * A.vstall), 0, 1);
      // Slow and nose high, it lowers its nose itself (to level its climb and get its speed back).
      if ((this.planeH ?? 0) > 4 && V < 1.1 * A.vstall && f.y > 0.2) pull = Math.min(pull, -0.3);
      // Pitch: the elevator's rate, the tail pulling its nose toward its flight path (alpha).
      T.addScaledVector(right, I.x * ((pull * A.pitch_rad_s * qc - wp) * 4 * qc - alpha * 2.5 * qn));
      // Roll: the ailerons' rate; let go, its bank eases back level.
      // (Its bank the whole way round: past 90 deg an arcsine read it as coming back, and a fast roll went right over.)
      const bank = Math.atan2(right.y, up.y);
      // (No further than its bank limit: held there, past it eased back.)
      let rollWant = Math.abs(steer) > 0.05 ? steer * A.roll_rad_s : clamp(bank * 0.4, -0.3, 0.3);
      // (Rolling further into its bank slows over the last 30 deg, to none at its limit, and past it rolls it back.)
      if (Math.abs(steer) > 0.05 && Math.sign(rollWant) !== Math.sign(bank) && bank !== 0) rollWant *= clamp((A.bank_max - Math.abs(bank)) / 0.5, -1, 1);
      if (Math.abs(bank) > A.bank_max + 0.05) rollWant = Math.sign(bank) * 0.6;   // (back toward level: a roll opposite to its bank deepens it)
      T.addScaledVector(f, I.z * (rollWant * qc - wr) * 4 * qc);
      // Yaw: its fin into the flight path.
      T.addScaledVector(up, I.y * (-beta * 2.5 * qn - wy * 1.5 * qc));
    }
    T.addScaledVector(this.av, -0.2 * (I.x + I.y + I.z) / 3);
  }

  // --- a helicopter: its main rotor's thrust along its up, the stick tilting it (and the thrust with it) to go, the
  // pedals its tail rotor's yaw, the collective its climb; the pilot's hands are helped as a modern stability system
  // does (let go, it holds its height and comes level), but what it can do is the rotor's: its thrust by rpm, the air's
  // density, ground effect and translational lift, so a heavy one at height or a slow one out of ground effect has
  // little to spare. On the ground it sits on its gear (its wheels) at flat pitch until he lifts.
  heliForces(add, T) {
    const s = this.s, Hh = s.heli, up = this.up, m = s.mass, I = s.inertia, W = m * G;
    // Its gear on the ground first (the wheels: brakes held, the nose wheel by the pedals), the stick kept off them.
    const keep = this.in; this.in = { ...keep, go: 0, steer: keep.steer || 0, rise: 0 };
    this.wheelForces(add); this.in = keep;
    const onGround = this.contacts >= 2;
    // The rotor: wound up while someone flies it, wound down (or kept turning by the air up through it) without.
    const engine = this.in.pilot !== false && !this.engineDead;
    this.rotor ??= 0;
    if (engine) this.rotor = Math.min(1, this.rotor + H / Hh.spin_up_s);
    else {
      const wind = Hh.autorotation ? clamp((-this.v.y - 4) / 10, 0, 0.95) : 0;
      this.rotor += wind > this.rotor ? (wind - this.rotor) * H / 2 : -H / 25;
      this.rotor = Math.max(0, this.rotor);
    }
    const fwd = this.forward.clone().setY(0); if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1); fwd.normalize();
    const right = fwd.clone().cross(new THREE.Vector3(0, 1, 0));
    const vh = Math.hypot(this.v.x, this.v.z);
    // Height: of its wheels over the ground (or water), and of its hub, for ground effect.
    const floor = this.waterTop != null ? Math.max(this.groundY ?? -1e9, this.waterTop) : this.groundY;
    const h = floor != null ? this.p.y - s.com.y - floor : 999;
    const z = Math.max(h + Hh.hub_m, Hh.radius_m * 0.3);
    const ige = z < Hh.ground_effect_m ? Math.min(1.25, 1 / Math.max(0.5, 1 - (Hh.radius_m / (4 * z)) ** 2)) : 1;
    const etl = 1 + 0.12 * smooth(clamp((vh - 4) / 10, 0, 1));
    const sigma = Math.exp(-Math.max(0, this.p.y) / 8500);
    const avail = Hh.thrust_n * this.rotor * this.rotor * sigma * ige * etl;
    // The collective: his up/down is the climb he asks for (let go: hold this height); near the ground a descent eases
    // off in time to touch at under a metre a second.
    const rise = this.in.rise || 0;
    let vy = rise > 0 ? rise * Hh.climb_mps : rise * 8;
    if (vy < 0) vy = Math.max(vy, -Math.sqrt(2 * 1.2 * Math.max(0, h - 0.3)) - 0.5);
    if (this.p.y > Hh.ceiling_m) vy = Math.min(vy, 0);
    let thrust;
    const lifting = this.rotor > 0.9 && engine && (!onGround || rise > 0.05);
    if (!lifting && engine) thrust = Math.min(avail, W * 0.2 * this.rotor * this.rotor);   // flat pitch: it sits
    else if (!lifting) thrust = Math.min(avail, onGround ? 0 : W * this.rotor * this.rotor);   // no engine: what the rotor's spin still gives
    else {
      // (Down to a fifth of its weight in thrust to stop a climb: a pilot drops the collective, it stops in about 2 s.)
      const aY = clamp(4 * (vy - this.v.y), -0.8 * G, 0.7 * G);
      thrust = clamp((m * (G + aY)) / Math.max(0.35, up.y), 0, avail);
    }
    add(up.clone().multiplyScalar(thrust), this.p);
    this.thrust = thrust; this.thrustAvail = avail;
    // The stick: forward tips its nose down (up to 22 deg), back raises it (a stop, then a slow back-up); the pedals
    // turn it, and at speed it banks into the turn as it must to come round (the bank its turn needs, up to 35 deg).
    const go = this.in.go || 0;
    let pitch = go >= 0 ? go * THREE.MathUtils.degToRad(22) : go * THREE.MathUtils.degToRad(16);
    // Let go in the hover (under 12 m/s) its stability system holds it still over the ground: it tilts against its
    // drift (up to 10 deg), as a pilot does, so it stops where he let go instead of sliding on level.
    const hold = 1 - smooth(clamp((vh - 8) / 4, 0, 1));
    if (Math.abs(go) < 0.05) pitch -= clamp(this.v.dot(fwd) * 0.06, -0.17, 0.17) * hold;
    // In the hover the pedals turn it on the spot; at speed the same stick banks it (up to 45 deg) and its nose comes
    // round with its flight as an aircraft's does (the bank's own turn rate, g tan(bank) / v), its slip weathervaned out.
    const steer = this.in.steer || 0, fast = smooth(clamp((vh - 12) / 15, 0, 1));
    // (Never past the bank its spare thrust holds level, as a pilot flies it: a heavy one high up banks less.)
    const bankMax = Math.min(0.785, Math.acos(clamp(W / Math.max(1, avail * 0.97), 0, 1)));
    let roll = steer * bankMax * fast;
    if (Math.abs(steer) < 0.05 || fast < 0.05) roll -= clamp(this.v.dot(right) * 0.06, -0.17, 0.17) * hold;
    const bankNow = Math.asin(clamp(up.dot(right), -1, 1));
    const slip = Math.atan2(this.v.dot(right), Math.max(1, this.v.dot(fwd)));
    const rate = -steer * 0.9 * (1 - fast) + fast * (-(G * Math.tan(bankNow)) / Math.max(vh, 5) - slip * 1.5);
    const upDes = new THREE.Vector3(0, 1, 0).multiplyScalar(Math.cos(pitch)).addScaledVector(fwd, Math.sin(pitch));
    upDes.multiplyScalar(Math.cos(roll)).addScaledVector(right, Math.sin(roll)).normalize();
    // Its attitude toward that (a damped spring, about a second), as strong as its rotor turns (none on the ground at
    // flat pitch: its gear holds it).
    const auth = onGround && !lifting ? 0 : clamp(this.rotor * this.rotor, 0, 1);
    const axis = up.clone().cross(upDes), ang = Math.asin(clamp(axis.length(), -1, 1));
    const wLevel = this.av.clone().sub(up.clone().multiplyScalar(this.av.dot(up)));
    if (axis.lengthSq() > 1e-12) axis.normalize().multiplyScalar(ang * 14);
    T.add(axis.sub(wLevel.multiplyScalar(6)).multiplyScalar(((I.x + I.z) / 2) * auth));
    // Its tail rotor: the yaw rate asked for (as much as it turns: its rpm).
    T.addScaledVector(up, (rate - this.av.dot(up)) * 3 * I.y * clamp(this.rotor * this.rotor, 0, 1));
    // The air: its fuselage broadside (four times its front) and, past its top speed, a wall (it does not go faster).
    const vs = this.v.dot(right);
    add(right.clone().multiplyScalar(-0.5 * RHO_AIR * s.cdA * 4 * vs * Math.abs(vs)), this.p);
    if (vh > Hh.max_mps * 0.9) add(new THREE.Vector3(this.v.x, 0, this.v.z).normalize().multiplyScalar(-W * 0.6 * ((vh / Hh.max_mps - 0.9) * 10) ** 2), this.p);
    // Its gear: up past 15 m and 15 m/s, down under 12 m or 10 m/s.
    this.gearUp ??= false;
    if (!this.gearUp && h > 15 && vh > 15) this.gearUp = true;
    else if (this.gearUp && (h < 12 || vh < 10)) this.gearUp = false;
    this.heliH = h;
  }

  // --- flying: thrusters along its up; it tilts to where it needs to go.
  flyForces(add, T) {
    const s = this.s, F = s.fly, up = this.up, m = s.mass;
    const fwd = this.forward.setY(0); if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, 1); fwd.normalize();
    let vy;
    const above = this.groundY != null ? this.p.y - this.groundY : 999;
    if (this.landing) {
      // Down onto its wheels at a walking pace; touched, the thrusters ease off.
      vy = -1.2;
      if (this.contacts >= 3) { this.landThrust = Math.max(0, (this.landThrust ?? 1) - H / 0.6); if (this.landThrust <= 0) { this.landing = false; return; } }
    } else vy = (this.in.rise || 0) * F.climb_mps;
    const floor = this.waterTop != null ? Math.max(this.groundY ?? -1e9, this.waterTop) : this.groundY;
    const h = floor != null ? this.p.y - floor : 999;
    // A space craft (vehspecs spaceSpec) lands and takes off: Control takes it down (eased over its last metres) onto
    // its hull, where it rests with its thrusters off (and with nobody at its controls it comes down by itself and
    // stays); Space lifts it off. No floor kept under it as the saucer has.
    if (F.space) {
      // Its hull's lowest point over the ground (its origin may be anywhere in it).
      let bottom = Infinity; for (const b of s.hull) bottom = Math.min(bottom, this.toWorld(b).y);
      const low = floor != null ? bottom - floor : 999, pilot = this.in.pilot !== false, rise = this.in.rise || 0;
      this.parked ??= low < 0.6;   // (put down on the ground: it rests there till he lifts it)
      // Its pads on the ground near it, braked.
      if (s.wheels.length && low < 2.5) { const keep = this.in; this.in = { ...keep, go: 0, steer: 0, rise: 0, hand: true }; this.wheelForces(add); this.in = keep; }
      if (!pilot && !this.parked) vy = -clamp(low * 0.15, 1.5, 12);
      // (Down when it touches still and level: the thrusters off only once it sits square on the ground.)
      if ((this.lastContacts > 0 || this.contacts > 0 || low < 0.08) && low < 0.9 && rise <= 0.05 && (vy <= 0 || !pilot) && this.v.length() < 1.2 && up.y > 0.995) { this.parked = true; }
      if (rise > 0.2 && pilot) this.parked = false;
      if (this.parked) { this.thrust = 0; this.spaceParked = true; return; }
      this.spaceParked = false;
      if (vy < 0) vy = Math.max(vy, -Math.sqrt(2 * 1.6 * Math.max(0, low - 0.1)) - 0.35);
      if (this.p.y > (floor ?? 0) + F.ceiling_m) vy = Math.min(vy, 0);
      return this.flyTo(add, T, vy, h);
    }
    // Its floor: coming down at it, it eases off in time (3 m/s/s, as its thrust allows), under it, it climbs back.
    const over = h - (F.floor_m + s.com.y);
    if (!this.landing && vy < 0) vy = Math.max(vy, -Math.sqrt(2 * 3 * Math.max(0, over)));
    if (!this.landing && over < 0) vy = Math.max(vy, -over * 2.5);
    if (!this.landing && this.p.y > (floor ?? 0) + F.ceiling_m) vy = Math.min(vy, 0);
    return this.flyTo(add, T, vy, h);
  }
  // Toward a speed along its heading by the stick and the climb asked (vy): thrust along its own up, leaning to go.
  flyTo(add, T, vy, h) {
    const s = this.s, F = s.fly, up = this.up, m = s.mass;
    const fwd = this.forward.setY(0); if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, 1); fwd.normalize();
    const vDes = fwd.clone().multiplyScalar((this.landing ? 0 : this.in.go) * F.max_mps);
    vDes.y = vy;
    // The acceleration it wants (its speed toward that), within what it can do sideways.
    const aDes = vDes.sub(this.v).multiply(new THREE.Vector3(1.1, 2.2, 1.1));
    const side = Math.hypot(aDes.x, aDes.z), aMax = G * Math.tan(THREE.MathUtils.degToRad(F.max_tilt_deg ?? 24));
    if (side > aMax) { aDes.x *= aMax / side; aDes.z *= aMax / side; }
    aDes.y = clamp(aDes.y, F.space ? -G * 0.95 : -G * 0.6, G * 0.8);
    const want = aDes.clone().add(new THREE.Vector3(0, G, 0));
    // A space craft's thrusters also carry its air drag (its top speed is its own, not where the drag stops it).
    // Ahead it flies on its main engines, not by leaning (the hover thrusters keep it up and level; a lean only turns
    // it aside), so it reaches its own top speed through the air.
    if (F.space) {
      const sp = this.v.length(); want.addScaledVector(this.v, 0.5 * RHO_AIR * s.cdA * sp / m);
      const f3 = this.forward.clone(), along = want.dot(f3);
      const main = clamp(m * along, F.space_reverse ? -F.main_n : 0, F.main_n);
      add(f3.clone().multiplyScalar(main), this.p);
      want.addScaledVector(f3, -main / m);
      this.mainThrust = main;
    }
    // Thrust along its own up: only the part of what it wants that its tilt allows (so it must lean to go).
    const thrust = clamp(m * want.dot(up), 0, F.thrust_n) * (this.landing ? (this.landThrust ?? 1) : 1);
    add(up.clone().multiplyScalar(thrust), this.p);
    // Its attitude: toward the lean that makes that thrust point where it wants (a damped spring, ~0.6 s to settle).
    const upDes = want.normalize(), axis = up.clone().cross(upDes), ang = Math.asin(clamp(axis.length(), -1, 1));
    const I = s.inertia, kp = 36, kd = 11;
    const wLevel = this.av.clone().sub(up.clone().multiplyScalar(this.av.dot(up)));
    if (axis.lengthSq() > 1e-12) axis.normalize().multiplyScalar(ang * kp);
    const tilt = axis.sub(wLevel.multiplyScalar(kd)).multiplyScalar((I.x + I.z) / 2);
    T.add(tilt);
    // Yaw by the stick: its turn rate toward the asked one.
    const rate = -(this.in.steer || 0) * (F.turn_rad_s ?? 0.9);
    T.addScaledVector(up, (rate - this.av.dot(up)) * 4 * I.y);
    this.thrust = thrust;
  }

  // --- the water: buoyancy at each of its float points, drag, its pods' thrust, ballast.
  waterForces(add, T) {
    const s = this.s, W = s.water, up = this.up, m = s.mass;
    const top0 = this.waterTop;
    if (top0 == null) return;
    if (W.sub) return this.subForces(add, T);
    let sub = 0;
    // Diving: ballast floods to neutral when he takes it down; blown out at the surface when he brings it up (a boat
    // has none: it never dives).
    const rise = W.boat ? 0 : this.in.rise || 0;
    const neutral = Math.max(0, W.points.reduce((a, b) => a + b.vol, 0) * RHO_WATER - m);
    if (rise < -0.2) this.ballast = Math.min(neutral, this.ballast + neutral * H / (W.flood_s ?? 1.5));
    else if (rise > 0.2 && this.depth() < 1.2) this.ballast = Math.max(0, this.ballast - neutral * H / (W.blow_s ?? 2));
    add(new THREE.Vector3(0, -this.ballast * G, 0), this.p);
    for (const b of W.points) {
      const at = this.toWorld(new THREE.Vector3(...b.at));
      const top = top0 + this.wave(at);
      const d = clamp((top - (at.y - b.h / 2)) / b.h, 0, 1);
      if (d <= 0) continue;
      sub += d * b.vol;
      const vp = this.velAt(at);
      // Lift by the water it pushes aside, the bob damped (the water's own drag up and down at that point).
      const lift = RHO_WATER * G * b.vol * d - vp.y * (W.heave_damp ?? 900) * b.vol * d;
      add(new THREE.Vector3(0, lift, 0), at);
    }
    this.submerged = sub;
    // In the water as much as floating puts it (its props and its hull's skin): from there on all of it counts.
    const wet = clamp(sub / (m / RHO_WATER), 0, 1);
    if (wet <= 0) return;
    // Hull drag in its own frame: little along it, much across it (its keel), more up and down.
    const qi = this.q.clone().invert(), vb = this.v.clone().applyQuaternion(qi);
    // A boat on the plane rides up on its bottom: less of it in the water, less drag along it.
    const planing = W.plane_mps && Math.abs(vb.z) > W.plane_mps ? 0.55 : 1;
    this.planing = planing < 1;
    const cd = new THREE.Vector3(W.drag_side ?? 1800, W.drag_up ?? 2600, (W.drag_long ?? 140) * planing);
    const fb = new THREE.Vector3(-cd.x * vb.x * Math.abs(vb.x), -cd.y * vb.y * Math.abs(vb.y) - vb.y * 600, -cd.z * vb.z * Math.abs(vb.z) - vb.z * 80).multiplyScalar(wet);
    add(fb.applyQuaternion(this.q), this.p);
    // Turning in the water is slow and heavy: its rotation damped by the water round it.
    T.addScaledVector(this.av, -(W.turn_damp ?? 2600) * wet);
    const fwd = this.forward;
    if (W.boat) {
      // Its prop: ahead, or astern at 40%. Its rudder: the water past it turns it, toward its turn radius at speed;
      // at rest only the prop's wash over it (a little, while he gives it throttle).
      const go = this.in.go || 0;
      add(fwd.clone().multiplyScalar(go * W.thrust_n * (go < 0 ? 0.4 : 1) * wet), this.p);
      const along = this.v.dot(fwd), flow = Math.max(Math.abs(along), Math.abs(go) * 1.2);
      const steer = clamp(this.in.steer || 0, -1, 1);
      this.rudder = -steer * THREE.MathUtils.degToRad(W.rudder.max_deg);
      const want = -steer * Math.sign(along || go || 1) * flow / W.rudder.radius_m;
      T.addScaledVector(up, (want - this.av.dot(up)) * s.inertia.y * 3 * wet * Math.min(1, flow / 2));
      return;
    }
    // The pods: thrust along its front, swivelled to turn (even standing still), and up and down to hold a depth.
    add(fwd.clone().multiplyScalar((this.in.go || 0) * W.thrust_n * wet), this.p);
    T.addScaledVector(up, -(this.in.steer || 0) * (W.turn_nm ?? 2400) * wet * (1 + Math.abs(this.speed) * 0.25));
    const vUp = this.v.y, wantUp = this.depth() > 0.3 || rise < -0.2 ? rise * (W.dive_mps ?? 1.6) : 0;
    // Its vertical thrusters push all of it, the water it carries in its tanks too.
    const mm = m + this.ballast;
    if (this.ballast > neutral * 0.5) add(new THREE.Vector3(0, clamp((wantUp - vUp) * mm * 2, -mm * G * 0.3, mm * G * 0.3), 0), this.p);
  }

  // --- a submarine (vehspecs subSpec; the owner, 2026-12-23: "the water ones float/sink/move properly in the water"):
  // its buoyancy points hold it up by how much of each is under; its tanks' water (ballast) weighs it down: flooded
  // (Control) it dives, blown (Space) it rises, and let go its trim holds the depth it is at (water let in or blown
  // out within its pumps' rates, as a trim system does). Its prop drives it to its top speed under, less at the
  // surface (its bow wave); its rudder turns it by the water past it; its dive planes pitch it by speed squared
  // (and the stick's up and down tilts it to dive or climb as it goes); a small one has thrusters to go up and down
  // and to turn on the spot. Past its rated depth a warning, past its crush depth its hull gives (crush).
  subForces(add, T) {
    const s = this.s, W = s.water, S = W.sub, up = this.up, m = s.mass, top0 = this.waterTop;
    const rise = clamp(this.in.rise || 0, -1, 1), go = clamp(this.in.go || 0, -1, 1);
    // Depth: of its middle (its points' height) under the top.
    const mid = this.toWorld(new THREE.Vector3(0, S.hull_h / 2, 0)).y, depth = Math.max(0, top0 - mid);
    this.subDepth = depth;
    this.ballast ??= 0;
    const vy = this.v.y;
    if (rise < -0.2) { this.ballast = Math.min(S.ballast_kg, this.ballast + S.fill_kg_s * -rise * H); this.holdDepth = null; }
    else if (rise > 0.2) { this.ballast = Math.max(0, this.ballast - S.vent_kg_s * rise * H); this.holdDepth = null; }
    else if (depth > S.hull_h * 0.6) {
      // Trim: hold the depth it was let go at (its sinking or rising stopped first).
      if (this.holdDepth == null && Math.abs(vy) < 0.15) this.holdDepth = depth;
      const err = this.holdDepth == null ? 0 : depth - this.holdDepth;
      const want = clamp(-vy * 3 + err * 0.12, -1, 1);   // >0: lighter (rising), <0: heavier
      const rate = want > 0 ? S.vent_kg_s : S.fill_kg_s;
      this.ballast = clamp(this.ballast - want * rate * H, 0, S.ballast_kg);
    } else this.holdDepth = null;
    add(new THREE.Vector3(0, -this.ballast * G, 0), this.p);
    let sub = 0;
    for (const b of W.points) {
      const at = this.toWorld(new THREE.Vector3(...b.at));
      const top = top0 + (depth < S.hull_h ? this.wave(at) : 0);
      const d = clamp((top - (at.y - b.h / 2)) / b.h, 0, 1);
      if (d <= 0) continue;
      sub += d * b.vol;
      add(new THREE.Vector3(0, RHO_WATER * G * b.vol * d - this.velAt(at).y * W.heave_damp * b.vol * d, 0), at);
    }
    this.submerged = sub;
    const wet = clamp(sub / (m / RHO_WATER), 0, 1);
    if (wet <= 0) return;
    const qi = this.q.clone().invert(), vb = this.v.clone().applyQuaternion(qi), fwd = this.forward;
    // Along it the bow wave at the surface, its smooth hull under.
    const surf = clamp(1 - (depth - S.hull_h * 0.5) / S.hull_h, 0, 1), dl = S.drag_long + (S.drag_long_surf - S.drag_long) * surf;
    const fb = new THREE.Vector3(-W.drag_side * vb.x * Math.abs(vb.x), -W.drag_up * vb.y * Math.abs(vb.y) - vb.y * m * 0.25, -dl * vb.z * Math.abs(vb.z)).multiplyScalar(wet);
    add(fb.applyQuaternion(this.q), this.p);
    T.addScaledVector(this.av, -W.turn_damp * wet * 4);
    // The prop: ahead at full, astern at its reverse share.
    add(fwd.clone().multiplyScalar(go * W.thrust_n * (go < 0 ? S.reverse : 1) * wet), this.p);
    const along = this.v.dot(fwd), I = s.inertia, steer = clamp(this.in.steer || 0, -1, 1);
    this.rudder = -steer * THREE.MathUtils.degToRad(W.rudder.max_deg);
    if (S.small) {
      // Thrusters: up and down, and round on the spot.
      add(new THREE.Vector3(0, rise * W.thrust_n * 0.5 * wet, 0), this.p);
      T.addScaledVector(up, (-steer * 0.35 - this.av.dot(up)) * I.y * 2 * wet);
    } else {
      const flow = Math.abs(along), want = -steer * Math.sign(along || go || 1) * flow / W.rudder.radius_m;
      T.addScaledVector(up, (want - this.av.dot(up)) * I.y * 2 * wet * Math.min(1, flow / 1.5));
    }
    // Pitch: the planes toward the trim asked (the stick's up and down while it moves), by speed squared; else level
    // (its buoyancy points over its centre right it too).
    const vmax = Math.sqrt(W.thrust_n / S.drag_long), k = clamp((along / vmax) ** 2 * 4, 0, 1);
    // (Control, rise < 0: the nose down; Space: up. Going astern the planes act the other way.)
    const pitchWant = depth > S.hull_h * 0.6 || rise < 0 ? rise * THREE.MathUtils.degToRad(S.trim_deg) * Math.sign(along || 1) : 0;
    this.planes = clamp(-rise, -1, 1) * THREE.MathUtils.degToRad(S.planes_deg) * (k > 0.02 ? 1 : 0);
    const f = fwd.clone(), pitch = Math.asin(clamp(f.y, -1, 1)), right = new THREE.Vector3().crossVectors(f, up).normalize();
    // (Level at rest by its trim; the planes' pitch asked comes in as it gathers way.)
    const wp = this.av.dot(right), target = pitchWant * Math.min(1, k);
    T.addScaledVector(right, (clamp(target - pitch, -0.3, 0.3) * 1.5 - wp * 2.5) * I.x * wet);
    // Roll: kept level (its keel weight).
    const r = up.dot(right), wr = this.av.dot(f);
    T.addScaledVector(f, (r * 2 - wr * 2.5) * I.z * wet);
    // Depths: rated, then crushing (vehicle.js takes hp for it).
    this.overDepth = depth > S.max_depth; this.crushing = depth > S.crush_depth ? depth - S.crush_depth : 0;
  }

  wave(at) {
    const t = this.time;
    return 0.05 * Math.sin(at.x * 0.6 + t * 1.3) + 0.035 * Math.sin(at.z * 0.9 - t * 1.7) + 0.02 * Math.sin((at.x + at.z) * 1.7 + t * 2.3);
  }

  // --- water it drives into (the owner, 2026-12-23: "the water was not realistic when I hit it with the vehicle it
  // was just like a top layer or texture"): the share of its hull under the water (wet) holds it up (a car is no
  // boat: full under, its air lifts 85% of its weight, so it settles and sinks), drags it by its area in the water
  // (water is 800 times as dense as air: into a lake at speed it slows hard, and bow-waves), and past three quarters
  // up its sides its engine drowns (no drive till it is out). Its entry and its spray are for the page (splash).
  wadeForces(add) {
    const s = this.s, top = this.waterTop;
    if (top == null) { this.wet = 0; this.drowned = false; return; }
    const [w, h, l] = s.size, clr = Math.min(s.clr, h * 0.5), oy = this.p.y - s.com.y;
    const wet = clamp((top - (oy + clr)) / Math.max(0.2, h - clr), 0, 1), was = this.wet || 0;
    this.wet = wet;
    if (wet > 0.85) this.drowned = true; else if (wet < 0.3) this.drowned = false;
    if (wet <= 0) return;
    const m = s.mass, d = wet * (h - clr);
    // Afloat by the water it pushes aside, its bob damped; at its middle, a little over its centre (it rights).
    add(new THREE.Vector3(0, 0.85 * m * G * wet - this.v.y * m * 2.2 * wet, 0), this.p.clone().addScaledVector(this.up, 0.1));
    // Drag: along it by its width in the water, across it by its length, under it by its plan.
    const fw = this.forward, side = new THREE.Vector3().crossVectors(fw, this.up).normalize();
    const vf = this.v.dot(fw), vs = this.v.dot(side), cd = 0.5 * RHO_WATER * 0.9;
    const vu = this.v.y;
    const f = fw.clone().multiplyScalar(-cd * w * d * vf * Math.abs(vf)).addScaledVector(side, -cd * l * d * vs * Math.abs(vs)).add(new THREE.Vector3(0, -cd * 1.2 * w * l * vu * Math.abs(vu), 0));
    // (No more than half its speed off in a step: the drag stops it, never throws it back.)
    const cap = 0.5 * m * this.v.length() / H;
    if (f.length() > cap) f.setLength(cap);
    add(f, this.p);
    // The splash: going in (from dry, or deeper fast), by its speed then; and its spray while it pushes through.
    const sp = Math.hypot(vf, vs);
    if (was < 0.05 && wet >= 0.05 && (sp > 1.5 || this.v.y < -2)) this.splash = { speed: Math.max(sp, -this.v.y), wet, t: this.time };
    this.sprayRate = sp * wet;
  }
  // How much of its hull is under water (0 dry, 1 full under): for the page (a fire put out, the engine drowned).
  wading() { return this.wet || 0; }
  // How deep its top is under the water (0 at or over the surface).
  // How far under it has gone: the water over its top (0 when its top is out).
  depth() { return this.waterTop == null ? 0 : Math.max(0, this.waterTop - (this.p.y - this.s.com.y + this.s.size[1] * 0.9)); }

  // --- its hull against the room: each point inside a surface near it is pushed back out, an impulse with friction.
  collide() {
    if (!this.planes.length) return;
    const s = this.s;
    let hardest = 0;
    for (const b of s.hull) {
      const at = this.toWorld(b);
      for (const pl of this.planes) {
        if (at.distanceToSquared(pl.p) > 16) continue;
        const pen = pl.p.clone().sub(at).dot(pl.n);
        if (pen <= -0.005) continue;
        const vp = this.velAt(at), vn = vp.dot(pl.n);
        // Pushed back out of it (its place, not its speed: no hop off it), and its way into it stopped.
        if (pen > 0.002) this.p.addScaledVector(pl.n, (pen - 0.002) * 0.4);
        let j = 0;
        if (vn < 0) {
          const e = vn < -2 ? 0.15 : 0;
          j = (-(1 + e) * vn) / this.kAt(at, pl.n);
          this.apply(pl.n.clone().multiplyScalar(j), at);
          hardest = Math.max(hardest, -vn);
          this.contacts++;
        }
        // Friction along the surface (steel scraping at speed 0.35, slower 0.6, near rest 0.9): as much as the push this step allows, and resting on it, its weight's share
        // (a hull lying on rock does not creep off it: grip at rest is the weight pressing it, not a speed into it).
        const rest = Math.max(0, pl.n.y) * s.mass * G * H / 3;
        if (j > 0 || pen > 0) {
          const vt = this.velAt(at), tan = vt.addScaledVector(pl.n, -vt.dot(pl.n));
          const ts = tan.length();
          if (ts > 1e-4) {
            const dir = tan.divideScalar(ts), jt = Math.min(ts / this.kAt(at, dir), (ts < 0.3 ? 0.9 : ts < 3 || s.ride || s.two_wheel || s.bike ? 0.6 : 0.35) * (j + rest));
            this.apply(dir.multiplyScalar(-jt), at);
          }
        }
      }
    }
    if (hardest > 1.5) this.impact = Math.max(this.impact, hardest);
    // The hardest hit since it was last read (vehicle.js: crash damage), by closing speed.
    if (hardest > this.bump) this.bump = hardest;
  }
  apply(j, at) {
    this.v.addScaledVector(j, 1 / this.s.mass);
    this.av.add(this.worldInvI(at.clone().sub(this.p).cross(j)));
  }

  setMode(m) {
    if (m === this.mode) return;
    this.wake();
    if (m === 'drive' && this.mode === 'fly' && this.contacts < 3) { this.landing = true; this.landThrust = 1; }
    if (m !== 'drive') this.landing = false;
    if (m !== 'water') this.ballast = 0;
    this.mode = m;
  }

  // Tests and the page: what it is doing.
  state() {
    const e = new THREE.Euler().setFromQuaternion(this.q, 'YXZ');
    return {
      at: this.p.toArray().map((x) => +x.toFixed(3)), v: +this.v.length().toFixed(3), speed: +this.speed.toFixed(3), yaw: +this.yaw.toFixed(4),
      pitch: +(THREE.MathUtils.radToDeg(e.x) * -this.s.fwd).toFixed(2), roll: +(THREE.MathUtils.radToDeg(e.z) * -this.s.fwd).toFixed(2), mode: this.mode, gear: this.gear, low: !!this.low, rpm: Math.round(this.rpm),
      ...(this.s.heli ? { rotor: +(this.rotor || 0).toFixed(2), height_m: +(this.heliH ?? 0).toFixed(1), gear_up: !!this.gearUp, thrust_share: +((this.thrust || 0) / (this.s.mass * G)).toFixed(2), spare_thrust: +((this.thrustAvail || 0) / (this.s.mass * G)).toFixed(2) } : {}),
      // (A plane's and a space craft's flight: its airspeed, height over the ground, throttle, angle of attack.)
      ...(this.s.plane ? { air: { airspeed_mps: +this.v.length().toFixed(1), height_m: +(this.planeH ?? 0).toFixed(1), throttle: +(this.thr || 0).toFixed(2), aoa_deg: +THREE.MathUtils.radToDeg(this.aoa || 0).toFixed(1), stalled: !!this.stalled, flaps: +(this.flaps || 0).toFixed(2), stall_mps: +this.s.plane.vstall.toFixed(0) } } : {}),
      ...(this.s.fly?.space ? { space: true, air: { airspeed_mps: +this.v.length().toFixed(1), parked: !!this.spaceParked, thrust_share: +((this.thrust || 0) / (this.s.mass * G)).toFixed(2), main_share: +((this.mainThrust || 0) / (this.s.mass * G)).toFixed(2) } } : {}),
      ...(this.s.water?.sub ? { depth_m: +(this.subDepth ?? 0).toFixed(1), ballast_share: +((this.ballast || 0) / this.s.water.sub.ballast_kg).toFixed(2), hold_depth_m: this.holdDepth == null ? null : +this.holdDepth.toFixed(1), over_rated_depth: !!this.overDepth, crushing: !!this.crushing } : {}),
      ...(this.s.ride ? { lean: +THREE.MathUtils.radToDeg(this.frame().lean).toFixed(1), leanCmd: +THREE.MathUtils.radToDeg(this.leanCmd).toFixed(1), air: +this.air.toFixed(2), crashed: this.crashed?.why || null, landing: this.lastLanding || null } : {}),
      throttle: +this.throttle.toFixed(2), brake: +this.brake.toFixed(2), steer: +THREE.MathUtils.radToDeg(this.steer).toFixed(1), contacts: this.contacts, sleeping: this.sleeping,
      wheels: this.wheels.map((w) => ({ c: +w.c.toFixed(3), load: Math.round(w.load), skid: +w.skid.toFixed(2), slide: w.locked ? 'locked' : w.spinning ? 'spin' : w.slide ? 'slide' : null, contact: w.contact })), landing: this.landing,
    };
  }
}
