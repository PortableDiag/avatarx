// The agent at the wheel (the owner, 2026-12-20: "if I ask the agent to drive or shoot, can it drive around and not
// crash ... I might want to be a passenger and film"). It drives the vehicle through the same controls he does (go,
// steer, rise into the same physics: its tyres, engine, brakes), so it can do no more than he could:
//  - its way: nav.js's search, asked of the room's vehicle step test (set.js driveStepper: its width clear, no slope
//    past what it climbs, no ledge, no deep water), a metre a square; straight where the way is clear;
//  - on it: a point ahead on the way (further the faster), steered to; its speed held under what the bend, the
//    distance left and anything in its path ahead allow (each a real deceleration: no stop it could not make);
//  - stuck (pushing and not moving): it backs off, turned the other way, and finds a way again;
//  - in the air (the saucer's fly mode) it holds a height over the ground and goes straight, over what is in the way;
//    on the water, straight.
// All of it in the room's own frame: the vehicle's place and heading are given in it (h.at).
//
// h: { at() -> { p: Vector3, fwd: Vector3 (unit, flat) } | null, speed() (m/s, + forward), mode() ('drive'|'fly'|'water'),
//      step: the vehicle step test, ground(p) -> y | null, ahead(p, dir, far) -> distance to a wall | null,
//      size: [w, h, l], note(text) }
import * as THREE from 'three';
import { Planner } from './nav.js';

const LAT_G = 3.2;     // the sideways pull it allows itself in a bend (m/s^2): well inside its tyres' grip
const BRAKE = 3.5;     // the deceleration it plans its stops on (m/s^2): a firm stop, not a lock-up
const FLY_UP = 5;      // in the air: its height over the ground (m)

export class Autopilot {
  constructor(h) {
    this.h = h;
    this.goal = null;      // { p: Vector3 (room), roam: bool, say: text }
    this.path = null;      // [Vector3...] the way, ending at the goal
    this.plan = null;      // the search running
    this.state = 'idle';   // idle | planning | driving | backing | arrived | blocked
    this.stuckT = 0; this.backT = 0; this.tries = 0; this.i = 0; this.why = '';
    this.count = { plans: 0, arrived: 0, backed: 0, blocked: 0, braked: 0 };
  }

  get on() { return !!this.goal; }

  // Drive to a point (room frame), or about the room (roam: one place after another).
  goTo(p, say = '') { this.cands = null; this.goal = { p: p.clone(), roam: false, say }; this.avoid = []; this.replan(); }
  roam() { this.goal = { p: null, roam: true, say: 'about the room' }; this.avoid = []; this.pickRoam(); }
  stop(why = 'stopped') { this.cands = null; this.goal = null; this.path = null; this.plan = null; this.state = 'idle'; this.why = why; }

  pickRoam() {
    const at = this.h.at();
    if (!at) return;
    // Places 12-30 m off with ground under them, mostly ahead (not straight behind: it would turn on the spot). Each is
    // tried in turn by a straight line only (a few frames each); the first clear is where it goes. Only with none clear
    // does it search for a way (a short one). A search for each place on Rock Hill's rough ground (0.6 ms a step test,
    // thousands of them) held the truck still 15-25 s at a time (the owner, 2026-12-21: "the agent took the wheel and
    // then didnt really drive").
    const cands = [];
    for (let k = 0; k < 24 && cands.length < 10; k++) {
      const a = Math.atan2(at.fwd.x, at.fwd.z) + (Math.random() - 0.5) * Math.PI * (k < 12 ? 0.9 : 1.5), d = 12 + Math.random() * 18;
      const p = at.p.clone().add(new THREE.Vector3(Math.sin(a) * d, 0, Math.cos(a) * d));
      const y = this.h.ground(p);
      if (y == null) continue;
      p.y = y; cands.push(p);
    }
    if (!cands.length) { this.state = 'blocked'; this.why = 'no ground about it to drive to'; return; }
    this.cands = cands; this.cand = 0; this.goal.p = cands[0];
    if (this.h.mode() !== 'drive') { this.cands = null; this.replan(); return; }
    this.lineTry(); this.planT0 = performance.now(); this.count.plans++; this.state = 'planning';
  }
  // The straight line to the candidate in hand: a search of one square (none past the line).
  lineTry() {
    const at = this.h.at(), q = this.cands[this.cand];
    this.plan = new Planner({ step: this.stepFn(), from: { x: at.p.x, y: at.p.y, z: at.p.z }, to: { x: q.x, y: q.y, z: q.z }, cell: 1, maxNodes: 1, greed: 1.6, partial: false });
  }
  stepFn() {
    const avoid = this.avoid || [];
    return avoid.length ? (q, dx, dz) => (avoid.some((m) => Math.hypot(q.x + dx - m.x, q.z + dz - m.z) < 2) ? null : this.h.step(q, dx, dz)) : this.h.step;
  }

