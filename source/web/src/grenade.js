// A hand grenade in his hand (#4784 759: "the trigger should pull the pin, and then releasing the grip should throw
// it in the direction that you're swinging").
// A store prop whose model has a pin and a spoon (nodes named so) and is called a grenade, or that the store marks
// with an `explosive` block. The trigger pulls the pin: the pin and its ring come out and fall. The spoon stays down
// while his hand is round it; let go of (thrown, set down, parked), the spoon flies off and the fuse burns, then it
// goes off where it lies: the weapons' own explosion, its blast on the enemies and in a game.
// Without the pin pulled it is a thing like any other: thrown, it lies there to be picked up again.
import * as THREE from 'three';

const PIN = /^(pin|ring|pull_?ring|safety_?pin)(_\d+)?$/i, SPOON = /^(spoon|lever|safety_?lever)(_\d+)?$/i;
const FUSE = 4.2, RADIUS = 6;   // an M67: 4 to 5 s, casualties to 15 m; the blast that fells is kept to 6 m
const num = (v, d) => (Number.isFinite(+v) ? +v : d);

export class Grenades {
  // h: { hands, room() -> the object loose things lie in, explode(at, radius, def, node, name), note(text), pulse(hand index),
  //      sound(kind, at, name), floorY(at) -> the floor's world height under a point (or null), block(node, name) -> the store's
  //      own {fuse_s, blast_radius_m, ...} for this thing, or null }
  constructor(h) { this.h = h; this.live = []; this.bits = []; this.count = { pins: 0, blasts: 0 }; }

  parts(node) {
    const pin = [], spoon = [];
    node.traverse((o) => { if (PIN.test(o.name || '')) pin.push(o); else if (SPOON.test(o.name || '')) spoon.push(o); });
    return { pin, spoon };
  }

  // The held thing x ({node, prop, g}) is a grenade: its record, made once.
  of(x) {
    if (!x?.node) return null;
    let g = this.live.find((q) => q.node === x.node);
    if (g) return g;
    const block = this.h.block?.(x.node, x.prop) || null, parts = this.parts(x.node);
    if (!block && !(parts.pin.length && /grenade/i.test(`${x.prop || ''} ${x.g?.label || ''}`))) return null;
    g = { node: x.node, name: x.prop || x.g?.label || 'grenade', parts, block, armed: false, fuse: null, done: false };
    this.live.push(g);
    return g;
  }

  // The trigger with it in hand. True: it was a grenade (the trigger is its pin, nothing else).
  use(x, on, hand) {
    const g = this.of(x);
    if (!g) return false;
    if (!on || g.armed || g.done) return true;
    g.armed = true; this.count.pins++;
    for (const o of g.parts.pin) this.fall(o, new THREE.Vector3((Math.random() - 0.5) * 0.6, 0.5, (Math.random() - 0.5) * 0.6));
    this.h.pulse?.(hand);
    this.h.sound?.('pin', g.node.getWorldPosition(new THREE.Vector3()), g.name);
    this.h.note?.(`${g.name}: pin pulled`);
    return true;
  }

  // A piece (the pin, the spoon) comes off and falls where it is.
  fall(o, v) {
    const room = this.h.room();
    if (!room || !o.parent) return;
    room.attach(o);
    this.bits.push({ o, v, t: 0 });
  }

  step(dt) {
    this.stepFlying(dt);
    const held = new Set([...this.h.hands.held.values()].map((x) => x.node));
    for (const g of this.live) {
      if (g.done || !g.node.parent) { g.done = true; continue; }
      if (g.armed && g.fuse == null && !held.has(g.node)) {
        // Out of his hand: the spoon goes, the fuse burns.
        g.fuse = num(g.block?.fuse_s, FUSE);
        for (const o of g.parts.spoon) this.fall(o, new THREE.Vector3((Math.random() - 0.5) * 1.5, 2.2, (Math.random() - 0.5) * 1.5));
        this.h.sound?.('spoon', g.node.getWorldPosition(new THREE.Vector3()), g.name);
        this.h.note?.(`${g.name}: thrown, ${g.fuse.toFixed(1)} s`);
      }
      if (g.fuse != null) {
        g.fuse -= dt;
        if (g.fuse <= 0) {
          g.done = true; this.count.blasts++;
          const at = g.node.getWorldPosition(new THREE.Vector3());
          this.h.explode(at, num(g.block?.blast_radius_m, RADIUS), g.block, g.node, g.name);
          this.h.note?.(`${g.name}: went off`);
        }
      }
    }
    this.live = this.live.filter((g) => !g.done);
    for (const b of this.bits) {
      b.t += dt;
      const p = b.o.getWorldPosition(new THREE.Vector3()), floor = this.h.floorY?.(p);
      if (floor != null && p.y <= floor + 0.01) continue;   // lying on the floor
      if (floor == null && b.t > 1.5) continue;
      b.v.y -= 9.81 * dt;
      p.addScaledVector(b.v, dt);
      if (floor != null && p.y < floor + 0.01) p.y = floor + 0.01;
      b.o.position.copy(b.o.parent.worldToLocal(p));
    }
    this.bits = this.bits.filter((b) => { if (b.t < 8) return true; b.o.parent?.remove(b.o); return false; });
  }

