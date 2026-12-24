// How the avatar moves. Each frame: rest pose, then a clip if one is playing, then the living layers
// (breath, sway, speech, a held thought, a gesture, looking at you). Everything works on bones
// through three-vrm's normalized rig, and a bone the model lacks is simply skipped.
import * as THREE from 'three';
import { VRMAnimationLoaderPlugin, createVRMAnimationClip } from '@pixiv/three-vrm-animation';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Props } from './props.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { beatRate } from './sound.js';

const q = new THREE.Quaternion();
const e = new THREE.Euler();
const toQ = ([x, y, z]) => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z));
const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
const wob = (t, f, a) => Math.sin(t * f) * a;

// Plays a clip by sampling every track and writing every bone, every frame. three's AnimationMixer
// writes a bone only when its value changed since the frame before, and this page puts the body back
// to rest each frame before the clip goes on: a bone the clip held still for a frame (or all along,
// as fingers and twist bones often are) was left at rest. That flipped a facing-away dance to the
// front for single frames and bent held bones out of the clip's shape.
const GROUND_SAMPLES = 24;
function sampler(clip, root) {
  const parts = clip.tracks.map((t) => {
    const dot = t.name.lastIndexOf('.');
    const node = THREE.PropertyBinding.findNode(root, t.name.slice(0, dot));
    const prop = t.name.slice(dot + 1);
    return node && ['quaternion', 'position', 'scale'].includes(prop) ? { node, prop, interp: t.createInterpolant() } : null;
  }).filter(Boolean);
  return (time) => { for (const p of parts) p.node[p.prop].fromArray(p.interp.evaluate(time)); };
}

// A relaxed hang, not a T: arms close in and slightly forward, elbows and fingers a little bent.
const REST = {
  leftShoulder: [0, 0, -0.06], rightShoulder: [0, 0, 0.06],
  leftUpperArm: [0.05, -0.12, -1.32], rightUpperArm: [0.05, 0.12, 1.32],
  leftLowerArm: [0, -0.42, 0], rightLowerArm: [0, 0.42, 0],
  leftHand: [0.06, 0, -0.1], rightHand: [0.06, 0, 0.1],
};
const FINGERS = ['Index', 'Middle', 'Ring', 'Little'];
for (const side of ['left', 'right']) {
  const curl = side === 'left' ? -1 : 1;
  FINGERS.forEach((f, i) => {
    const k = 0.22 + i * 0.05;
    REST[`${side}${f}Proximal`] = [0, 0, curl * k];
    REST[`${side}${f}Intermediate`] = [0, 0, curl * (k + 0.12)];
    REST[`${side}${f}Distal`] = [0, 0, curl * (k * 0.8)];
  });
  REST[`${side}ThumbProximal`] = [0, curl * 0.2, 0];
}
// Small things a person does while standing: one every several seconds, never the same twice running.
const FIDGETS = {
  glance: { seconds: 2.4, pose: (r) => ({ head: [0.02, Math.sin(r * Math.PI) * 0.34, 0], neck: [0, Math.sin(r * Math.PI) * 0.08, 0] }) },
  tilt: { seconds: 2.8, pose: (r) => ({ head: [0, 0, Math.sin(r * Math.PI) * 0.1] }) },
  breath: { seconds: 2.6, pose: (r) => ({ chest: [-Math.sin(r * Math.PI) * 0.05, 0, 0], leftShoulder: [0, 0, Math.sin(r * Math.PI) * 0.05], rightShoulder: [0, 0, -Math.sin(r * Math.PI) * 0.05] }) },
  look_down: { seconds: 2.2, pose: (r) => ({ head: [Math.sin(r * Math.PI) * 0.16, 0, 0] }) },
};

// Moves made in code: the head only. Anything with arms or the body is a real clip (a store or owner
// animation) played as it was made; hand-posing a rigged model's arms looked like a puppet.
export const GESTURES = {
  nod: { seconds: 1.5, pose: (r, s) => ({ head: [0.13 + wob(s, 9, 0.14), 0, 0], neck: [0.05, 0, 0] }) },
  shake_head: { seconds: 1.6, pose: (r, s) => ({ head: [0, wob(s, 9, 0.28), 0] }) },
  look_around: { seconds: 3.4, pose: (r, s) => ({ head: [wob(s, 1.1, 0.06), wob(s, 1.85, 0.5), 0], neck: [0, wob(s, 1.85, 0.12), 0] }) },
};

export const THINK = { head: [0.08, -0.08, 0.08] };  // waiting on a thought: the head tilts

// A clip is fetched once and sniffed: an FBX is fitted to the avatar when it plays, a VRMA carries its
// own humanoid data. Mixamo's bones have a prefix (mixamorig, mixamorig1, ...), so match on the rest.
const clipCache = new Map();
// The worn body's sha256: a clip fitted to it (Bots & Borgs body fit) plays instead of the shipped one.
let clipBody = '';
export function setClipBody(sha) { clipBody = sha || ''; }
export async function loadClip(name) {
  const key = `${name}|${clipBody}`;
  if (!clipCache.has(key)) {
    const q = clipBody ? `?for=${clipBody}` : '';
    clipCache.set(key, fetch(`/api/animations/${encodeURIComponent(name)}/file${q}`).then(async (r) => {
      if (!r.ok) throw new Error(`the server answered ${r.status}`);
      return parseClip(await r.arrayBuffer());
    }).catch((err) => { clipCache.delete(key); throw err; }));
  }
  return clipCache.get(key);
}

