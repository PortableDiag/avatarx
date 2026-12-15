// A prop's string that swings and a prop a shot breaks (a balloon, BnB #4784 659: "its string is clearly static and
// not string-like, needs to be flexible"; "balloon doesn't pop when shot").
//
// spring: {chain: [joint names, root first], stiffness, drag, gravity: [x, y, z], radius}: the chain's root follows the
// prop, each joint after it swings as a point on a string (the springBone way: its last place carried on less drag,
// pulled back to its rest direction by stiffness, pushed by gravity, kept at its length). gravity is in the world's
// frame: up for a helium balloon, whichever way the hand holding it turns.
//
// hit: {hp, on_break: {hide, effect, sound, drop}}: a shot that meets the prop's shown meshes takes hp; at 0 it breaks:
// the hidden nodes go, the drop node falls and fades, and the page plays the effect. It is whole again the next time
// it is shown.
import * as THREE from 'three';

const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();

const FALL = new THREE.Vector3(0, -3, 0);

export class Spring {
  constructor(root, def) {
    this.def = def;
    this.joints = [];
    const bones = def.chain.map((n) => root.getObjectByName(n)).filter(Boolean);
    for (let i = 0; i < bones.length - 1; i++) {
      const bone = bones[i], child = bones[i + 1];
      // The child as the bone holds it: its rest direction and length in the bone's own frame.
      const axis = child.position.clone();
      const len = axis.length();
      if (len < 1e-6 || child.parent !== bone) continue;
      this.joints.push({ bone, child, axis: axis.normalize(), len, q0: bone.quaternion.clone(), tail: null, prev: null });
    }
    this.gravity = new THREE.Vector3(...(def.gravity || [0, -1, 0]));
  }

  get ok() { return this.joints.length > 0; }

  // Back to the rest pose, its points where the rest pose puts them (shown again, or moved far at once).
  reset() {
    for (const j of this.joints) {
      j.bone.quaternion.copy(j.q0);
      j.bone.updateMatrixWorld(true);
      j.tail = j.child.getWorldPosition(new THREE.Vector3());
      j.prev = j.tail.clone();
    }
  }

  // limp: what held it up is gone (a popped balloon): no pull back to the rest pose, and it falls.
  step(dt, limp = false) {
    if (!this.ok) return;
    dt = Math.min(Math.max(dt, 0), 1 / 20);
    if (!this.joints[0].tail) this.reset();
    // Carried off at once (a walk's room move, a teleport): no whip across the room.
    const head0 = this.joints[0].bone.getWorldPosition(_a);
    if (head0.distanceTo(this.joints[0].tail) > this.joints[0].len * 4 + 0.5) this.reset();
    const stiff = limp ? 0 : (this.def.stiffness ?? 0.5), drag = this.def.drag ?? 0.4, gravity = limp ? FALL : this.gravity;
    for (const j of this.joints) {
      j.bone.quaternion.copy(j.q0);
      j.bone.updateMatrixWorld(true);
      const head = j.bone.getWorldPosition(_a);
      const scale = j.bone.getWorldScale(_c).x || 1, len = j.len * scale;
      // Its rest direction in the world, from the bone's rest turn.
      const restDir = _b.copy(j.axis).applyQuaternion(j.bone.getWorldQuaternion(_q)).normalize();
      const next = j.tail.clone()
        .addScaledVector(_c.copy(j.tail).sub(j.prev), 1 - drag)
        .addScaledVector(restDir, stiff * dt)
        .addScaledVector(gravity, dt);
      next.sub(head).setLength(len).add(head);
      j.prev.copy(j.tail); j.tail.copy(next);
      // Turn the bone so its child lies on that point.
      const want = next.clone().sub(head).applyQuaternion(_q.invert()).normalize();
      _q2.setFromUnitVectors(j.axis, want);
      j.bone.quaternion.copy(j.q0).multiply(_q2);
      j.bone.updateMatrixWorld(true);
    }
  }
}

