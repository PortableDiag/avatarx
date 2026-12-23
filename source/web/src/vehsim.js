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
const MAX_STEPS = 12;    // 0.1 s of motion a frame at most: past that a hitch is slow motion
const V = () => new THREE.Vector3();
const clamp = THREE.MathUtils.clamp;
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
  const mass = s.mass_kg;
  const [w, h, l] = s.size_m;
  const fwd = s.forward ?? 1;     // which way along z its front is (+1: +Z, the store's; -1: -Z)
  const inertia = s.inertia_kgm2 || [mass * (h * h + l * l) / 12, mass * (w * w + l * l) / 12, mass * (w * w + h * h) / 12];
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
    hull: (s.hull_points || shapeUnder(boxPoints(w, h, l, s.ground_clearance_m ?? 0.25), wheels, s.ground_clearance_m ?? 0.25, h, s.approach_deg ?? 38, s.departure_deg ?? 34, fwd, restDrop)).map((p) => new THREE.Vector3(...p)),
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
    fly: s.fly || null, water: s.water || null,
    modes: s.modes || ['drive'], lift: s.origin_above_ground_m ?? 0.02,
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
    this.in = { go: 0, steer: 0, rise: 0 };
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
    for (let i = 0; i < s.wheels.length; i++) {
      const wh = this.wheels[i], top = this.toWorld(s.wheels[i].at).addScaledVector(up, 0.3);
      const hit = this.w.ray(top, up.clone().negate(), 0.3 + s.susp.travel + s.wheels[i].r + 0.5 + Math.max(0, -this.v.dot(up)) * ahead);
      wh.plane = hit ? { p: hit.point.clone(), n: hit.normal.clone() } : null;
    }
    // The hull: from its centre out to each point, as far as it may get this frame and a little more.
    this.planes = [];
    const c = this.p.clone();
    for (const b of s.hull) {
      const at = this.toWorld(b), r = at.clone().sub(c);
      const vp = this.v.clone().add(this.av.clone().cross(r));
      const to = at.clone().addScaledVector(vp, ahead).addScaledVector(r.clone().normalize(), 0.08);
      const d = to.clone().sub(c), far = d.length();
      if (far < 1e-6) continue;
      const hit = this.w.ray(c, d.divideScalar(far), far);
      if (!hit) continue;
      if (this.planes.some((q) => q.n.dot(hit.normal) > 0.98 && Math.abs(q.n.dot(hit.point) - q.n.dot(q.p)) < 0.03)) continue;
      this.planes.push({ p: hit.point.clone(), n: hit.normal.clone() });
    }
    // Under it, for the flying floor and the water.
    const down = this.w.ray(this.p.clone(), new THREE.Vector3(0, -1, 0), 200);
    this.groundY = down ? down.point.y : null;
    this.waterTop = s.water || s.fly ? this.w.water?.(this.p) ?? null : null;
    if (this.sleeping && this.wheels.some((x, i) => !!x.plane !== x.contact)) this.wake();
  }

  wake() { this.sleeping = false; this.asleep = 0; }

  step() {
    const s = this.s;
    this.time += H; this.steps++;
    const anyIn = Math.abs(this.in.go) > 0.02 || Math.abs(this.in.steer) > 0.02 || Math.abs(this.in.rise) > 0.02;
    if (anyIn) this.wake();
    if (this.sleeping) return;
    const F = new THREE.Vector3(0, -s.mass * G, 0), T = V();
    const add = (f, at) => { F.add(f); T.add(at.clone().sub(this.p).cross(f)); };
    this.contacts = 0;
    if (this.mode === 'drive' || this.landing) this.wheelForces(add);
    if (this.mode === 'fly' || this.landing) this.flyForces(add, T);
    if (this.mode === 'water') this.waterForces(add, T);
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
    const still = this.v.lengthSq() < 0.0025 && this.av.lengthSq() < 0.0025 && !anyIn && (this.mode !== 'fly') && this.contacts >= 3;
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
    if (go > 0.02) {
      if (v < -0.15) { this.throttle = 0; this.brake = go; } else { this.reverse = false; this.throttle = go; this.brake = v < 1 ? 1 : 0; this.hill = v < 1 ? 1 : 0; }
    } else if (go < -0.02) {
      if (v > 0.15) { this.throttle = 0; this.brake = -go; } else { this.reverse = true; this.throttle = -go; this.brake = v > -1 ? 1 : 0; this.hill = v > -1 ? -1 : 0; }
    } else {
      this.throttle = 0;
      // Let go: an electric drive slows itself on its motor (one-pedal driving, about 0.3 g, more going downhill so it
      // never runs away) and holds at a stop; an engine coasts on its engine braking and holds only at a crawl.
      const down = Math.max(0, -this.v.clone().normalize().y);
      this.brake = Math.abs(v) < 0.6 ? 1 : this.s.engine.kind === 'electric' ? clamp(0.33 + down * 1.4, 0, 1) : 0;
    }
    if (this.s.limit && Math.abs(v) > this.s.limit - 0.5) this.throttle *= clamp((this.s.limit - Math.abs(v)) / 0.5, 0, 1);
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
    const grip = s.tyre.mu * G * 1.15, lock = v > 1 ? Math.min(s.steer.max, Math.atan((base * grip) / (v * v))) : s.steer.max;
    const want = clamp(this.in.steer, -1, 1) * lock;
    this.steer += clamp(want - this.steer, -s.steer.rate * H, s.steer.rate * H);
    this.pedals();
    const driven = s.wheels.map((x, i) => (x.driven && this.wheels[i].contact ? i : -1)).filter((i) => i >= 0);
    let wheelSpeed = 0;
    for (const i of driven) wheelSpeed += this.wheels[i].vlong || 0;
    wheelSpeed = driven.length ? wheelSpeed / driven.length : this.speed;
    const driveF = this.mode === 'drive' ? this.drive(wheelSpeed) : 0; this.lastDriveF = driveF;
    for (const w of this.wheels) w.lastLoad = w.load;
    const pitchUp = new THREE.Vector3(0, 0, s.fwd).applyQuaternion(this.q).y * Math.sign(driveF || 1);
    this.climbing = pitchUp > Math.sin(THREE.MathUtils.degToRad(10)) && Math.abs(this.speed) < 5 && Math.abs(driveF) > 1;
    // Each wheel: its strut's length to the ground, the load, then the tyre.
    const loads = [];
    const track = Math.abs(s.wheels[0].at.x * 2) || 1.6;
    for (let i = 0; i < s.wheels.length; i++) {
      const W = s.wheels[i], wh = this.wheels[i], top = this.toWorld(W.at);
      wh.contact = false; wh.load = 0;
      const pl = wh.plane;
      let len = s.susp.travel, rate = 0;
      if (pl) {
        const down = up.clone().negate(), den = down.dot(pl.n) * -1;
        if (den > 0.25) {
          const t = pl.p.clone().sub(top).dot(pl.n) / -den;   // along down from the top to the ground
          const L = t - W.r;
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
      // Its bump stop is rubber, its tyre gives: no more than 4 g through one wheel.
      fs = clamp(fs, 0, mShare * G * 4);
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
      const bias = W.front ? s.brakes.bias : 1 - s.brakes.bias, nAxle = s.wheels.filter((x) => x.front === W.front).length || 1;
      // Each wheel's brake up to its own grip under its load at the moment (a proportioning valve: the light end does
      // not lock while the loaded end is left with grip to spare; braking downhill the front of a jeep is light). The
      // trailing ones (the back going forward, the front rolling backwards) are kept short of locking, as the valve
      // does (a locked trailing end swaps ends); the leading ones lock with the pedal down hard (no ABS on these: a
      // hard stop skids it straight on, not steering).
      let brakeF2 = 0;
      const brakeF = Math.max((this.brake * s.brakes.torque * 2 * bias * (4 / s.wheels.length)) / W.r, this.brake * s.tyre.muL * fz * ((W.front === this.speed >= 0) ? 1.25 : 0.8)) + s.tyre.crr * fz;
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
    // Its floor: coming down at it, it eases off in time (3 m/s/s, as its thrust allows), under it, it climbs back.
    const over = h - (F.floor_m + s.com.y);
    if (!this.landing && vy < 0) vy = Math.max(vy, -Math.sqrt(2 * 3 * Math.max(0, over)));
    if (!this.landing && over < 0) vy = Math.max(vy, -over * 2.5);
    if (!this.landing && this.p.y > (floor ?? 0) + F.ceiling_m) vy = Math.min(vy, 0);
    const vDes = fwd.clone().multiplyScalar((this.landing ? 0 : this.in.go) * F.max_mps);
    vDes.y = vy;
    // The acceleration it wants (its speed toward that), within what it can do sideways.
    const aDes = vDes.sub(this.v).multiply(new THREE.Vector3(1.1, 2.2, 1.1));
    const side = Math.hypot(aDes.x, aDes.z), aMax = G * Math.tan(THREE.MathUtils.degToRad(F.max_tilt_deg ?? 24));
    if (side > aMax) { aDes.x *= aMax / side; aDes.z *= aMax / side; }
    aDes.y = clamp(aDes.y, -G * 0.6, G * 0.8);
    const want = aDes.clone().add(new THREE.Vector3(0, G, 0));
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

  wave(at) {
    const t = this.time;
    return 0.05 * Math.sin(at.x * 0.6 + t * 1.3) + 0.035 * Math.sin(at.z * 0.9 - t * 1.7) + 0.02 * Math.sin((at.x + at.z) * 1.7 + t * 2.3);
  }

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
        // Friction along the surface: as much as the push this step allows, and resting on it, its weight's share
        // (a hull lying on rock does not creep off it: grip at rest is the weight pressing it, not a speed into it).
        const rest = Math.max(0, pl.n.y) * s.mass * G * H / 3;
        if (j > 0 || pen > 0) {
          const vt = this.velAt(at), tan = vt.addScaledVector(pl.n, -vt.dot(pl.n));
          const ts = tan.length();
          if (ts > 1e-4) {
            const dir = tan.divideScalar(ts), jt = Math.min(ts / this.kAt(at, dir), (ts < 0.3 ? 0.9 : 0.6) * (j + rest));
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
      throttle: +this.throttle.toFixed(2), brake: +this.brake.toFixed(2), steer: +THREE.MathUtils.radToDeg(this.steer).toFixed(1), contacts: this.contacts, sleeping: this.sleeping,
      wheels: this.wheels.map((w) => ({ c: +w.c.toFixed(3), load: Math.round(w.load), skid: +w.skid.toFixed(2), slide: w.locked ? 'locked' : w.spinning ? 'spin' : w.slide ? 'slide' : null, contact: w.contact })), landing: this.landing,
    };
  }
}
