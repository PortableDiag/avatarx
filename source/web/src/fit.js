// Fitting a body to a room's prop: a seat's height (the hips to the cushion, the heels to the floor) and a control's
// height (the hands to it). For the page's own body and for a meeting's guests on a room's marks (0.4.57).
import * as THREE from 'three';

/** A fresh state for one body. */
export const fitState = () => ({ seatObj: null, seat: { dy: null, t: 0, a: 0, sign: 0, fwd: null, lift: null }, reach: { t: 0, sum: 0, n: 0, dy: 0 }, seatInfo: null, reachInfo: null });

// A seat's own height (uses.seat_height_m, BnB #3910 8149): the seated clip was made on one body over one seat, so
// on this body over this seat the hips go to seat + 0.2246 × its standing hip height, then both thighs swing down
// (at most 15°) and the knees back by as much, until the heels are on the floor. The pose is rebuilt from rest
// every frame, so this never stacks.
const seatQ = new THREE.Quaternion(), seatX = new THREE.Vector3(1, 0, 0), seatV = new THREE.Vector3();
export function fitUse(F, vrm, motion, roomUse, dt) {
  const seatFit = F.seat, reachFit = F.reach;
  const u = roomUse, seat = u?.seat == null ? NaN : +u.seat;
  if (u?.reach != null && vrm && motion && !motion.clip && motion.idleName === u.play) fitReach(F, vrm, dt, +u.reach); else { reachFit.t = 0; F.reachInfo = null; }
  if (!u || !(seat >= 0 && seat <= 2) || !vrm || !motion || motion.clip || motion.idleName !== u.play) { seatFit.dy = null; seatFit.t = 0; seatFit.fwd = null; seatFit.lift = null; F.seatInfo = null; return; }
  const node = (n) => vrm.humanoid.getNormalizedBoneNode(n);
  const hips = node('hips'), legs = ['left', 'right'].map((s) => [node(`${s}UpperLeg`), node(`${s}LowerLeg`), node(`${s}Foot`)]);
  if (!hips || !motion.hipsRest || legs.some((l) => l.some((b) => !b))) return;
  const k = vrm.scene.scale.y, base = vrm.scene.position.y;
  const standHips = motion.hipsRest.y * k;
  // The ankle's height standing: the rest pose's leg, straight down.
  const ankle = (motion.hipsRest.y + legs[0][0].position.y + legs[0][1].position.y + legs[0][2].position.y) * k;
  vrm.scene.updateMatrixWorld(true);
  const at = (b) => b.getWorldPosition(seatV).y - base;
  // Where the clip puts the hips, measured over its first moments, then held: the clip's own breathing stays.
  if (seatFit.t < 0.4) {
    // The mean over those moments: one frame of a clip that moves is not where it sits.
    if (!seatFit.t) { seatFit.sum = 0; seatFit.n = 0; }
    seatFit.t += Math.max(dt, 1e-3);
    seatFit.sum += at(hips); seatFit.n += 1;
    seatFit.dy = (seat + 0.2246 * standHips - seatFit.sum / seatFit.n) / k;
  } else if (seatFit.lift === null && seatFit.t < 0.7) seatFit.t += Math.max(dt, 1e-3);
  else if (seatFit.lift === null && !u.perch) {
    // The rule above is a body's proportions; the cushion meets its real shape (#4784 30/31: a body sized to the
    // owner in VR sat ~0.15 m over a low seat). Once, after the sit has settled: the underside of the body under each
    // thigh (skin, skirt, whatever is lowest there, as last drawn), and the body lowered or raised until it rests on
    // the seat. At most 25 cm either way.
    seatFit.lift = 0;
    const low = underside(vrm, legs);
    if (low !== null) {
      // A cushion gives a little: the body may sink up to SINK into it; a hover, or a deeper sink, is corrected.
      const over = low - base - seat;  // + floating over the cushion, - sunk into it
      seatFit.lift = THREE.MathUtils.clamp(over > 0.01 ? over : over < -SINK ? over + SINK : 0, -0.25, 0.25);
      seatFit.dy -= seatFit.lift / k;
    }
  }
  hips.position.y += seatFit.dy;
  hips.updateMatrixWorld(true);
  const foot = () => Math.min(...legs.map((l) => at(l[2])));
  const bend = (a) => { for (const [up, low] of legs) { up.quaternion.premultiply(seatQ.setFromAxisAngle(seatX, a)); low.quaternion.premultiply(seatQ.setFromAxisAngle(seatX, -a)); } hips.updateMatrixWorld(true); };
  if (u.perch) { seatFit.a = 0; F.seatInfo = { dy: +(seatFit.dy * k).toFixed(3), deg: 0, heel: +(foot() - ankle).toFixed(3), hips: +at(hips).toFixed(3), perch: true }; return; }
  // Which way lowers the feet, on this rig in this pose: asked every frame (on the first ones the clip is still
  // blending in from standing, where either way lifts the foot).
  { const f0 = foot(); bend(0.05); const f1 = foot(); bend(-0.05); seatFit.sign = f1 < f0 ? 1 : -1; }
  let a = 0;
  const step = (0.5 * Math.PI) / 180, max = (15 * Math.PI) / 180;
  while (foot() > ankle + 0.005 && a < max) { bend(seatFit.sign * step); a += step; }
  // Shins longer than the seat is high: the knees come up instead of the feet going through the floor.
  const up = (40 * Math.PI) / 180;  // knees up as far as a person on a low seat
  while (a <= 0 && foot() < ankle - 0.005 && a > -up) { bend(-seatFit.sign * step); a -= step; }
  seatFit.a = a;
  // A deep seat (an armchair) reaches past the knees: the lowered shins would go through its front. Once the sit has
  // settled, the body slides forward along its thighs, a centimetre at a time (at most 25), until no shin is under
  // the seat, and keeps that: a person on a deep chair sits forward.
  // Checked every half second (the clip blends in from standing at first, and breathes): only ever further forward.
  if (seatFit.fwd === null) { seatFit.fwd = 0; seatFit.next = 0; }
  if (seatFit.fwd) slide(hips, legs, seatFit.fwd);
  seatFit.next -= Math.max(dt, 1e-3);
  if (F.seatObj && seatFit.next <= 0) { seatFit.next = 0.5; seatFit.fwd = forward(F.seatObj, hips, legs, seatFit.fwd); }
  F.seatInfo = { dy: +(seatFit.dy * k).toFixed(3), deg: +((a * 180) / Math.PI).toFixed(1), heel: +(foot() - ankle).toFixed(3), hips: +at(hips).toFixed(3), fwd: +(seatFit.fwd || 0).toFixed(3), lift: seatFit.lift === null ? null : +seatFit.lift.toFixed(3) };
}
const SINK = 0.03;
const fitRay = new THREE.Raycaster(), UP = new THREE.Vector3(0, 1, 0);
// Every layer: a body shown in detail is drawn on the owner's own layer, which a ray of layer 0 never meets; the fit
// found no underside, never lowered her, and she sat 15 cm over the cushion (#4784 390).
fitRay.layers.enableAll();
// The lowest point of the body's surface under the middle of either thigh, world y; null if no ray meets it. The
// meshes are skinned, so this is the pose last drawn.
function underside(vrm, legs) {
  let low = null;
  const meshes = [];
  vrm.scene.traverse((o) => { if ((o.isMesh || o.isSkinnedMesh) && o.visible && !o.userData.shadow) meshes.push(o); });
  for (const [up, low2] of legs) {
    up.getWorldPosition(fv.k); low2.getWorldPosition(fv.f);
    const mid = fv.k.lerp(fv.f, 0.5);
    fitRay.set(mid.clone().setY(mid.y - 0.6), UP); fitRay.far = 0.6;
    // A skinned mesh's stored bounds are its standing pose: a seated thigh is outside them and the ray is skipped.
    const kept = meshes.map((o) => [o.geometry.boundingBox, o.geometry.boundingSphere]);
    for (const o of meshes) { o.geometry.boundingBox = null; if (o.isSkinnedMesh) { o.boundingSphere = null; o.boundingBox = null; } }
    const h = fitRay.intersectObjects(meshes, false)[0];
    meshes.forEach((o, i) => { o.geometry.boundingBox = kept[i][0]; });
    if (h && (low === null || h.point.y < low)) low = h.point.y;
  }
  return low;
}
const fv = { k: new THREE.Vector3(), f: new THREE.Vector3(), h: new THREE.Vector3(), d: new THREE.Vector3() };
// Whether a shin is under the seat: a ray straight up from mid-shin meets it within 60 cm.
function shinUnder(seatObj, legs) {
  return legs.some(([, low, foot]) => {
    low.getWorldPosition(fv.k); foot.getWorldPosition(fv.f);
    fitRay.set(fv.k.lerp(fv.f, 0.5), UP); fitRay.far = 0.6;
    return fitRay.intersectObject(seatObj, true).length > 0;
  });
}
// Moves the hips `m` metres (world) the way the thighs point, along the floor.
function slide(hips, legs, m) {
  hips.getWorldPosition(fv.h);
  fv.d.set(0, 0, 0);
  for (const [, low] of legs) fv.d.add(low.getWorldPosition(fv.k)).sub(fv.h);
  fv.d.y = 0;
  if (fv.d.lengthSq() < 1e-8) return;
  fv.d.setLength(m).add(fv.h);
  hips.position.copy(hips.parent.worldToLocal(fv.d));
  hips.updateMatrixWorld(true);
}
// From `had` metres forward (already applied to the hips), on until no shin is under the seat; the pose is left there.
function forward(seatObj, hips, legs, had) {
  let m = had;
  if (!shinUnder(seatObj, legs)) return m;
  while (m < 0.25 - 1e-6 && shinUnder(seatObj, legs)) { slide(hips, legs, 0.01); m += 0.01; }
  const more = Math.min(0.02, 0.25 - m);  // clear of the edge, as the clip breathes
  if (more > 0) { slide(hips, legs, more); m += more; }
  return m;
}

