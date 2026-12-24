// A room's destructibles (the store's set format, BnB #3910 9403; the owner, 2026-12-22: "make all the structure
// destructable in this map"): `destructibles: [{id, node, hit_nodes, hp, armor {material, rha_mm}, crush_kph,
// stages: [{at_hp_fraction, hide, show, effect, sound}], on_destroy: {hide, show, pieces: [{node, impulse_mps,
// spin_rps, mass_kg}], sound, effect}, colliders_off, colliders_on, respawn_s}]`.
// Rounds and blasts wear one down (through its armour), its stages show as it does, and at nothing it falls: what it
// hides goes, its wreck shows, its pieces fly off its middle and fall to the ground, its collision goes and its
// rubble's comes. After respawn_s it stands again.
import * as THREE from 'three';

const G = 9.81;
const arr = (x) => (Array.isArray(x) ? x : x == null || x === '' ? [] : [x]);
const num = (x, d) => (Number.isFinite(+x) && x !== null && x !== '' ? +x : d);
// How much of a round gets through a structure's armour: an explosive or anti-armour round does its damage whatever
// the wall; a small round against concrete or steel very little (the thicker, the less), against wood most of it.
const SOFT = { wood: 0.15, timber: 0.15, plywood: 0.1, glass: 0.05, drywall: 0.1, sheet_metal: 0.5, mild_steel: 1, steel: 1, brick: 0.6, concrete: 0.7, reinforced_concrete: 1 };
export function armorThrough(armor, type, penMm) {
  if (!armor) return 1;
  if (type === 'explosive' || type === 'heat' || type === 'he') return 1;
  const mm = num(armor.rha_mm, 0) * (SOFT[String(armor.material || '').toLowerCase()] ?? 1);
  if (!(mm > 0)) return 1;
  return THREE.MathUtils.clamp(num(penMm, 8) / mm, 0.02, 1);
}

export class Destructibles {
  // h: { set (the room), play(key, at), effect(kind, at, size), note(text) }
  constructor(h) { this.h = h; this.list = []; this.flying = []; this.ray = new THREE.Raycaster(); }

  load(doc, root) {
    this.clear();
    if (!root || !Array.isArray(doc?.destructibles)) return;
    const byName = new Map();
    root.traverse((o) => { if (o.name && !byName.has(o.name)) byName.set(o.name, o); });
    // three.js names a node as the file does, dots and spaces taken out.
    const find = (n) => (n ? byName.get(n) || byName.get(String(n).replace(/[.\s]/g, '_')) || byName.get(String(n).replace(/[\s.]/g, '')) || null : null);
    const finds = (x) => arr(x).map(find).filter(Boolean);
    // Shared fields once (destructible_defaults, BnB #3910 10433), each entry's own kept.
    const base = doc.destructible_defaults && typeof doc.destructible_defaults === 'object' ? doc.destructible_defaults : {};
    doc.destructibles.map((d) => ({ ...base, ...d })).forEach((d, i) => {
      const od = d.on_destroy || {};
      const hit = finds(d.hit_nodes?.length ? d.hit_nodes : d.node);
      if (!hit.length) return;
      const e = {
        i, id: String(d.id || `d${i}`), def: d, max: Math.max(1, num(d.hp, 100)), hp: Math.max(1, num(d.hp, 100)), dead: false, at: 0,
        hit, hide: finds(od.hide?.length ? od.hide : d.node), show: finds(od.show), offC: finds(d.colliders_off), onC: finds(d.colliders_on),
        pieces: arr(od.pieces).map((p) => ({ o: find(p.node), p })).filter((x) => x.o),
        stages: arr(d.stages).map((s, j) => ({ j, f: num(s.at_hp_fraction, 0.5), s, hide: finds(s.hide), show: finds(s.show), done: false })).sort((a, b) => b.f - a.f),
      };
      for (const x of e.pieces) x.home = { parent: x.o.parent, pos: x.o.position.clone(), q: x.o.quaternion.clone(), auto: x.o.matrixAutoUpdate };
      this.list.push(e);
      this.stand(e);
    });
  }

  clear() {
    for (const e of this.list) this.stand(e);
    this.list = []; this.flying = [];
  }

