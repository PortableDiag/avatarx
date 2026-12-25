// Your hands in VR on a room's things (set.json grabbables): the grip button takes the nearest one within reach of
// the hand, else the one the controller points at within 4 m (it flies to the hand); one the agent holds comes out of
// its hand. Let go and it flies with the hand's speed under gravity, bounces off the room's own surfaces and settles;
// one whose set says home goes back to its place a while after it lands. Let go gently by the agent and it takes it.
import * as THREE from 'three';
import { muzzleOf, emitterOf, aimOf } from './fx.js';

// REACH: the hand on the thing, not passing near it (#4784 183); SET: a slow let-go this far above a top sets it there.
const REACH = 0.12, POINT = 4, SET = 0.4, SLOW = 0.9, AGAIN = 0.4, G = 9.8, HOME_AFTER = 6, PASS = 0.55, CATCH = 0.5;
// How a loose thing flies, by what it is: a ball bounces, a balloon floats up.
function kindOf(label) {
  const l = String(label || '').toLowerCase();
  if (/balloon/.test(l)) return { bounce: 0.5, gravity: -0.25, drag: 1.6, ball: false };
  if (/ball/.test(l)) return { bounce: 0.72, gravity: 1, drag: 0.05, ball: true };
  // A camera's print with no free hand to take it hangs in the air where it came out, to be taken (#4784 202).
  if (/^photo$/.test(l)) return { bounce: 0.2, gravity: 0, drag: 8, ball: false };
  return { bounce: 0.35, gravity: 1, drag: 0.05, ball: false };
}

// A thing with no placement of its own, held as gripped (#4784 329: it sat at its built angle, "perpendicular to
// the hand"): the forearm-to-hand line is the fingers' way; a gun or a pointer lies along it, its top to the thumb;
// anything else lies across the palm through the fist (its long side along the thumb's way), in the palm's middle.
function gripInHand(bone, holder, node, side) {
  const wp = (o) => o.getWorldPosition(new THREE.Vector3());
  const at = wp(bone);
  const fingers = bone.parent ? at.clone().sub(wp(bone.parent)).normalize() : new THREE.Vector3(1, 0, 0);
  const thumbBone = bone.children.find((k) => /thumb/i.test(k.name));
  let thumb = thumbBone ? wp(thumbBone).sub(at) : new THREE.Vector3(0, 1, 0);
  thumb.addScaledVector(fingers, -thumb.dot(fingers)).normalize();
  if (thumb.lengthSq() < 1e-6) thumb.set(0, 1, 0);
  const palm = new THREE.Vector3().crossVectors(fingers, thumb).normalize();
  // The thing's own axes, in its own space: its aim (a muzzle or emitter) or its longest side.
  node.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(node);
  const size = box.getSize(new THREE.Vector3());
  const aimer = muzzleOf(node) || emitterOf(node);
  const q0 = node.getWorldQuaternion(new THREE.Quaternion()), inv = q0.clone().invert();
  let want;
  if (aimer) {
    const aim = aimOf(aimer, node).applyQuaternion(inv);      // in the thing's space
    const up = new THREE.Vector3(0, 1, 0);
    up.addScaledVector(aim, -up.dot(aim)).normalize();
    // Its (aim, up) to the hand's (fingers, thumb).
    const from = new THREE.Matrix4().makeBasis(aim, up, new THREE.Vector3().crossVectors(aim, up));
    const to = new THREE.Matrix4().makeBasis(fingers, thumb, new THREE.Vector3().crossVectors(fingers, thumb));
    want = new THREE.Quaternion().setFromRotationMatrix(to.multiply(from.invert()));
  } else {
    const long = size.x >= size.y && size.x >= size.z ? new THREE.Vector3(1, 0, 0) : size.y >= size.z ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
    want = new THREE.Quaternion().setFromUnitVectors(long.applyQuaternion(q0).applyQuaternion(inv).normalize(), thumb);
  }
  // The palm's middle: a little toward the fingers and off the palm side.
  const mid = at.clone().addScaledVector(fingers, 0.07).addScaledVector(palm, side === 'left' ? 0.03 : -0.03);
  const P = new THREE.Matrix4().compose(mid, want, new THREE.Vector3(1, 1, 1));
  const local = holder.parent.matrixWorld.clone().invert().multiply(P);
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
  local.decompose(p, q, sc);
  holder.position.copy(p); holder.quaternion.copy(q);
  // Its middle into the palm, not its origin.
  holder.updateMatrixWorld(true);
  const c = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3());
  holder.position.add(holder.parent.worldToLocal(mid.clone()).sub(holder.parent.worldToLocal(c)));
}

// A thing with a rear lens camera in it (a camera phone): the turn from its own frame to one where the lens looks down
// -Z and its long side runs up +Y, the screen facing +Z. Null when it has no lens.
function lensFrame(obj) {
  let lens = null, front = null;
  obj.traverse((o) => { if (!o.isCamera) return; if (/front/i.test(`${o.name} ${o.parent?.name || ''}`)) front ||= o; else lens ||= o; });
  lens ||= front;
  if (!lens) return null;
  obj.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
  const toObj = new THREE.Quaternion().setFromRotationMatrix(inv).multiply(lens.getWorldQuaternion(new THREE.Quaternion()));
  const f = new THREE.Vector3(0, 0, -1).applyQuaternion(toObj).normalize();
  if (lens === front) f.negate();
  // The long side: the longest of the box's axes across the lens's look, pointing toward the lens (it sits high).
  const box = new THREE.Box3();
  obj.traverse((o) => { if (o.isMesh && o.geometry) { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); box.union(o.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld))); } });
  const size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
  const lensAt = lens.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv);
  let u = null, best = -1;
  for (const [k, v] of [['x', new THREE.Vector3(1, 0, 0)], ['y', new THREE.Vector3(0, 1, 0)], ['z', new THREE.Vector3(0, 0, 1)]]) {
    if (Math.abs(v.dot(f)) > 0.7) continue;
    if (size[k] > best) { best = size[k]; u = v; }
  }
  if (!u) return null;
  if (lensAt.clone().sub(mid).dot(u) < 0) u.negate();
  u.addScaledVector(f, -u.dot(f)).normalize();
  const src = new THREE.Matrix4().makeBasis(f.clone().cross(u), u, f.clone().negate());   // (side, up, back) in the phone's frame
  return new THREE.Quaternion().setFromRotationMatrix(src).invert();                      // phone frame -> (side, up, back) = (X, Y, Z)
}

