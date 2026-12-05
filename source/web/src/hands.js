// Your hands in VR on a room's things (set.json grabbables): the grip button takes the nearest one within reach of
// the hand, else the one the controller points at within 4 m (it flies to the hand); one the agent holds comes out of
// its hand. Let go and it flies with the hand's speed under gravity, bounces off the room's own surfaces and settles;
// one whose set says home goes back to its place a while after it lands. Let go gently by the agent and it takes it.
import * as THREE from 'three';

const REACH = 0.3, POINT = 4, G = 9.8, HOME_AFTER = 6, PASS = 0.55, CATCH = 0.5;
// How a loose thing flies, by what it is: a ball bounces, a balloon floats up.
function kindOf(label) {
  const l = String(label || '').toLowerCase();
  if (/balloon/.test(l)) return { bounce: 0.5, gravity: -0.25, drag: 1.6, ball: false };
  if (/ball/.test(l)) return { bounce: 0.72, gravity: 1, drag: 0.05, ball: true };
  return { bounce: 0.35, gravity: 1, drag: 0.05, ball: false };
}

export class Hands {
  // h: { set, agentNode(name) -> its node while the agent holds it, fromAgent(name), toAgent(name), agentAt() -> world
  //      position of the agent's chest or null, took(name), buzz(i) }
  constructor(h) {
    this.h = h;
    this.held = new Map();   // grip -> { g, node, samples: [[t, Vector3]], snap }
    this.flying = [];        // { g, node, v, spin, r, rest, t }
    this.ray = new THREE.Raycaster();
    this.loose = [];         // things brought to hand (store props, toys): { g: {node: id, label, home: false, loose}, node, toy }
    this.agentHas = null;    // a loose thing the agent caught: { x, t }
  }

  // Where loose things live: the room showing, else the page's world.
  room() { return this.h.set.world || this.h.scene; }

  candidates() {
    const room = (this.h.set.doc?.grabbables || []).map((g) => ({ g, node: this.h.agentNode(g.node) || this.h.set.nodesNamed(g.node)[0] }));
    return [...room, ...this.loose.map((x) => ({ g: x.g, node: x.node }))]
      .filter((c) => c.node && [...this.held.values()].every((x) => x.node !== c.node));
  }

  // Something new into this hand: a store prop's model or a toy. It stays where it is let go (no home).
  spawn(i, grip, obj, label, toy = null) {
    if (!grip) return false;
    const was = this.held.get(grip);
    if (was) this.release(grip);
    const x = { g: { node: `loose-${this.loose.length}-${label}`, label, home: false, loose: true }, node: obj, toy };
    obj.userData.loose = true;
    this.loose.push(x);
    grip.add(obj);
    obj.position.set(0, 0, -0.04);
    this.held.set(grip, { g: x.g, node: obj, samples: [], snap: null, toy });
    this.h.buzz?.(i);
    return true;
  }

