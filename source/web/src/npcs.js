// NPC enemies (BnB #4784 566): the store's packs (npc.json bnb-npc/1 + npc.glb), spawned in the room to come for the
// owner. Each walks toward him (run when near), attacks in range, is shot by the weapons on the page, and dies.
// Real clips only (the owner's rule): a missing hit clip is a whole-body knock-back and a red flash, a missing death
// clip a rigid fall about the feet; no bone is ever posed over a clip. They live in the room (stageSet.world), so
// they stay put as the room moves round the agent.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Planner } from './nav.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

const loader = new GLTFLoader();
const num = (v, d) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : d);
const sane = (n) => String(n || '').replace(/\s/g, '_').replace(/[[\].:/]/g, '');   // three's node names
const FADE_S = 1.2, LIE_S = 5, KNOCK_M = 0.06, KNOCK_S = 0.25, STUCK_S = 4;
export const OWNER_HEALTH = 100;

export class Npcs {
  // h: { world() -> the room's Object3D, owner() -> his head (world), walk(at, step, feet) -> step, report(kind, text),
  //      hurt(damage, from), kill({npc, weapon, headshot}), down() }
  constructor(h) {
    this.h = h; this.defs = new Map(); this.models = new Map(); this.live = []; this.health = OWNER_HEALTH;
    this.attack = null;   // { npcs: [defs], max, left, next }
    this.kills = 0; this.spawned = 0; this.clock = 0;
  }

  setDefs(list) {
    this.defs = new Map((list || []).filter((d) => d?.id).map((d) => [d.id, d]));
    for (const [id, m] of this.models) if (this.defs.get(id)?.rev !== m.rev) this.models.delete(id);
  }

  model(def) {
    let m = this.models.get(def.id);
    if (!m) {
      m = { rev: def.rev, p: loader.loadAsync(`/api/npcs/${encodeURIComponent(def.id)}/file?rev=${encodeURIComponent(def.rev || '')}`) };
      this.models.set(def.id, m);
      m.p.catch((e) => { this.models.delete(def.id); this.h.report('npc', `${def.id}: ${e.message}`); });
    }
    return m.p;
  }

  // Every enemy a fight may send, made ready before it comes (#4784 684: the page stalled for seconds as each new kind
  // came in, its model fetched and parsed and its textures and shaders made on the spot). One at a time, so the page
  // keeps drawing; each warmed once per model.
  async warmUp(ids) {
    this.warmed ||= new Set();
    const out = [];
    for (const id of ids || []) {
      const def = this.defs.get(id);
      if (!def || this.warmed.has(`${id}:${def.rev}`)) continue;
      try {
        const gltf = await this.model(def);
        await this.h.warm?.(gltf.scene);
        this.warmed.add(`${id}:${def.rev}`); out.push(id);
      } catch { /* reported by model() */ }
    }
    return out;
  }