// A shield in the controller's grip, held as a riot shield is (the store's own placement: its width along the
// forearm, upright, its face out from the back of the hand): the grip's -Z runs along the forearm, +Y up, and the
// back of the hand is -X on the left hand, +X on the right. Its own box: thinnest axis its face's way, longest its
// height, the third its width. Raise the forearm across your face and its front faces what comes at you.
function shieldInHand(obj, side) {
  obj.position.set(0, 0, 0); obj.quaternion.identity(); obj.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert(), box = new THREE.Box3();
  obj.traverse((o) => { if (o.isMesh && o.geometry) { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); box.union(o.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld))); } });
  if (box.isEmpty()) return;
  const s = box.getSize(new THREE.Vector3()), ax = ['x', 'y', 'z'].sort((a, b) => s[a] - s[b]);   // thin, wide, tall
  const v = (k) => new THREE.Vector3(k === 'x' ? 1 : 0, k === 'y' ? 1 : 0, k === 'z' ? 1 : 0);
  // Its front: the side away from its handles, which stand off its back (the box's thin axis is lopsided to them).
  const mid = box.getCenter(new THREE.Vector3()), thin = v(ax[0]);
  const front = mid.dot(thin) > 0 ? thin.clone().negate() : thin.clone();
  const tall = v(ax[2]), wide = new THREE.Vector3().crossVectors(front, tall);   // right-handed: front × tall
  const out = side === 'right' ? 1 : -1;
  // Its (front, tall, wide) onto the grip's (out*X, Y, Z).
  const from = new THREE.Matrix4().makeBasis(front, tall, wide), to = new THREE.Matrix4().makeBasis(new THREE.Vector3(out, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, out));
  obj.quaternion.setFromRotationMatrix(to.multiply(from.invert()));
  // Its middle at the fist, set out past the back of the hand by its handles' depth.
  const m = mid.clone().applyQuaternion(obj.quaternion);
  obj.position.set(-m.x + out * 0.06, -m.y, -m.z - 0.05);
  obj.userData.shield = { size: s.toArray(), front: front.toArray() };
}

// A thing's mesh moved so its middle is at its own origin (its children shifted; the thing itself is not moved).
function centreOn(obj) {
  obj.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert(), box = new THREE.Box3();
  obj.traverse((o) => { if (o.isMesh && o.geometry) { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); box.union(o.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld))); } });
  if (box.isEmpty()) return;
  const mid = box.getCenter(new THREE.Vector3());
  if (mid.length() < 0.005) return;
  for (const c of obj.children) c.position.sub(mid);
  obj.updateMatrixWorld(true);
}
// The long side of a long thing (one side over 1.4 times either other), in its own frame; null when it is not long.
function longAxis(obj) {
  obj.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert(), box = new THREE.Box3();
  obj.traverse((o) => { if (o.isMesh && o.geometry) { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); box.union(o.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld))); } });
  if (box.isEmpty()) return null;
  const s = box.getSize(new THREE.Vector3()), ax = ['x', 'y', 'z'].sort((a, b) => s[b] - s[a]);
  if (s[ax[0]] < 1.4 * s[ax[1]]) return null;
  return new THREE.Vector3(ax[0] === 'x' ? 1 : 0, ax[0] === 'y' ? 1 : 0, ax[0] === 'z' ? 1 : 0);
}

// A gun's own frame for holding it upright: its barrel (the muzzle's aim) and its up (from its grip to its sight,
// square to the barrel), in its own space; null for a thing without both (it keeps the barrel-only turn).
function gunFrame(node, aimer) {
  if (node.userData.gunFrame !== undefined) return node.userData.gunFrame;
  const sight = node.getObjectByName('sight'), g = node.getObjectByName('grip_main');
  node.userData.gunFrame = null;
  if (!sight || !g) return null;
  node.updateMatrixWorld(true);
  const inv = node.getWorldQuaternion(new THREE.Quaternion()).invert();
  const aim = aimOf(aimer, node).applyQuaternion(inv).normalize();
  const up = sight.getWorldPosition(new THREE.Vector3()).sub(g.getWorldPosition(new THREE.Vector3())).applyQuaternion(inv);
  up.addScaledVector(aim, -up.dot(aim));
  if (up.lengthSq() < 1e-8) return null;
  up.normalize();
  const from = new THREE.Matrix4().makeBasis(aim, up, new THREE.Vector3().crossVectors(aim, up));
  node.userData.gunFrame = { inv: from.invert(), grip: g, aim, up };
  return node.userData.gunFrame;
}

// A blade or bar's bend to its side in its own frame (its length is +Y): -1 to -X, 1 to +X, 0 straight (or flat as a
// sword, wide across its thin side).
function bendOf(obj) {
  const p = obj.parent, pos = obj.position.clone(), q = obj.quaternion.clone();
  p?.remove(obj); obj.position.set(0, 0, 0); obj.quaternion.identity(); obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj), c = box.getCenter(new THREE.Vector3()), sz = box.getSize(new THREE.Vector3());
  p?.add(obj); obj.position.copy(pos); obj.quaternion.copy(q); obj.updateMatrixWorld(true);
  const sc = obj.getWorldScale(new THREE.Vector3()).x || 1;
  return Math.abs(c.x) > 0.02 * sc && sz.x > 2.5 * sz.z ? Math.sign(c.x) : 0;
}