  // Whole: its own parts shown, its wreck, pieces and stages' "show" hidden, its collision in and its rubble's out.
  stand(e) {
    for (const o of e.hide) o.visible = true;
    for (const s of e.stages) { for (const o of s.hide) o.visible = true; for (const o of s.show) o.visible = false; s.done = false; }
    for (const o of e.show) o.visible = false;
    for (const x of e.pieces) {
      if (x.home.parent && x.o.parent !== x.home.parent) x.home.parent.add(x.o);
      x.o.position.copy(x.home.pos); x.o.quaternion.copy(x.home.q); x.o.visible = false;
      x.o.updateMatrix(); x.o.matrixAutoUpdate = x.home.auto;   // still again: the room keeps it as it was (set.js)
    }
    this.h.set?.setSolid?.(e.offC, true);
    this.h.set?.setSolid?.(e.onC, false);
    this.h.set?.setSolid?.(e.pieces.map((x) => x.o), false);   // its pieces are never ground (they fly)
    e.hp = e.max; e.dead = false; e.at = 0;
    this.flying = this.flying.filter((f) => f.e !== e);
  }

  centre(e) {
    const b = new THREE.Box3();
    for (const o of e.hit) b.expandByObject(o);
    return b.isEmpty() ? e.hit[0].getWorldPosition(new THREE.Vector3()) : b.getCenter(new THREE.Vector3());
  }

  // A round along from + dir: the nearest standing destructible it meets first (nothing of the room before it),
  // worn by dmg through its armour. Returns {id, hp, broke} or null.
  shot(from, dir, far, dmg, { type = 'ballistic', pen = 8 } = {}) {
    if (!this.list.length) return null;
    const live = this.list.filter((e) => !e.dead);
    if (!live.length) return null;
    const meshes = [];
    for (const e of live) for (const o of e.hit) o.traverse((m) => { if (m.isMesh) { m.userData.destruct = e; meshes.push(m); } });
    this.ray.set(from, dir.clone().normalize()); this.ray.far = far;
    const h = this.ray.intersectObjects(meshes, false).find((q) => { for (let x = q.object; x; x = x.parent) if (!x.visible) return false; return true; });
    if (!h) return null;
    // Something of the room before it (a wall in front, the ground) stops the round first.
    const wall = this.h.set?.cast?.(from, dir, h.distance);
    if (wall && wall.distance < h.distance - 0.3) {
      let mine = false;
      for (let x = wall.object; x && !mine; x = x.parent) mine = x.userData?.destruct === h.object.userData.destruct || h.object.userData.destruct.offC.includes(x) || h.object.userData.destruct.hit.includes(x);
      if (!mine) return null;
    }
    const e = h.object.userData.destruct;
    return this.damage(e, dmg * armorThrough(e.def.armor, type, pen), h.point);
  }

  // A blast at `at` reaching rad: each destructible within it takes dmg, less the farther its nearest side.
  blast(at, rad, dmg, type = 'explosive') {
    const out = [];
    for (const e of this.list) {
      if (e.dead) continue;
      const b = new THREE.Box3();
      for (const o of e.hit) b.expandByObject(o);
      const d = b.isEmpty() ? Infinity : b.distanceToPoint(at);
      if (d >= rad) continue;
      out.push(this.damage(e, dmg * (1 - d / rad) * armorThrough(e.def.armor, type, 0), b.clampPoint(at, new THREE.Vector3())));
    }
    return out;
  }

  // A vehicle at `at` (its box) going kph: a part it can crush (crush_kph) that it meets breaks.
  crush(box, kph) {
    const out = [];
    for (const e of this.list) {
      const c = num(e.def.crush_kph, 0);
      if (e.dead || !(c > 0) || kph < c) continue;
      const b = new THREE.Box3();
      for (const o of e.hit) b.expandByObject(o);
      if (!b.isEmpty() && b.intersectsBox(box)) out.push(this.damage(e, e.hp, b.getCenter(new THREE.Vector3())));
    }
    return out;
  }

  // A friend's page wore one down (a shared game): the same damage here, not told back. Its result, or null.
  damageFrom(id, dmg, at) {
    const e = this.list.find((x) => x.id === id);
    if (!e) return null;
    this.remote = true;
    try { return this.damage(e, dmg, at ? new THREE.Vector3(...at) : null); } finally { this.remote = false; }
  }