// A control's own height (uses.reach_height_m, BnB #3910 8166): the clip's hands, measured over its first moments,
// are moved up or down together so they meet the control there; the clip's own hand motion stays, as offsets. Each
// arm reaches by two-bone IK, the elbow bending the way the clip had it, a little out and down; each hand keeps the
// turn the clip gave it.
const ik = { s: new THREE.Vector3(), e: new THREE.Vector3(), h: new THREE.Vector3(), t: new THREE.Vector3(), d: new THREE.Vector3(), p: new THREE.Vector3(), w: new THREE.Vector3(),
  q: new THREE.Quaternion(), qa: new THREE.Quaternion(), qh: new THREE.Quaternion(), qp: new THREE.Quaternion() };
function aimBone(bone, from, to, want) {
  // Turn `bone` (in world) so the direction from..to becomes from..want.
  const a = ik.d.copy(to).sub(from).normalize(), b = ik.w.copy(want).sub(from).normalize();
  if (a.lengthSq() < 1e-8 || b.lengthSq() < 1e-8) return;
  ik.q.setFromUnitVectors(a, b);
  bone.getWorldQuaternion(ik.qa); bone.parent.getWorldQuaternion(ik.qp);
  bone.quaternion.copy(ik.qp.invert().multiply(ik.q.multiply(ik.qa)));
  bone.updateMatrixWorld(true);
}
function fitReach(F, vrm, dt, reach) {
  const reachFit = F.reach;
  const node = (n) => vrm.humanoid.getNormalizedBoneNode(n);
  const arms = ['left', 'right'].map((s) => [s, node(`${s}UpperArm`), node(`${s}LowerArm`), node(`${s}Hand`)]);
  const hips = node('hips');
  if (!hips || arms.some((a) => a.slice(1).some((b) => !b))) return;
  vrm.scene.updateMatrixWorld(true);
  const base = vrm.scene.position.y;
  const handY = () => arms.reduce((t, a) => t + a[3].getWorldPosition(ik.h).y - base, 0) / 2;
  if (reachFit.t < 0.4) {
    if (!reachFit.t) { reachFit.sum = 0; reachFit.n = 0; }
    reachFit.t += Math.max(dt, 1e-3);
    reachFit.sum += handY(); reachFit.n += 1;
    reachFit.dy = reach - reachFit.sum / reachFit.n;
  }
  const hq = hips.getWorldQuaternion(ik.qp).clone();
  let worst = 0;
  for (const [side, up, low, hand] of arms) {
    const S = up.getWorldPosition(ik.s).clone(), E = low.getWorldPosition(ik.e).clone(), H = hand.getWorldPosition(ik.h).clone();
    const T = H.clone().add(new THREE.Vector3(0, reachFit.dy, 0));
    const a = S.distanceTo(E), b = E.distanceTo(H);
    let d = S.distanceTo(T);
    const dir = T.clone().sub(S).normalize();
    d = Math.min(Math.max(d, Math.abs(a - b) + 1e-4), (a + b) * 0.999);
    const x = (a * a - b * b + d * d) / (2 * d), h = Math.sqrt(Math.max(0, a * a - x * x));
    // The bend: the clip's own elbow, nudged out (the body's side) and down.
    const out = new THREE.Vector3(side === 'left' ? 1 : -1, 0, 0).applyQuaternion(hq);
    const pole = E.clone().sub(S).addScaledVector(dir, -E.clone().sub(S).dot(dir)).normalize().multiplyScalar(1).addScaledVector(out, 0.35).add(new THREE.Vector3(0, -0.35, 0));
    pole.addScaledVector(dir, -pole.dot(dir)).normalize();
    const want = S.clone().addScaledVector(dir, x).addScaledVector(pole, h);
    const turn = hand.getWorldQuaternion(new THREE.Quaternion());
    aimBone(up, S, E, want);
    const E2 = low.getWorldPosition(new THREE.Vector3()), H2 = hand.getWorldPosition(new THREE.Vector3());
    aimBone(low, E2, H2, S.clone().addScaledVector(dir, d));
    // The hand as the clip turned it, in the world.
    hand.parent.getWorldQuaternion(ik.qp);
    hand.quaternion.copy(ik.qp.invert().multiply(turn));
    hand.updateMatrixWorld(true);
    worst = Math.max(worst, hand.getWorldPosition(ik.h).distanceTo(T));
  }
  F.reachInfo = { dy: +reachFit.dy.toFixed(3), hands: +handY().toFixed(3), err: +worst.toFixed(3) };
}