export class Hands {
  // h: { set, agentNode(name) -> its node while the agent holds it, fromAgent(name), toAgent(name), agentAt() -> world
  //      position of the agent's chest or null, took(name), buzz(i), extra() -> more [{g, node}] to pick up,
//      thrown(node, worldPosition, velocity) -> true when something else takes a thing let go }
  constructor(h) {
    this.h = h;
    this.held = new Map();   // grip -> { g, node, samples: [[t, Vector3]], snap }
    this.flying = [];        // { g, node, v, spin, r, rest, t }
    this.ray = new THREE.Raycaster();
    this.loose = [];         // things brought to hand (store props, toys): { g: {node: id, label, home: false, loose}, node, toy }
    this.agentHolds = new Map();  // 'right' | 'left' -> { x, t, wrap }: loose things in the agent's hands, one a hand
  }

  // Where loose things live: the room showing, else the page's world.
  room() { return this.h.set.world || this.h.scene; }

  candidates() {
    const room = (this.h.set.doc?.grabbables || []).map((g) => ({ g, node: this.h.agentNode(g.node) || this.h.set.nodesNamed(g.node)[0] }));
    // extra: things of the room a game of its own keeps (a lane's bowling balls)
    return [...room, ...(this.h.extra?.() || []), ...this.loose.map((x) => ({ g: x.g, node: x.node }))]
      .filter((c) => c.node && [...this.held.values()].every((x) => x.node !== c.node));
  }

  // Something new into this hand: a store prop's model or a toy. It stays where it is let go (no home).
  spawn(i, grip, obj, label, toy = null, prop = null) {
    if (!grip) return false;
    const was = this.held.get(grip);
    if (was) this.release(grip);
    const x = { g: { node: `loose-${this.loose.length}-${label}`, label, home: false, loose: true }, node: obj, toy, prop };
    obj.userData.loose = true;
    this.loose.push(x);
    // A store prop held, thrown and turned about its own middle: its mesh centred on its origin (#4784 413: the
    // football's node sits 1.05 m from the ball, and a throw turned it about that far point: a weird spiral).
    // An item (a weapon) is made with its grip at its origin: held there, not by its middle. A blade points ahead and
    // a little up from the fist (+Y blade to the controller's -Z); a gun aims along the ray below.
    if (prop && !obj.userData.item) centreOn(obj);
    grip.add(obj);
    obj.position.set(0, 0, -0.04);
    // A shield (the owner, 2026-12-13) is held by its handle as one holds a riot shield: upright, its face ahead
    // along your forearm, its middle just past your fist. Its thinnest side is its face's way, its longest its up.
    if (obj.userData.item === 'shield') shieldInHand(obj, grip.userData.hand || (i === 0 ? 'left' : 'right'));
    this.h.watch?.(obj);
    // A pistol or laser points where your controller's ray points, not along the grip (it pointed at the ceiling).
    const aimer = muzzleOf(obj) || emitterOf(obj);
    obj.userData.aimRay = aimer ? this.h.rayOf?.(i) || null : null;
    obj.userData.aimer = aimer;
    // A blade follows your pointing ray as a gun does (the grip's own pose is tilted from it): +Y blade 20 deg above
    // the ray, its edge down (#4784: Items v1).
    // One with a bend to a side (a crowbar's gooseneck and nail claw) is turned on its length so the bend is up (the
    // owner, 2026-12-19: "the crowbar is sideways needs have the nail puller facing up").
    if (obj.userData.item === 'melee') { const b = bendOf(obj); obj.userData.rayR = new THREE.Quaternion().setFromEuler(new THREE.Euler(-70 * Math.PI / 180, b ? -b * Math.PI / 2 : 0, 0, 'XYZ')); obj.userData.aimRay = this.h.rayOf?.(i) || null; }
    // A phone with a lens is held as a person holds one to take a picture (#4784 408: it lay flat in the palm, its
    // lens at the ceiling and its screen at the floor): upright, its rear lens along your pointing ray, its screen
    // to you. lensR turns the phone's own frame to that one: the lens's look to -Z, the phone's long side to +Y.
    // The Camera (a toy) the same way: upright and level, its lens along your pointing ray (#4784 541: set by the grip,
    // whose axes are rolled on an Index, it came in a quarter turn to the left).
    if (toy?.label === 'camera') { obj.userData.rayR = new THREE.Quaternion(); obj.userData.aimRay = this.h.rayOf?.(i) || null; }
    // Only a store prop's lens (a phone: its long side up); the Camera's long side runs across (#4784 541: taken as
    // its up, it came in a quarter turn to the left).
    const lensR = toy ? null : lensFrame(obj);
    if (lensR) { obj.userData.lensR = lensR; obj.userData.aimRay = this.h.rayOf?.(i) || null; obj.position.set(0, 0.02, -0.06); }
    // A thing with a way of its own to sit in the hand (binoculars: looking along the ray, the eyepieces to him).
    if (prop && !toy && !lensR) this.h.inHand?.(obj, i);
    this.held.set(grip, { g: x.g, node: obj, samples: [], snap: null, toy, prop });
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
    // A store weapon (Weapons v2): its fire modes, hold to fire, a round a press, safe (weaponfx.js).
    if (x?.node && this.h.trigger?.(x.node, on)) return true;
    // A thing whose trigger is its own (a grenade's pin).
    if (x?.node && this.h.arm?.(x, on, grip)) return true;
    // A store prop with a move of its own (foam finger: the cheer): your body does it (#4784 235).
    // A prop with a muzzle fires, one with an emitter turns its beam off and on (#4784 305); its move plays as well.
    // A store prop with a camera of its own (the camera phone's lenses) works as the Camera does (#4784 362).
    if (x?.prop && !x.toy?.use && this.h.lensUse?.(x, on)) return true;
    if (!x?.toy?.use) {
      const fx = on && x?.node ? !!this.h.fx?.(x.node) : false;
      return !!(x?.prop && on && this.h.propUse?.(grip, x)) || fx;
    }
    x.toy.use(on);
    return true;
  }