  // One in the room at p (the room's own space), facing rad.
  async spawn(id, p, rad = 0) {
    const def = this.defs.get(id);
    if (!def) throw new Error(`no npc ${id} on this page`);
    const gltf = await this.model(def), world = this.h.world();
    if (!world) throw new Error('no room up');
    const body = cloneSkinned(gltf.scene);
    // Scale 1: the store sizes each to its real height (#4784 572). One that flies is kept off the floor: its model's
    // own height when it has one, else 2.7 m.
    const box = new THREE.Box3().setFromObject(body), holder = new THREE.Group();
    if (def.flies && box.min.y < 0.5) body.position.y = 2.7 - Math.max(0, box.min.y);
    // Faces +Z unless npc.json says otherwise.
    const ax = String(def.forward_axis || '+Z').toUpperCase();
    body.rotation.y = { '+Z': 0, '-Z': Math.PI, '+X': -Math.PI / 2, '-X': Math.PI / 2 }[ax] ?? 0;
    holder.add(body); holder.position.copy(p); holder.rotation.y = rad;
    holder.userData.npc = true;
    body.traverse((o) => { if (o.isMesh) { o.frustumCulled = false; o.castShadow = true; o.material = Array.isArray(o.material) ? o.material.map((x) => x.clone()) : o.material.clone(); } });
    world.add(holder);
    const mixer = new THREE.AnimationMixer(body);
    const clips = new Map(gltf.animations.map((c) => [c.name, c]));
    const bone = (n) => n && (body.getObjectByName(n) || body.getObjectByName(sane(n)));
    const hit = (def.hitboxes || []).map((b) => ({ o: bone(b.bone), r: num(b.radius_m, 0.2), mult: num(b.mult, 1) })).filter((b) => b.o);
    const n = { def, holder, body, mixer, clips, hit, reach: bone(def.attack?.melee_reach_bone), hp: 1, state: 'idle', act: null, actName: '', t: 0,
      from: p.clone(), cool: 0, swung: false, knock: null, flash: 0, stuck: 0, dead: 0, fall: null, id: ++this.spawned, flyY: body.position.y, baseY: p.y };
    if (!hit.length) n.hit = [{ o: holder, r: Math.max(0.3, num(def.footprint_m, 0.6) / 2), mult: 1, up: num(def.height_m, 1.8) * 0.55 }];
    this.live.push(n);
    this.h.spawned?.(n);
    this.play(n, 'idle');
    return n;
  }

  // The clip a role names, falling back down the line (run -> walk -> idle); null when there is none at all.
  clipFor(n, role) {
    const c = n.def.clips || {}, line = { run: ['run', 'walk', 'idle'], walk: ['walk', 'idle'], attack: ['attack'], death: [role], death_front: ['death_front', 'death'], hit: ['hit'], hit_front: ['hit_front', 'hit'], hit_back: ['hit_back', 'hit'], idle: ['idle'] }[role] || [role];
    for (const r of line) { const name = c[r]; if (name && n.clips.get(name)) return n.clips.get(name); }
    return null;
  }

