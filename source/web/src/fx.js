// Shots and beams from things held (#4784 305): a pistol fires a projectile out of its muzzle node, a laser pointer
// draws a beam out of its emitter node. Either hand holds them, the owner's or the agent's. A node aims down its own
// -Z unless its glTF extras say otherwise (aim: "+z", "-x", ...). Nodes by name: muzzle (pistol), emitter (laser).
import * as THREE from 'three';

const SPEED = 28, GRAVITY = 1.2, LIFE = 2.5, FAR = 30, FLASH = 0.35;
const MUZZLE = /(^|[_\-.\s])muzzle|^barrel[_\-]?(tip|end)$/i;
const EMITTER = /(^|[_\-.\s])emitter|^laser[_\-]?(tip|out|dot)$|^beam[_\-]?(out|start)?$/i;
const AXES = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] };

export function findNode(obj, re) {
  let hit = null;
  obj?.traverse((o) => { if (!hit && re.test(o.name || '')) hit = o; });
  return hit;
}
export const muzzleOf = (obj) => findNode(obj, MUZZLE);
export const emitterOf = (obj) => findNode(obj, EMITTER);

// A node's aim in the world: its own axis (extras aim, else -Z) turned by its world rotation.
// With no extras aim, the node's own axis that points most nearly from the thing's middle out through the node (a
// muzzle is at the barrel's end): the store's props face +Z, the page's toys -Z, and either works (#2119 770).
export function aimOf(node, root = null) {
  const q = node.getWorldQuaternion(new THREE.Quaternion());
  const said = AXES[String(node.userData?.aim || '').toLowerCase()];
  if (said) return new THREE.Vector3(...said).applyQuaternion(q).normalize();
  if (root) {
    const box = new THREE.Box3().setFromObject(root);
    const out = box.isEmpty() ? new THREE.Vector3() : node.getWorldPosition(new THREE.Vector3()).sub(box.getCenter(new THREE.Vector3()));
    if (out.length() > 0.02) {
      out.normalize();
      let best = null, dot = -2;
      for (const v of Object.values(AXES)) { const d = new THREE.Vector3(...v).applyQuaternion(q).dot(out); if (d > dot) { dot = d; best = v; } }
      if (dot > 0.5) return new THREE.Vector3(...best).applyQuaternion(q).normalize();
    }
  }
  return new THREE.Vector3(0, 0, -1).applyQuaternion(q).normalize();
}

// Bones by their usual names and how thick the body is round them (m).
const BONES = [[/head$/i, 0.12], [/neck/i, 0.07], [/upperchest|chest$/i, 0.16], [/spine$/i, 0.15], [/hips$/i, 0.16],
  [/upperarm/i, 0.06], [/lowerarm|forearm/i, 0.05], [/hand$/i, 0.06], [/upperleg|thigh/i, 0.09], [/lowerleg|calf|shin/i, 0.07], [/foot$/i, 0.07]];
const _c = new THREE.Vector3(), _p = new THREE.Vector3();
function boneHit(ray, body, far) {
  let best = null;
  body.traverse((o) => {
    if (!o.isBone) return;
    const r = BONES.find(([re]) => re.test(o.name))?.[1];
    if (!r) return;
    o.getWorldPosition(_c);
    // The sphere round the bone's middle (to its first child), or round its head end.
    const kid = o.children.find((k) => k.isBone);
    if (kid && r < 0.1) _c.add(kid.getWorldPosition(_p)).multiplyScalar(0.5);
    const at = ray.intersectSphere(new THREE.Sphere(_c.clone(), r), _p);
    if (!at) return;
    const d = at.distanceTo(ray.origin);
    if (d < far && (!best || d < best.distance)) best = { distance: d, point: at.clone(), object: o, face: null, faceIndex: null };
  });
  return best;
}

// Shown: every parent visible up to the scene.
function shown(o, scene) {
  for (let p = o; p; p = p.parent) { if (!p.visible) return false; if (p === scene) return true; }
  return false;
}