  // Put away everything brought to hand, wherever it is (your hands, the agent's, any room), and the drawings.
  putAway() {
    for (const a of this.agentHolds.values()) a.wrap.parent?.remove(a.wrap);
    for (const x of this.loose) { x.node.parent?.remove(x.node); }
    for (const [grip, h] of this.held) if (h.g.loose) this.held.delete(grip);
    this.flying = this.flying.filter((f) => !f.g.loose);
    this.loose = [];
    this.agentHolds.clear(); this.changed();
  }

  // What the agent holds now, told to the page (and from it to the agent's own state).
  changed() { this.h.agentHeld?.([...this.agentHolds].map(([hand, a]) => ({ hand, thing: a.x.prop || a.x.g.label }))); }

  // The agent lets go of what is in that hand (or both): it falls where it was.
  agentDrop(side = null) {
    for (const [k, a] of [...this.agentHolds]) {
      if (side && k !== side) continue;
      this.room().attach(a.x.node);
      a.wrap.parent?.remove(a.wrap);
      this.agentHolds.delete(k);
      const s = new THREE.Box3().setFromObject(a.x.node).getSize(new THREE.Vector3());
      this.flying.push({ g: a.x.g, node: a.x.node, v: new THREE.Vector3(), spin: new THREE.Vector3(), r: Math.max(0.01, Math.min(s.x, s.y, s.z) / 2), rest: 0, t: 0, k: kindOf(a.x.g.label), back: true });
    }
    this.changed();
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
    // Just let go with this hand: a grip pressed again at once (or still half held) takes nothing.
    if (performance.now() / 1000 - (grip.userData.letGo || 0) < AGAIN) return false;
    const at = grip.getWorldPosition(new THREE.Vector3());
    const cands = this.candidates();
    let best = null, bd = REACH;
    for (const c of cands) { const d = new THREE.Box3().setFromObject(c.node).distanceToPoint(at); if (d < bd) { bd = d; best = c; } }
    if (!best && ray) {
      // Pointing is for things out of reach: one within half a metre needs the hand on it (#4784 183: a hand passing
      // over the table with the grip held took what its ray crossed).
      const hit = ray.intersectObjects(cands.map((c) => c.node), true).find((x) => x.distance <= POINT && x.distance > 0.5);
      if (hit) best = cands.find((c) => { for (let o = hit.object; o; o = o.parent) if (o === c.node) return true; return false; });
    }
    if (!best) return false;
    return this.takeInto(i, grip, best);
  }

  // A thing (a room's, or a loose one) into your hand: out of the agent's hand or the air first.
  takeInto(i, grip, best) {
    const { g } = best;
    this.flying = this.flying.filter((f) => f.node !== best.node);
    if (!g.loose && this.h.agentNode(g.node)) this.h.fromAgent(g.node);  // out of the agent's hand: it goes home, then to yours
    for (const [k, a] of [...this.agentHolds]) if (a.x.node === best.node) { this.room().attach(a.x.node); a.wrap.parent?.remove(a.wrap); this.agentHolds.delete(k); this.changed(); }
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
    // Picked up again (off the floor, out of the air): it is the same thing it was, its prop name and all (#4784 418: a
    // dropped camera phone, blaster or pointer came back without it, and its trigger did nothing), aimed by this hand.
    const was = this.loose.find((l) => l.node === node);
    if (node.userData.lensR || node.userData.rayR || node.userData.aimer) node.userData.aimRay = this.h.rayOf?.(i) || null;
    this.held.set(grip, { g, node, samples: [], snap: { from: node.position.clone(), to, t: 0 }, toy: was?.toy || null, prop: was?.prop || null });
    this.h.buzz?.(i);
    this.h.took?.(g.node);
    return true;
  }

  // Let go: thrown, or handed to the agent when let go gently beside it.
  // A on the controller holding it (#4784 724: "push A while holding an object and have it hover in place like the
  // photos do"): let go where it is, still; it hangs there, as a print does, to be taken again.
  park(grip) {
    const x = this.held.get(grip);
    if (!x) return false;
    this.held.delete(grip);
    grip.userData.letGo = performance.now() / 1000;
    const { node, g } = x;
    this.room().attach(node);
    const s = new THREE.Box3().setFromObject(node).getSize(new THREE.Vector3());
    this.flying.push({ g, node, v: new THREE.Vector3(), spin: new THREE.Vector3(), r: Math.max(0.01, Math.min(s.x, s.y, s.z) / 2), rest: 0, t: 0, k: kindOf('photo'), parked: true, prop: x.prop || null });
    return true;
  }