// A clip file, sniffed: a VRMA carries its own humanoid data; an FBX is fitted to the body when it plays.
export async function parseClip(buf) {
  if (new TextDecoder().decode(buf.slice(0, 4)) === 'glTF') {
    const loader = new GLTFLoader();
    loader.register((p) => new VRMAnimationLoaderPlugin(p));
    const g = await loader.parseAsync(buf, '');
    return { vrma: g.userData.vrmAnimations?.[0] };
  }
  // Only the motion is wanted: an FBX's textures point at paths on someone else's computer.
  const manager = new THREE.LoadingManager();
  manager.setURLModifier(() => 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==');
  return { fbx: new FBXLoader(manager).parse(buf, '') };
}

// No name: every clip (a body's fitted set was cleared).
export function forgetClip(name) { for (const k of [...clipCache.keys()]) if (!name || k.startsWith(`${name}|`)) clipCache.delete(k); }

const FBX_BONES = {
  Hips: 'hips', Spine: 'spine', Spine1: 'chest', Spine2: 'upperChest', Neck: 'neck', Head: 'head',
  LeftShoulder: 'leftShoulder', LeftArm: 'leftUpperArm', LeftForeArm: 'leftLowerArm', LeftHand: 'leftHand',
  RightShoulder: 'rightShoulder', RightArm: 'rightUpperArm', RightForeArm: 'rightLowerArm', RightHand: 'rightHand',
  LeftUpLeg: 'leftUpperLeg', LeftLeg: 'leftLowerLeg', LeftFoot: 'leftFoot', LeftToeBase: 'leftToes',
  RightUpLeg: 'rightUpperLeg', RightLeg: 'rightLowerLeg', RightFoot: 'rightFoot', RightToeBase: 'rightToes',
};
for (const side of ['Left', 'Right']) {
  const s = side.toLowerCase();
  for (const f of ['Index', 'Middle', 'Ring', 'Pinky', 'Thumb']) {
    const to = f === 'Pinky' ? 'Little' : f;
    const [a, b, c] = f === 'Thumb' ? ['Metacarpal', 'Proximal', 'Distal'] : ['Proximal', 'Intermediate', 'Distal'];
    FBX_BONES[`${side}Hand${f}1`] = `${s}${to}${a}`;
    FBX_BONES[`${side}Hand${f}2`] = `${s}${to}${b}`;
    FBX_BONES[`${side}Hand${f}3`] = `${s}${to}${c}`;
  }
}
const fbxKey = (n) => n.replace(/^.*?(?:mixamorig\d*[:_]?|:)/i, '');

// An FBX's motion, retargeted to this avatar's normalized bones.
function fitFbx(asset, vrm) {
  const clips = asset.animations || [];
  const source = clips.find((c) => c.name === 'mixamo.com') || clips.reduce((a, c) => (!a || c.tracks.length > a.tracks.length ? c : a), null);
  if (!source) throw new Error('this FBX has no animation in it');
  const byKey = new Map();
  asset.traverse((o) => { if (o.name) byKey.set(fbxKey(o.name), o); });
  const v = new THREE.Vector3();
  const vrmHips = vrm.humanoid?.getNormalizedBoneNode('hips');
  if (!vrmHips) throw new Error('this avatar has no humanoid body to move');
  const vrmHeight = Math.abs(vrmHips.getWorldPosition(v).y - vrm.scene.getWorldPosition(new THREE.Vector3()).y);
  // How big the source skeleton is, from the length of its leg. An FBX's rest pose can't be trusted for
  // this: one had its hips at 3.5 at rest and 43 in the motion, which threw the avatar 11 m up.
  const legLength = ['LeftUpLeg', 'LeftLeg', 'LeftFoot'].reduce((sum, k) => sum + (byKey.get(k)?.position.length() || 0), 0);
  const hipsTrack = source.tracks.find((t) => fbxKey(t.name.split('.')[0]) === 'Hips' && t.name.endsWith('.position'));
  const trackY = hipsTrack ? [...hipsTrack.values].filter((_, i) => i % 3 === 1).sort((a, b) => a - b) : [];
  const scale = vrmHeight / Math.max(1e-6, legLength > 1e-6 ? legLength : (trackY[trackY.length >> 1] || 1));
  const firstX = hipsTrack ? hipsTrack.values[0] : 0;
  const firstZ = hipsTrack ? hipsTrack.values[2] : 0;
  const old = vrm.meta?.metaVersion === '0';
  const restInv = new THREE.Quaternion(), parentRest = new THREE.Quaternion(), qa = new THREE.Quaternion();
  const tracks = [];
  for (const track of source.tracks) {
    const [rig, prop] = track.name.split('.');
    const key = fbxKey(rig);
    const bone = FBX_BONES[key];
    const node = bone && vrm.humanoid.getNormalizedBoneNode(bone);
    const src = byKey.get(key);
    if (!node || !src?.parent) continue;
    if (track instanceof THREE.QuaternionKeyframeTrack) {
      src.getWorldQuaternion(restInv).invert();
      src.parent.getWorldQuaternion(parentRest);
      const vals = track.values.slice();
      for (let i = 0; i < vals.length; i += 4) {
        qa.fromArray(vals, i).premultiply(parentRest).multiply(restInv);
        qa.toArray(vals, i);
      }
      tracks.push(new THREE.QuaternionKeyframeTrack(`${node.name}.${prop}`, track.times, vals.map((x, i) => (old && i % 2 === 0 ? -x : x))));
    } else if (track instanceof THREE.VectorKeyframeTrack && bone === 'hips' && prop === 'position') {
      tracks.push(new THREE.VectorKeyframeTrack(`${node.name}.${prop}`, track.times, track.values.map((x, i) => {
        // Height as it is, but sideways relative to where it starts: the dance stays in frame.
        const here = i % 3 === 0 ? x - firstX : i % 3 === 2 ? x - firstZ : x;
        return (old && i % 3 !== 1 ? -here : here) * scale;
      })));
    }
  }
  if (tracks.length < 5) throw new Error(`this FBX's skeleton is not one I know (bones like ${[...byKey.keys()].slice(0, 4).join(', ')}): Mixamo's works`);
  return new THREE.AnimationClip(source.name, source.duration, tracks);
}

// Two-bone arm solve in world space, from the T-pose measured at load: where each joint is, how long
// each segment is, and which way each one points at rest.
export class ArmIK {
  constructor(vrm, halfWidth) {
    this.hum = vrm.humanoid;
    this.root = vrm.scene;
    vrm.scene.updateMatrixWorld(true);
    // The rest pose is kept as the body itself has it (relative to its root), so a body turned since still
    // solves right (#4784 200: the owner's own body turns with the headset, and its arms missed the hands).
    const toBody = vrm.scene.getWorldQuaternion(new THREE.Quaternion()).invert();
    const box = new THREE.Box3().setFromObject(vrm.scene);
    this.height = Math.max(0.3, box.max.y - box.min.y);
    this.halfWidth = halfWidth;
    this.sides = {};
    for (const side of ['left', 'right']) {
      const up = this.node(`${side}UpperArm`), lo = this.node(`${side}LowerArm`), ha = this.node(`${side}Hand`);
      if (!up || !lo || !ha) continue;
      const a = up.getWorldPosition(new THREE.Vector3()), b = lo.getWorldPosition(new THREE.Vector3()), c = ha.getWorldPosition(new THREE.Vector3());
      const s0 = vrm.scene.getWorldScale(new THREE.Vector3()).x || 1;
      const dir = (v) => v.normalize().applyQuaternion(toBody);
      const rot = (n) => toBody.clone().multiply(n.getWorldQuaternion(new THREE.Quaternion()));
      this.sides[side] = {
        up, lo, ha, l1: a.distanceTo(b) / s0, l2: b.distanceTo(c) / s0,
        upDir: dir(b.clone().sub(a)), loDir: dir(c.clone().sub(b)),
        upRest: rot(up), loRest: rot(lo), haRest: rot(ha), haDir: dir(c.clone().sub(b)),
        // The elbow's axis at rest: turning the forearm about it swings the hand forward (the body's +z).
        hinge: new THREE.Vector3().crossVectors(b.clone().sub(a).normalize().applyQuaternion(toBody), new THREE.Vector3(0, 0, 1)).normalize(),
      };
    }
    this.hipsNode = this.node('hips');
  }

  node(b) { return this.hum?.getNormalizedBoneNode(b) || null; }

  // Where a named place on the body is right now, plus an offset in heights of the avatar.
  target(at, off) {
    if (at?.isVector3) return at.clone();  // a place in the world (the owner's own hand, in a meeting)
    const h = this.height;
    let base;
    if (at === 'hipLeft' || at === 'hipRight') {
      base = this.hipsNode.getWorldPosition(new THREE.Vector3());
      base.x += (at === 'hipLeft' ? 1 : -1) * this.halfWidth;
    } else {
      const n = this.node(at) || this.node('chest') || this.node('spine') || this.hipsNode;
      base = n.getWorldPosition(new THREE.Vector3());
    }
    return base.add(new THREE.Vector3(off[0] * h, off[1] * h, off[2] * h));
  }

  // Bends the arm toward the target by weight w, and returns where the hand was asked to go.
  solve(side, spec, w) {
    const s = this.sides[side];
    if (!s) return null;
    // The rest pose in the world as the body stands now (turned, and sized: lengths are the body's own times its scale).
    const R = this.root.getWorldQuaternion(new THREE.Quaternion()), k = this.root.getWorldScale(new THREE.Vector3()).x || 1;
    const a = { ...s, l1: s.l1 * k * (s.lk ?? 1), l2: s.l2 * k * (s.lk ?? 1),
      upDir: s.upDir.clone().applyQuaternion(R), loDir: s.loDir.clone().applyQuaternion(R), haDir: s.haDir.clone().applyQuaternion(R),
      hinge: s.hinge.clone().applyQuaternion(R), upRest: R.clone().multiply(s.upRest), loRest: R.clone().multiply(s.loRest), haRest: R.clone().multiply(s.haRest) };
    const T = this.target(spec.at, spec.off);
    a.up.parent.updateWorldMatrix(true, false);
    const S = a.up.getWorldPosition(new THREE.Vector3());
    const d = T.clone().sub(S);
    const dist = THREE.MathUtils.clamp(d.length(), Math.abs(a.l1 - a.l2) + 1e-3, a.l1 + a.l2 - 1e-3);
    const n = d.normalize();
    const along = (a.l1 * a.l1 - a.l2 * a.l2 + dist * dist) / (2 * dist);
    const out = Math.sqrt(Math.max(0, a.l1 * a.l1 - along * along));
    const hint = new THREE.Vector3(...spec.elbow);
    hint.addScaledVector(n, -hint.dot(n));
    if (hint.lengthSq() < 1e-6) hint.set(0, -1, 0).addScaledVector(n, n.y);
    hint.normalize();
    const E = S.clone().addScaledVector(n, along).addScaledVector(hint, out);
    const H = S.clone().addScaledVector(n, dist);
    // An elbow is a hinge: it bends the forearm forward and nothing else. The shortest turn to each
    // direction bent it sideways too (a second elbow in the forearm), so the upper arm rolls about
    // itself until its hinge lies across the plane of the arm, and the forearm turns about that hinge.
    const u = E.clone().sub(S).normalize(), f = H.clone().sub(E).normalize();
    const turn = new THREE.Quaternion().setFromUnitVectors(a.upDir, u);
    const hinge = a.hinge.clone().applyQuaternion(turn);
    const want = new THREE.Vector3().crossVectors(u, f);
    if (want.lengthSq() > 1e-6) {
      hinge.addScaledVector(u, -hinge.dot(u)).normalize();
      want.normalize();
      const ang = Math.atan2(new THREE.Vector3().crossVectors(hinge, want).dot(u), hinge.dot(want));
      turn.premultiply(new THREE.Quaternion().setFromAxisAngle(u, ang));
    }
    const upWorld = turn.clone().multiply(a.upRest);
    const bent = a.loDir.clone().applyQuaternion(turn);
    const loWorld = new THREE.Quaternion().setFromUnitVectors(bent, f).multiply(turn).multiply(a.loRest);
    const pq = a.up.parent.getWorldQuaternion(new THREE.Quaternion());
    const upLocal = pq.clone().invert().multiply(upWorld);
    a.up.quaternion.slerp(upLocal, w);
    a.up.updateWorldMatrix(false, false);
    const uq = a.up.getWorldQuaternion(new THREE.Quaternion());
    a.lo.quaternion.slerp(uq.invert().multiply(loWorld), w);
    // Where the fingers point, if it matters. The shortest turn from the T-pose keeps the palm down.
    if (spec.fingers) {
      a.lo.updateWorldMatrix(false, false);
      const lq = a.lo.getWorldQuaternion(new THREE.Quaternion()).invert();
      const want = new THREE.Quaternion().setFromUnitVectors(a.haDir, new THREE.Vector3(...spec.fingers).normalize()).multiply(a.haRest);
      a.ha.quaternion.slerp(lq.multiply(want), w);
    }
    return T;
  }

  handAt(side) { return this.sides[side]?.ha.getWorldPosition(new THREE.Vector3()) || null; }
}

// How far down the arms can hang on this body without the hands going into the hips. Bodies differ too
// much for one angle: measure the hip width from the vertices the hips and thighs actually move (so long
// hair doesn't count), take the arm's length, and leave a small gap. Measured in the T-pose it loads in.
const HANG_MOST = 1.4, HANG_LEAST = 1.22, HAND_GAP = 0.09; // of the arm's length: half a hand, and a little air
function armHang(vrm) {
  const raw = (b) => vrm.humanoid?.getRawBoneNode(b);
  const norm = (b) => vrm.humanoid?.getNormalizedBoneNode(b);
  const hips = raw('hips'), arm = norm('rightUpperArm'), fore = norm('rightLowerArm'), hand = norm('rightHand');
  if (!hips || !arm || !fore || !hand) return { hang: 1.32, halfWidth: 0.15, waist: 0.13 };
  vrm.scene.updateMatrixWorld(true);
  const at = (o) => o.getWorldPosition(new THREE.Vector3());
  const body = new Set([hips, raw('leftUpperLeg'), raw('rightUpperLeg')].filter(Boolean));
  const centre = at(hips).x;
  const hipY = at(hips).y;
  const band = Math.max(0.05, at(raw('head') || hips).y - hipY) * 0.28; // the hips, not the torso or knees
  const a = at(arm), f = at(fore), h = at(hand);
  const length = a.distanceTo(f) + f.distanceTo(h) + 0.08; // to the knuckles
  const v = new THREE.Vector3();
  let halfWidth = 0;
  let waist = 0;
  const torso = new Set([hips, raw('spine'), raw('chest')].filter(Boolean));
  const tall = new THREE.Box3().setFromObject(vrm.scene).getSize(new THREE.Vector3()).y;
  vrm.scene.traverse((m) => {
    if (!m.isSkinnedMesh) return;
    const pos = m.geometry.attributes.position, si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight;
    if (!pos || !si || !sw) return;
    const step = Math.max(1, Math.floor(pos.count / 40000));
    for (let i = 0; i < pos.count; i += step) {
      let best = 0;
      for (let j = 1; j < 4; j++) if (sw.getComponent(i, j) > sw.getComponent(i, best)) best = j;
      const bone = m.skeleton.bones[si.getComponent(i, best)];
      if (!body.has(bone) && !torso.has(bone)) continue;
      v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      // The waist, at the height a hand rests on it.
      if (torso.has(bone) && v.y > hipY + 0.05 * tall && v.y < hipY + 0.11 * tall) waist = Math.max(waist, Math.abs(v.x - centre));
      if (!body.has(bone)) continue;
      if (Math.abs(v.y - hipY) > band) continue;
      halfWidth = Math.max(halfWidth, Math.abs(v.x - centre));
    }
  });
  const reach = (halfWidth + HAND_GAP * length - Math.abs(a.x - centre)) / length;
  const angle = Math.acos(Math.min(1, Math.max(-1, reach)));
  return { hang: THREE.MathUtils.clamp(angle, HANG_LEAST, HANG_MOST), halfWidth, waist: waist || halfWidth };
}

// Dancing in time (BnB #3910 8204/8212): the music's beat from the page's analyser and each clip's tempo from the
// store, shared by every body on the page (a meeting's guests dance to the same song).
export const music = { beat: null, tempo: {} };

// A clip that needs a pole (the store's pole dance): one stands beside the body while it plays.
// The README's spot, avatar at the origin facing +Z, fits only the body it was keyed on (LANAgent
// measured the hands at X -0.28 on a model with 0.81 m hips), so the spot is fitted to each body.
export const POLE_CLIP = /(^|[-_])pole([-_]|$)/;
const POLE_SPOT = new THREE.Vector3(-0.40, 0, 0);
const POLE_SAMPLES = 120;
function makePole() {
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.0225, 0.0225, 3, 24),
    new THREE.MeshStandardMaterial({ color: 0xd9dee4, metalness: 0.55, roughness: 0.3 }));
  pole.name = 'avatarx-pole';
  pole.visible = false;
  pole.frustumCulled = false;
  return pole;
}