  play(n, role, once = false) {
    const clip = this.clipFor(n, role);
    if (!clip) return false;
    if (n.actName === clip.name && !once) return true;
    const a = n.mixer.clipAction(clip);
    a.reset(); a.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, Infinity); a.clampWhenFinished = once;
    if (n.act && n.act !== a) a.crossFadeFrom(n.act, 0.2, false);
    a.play(); n.act = a; n.actName = clip.name;
    return true;
  }

  // A round from `from` along `dir` (world), by a weapon (class key for npc.json's health). The nearest hitbox met
  // within `far` takes it; true when an NPC was hit.
  shot(from, dir, far, weapon) {
    const ray = new THREE.Ray(from, dir.clone().normalize()), c = new THREE.Vector3(), out = new THREE.Vector3();
    let best = null;
    for (const n of this.live) {
      if (n.dead) continue;
      for (const b of n.hit) {
        b.o.getWorldPosition(c); if (b.up) c.y += b.up;
        const r = b.r * n.holder.getWorldScale(out).x;
        if (ray.distanceSqToPoint(c) > r * r) continue;
        const d = ray.origin.distanceTo(c);
        if (d <= far && (!best || d < best.d)) best = { n, b, d };
      }
    }
    if (!best) return false;
    this.damage(best.n, weapon, best.b.mult, ray.direction);
    return true;
  }

  // An explosion: every NPC within rad takes a hit, more the nearer.
  // falloff: the store's [{distance_m, multiplier}], straight lines between its points; without one, even to the edge.
  blast(at, rad, weapon, falloff = null) {
    const pts = Array.isArray(falloff) ? falloff.map((p) => [+p?.distance_m, +p?.multiplier]).filter((p) => p.every(Number.isFinite)).sort((a, b) => a[0] - b[0]) : [];
    const by = (d) => {
      if (pts.length < 2) return 1 + (1 - d / rad);
      if (d <= pts[0][0]) return 2 * pts[0][1];
      for (let i = 1; i < pts.length; i++) if (d <= pts[i][0]) { const [a, b] = [pts[i - 1], pts[i]]; return 2 * (a[1] + (b[1] - a[1]) * (d - a[0]) / Math.max(1e-6, b[0] - a[0])); }
      return 0;
    };
    this.lastBlast = [];
    const c = new THREE.Vector3();
    for (const n of this.live) {
      if (n.dead) continue;
      n.holder.getWorldPosition(c);
      const d = c.distanceTo(at);
      const m = d < rad ? by(d) : 0;
      if (m > 0) { this.lastBlast.push({ d: +d.toFixed(2), mult: +m.toFixed(3) }); this.damage(n, weapon, m, c.clone().sub(at).setY(0).normalize()); }
    }
  }

  damage(n, weapon, mult, dir) {
    const hp = n.def.health || {}, key = Object.keys(hp).find((k) => k !== 'default' && String(weapon || '').toLowerCase().includes(k));
    const hits = Math.max(1, num(hp[key ?? 'default'], 5));
    n.hp -= mult / hits;
    n.flash = 0.18;
    if (n.hp > 0) this.h.hit?.({ by: this.by || 'owner', npc: n.def.id, weapon: String(weapon || ''), hp: +Math.max(0, n.hp).toFixed(2) });
    const w = this.h.world(), local = dir.clone().transformDirection(new THREE.Matrix4().copy(w.matrixWorld).invert()).setY(0).normalize();
    const facing = new THREE.Vector3(Math.sin(n.holder.rotation.y), 0, Math.cos(n.holder.rotation.y));
    const front = facing.dot(local) < 0;   // the shot came at its face
    if (n.hp <= 0) return this.die(n, front, local, weapon, mult > 1.5);
    if (!this.play(n, front ? 'hit_front' : 'hit_back', true)) n.knock = { v: local, t: 0 };
    else n.hitT = (n.act.getClip().duration || 0.4);
  }

  die(n, front, local, weapon, headshot) {
    n.dead = 0.0001; n.state = 'dead';
    // death falls back (shot from the front), death_front forward (from behind).
    if (!this.play(n, front ? 'death' : 'death_front', true)) {
      if (n.act) n.act.paused = true;
      // The fall: about its feet, away from the shot, the clip held still.
      const axis = new THREE.Vector3(local.z, 0, -local.x).normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), -n.holder.rotation.y);
      n.fall = { axis, t: 0, q0: n.body.quaternion.clone() };
    }
    this.kills++;
    this.h.kill?.({ by: this.by || 'owner', npc: n.def.id, weapon: String(weapon || ''), headshot: !!headshot });
    if (this.attack) this.attack.dead++;
  }

  // Everything gone (he went down, the room changed, attack mode off).
  clear() {
    for (const n of this.live) { n.mixer.stopAllAction(); n.holder.removeFromParent(); }
    this.live = [];
  }

  // Attack from NPCs: these ids (or every enemy here), max at once, waves of `per`; 0 waves = until turned off.
  attackOn(ids, { max = 4, per = 6, waves = 0, spawns = [] } = {}) {
    const all = [...this.defs.values()].filter((d) => d.kind !== 'target');
    // By id, tag or pack (an attack_mode may name a whole pack, BnB #3910 9038).
    const pick = ids?.length ? all.filter((d) => ids.includes(d.id) || (d.tags || []).some((t) => ids.includes(t)) || (d.pack?.id && ids.includes(d.pack.id))) : all;
    if (!pick.length) return false;
    this.attack = { npcs: pick, max: Math.max(1, Math.min(12, max)), per: Math.max(1, per), waves, wave: 1, made: 0, dead: 0, next: 0, spawns };
    this.health = OWNER_HEALTH;
    return true;
  }
  attackOff() { this.attack = null; this.clear(); }

  // Where a new one comes in: a spawn point at least 8 m off and behind him, else a spot 10 m behind him.
  spawnPoint(head) {
    const w = this.h.world(); if (!w) return null;
    const me = w.worldToLocal(head.clone()); me.y = 0;
    // His spawn points (and the map's): one 8 m or more away; all of them nearer, the farthest of them. Never behind him
    // instead while he has points (#4784 722: "they don't show coming from the right direction": points he set within
    // 8 m were all dropped and every enemy came from behind him).
    const all = (this.attack?.spawns || []).map((s) => new THREE.Vector3(num(s.position?.[0], 0), num(s.position?.[1], 0), num(s.position?.[2], 0)));
    const far = all.filter((p) => p.distanceTo(me) >= 8);
    if (far.length) return far[Math.floor(Math.random() * far.length)];
    if (all.length) return all.reduce((a, b) => (b.distanceTo(me) > a.distanceTo(me) ? b : a));
    const look = this.h.ownerLook?.() || new THREE.Vector3(0, 0, -1);
    const lk = look.clone().transformDirection(new THREE.Matrix4().copy(w.matrixWorld).invert()).setY(0).normalize();
    // Behind him, where the room is open for at least 4 m (a wall in the way: as far as 0.6 m short of it); else
    // anywhere round him that is.
    for (let i = 0; i < 12; i++) {
      const a = Math.atan2(-lk.x, -lk.z) + (i < 6 ? (Math.random() - 0.5) * 1.6 : Math.random() * Math.PI * 2);
      const dl = new THREE.Vector3(Math.sin(a), 0, Math.cos(a)), dw = dl.clone().transformDirection(w.matrixWorld);
      const free = this.h.free ? this.h.free(head, dw, 10.6) - 0.6 : 10;
      if (free >= 4) return me.clone().addScaledVector(dl, Math.min(10, free));
    }
    return null;
  }

  update(dt) {
    const w = this.h.world();
    if (!w) { if (this.live.length) this.clear(); return; }
    w.updateMatrixWorld(true);
    const head = this.h.owner(), inv = new THREE.Matrix4().copy(w.matrixWorld).invert();
    const me = head.clone().applyMatrix4(inv);
    const a = this.attack;
    if (a && (a.waves === 0 || a.wave <= a.waves)) {
      a.next -= dt;
      const alive = this.live.filter((n) => !n.dead).length;
      if (a.made - a.dead >= a.per && alive === 0) { a.wave++; a.made = a.dead = 0; a.next = 4; this.h.report('npc', `wave ${a.wave}`); }
      if (a.next <= 0 && alive < a.max && a.made < a.per) {
        a.next = 1.5; a.made++;
        const def = a.npcs[Math.floor(Math.random() * a.npcs.length)], at = this.spawnPoint(head);
        if (at) this.spawn(def.id, at, Math.atan2(me.x - at.x, me.z - at.z)).catch((e) => this.h.report('npc', e.message));
      }
    }
    for (const n of [...this.live]) {
      n.mixer.update(dt);
      const H = n.holder;
      // A red flash on a hit.
      if (n.flash > 0 || n.flashOn) {
        n.flash -= dt; const on = n.flash > 0;
        if (on !== !!n.flashOn) { n.flashOn = on; n.body.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) if (m.emissive) { if (on) { m.userData.e0 ??= m.emissive.getHex(); m.emissive.setHex(0x991111); } else m.emissive.setHex(m.userData.e0 ?? 0); } }); }
      }
      if (n.knock) {
        n.knock.t += dt; const k = Math.max(0, 1 - n.knock.t / KNOCK_S);
        n.body.position.copy(n.knock.v).multiplyScalar(KNOCK_M * k).applyAxisAngle(new THREE.Vector3(0, 1, 0), -H.rotation.y);
        if (k === 0) { n.knock = null; n.body.position.set(0, 0, 0); }
      }
      if (n.dead) {
        n.dead += dt;
        if (n.fall) { n.fall.t = Math.min(1, n.fall.t + dt / 0.6); const e = n.fall.t * n.fall.t; n.body.quaternion.setFromAxisAngle(n.fall.axis, e * Math.PI / 2).multiply(n.fall.q0); }
        if (n.dead > LIE_S) {
          const o = Math.max(0, 1 - (n.dead - LIE_S) / FADE_S);
          n.body.traverse((x) => { if (x.isMesh) for (const m of [].concat(x.material)) { m.transparent = true; m.opacity = o; } });
          if (o === 0) { n.mixer.stopAllAction(); H.removeFromParent(); this.live.splice(this.live.indexOf(n), 1); }
        }
        continue;
      }
      if (n.hitT > 0) { n.hitT -= dt; continue; }   // its hit clip plays out
      n.cool = Math.max(0, n.cool - dt);
      const att = n.def.attack || {}, range = num(att.range_m, 1.2), ranged = att.kind === 'ranged';
      const to = new THREE.Vector3(me.x - H.position.x, 0, me.z - H.position.z), dist = to.length();
      // Its own size in the room: half its width (0.2 to 0.45 m) and two heights on its body, not a person's chest.
      const tall = num(n.def.height_m, 1.8), low = Math.max(0.45, Math.min(0.9, tall * 0.5));
      const size = n.size ||= { half: Math.min(0.45, Math.max(0.2, num(n.def.footprint_m, 0.6) * 0.35)), heights: [Math.max(low + 0.15, Math.min(1.35, tall * 0.85)), low] };
      // A way round what stands between (#4784 767, 768: one behind a log stood there for good, and he could not find
      // it): its points are walked to in turn; a new way when he has gone 4 m from where it led.
      if (n.via && (!n.via.length || n.viaFor.distanceTo(me) > 4)) n.via = null;
      while (n.via?.length && Math.hypot(n.via[0].x - H.position.x, n.via[0].z - H.position.z) < 0.45) n.via.shift();
      const stop = ranged ? (n.stuck > 0.3 || n.stuckT > 0 ? range : Math.min(range, 12)) : range;
      const aim = n.via?.length && dist > stop && n.state !== 'attack' ? new THREE.Vector3(n.via[0].x - H.position.x, 0, n.via[0].z - H.position.z) : to;
      // Turn to him, or to the way.
      const want = Math.atan2(aim.x, aim.z), dr = Math.atan2(Math.sin(want - H.rotation.y), Math.cos(want - H.rotation.y));
      H.rotation.y += Math.sign(dr) * Math.min(Math.abs(dr), 4 * dt);
      if (n.state === 'attack') {
        // A pose for an attack (no length: the Night Ops Soldier's, #4784 647) is timed here: its playhead never moves,
        // so its shot never came and it stood there.
        n.attT = (n.attT || 0) + dt;
        const len = n.act?.getClip().duration || 0, pose = !(len > 0.05);
        const clipT = pose ? n.attT : (Number.isFinite(n.act?.time) ? n.act.time : n.attT), dur = pose ? 0.6 : len;
        // The swing lands when the reaching bone comes within range of him, else at the clip's middle.
        if (!n.swung) {
          let lands = false;
          if (!ranged && n.reach) { const r = n.reach.getWorldPosition(new THREE.Vector3()); lands = r.distanceTo(head) <= range * 0.75 || r.distanceTo(head.clone().setY(head.y - 0.45)) <= range * 0.75; }
          if (!lands && clipT >= dur * 0.5) lands = dist <= range + 0.3;
          if (lands) {
            n.swung = true; n.swings = (n.swings || 0) + 1;
            // A shot from afar misses more the further off he is: 70% near, 25% at its range.
            if (!ranged || Math.random() < 0.7 - 0.45 * Math.min(1, dist / Math.max(1, range))) this.hurt(num(att.damage, 10), n);
            if (ranged) this.h.tracer?.(n.holder.localToWorld(new THREE.Vector3(0, num(n.def.height_m, 1.8) * 0.6 + n.body.position.y, 0.3)), head);
          }
        }
        if (clipT >= dur - 0.02 || (!pose && !n.act?.isRunning())) { n.state = 'idle'; n.cool = num(att.cooldown_s, 1.2); this.play(n, 'idle'); }
        continue;
      }
      // A shooter comes to 12 m; held up on the way, it fires from where it is when he is in its range (#4784 647: the
      // Night Ops Soldier stood still, its way blocked, and never fired).
      if (dist <= stop && Math.abs(dr) < 0.5) {
        if (n.cool <= 0 && this.play(n, 'attack', true)) { n.state = 'attack'; n.swung = false; n.attT = 0; n.attacks = (n.attacks || 0) + 1; }
        else { n.state = 'idle'; this.play(n, 'idle'); }
        continue;
      }
      // Walking to him, running in the last 10 m; held up STUCK_S, it stops where it is.
      // Getting nowhere (under 25 cm in 1.5 s of walking, whatever each step said): held up, as far as it matters.
      n.gaugeT = (n.gaugeT || 0) + dt;
      if (n.gaugeT > 1.5) {
        const moved = n.gauge ? Math.hypot(H.position.x - n.gauge.x, H.position.z - n.gauge.z) : 9;
        n.gauge = H.position.clone(); n.gaugeT = 0; n.stalled = moved < 0.25;
        if (n.stalled) { n.stuck = Math.max(n.stuck, 0.6); n.via = null; n.noWay = false; }
      }
      // Held up half a second: a way round is looked for (one enemy's search a frame, 2.5 ms of it), again at most
      // every 2.5 s, and 8 s after none was found.
      if (n.stuck > 0.5 && !n.def.flies && !n.plan && this.clock - (n.planAt ?? -9) > (n.noWay ? 8 : 2.5)) {
        const step = this.h.stepper?.(size);
        if (step) {
          n.planAt = this.clock; n.via = null; n.viaFor = me.clone();
          n.plan = new Planner({ from: { x: H.position.x, y: H.position.y, z: H.position.z }, to: { x: me.x, y: H.position.y, z: me.z }, step, maxNodes: 2500 });
        }
      }
      if (n.stuck > STUCK_S) { n.stuckT = (n.stuckT || 0) + dt; if (n.stuckT < 2) { this.play(n, 'idle'); continue; } n.stuck = 0; n.stuckT = 0; }
      const run = dist < 10, speed = run ? num(n.def.speed_mps?.run, 2.4) : num(n.def.speed_mps?.walk, 0.9);
      n.state = run ? 'run' : 'walk'; this.play(n, n.state);
      if (Math.abs(dr) > 0.8) continue;
      const len = Math.min(speed * dt, aim === to ? Math.max(0, dist - (ranged ? Math.min(range, 12) * 0.9 : range * 0.8)) : aim.length());
      if (len <= 0) continue;
      const atW = H.getWorldPosition(new THREE.Vector3()), sc = w.getWorldScale(new THREE.Vector3()).x;
      const stepW = aim.clone().normalize().transformDirection(w.matrixWorld).multiplyScalar(len * sc);
      let out;
      if (n.def.flies) {
        // In the air it goes over what is in its way, never through it (#4784 767): barred ahead, it rises (where there
        // is air above it); clear again and clear lower down, it comes back to its own height.
        const fy = n.flyY ?? 0, air = [fy + 0.2, fy + tall * 0.8];
        if (this.h.clearAir?.(atW, stepW, air, size.half) ?? true) {
          out = stepW;
          if (H.position.y > n.baseY + 0.01 && this.h.clearAir(atW, stepW.clone().multiplyScalar(6), [fy - 0.5, fy + 0.2], size.half)) H.position.y = Math.max(n.baseY, H.position.y - 0.8 * dt);
        } else {
          out = new THREE.Vector3();
          if (H.position.y < n.baseY + 30 && this.h.clearAir(atW, new THREE.Vector3(0, 0.3 * sc, 0), [fy + tall], 0)) { H.position.y += 1.5 * dt; n.rose = true; }
        }
        n.stuck = out.lengthSq() || n.rose ? 0 : n.stuck + dt; n.rose = false;
      } else {
        out = this.h.walk(atW, stepW, atW.y, size);
        n.stuck = Math.hypot(out.x, out.z) < stepW.length() * 0.3 ? n.stuck + dt : 0;
        // Off a wall it goes along: its body's half width kept clear at its side, a little each frame, where there
        // is floor to step to.
        const off = this.h.aside?.(atW, stepW, size.heights[1], size.half);
        if (off && off.lengthSq() > 1e-8 && !n.stalled) { off.clampLength(0, 1.5 * dt * sc); out.add(this.h.walk(atW.clone().add(out), off, atW.y, size).setY(0)); }
        if (n.via?.length && n.stuck > 0.6) n.via = null;   // the way found does not go: another
      }
      const local = out.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(inv));
      H.position.add(local);
    }
    // One search a frame, in turn.
    this.clock += dt;
    const planning = this.live.filter((n) => n.plan && !n.dead);
    for (const n of this.live) if (n.plan && n.dead) n.plan = null;
    if (planning.length) {
      const n = planning[(this.turn = (this.turn || 0) + 1) % planning.length], r = n.plan.run(2.5);
      if (r !== 'busy') {
        const calls = n.plan.calls; n.plan = null; n.noWay = !r;
        if (r?.length > 1) { n.via = r.slice(0, -1); n.stuck = 0; n.stuckT = 0; this.h.report('npc_way', `${n.def.id}: round what stands between by ${n.via.length} points (${calls} steps tried)`); }
        else if (!r) this.h.report('npc_way', `${n.def.id}: no way to him on foot (${calls} steps tried)`);
      }
    }
    // Never two in one place (#4784 768: two spiders at the same spot, one inside the other): those that overlap move
    // apart, by the room's own step so not into a wall.
    const up = this.live.filter((n) => !n.dead && !n.def.flies);
    for (let i = 0; i < up.length; i++) for (let j = i + 1; j < up.length; j++) {
      const a = up[i], b = up[j], need = (num(a.def.footprint_m, 0.6) + num(b.def.footprint_m, 0.6)) * 0.35;
      let dx = b.holder.position.x - a.holder.position.x, dz = b.holder.position.z - a.holder.position.z; const d = Math.hypot(dx, dz);
      if (d >= need || Math.abs(b.holder.position.y - a.holder.position.y) > 1.5) continue;
      if (d < 1e-3) { const ang = (a.id * 2.399) % (Math.PI * 2); dx = Math.sin(ang); dz = Math.cos(ang); } else { dx /= d; dz /= d; }
      const push = Math.min((need - d) / 2, 1.5 * dt), sc = w.getWorldScale(new THREE.Vector3()).x;
      for (const [n, sg] of [[a, -1], [b, 1]]) {
        const atW = n.holder.getWorldPosition(new THREE.Vector3());
        const out = this.h.walk(atW, new THREE.Vector3(dx * sg, 0, dz * sg).transformDirection(w.matrixWorld).multiplyScalar(push * sc), atW.y, n.size);
        n.holder.position.add(out.applyMatrix3(new THREE.Matrix3().setFromMatrix4(inv)));
      }
    }
  }

  hurt(damage, n) {
    if (this.health <= 0) return;
    // A shield he holds takes the hit, all of it or part (a riot shield lets some of a bullet through).
    if (n) { const keep = this.h.block?.(n) ?? 1; damage *= keep; if (damage <= 0) return; }
    this.health = Math.max(0, this.health - damage);
    this.h.hurt?.(damage, n);
    if (this.health <= 0) {
      this.h.report('npc', 'down');
      const a = this.attack;
      this.clear();
      this.h.down?.();
      if (a) { a.made = a.dead = 0; a.wave = 1; a.next = 5; }
      this.health = OWNER_HEALTH;
    }
  }

  view() {
    return { live: this.live.map((n) => ({ id: n.def.id, state: n.state, swings: n.swings || 0, attacks: n.attacks || 0, clipT: +(n.act?.time || 0).toFixed(2), dur: +(n.act?.getClip().duration || 0).toFixed(2), stuck: +(n.stuck || 0).toFixed(2), cool: +(n.cool || 0).toFixed(2), hp: +n.hp.toFixed(2), dead: !!n.dead, at: n.holder.position.toArray().map((x) => +x.toFixed(2)), from: n.from.toArray().map((x) => +x.toFixed(2)), lift: +n.body.position.y.toFixed(2), boxes: n.hit.map((b) => { const v = b.o.getWorldPosition(new THREE.Vector3()); if (b.up) v.y += b.up; return v.toArray(); }) })), health: this.health, kills: this.kills, attack: this.attack ? { wave: this.attack.wave, made: this.attack.made } : null };
  }
}
