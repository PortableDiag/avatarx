// NPC enemies (BnB #4784 566): the store's packs (npc.json bnb-npc/1 + npc.glb), spawned in the room to come for the
// owner. Each walks toward him (run when near), attacks in range, is shot by the weapons on the page, and dies.
// Real clips only (the owner's rule): a missing hit clip is a whole-body knock-back and a red flash, a missing death
// clip a rigid fall about the feet; no bone is ever posed over a clip. They live in the room (stageSet.world), so
// they stay put as the room moves round the agent.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Planner } from './nav.js';
import { Statuses, entriesOf } from './status.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

const loader = new GLTFLoader();
const num = (v, d) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : d);
const sane = (n) => String(n || '').replace(/\s/g, '_').replace(/[[\].:/]/g, '');   // three's node names
const FADE_S = 1.2, LIE_S = 5, KNOCK_M = 0.06, KNOCK_S = 0.25, STUCK_S = 4;
export const OWNER_HEALTH = 100;

// Where an enemy lives (BnB #2119 888): its habitat tag, land, air or water; untagged, air if it flies, else land.
export function habitatOf(d) {
  const h = String(d?.habitat || d?.components?.npc?.habitat || d?.npc?.habitat || '').toLowerCase();
  return h === 'water' || h === 'air' || h === 'land' ? h : d?.flies ? 'air' : 'land';
}

const PRACTICE_PACKS = ['ultimate-monsters'];
export const practiceNpc = (d) => !!d && (d.practice === true || d.waves === false || d.role === 'practice' || PRACTICE_PACKS.includes(d.pack?.id));
export class Npcs {
  // h: { world() -> the room's Object3D, owner() -> his head (world), walk(at, step, feet) -> step, report(kind, text),
  //      hurt(damage, from), kill({npc, weapon, headshot}), down() }
  constructor(h) {
    this.h = h; this.defs = new Map(); this.models = new Map(); this.live = []; this.health = OWNER_HEALTH;
    this.attack = null;   // { npcs: [defs], max, left, next }
    this.kills = 0; this.spawned = 0; this.clock = 0;
    // On-hit status effects (status.js): a tick that kills is the weapon's that put it on, by whoever fired it.
    this.status = new Statuses({
      live: () => this.live, world: () => this.h.world(), sound: (w, a) => this.h.sound?.(w, a), inWater: (n) => this.h.inWater?.(n.holder.getWorldPosition(new THREE.Vector3())),
      hurt: (n, f, src) => {
        n.hp -= f;
        if (n.hp > 0) return false;
        const by = this.by; this.by = src.by;
        try { this.die(n, true, new THREE.Vector3(0, 0, 1), src.weapon, false); } finally { this.by = by; }
        return true;
      },
    });
  }

  setDefs(list) {
    // An enemy tagged to live in the air flies (BnB #2119 888), whether or not it says flies.
    this.defs = new Map((list || []).filter((d) => d?.id).map((d) => [d.id, habitatOf(d) === 'air' && !d.flies ? { ...d, flies: true } : d]));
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
    const gltf = await this.model(def);
    // Never seen before (one spawned from his menu, not by a fight that warmed its kinds): its textures and shaders made
    // first, off the frame. Drawn cold, a grizzly froze his page 5.3 s the frame it came (2026-12-25).
    if (!this.warmed?.has(`${id}:${def.rev}`)) { await this.warmUp([id]).catch(() => {}); }
    const world = this.h.world();
    if (!world) throw new Error('no room up');
    const body = cloneSkinned(gltf.scene);
    // Its loadout (bnb-npc/1 loadout {nodes, pick: random|first}, #3910 10572): one glb carries a few hand weapons as
    // nodes; one of them is shown (at its own scale), the others hidden.
    // (A node kept at scale 0, not ready yet, is never the one picked.)
    const lo = def.loadout; let loadout = null;
    if (Array.isArray(lo?.nodes) && lo.nodes.length) {
      const have = lo.nodes.map((nm) => body.getObjectByName(String(nm))).filter(Boolean), ready = have.filter((o) => o.scale.lengthSq() > 1e-8);
      if (ready.length) {
        const pick = lo.pick === 'first' ? ready[0] : ready[Math.floor(Math.random() * ready.length)];
        for (const o of have) o.visible = o === pick;
        loadout = pick.name;
      }
    }
    // Scale 1: the store sizes each to its real height (#4784 572). One that flies is kept off the floor: its model's
    // own height when it has one, else 2.7 m.
    // (Measured once a model, its first spawn: the skinned measure, vertex by vertex through its bones, was a few
    // hundred ms each time one came, in the middle of a fight.)
    const holder = new THREE.Group(), kept = gltf.box0;
    const box = kept ? kept.box.clone() : new THREE.Box3().setFromObject(body);
    if (kept) body.position.y = kept.lift;
    else if (def.flies && box.min.y < 0.5) body.position.y = 2.7 - Math.max(0, box.min.y);
    // One that walks stands on the ground: a model whose mesh hangs below its own origin (#4784 825, the Orc Brute:
    // "it starts below the ground and never lands on the ground, only its head pokes above") is lifted by that much.
    // Its first frame's pose, not its bind pose: an imported rig's mesh can sit anywhere until its bones move it.
    else if (!def.flies && !kept) {
      const clip0 = gltf.animations.find((c) => c.name === (def.clips?.idle || def.idle)) || gltf.animations[0];
      if (clip0) { const m0 = new THREE.AnimationMixer(body); m0.clipAction(clip0).play(); m0.update(0); body.updateMatrixWorld(true); m0.stopAllAction(); m0.uncacheRoot(body); }
      body.traverse((o) => { if (o.isSkinnedMesh) { o.skeleton.update(); o.computeBoundingBox?.(); } });
      box.setFromObject(body, true);
      if (box.min.y < -0.05 || box.min.y > 0.3) body.position.y = -box.min.y;
    }
    if (!kept) gltf.box0 = { box: box.clone(), lift: body.position.y };
    // Where it was put too (#4784 829: "it went under the map" provable from the log): the room's point and what is under it.
    const g = this.h.cast?.(world.localToWorld(p.clone().setY(p.y + 60)), new THREE.Vector3(0, -1, 0), 400);
    const gy = g ? world.worldToLocal(g.point.clone()).y : null;
    this.h.report?.('npc_bounds', `${id}: model ${box.min.y.toFixed(2)} to ${box.max.y.toFixed(2)} m tall ${(box.max.y - box.min.y).toFixed(2)}, placed at y ${p.y.toFixed(2)} (ground there ${gy == null ? 'none' : gy.toFixed(2)}), ${def.flies ? 'flying, lowest point' : 'feet'} ${(box.min.y + body.position.y).toFixed(2)} over that`);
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
    const n = { def, loadout, holder, body, mixer, clips, hit, reach: bone(def.attack?.melee_reach_bone), hp: 1, state: 'idle', act: null, actName: '', t: 0,
      from: p.clone(), cool: 0, swung: false, knock: null, flash: 0, stuck: 0, dead: 0, fall: null, id: ++this.spawned, flyY: body.position.y, baseY: p.y };
    if (!hit.length) n.hit = [{ o: holder, r: Math.max(0.3, num(def.footprint_m, 0.6) / 2), mult: 1, up: num(def.height_m, 1.8) * 0.55 }];
    // An ambusher (the store's behavior.ambush, BnB #3910, hide still or dark): it lies in wait, its own clip (the ankle
    // crawler plays dead), until he comes within its trigger distance in its sight, it is hit, or one near it wakes;
    // at most 30 s, so a wave is never held up by one that never saw him.
    const amb = def.behavior?.ambush;
    if (amb && ['still', 'dark'].includes(amb.hide) && num(amb.trigger_m, 0) > 0) {
      n.guard = num(amb.trigger_m, 5); n.lurk = amb.clip && n.clips.get(def.clips?.[amb.clip]) ? amb.clip : 'idle'; n.guardEnd = this.clock + 30;
    }
    this.live.push(n);
    this.h.spawned?.(n);
    this.play(n, n.lurk || 'idle');
    // A swarm (BnB #3910 10558, the razor eels: swarm {count: [min, max], spread_m, share_slot}): one spawn is a school,
    // the rest about it within spread_m, each its own body to hit; with share_slot the school is one toward max_alive.
    const sw = def.swarm;
    if (sw && !this.inSwarm && Array.isArray(sw.count)) {
      const lo = Math.max(1, Math.round(num(sw.count[0], 1))), hi = Math.min(40, Math.max(lo, Math.round(num(sw.count[1], lo))));
      const k = lo + Math.floor(Math.random() * (hi - lo + 1)), r = Math.max(0.5, num(sw.spread_m, 3));
      n.school = (this.schools = (this.schools || 0) + 1); n.shareSlot = sw.share_slot !== false;
      this.inSwarm = true;
      try {
        for (let i = 1; i < k; i++) {
          const a = Math.random() * Math.PI * 2, d = r * Math.sqrt(Math.random());
          const q = p.clone().add(new THREE.Vector3(Math.cos(a) * d, (Math.random() - 0.5) * Math.min(r, 2) * 0.5, Math.sin(a) * d));
          const m = await this.spawn(id, q, rad + (Math.random() - 0.5) * 0.6).catch(() => null);
          if (m) { m.school = n.school; m.shareSlot = n.shareSlot; }
        }
      } finally { this.inSwarm = false; }
    }
    return n;
  }
  // How many count toward max_alive: each one up, a school sharing its slot once (BnB #3910 10558).
  slotsUp() {
    let k = 0; const seen = new Set();
    for (const n of this.live) { if (n.dead) continue; if (n.school && n.shareSlot) { if (seen.has(n.school)) continue; seen.add(n.school); } k++; }
    return k;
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
  shot(from, dir, far, weapon, scale = 1, falloff = null) {
    const ray = new THREE.Ray(from, dir.clone().normalize()), c = new THREE.Vector3(), out = new THREE.Vector3();
    let best = null;
    const cs = [], onRay = new THREE.Vector3();
    for (const n of this.live) {
      if (n.dead) continue;
      // A rider behind armour (a gunship's cockpit, ride.armour: the round's scale it stops): only heavier gets in.
      if (n.ride?.armour && scale < n.ride.armour) continue;
      const sc = n.holder.getWorldScale(out).x;
      cs.length = 0;
      for (const b of n.hit) {
        b.o.getWorldPosition(c); if (b.up) c.y += b.up;
        cs.push({ b, c: c.clone(), r: b.r * sc });
        const r = b.r * sc;
        if (ray.distanceSqToPoint(c) > r * r) continue;
        const d = ray.origin.distanceTo(c);
        if (d <= far && (!best || d < best.d)) best = { n, b, d };
      }
      // Between two of its hitboxes, the body that joins them (a belly between chest and hips): a sphere each left a
      // gap there, and a shot into a zombie's stomach at arm's length went through it.
      if (best?.n === n) continue;
      for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++) {
        const A = cs[i], B = cs[j], gap = A.c.distanceTo(B.c);
        if (gap < 1e-3 || gap > 0.9 * sc + A.r + B.r) continue;
        const r = Math.min(A.r, B.r), at = new THREE.Vector3();
        if (ray.distanceSqToSegment(A.c, B.c, onRay, at) > r * r) continue;
        const d = ray.origin.distanceTo(onRay);
        // Scored as the lesser of the two (a hit between head and chest is not a head shot).
        const b = A.b.mult <= B.b.mult ? A.b : B.b;
        if (d <= far && (!best || d < best.d)) best = { n, b, d };
      }
    }
    if (!best) return false;
    // A pellet of a pattern: its share of a hit, less with distance by the store's own table (straight lines between
    // its points); the head still counts double.
    let k = scale;
    if (falloff?.length) {
      const f = [...falloff].sort((a, b) => a.distance_m - b.distance_m); let m = num(f[f.length - 1].multiplier, 1);
      for (let i = 0; i < f.length; i++) if (best.d <= f[i].distance_m) { const p = f[i - 1]; m = p ? p.multiplier + (f[i].multiplier - p.multiplier) * (best.d - p.distance_m) / Math.max(1e-6, f[i].distance_m - p.distance_m) : f[i].multiplier; break; }
      k *= m;
    }
    // How far the round went, for the kill's record if this is one (BnB #3910 9418): from where it was shot to the
    // part it met, in the world's metres.
    best.b.o.getWorldPosition(c); if (best.b.up) c.y += best.b.up;
    const r2 = (v) => v.toArray().map((x) => +x.toFixed(2));
    this.hitInfo = { distance_m: +best.d.toFixed(1), shooter_pos: r2(from), target_pos: r2(c), ...this.heights(from, c) };
    try { this.damage(best.n, weapon, best.b.mult * k, ray.direction, best.b.mult > 1.5); } finally { this.hitInfo = null; }
    return true;
  }

