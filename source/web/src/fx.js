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
    this.layer.add(mesh);
    this.shots.push({ mesh, v: dir.multiplyScalar(SPEED), life: LIFE, from: obj });
    this.flash(at, 0.035, 0xfff0b0);
    this.fired++;
    return true;
  }

  flash(at, size, color) {
    const mesh = new THREE.Mesh(this.flashGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, toneMapped: false, depthWrite: false }));
    mesh.position.copy(at); mesh.scale.setScalar(size * 0.4); mesh.userData.fx = true; mesh.userData.size = size;
    this.layer.add(mesh);
    this.flashes.push({ mesh, t: 0 });
  }

  // What a ray from here meets first, leaving out the thing it came from, the fx and anything hidden or headset-only.
  cast(from, dir, far, skip) {
    this.ray.set(from, dir); this.ray.far = far;
    this.ray.layers.enableAll();
    const targets = this.h.targets().filter(Boolean);
    for (const h of this.ray.intersectObjects(targets, true)) {
      let o = h.object, ok = true;
      for (let p = o; p; p = p.parent) { if (p === skip || p.userData?.fx || p.userData?.ui) { ok = false; break; } }
      if (ok && shown(o, this.h.scene)) return h;
    }
    return null;
  }

  update(dt) {
    const scene = this.h.scene;
    for (const s of this.shots) {
      const from = s.mesh.position.clone();
      s.v.y -= GRAVITY * dt;
      const step = s.v.clone().multiplyScalar(dt);
      const len = step.length();
      const hit = len > 0 ? this.cast(from, step.clone().normalize(), len, s.from) : null;
      s.life -= dt;
      if (hit) {
        this.flash(hit.point, 0.09, 0xffb347);
        this.hits++;
        this.lastHit = { at: hit.point.toArray().map((v) => +v.toFixed(3)), on: hit.object.name || hit.object.parent?.name || '' };
        s.life = 0;
      } else {
        s.mesh.position.add(step);
        s.mesh.lookAt(s.mesh.position.clone().add(s.v));
      }
    }
    for (const s of this.shots) if (s.life <= 0) this.layer.remove(s.mesh);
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
      fired: this.fired, hits: this.hits, flying: this.shots.length, lastHit: this.lastHit || null,
      beams: [...this.emitters.values()].filter((b) => b.beam.visible).map((b) => ({ len: +b.len.toFixed(3), hit: b.hit })),
    };
  }
}