  // A loose thing let into the room at a world point with a velocity (a camera's print coming out).
  addLoose(obj, label, at, v) {
    const x = { g: { node: `loose-${this.loose.length}-${label}`, label, home: false, loose: true }, node: obj, toy: null };
    obj.userData.loose = true;
    this.loose.push(x);
    this.room().add(obj);
    this.room().updateMatrixWorld(true);
    obj.position.copy(this.room().worldToLocal(at.clone()));
    const s = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3());
    this.flying.push({ g: x.g, node: obj, v, spin: new THREE.Vector3(0, 1.5, 0), r: Math.max(0.005, Math.min(s.x, s.y, s.z) / 2), rest: 0, t: 0, k: kindOf(label), back: true });
  }

  // The trigger on a held toy uses it (draw, light, photo). False when that hand holds no toy that does something.
  use(grip, on) {
    const x = grip && this.held.get(grip);
    if (!x?.toy?.use) return false;
    x.toy.use(on);
    return true;
  }

  // Put away everything brought to hand, and the drawings.
  putAway() {
    for (const x of this.loose) { x.node.parent?.remove(x.node); }
    for (const [grip, h] of this.held) if (h.g.loose) this.held.delete(grip);
    this.flying = this.flying.filter((f) => !f.g.loose);
    this.loose = []; this.agentHas = null;
  }

  // The node's place in the room, kept the first time a hand moves it.
  keepHome(node) {
    if (!node.userData.home) node.userData.home = { parent: node.parent, pos: node.position.clone(), quat: node.quaternion.clone(), scale: node.scale.clone() };
  }

  goHome(node) {
    const k = node.userData.home;
    if (!k) return;
    k.parent.add(node);
    node.position.copy(k.pos); node.quaternion.copy(k.quat); node.scale.copy(k.scale);
  }

  grab(i, grip, ray) {
    if (!grip || this.held.has(grip)) return false;
    const at = grip.getWorldPosition(new THREE.Vector3());
    const cands = this.candidates();
    let best = null, bd = REACH;
    for (const c of cands) { const d = new THREE.Box3().setFromObject(c.node).distanceToPoint(at); if (d < bd) { bd = d; best = c; } }
    if (!best && ray) {
      const hit = ray.intersectObjects(cands.map((c) => c.node), true).find((x) => x.distance <= POINT);
      if (hit) best = cands.find((c) => { for (let o = hit.object; o; o = o.parent) if (o === c.node) return true; return false; });
    }
    if (!best) return false;
    const { g } = best;
    this.flying = this.flying.filter((f) => f.node !== best.node);
    if (!g.loose && this.h.agentNode(g.node)) this.h.fromAgent(g.node);  // out of the agent's hand: it goes home, then to yours
    if (this.agentHas?.x.node === best.node) this.agentHas = null;
    const node = g.loose ? best.node : this.h.set.nodesNamed(g.node)[0] || best.node;
    if (!g.loose) this.keepHome(node);
    const ws = node.getWorldScale(new THREE.Vector3());
    grip.attach(node);
    // It comes to the palm: its middle eases onto the grip in a moment, its size in the world kept.
    grip.updateMatrixWorld(true);
    const c = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3());
    const to = node.position.clone().sub(grip.worldToLocal(c));
    const gs = grip.getWorldScale(new THREE.Vector3());
    node.scale.set(ws.x / gs.x, ws.y / gs.y, ws.z / gs.z);
    this.held.set(grip, { g, node, samples: [], snap: { from: node.position.clone(), to, t: 0 }, toy: this.loose.find((l) => l.node === node)?.toy || null });
    this.h.buzz?.(i);
    this.h.took?.(g.node);
    return true;
  }

  // Let go: thrown, or handed to the agent when let go gently beside it.
  release(grip) {
    const x = this.held.get(grip);
    if (!x) return false;
    this.held.delete(grip);
    const { node, g } = x;
    const v = velocity(x.samples);
    const p = node.getWorldPosition(new THREE.Vector3());
    const agent = this.h.agentAt?.();
    if (agent && v.length() < 1.2 && p.distanceTo(agent) < PASS) {
      if (g.loose) { this.catchBy(this.loose.find((l) => l.node === node)); return true; }
      this.goHome(node);
      this.h.toAgent(g.node);
      return true;
    }
    this.room().attach(node);
    const s = new THREE.Box3().setFromObject(node).getSize(new THREE.Vector3());
    const spin = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(Math.min(12, v.length() * 3));
    this.flying.push({ g, node, v, spin, r: Math.max(0.01, Math.min(s.x, s.y, s.z) / 2), rest: 0, t: 0, k: { ...kindOf(g.label), ...(this.loose.find((l) => l.node === node)?.toy?.bounce != null && { bounce: this.loose.find((l) => l.node === node).toy.bounce }) } });
    return true;
  }

  // The agent catches a loose thing: in its right hand; a ball goes back to you a moment later, in an arc.
  catchBy(x) {
    if (!x) return;
    const hand = this.h.agentHand?.();
    if (!hand) return;
    this.flying = this.flying.filter((f) => f.node !== x.node);
    hand.attach(x.node);
    x.node.position.set(0, -0.02, 0.05);
    this.agentHas = { x, t: 0 };
    this.h.caught?.(x.g.label);
  }

  // Taken out of the hands and the air (an escape room put it in its socket).
  drop(name) {
    for (const [grip, x] of this.held) if (x.g.node === name) { this.held.delete(grip); this.goHome(x.node); }
    this.flying = this.flying.filter((f) => { if (f.g.node !== name) return true; this.goHome(f.node); return false; });
  }

  // A room change: what lay in the old room went with it; what is in your hands stays there.
  clear() {
    const inHand = new Set([...this.held.values()].filter((x) => x.g.loose).map((x) => x.node));
    for (const [grip, x] of this.held) if (!x.g.loose) this.held.delete(grip);
    this.loose = this.loose.filter((x) => inHand.has(x.node));
    this.flying = []; this.agentHas = null;
  }

  step(dt) {
    const now = performance.now() / 1000;
    for (const [grip, x] of this.held) {
      x.samples.push([now, grip.getWorldPosition(new THREE.Vector3())]);
      while (x.samples.length > 2 && now - x.samples[0][0] > 0.1) x.samples.shift();
      if (x.snap && x.snap.t < 1) { x.snap.t = Math.min(1, x.snap.t + dt / 0.15); x.node.position.lerpVectors(x.snap.from, x.snap.to, x.snap.t); }
    }
    for (const x of this.loose) x.toy?.update?.(dt);
    if (this.agentHas) {
      const a = this.agentHas;
      a.t += dt;
      if (kindOf(a.x.g.label).ball && a.t > 1.6) {
        // Back to you: an arc to your chest in 0.9 s.
        const to = this.h.ownerAt?.();
        if (to) {
          const p = a.x.node.getWorldPosition(new THREE.Vector3()), T = 0.9;
          const v = to.clone().sub(p).divideScalar(T); v.y += 0.5 * G * T;
          this.room().attach(a.x.node);
          const s = new THREE.Box3().setFromObject(a.x.node).getSize(new THREE.Vector3());
          this.flying.push({ g: a.x.g, node: a.x.node, v, spin: new THREE.Vector3(2, 1, 0), r: Math.max(0.01, Math.min(s.x, s.y, s.z) / 2), rest: 0, t: 0, k: kindOf(a.x.g.label), back: true });
          this.h.tossed?.(a.x.g.label);
        }
        this.agentHas = null;
      }
    }
    const room = this.h.set.group || this.h.scene;
    const agent = this.h.agentAt?.();
    for (const f of [...this.flying]) {
      f.t += dt;
      if (f.rest > 0) {
        f.rest += dt;
        if (f.g.home !== false && f.rest > HOME_AFTER) { this.goHome(f.node); this.flying.splice(this.flying.indexOf(f), 1); }
        else if (f.g.loose) this.flying.splice(this.flying.indexOf(f), 1);  // a loose thing just stays where it lies
        continue;
      }
      const p = f.node.getWorldPosition(new THREE.Vector3());
      const k = f.k || kindOf(f.g.label);
      f.v.y -= G * k.gravity * dt;
      if (k.drag) f.v.multiplyScalar(Math.max(0, 1 - k.drag * dt));
      // A loose thing that comes by the agent is caught (a ball thrown to it; not one it just threw back).
      if (f.g.loose && !f.back && agent && p.distanceTo(agent) < CATCH && !this.agentHas) { this.catchBy(this.loose.find((l) => l.node === f.node)); continue; }
      const step = f.v.clone().multiplyScalar(dt), len = step.length();
      let landed = false;
      if (len > 1e-5 && room) {
        this.ray.set(p, step.clone().normalize());
        this.ray.far = len + f.r;
        const hit = this.ray.intersectObject(room, true).find((h) => !inside(h.object, f.node) && seen(h.object) && h.face && !h.object.userData.beam);
        if (hit) {
          const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
          if (n.dot(step) > 0) n.negate();
          p.copy(hit.point).addScaledVector(n, f.r);
          f.v.addScaledVector(n, -2 * f.v.dot(n)).multiplyScalar(k.bounce);
          f.spin.multiplyScalar(0.5);
          landed = (n.y > 0.6 && f.v.length() < 0.7) || (k.gravity < 0 && n.y < -0.6);  // a balloon rests on the ceiling
        } else p.add(step);
      } else p.add(step);
      // Below the floor there is nothing: a room's own floor is the first catch, this the last.
      if (p.y < f.r) { p.y = f.r; f.v.y = Math.abs(f.v.y) * k.bounce; f.v.x *= 0.7; f.v.z *= 0.7; landed = f.v.length() < 0.5; }
      if (k.gravity < 0 && p.y > 6) landed = true;
      if (landed || f.t > (k.gravity < 0 ? 30 : 10)) { f.rest = 0.001; f.v.set(0, 0, 0); }
      f.node.position.copy(f.node.parent.worldToLocal(p));
      if (f.rest === 0 && f.spin.lengthSq() > 1e-4) {
        const q = new THREE.Quaternion().setFromAxisAngle(f.spin.clone().normalize(), f.spin.length() * dt);
        f.node.quaternion.premultiply(q);
      }
    }
  }

  snapshot() {
    return { held: [...this.held.values()].map((x) => x.g.node), loose: this.loose.map((x) => x.g.label), agentHas: this.agentHas?.x.g.label || null, flying: this.flying.map((f) => ({ node: f.g.node, rest: +f.rest.toFixed(2), at: f.node.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(3)) })) };
  }
}

function velocity(samples) {
  if (samples.length < 2) return new THREE.Vector3();
  const [t0, a] = samples[0], [t1, b] = samples[samples.length - 1];
  return t1 > t0 ? b.clone().sub(a).divideScalar(t1 - t0) : new THREE.Vector3();
}
function inside(o, root) { for (let x = o; x; x = x.parent) if (x === root) return true; return false; }
function seen(o) { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; }