  release(grip) {
    const x = this.held.get(grip);
    if (!x) return false;
    this.held.delete(grip);
    grip.userData.letGo = performance.now() / 1000;
    const { node, g } = x;
    // Thrown: the swing at its fastest in the last fifth of a second, when that is the way the hand still goes
    // (#4784 759: "throw it in the direction that you're swinging"). A grip lets go late, a pressure grip later:
    // by then the arm is slowing and dropping, and the throw fell short and low.
    let v = velocity(x.samples);
    if (v.length() >= SLOW) { const s = swing(x.samples); if (s.length() > v.length() && s.dot(v) > 0) v = s; }
    const p = node.getWorldPosition(new THREE.Vector3());
    const agent = this.h.agentAt?.();
    if (agent && v.length() < 1.2 && p.distanceTo(agent) < PASS) {
      if (g.loose) { this.catchBy(this.loose.find((l) => l.node === node)); return true; }
      this.goHome(node);
      this.h.toAgent(g.node);
      return true;
    }
    // A thing with a game of its own where it was let go (a bowling ball over a lane) is that game's from here.
    if (this.h.thrown?.(node, p, v)) return true;
    // In a vehicle (#4784, the owner: "i cant set things down in vehicles, they fall through"): let go short of a throw,
    // it lands on the seat or floor under it (within 1.5 m) and rides along.
    const ride = this.h.ride?.();
    if (ride && v.length() < 3 && this.setDown(node, g, ride)) return true;
    if (v.length() < SLOW && this.setDown(node, g)) return true;
    this.room().attach(node);
    const s = new THREE.Box3().setFromObject(node).getSize(new THREE.Vector3());
    // Thrown straight, it flies straight (#4784 412: every throw got a random tumble of up to 12 turns a second). A long
    // ball (a football: one side well over the others) turns its long side along the throw and spirals about it, as
    // a thrown one does; anything else keeps the turn your hand gave it, none.
    let spin = new THREE.Vector3();
    const long = longAxis(node);
    if (long && v.length() > 1.5) {
      const dir = v.clone().normalize();
      const now = long.clone().transformDirection(node.matrixWorld);
      const qw = node.getWorldQuaternion(new THREE.Quaternion()).premultiply(new THREE.Quaternion().setFromUnitVectors(now.dot(dir) < 0 ? now.negate() : now, dir));
      node.quaternion.copy(node.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(qw));
      node.updateMatrixWorld(true);
      // The spin turns the thing in its parent's frame (the room, which may be turned): the axis taken into it.
      spin = dir.applyQuaternion(node.parent.getWorldQuaternion(new THREE.Quaternion()).invert()).multiplyScalar(Math.min(10, v.length() * 1.5));
    }
    this.flying.push({ g, node, v, spin, r: Math.max(0.01, Math.min(s.x, s.y, s.z) / 2), rest: 0, t: 0, k: { ...kindOf(g.label), ...(this.loose.find((l) => l.node === node)?.toy?.bounce != null && { bounce: this.loose.find((l) => l.node === node).toy.bounce }) } });
    return true;
  }

  // The last floor under a flying thing: the room's own surface below it when there is one (looked for four times a
  // second; the fall itself lands on it), else the lower of height zero and the owner's feet (a painted dome has no
  // floor of its own).
  baseUnder(f, p, room) {
    if (f.baseAt != null && f.t - f.baseAt < 0.25) return f.base;
    f.baseAt = f.t;
    let y = null;
    if (room) {
      this.ray.set(new THREE.Vector3(p.x, p.y + 0.3, p.z), new THREE.Vector3(0, -1, 0));
      this.ray.far = 2000;
      const hit = this.ray.intersectObject(room, true).find((h) => !inside(h.object, f.node) && seen(h.object) && h.face && !h.object.userData.beam && !h.object.isSkinnedMesh);
      if (hit) y = hit.point.y;
      // Under the ground (#4784 841, the owner: "I dropped the crowbar through the ground": on the lake room's rock his
      // hand was below its surface when he let go, and the ground under the crowbar was a lower sheet, hidden under the
      // rock's). Over it within 3 m only ground seen from below (up-facing sheets, no ceiling or underside between):
      // it is under the ground, and the top of that ground is its floor. Under a table (its underside faces down) it is not.
      this.ray.set(new THREE.Vector3(p.x, p.y + 3, p.z), new THREE.Vector3(0, -1, 0)); this.ray.far = 3;
      const ok = (h) => !inside(h.object, f.node) && seen(h.object) && h.face && !h.object.userData.beam && !h.object.isSkinnedMesh && !this.h.set.leafy?.(h);  // a tree's leaves are no ground
      const ny = (h) => h.face.normal.clone().transformDirection(h.object.matrixWorld).y;
      const over = this.ray.intersectObject(room, true).filter(ok);
      if (over.length && over.every((h) => ny(h) > 0.3)) y = Math.max(y ?? -Infinity, over[0].point.y);
    }
    const feet = this.h.feet?.();
    // Let go by him (#4784 867, the lake room: walked off the start, a crowbar let go at his side fell 15 m through
    // the ground he stood on, to the lake bed): what he stands on is under it, so it comes to rest at his feet at least.
    const me = this.h.ownerAt?.();
    if (me && Number.isFinite(feet) && Math.hypot(p.x - me.x, p.z - me.z) < 1.2 && (y == null || y < feet - 0.25) && p.y > feet - 0.3) y = feet;
    // The ground found is the floor, whatever its height (a hill top over zero too: it sank to zero before).
    f.base = y != null ? y : Math.min(0, Number.isFinite(feet) ? feet : 0);
    return f.base;
  }