  // The agent throws one (#4784 847/848/849: the throw clip played and nothing left her hand): a copy of what she holds
  // goes from her hand, in an arc, to `to` (world), lands, and goes off after its fuse there. The one in her hand is
  // hidden until another is in it (`back` s).
  throwFrom(held, name, from, to, { back = 1.2 } = {}) {
    const room = this.h.room();
    if (!room || !held) return false;
    const block = this.h.block?.(held, name);
    const g = held.clone(true);
    g.traverse((o) => { o.userData = { ...o.userData }; });
    room.add(g);
    held.updateMatrixWorld(true);
    const q = held.getWorldQuaternion(new THREE.Quaternion()), s = held.getWorldScale(new THREE.Vector3());
    const pr = room.getWorldQuaternion(new THREE.Quaternion()).invert(), ps = room.getWorldScale(new THREE.Vector3());
    g.quaternion.copy(pr.multiply(q)); g.scale.set(s.x / ps.x, s.y / ps.y, s.z / ps.z);
    g.position.copy(room.worldToLocal(from.clone()));
    // A lob: there in t seconds, by its distance, under gravity.
    const d = to.clone().sub(from), flat = Math.hypot(d.x, d.z), t = THREE.MathUtils.clamp(flat / 11, 0.5, 1.8);
    const v = new THREE.Vector3(d.x / t, (d.y + 0.5 * 9.81 * t * t) / t, d.z / t);
    held.visible = false;
    setTimeout(() => { held.visible = true; }, back * 1000);
    const spin = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
    this.flying = this.flying || [];
    this.flying.push({ g, v, t: 0, fuse: num(block?.fuse_s, FUSE) * 0.6, block, name, spin, landed: false });
    this.count.thrown = (this.count.thrown || 0) + 1;
    this.h.sound?.('spoon', from, name);
    this.h.note?.(`${name}: thrown by the agent, ${flat.toFixed(1)} m`);
    return true;
  }

  stepFlying(dt) {
    for (const f of this.flying || []) {
      f.t += dt;
      const p = f.g.getWorldPosition(new THREE.Vector3());
      if (!f.landed) {
        f.v.y -= 9.81 * dt;
        const n = p.clone().addScaledVector(f.v, dt), floor = this.h.floorY?.(n);
        if (floor != null && n.y <= floor + 0.04) { n.y = floor + 0.04; f.landed = true; f.v.set(0, 0, 0); }
        else if (f.t > 4) f.landed = true;
        f.g.position.copy(f.g.parent.worldToLocal(n));
        if (!f.landed) f.g.rotateOnAxis(f.spin, dt * 9);
      }
      f.fuse -= dt;
      if (f.fuse <= 0 && !f.done) {
        f.done = true; this.count.blasts++;
        const at = f.g.getWorldPosition(new THREE.Vector3());
        this.h.explode(at, num(f.block?.blast_radius_m, RADIUS), f.block, f.g, f.name, true);
        this.h.note?.(`${f.name}: went off where the agent threw it`);
        f.g.parent?.remove(f.g);
      }
    }
    if (this.flying) this.flying = this.flying.filter((f) => !f.done);
  }

  clear() { for (const b of this.bits) b.o.parent?.remove(b.o); for (const f of this.flying || []) f.g.parent?.remove(f.g); this.flying = []; this.bits = []; this.live = []; }

  snapshot() { return { ...this.count, flying: (this.flying || []).length, live: this.live.map((g) => ({ name: g.name, armed: g.armed, fuse: g.fuse == null ? null : +g.fuse.toFixed(2), pin: g.parts.pin.length, spoon: g.parts.spoon.length })), bits: this.bits.length }; }
}