  replan() {
    const at = this.h.at();
    if (!at || !this.goal?.p) return;
    this.path = null; this.i = 0; this.prog = null; this.count.plans++;
    if (this.h.mode() !== 'drive') { this.path = [this.goal.p.clone()]; this.state = 'driving'; return; }
    // Round the places it got stuck at (what is there the step's probes do not see): no way within 2 m of them.
    const step = this.stepFn();
    // Driving about, any way on will do: the best of 120 squares, found in a few frames. With 2500 on Rock Hill's rough
    // ground (no straight line clear) it searched for over 12 s at 4 ms a frame (minutes at a headset's 20 fps) while
    // the truck stood (the owner, 2026-12-21: "it needed me to actually drive it").
    this.plan = new Planner({ step, from: { x: at.p.x, y: at.p.y, z: at.p.z }, to: { x: this.goal.p.x, y: this.goal.p.y, z: this.goal.p.z }, cell: 1, maxNodes: this.goal.roam ? 120 : 2500, greed: 1.6, partial: true });
    this.planT0 = performance.now();
    this.state = 'planning';
  }

  // This frame's controls: { go, steer, rise } (each -1..1), the same as his sticks give.
  update(dt) {
    const out = { go: 0, steer: 0, rise: 0 };
    if (!this.goal) return out;
    const at = this.h.at();
    if (!at) return out;
    const v = this.h.speed(), mode = this.h.mode();
    if (this.state === 'planning') {
      const r = this.plan.run(4);
      if (r === 'busy') return this.hold(out, v);
      this.plan = null;
      // Roaming: the next candidate's line, or (none clear) a short search to the first.
      if (this.cands) {
        if (r == null) {
          if (++this.cand < this.cands.length) { this.goal.p = this.cands[this.cand]; this.lineTry(); return this.hold(out, v); }
          this.goal.p = this.cands[0]; this.cands = null; this.replan(); this.count.plans--; return this.hold(out, v);
        }
        this.cands = null;
      }
      if (r == null) {
        this.count.blocked++;
        if (this.goal.roam && this.tries++ < 6) { this.pickRoam(); return this.hold(out, v); }
        // Roaming with no way found from here (a steep hillside's every square failed its test): it goes for the place
        // straight, to get off it, rather than stand there for good (its motor, grip and the cliff guard still rule).
        if (this.goal.roam) { this.tries = 0; this.path = [this.goal.p.clone()]; this.i = 0; this.state = 'driving'; this.stuckT = 0; this.count.straight = (this.count.straight || 0) + 1; return this.hold(out, v); }
        this.state = 'blocked'; this.why = 'no way there it can drive'; this.h.note?.(`autopilot: ${this.why}`);
        this.goal = null; return this.hold(out, v);
      }
      this.tries = 0; this.planMs = Math.round(performance.now() - this.planT0);
      this.path = [...r.map((q) => new THREE.Vector3(q.x, q.y, q.z)), this.goal.p.clone()];
      this.state = 'driving'; this.stuckT = 0;
    }
    if (this.state === 'backing') {
      this.backT -= dt;
      out.go = -0.6; out.steer = -this.backSteer;
      if (this.backT <= 0) { if (this.goal.roam) this.pickRoam(); else this.replan(); }
      return out;
    }
    if (this.state !== 'driving' || !this.path?.length) return this.hold(out, v);
    // The point to steer for: along the way, further on the faster it goes.
    const look = THREE.MathUtils.clamp(3 + Math.abs(v) * 0.7, 3.5, 12);
    while (this.i < this.path.length - 1 && flat(this.path[this.i], at.p) < look) this.i++;
    const tgt = this.path[this.i], d = tgt.clone().sub(at.p).setY(0), dist = d.length();
    const left = flat(this.path[this.path.length - 1], at.p) + 0;
    if (left < 2.2) {
      if (Math.abs(v) < 0.5) {
        this.count.arrived++;
        if (this.goal.roam) { this.pickRoam(); return this.hold(out, v); }
        this.h.note?.(`autopilot: there${this.goal.say ? ` (${this.goal.say})` : ''}`);
        this.state = 'arrived'; this.goal = null;
      }
      return this.hold(out, v);
    }
    const right = new THREE.Vector3(-at.fwd.z, 0, at.fwd.x);
    const ang = Math.atan2(d.dot(right), d.dot(at.fwd));
    // Behind it and near: back round (a three-point turn's first leg) rather than a circle into what is beside it.
    if (Math.abs(ang) > 2.0 && dist < 10) { this.state = 'backing'; this.backT = 1.6; this.backSteer = Math.sign(ang); this.count.backed++; return out; }
    out.steer = THREE.MathUtils.clamp(ang / 0.55, -1, 1);
    // Its speed: the most the bend (pure pursuit's curvature, 2 sin a / L), the way left and the way clear allow.
    const k = (2 * Math.abs(Math.sin(ang))) / Math.max(1, dist);
    let vt = this.goal.roam ? 7 : 9;
    if (k > 1e-3) vt = Math.min(vt, Math.sqrt(LAT_G / k));
    vt = Math.min(vt, Math.sqrt(2 * BRAKE * Math.max(0, left - 1.5)));
    if (mode === 'drive') {
      const clear = this.h.ahead(at.p, at.fwd, Math.max(6, (v * v) / (2 * BRAKE) + 4)); this.clear = clear;
      if (clear != null) { vt = Math.min(vt, Math.sqrt(2 * BRAKE * Math.max(0, clear - 2.5))); if (clear < 3 && Math.abs(v) < 0.5) { this.count.braked++; this.stuck(dt, ang, true); return this.hold(out, v); } }
    }
    out.go = THREE.MathUtils.clamp((vt - v) * 0.5 + (vt > 0.5 ? 0.25 : 0), -1, 1);
    if (vt < 0.3 && v < 0.4) out.go = 0;
    if (mode === 'fly') {
      const gy = this.h.ground(at.p.clone().setY(at.p.y + 1)) ?? at.p.y - FLY_UP;
      out.rise = THREE.MathUtils.clamp((gy + FLY_UP - at.p.y) * 0.6, -1, 1);
    }
    this.stuck(dt, ang, out.go > 0.3 && Math.abs(v) < 0.25);
    // Not getting anywhere: rocking against something it cannot see (a rock under a corner of it, past the look
    // ahead's ray), its wheels at 0.2-1 m/s and its place the same for a minute (the crew test's way round the row's
    // end, 2026-12-21). Under 0.8 m in 4 s while it means to go is stuck as well.
    if (this.state === 'driving') {
      if (!this.prog || out.go <= 0.3) this.prog = { p: at.p.clone(), t: 0 };
      else if ((this.prog.t += dt) > 4) {
        const moved = flat(this.prog.p, at.p); this.prog = null;
        if (moved < 0.8) { this.count.noHeadway = (this.count.noHeadway || 0) + 1; (this.avoid ||= []).push(at.p.clone().addScaledVector(at.fwd, 2.5)); if (this.avoid.length > 12) this.avoid.shift(); this.state = 'backing'; this.backT = 2.2; this.backSteer = -Math.sign(ang) || 1; this.count.backed++; }
      }
    }
    return out;
  }

  hold(out, v) { out.go = Math.abs(v) > 0.3 ? -Math.sign(v) : 0; return out; }

  stuck(dt, ang, pushing) {
    this.stuckT = pushing ? this.stuckT + dt : 0;
    if (this.stuckT > 2) { this.stuckT = 0; this.state = 'backing'; this.backT = 1.6; this.backSteer = Math.sign(ang) || 1; this.count.backed++; }
  }

  snapshot() {
    return { state: this.state, planMs: this.planMs ?? null, goal: this.goal?.p ? this.goal.p.toArray().map((x) => +x.toFixed(1)) : null, roam: !!this.goal?.roam, way: this.path?.length || 0, at: this.i, route: (this.path || []).map((q) => [+q.x.toFixed(1), +q.z.toFixed(1)]), clear: this.clear == null ? null : +this.clear.toFixed(2), aheadOf: this.h.aheadName?.() || '', why: this.why, ...this.count };
  }
}

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