  // Set down (#4784 181): let go slowly over a top (a table, a seat, a counter, the floor) within SET below it, and
  // it stands on that top under where it was, upright: a room's own thing as it stood at home, any other with only
  // its heading kept. It stays where it was put (no going home).
  setDown(node, g, ride = null) {
    const room = ride || this.h.set.group || this.h.scene;
    if (!room) return false;
    const box = new THREE.Box3().setFromObject(node), c = box.getCenter(new THREE.Vector3());
    this.ray.set(c, new THREE.Vector3(0, -1, 0));
    this.ray.far = c.y - box.min.y + (ride ? 1.5 : SET);
    const up = ride ? 0.5 : 0.7;   // a seat's cushion slopes
    const hit = this.ray.intersectObject(room, true).find((h) => !inside(h.object, node) && seen(h.object) && h.face && !h.object.userData.beam
      && !h.object.isSkinnedMesh && h.face.normal.clone().transformDirection(h.object.matrixWorld).y > up);
    if (!hit) return false;
    const want = new THREE.Quaternion();
    const home = node.userData.home;
    if (home && !g.loose) want.copy(home.parent.getWorldQuaternion(new THREE.Quaternion()).multiply(home.quat));
    else { const e = new THREE.Euler().setFromQuaternion(node.getWorldQuaternion(new THREE.Quaternion()), 'YXZ'); want.setFromEuler(new THREE.Euler(0, e.y, 0, 'YXZ')); }
    const host = ride || this.room();
    host.attach(node);
    if (ride) (this.rideSet ||= new Map()).set(node, { ride, g });
    host.updateMatrixWorld(true);
    node.quaternion.copy(host.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(want));
    node.updateMatrixWorld(true);
    const b2 = new THREE.Box3().setFromObject(node), c2 = b2.getCenter(new THREE.Vector3());
    const to = new THREE.Vector3(c.x - c2.x, hit.point.y + 0.002 - b2.min.y, c.z - c2.z);
    node.position.add(host.worldToLocal(node.getWorldPosition(new THREE.Vector3()).add(to)).sub(node.position));
    this.flying = this.flying.filter((f) => f.node !== node);
    node.userData.setOn = hit.object.name || true;
    return true;
  }

  // The agent gives back what it holds (#4784 292), the owner's hand-over the other way round: the thing named (or
  // the one in its hand) comes into a free hand of yours; with both full, or out of VR, it is tossed to you in an arc.
  // Returns what it gave and how, or null when the agent holds nothing like it.
  giveToOwner(what = '') {
    const w = (s) => String(s || '').toLowerCase().replace(/[-_]+/g, ' ').replace(/^the /, '').trim();
    const like = (...names) => !what || names.filter(Boolean).some((s) => w(s).includes(w(what)) || w(what).includes(w(s)));
    let best = null;
    for (const a of this.agentHolds.values()) if (like(a.x.prop, a.x.g.label, a.x.g.node)) { best = { g: a.x.g, node: a.x.node }; break; }
    if (!best) for (const c of this.candidates()) if (!c.g.loose && this.h.agentNode(c.g.node) && like(c.g.label, c.g.node)) { best = c; break; }
    if (!best) return null;
    const label = best.g.label || best.g.node;
    const i = [1, 0].find((k) => { const gr = this.h.gripOf?.(k); return gr && !this.held.has(gr); });
    if (i !== undefined) { this.takeInto(i, this.h.gripOf(i), best); return { gave: label, how: 'hand' }; }
    const to = this.h.ownerAt?.();
    if (!to) {
      // No one in the room to take it (not in VR): it is put down.
      if (!best.g.loose) this.h.fromAgent(best.g.node);
      for (const [k, a] of [...this.agentHolds]) if (a.x.node === best.node) { this.room().attach(a.x.node); a.wrap.parent?.remove(a.wrap); this.agentHolds.delete(k); this.changed(); }
      return { gave: label, how: 'put down: no one in VR to take it' };
    }
    const node = best.g.loose ? best.node : (this.h.fromAgent(best.g.node), this.h.set.nodesNamed(best.g.node)[0] || best.node);
    if (!best.g.loose) this.keepHome(node);
    const p = node.getWorldPosition(new THREE.Vector3()), T = 0.9;
    const v = to.clone().sub(p).divideScalar(T); v.y += 0.5 * G * T;
    for (const [k, a] of [...this.agentHolds]) if (a.x.node === node) { a.wrap.parent?.remove(a.wrap); this.agentHolds.delete(k); this.changed(); }
    this.room().attach(node);
    const s = new THREE.Box3().setFromObject(node).getSize(new THREE.Vector3());
    this.flying.push({ g: best.g, node, v, spin: new THREE.Vector3(1, 0.5, 0), r: Math.max(0.01, Math.min(s.x, s.y, s.z) / 2), rest: 0, t: 0, k: kindOf(label), back: true });
    return { gave: label, how: 'tossed to you' };
  }

  // The agent takes a loose thing: in a free hand (right first; with both full the right lets go of its own),
  // held where the prop's own placement has it (its keep_on, else its clip's), else in the palm. A ball goes back
  // to you a moment later, in an arc.
  catchBy(x) {
    if (!x) return;
    let side = ['right', 'left'].find((k) => !this.agentHolds.has(k));
    if (!side) { side = 'right'; this.agentDrop('right'); }
    const bone = this.h.agentHand?.(side);
    if (!bone) return;
    this.flying = this.flying.filter((f) => f.node !== x.node);
    const ws = x.node.getWorldScale(new THREE.Vector3());
    const wrap = new THREE.Group(), holder = new THREE.Group();
    wrap.add(holder); bone.add(wrap); holder.add(x.node);
    const at = this.h.agentPlace?.(x, side);
    if (at) {
      wrap.rotation.set(0, at.flip ? Math.PI : 0, 0);
      holder.position.fromArray(at.position); holder.rotation.set(...at.rotation, 'XYZ'); holder.scale.setScalar(at.scale);
      x.node.position.set(0, 0, 0); x.node.quaternion.identity(); x.node.scale.setScalar(1);
    } else {
      x.node.position.set(0, 0, 0); x.node.quaternion.identity();
      wrap.updateMatrixWorld(true);
      const bs = holder.getWorldScale(new THREE.Vector3());
      x.node.scale.set(ws.x / bs.x, ws.y / bs.y, ws.z / bs.z);
      gripInHand(bone, holder, x.node, side);
    }
    this.agentHolds.set(side, { x, t: 0, wrap });
    this.changed();
    this.h.caught?.(x.g.label);
  }