  damage(e, dmg, at) {
    if (e.dead || !(dmg > 0)) return { id: e.id, hp: e.hp, broke: false };
    // In a shared game every page wears it the same: what this page did goes to the others.
    if (!this.remote) this.h.onDamage?.(e.id, dmg, at || null);
    e.hp = Math.max(0, e.hp - dmg);
    const f = e.hp / e.max;
    for (const s of e.stages) {
      if (s.done || f > s.f) continue;
      s.done = true;
      for (const o of s.hide) o.visible = false;
      for (const o of s.show) o.visible = true;
      if (s.s.effect) this.h.effect?.(s.s.effect, at || this.centre(e), 1);
      if (s.s.sound) this.h.play?.(`d${e.i}_${s.j}`, at || this.centre(e), num(s.s.sound.volume, 1));
    }
    if (e.hp <= 0) this.destroy(e);
    return { id: e.id, hp: +e.hp.toFixed(1), broke: e.dead };
  }

  destroy(e) {
    const od = e.def.on_destroy || {}, c = this.centre(e);
    e.dead = true; e.at = 0;
    for (const o of e.hide) o.visible = false;
    for (const s of e.stages) for (const o of s.show) o.visible = false;
    for (const o of e.show) o.visible = true;
    this.h.set?.setSolid?.(e.offC, false);
    this.h.set?.setSolid?.(e.onC, true);
    this.h.set?.setSolid?.(e.pieces.map((x) => x.o), false);
    // Into the room, not the scene (the owner, 2026-12-24: "I hit a tree and its wreckage gets stuck on the vehicle",
    // "even a new vehicle has the same tree stuck to it"): while he drives the room moves round him, so a piece in the
    // scene stayed where he was, riding with him, in whatever he drove.
    const scene = this.h.set?.world || this.h.scene;
    for (const x of e.pieces) {
      const o = x.o;
      o.visible = true;
      o.matrixAutoUpdate = true;   // it moves now (the room froze it: set.js)
      if (scene) scene.attach(o);
      const p = o.getWorldPosition(new THREE.Vector3()), out = p.clone().sub(c).setY(0);
      if (out.lengthSq() < 1e-4) out.set(Math.random() - 0.5, 0, Math.random() - 0.5);
      out.normalize();
      const sp = num(x.p.impulse_mps, 4) / Math.sqrt(Math.max(1, num(x.p.mass_kg, 50) / 50));
      const v = out.multiplyScalar(sp).add(new THREE.Vector3(0, sp * 0.6, 0));
      const axis = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      this.flying.push({ e, o, v, axis, w: num(x.p.spin_rps, 0.5) * Math.PI * 2, t: 0, rest: false });
    }
    if (od.effect) this.h.effect?.(od.effect, c, 2);
    if (od.sound) this.h.play?.(`d${e.i}`, c, num(od.sound.volume, 1));
    this.h.note?.(`${e.id} destroyed`);
  }

  step(dtReal) {
    const dt = Math.min(dtReal, 0.1);
    for (const f of this.flying) {
      if (f.rest) continue;
      f.t += dt;
      f.v.y -= G * dt;
      // (Worked out where it is in the world, the room moving or not, then put back in its parent's frame.)
      const step = f.v.clone().multiplyScalar(dt), at = f.o.getWorldPosition(new THREE.Vector3());
      // The ground (the room's own) under it: it lands, slides a little, and stays.
      const down = this.h.set?.cast?.(at.clone().add(new THREE.Vector3(0, 0.5, 0)), new THREE.Vector3(0, -1, 0), 0.5 + Math.max(0, -step.y) + 0.05);
      if (down && f.v.y < 0) {
        at.y = down.point.y;
        f.v.y = 0; f.v.x *= 0.5; f.v.z *= 0.5; f.w *= 0.4;
        if (f.v.length() < 0.3 || f.t > 6) f.rest = true;
      } else at.add(step);
      if (f.o.parent) { f.o.parent.updateWorldMatrix(true, false); f.o.position.copy(f.o.parent.worldToLocal(at)); }
      if (f.w) f.o.rotateOnWorldAxis(f.axis, f.w * dt);
      if (f.t > 20) f.rest = true;
    }
    for (const e of this.list) {
      if (!e.dead) continue;
      e.at += dtReal;
      const r = num(e.def.respawn_s, 0);
      if (r > 0 && e.at >= r) this.stand(e);
    }
  }

  snapshot() {
    return { list: this.list.map((e) => ({ id: e.id, hp: +e.hp.toFixed(1), max: e.max, dead: e.dead, stage: e.stages.filter((s) => s.done).length, pieces: e.pieces.length })), flying: this.flying.filter((f) => !f.rest).length };
  }
}
