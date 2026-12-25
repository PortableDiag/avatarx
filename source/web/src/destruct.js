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

const Debris = {};
export class Destructibles {
  // h: { set (the room), play(key, at), effect(kind, at, size), note(text) }
  constructor(h) { this.h = h; this.list = []; this.flying = []; this.bits = []; this.ray = new THREE.Raycaster(); }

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
    for (const b of this.bits) { b.m.removeFromParent(); if (b.puff) b.m.material.dispose(); }
    this.bits = []; this.vis = null;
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
    if (wall && wall.distance < h.distance - 0.3 && !this.onlyCollider(wall, from, dir, h)) {
      let mine = false;
      for (let x = wall.object; x && !mine; x = x.parent) mine = x.userData?.destruct === h.object.userData.destruct || h.object.userData.destruct.offC.includes(x) || h.object.userData.destruct.hit.includes(x);
      if (!mine) return null;
    }
    const e = h.object.userData.destruct;
    return this.damage(e, dmg * armorThrough(e.def.armor, type, pen), h.point);
  }

  // The room's cast met only an unseen collider before it (#4784 990, "the windows seem to be bulletproof": a car's
  // collision box stands 0.9 m out round its glass, so every round at a car window stopped there): a round stops at
  // what is seen, so nothing seen between there and the pane lets it through.
  onlyCollider(wall, from, dir, h) {
    const o = wall.object;
    if (!(o?.userData?.collider || /^collision/i.test(o?.name || '') || !o?.visible)) return false;
    const W = this.h.set?.world; if (!W) return false;
    if (this.vis?.w !== W) {
      const list = [];
      W.traverse((m) => {
        if (!m.isMesh || m.isSkinnedMesh || m.userData?.collider || /^collision/i.test(m.name || '') || m.userData?.destruct) return;
        for (let q = m; q; q = q.parent) if (!q.visible) return;
        list.push(m);
      });
      this.vis = { w: W, list };
    }
    const mine = new Set(); for (const x of h.object.userData.destruct.hit) x.traverse((m) => mine.add(m));
    this.ray.set(from, dir.clone().normalize()); this.ray.far = Math.max(0, h.distance - 0.05);
    const seen = this.ray.intersectObjects(this.vis.list.filter((m) => m.visible && !mine.has(m)), false)[0];
    return !seen;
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
      if (s.s.effect) this.burst(s.s.effect, at || this.centre(e), 1, e);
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
    if (od.effect) this.burst(od.effect, c, 2, e);
    if (od.sound) this.h.play?.(`d${e.i}`, c, num(od.sound.volume, 1));
    this.h.note?.(`${e.id} destroyed`);
  }

  // What a break throws (#4784 991: "some cheesy white ball explosion ... two white balls ... It needs to be
  // realistic"): glass, a spray of tumbling shards that fall, land and fade; anything else its chips and a soft
  // dust cloud that spreads and thins. In the room, so they stay where it broke while he drives.
  burst(kind, at, size, e) {
    const W = this.h.set?.world || this.h.scene; if (!W || !at) return;
    const glass = e?.def?.armor?.material === 'glass' || /glass/i.test(`${e?.def?.on_destroy?.sound?.file || ''} ${kind}`);
    const wood = /splinter|wood/i.test(kind) || e?.def?.armor?.material === 'wood';
    W.updateWorldMatrix(true, false);
    const sc = W.getWorldScale(new THREE.Vector3()).x || 1, p0 = W.worldToLocal(at.clone());
    const down = this.h.set?.cast?.(at.clone().add(new THREE.Vector3(0, 0.2, 0)), new THREE.Vector3(0, -1, 0), 8);
    const floor = down ? W.worldToLocal(down.point.clone()).y + 0.01 : p0.y - 1.5 / sc;
    Debris.mats ??= {
      glass: new THREE.MeshStandardMaterial({ color: 0xcfe4ea, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false }),
      wood: new THREE.MeshStandardMaterial({ color: 0x7a5a3a, roughness: 0.9 }),
      stone: new THREE.MeshStandardMaterial({ color: 0x8a857c, roughness: 0.95 }),
    };
    Debris.geo ??= { shard: (() => { const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0.15, 0, 0.35, 1, 0], 3)); g.computeVertexNormals(); return g; })(), chip: new THREE.BoxGeometry(1, 0.6, 0.8) };
    const n = Math.round((glass ? 36 : 16) * Math.min(2, size)), mat = glass ? Debris.mats.glass : wood ? Debris.mats.wood : Debris.mats.stone;
    for (let i = 0; i < n && this.bits.length < 400; i++) {
      const m = new THREE.Mesh(glass ? Debris.geo.shard : Debris.geo.chip, mat), z = (glass ? 0.03 + Math.random() * 0.1 : 0.02 + Math.random() * 0.07) / sc;
      m.scale.setScalar(z); m.raycast = () => {};
      m.position.copy(p0).add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.6 * size / sc));
      m.rotation.set(Math.random() * 6.3, Math.random() * 6.3, Math.random() * 6.3);
      W.add(m);
      const sp = (glass ? 1.5 + Math.random() * 3 : 1 + Math.random() * 2.5) / sc, a = Math.random() * Math.PI * 2;
      this.bits.push({ m, v: new THREE.Vector3(Math.cos(a) * sp, (Math.random() * 2) / sc, Math.sin(a) * sp), w: new THREE.Vector3(Math.random() * 14, Math.random() * 14, Math.random() * 14), floor, t: 0, life: 4 + Math.random() * 2, sc });
    }
    if (glass) return;
    // The dust: soft puffs (a round fading texture, never a solid ball) that rise a little, swell and thin out.
    Debris.puff ??= (() => { const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 2, 32, 32, 32); g.addColorStop(0, 'rgba(255,255,255,0.55)'); g.addColorStop(0.5, 'rgba(255,255,255,0.22)'); g.addColorStop(1, 'rgba(255,255,255,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c); })();
    for (let i = 0; i < 6 * Math.min(2, size); i++) {
      const sm = new THREE.SpriteMaterial({ map: Debris.puff, color: wood ? 0x9a8468 : 0xa39d92, transparent: true, opacity: 0.5, depthWrite: false });
      const sp = new THREE.Sprite(sm); sp.raycast = () => {};
      sp.position.copy(p0).add(new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.4, Math.random() - 0.5).multiplyScalar(size / sc));
      sp.scale.setScalar(0.4 / sc); W.add(sp);
      this.bits.push({ m: sp, puff: true, v: new THREE.Vector3((Math.random() - 0.5) * 0.6, 0.25 + Math.random() * 0.3, (Math.random() - 0.5) * 0.6).divideScalar(sc), t: 0, life: 2.2 + Math.random(), grow: (1.6 + Math.random() * 1.6) * size / sc, sc });
    }
  }

  bitsStep(dt) {
    for (const b of this.bits) {
      b.t += dt;
      if (b.puff) {
        const k = b.t / b.life; b.m.position.addScaledVector(b.v, dt); b.v.multiplyScalar(1 - dt * 0.8);
        b.m.scale.setScalar(0.4 / b.sc + b.grow * Math.sqrt(k)); b.m.material.opacity = 0.5 * (1 - k) ** 1.5;
        continue;
      }
      if (!b.rest) {
        b.v.y -= (G / b.sc) * dt; b.m.position.addScaledVector(b.v, dt);
        b.m.rotation.x += b.w.x * dt; b.m.rotation.y += b.w.y * dt; b.m.rotation.z += b.w.z * dt;
        if (b.m.position.y <= b.floor) { b.m.position.y = b.floor; if (Math.abs(b.v.y) < 1.2 / b.sc) { b.rest = true; b.m.rotation.x = Math.PI / 2 * Math.round(b.m.rotation.x / (Math.PI / 2)); } else { b.v.y *= -0.25; b.v.x *= 0.4; b.v.z *= 0.4; b.w.multiplyScalar(0.5); } }
      }
      // Lying shards shrink away at the end of their life (one material for all: no per-shard fade).
      if (b.t > b.life - 0.8) b.m.scale.multiplyScalar(Math.max(0.0, 1 - dt * 4));
    }
    const done = this.bits.filter((b) => b.t >= b.life);
    for (const b of done) { b.m.removeFromParent(); if (b.puff) b.m.material.dispose(); }
    if (done.length) this.bits = this.bits.filter((b) => b.t < b.life);
  }

  step(dtReal) {
    const dt = Math.min(dtReal, 0.1);
    this.bitsStep(dt);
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
    return { bits: this.bits.length, puffs: this.bits.filter((b) => b.puff).length, list: this.list.map((e) => ({ id: e.id, hp: +e.hp.toFixed(1), max: e.max, dead: e.dead, stage: e.stages.filter((s) => s.done).length, pieces: e.pieces.length })), flying: this.flying.filter((f) => !f.rest).length };
  }
}