export class Fx {
  // h: { scene, targets() -> objects shots and beams can land on }
  constructor(h) {
    this.h = h;
    this.layer = new THREE.Group();
    this.layer.name = 'avatarx-fx';
    this.layer.userData.fx = true;
    h.scene.add(this.layer);
    this.shots = [];      // { mesh, v, life, from }
    this.flashes = [];    // { mesh, t }
    this.emitters = new Map();  // emitter node -> { beam, dot, from }
    this.ray = new THREE.Raycaster();
    this.fired = 0; this.hits = 0;
    this.shotGeo = new THREE.SphereGeometry(0.012, 10, 8);
    this.shotMat = new THREE.MeshBasicMaterial({ color: 0xffd166, toneMapped: false });
    this.trailGeo = new THREE.CylinderGeometry(0.0015, 0.006, 1, 6, 1, true).translate(0, 0.5, 0).rotateX(-Math.PI / 2);  // behind the shot
    this.trailMat = new THREE.MeshBasicMaterial({ color: 0xffa94d, transparent: true, opacity: 0.6, toneMapped: false, depthWrite: false });
    this.flashGeo = new THREE.SphereGeometry(1, 12, 10);
  }

  // Things with an emitter or a muzzle come in here when they are made or loaded; a gone one drops out by itself.
  watch(obj) {
    const e = emitterOf(obj);
    if (e && !this.emitters.has(e)) {
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.0018, 0.0018, 1, 6, 1, true).translate(0, 0.5, 0).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0xff2a2a, transparent: true, opacity: 0.75, toneMapped: false, depthWrite: false }));
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.007, 10, 8), new THREE.MeshBasicMaterial({ color: 0xff3030, toneMapped: false }));
      beam.userData.fx = dot.userData.fx = true;
      beam.visible = dot.visible = false;
      this.layer.add(beam, dot);
      this.emitters.set(e, { beam, dot, from: obj, len: 0, hit: null });
    }
    return { muzzle: muzzleOf(obj), emitter: e };
  }

  // The trigger on a laser: off, on.
  toggle(obj) {
    const e = emitterOf(obj);
    if (!e) return false;
    this.watch(obj);
    e.userData.beamOff = !e.userData.beamOff;
    return true;
  }

  // One shot out of this thing's muzzle. False when it has none.
  fire(obj) {
    const m = muzzleOf(obj);
    if (!m) return false;
    const at = m.getWorldPosition(new THREE.Vector3());
    const dir = aimOf(m, obj);
    const mesh = new THREE.Mesh(this.shotGeo, this.shotMat);
    const trail = new THREE.Mesh(this.trailGeo, this.trailMat);
    trail.scale.set(1, 1, 0.25);
    mesh.add(trail);
    mesh.position.copy(at);
    mesh.lookAt(at.clone().add(dir));
    mesh.userData.fx = true;
    // A store weapon (an item) has its own tracer, flash and casing to come (Weapons v2, BnB #3910 8547): until its
    // definition carries them, no blaster round; the shot still travels and hits, unseen, and the muzzle still flashes.
    if (this.h.isItem?.(obj)) mesh.visible = false;
    this.layer.add(mesh);
    this.shots.push({ mesh, v: dir.multiplyScalar(SPEED), life: LIFE, from: obj });
    this.flash(at, 0.035, 0xfff0b0);
    this.fired++;
    return true;
  }

  // A shot no one sees (Weapons v2 draws its own tracer): it travels and hits as a shot does, then onHit(hit, dir).
  // look: { color, kind: 'plasma' | 'tracer', size }: a round that is seen (a vehicle's gun: the saucer's plasma round and
  // the turrets' tracers were flown unseen, the owner 2026-12-21: "the gun projectile/beam is not visible so i only see
  // explosions"). Additive glow only, no light of its own (a light per round changes the light count every shot and
  // has every material rebuilt).
  launch(obj, at, dir, { speed = SPEED, life = LIFE, gravity = GRAVITY, onHit = null, look = null } = {}) {
    const mesh = new THREE.Object3D();
    if (look) {
      const col = new THREE.Color(look.color ?? 0x7fe7ff), k = look.size ?? 1;
      const glow = (c, o) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
      if (look.kind === 'plasma') {
        const core = new THREE.Mesh(this.flashGeo, glow(new THREE.Color(0xffffff).lerp(col, 0.25), 1)); core.scale.set(0.07 * k, 0.07 * k, 0.32 * k);
        const halo = new THREE.Mesh(this.flashGeo, glow(col, 0.55)); halo.scale.set(0.2 * k, 0.2 * k, 0.55 * k);
        const tail = new THREE.Mesh(this.flashGeo, glow(col, 0.3)); tail.scale.set(0.12 * k, 0.12 * k, 1.4 * k); tail.position.z = -0.7 * k;
        for (const m of [core, halo, tail]) { m.userData.fx = true; mesh.add(m); }
      } else {
        const streak = new THREE.Mesh(this.flashGeo, glow(col, 0.9)); streak.scale.set(0.025 * k, 0.025 * k, Math.min(2.5, speed * 0.012) * k); streak.position.z = -streak.scale.z * 0.5;
        streak.userData.fx = true; mesh.add(streak);
      }
      this.seenRounds = (this.seenRounds || 0) + 1;
    }
    mesh.position.copy(at);
    if (look) mesh.lookAt(at.clone().add(dir));
    mesh.userData.fx = true;
    this.layer.add(mesh);
    const s = { mesh, v: dir.clone().multiplyScalar(speed), life, from: obj, gravity, onHit };
    this.shots.push(s);
    return s;
  }

  flash(at, size, color) {
    const mesh = new THREE.Mesh(this.flashGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, toneMapped: false, depthWrite: false }));
    mesh.position.copy(at); mesh.scale.setScalar(size * 0.4); mesh.userData.fx = true; mesh.userData.size = size;
    this.layer.add(mesh);
    this.flashes.push({ mesh, t: 0 });
  }

  // What a ray from here meets first, leaving out the thing it came from, the fx and anything hidden or headset-only.
  // A skinned body is met on spheres round its bones, never triangle by triangle: that cost 45 ms a frame for one
  // agent, and the beam trailed the hand at a few frames a second (#4784 326). Rooms and things stay exact.
  // What can be met, gathered once and kept a tenth of a second (#4784 993, the owner: "It's just lag in general":
  // every tracer in flight cast each frame, and each cast walked the whole room, 2,300 meshes in Inner City Block;
  // two turrets firing made that 20 and more walks a frame, fx-game up to 54 ms). A thing added or hidden in that
  // tenth is met from the next; hidden ones are still left out below, one by one.
  targetsNow() {
    const now = performance.now();
    if (this.tc && now - this.tc.t < 100) return this.tc;
    const meshes = [], bodies = [], seen = new Set();
    for (const t of this.h.targets()) {
      if (!t || seen.has(t)) continue;
      seen.add(t);
      t.traverse((o) => {
        if (o.isSkinnedMesh) { if (!bodies.includes(t)) bodies.push(t); return; }
        if (o.isMesh || o.isPoints || o.isLine) meshes.push(o);
      });
    }
    // Each one's own sphere (its geometry's), so a cast tries only those its segment passes near (a tracer's step is
    // a few metres; most of a room is nowhere near it). Put in the world at each cast, by its matrix then: a car going
    // 30 m/s moves 3 m in the tenth of a second the list is kept (the destruct test's dropped truck went unhit).
    const sph = new Float32Array(meshes.length * 4);
    meshes.forEach((o, i) => {
      const g = o.geometry; if (!g) { sph[i * 4 + 3] = Infinity; return; }
      if (!g.boundingSphere) g.computeBoundingSphere();
      if (!g.boundingSphere || o.isInstancedMesh || o.isPoints || o.isLine || !Number.isFinite(g.boundingSphere.radius)) { sph[i * 4 + 3] = Infinity; return; }
      const c = g.boundingSphere.center; sph[i * 4] = c.x; sph[i * 4 + 1] = c.y; sph[i * 4 + 2] = c.z; sph[i * 4 + 3] = g.boundingSphere.radius;
    });
    return (this.tc = { t: now, meshes, bodies, sph });
  }

  near(meshes, sph, from, dir, far) {
    const out = [], fx = from.x, fy = from.y, fz = from.z, dx = dir.x, dy = dir.y, dz = dir.z;
    for (let i = 0; i < meshes.length; i++) {
      const r0 = sph[i * 4 + 3];
      if (r0 === Infinity) { out.push(meshes[i]); continue; }
      const e = meshes[i].matrixWorld.elements, lx = sph[i * 4], ly = sph[i * 4 + 1], lz = sph[i * 4 + 2];
      const sc = Math.sqrt(Math.max(e[0] * e[0] + e[1] * e[1] + e[2] * e[2], e[4] * e[4] + e[5] * e[5] + e[6] * e[6], e[8] * e[8] + e[9] * e[9] + e[10] * e[10]));
      const r = r0 * sc;
      const cx = e[0] * lx + e[4] * ly + e[8] * lz + e[12] - fx, cy = e[1] * lx + e[5] * ly + e[9] * lz + e[13] - fy, cz = e[2] * lx + e[6] * ly + e[10] * lz + e[14] - fz;
      let t = cx * dx + cy * dy + cz * dz; t = t < 0 ? 0 : t > far ? far : t;
      const ex = cx - dx * t, ey = cy - dy * t, ez = cz - dz * t;
      if (ex * ex + ey * ey + ez * ez <= r * r) out.push(meshes[i]);
    }
    return out;
  }

  cast(from, dir, far, skip) {
    this.ray.set(from, dir); this.ray.far = far;
    this.ray.layers.enableAll();
    const tc = this.targetsNow(), bodies = tc.bodies, meshes = this.near(tc.meshes, tc.sph, from, this.ray.ray.direction, far);
    let best = null;
    for (const h of this.ray.intersectObjects(meshes, false)) {
      let o = h.object, ok = true;
      for (let p = o; p; p = p.parent) { if (p === skip || p.userData?.fx || p.userData?.ui) { ok = false; break; } }
      if (ok && shown(o, this.h.scene)) { best = h; break; }
    }
    // The body that holds the gun is never its own target (the owner, 2026-12-24, the agent firing from his jeep: "some
    // of its bullets were frozen in the air ... they stayed with the vehicle at various ranges from its gun": its rounds
    // met the spheres round its own arms, and the marks went with it).
    let holder = null; for (let p = skip; p; p = p.parent) if (bodies.includes(p)) { holder = p; break; }
    for (const b of bodies) {
      if (b === skip || b === holder || !shown(b, this.h.scene)) continue;
      const h = boneHit(this.ray.ray, b, best ? best.distance : far);
      if (h) best = h;
    }
    return best;
  }

  update(dt) {
    const scene = this.h.scene;
    for (const s of this.shots) {
      const from = s.mesh.position.clone();
      s.v.y -= (s.gravity ?? GRAVITY) * dt;
      const step = s.v.clone().multiplyScalar(dt);
      const len = step.length();
      const hit = len > 0 ? this.cast(from, step.clone().normalize(), len, s.from) : null;
      s.life -= dt;
      if (hit && s.onHit) {
        this.hits++;
        this.lastHit = { at: hit.point.toArray().map((v) => +v.toFixed(3)), on: hit.object.name || hit.object.parent?.name || '' };
        s.mesh.position.copy(hit.point);
        s.onHit(hit, step.clone().normalize());
        s.life = 0;
      } else if (hit) {
        this.flash(hit.point, 0.09, 0xffb347);
        this.hits++;
        this.lastHit = { at: hit.point.toArray().map((v) => +v.toFixed(3)), on: hit.object.name || hit.object.parent?.name || '' };
        s.life = 0;
      } else {
        s.mesh.position.add(step);
        s.mesh.lookAt(s.mesh.position.clone().add(s.v));
      }
    }
    for (const s of this.shots) if (s.life <= 0) { this.layer.remove(s.mesh); s.mesh.traverse((m) => m.material?.dispose?.()); }
    this.shots = this.shots.filter((s) => s.life > 0);
    for (const f of this.flashes) {
      f.t += dt;
      const k = Math.min(1, f.t / FLASH);
      f.mesh.scale.setScalar(f.mesh.userData.size * (0.4 + 0.6 * k));
      f.mesh.material.opacity = 0.9 * (1 - k);
      if (k >= 1) { this.layer.remove(f.mesh); f.mesh.material.dispose(); }
    }
    this.flashes = this.flashes.filter((f) => f.t < FLASH);
    for (const [e, b] of this.emitters) {
      if (!shown(b.from, scene) && !b.from.parent) {  // gone for good
        this.layer.remove(b.beam, b.dot); b.beam.geometry.dispose(); b.beam.material.dispose(); b.dot.geometry.dispose(); b.dot.material.dispose();
        this.emitters.delete(e); continue;
      }
      const on = shown(e, scene) && !e.userData.beamOff;
      b.beam.visible = b.dot.visible = false;
      b.hit = null; b.hitFull = null;
      if (!on) continue;
      const at = e.getWorldPosition(new THREE.Vector3());
      const dir = aimOf(e, b.from);
      const hit = this.cast(at, dir, FAR, b.from);
      const len = hit ? hit.distance : FAR;
      b.beam.position.copy(at);
      b.beam.lookAt(at.clone().sub(dir));  // the beam's length runs down its -Z
      b.beam.scale.set(1, 1, len);
      b.beam.visible = true;
      b.len = len;
      if (hit) { b.dot.position.copy(hit.point).addScaledVector(dir, -0.003); b.dot.visible = true; b.hit = hit.object.name || hit.object.parent?.name || ''; b.hitFull = hit; }
    }
  }

  snapshot() {
    return {
      fired: this.fired, hits: this.hits, flying: this.shots.length, seenRounds: this.seenRounds || 0, lastHit: this.lastHit || null,
      beams: [...this.emitters.values()].filter((b) => b.beam.visible).map((b) => ({ len: +b.len.toFixed(3), hit: b.hit })),
    };
  }
}