  // One that goes off on its attack (BnB #3910 10543, the drift mine: top-level self_destruct): its blast as the attack
  // lands (him within its reach takes the attack's damage, every enemy near takes the blast), then it is gone, no body
  // and no death clip, counted down for the wave, and not sent again for its cooldown (respawn_cooldown_s, else 60 s).
  selfDestruct(n, att, dist, head) {
    const at = n.holder.getWorldPosition(new THREE.Vector3()), rad = Math.max(1, num(att.blast_radius_m ?? att.radius_m, Math.max(2, num(att.range_m, 2) * 1.5)));
    this.h.selfDestruct?.(at, rad, n);
    if (dist <= rad) this.hurt(num(att.damage, 10), n);
    n.hp = 0; n.dead = 1;
    this.blast(at, rad, `${n.def.id} blast`);
    n.mixer?.stopAllAction(); n.holder.removeFromParent();
    const i = this.live.indexOf(n); if (i >= 0) this.live.splice(i, 1);
    (this.selfCool ??= new Map()).set(n.def.id, this.clock + Math.max(0, num(n.def.respawn_cooldown_s, 60)));
    this.selfDestructs = (this.selfDestructs || 0) + 1;
    this.h.report('npc', `${n.def.id}: went off (self_destruct, ${rad.toFixed(1)} m)`);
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
      if (m > 0) {
        this.lastBlast.push({ d: +d.toFixed(2), mult: +m.toFixed(3) });
        // A blast's kill: from where the round was fired (blastFrom, when the caller knows) to the one it took.
        const f = this.blastFrom;
        this.hitInfo = f ? { distance_m: +f.distanceTo(c).toFixed(1), shooter_pos: f.toArray().map((x) => +x.toFixed(2)), target_pos: c.toArray().map((x) => +x.toFixed(2)), ...this.heights(f, c) } : null;
        try { this.damage(n, weapon, m, c.clone().sub(at).setY(0).normalize()); } finally { this.hitInfo = null; }
      }
    }
  }

  damage(n, weapon, mult, dir, head = mult > 1.5) {
    // Blood where it was hit, its own colour (oil for a robot, green for an alien...): at the part the round met, else
    // its chest (a blast).
    try {
      const at = this.hitInfo?.target_pos ? new THREE.Vector3(...this.hitInfo.target_pos) : n?.holder.localToWorld(new THREE.Vector3(0, num(n.def.height_m, 1.8) * 0.55, 0));
      if (n && !n.dead) this.h.bleed?.(n, at, dir, mult * (head ? 1.6 : 1));
    } catch { /* no blood then */ }
    // One the host's page runs: the hit goes to the host, which says what it did; here only the flash.
    if (n?.remote) { n.flash = 0.18; this.h.remoteHit?.(n, { weapon: String(weapon || ''), mult, dir: dir.toArray(), head: !!head }); return; }
    if (n) n.hurtBy = weapon || 'hit';
    const hp = n.def.health || {}, key = Object.keys(hp).find((k) => k !== 'default' && String(weapon || '').toLowerCase().includes(k));
    const hits = Math.max(1, num(hp[key ?? 'default'], 5));
    n.hp -= mult / hits;
    n.flash = 0.18;
    // The weapon's on-hit statuses roll on a landed hit; one game HP is a share of a hit by its base damage.
    // Water on it puts out a burn the store marks as one water ends (the Water Blaster, BnB #3910 9593).
    if (n.st?.burn?.e?.extinguished_by_water && this.h.medium?.(weapon) === 'water') { this.status.end(n, 'burn'); this.doused = (this.doused || 0) + 1; }
    if (n.hp > 0) {
      const e = entriesOf(this.h.onHit?.(weapon));
      if (e.length) this.status.hit(n, String(weapon || ''), e, 1 / (hits * Math.max(1, num(this.h.baseDamage?.(weapon), 25))), this.by || 'owner');
    }
    if (n.hp > 0) this.h.hit?.({ by: this.by || 'owner', npc: n.def.id, weapon: String(weapon || ''), hp: +Math.max(0, n.hp).toFixed(2), distance_m: this.hitInfo?.distance_m, elev_m: this.hitInfo?.elev_m, shooter_elev_m: this.hitInfo?.shooter_elev_m, rel_elev_m: this.hitInfo?.rel_elev_m });
    const w = this.h.world(), local = dir.clone().transformDirection(new THREE.Matrix4().copy(w.matrixWorld).invert()).setY(0).normalize();
    const facing = new THREE.Vector3(Math.sin(n.holder.rotation.y), 0, Math.cos(n.holder.rotation.y));
    const front = facing.dot(local) < 0;   // the shot came at its face
    if (n.hp <= 0) return this.die(n, front, local, weapon, head);
    if (!this.play(n, front ? 'hit_front' : 'hit_back', true)) n.knock = { v: local, t: 0 };
    else n.hitT = (n.act.getClip().duration || 0.4);
  }

  die(n, front, local, weapon, headshot) {
    n.dead = 0.0001; n.state = 'dead';
    if (n.cl) { const sc = this.h.world()?.getWorldScale(new THREE.Vector3()).x || 1; n.fl = { v: n.cl.N.clone().multiplyScalar(0.6 * sc), t: 0 }; n.cl = null; }
    // death falls back (shot from the front), death_front forward (from behind).
    if (!this.play(n, front ? 'death' : 'death_front', true)) {
      if (n.act) n.act.paused = true;
      // The fall: about its feet, away from the shot, the clip held still.
      const axis = new THREE.Vector3(local.z, 0, -local.x).normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), -n.holder.rotation.y);
      n.fall = { axis, t: 0, q0: n.body.quaternion.clone() };
    }
    this.kills++;
    this.h.kill?.({ by: this.by || 'owner', npc: n.def.id, weapon: String(weapon || ''), headshot: !!headshot, ...(this.hitInfo || {}) });
    if (this.attack) this.attack.dead++;
  }

  // --- shared games (mp.js) --------------------------------------------------------------------------------------
  // Where every live one is, for the friends' pages: the room's frame, its clip and how far into it.
  shareState() {
    return this.live.filter((n) => !n.remote).map((n) => ({ k: n.id, d: n.def.id, p: n.holder.position.toArray().map((v) => +v.toFixed(2)), r: +n.holder.rotation.y.toFixed(3),
      c: n.actName, ct: +(n.act?.time || 0).toFixed(2), x: n.dead ? 1 : 0, l: +n.body.position.y.toFixed(2) }));
  }

  // The host's list, on a friend's page: each it has not got is made (its own copy of that enemy: the store's session
  // pass gives one it lacks), each gone goes, each moves toward where the host says.
  async mirror(list, standIn) {
    const seen = new Set();
    for (const s of list) {
      seen.add(s.k);
      let n = this.live.find((x) => x.remote && x.rk === s.k);
      if (!n) {
        if (this.pending?.has(s.k)) continue;
        (this.pending ||= new Set()).add(s.k);
        const p = new THREE.Vector3(...s.p);
        const made = this.defs.has(s.d) ? this.spawn(s.d, p, s.r).catch(() => null) : Promise.resolve(this.standIn(s, p, standIn));
        made.then((m) => { this.pending.delete(s.k); if (!m) return; m.remote = true; m.rk = s.k; m.goal = s; if (!m.mixer) return; }).catch(() => this.pending.delete(s.k));
        continue;
      }
      n.goal = s;
    }
    for (const n of [...this.live]) if (n.remote && !seen.has(n.rk)) { n.mixer?.stopAllAction(); n.holder.removeFromParent(); this.live.splice(this.live.indexOf(n), 1); }
  }

  // One this page has no copy of: a plain red figure its size, that can be shot (never the host's file).
  standIn(s, p, make) {
    const w = this.h.world();
    if (!w || !make) return null;
    const holder = make(s);
    holder.position.copy(p); holder.rotation.y = s.r; holder.userData.npc = true; w.add(holder);
    const n = { def: { id: s.d, clips: {} }, holder, body: holder.children[0] || holder, mixer: null, clips: null, hit: [{ o: holder, r: 0.4, mult: 1, up: 0.9 }], hp: 1, state: 'idle', act: null, actName: '', t: 0,
      from: p.clone(), cool: 0, flash: 0, stuck: 0, dead: 0, id: ++this.spawned, flyY: 0, baseY: p.y, standIn: true };
    this.live.push(n);
    return n;
  }

  ghostTick(n, dt) {
    const s = n.goal;
    n.mixer?.update(dt);
    if (n.flash > 0 || n.flashOn) {
      n.flash -= dt; const on = n.flash > 0;
      if (on !== !!n.flashOn) { n.flashOn = on; n.body.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) if (m.emissive) { if (on) { m.userData.e0 ??= m.emissive.getHex(); m.emissive.setHex(0x991111); } else m.emissive.setHex(m.userData.e0 ?? 0); } }); }
    }
    if (!s) return;
    const k = 1 - Math.exp(-dt * 12), H = n.holder;
    H.position.lerp(new THREE.Vector3(...s.p), k);
    let dr = s.r - H.rotation.y; dr = Math.atan2(Math.sin(dr), Math.cos(dr)); H.rotation.y += dr * k;
    if (n.clips && s.c && n.actName !== s.c && n.clips.get(s.c)) {
      const a = n.mixer.clipAction(n.clips.get(s.c)); a.reset(); a.setLoop(s.x ? THREE.LoopOnce : THREE.LoopRepeat, Infinity); a.clampWhenFinished = !!s.x;
      if (n.act && n.act !== a) a.crossFadeFrom(n.act, 0.2, false);
      a.play(); a.time = s.ct; n.act = a; n.actName = s.c;
    }
    if (s.x && !n.dead) { n.dead = 0.0001; n.state = 'dead'; }
  }

  // A friend's shot on one this page runs, as the host checks it: by its id, the friend's weapon, from the friend.
  hitFromFriend(k, hit, by) {
    const n = this.live.find((x) => x.id === k && !x.dead && !x.remote);
    if (!n) return false;
    const was = this.by; this.by = by;
    try { this.damage(n, hit.weapon, +hit.mult || 1, new THREE.Vector3(...(hit.dir || [0, 0, 1])), !!hit.head); } finally { this.by = was; }
    return true;
  }

  // Everything gone (he went down, the room changed, attack mode off).
  clear() {
    for (const n of this.live) { n.mixer.stopAllAction(); n.holder.removeFromParent(); }
    this.live = [];
  }

  // Attack from NPCs: these ids (or every enemy here), max at once, waves of `per`; 0 waves = until turned off.
  // The enemies named: by id, tag or pack (an attack_mode may name a whole pack, BnB #3910 9038); none named, all.
  // Practice enemies (the Ultimate Monsters pack, or one the store marks practice / waves: false) are for spawning by
  // hand at target practice, never in an attack's waves (the owner: "those are for manually spawning for target
  // practice, not real enemies"), unless named by their own id or pack.
  pickDefs(ids) {
    const all = [...this.defs.values()].filter((d) => d.kind !== 'target');
    const named = (d) => !!ids?.length && (ids.includes(d.id) || (d.pack?.id && ids.includes(d.pack.id)));
    const fit = all.filter((d) => !practiceNpc(d) || named(d));
    return ids?.length ? fit.filter((d) => named(d) || (d.tags || []).some((t) => ids.includes(t))) : fit;
  }
  // forWave(k): the ids he chose for wave k (#4784 882: "control what's in each wave ... some maps it doesn't make
  // sense to have a cartoon attack"); none chosen, ids. Read as each one comes, so a change counts at once.
  attackOn(ids, { max = 4, per = 6, waves = 0, spawns = [], forWave = null, gap = 6 } = {}) {
    const pick = this.pickDefs(ids);
    if (!pick.length) return false;
    // Each wave harder than the last (the owner, 2026-12-24: "the waves need to be more challenging too ... you can
    // also do more than 6 waves"): two more enemies a wave, one more about at once every other wave, to 30 a wave and
    // 12 at once; a room's own count of waves is at least 12 (0: no end).
    this.attack = { gap: Math.max(2, +gap || 6), npcs: pick, forWave, max0: Math.max(1, Math.min(12, max)), per0: Math.max(1, per), max: Math.max(1, Math.min(12, max)), per: Math.max(1, per), waves: waves ? Math.max(12, waves) : 0, wave: 1, made: 0, dead: 0, next: 0, spawns };
    this.health = OWNER_HEALTH;
    return true;
  }
  // The attack as a heads-up shows it: the wave, of how many (0: no end), enemies still to beat in it (to come and
  // about), whole seconds to the next wave while it waits, all waves beaten, and his health.
  waveInfo() {
    const a = this.attack;
    if (!a) return null;
    const alive = this.live.filter((n) => !n.dead).length, done = a.waves > 0 && a.wave > a.waves;
    return { wave: a.wave, waves: a.waves, left: done ? alive : Math.max(0, a.per - a.made) + alive,
      next: !done && a.made === 0 && alive === 0 && a.next > 0 ? Math.ceil(a.next) : 0, done, health: Math.max(0, Math.round(this.health)), max: OWNER_HEALTH };
  }
  // Its elevation (#4784 886, the owner: "elevation as well in your combat stats, compared to sea level and compared
  // to your relative position, two different values"): over the map's sea level (the set's sea_level_y, else the lowest
  // ground of the map), and over (+) or under (-) the one who shot. Metres, from world points.
  heights(from, c) {
    const w = this.h.world(), sea = this.h.seaLevel?.();
    if (!w || sea == null) return { rel_elev_m: +(c.y - from.y).toFixed(1) };
    const t = w.worldToLocal(c.clone()).y, s = w.worldToLocal(from.clone()).y;
    return { elev_m: +(t - sea).toFixed(1), shooter_elev_m: +(s - sea).toFixed(1), rel_elev_m: +(t - s).toFixed(1) };
  }
  attackOff() { this.attack = null; this.clear(); }

  // A point (local) on the room's own surface there: the floor just under it (under a bridge, the street, not the
  // deck), else the ground above it when it is inside the ground (the Inner City Block's point 3.3 m under the street:
  // "spawning ... underground, can't see them"), else as it is.
  grounded(p) {
    const w = this.h.world(); if (!w || !this.h.cast) return p;
    const down = new THREE.Vector3(0, -1, 0);
    // Inside something solid: from high over it the first surface is above the point, and straight up from it nothing
    // faces down at it (a deck or a ceiling over open air would): stood on that top.
    const top = this.h.cast(w.localToWorld(p.clone().setY(p.y + 60)), down, 400), topY = top ? w.worldToLocal(top.point.clone()).y : null;
    if (topY != null && topY > p.y + 0.2) {
      const over = this.h.cast(w.localToWorld(p.clone().setY(p.y + 0.05)), new THREE.Vector3(0, 1, 0), 60);
      const faceDown = over?.face && over.face.normal.clone().transformDirection(over.object.matrixWorld).y < -0.2;
      if (!faceDown) return p.clone().setY(topY);
    }
    const near = this.h.cast(w.localToWorld(p.clone().setY(p.y + 1.5)), down, 6);
    const g = near || top;
    return g ? p.clone().setY(w.worldToLocal(g.point.clone()).y) : p;
  }
  // Where a new one comes in: a spawn point at least 8 m off and behind him, else a spot 10 m behind him.
  spawnPoint(head) {
    const w = this.h.world(); if (!w) return null;
    const me = w.worldToLocal(head.clone()); me.y = 0;
    // His spawn points (and the map's): one 8 m or more away; all of them nearer, the farthest of them. Never behind him
    // instead while he has points (#4784 722: "they don't show coming from the right direction": points he set within
    // 8 m were all dropped and every enemy came from behind him).
    const all = (this.attack?.spawns || []).map((s) => new THREE.Vector3(num(s.position?.[0], 0), num(s.position?.[1], 0), num(s.position?.[2], 0)));
    // Within sight (45 m): any of those; else the nearest past 8 m (#4784, the owner in the Inner City Block: "enemies
    // are spawning invisible": one came in 125 m off across the map).
    const far = all.filter((p) => p.distanceTo(me) >= 8), near = far.filter((p) => p.distanceTo(me) <= 45);
    if (near.length) return this.grounded(near[Math.floor(Math.random() * near.length)]);
    if (far.length) return this.grounded(far.reduce((a, b) => (b.distanceTo(me) < a.distanceTo(me) ? b : a)));
    if (all.length) return this.grounded(all.reduce((a, b) => (b.distanceTo(me) > a.distanceTo(me) ? b : a)));
    const look = this.h.ownerLook?.() || new THREE.Vector3(0, 0, -1);
    const lk = look.clone().transformDirection(new THREE.Matrix4().copy(w.matrixWorld).invert()).setY(0).normalize();
    // Behind him, where the room is open for at least 4 m (a wall in the way: as far as 0.6 m short of it); else
    // anywhere round him that is.
    for (let i = 0; i < 12; i++) {
      const a = Math.atan2(-lk.x, -lk.z) + (i < 6 ? (Math.random() - 0.5) * 1.6 : Math.random() * Math.PI * 2);
      const dl = new THREE.Vector3(Math.sin(a), 0, Math.cos(a)), dw = dl.clone().transformDirection(w.matrixWorld);
      const free = this.h.free ? this.h.free(head, dw, 10.6) - 0.6 : 10;
      if (free >= 4) return this.grounded(me.clone().setY(w.worldToLocal(head.clone()).y - 1.5).addScaledVector(dl, Math.min(10, free)));
    }
    return null;
  }

  // The map's water near him (sampled once a room): a ring of points out to 40 m, any with water over ground.
  hasWater(head) {
    const w = this.h.world(); if (!w || !this.h.waterAt) return false;
    if (this.water?.world === w) return this.water.pts.length > 0;
    const pts = [], me = w.worldToLocal(head.clone());
    for (const r of [6, 12, 20, 30, 40]) for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2, l = new THREE.Vector3(me.x + Math.sin(a) * r, me.y, me.z + Math.cos(a) * r);
      const top = this.waterAt(l); if (top != null) pts.push(l.setY(top - 0.6));
    }
    for (const s of this.attack?.spawns || []) {
      const l = new THREE.Vector3(num(s.position?.[0], 0), num(s.position?.[1], 0), num(s.position?.[2], 0)), top = this.waterAt(l);
      if (top != null) pts.push(l.setY(top - 0.6));
    }
    this.water = { world: w, pts };
    return pts.length > 0;
  }
  // The water's top over a local point, local y; null where it is dry (water under the ground there does not count).
  waterAt(l) {
    const w = this.h.world(), at = w.localToWorld(l.clone()), top = this.h.waterAt?.(at);
    if (top == null) return null;
    const g = this.h.cast?.(new THREE.Vector3(at.x, top + 0.05, at.z), new THREE.Vector3(0, -1, 0), 200);
    if (g && top - g.point.y < 0.8) return null;   // a puddle, not water to swim in
    return w.worldToLocal(new THREE.Vector3(at.x, top, at.z)).y;
  }
  // A spawn point fit for where it lives: water, a point in the water 8 m or more off; land, a spawn point not under
  // water; air, one with open sky over it.
  habitatPoint(kind, head) {
    const w = this.h.world(); if (!w) return null;
    if (kind === 'water') {
      if (!this.hasWater(head)) return null;
      const me = w.worldToLocal(head.clone()), far = this.water.pts.filter((p) => p.distanceTo(me) >= 8);
      const list = far.length ? far : this.water.pts;
      return list[Math.floor(Math.random() * list.length)].clone();
    }
    for (let i = 0; i < 8; i++) {
      const p = this.spawnPoint(head); if (!p) return null;
      if (this.waterAt(p) != null) continue;
      if (kind === 'air') {
        const up = this.h.cast?.(w.localToWorld(p.clone().setY(p.y + 3)), new THREE.Vector3(0, 1, 0), 30);
        if (up && i < 7) continue;
      }
      return p;
    }
    return null;
  }

  // It sees him: nothing of the room between its eyes and his head (a wall between, in the next corridor, it does
  // not). Looked again at most twice a second.
  // A shot at `at` (world), k of its loudness (a suppressed one 0.35): one lying in wait that listens for noise (the
  // store's ambush trigger_on "noise") and is within its gunshot hearing (senses.gunshot_hearing_m) wakes.
  noise(at, k = 1) {
    for (const n of this.live) {
      if (n.dead || !n.guard || n.heard) continue;
      const b = n.def.behavior || {};
      if (!(b.ambush?.trigger_on || []).includes('noise')) continue;
      const far = num(b.senses?.gunshot_hearing_m, num(b.senses?.hearing_m, 40) * 3) * k;
      if (n.holder.getWorldPosition(new THREE.Vector3()).distanceTo(at) < far) n.heard = true;
    }
  }

  // (Its own name: a second sees() below, the riders', took its place and a guard's wake check threw every frame.)
  seesHead(n, head) {
    if (n.seeAt != null && this.clock - n.seeAt < 0.5) return n.seeing;
    n.seeAt = this.clock;
    const eye = n.holder.localToWorld(new THREE.Vector3(0, num(n.def.height_m, 1.8) * 0.8, 0)), to = head.clone().sub(eye), d = to.length();
    const hit = this.h.cast?.(eye, to.normalize(), d);
    n.seeing = !hit || hit.distance > d - 0.4;
    return n.seeing;
  }

  // A boxed-in enemy comes in again at a spawn point (the way a new one comes): never left standing in the trees.
  reenter(n) {
    const head = this.h.owner?.(); if (!head) return;
    const p = this.spawnPoint(head); if (!p) return;
    n.holder.position.set(p.x, n.holder.position.y, p.z);
    const w = this.h.world(), down = w && this.h.cast?.(w.localToWorld(p.clone().setY(p.y + 50)), new THREE.Vector3(0, -1, 0), 400);
    if (down) n.holder.position.y = w.worldToLocal(down.point.clone()).y;
    n.lost = 0; n.via = null; n.plan = null; n.stuck = 0; n.stuckT = 0; n.stalled = false; n.gauge = null; n.reentered = (n.reentered || 0) + 1;
    this.h.report('npc_way', `${n.def.id}: boxed in, came in again at a spawn point`);
  }

  update(dtAll) {
    const dt = dtAll;
    const w = this.h.world();
    if (!w) { if (this.live.length) this.clear(); return; }
    w.updateWorldMatrix(true, false);   // the room's own frame only (for inv): its parts are kept by the renderer's pass, and walking its 6000 each frame here cost 8 ms in VR
    const head0 = this.h.owner(), inv = new THREE.Matrix4().copy(w.matrixWorld).invert();
    if (this.onMe) this.onMeTick(dt);
    const a = this.attack;
    { const head = head0, me = head0.clone().applyMatrix4(inv);
    if (a && (a.waves === 0 || a.wave <= a.waves)) {
      a.next -= dt;
      // A straggler (a wave all out and one left, stuck behind something or far off): 40 s on, any over 35 m from him
      // comes again at a spawn point near him; 60 s on, a crew still riding off somewhere no longer holds the next
      // wave (a drive-and-fight sat at wave 1 two minutes for one).
      if (a.made >= a.per) a.over = (a.over || 0) + dt; else a.over = 0;
      if (a.over > 40 && !a.pulled) {
        a.pulled = true;
        for (const n of this.live) {
          if (n.dead || n.ride || n.school) continue;
          if (n.holder.position.distanceTo(me) < 35) continue;
          const at = this.habitatPoint(habitatOf(n.def), head);
          if (at) { n.holder.position.copy(at); n.fl = null; n.jp = null; this.pulledBack = (this.pulledBack || 0) + 1; }
        }
      }
      if (a.over <= 40) a.pulled = false;
      const alive = this.slotsUp(), anyUp = this.live.some((n) => !n.dead && !(a.over > 60 && n.ride));
      // The wave all made and all down: the next one, in 6 s, told on his wrist (#4784 878: "the attack only has one
      // wave": the test was made - dead >= per, never true once all were down, so it sat at wave 1 all night).
      if (a.made >= a.per && !anyUp) {
        a.wave++; a.made = a.dead = 0; a.next = a.gap || 6; a.over = 0; a.pulled = false;
        a.per = Math.min(30, a.per0 + 2 * (a.wave - 1)); a.max = Math.min(12, a.max0 + Math.floor((a.wave - 1) / 2));
        this.h.report('npc', `wave ${a.wave}`);
        if (a.waves === 0 || a.wave <= a.waves) this.h.wave?.(a.wave, a.next, a.waves); else this.h.wave?.(0, 0, a.waves);
      }
      if (a.next <= 0 && alive < a.max && a.made < a.per) {
        a.next = 1.5; a.made++;
        const chosen = a.forWave?.(a.wave), pool = chosen?.length ? this.pickDefs(chosen) : [];
        // By where each lives (BnB #2119 888, the owner's rule): a swimmer only in water and only on a map with water,
        // one on land never in water, one in the air under open sky.
        // One that blew itself up (self_destruct) comes back only after its cooldown.
        const can = (list) => list.filter((d) => (habitatOf(d) !== 'water' || this.hasWater(head)) && !(this.selfCool?.get(d.id) > this.clock));
        const from = can(pool).length ? can(pool) : can(a.npcs);
        if (from.length) {
          const def = from[Math.floor(Math.random() * from.length)], at = this.habitatPoint(habitatOf(def), head);
          if (at) this.spawn(def.id, at, Math.atan2(me.x - at.x, me.z - at.z)).catch((e) => this.h.report('npc', e.message));
          else { a.made--; this.h.report('npc', `${def.id}: no ${habitatOf(def)} spawn point here`); }
        }
      }
    }
    }
    for (const n of [...this.live]) {
      // A friend's game hosts it (mp.js): it goes where the host's page says, by its clip, and thinks nothing itself.
      if (n.remote) { this.ghostTick(n, dtAll); continue; }
      // Whom it goes for: the nearest player in a shared game (mp.js), else him.
      const head = this.h.targetOf ? this.h.targetOf(n, head0) : head0, me = head.clone().applyMatrix4(inv);
      // Slowed by a freeze, held still frozen solid or stunned: it moves and acts by its own dt.
      const dt = this.status.step(n, dtAll);
      if (!this.live.includes(n)) continue;
      n.mixer.update(dt);
      const H = n.holder;
      // A red flash on a hit.
      if (n.flash > 0 || n.flashOn) {
        n.flash -= dt; const on = n.flash > 0;
        if (on !== !!n.flashOn) { n.flashOn = on; n.body.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) if (m.emissive) { if (on) { m.userData.e0 ??= m.emissive.getHex(); m.emissive.setHex(0x991111); } else m.emissive.setHex(m.userData.e0 ?? 0); } }); }
      }
      if (n.knock) {
        n.knock.t += dt; const k = Math.max(0, 1 - n.knock.t / KNOCK_S);
        // Over its own lift, never instead of it (#4784 884/885, 888: a werewolf, its model 4.85 m under its origin, and
        // a Shrimp Drone, flying 2.7 m up, went into the ground at the first hit and were never seen again).
        n.body.position.copy(n.knock.v).multiplyScalar(KNOCK_M * k).applyAxisAngle(new THREE.Vector3(0, 1, 0), -H.rotation.y);
        n.body.position.y += n.flyY || 0;
        if (k === 0) { n.knock = null; n.body.position.set(0, n.flyY || 0, 0); }
      }
      if (n.dead) {
        n.dead += dt;
        // Shot in a seat: it drops out of it, beside the seat on its side of the vehicle, onto the ground there.
        if (n.ride) {
          const r = n.ride, atW = r.seat.getWorldPosition(new THREE.Vector3());
          if (r.g) { const loc = r.g.worldToLocal(atW.clone()); loc.x += Math.sign(loc.x || 1) * (r.half || 1) * 0.9; r.g.localToWorld(atW.copy(loc)); }
          const g = this.h.cast(atW.clone().setY(atW.y + 1), new THREE.Vector3(0, -1, 0), 8);
          if (g) H.position.copy(g.point.clone().applyMatrix4(inv)); else n.fl = { v: new THREE.Vector3(), t: 0 };
          n.ride = null;
        }
        if (n.jp) { n.fl = { v: new THREE.Vector3(), t: 0 }; n.jp = null; }   // shot in a leap: it drops from there
        if (n.fl) this.fallTick(n, dt, w, inv, head, w.getWorldScale(new THREE.Vector3()).x || 1);   // shot off a wall: it comes down
        if (n.fall) { n.fall.t = Math.min(1, n.fall.t + dt / 0.6); const e = n.fall.t * n.fall.t; n.body.quaternion.setFromAxisAngle(n.fall.axis, e * Math.PI / 2).multiply(n.fall.q0); }
        if (n.dead > LIE_S) {
          // It sinks into the ground and is gone (it faded, its materials made see-through: each enemy kind's first
          // death built new shaders, three for a two-sided one, in the middle of the fight: seconds of freeze in VR).
          const o = Math.max(0, 1 - (n.dead - LIE_S) / FADE_S);
          n.sink0 ??= n.body.position.y;
          n.body.position.y = n.sink0 - (1 - o) * Math.max(0.6, n.height || 1.8) / Math.max(0.01, H.scale.y || 1);
          if (o === 0) { n.mixer.stopAllAction(); H.removeFromParent(); this.live.splice(this.live.indexOf(n), 1); }
        }
        continue;
      }
      // In a vehicle's seat (an enemy crew's): it goes with the seat, and a rider that shoots fires from there.
      if (n.ride) { this.rideTick(n, dt, w, inv, head); continue; }
      if (n.hitT > 0) { n.hitT -= dt; continue; }   // its hit clip plays out
      n.cool = Math.max(0, n.cool - dt);
      // On a surface, or in the air off one (#4784 773).
      if (n.jp) { this.leapTick(n, dt, w, inv, head); continue; }
      if (n.cl || n.fl) { const sc = w.getWorldScale(new THREE.Vector3()).x || 1; if (n.cl) this.climbTick(n, dt, w, inv, head, sc); else this.fallTick(n, dt, w, inv, head, sc); continue; }
      const att = n.def.attack || {}, range = num(att.range_m, 1.2), ranged = att.kind === 'ranged';
      const to = new THREE.Vector3(me.x - H.position.x, 0, me.z - H.position.z), dist = to.length();
      // Standing guard (a dungeon's, waiting in its room): idle until he comes within its distance, it is hit, or one
      // near it wakes; then it comes like any other.
      if (n.guard) {
        const near = dist < n.guard && Math.abs(me.y - H.position.y) < 3 && this.seesHead(n, head);
        // One near it woke just now (in the last 3 s, he within 25 m): not a chain through the whole dungeon.
        const woke = dist < n.guard + 6 && this.live.some((o) => o !== n && !o.dead && !o.guard && o.wokeAt != null && this.clock - o.wokeAt < 3 && o.holder.position.distanceTo(H.position) < 8);
        const late = n.guardEnd != null && this.clock > n.guardEnd;
        if (near || n.hurtBy || woke || late || n.heard) { n.guard = 0; n.wokeAt = this.clock; n.lurk = null; this.h.report('npc', `${n.def.id} wakes (${near ? 'he came near' : n.hurtBy ? 'hit' : n.heard ? 'it heard a shot' : woke ? 'one near it woke' : 'it waited long enough'})`); }
        else { n.state = 'idle'; this.play(n, n.lurk || 'idle'); continue; }
      }
      // Its own size in the room: near half its footprint (0.2 to 1.3 m) and heights up its body to its shoulders. Held
      // to 0.45 m and 1.35 m, a big one walked half through the walls (the owner: "big enemies clip through the wall
      // still": the Calibur's 4.8 m and the Orc Warrior's 5.3 m bodies, the Destroyer's 3.6 m).
      const tall = num(n.def.height_m, 1.8), low = Math.max(0.45, Math.min(0.9, tall * 0.5)), up = Math.max(low + 0.15, Math.min(3.2, tall * 0.85));
      const size = n.size ||= { half: Math.min(1.3, Math.max(0.2, num(n.def.footprint_m, 0.6) * 0.4)), heights: up - low > 0.9 ? [up, low, (up + low) / 2] : [up, low] };
      // A way round what stands between (#4784 767, 768: one behind a log stood there for good, and he could not find
      // it): its points are walked to in turn; a new way when he has gone 4 m from where it led.
      if (n.via && (!n.via.length || n.viaFor.distanceTo(me) > 4)) n.via = null;
      while (n.via?.length && Math.hypot(n.via[0].x - H.position.x, n.via[0].z - H.position.z) < 0.45) n.via.shift();
      // A shooter that sees him in its range fires from there (#4784 987, a Field Sniper behind a car, 40 m range:
      // "it could see us, but it wasn't even shooting at us"); one that does not comes on to 12 m, or fires from
      // where it is held up.
      // Seen, it holds at the far end of the store's preferred range (behavior.preferred_range_m, BnB #3910: the Field
      // Sniper's 25-40 m) and fires from there, not walking on into its own reach's end.
      const bh = n.def.behavior || {}, pref = Array.isArray(bh.preferred_range_m) ? bh.preferred_range_m.map(Number) : null;
      const sees = ranged && dist <= range && dist > 12 && this.sees(n, w, head, tall);
      const far = ranged && pref && pref[1] > 0 ? Math.min(range, Math.max(12, pref[1])) : range;
      const stop = ranged ? (sees ? far : n.stuck > 0.3 || n.stuckT > 0 ? range : Math.min(range, 12)) : range;
      // Hurt below the store's flee_below_hp (a share of its health), it runs from him for 6 s, then comes on again; one
      // with no courage (the shrimp drone, 1.0) keeps away for good.
      const flee = num(bh.flee_below_hp, 0);
      if (flee > 0 && n.hp < flee && n.fleeEnd == null) { n.fleeEnd = num(bh.courage, 1) <= 0 ? Infinity : this.clock + 6; n.flees = (n.flees || 0) + 1; }
      const fleeing = n.fleeEnd != null && this.clock < n.fleeEnd && n.state !== 'attack';
      const aim = fleeing ? to.clone().negate() : n.via?.length && dist > stop && n.state !== 'attack' ? new THREE.Vector3(n.via[0].x - H.position.x, 0, n.via[0].z - H.position.z) : to;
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
            // Its fx by name where it struck from (spores: a cloud at its chest), if the page has one by that name.
            { const fxn = typeof att.fx === 'string' ? att.fx : att.fx?.name; if (fxn) this.h.npcFx?.(fxn, n.holder.localToWorld(new THREE.Vector3(0, num(n.def.height_m, 1.8) * 0.5, 0.3)), n); }
            if (n.def.self_destruct) { this.selfDestruct(n, att, dist, head); continue; }
            // A shot from afar misses more the further off he is: 70% near, 25% at its range.
            if (!ranged || Math.random() < 0.7 - 0.45 * Math.min(1, dist / Math.max(1, range))) { const h0 = this.health; this.hurt(num(att.damage, 10), n); if (this.health < h0) this.onHit(att.on_hit, n); }
            if (ranged) this.h.tracer?.(n.holder.localToWorld(new THREE.Vector3(0, num(n.def.height_m, 1.8) * 0.6 + n.body.position.y, 0.3)), head);
          }
        }
        if (clipT >= dur - 0.02 || (!pose && !n.act?.isRunning())) { n.state = 'idle'; n.cool = num(att.cooldown_s, 1.2); this.play(n, 'idle'); }
        continue;
      }
      // He is above it (on a balcony, up the stairs): one that leaps goes up to him rather than swinging at his feet.
      if (!fleeing && me.y - H.position.y > 1.0 && dist < this.moves(n).gap + 3 && this.leaps(n) && this.clock > (n.noLeap || 0)) {
        const sc = w.getWorldScale(new THREE.Vector3()).x || 1, atW = H.getWorldPosition(new THREE.Vector3());
        if (this.leap(n, atW, to.clone().normalize().transformDirection(w.matrixWorld), head, size, sc, tall)) continue;
        n.noLeap = this.clock + 0.8;
      }
      // A shooter comes to 12 m; held up on the way, it fires from where it is when he is in its range (#4784 647: the
      // Night Ops Soldier stood still, its way blocked, and never fired).
      if (!fleeing && dist <= stop && Math.abs(dr) < 0.5) {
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
          // Far off (#4784 869: bears 425-492 m away in the lake room's trees never came), a way to a place 30 m on
          // toward him, not the whole way: the search's 2500 squares cover some 25 m round it, and it never found him.
          const toMe = new THREE.Vector3(me.x - H.position.x, 0, me.z - H.position.z), far = toMe.length() > 30;
          const goal = far ? H.position.clone().addScaledVector(toMe.normalize(), 30) : me;
          n.plan = new Planner({ from: { x: H.position.x, y: H.position.y, z: H.position.z }, to: { x: goal.x, y: H.position.y, z: goal.z }, step, maxNodes: 2500, partial: true });
        }
      }
      if (n.stuck > STUCK_S) { n.stuckT = (n.stuckT || 0) + dt; if (n.stuckT < 2) { this.play(n, 'idle'); continue; } n.stuck = 0; n.stuckT = 0; }
      // Against what holds it while its way round is looked for (a big one's search runs some seconds), it stands and
      // waits rather than walking on the spot into the wall (#4784 986, the owner: "a lot of the enemies will try to
      // walk through the wall, like see this Calibur").
      if (n.plan && n.stalled) { n.state = 'idle'; this.play(n, 'idle'); continue; }
      const run = dist < 10 || fleeing, speed = run ? num(n.def.speed_mps?.run, 2.4) : num(n.def.speed_mps?.walk, 0.9);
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
        const rose = n.rose; n.stuck = out.lengthSq() || n.rose ? 0 : n.stuck + dt; n.rose = false;
        // Its height (#4784 829, the owner in the lake room: "the shrimp drone goes under the map"): it had kept its
        // spawn's height for good, 95 m under him by the lake, and went into a slope rising under it. Now toward his
        // head's height (its body a little over his eyes), never nearer the ground (or water) under it than its own
        // height over its holder allows, 3 m/s up or down.
        const under = this.h.cast(atW.clone().add(stepW).setY(Math.max(atW.y, head.y) + 60 * sc), new THREE.Vector3(0, -1, 0), 400 * sc);
        const floorL = under ? under.point.clone().applyMatrix4(inv).y + 0.3 : -Infinity;
        const want = Math.max(me.y - n.flyY + 0.6, floorL);
        n.baseY += THREE.MathUtils.clamp(want - n.baseY, -3 * dt, 3 * dt);
        if (H.position.y < n.baseY) H.position.y = Math.min(n.baseY, H.position.y + 3 * dt);   // the floor came up: with it
        if (under && H.position.y < floorL) H.position.y = floorL;   // never in the ground
        // Over something it rose for: down again only where the way ahead is clear lower (above); else down to it.
        if (H.position.y > n.baseY && !rose && out.lengthSq() && this.h.clearAir(atW, stepW.clone().multiplyScalar(6), [n.flyY - 0.5, n.flyY + 0.2], size.half)) H.position.y = Math.max(n.baseY, H.position.y - 3 * dt);
      } else {
        out = this.h.walk(atW, stepW, atW.y, size);
        n.stuck = Math.hypot(out.x, out.z) < stepW.length() * 0.3 ? n.stuck + dt : 0;
        // One that crawls goes up what bars it, and down off a ledge, before it looks for a way round (#4784 773).
        if (n.stuck > 0.3 && this.leaps(n) && this.clock > (n.noLeap || 0)) { if (this.leap(n, atW, stepW.clone().normalize(), head, size, sc, tall)) continue; n.noLeap = this.clock + 0.8; }
        if (n.stuck > 0.35 && this.climbs(n) && this.clock > (n.noClimb || 0) && this.grab(n, atW, stepW, size, sc)) continue;
        // Off a wall it goes along: its body's half width kept clear at its side, a little each frame, where there
        // is floor to step to.
        const off = this.h.aside?.(atW, stepW, size.heights[1], size.half);
        if (off && off.lengthSq() > 1e-8 && !n.stalled) { off.clampLength(0, 1.5 * dt * sc); out.add(this.h.walk(atW.clone().add(out), off, atW.y, size).setY(0)); }
        if (n.via?.length && n.stuck > 0.6) n.via = null;   // the way found does not go: another
      }
      const local = out.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(inv));
      // Kept to its room (a dungeon's boss, taller than its doors): a step out of its cells is not taken.
      if (n.leash) { const nx = H.position.x + local.x, nz = H.position.z + local.z; if (!n.leash.cells.some(([cx, cz]) => Math.abs(nx - cx) <= 3 && Math.abs(nz - cz) <= 3)) { local.set(0, 0, 0); n.leashed = (n.leashed || 0) + 1; } }
      H.position.add(local);
    }
    // One search a frame, in turn.
    this.clock += dt;
    const planning = this.live.filter((n) => n.plan && !n.dead);
    for (const n of this.live) if (n.plan && n.dead) n.plan = null;
    if (planning.length) {
      const n = planning[(this.turn = (this.turn || 0) + 1) % planning.length], r = n.plan.run(2.5);
      if (r !== 'busy') {
        const calls = n.plan.calls, part = n.plan.partial; n.plan = null; n.noWay = !r;
        n.lost = r ? 0 : (n.lost || 0) + 1;
        // A partial way is walked to its end (where it searches again); a whole one up to its last point (him).
        if (r?.length > 1 || (part && r?.length)) { n.via = part ? r : r.slice(0, -1); n.stuck = 0; n.stuckT = 0; this.h.report('npc_way', `${n.def.id}: round what stands between by ${n.via.length} points${part ? ', as far as it found' : ''} (${calls} steps tried)`); }
        else if (!r) {
          this.h.report('npc_way', `${n.def.id}: no way to him on foot (${calls} steps tried)`);
          // Boxed in for good (three searches, some 20 s): it comes in again where a new one would, so the wave goes on.
          if (n.lost >= 3 && !n.def.flies) this.reenter(n);
        }
      }
    }
    // Never two in one place (#4784 768: two spiders at the same spot, one inside the other): those that overlap move
    // apart, by the room's own step so not into a wall.
    const up = this.live.filter((n) => !n.dead && !n.def.flies && !n.cl && !n.fl);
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
  // ---- crawling on things (#4784 773: "upgrade the spiders so they can climb up the trees or anything vertically").
  // An enemy whose npc.json has a `climb` clip goes up what bars its way: on a surface its +Y is the surface's normal
  // and +Z the way it crawls, the surface its y = 0 (the store's rule, #3910 9348), moved at speed_mps.climb so its
  // feet do not slide. Up a wall or a bank to the top of it and on; round a trunk to his side, then off it; under
  // something, it drops on him. `hang` while it clings still, `drop` as it lets go.
  // ---- leaping (#3910 10449; the owner, 2026-12-24: "werewolf gets stuck behind obstacles like 2nd story balconies
  // and 3rd story stairs and cant jump over them"). Its body's own figures (movement.vault_m, leap_up_m, leap_gap_m)
  // and clips (vault, jump_up, drop_down; their takeoff and landing times in the clip's extras, root motion off): it
  // holds on the floor until takeoff, flies one arc, and holds on what it landed on after.
  moves(n) { const m = n.def.movement || n.def.behavior?.movement || {}; return { vault: num(m.vault_m, 0), up: num(m.leap_up_m, 0), gap: num(m.leap_gap_m, 0) }; }
  // A rider (#4784, enemies in a technical): n.ride = { seat: the seat's node, clip: its clip there, fire: its
  // shooting clip (none: it does not shoot), face(): the world way it faces (else the vehicle's front, seat: its -Z),
  // up_m: its feet that far under the seat node, vel(): the vehicle's velocity (world), role }. Its shots: as a
  // shooter's on foot, by its def's attack (damage, range, cooldown), the nearer the likelier, when it sees him.
  rideTick(n, dt, w, inv, head) {
    const r = n.ride, H = n.holder, s = r.seat;
    let gone = true; for (let o = s; o; o = o.parent) if (o.isScene) { gone = false; break; }
    if (gone) { n.ride = null; n.fl = { v: new THREE.Vector3(), t: 0 }; return; }
    s.updateWorldMatrix(true, false);
    const p = s.getWorldPosition(new THREE.Vector3());
    const up = new THREE.Vector3(0, 1, 0).transformDirection(s.matrixWorld);
    // Seated: lowered until its hips are on the cushion, measured off its own pose (a clip's hips stand where its
    // maker had them: the store's seated ones left a driver's head through the cab's roof).
    if (r.sit) {
      if (r.hip === undefined) { r.hip = null; n.body.traverse((o) => { if (!r.hip && o.isBone && /hips|pelvis/i.test(o.name)) r.hip = o; }); }
      if (r.hip) {
        const hy = up.dot(r.hip.getWorldPosition(new THREE.Vector3()).sub(H.getWorldPosition(new THREE.Vector3())));
        r.drop = r.drop == null ? hy : r.drop + (hy - r.drop) * Math.min(1, dt * 6);
        p.addScaledVector(up, -(r.drop - 0.1));
      }
    } else p.addScaledVector(up, -(r.up_m || 0));
    H.position.copy(p.clone().applyMatrix4(inv));
    const fw = (r.face?.() || new THREE.Vector3(0, 0, -1).transformDirection(s.matrixWorld)).clone();
    const f = fw.add(p).applyMatrix4(inv).sub(H.position);
    H.rotation.set(0, Math.atan2(f.x, f.z), 0);
    n.state = 'ride';
    if (n.hitT > 0) { n.hitT -= dt; return; }
    n.cool = Math.max(0, (n.cool || 0) - dt);
    const att = n.def.attack || {}, range = num(att.range_m, 30), dist = head.distanceTo(p);
    if (r.fire && n.cool <= 0 && dist <= range && this.sees(n, w, head, num(n.def.height_m, 1.8) * 0.6)) {
      n.cool = num(att.cooldown_s, 1.2) * (0.8 + Math.random() * 0.6);
      this.play(n, r.fire, true); r.fireT = Math.max(0.3, n.act?.getClip().duration || 0.5);
      n.attacks = (n.attacks || 0) + 1; n.rideShots = (n.rideShots || 0) + 1;
      this.h.tracer?.(p.clone().addScaledVector(up, 1), head);
      // From a moving seat: half the chance of the same shot on foot.
      if (Math.random() < 0.5 * (0.7 - 0.45 * Math.min(1, dist / Math.max(1, range)))) { n.rideHits = (n.rideHits || 0) + 1; this.hurt(num(att.damage, 10), n); }
      return;
    }
    r.fireT = Math.max(0, (r.fireT || 0) - dt);
    if (r.fireT <= 0) this.play(n, r.clip);
  }

  // A clear line from its eyes to his head through the room (checked every 0.3 s, the last answer kept between).
  sees(n, w, head, tall) {
    if (this.clock - (n.seenAt ?? -9) < 0.3) return !!n.seen;
    n.seenAt = this.clock;
    const sc = w.getWorldScale(new THREE.Vector3()).x || 1, eye = n.holder.getWorldPosition(new THREE.Vector3());
    eye.y += tall * 0.9 * sc;
    const d = head.clone().sub(eye), far = d.length();
    n.seen = far > 0.01 && !this.h.cast?.(eye, d.normalize(), Math.max(0, far - 0.4));
    return n.seen;
  }

  leaps(n) { if (n.def.flies || !this.h.cast) return false; const m = this.moves(n); return (m.up > 0.3 || m.vault > 0.3) && !!(this.clipFor(n, 'jump_up') || this.clipFor(n, 'vault')); }
  // Where it would land along dir (world, level): the nearest top it can reach that brings it nearer him, or null.
  landing(n, atW, dir, head, size, sc, tall) {
    const m = this.moves(n), reachUp = Math.max(m.up, m.vault), far = Math.max(m.gap, 1.5), down = new THREE.Vector3(0, -1, 0), up = new THREE.Vector3(0, 1, 0);
    const nowD = atW.distanceTo(head) / sc;
    let best = null;
    for (let d = size.half + 0.4; d <= far + 0.01; d += 0.4) {
      const top = atW.clone().addScaledVector(dir, d * sc).setY(atW.y + (reachUp + 0.4) * sc);
      // Nothing over its takeoff and along the arc's top (a ceiling, a wall higher than it reaches).
      if (this.h.cast(atW.clone().setY(atW.y + tall * 0.5 * sc), up, (reachUp + 0.4 - tall * 0.5 + tall) * sc)) break;
      if (this.h.cast(atW.clone().setY(atW.y + (reachUp + 0.4) * sc), dir, d * sc)) break;
      const g = this.h.cast(top, down, (reachUp + 0.4 + 8) * sc);
      if (!g || g.normal.y < 0.7) continue;
      const rise = (g.point.y - atW.y) / sc;
      if (rise > reachUp || rise < -6) continue;
      // Room to stand there (its height clear over the spot).
      if (this.h.cast(g.point.clone().setY(g.point.y + 0.05 * sc), up, tall * 0.9 * sc)) continue;
      const kind = rise > 0.3 ? (rise <= m.vault && d < 2.2 ? 'vault' : 'jump_up') : rise < -1 ? 'drop_down' : d > 2.2 ? 'jump_up' : null;
      if (!kind || (kind === 'jump_up' && rise > m.up) || !this.clipFor(n, kind) && !this.clipFor(n, 'jump_up')) continue;
      const after = g.point.distanceTo(head) / sc;
      if (after > nowD - 0.8) continue;   // no nearer him: not worth it
      if (!best || after < best.after) best = { at: g.point.clone(), rise, d, kind, after };
    }
    return best;
  }
  leap(n, atW, dir, head, size, sc, tall) {
    dir = dir.clone().setY(0); if (dir.lengthSq() < 1e-8) return false; dir.normalize();
    const L = this.landing(n, atW, dir, head, size, sc, tall);
    if (!L) return false;
    const clip = this.clipFor(n, L.kind) || this.clipFor(n, 'jump_up');
    const ex = clip.userData?.extras || clip.userData || {}, dflt = { jump_up: [0.22, 0.66], vault: [0.08, 0.49], drop_down: [0.13, 0.63] }[L.kind] || [0.22, 0.66];
    const off = num(ex.takeoff_at_s, dflt[0]), land = Math.max(off + 0.1, num(ex.landing_at_s, dflt[1]));
    // One arc, 0.5 m over the higher end; its time is what the fall from that top takes (the clip's flight played to it).
    const apex = Math.max(atW.y, L.at.y) + 0.5 * sc, g = 9.8 * sc;
    const T = Math.sqrt(2 * (apex - atW.y) / g) + Math.sqrt(2 * (apex - L.at.y) / g);
    const k = THREE.MathUtils.clamp((land - off) / T, 0.35, 1.6);
    this.play(n, clip === this.clipFor(n, L.kind) ? L.kind : 'jump_up', true); if (n.act) n.act.timeScale = k;
    n.jp = { p0: atW.clone(), p1: L.at.clone(), apex, T, hold0: off / k, hold1: Math.max(0, (clip.duration - land) / k), t: 0, kind: L.kind };
    n.state = 'leap'; n.via = null; n.plan = null; n.stuck = 0; n.leapt = (n.leapt || 0) + 1;
    this.h.report('npc_leap', `${n.def.id}: ${L.kind} ${L.rise.toFixed(1)} m ${L.rise >= 0 ? 'up' : 'down'}, ${L.d.toFixed(1)} m on`);
    return true;
  }
  leapTick(n, dt, w, inv, head) {
    const j = n.jp, H = n.holder; j.t += dt;
    const f = j.t - j.hold0, u = THREE.MathUtils.clamp(f / j.T, 0, 1);
    if (f > 0) {
      // A parabola through both ends, its top at apex: y = p0 + (p1 - p0) u + b u (1 - u), b from the top's height.
      const a0 = j.p0.y, a1 = j.p1.y, mid = j.apex - (a0 + a1) / 2, b = 4 * Math.max(0, mid);
      const p = j.p0.clone().lerp(j.p1, u); p.y = a0 + (a1 - a0) * u + b * u * (1 - u);
      H.position.copy(p.applyMatrix4(inv));
    }
    if (u >= 1 && f >= j.T + j.hold1) {
      if (n.act) n.act.timeScale = 1;
      n.jp = null; n.jumps = (n.jumps || 0) + 1;
      return this.stand(n, w, inv, j.p1, head);
    }
  }

  climbs(n) { return !n.def.flies && !!this.h.cast && !!this.clipFor(n, 'climb'); }

  grab(n, atW, stepW, size, sc) {
    const dir = stepW.clone().setY(0);
    if (dir.lengthSq() < 1e-10) return false;
    dir.normalize();
    for (const y of [size.heights[1], 0.15, size.heights[0]]) {
      const h = this.h.cast(atW.clone().setY(atW.y + y * sc), dir, (size.half + 0.7) * sc);
      if (!h || h.normal.y > 0.6) continue;
      n.cl = { pos: h.point.clone(), N: h.normal.clone(), dir: new THREE.Vector3(0, 1, 0), y0: atW.y, t: 0, hang: 0, mark: h.point.clone(), markT: 0, on: h.name };
      n.state = 'climb'; n.via = null; n.plan = null; n.stuck = 0; n.climbed = (n.climbed || 0) + 1;
      this.h.report('npc_climb', `${n.def.id}: up ${h.name || 'what bars it'}`);
      return true;
    }
    // Nothing before it, and no floor: a ledge. Off it, where there is ground below.
    const g = this.h.cast(atW.clone().addScaledVector(dir, (size.half + 0.5) * sc).setY(atW.y + 0.3 * sc), new THREE.Vector3(0, -1, 0), 40 * sc);
    if (g && atW.y - g.point.y > 0.5 * sc) {
      n.fl = { v: dir.multiplyScalar(1.5 * sc).setY(0.8 * sc), t: 0 }; n.state = 'fall'; n.via = null; n.plan = null; n.stuck = 0;
      this.play(n, 'drop', true);
      this.h.report('npc_climb', `${n.def.id}: off a ledge, ${((atW.y - g.point.y) / sc).toFixed(1)} m down`);
      return true;
    }
    return false;
  }

  // Its holder on the surface, eased there.
  cling(n, w, inv, dt) {
    const c = n.cl, H = n.holder, y = c.N, z = c.dir.clone().addScaledVector(y, -c.dir.dot(y));
    if (z.lengthSq() < 1e-6) z.set(0, 1, 0).addScaledVector(y, -y.y);
    if (z.lengthSq() < 1e-6) z.set(1, 0, 0).addScaledVector(y, -y.x);
    z.normalize();
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3().crossVectors(y, z), y, z));
    q.premultiply(w.getWorldQuaternion(new THREE.Quaternion()).invert());
    H.quaternion.slerp(q, 1 - Math.exp(-10 * dt));
    H.position.lerp(c.pos.clone().applyMatrix4(inv), 1 - Math.exp(-14 * dt));
  }

  // On its feet at a place (world), facing him.
  stand(n, w, inv, at, head) {
    const H = n.holder, p = at.clone().applyMatrix4(inv), me = head.clone().applyMatrix4(inv);
    H.position.copy(p); H.rotation.set(0, Math.atan2(me.x - p.x, me.z - p.z), 0);
    n.cl = null; n.fl = null; n.stuck = 0; n.gauge = null; n.gaugeT = 0; n.stalled = false; n.via = null;
    if (!n.dead) { n.state = 'idle'; this.play(n, 'idle'); }
  }

  letGo(n, head, sc, why) {
    const c = n.cl, at = n.holder.getWorldPosition(new THREE.Vector3());
    const to = head.clone().sub(at).setY(0); if (to.lengthSq() > 1e-6) to.normalize();
    n.fl = { v: to.multiplyScalar(1.6 * sc).addScaledVector(c.N.clone().setY(0), 0.8 * sc).setY(1.0 * sc), t: 0 };
    n.cl = null; n.state = 'fall'; n.drops = (n.drops || 0) + 1;
    this.play(n, 'drop', true);
    this.h.report('npc_climb', `${n.def.id}: lets go ${((c.pos.y - c.y0) / sc).toFixed(1)} m up (${why})`);
  }

  climbTick(n, dt, w, inv, head, sc) {
    const c = n.cl, N = c.N, chest = head.clone().setY(head.y - 0.5 * sc);
    c.t += dt;
    if (c.hang > 0) {
      c.hang -= dt; if (!this.play(n, 'hang')) this.play(n, 'idle');
      this.cling(n, w, inv, dt);
      if (c.hang <= 0) this.letGo(n, head, sc, c.why);
      return;
    }
    const toO = chest.sub(c.pos), far = toO.length() || 1, high = (c.pos.y - c.y0) / sc;
    const hold = (s, why, wait = 0) => { c.hang = s; c.why = why; if (wait) n.noClimb = this.clock + wait; };
    // Nothing between it and him any more (round the trunk, or over him): off it.
    if (c.t > 0.6 && toO.dot(N) / far > 0.3) return hold(high > 0.5 ? 0.5 : 0.01, 'he is on its side of it');
    if (high > 14 || c.t > 45) return hold(1.2, 'as high as it goes', 8);
    // Getting nowhere on it: off, and a way round instead for a while.
    c.markT += dt;
    if (c.markT > 2) { const moved = c.pos.distanceTo(c.mark); c.mark.copy(c.pos); c.markT = 0; if (moved < 0.15 * sc) return hold(0.6, 'no way on', 8); }
    // The way: up the surface, and across it toward him. On the underside of something, across it only.
    const tu = new THREE.Vector3(0, 1, 0).addScaledVector(N, -N.y), lat = toO.clone().addScaledVector(N, -toO.dot(N));
    let d;
    if (tu.lengthSq() < 0.05) d = lat;
    else { tu.normalize(); lat.addScaledVector(tu, -lat.dot(tu)); if (lat.lengthSq() > 1e-6) lat.normalize(); d = tu.addScaledVector(lat, 0.6); }
    if (d.lengthSq() < 1e-6) return hold(0.8, 'nowhere to go on it');
    d.normalize(); c.dir = d;
    this.play(n, 'climb');
    const len = num(n.def.speed_mps?.climb, 0.45) * dt * sc, next = c.pos.clone().addScaledVector(d, len);
    // Something in its way up there (a branch, an overhang): onto that. Else the surface under its next step; else
    // over the edge it came to: the top of the thing, or round its corner.
    const h = this.h.cast(c.pos.clone().addScaledVector(N, 0.12 * sc), d, 0.3 * sc + len)
      || this.h.cast(next.clone().addScaledVector(N, 0.35 * sc), N.clone().negate(), 0.8 * sc)
      || this.h.cast(next.clone().addScaledVector(N, -0.12 * sc).addScaledVector(d, 0.35 * sc), d.clone().negate(), 0.9 * sc);
    if (!h) return hold(0.8, 'the end of it');
    if (h.normal.y > 0.6) {
      this.h.report('npc_climb', `${n.def.id}: onto the top, ${((h.point.y - c.y0) / sc).toFixed(1)} m up`);
      n.tops = (n.tops || 0) + 1;
      return this.stand(n, w, inv, h.point, head);
    }
    c.pos.copy(h.point); N.lerp(h.normal, 0.5).normalize();
    this.cling(n, w, inv, dt);
  }

  // Off a surface: it falls, comes upright, and lands on what is below it.
  fallTick(n, dt, w, inv, head, sc) {
    const f = n.fl, H = n.holder, at = H.getWorldPosition(new THREE.Vector3());
    f.t += dt; f.v.y -= 9.8 * sc * dt;
    const step = f.v.clone().multiplyScalar(dt), side = new THREE.Vector3(step.x, 0, step.z), sl = side.length();
    if (sl > 1e-6 && this.h.cast(at.clone().setY(at.y + 0.25 * sc), side, sl + 0.35 * sc)) { f.v.x = f.v.z = 0; step.x = step.z = 0; }
    if (step.y < 0) {
      const g = this.h.cast(at.clone().add(new THREE.Vector3(step.x, 0.3 * sc, step.z)), new THREE.Vector3(0, -1, 0), 0.32 * sc - step.y);
      if (g) { this.h.report('npc_climb', `${n.def.id}: down${n.dead ? ', dead' : ''}`); return this.stand(n, w, inv, g.point, head); }
    }
    if (f.t > 8) return this.stand(n, w, inv, n.from.clone().applyMatrix4(w.matrixWorld), head);   // nothing under it: back where it came in
    const me = head.clone().applyMatrix4(inv), p = at.add(step).applyMatrix4(inv);
    H.position.copy(p);
    H.quaternion.slerp(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.atan2(me.x - p.x, me.z - p.z), 0)), 1 - Math.exp(-8 * dt));
  }


  // An attack's on_hit (bnb-npc/1, #3910 10582): poison {dps, duration_s} that goes on hurting him, slow {factor,
  // duration_s} that holds his pace down. A second of the same takes the longer and the stronger, never stacks.
  onHit(o, n) {
    if (!o || typeof o !== 'object') return;
    const t = this.clock, fx = (this.onMe ||= {});
    if (o.poison) { const dps = Math.max(0, Math.min(50, num(o.poison.dps, 0))), until = t + Math.max(0, Math.min(30, num(o.poison.duration_s, 0))); if (dps > 0) fx.poison = { dps: Math.max(dps, fx.poison?.until > t ? fx.poison.dps : 0), until: Math.max(until, fx.poison?.until || 0), by: n }; }
    if (o.slow) { const f = Math.max(0.1, Math.min(1, num(o.slow.factor, 1))), until = t + Math.max(0, Math.min(30, num(o.slow.duration_s, 0))); if (f < 1) fx.slow = { factor: Math.min(f, fx.slow?.until > t ? fx.slow.factor : 1), until: Math.max(until, fx.slow?.until || 0) }; }
    this.h.report?.('npc', `on hit: ${Object.keys(o).join(', ')}`);
  }
  // His pace now (1, or less while slowed).
  paceNow() { const s = this.onMe?.slow; return s && s.until > this.clock ? s.factor : 1; }
  onMeTick(dt) {
    const p = this.onMe?.poison;
    if (p && p.until > this.clock) this.hurt(p.dps * dt, null);
    else if (p) this.onMe.poison = null;
    if (this.onMe?.slow && this.onMe.slow.until <= this.clock) this.onMe.slow = null;
  }
  hurt(damage, n) {
    // It went for a friend (a shared game): the friend's page takes the hit.
    if (n?.target && n.target !== 'me') { this.h.hurtFriend?.(n.target, damage, n); return; }
    if (this.health <= 0) return;
    // A shield he holds takes the hit, all of it or part (a riot shield lets some of a bullet through).
    if (n) { const keep = this.h.block?.(n, damage) ?? 1; damage *= keep; if (damage <= 0) return; }
    this.health = Math.max(0, this.health - damage);
    this.h.hurt?.(damage, n);
    if (this.health <= 0) {
      this.h.report('npc', 'down');
      const a = this.attack;
      this.clear();
      this.h.down?.();
      if (a) { a.made = a.dead = 0; a.wave = 1; a.next = 5; }
      this.health = OWNER_HEALTH; this.onMe = null;
    }
  }

  view() {
    return { live: this.live.map((n) => ({ id: n.def.id, loadout: n.loadout || undefined, state: n.state, clip: n.actName, climbed: n.climbed || 0, leapt: n.leapt || 0, jumps: n.jumps || 0, sees: !!n.seen, flees: n.flees || 0, ride: n.ride?.role || null, rideShots: n.rideShots || 0, rideHits: n.rideHits || 0, via: n.via?.length ?? null, planning: !!n.plan, noWay: !!n.noWay, stalled: !!n.stalled, drops: n.drops || 0, tops: n.tops || 0, on: n.cl?.on ?? null, up: new THREE.Vector3(0, 1, 0).applyQuaternion(n.holder.quaternion).toArray().map((v) => +v.toFixed(2)), swings: n.swings || 0, attacks: n.attacks || 0, clipT: +(n.act?.time || 0).toFixed(2), dur: +(n.act?.getClip().duration || 0).toFixed(2), stuck: +(n.stuck || 0).toFixed(2), cool: +(n.cool || 0).toFixed(2), hp: +n.hp.toFixed(2), dead: !!n.dead, at: n.holder.position.toArray().map((x) => +x.toFixed(2)), from: n.from.toArray().map((x) => +x.toFixed(2)), lift: +n.body.position.y.toFixed(2), boxes: n.hit.map((b) => { const v = b.o.getWorldPosition(new THREE.Vector3()); if (b.up) v.y += b.up; return v.toArray(); }) })), health: this.health, kills: this.kills, attack: this.attack ? { wave: this.attack.wave, made: this.attack.made } : null };
  }
}