  // Taken out of the hands and the air (an escape room put it in its socket).
  // A thing that is no more (a grenade gone off): out of every hand and list, and out of the room.
  gone(node) {
    for (const [grip, x] of this.held) if (x.node === node) this.held.delete(grip);
    this.flying = this.flying.filter((f) => f.node !== node);
    this.loose = this.loose.filter((l) => l.node !== node);
    node.parent?.remove(node);
  }

  drop(name) {
    for (const [grip, x] of this.held) if (x.g.node === name) { this.held.delete(grip); this.goHome(x.node); }
    this.flying = this.flying.filter((f) => { if (f.g.node !== name) return true; this.goHome(f.node); return false; });
  }

  // A room change: what lay in the old room goes (taken out of the scene, #4784 176); what is in your hands or
  // the agent's stays there.
  clear() {
    const kept = new Set([...[...this.held.values()].filter((x) => x.g.loose).map((x) => x.node), ...[...this.agentHolds.values()].map((a) => a.x.node)]);
    for (const [grip, x] of this.held) if (!x.g.loose) this.held.delete(grip);
    for (const x of this.loose) if (!kept.has(x.node)) x.node.parent?.remove(x.node);
    this.loose = this.loose.filter((x) => kept.has(x.node));
    this.flying = [];
  }