// The prop's nodes a name in on_break names (a trailing * matches every name it starts).
function named(root, names) {
  const out = [];
  root.traverse((o) => {
    const n = o.name || '';
    if ((names || []).some((w) => (w.endsWith('*') ? n.startsWith(w.slice(0, -1)) : n === w))) out.push(o);
  });
  return out;
}

export class Breakable {
  constructor(root, def) {
    this.root = root;
    this.def = def;
    this.hp = Number(def.hp) > 0 ? Number(def.hp) : 1;
    this.broken = false;
    this.fallen = null;
    this.hidden = [];
  }

  // The nearest of its shown meshes a ray meets, within far: the point, or null.
  hitBy(ray) {
    if (this.broken) return null;
    const meshes = [];
    this.root.traverse((o) => { if (o.isMesh && o.visible) meshes.push(o); });
    let shown = true;
    for (let x = this.root; x; x = x.parent) if (!x.visible) { shown = false; break; }
    if (!shown || !meshes.length) return null;
    return ray.intersectObjects(meshes, false)[0] || null;
  }

  // A round of `damage` hp: true when this one broke it.
  take(damage, scene) {
    if (this.broken) return false;
    this.hp -= damage;
    if (this.hp > 0) return false;
    this.broken = true;
    const b = this.def.on_break || {};
    this.hidden = named(this.root, b.hide).filter((o) => o.visible);
    for (const o of this.hidden) o.visible = false;
    // The drop node falls from where it was, in the world, and fades.
    const drop = b.drop ? this.root.getObjectByName(b.drop) : null;
    if (drop && scene) {
      const was = { parent: drop.parent, position: drop.position.clone(), quaternion: drop.quaternion.clone(), scale: drop.scale.clone() };
      // A skinned string stays on its own bones; its copy is a still mesh in the world.
      const copy = drop.isSkinnedMesh ? null : drop;
      if (copy) {
        scene.attach(copy);
        const mats = [];
        copy.traverse((o) => { if (o.isMesh) o.material = [].concat(o.material).map((m) => { const c = m.clone(); c.transparent = true; mats.push(c); return c; }).at(0); });
        this.fallen = { node: copy, was, v: new THREE.Vector3(0, 0.2, 0), t: 0, mats };
      } else {
        // The string on its own bones: it goes limp and hangs from the hand (its spring's pull turned to falling).
        this.limp = true;
      }
    }
    return true;
  }

  step(dt) {
    const f = this.fallen;
    if (!f) return;
    f.t += dt;
    f.v.y -= 9.8 * dt * 0.35;   // a ribbon falls slowly, drifting
    f.node.position.addScaledVector(f.v, dt);
    const o = Math.max(0, 1 - f.t / 3);
    for (const m of f.mats) m.opacity = o;
    if (o === 0) { f.node.visible = false; f.node.removeFromParent(); this.fallen.gone = true; }
  }

  // Whole again (shown anew).
  restore() {
    if (!this.broken) return;
    for (const o of this.hidden) o.visible = true;
    const f = this.fallen;
    if (f) {
      f.was.parent.add(f.node);
      f.node.position.copy(f.was.position); f.node.quaternion.copy(f.was.quaternion); f.node.scale.copy(f.was.scale);
      f.node.visible = true;
      for (const m of f.mats) m.opacity = 1;
    }
    this.hidden = []; this.fallen = null; this.broken = false; this.limp = false;
    this.hp = Number(this.def.hp) > 0 ? Number(this.def.hp) : 1;
  }
}

// A pop: a short burst of noise falling away fast, made here (no file needed).
let popCtx = null;
export function popSound(volume = 0.6) {
  try {
    popCtx ||= new AudioContext();
    const ctx = popCtx, len = Math.floor(ctx.sampleRate * 0.12), buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 6);
    const src = ctx.createBufferSource(), g = ctx.createGain(), hp = ctx.createBiquadFilter();
    hp.type = 'highpass'; hp.frequency.value = 600;
    g.gain.value = volume;
    src.buffer = buf; src.connect(hp).connect(g).connect(ctx.destination); src.start();
  } catch { /* no sound then */ }
}