const LOWER_BODY = new Set(['hips', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes']);

const IDLE_FADE = 0.25;   // s: one standing or walking loop into the next
export class Motion {
  // opts.load: where this body's clips come from (a meeting guest's own sidecar), else this page's.
  // opts.guest: another agent's body in a meeting; it leaves the page's test hooks to the page's own body.
  constructor(vrm, opts = {}) {
    this.vrm = vrm;
    this.load = opts.load || loadClip;
    const hooks = !opts.guest;
    this.hum = vrm.humanoid;
    const measured = armHang(vrm);
    this.hang = measured.hang;
    this.halfWidth = measured.halfWidth;
    this.waist = measured.waist;
    this.ik = new ArmIK(vrm, measured.waist);
    this.lastReach = {};
    if (hooks) window.__armHang = this.hang;
    this.rest = new Map();
    this.touched = new Set();
    this.hipsRest = this.node('hips')?.position.clone();
    // Each foot and toe bone's height at rest, in the body's own units: the soles are on the floor then.
    {
      const root = vrm.scene, p = new THREE.Vector3();
      root.updateMatrixWorld(true);
      this.soleRest = ['leftFoot', 'rightFoot', 'leftToes', 'rightToes'].map((n) => this.hum.getRawBoneNode(n)).filter(Boolean)
        .map((b) => [b, root.worldToLocal(b.getWorldPosition(p)).y]);
      if (this.soleRest.length < 2) this.soleRest = null;
    }
    this.idleSample = null;
    this.idleT = 0;
    this.idleDur = 0;
    this.talkSample = null;
    this.talkName = '';
    this.talkT = 0;
    this.talkDur = 0;
    this.talkW = 0;
    this.talking = false;  // set by the page while the agent's voice is heard
    this.idleOn = false;
    this.fidget = null;
    this.nextFidget = 3 + Math.random() * 4;
    this.lastFidget = '';
    this.clip = null;      // { action, until, ... }
    this.props = new Props(vrm, (kind, note) => window.__report?.(kind, note));
    this.pole = makePole();
    this.pole.userData.notBody = true;
    this.poleAt = new Map();  // clip name -> [x, z] in the model's own space
    vrm.scene.add(this.pole);
    if (hooks) window.__inTime = () => ({ beat: music.beat && { bpm: +music.beat.bpm.toFixed(1), conf: +music.beat.conf.toFixed(2) }, ...(this.inTime || {}) });
    if (hooks) window.__pole = () => ({ visible: this.pole.visible, x: this.pole.position.x, z: this.pole.position.z, clip: this.clip?.name || null });
    // What is driving the body now: the clip's own time and weight, the idle, a fidget, a gesture.
    // For tests on a real page: world rotations of named bones, the hips' place, and the springs' tips.
    if (hooks) window.__pose = (names) => {
      const q = new THREE.Quaternion(), p = new THREE.Vector3();
      const raw = (b) => this.hum?.getRawBoneNode(b);
      const joints = [...(this.vrm.springBoneManager?.joints || [])].slice(0, 400);
      return { bones: Object.fromEntries(names.map((b) => [b, raw(b) ? raw(b).getWorldQuaternion(q).toArray() : null])),
        hips: raw('hips') ? raw('hips').getWorldPosition(p).toArray() : null,
        springs: joints.map((j) => j.bone.getWorldPosition(new THREE.Vector3()).toArray()) };
    };
    if (hooks) window.__motion = () => ({ clip: this.clip?.name || null, upper: !!this.clip?.upper, t: this.clip?.t ?? null, duration: this.clip?.duration ?? null, actionTime: this.clip ? Math.min(this.clip.t, this.clip.duration) : null,
      weight: this.clip ? smooth(this.clip.t / 0.5) * smooth((this.clip.total - this.clip.t) / 0.6) : 0, total: this.clip?.total ?? null,
      idle: this.idleOn ? this.idleName : null, idleW: this.idleW, talk: this.talkName || null, talkW: +this.talkW.toFixed(3), idleT: this.idleT, hipsQ: this.node('hips')?.quaternion.toArray().map((v) => +v.toFixed(3)), fidget: !!this.fidget, gesture: this.gesture?.name || null,
      eyes: this.vrm.lookAt ? { follow: this.vrm.lookAt.autoUpdate, yaw: +this.vrm.lookAt.yaw.toFixed(2), pitch: +this.vrm.lookAt.pitch.toFixed(2) } : null });
    this.gesture = null;   // { def, t }
    this.thinking = 0;
    this.thinkingOn = false;
    this.t = 0;
    this.shift = 0;
    this.headYaw = 0;
    this.headPitch = 0;
  }

  node(name) { return this.hum?.getNormalizedBoneNode(name) || null; }

  play(name) {
    const def = GESTURES[name];
    if (def) {
      // One motion at a time: a built-in gesture ends a clip (and its pole) rather than layering on it.
      this.clip = null;
      this.gesture = { name, def, t: 0 }; this.lastReach = {}; return true;
    }
    return false;
  }

  // Bones only: the face stays with the mood, the blink and the voice.
  // `alias`: the clip that plays for a name (a gun's part that is on names another hold's clip, parts.js); the name
  // everything else goes by stays the one asked for.
  async boneClip(name) {
    const c = await this.load(this.alias?.(name) || name);
    if (c.fbx) return fitFbx(c.fbx, this.vrm);
    if (!c.vrma) throw new Error(`no animation in clip ${name}`);
    const raw = createVRMAnimationClip(c.vrma, this.vrm);
    return new THREE.AnimationClip(raw.name, raw.duration, raw.tracks.filter((t) => !/morphTargetInfluences|expression/i.test(t.name) && !t.name.includes('VRMExpression') && !t.name.includes('VRMLookAt')));
  }

  // An idle clip the owner chose in Settings loops under everything. Its hips keep their bounce and
  // sway (that is what moves the hair and the body's springs), centred on where this body stands: a
  // clip's own hip height once threw the body 0.56 m up, which was the offset, not the movement.
  // A looping clip's tracks as a standing loop uses them: hips position re-centred on where this body
  // stands, every other position dropped.
  // travel: keep the clip's own path along the floor (a pole routine circles its pole by moving the hips: re-centred,
  // the body spun in place 20-27 cm from it); only the height is re-centred.
  loopTracks(clip, travel = POLE_CLIP.test(clip.name || '')) {
    const rest = this.hipsRest;
    return clip.tracks.flatMap((t) => {
      if (!t.name.endsWith('.position')) return [t];
      if (!rest || !t.name.startsWith(this.node('hips')?.name + '.')) return [];
      const v = t.values, n = v.length / 3, mean = [0, 0, 0];
      for (let i = 0; i < v.length; i++) mean[i % 3] += v[i] / n;
      const at = [rest.x, rest.y, rest.z];
      return [new THREE.VectorKeyframeTrack(t.name, t.times, Array.from(v, (x, i) => (travel && i % 3 !== 1 ? x : x - mean[i % 3] + at[i % 3])))];
    });
  }

  // The same tracks, grounded (#4784 10/30/31/40/42: re-centred on the standing height, a soft-kneed idle floated
  // 6-8 cm and a floor sit stayed at standing height with the legs folded up): the clip is played over one pass on
  // this body, and the hips go down (or up) by however far the lowest sole stays off the floor at its lowest.
  // A sole is where a foot or toe bone is, less its height at rest (soles on the floor at rest).
  groundedTracks(clip, travel) {
    const tracks = this.loopTracks(clip, travel);
    const hipsName = this.node('hips')?.name, hips = tracks.find((t) => t.name === `${hipsName}.position`);
    if (!hips || !this.soleRest) return tracks;
    const root = this.vrm.scene, sample = sampler(new THREE.AnimationClip(clip.name, clip.duration, tracks), root);
    const p = new THREE.Vector3();
    let low = Infinity;
    for (let i = 0; i < GROUND_SAMPLES; i++) {
      sample((clip.duration * i) / GROUND_SAMPLES);
      this.hum.update();
      root.updateMatrixWorld(true);
      for (const [b, rest] of this.soleRest) low = Math.min(low, root.worldToLocal(b.getWorldPosition(p)).y - rest);
    }
    for (const b of Object.keys(this.hum?.humanBones || {})) this.touched.add(b);
    if (!Number.isFinite(low) || Math.abs(low) < 0.003) return tracks;
    const drop = THREE.MathUtils.clamp(low, -0.3, 1.2);
    this.groundDrop = +drop.toFixed(3);
    const v = Float32Array.from(hips.values, (x, i) => (i % 3 === 1 ? x - drop : x));
    return tracks.map((t) => (t === hips ? new THREE.VectorKeyframeTrack(t.name, t.times, v) : t));
  }

  // The talk loop (a store clip like talk-loop): it plays while the agent speaks, blended over the
  // standing pose, and fades back when it stops (operator, 2026-11-11). No clip: nothing changes.
  async useTalk(name) {
    this.talkName = name || '';
    if (!name) { this.talkSample = null; return; }
    const clip = await this.boneClip(name);
    if (this.talkName !== name) return;
    this.talkSample = sampler(new THREE.AnimationClip(clip.name, clip.duration, this.groundedTracks(clip, false)), this.vrm.scene);
    this.talkT = 0;
    this.talkDur = clip.duration;
  }

  async useIdle(name) {
    // The pose last on show (the end of the last frame: called mid-frame, the bones may be half reset), before the new
    // clip is read (reading it samples it onto the bones): the blend's start.
    let from = null;
    if (this.idleWas !== undefined && this.shown?.size) {
      from = new Map([...this.shown].map(([n, q]) => [n, q.clone()]));
      const hips = this.node('hips');
      from.hips = hips && this.shownHips ? [hips, this.shownHips.clone()] : null;
    }
    this.idleName = name || '';
    if (!name) { this.idleSample = null; this.idleOn = false; return; }
    // The loop before goes on while this one loads (dropped first, the body stood a moment in its rest pose).
    const clip = await this.boneClip(name);
    if (this.idleName !== name) return;
    const tracks = this.groundedTracks(clip, POLE_CLIP.test(name));
    this.idleSample = sampler(new THREE.AnimationClip(clip.name, clip.duration, tracks), this.vrm.scene);
    this.idleT = 0;
    this.idleDur = clip.duration;
    // From the pose on show into the new one over IDLE_FADE (the owner, 2026-12-24: "it really makes it seem real when
    // the agent walks over versus glitches around"): the AKM's carry to its walk cut over in one frame, the left
    // forearm 106 degrees. Both are the store's clips; only the change between them is blended.
    if (from) this.idleFade = { from, hips: from.hips, w: 0 };
    this.idleWas = name;
    this.idleOn = true;
  }

  // Where this body's hands hold the pole: the routine sampled on this model, both hands (middle knuckle) on the floor
  // plane each frame, and the vertical axis the nearer hand stays closest to (median over the routine), searched within
  // 0.4 m of the README's spot, 1 cm then 2 mm. (The median of the hand points themselves sat on the arc the hands
  // sweep, not at its middle: 9-12 cm off the grip on the store's Racer bodies.) An axis through the body is never
  // right, nor one the hands never come near: the README's spot stays.
  polePoint(clip) {
    const root = this.vrm.scene;
    const start = root.worldToLocal(POLE_SPOT.clone());
    const bones = ['left', 'right'].map((s) => this.hum.getRawBoneNode(`${s}MiddleProximal`) || this.hum.getRawBoneNode(`${s}Hand`)).filter(Boolean);
    const sample = sampler(clip, root);
    const frames = [], p = new THREE.Vector3();
    for (let i = 0; i < POLE_SAMPLES; i++) {
      sample((clip.duration * i) / POLE_SAMPLES);
      this.hum.update();
      root.updateMatrixWorld(true);
      frames.push(bones.map((b) => { root.worldToLocal(b.getWorldPosition(p)); return [p.x, p.z]; }));
    }
    for (const b of Object.keys(this.hum?.humanBones || {})) this.touched.add(b);
    const near = new Float64Array(frames.length);
    const cost = (cx, cz) => {
      frames.forEach((hs, k) => { near[k] = Math.min(...hs.map(([x, z]) => Math.hypot(x - cx, z - cz))); });
      near.sort();
      return near[near.length >> 1];
    };
    let best = [start.x, start.z], bestC = cost(start.x, start.z);
    for (const [span, step] of [[0.4, 0.01], [0.012, 0.002]]) {
      const [x0, z0] = best;
      for (let dx = -span; dx <= span + 1e-9; dx += step) {
        for (let dz = -span; dz <= span + 1e-9; dz += step) {
          const c = cost(x0 + dx, z0 + dz);
          if (c < bestC) { bestC = c; best = [x0 + dx, z0 + dz]; }
        }
      }
    }
    const body = root.worldToLocal(new THREE.Vector3(0, 0, 0));
    this.poleGrip = bestC;
    return Math.hypot(best[0] - body.x, best[1] - body.z) < 0.15 || bestC > 0.25 ? [start.x, start.z] : best;
  }

  // seconds: the clip goes on for at least that long, in whole passes with no pause between them.
  // opts.hold: no fade at the end, for a clip that ends somewhere else (a turn): its last frame hands over to
  // opts.onEnd, which runs on the frame the clip lets go, so whoever moves the body does it with no visible jump.
  async playClip(name, seconds = 0, opts = {}) {
    const clip = await this.boneClip(name);
    if (POLE_CLIP.test(name) && !this.poleAt.has(name)) this.poleAt.set(name, this.polePoint(clip));
    const at = this.poleAt.get(name);
    if (at) this.pole.position.set(at[0], 1.5, at[1]);
    this.clip = { sample: sampler(clip, this.vrm.scene), fresh: true, t: 0, duration: clip.duration, total: clip.duration * Math.max(1, Math.ceil((seconds || 0) / (clip.duration || 1) - 1e-3)), name, pole: !!at,
      hold: !!opts.hold, onEnd: opts.onEnd || null, upper: !!this.upperOnly?.(name), cut: !!opts.cut };
    this.gesture = null;
    this.fidget = null;  // a fidget begun just before would otherwise play over the clip
  }

  // level: how loud the voice is now, 0..1. look: {x, y} in head-turn terms, -1..1.
  // The pose each frame ends with (what was on show): a new standing or walking loop blends from it.
  update(dt, level, look) {
    const r = this.updatePose(dt, level, look);
    if (this.hum) {
      const shown = (this.shown ||= new Map());
      for (const b of Object.keys(this.hum.humanBones || {})) { const n = this.node(b); if (n) { const q = shown.get(n); if (q) q.copy(n.quaternion); else shown.set(n, n.quaternion.clone()); } }
      const hips = this.node('hips');
      if (hips) (this.shownHips ||= new THREE.Vector3()).copy(hips.position);
    }
    return r;
  }

  updatePose(dt, level, look) {
    dt = Math.min(dt, 0.1);  // a stalled frame (a clip being prepared) must not jump the motion ahead
    this.t += dt;
    const t = this.t;
    // 1. Back to rest.
    for (const name of this.touched) { const n = this.node(name); if (n) n.quaternion.identity(); }
    this.touched.clear();
    // The base under every clip: a clip at full weight overwrites each bone it carries (a store weapon clip carries all of
    // them, so its grip plays as served); this only shows while a clip fades in or out (without it, a T-pose).
    for (const [name, v] of Object.entries(REST)) this.setTo(name, v, 1);
    this.setTo('leftUpperArm', [0.05, -0.12, -this.hang], 1);
    this.setTo('rightUpperArm', [0.05, 0.12, this.hang], 1);
    const hips = this.node('hips');
    if (hips && this.hipsRest) hips.position.copy(this.hipsRest);
    // The standing loop holds still while a clip plays, so the clip blends from one fixed pose and back
    // to it: dropping the loop first passed the arms through the rest pose (a 59-degree jump in one
    // frame), and blending from a loop still moving (Roger Rabbit's elbows) flapped them.
    this.idleW = 1;
    // In time with the music: the clip that is showing (a move, else the standing loop) runs at the beat's rate.
    const playing = this.clip ? this.clip.name : this.idleOn ? this.idleName : '';
    const inTime = beatRate(music.tempo[playing], music.beat, this.clip ? this.clip.t % (this.clip.duration || 1) : this.idleT, performance.now() / 1000);
    this.inTime = playing ? { clip: playing, ...inTime } : null;
    if (this.idleOn) {
      if (!this.clip) this.idleT = this.idleDur > 0 ? (this.idleT + dt * inTime.rate) % this.idleDur : 0;
      this.idleSample?.(this.idleT);
      for (const b of Object.keys(this.hum?.humanBones || {})) this.touched.add(b);
      const f = this.idleFade;
      if (f) {
        f.w = Math.min(1, f.w + dt / IDLE_FADE);
        const k = f.w * f.w * (3 - 2 * f.w);   // eased in and out
        for (const [n, q] of f.from) { const to = n.quaternion.clone(); n.quaternion.copy(q).slerp(to, k); }
        if (f.hips) { const to = f.hips[0].position.clone(); f.hips[0].position.copy(f.hips[1]).lerp(to, k); }
        if (f.w >= 1) this.idleFade = null;
      }

    }

    // 1b. Talking: the talk loop fades in over the standing pose while the agent speaks, and out after.
    // A move (clip or head gesture) wins over it.
    const wantTalk = this.talking && this.talkSample && !this.clip && !this.gesture;
    this.talkW += ((wantTalk ? 1 : 0) - this.talkW) * Math.min(1, dt * 3);
    if (this.talkSample && this.talkW > 0.002) {
      const base = [];
      for (const b of Object.keys(this.hum?.humanBones || {})) {
        const n = this.node(b);
        if (n) base.push([b, n, n.quaternion.clone()]);
      }
      const hipsBase = hips?.position.clone();
      this.talkT = this.talkDur > 0 ? (this.talkT + dt) % this.talkDur : 0;
      this.talkSample(this.talkT);
      for (const [b, n, q0] of base) { n.quaternion.copy(q0.slerp(n.quaternion, this.talkW)); this.touched.add(b); }
      if (hips && hipsBase) hips.position.lerpVectors(hipsBase, hips.position, this.talkW);
    }

    // 2. A clip, faded in and out over the standing pose (the loop's, else the rest pose).
    if (this.clip) {
      const c = this.clip;
      if (c.fresh) c.fresh = false; else c.t += dt * inTime.rate;  // its first frame starts at 0: the frame that prepared it was long
      const ending = c.t >= c.total;
      // A held clip shows fully to its last frame; on the frame it ends, the body is handed back at once (onEnd).
      // opts.cut: taken over from a clip that ended in the same pose (a shot, then its aim): no fade in from the rest pose.
      const fin = c.cut ? 1 : smooth(c.t / 0.5);
      const w = c.hold ? (ending ? 0 : fin) : fin * smooth((c.total - c.t) / 0.6);
      const keep = [];
      for (const b of Object.keys(this.hum?.humanBones || {})) {
        const n = this.node(b);
        if (n) keep.push([b, n, n.quaternion.clone()]);
      }
      const hipsBefore = hips?.position.clone();
      c.sample(c.t >= c.total ? c.duration : c.t % c.duration || 0);
      // A standing clip over a seated body (a sip in the chair, #4784 291) moves it from the waist up: the hips and
      // legs stay where the seat has them.
      for (const [b, n, restQ] of keep) {
        n.quaternion.copy(c.upper && LOWER_BODY.has(b) ? restQ : restQ.slerp(n.quaternion, w));
        this.touched.add(b);
      }
      if (hips && hipsBefore) { if (c.upper) hips.position.copy(hipsBefore); else hips.position.lerpVectors(hipsBefore, hips.position, w); }
      if (ending) {
        this.clip = null;
        try { c.onEnd?.(); } catch (err) { /* whoever moves the body never stops it */ }
      }
    }
    const fin = !this.clip ? 0 : this.clip.cut ? 1 : smooth(this.clip.t / 0.5);
    const clipWeight = !this.clip ? 0 : this.clip.hold ? fin : fin * smooth((this.clip.total - this.clip.t) / 0.6);
    // Props follow whichever clip shows most: a clip, else the talk loop, else the standing loop.
    // A video (propsClipOnly) shows a prop only with its own move: a loop fading in at the end of a
    // spoken line made the mic pop in for a moment (owner, 2026-11-15).
    const active = [];
    if (this.clip) active.push({ name: this.clip.name, weight: clipWeight, t: this.clip.t % this.clip.duration });
    if (!this.propsClipOnly && this.talkName && this.talkSample) active.push({ name: this.talkName, weight: this.talkW, t: this.talkT });
    if (!this.propsClipOnly && this.idleOn && this.idleName) active.push({ name: this.idleName, weight: 1 - clipWeight - this.talkW, t: this.idleT });
    this.lastActive = active;
    try { this.props.update(active, dt); } catch (err) { if (window.__propErr !== err.message) { window.__propErr = err.message; console.warn('props:', err.stack || err.message); } }  // a prop never stops the body
    this.pole.visible = !!this.clip?.pole && !this.roomPole && !this.props.replacesPole(this.clip.name);  // a room's own pole stands in for it
    // A standing clip plays as it was made: nothing in code moves the body over it.
    const life = (1 - clipWeight) * (this.idleOn ? 0 : 1) * (1 - this.talkW);

    // 3. Breath, a slow shift of weight from foot to foot, arms that hang and swing a little.
    const own = life;
    const shift = wob(t, 0.33, 1) + wob(t, 0.13, 0.5);
    if (hips && this.hipsRest) hips.position.x += shift * 0.012 * own;
    this.add('hips', [0, wob(t, 0.21, 0.035) * own, shift * 0.018 * own]);
    this.add('spine', [wob(t, 1.3, 0.008) * own, wob(t, 0.27, 0.02) * own, -shift * 0.012 * own]);
    this.add('chest', [wob(t, 1.3, 0.02) * own, -wob(t, 0.21, 0.015) * own, -shift * 0.012 * own]);
    this.add('head', [wob(t, 0.41, 0.012) * own, wob(t, 0.23, 0.02) * own, wob(t, 0.31, 0.012) * own]);
    this.add('leftUpperArm', [wob(t, 0.73, 0.03) * own, 0, wob(t, 1.3, 0.012) * own + shift * 0.012 * own]);
    this.add('rightUpperArm', [wob(t + 1.3, 0.67, 0.03) * own, 0, wob(t, 1.3, 0.012) * own + shift * 0.012 * own]);
    this.add('leftLowerArm', [0, -wob(t, 0.59, 0.05) * own, 0]);
    this.add('rightLowerArm', [0, wob(t + 2, 0.53, 0.05) * own, 0]);
    this.add('leftHand', [wob(t, 0.47, 0.05) * own, 0, 0]);
    this.add('rightHand', [wob(t + 1, 0.43, 0.05) * own, 0, 0]);

    // 4. Speaking: the head and hands move with the voice.
    if (level > 0.02) {
      const a = level * life;
      this.add('head', [wob(t, 4.3, 0.035) * a, wob(t, 2.1, 0.04) * a, wob(t, 1.7, 0.025) * a]);
      this.add('chest', [wob(t, 3.1, 0.012) * a, wob(t, 1.9, 0.02) * a, 0]);
      this.add('rightLowerArm', [0, (0.25 + wob(t, 3.2, 0.2)) * a, 0]);
      this.add('leftLowerArm', [0, -(0.25 + wob(t, 2.7, 0.2)) * a, 0]);
    }

    // 5. Waiting on a thought: the pose fades in after a moment.
    this.thinking += ((this.thinkingOn ? 1 : 0) - this.thinking) * Math.min(1, dt * 3);
    if (this.thinking > 0.01 && life > 0.5) this.blend(THINK, this.thinking * 0.9);

    // 6. Looking at you, before a gesture so that a nod still reads.
    // In VR the yaw comes as an angle from the body's own facing (look.yaw), up to about 75 degrees: head, then neck,
    // then the upper body. It holds through the seated and talk loops (life is 0 there: the head stayed ahead while
    // the owner sat beside it, #4784 332); only a playing clip fades it.
    const vrYaw = typeof look.yaw === 'number';
    const yaw = vrYaw ? THREE.MathUtils.clamp(look.yaw, -1.65, 1.65) : THREE.MathUtils.clamp(look.x, -1, 1) * 0.5;
    const pitch = THREE.MathUtils.clamp(-look.y, -0.45, 1) * 0.28; // mostly level: little looking up
    const k = Math.min(1, dt * 5);
    this.headYaw += (yaw - this.headYaw) * k;
    this.headPitch += (pitch - this.headPitch) * k;
    const lookLife = vrYaw ? (1 - clipWeight) : life;
    if (vrYaw) {
      // The turn is shared out so the shares add up to the angle, no more: the head, neck and chest shares and the
      // upper body's came to 1.45 times it, and beside you she looked past you, at the bench back (#4784 392).
      const y = this.headYaw * lookLife, body = Math.sign(y) * Math.max(0, Math.abs(y) - 0.5) * 0.4, rest = y - 1.5 * body;
      this.add('head', [this.headPitch * lookLife * 0.8, rest * 0.65, 0]);
      this.add('neck', [this.headPitch * lookLife * 0.2, rest * 0.2, 0]);
      this.add('chest', [0, body + rest * 0.15, 0]);
      this.add('spine', [0, body * 0.5, 0]);
    } else {
      this.add('head', [this.headPitch * lookLife * 0.8, this.headYaw * lookLife * 0.8, 0]);
      this.add('neck', [this.headPitch * lookLife * 0.2, this.headYaw * lookLife * 0.2, 0]);
    }

    // 6b. Aiming up or down at a target (look.aim: its elevation, radians): the upper body leans by it, no more than
    // 40 degrees, the spine and chest sharing it; the arms and the gun are the aim clip's own, carried with the chest.
    this.aimPitch = (this.aimPitch || 0) + ((typeof look.aim === 'number' ? THREE.MathUtils.clamp(look.aim, -0.7, 0.7) : 0) - (this.aimPitch || 0)) * Math.min(1, dt * 4);
    if (Math.abs(this.aimPitch) > 0.005) {
      this.add('spine', [-this.aimPitch * 0.45, 0, 0]);
      this.add('chest', [-this.aimPitch * 0.55, 0, 0]);
    }
    // 6c. Seated, aiming to one side (look.aimYaw, radians from the way the body faces; app.js gameAimAt): the upper
    // body turns to it, up to about 72 degrees, spine, chest and neck sharing it; hips and legs stay in the seat.
    this.aimYaw = (this.aimYaw || 0) + ((typeof look.aimYaw === 'number' ? THREE.MathUtils.clamp(look.aimYaw, -1.25, 1.25) : 0) - (this.aimYaw || 0)) * Math.min(1, dt * 4);
    if (Math.abs(this.aimYaw) > 0.005) {
      this.add('spine', [0, this.aimYaw * 0.45, 0]);
      this.add('chest', [0, this.aimYaw * 0.4, 0]);
      this.add('neck', [0, this.aimYaw * 0.15, 0]);
    }

    // A small unprompted movement now and then, unless something else is going on.
    if (!this.fidget && !this.gesture && !this.clip && !this.idleOn && !this.thinkingOn && level < 0.02) {
      this.nextFidget -= dt;
      if (this.nextFidget <= 0) {
        const names = Object.keys(FIDGETS).filter((n) => n !== this.lastFidget);
        const n = names[Math.floor(Math.random() * names.length)];
        this.lastFidget = n;
        this.fidget = { def: FIDGETS[n], t: 0 };
        this.nextFidget = 5 + Math.random() * 8;
      }
    }
    if (this.fidget) {
      const f = this.fidget;
      f.t += dt;
      const r = f.t / f.def.seconds;
      for (const [b, v] of Object.entries(f.def.pose(Math.min(1, r)))) this.add(b, v);
      if (r >= 1) this.fidget = null;
    }

    // 7. A gesture.
    if (this.gesture) {
      const g = this.gesture;
      g.t += dt;
      const d = g.def.seconds;
      const w = smooth(g.t / 0.3) * smooth((d - g.t) / 0.4);
      this.blend(g.def.pose(g.t / d, g.t), w);
      if (g.t >= d) this.gesture = null;
    }
  }

  setTo(name, v, w) {
    const n = this.node(name);
    if (!n) return;
    this.touched.add(name);
    if (w >= 1) n.quaternion.copy(toQ(v));
    else n.quaternion.slerp(toQ(v), w);
  }

  add(name, v) {
    const n = this.node(name);
    if (!n) return;
    this.touched.add(name);
    n.quaternion.multiply(q.setFromEuler(e.set(v[0], v[1], v[2])));
  }

  blend(pose, w) {
    for (const [b, v] of Object.entries(pose)) if (b !== 'ik') this.setTo(b, v, w);
    if (!pose.ik) return;
    for (const [side, spec] of Object.entries(pose.ik)) {
      this.touched.add(`${side}UpperArm`); this.touched.add(`${side}LowerArm`); this.touched.add(`${side}Hand`);
      const T = this.ik.solve(side, spec, w);
      // Near the peak, record how far the hand is from where it was sent: the tests read this.
      if (T && w > 0.98) this.lastReach[side] = { spec: spec.at, miss: this.ik.handAt(side).distanceTo(T), height: this.ik.height };
    }
  }
}