  step(dt) {
    const now = performance.now() / 1000;
    // Things set down in a vehicle that has gone (put away, wrecked): left on the ground where it was, not gone with it.
    if (this.rideSet?.size && now - (this.rideT || 0) > 0.5) {
      this.rideT = now;
      for (const [node, { ride, g }] of this.rideSet) {
        if (node.parent !== ride) { this.rideSet.delete(node); continue; }
        let o = ride; while (o.parent) o = o.parent;
        if (o === this.h.scene && ride.visible) continue;
        this.rideSet.delete(node); this.room().attach(node);
        this.flying.push({ g, node, v: new THREE.Vector3(), spin: new THREE.Vector3(), r: 0.05, rest: 0, t: 0, k: kindOf(g.label) });
      }
    }
    for (const [grip, x] of this.held) {
      x.samples.push([now, grip.getWorldPosition(new THREE.Vector3())]);
      while (x.samples.length > 2 && now - x.samples[0][0] > 0.25) x.samples.shift();
      if (x.snap && x.snap.t < 1) { x.snap.t = Math.min(1, x.snap.t + dt / 0.15); x.node.position.lerpVectors(x.snap.from, x.snap.to, x.snap.t); }
      const ray = x.node.userData.aimRay, aimer = x.node.userData.aimer;
      if (ray && (x.node.userData.lensR || x.node.userData.rayR) && x.node.parent === grip) {
        const world = ray.getWorldQuaternion(new THREE.Quaternion()).multiply(x.node.userData.lensR || x.node.userData.rayR);
        x.node.quaternion.copy(grip.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));
      } else if (ray && aimer && x.node.parent === grip && gunFrame(x.node, aimer)) {
        // A gun with a sight and a grip (#4784 820, the owner: "every time you grab one they sit at a weird angle or
        // upside down; they need to sit so the sights are straight up and down with the grip"): turning only its
        // barrel onto the ray left its roll to however the store's hold had it. Its barrel along the ray, its sight
        // to the ray's up (the controller's top), and its grip in the palm.
        const f = x.node.userData.gunFrame, rq = ray.getWorldQuaternion(new THREE.Quaternion());
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(rq), up = new THREE.Vector3(0, 1, 0).applyQuaternion(rq);
        const to = new THREE.Matrix4().makeBasis(fwd, up, new THREE.Vector3().crossVectors(fwd, up));
        const world = new THREE.Quaternion().setFromRotationMatrix(to.multiply(f.inv));
        const gq = grip.getWorldQuaternion(new THREE.Quaternion());
        x.node.quaternion.copy(gq.clone().invert().multiply(world));
        x.node.position.set(0, 0, 0);
        x.node.updateMatrixWorld(true);
        const off = grip.worldToLocal(f.grip.getWorldPosition(new THREE.Vector3()));
        x.node.position.sub(off);
      } else if (ray && aimer && x.node.parent === grip) {
        x.node.updateMatrixWorld(true);
        const want = new THREE.Vector3(0, 0, -1).applyQuaternion(ray.getWorldQuaternion(new THREE.Quaternion()));
        const turn = new THREE.Quaternion().setFromUnitVectors(aimOf(aimer, x.node), want);
        const world = turn.multiply(x.node.getWorldQuaternion(new THREE.Quaternion()));
        x.node.quaternion.copy(grip.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(world));
      }
    }
    for (const x of this.loose) x.toy?.update?.(dt);
    for (const [side, a] of [...this.agentHolds]) {
      a.t += dt;
      if (kindOf(a.x.g.label).ball && a.t > 1.6) {
        // Back to you: an arc to your chest in 0.9 s.
        const to = this.h.ownerAt?.();
        if (to) {
          const p = a.x.node.getWorldPosition(new THREE.Vector3()), T = 0.9;
          const v = to.clone().sub(p).divideScalar(T); v.y += 0.5 * G * T;
          this.room().attach(a.x.node);
          a.wrap.parent?.remove(a.wrap);
          const s = new THREE.Box3().setFromObject(a.x.node).getSize(new THREE.Vector3());
          this.flying.push({ g: a.x.g, node: a.x.node, v, spin: new THREE.Vector3(2, 1, 0), r: Math.max(0.01, Math.min(s.x, s.y, s.z) / 2), rest: 0, t: 0, k: kindOf(a.x.g.label), back: true });
          this.h.tossed?.(a.x.g.label);
          this.agentHolds.delete(side); this.changed();
        }
      }
    }
    const room = this.h.set.group || this.h.scene;
    const agent = this.h.agentAt?.();
    // A long frame is a short fall (the lake room runs at 20-25 fps with frames of seconds in his headset).
    const fdt = Math.min(dt, 0.05);
    for (const f of [...this.flying]) {
      const dt = fdt;
      f.t += dt;
      if (f.y0 == null) f.y0 = f.node.getWorldPosition(new THREE.Vector3()).y;
      // Parked (A): it hangs there until taken, never "at rest" and sent home (#4784 889, the owner: "the rangefinder
      // stops working in hover mode after a few moments": at 10 s it rested, at 16 s it left this list, and its
      // optics with it).
      if (f.parked) continue;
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
      if (f.g.loose && !f.back && agent && p.distanceTo(agent) < CATCH && this.agentHolds.size < 2) { this.catchBy(this.loose.find((l) => l.node === f.node)); continue; }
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
      // Below the floor there is nothing: a room's own floor is the first catch, this the last. The last catch is the
      // ground under the thing, not height zero: a room of hills has ground far below zero (Crestview: 16 m down), and a
      // pistol let go there stopped at zero, way up in the air (the owner, 2026-12-17).
      const base = this.baseUnder(f, p, room);
      if (p.y < base + f.r) { p.y = base + f.r; f.v.y = Math.abs(f.v.y) * k.bounce; f.v.x *= 0.7; f.v.z *= 0.7; landed = f.v.length() < 0.5; }
      if (k.gravity < 0 && p.y > 6) landed = true;
      // Never lost under the world: 20 m under where it was let go and still falling, it comes back up there, on the
      // surface over that spot, and rests.
      if (k.gravity >= 0 && p.y < f.y0 - 20) {
        this.ray.set(new THREE.Vector3(p.x, f.y0 + 3, p.z), new THREE.Vector3(0, -1, 0)); this.ray.far = 8;
        const top = this.ray.intersectObject(room, true).find((h) => !inside(h.object, f.node) && seen(h.object) && h.face && !h.object.isSkinnedMesh);
        p.y = (top ? top.point.y : f.y0) + f.r; f.base = p.y - f.r; f.baseAt = f.t; landed = true;
        this.h.note?.(`${f.g.label || 'a thing'} fell under the ground: put back on top`);
      }
      if (landed || f.t > (k.gravity < 0 ? 30 : 10)) { f.rest = 0.001; f.v.set(0, 0, 0); }
      // (worldToLocal turns its argument itself: a copy, so p stays the world point the floor's fix below works on. It
      // went through twice there and a dropped gun landed the room's offset away, twice over: 94 m off on Inner City
      // Block, #4784 983: "if you drop your gun it falls into the ground and you can't get it back".)
      f.node.position.copy(f.node.parent.worldToLocal(p.clone()));
      // The floor holds the thing's own bottom, not its origin: a store prop's model hangs below its origin, and in a
      // 360 room (a painted dome, no floor mesh) the boombox sank through the ground (#4784 336).
      f.node.updateMatrixWorld(true);
      const low = new THREE.Box3().setFromObject(f.node).min.y - base;
      if (low < 0 && k.gravity >= 0) {
        p.y -= low;
        f.node.position.copy(f.node.parent.worldToLocal(p.clone()));
        if (f.v.y < 0) { f.v.y = -f.v.y * k.bounce; f.v.x *= 0.7; f.v.z *= 0.7; }
        if (f.v.length() < 0.5) { f.rest = Math.max(f.rest, 0.001); f.v.set(0, 0, 0); }
      }
      if (f.rest === 0 && f.spin.lengthSq() > 1e-4) {
        const q = new THREE.Quaternion().setFromAxisAngle(f.spin.clone().normalize(), f.spin.length() * dt);
        f.node.quaternion.premultiply(q);
      }
    }
  }

  snapshot() {
    return { held: [...this.held.values()].map((x) => x.g.node), loose: this.loose.map((x) => x.g.label), agentHas: [...this.agentHolds.values()].map((a) => a.x.g.label)[0] || null, agentHolds: Object.fromEntries([...this.agentHolds].map(([k, a]) => [k, a.x.g.label])), flying: this.flying.map((f) => ({ node: f.g.node, rest: +f.rest.toFixed(2), at: f.node.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(3)) })) };
  }
}

// The hand's speed over its last tenth of a second.
function velocity(samples) {
  if (samples.length < 2) return new THREE.Vector3();
  const [t1, b] = samples[samples.length - 1];
  const from = samples.find(([t]) => t1 - t <= 0.1) || samples[samples.length - 2];
  const [t0, a] = from[0] < t1 ? from : samples[samples.length - 2];
  return t1 > t0 ? b.clone().sub(a).divideScalar(t1 - t0) : new THREE.Vector3();
}
// Its fastest over any 60 ms or so of the samples kept (a quarter of a second).
function swing(samples) {
  let best = new THREE.Vector3(), j = 0;
  for (let i = 1; i < samples.length; i++) {
    while (samples[i][0] - samples[j + 1]?.[0] >= 0.06 && j + 1 < i) j++;
    const dt = samples[i][0] - samples[j][0];
    if (dt < 0.03) continue;
    const v = samples[i][1].clone().sub(samples[j][1]).divideScalar(dt);
    if (v.lengthSq() > best.lengthSq()) best = v;
  }
  return best;
}
function inside(o, root) { for (let x = o; x; x = x.parent) if (x === root) return true; return false; }
function seen(o) { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; }
