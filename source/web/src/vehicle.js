// Vehicles he gets into and drives (#4784 796). A class is a model (build) and its handling numbers (CLASSES).
// The first was a clear cube with a chair. The second (the owner, 2026-12-18: "it should have the ability to drive on
// the ground, fly in the air and float in the water and go under water. like a ufos/spaceship. you can toggle it from
// drive to fly to water mode"): a saucer under a clear dome with two seats in front and two behind, in three modes:
// - drive: four wheels fold out from under it, headlights, each wheel on its own spring over the ground it is on;
// - fly: the wheels fold away, flying lights (red to its left, green to its right, a white strobe, a glow under it),
//   and the right stick climbs and dives;
// - water: four pods come out round it, each lit, and it floats on the water; the right stick takes it under and up.
// In VR only. It lives in the space that holds his rig and the room (h.space()), so it keeps its place when the room
// is turned. No ray meets it (its own box is asked: hitBy).
// How it moves is real physics (vehsim.js, the owner 2026-12-19: "incredibly realistic ... slop won't be accepted"):
// its wheels on springs with tyres that grip and slide, an electric motor and brakes, thrusters that lean it to fly,
// buoyancy and pods in the water, its hull against the room. His view goes with its seat and its heading, never its
// pitch and roll (the horizon stays level for him: a tilting horizon is what makes a rider sick).
import * as THREE from 'three';
import { VehSim } from './vehsim.js';
import { SAUCER, storeSpec } from './vehspecs.js';

export const CLASSES = {
  // Seats: [x, z] on its deck, he drives from the first (front left). deck: the deck's height over its hull's bottom.
  craft: { title: 'Saucer', max: 10, reverse: 3, accel: 4, brake: 7, turn: 1.2, seat: 0.42, deck: 0.55, size: [3.4, 2.2, 3.4],
    seats: [[-0.42, -0.3], [0.42, -0.3], [-0.42, 0.55], [0.42, 0.55]], roles: ['driver', 'passenger', 'passenger', 'passenger'], modes: ['drive', 'fly', 'water'], phys: SAUCER,
    ride: 0.58, wheel: 0.3, strut: 0.4 },
};
const clamp = THREE.MathUtils.clamp;
const BURN_EVERY_S = 3;   // (a burning vehicle: 1 hp lost each this many seconds)
export const MODES = { drive: 'Drive', fly: 'Fly', water: 'Water' };
const EYES = 0.78;   // seated eyes above the seat
const ease = (t) => t * t * (3 - 2 * t);

// A store vehicle (an item of kind "vehicle", components.vehicle v1) from its model: the model turned half round so
// its front is our -Z, its spec from the store's figures with its wheels and seats where its nodes are, and the nodes
// the drawing moves (each wheel's spin and spring, each steered wheel's knuckle, the steering wheel).
// The saucer's plasma gun, as a store mount (turret and weapon): bolts of plasma that burst a little where they land.
export const CRAFT_GUN = {
  id: 'plasma',
  turret: {
    nodes: { root: 'plasma_mount', yaw: 'plasma_yaw', pitch: 'plasma_pitch', recoil: 'plasma_barrel', muzzles: ['plasma_muzzle'] },
    aim: { yaw_limits_deg: [-120, 120], pitch_limits_deg: [-30, 40], rest_pitch_deg: 0 },
    control: { manned: {} }, fire: { recoil_s: 0.06 }, heat: { per_shot: 0.035, cool_per_s: 0.25, overheat_lockout_s: 2 },
  },
  weapon: { rate: 6, range_m: 300, damage: { type: 'energy', base: 45 }, tracer: { color_rgba: [0.49, 1, 0.6, 1] },
    projectile: { speed_mps: 140 }, explosive: { blast_radius_m: 1.2 } },
};

// A vehicle's windows drawn see-through (the owner, 2026-12-24: "some vehicles I can't see through the windshield"):
// store models name them glass/window/windshield/canopy, and some are opaque (BRDM-2), blended at full opacity
// (M-ATV) or drawn by transmission (P6 ATAV, cloudy from inside). Lights' and screens' glass is left as it is.
const WINDOW = /glass|window|prozor|fenster|vetro|vidrio|wind.?shield|wind.?screen|canopy|visor/i, NOT_WINDOW = /light|lamp|head|tail|mirror|mfd|display|gauge|dial|lens/i;
export function clearWindows(model) {
  const seen = new Set(), named = new Set();
  // A window is known by its material's name, or by its mesh's: some models name the material by a texture hash
  // ("f0a7f92f.dds", the GAZ-66: every window black, he drove with the door open, 2026-12-25) and the mesh glass_LOD0.
  // Off a mesh's name, only its one material or its blended ones (a door's glass, never the door's paint).
  model.traverse((o) => {
    if (!o.isMesh) return;
    const nm = `${o.name || ''} ${o.parent?.name || ''}`;
    if (!WINDOW.test(nm) || NOT_WINDOW.test(nm) || /frame|wiper|trim|seal|rubber|wipe/i.test(nm)) return;
    const mats = (Array.isArray(o.material) ? o.material : [o.material]).filter(Boolean);
    for (const m of mats) if ((mats.length === 1 || m.transparent) && !/paint|metal|body|frame/i.test(m.name || '')) named.add(m);
  });
  model.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!m || seen.has(m) || NOT_WINDOW.test(m.name || '') || !(WINDOW.test(m.name || '') || named.has(m))) continue;
      seen.add(m);
      if (m.transparent && m.opacity <= 0.45 && !m.transmission) continue;   // already see-through
      m.transparent = true; m.opacity = Math.min(m.transparent && m.opacity < 1 ? m.opacity : 1, 0.28);
      if ('transmission' in m) m.transmission = 0;
      m.depthWrite = false;
      if ('roughness' in m) m.roughness = Math.min(m.roughness, 0.1);
      if ('metalness' in m) m.metalness = Math.min(m.metalness, 0.2);
      m.needsUpdate = true;
    }
  });
}

// A steering wheel turns about its column, through its middle (the owner, 2026-12-25: "when steering some steering
// wheels instead of rotating they pivot and flip all weird"). Most store wheels say +Y, but many models' wheel lies
// across another of its node's axes, or tilted in the mesh itself. A round wheel's column is found from its own shape:
// the way its points spread least (its rim spreads two ways alike), signed as the store's axis, about the middle of
// its points. A handlebar (a bar, not round) keeps the store's axis about its node.
function rimOf(o, given, ratio) {
  const pts = [], v = new THREE.Vector3();
  o.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(o.matrixWorld).invert(), k = new THREE.Matrix4();
  o.traverse((m) => {
    const pos = m.isMesh && m.geometry?.attributes?.position;
    if (!pos) return;
    k.multiplyMatrices(inv, m.matrixWorld);
    const step = Math.max(1, Math.floor(pos.count / 4000));
    for (let i = 0; i < pos.count; i += step) pts.push(v.fromBufferAttribute(pos, i).applyMatrix4(k).clone());
  });
  const out = { o, baseQ: o.quaternion.clone(), base: o.position.clone(), axis: given.clone().normalize(), ratio, pivot: null };
  if (pts.length < 12) return out;
  const c = pts.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(pts.length);
  const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of pts) { const d = [p.x - c.x, p.y - c.y, p.z - c.z]; for (let r = 0; r < 3; r++) for (let q = 0; q < 3; q++) C[r][q] += d[r] * d[q]; }
  const { vals, vecs } = eigen3(C);
  const ord = [0, 1, 2].sort((a, b) => vals[b] - vals[a]), [l1, l2, l3] = ord.map((i) => vals[i]);
  // Round (a rim, its spokes and hub: its two widest spreads alike, flat across them), or flat (a yoke). A handlebar
  // (a bar: its least spread is not the way it turns) keeps the store's axis.
  if (/handle|bar\b/i.test(o.name)) return out;
  if (!(l1 > 0 && ((l2 / l1 > 0.55 && l3 / l2 < 0.6) || (l2 / l1 > 0.14 && l3 / l2 < 0.3)))) return out;
  const ax = new THREE.Vector3(...vecs[ord[2]]).normalize();
  if (ax.dot(out.axis) < 0) ax.negate();
  // Its middle: halfway across its rim each way in its own plane (the points' mean leans to the spokes and hub).
  const mid = c.clone();
  for (const i of [ord[0], ord[1]]) {
    const e = new THREE.Vector3(...vecs[i]).normalize();
    let lo = Infinity, hi = -Infinity;
    for (const p of pts) { const t = v.copy(p).sub(c).dot(e); if (t < lo) lo = t; if (t > hi) hi = t; }
    mid.addScaledVector(e, (lo + hi) / 2);
  }
  out.axis = ax; out.pivot = mid;
  return out;
}
// The eigenvalues and eigenvectors (columns, as rows here) of a symmetric 3x3 (Jacobi).
function eigen3(A) {
  const a = A.map((r) => r.slice()), V = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 24; sweep++) {
    let off = 0; for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) off += a[p][q] * a[p][q];
    if (off < 1e-18) break;
    for (let p = 0; p < 3; p++) for (let q = p + 1; q < 3; q++) {
      if (Math.abs(a[p][q]) < 1e-15) continue;
      const th = (a[q][q] - a[p][p]) / (2 * a[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), cs = 1 / Math.sqrt(t * t + 1), sn = t * cs;
      for (let r = 0; r < 3; r++) { const x = a[r][p], y = a[r][q]; a[r][p] = cs * x - sn * y; a[r][q] = sn * x + cs * y; }
      for (let r = 0; r < 3; r++) { const x = a[p][r], y = a[q][r]; a[p][r] = cs * x - sn * y; a[q][r] = sn * x + cs * y; }
      for (let r = 0; r < 3; r++) { const x = V[r][p], y = V[r][q]; V[r][p] = cs * x - sn * y; V[r][q] = sn * x + cs * y; }
    }
  }
  return { vals: [a[0][0], a[1][1], a[2][2]], vecs: [0, 1, 2].map((i) => [V[0][i], V[1][i], V[2][i]]) };
}

export function buildStore(item, model, label, clips = []) {
  const v = item?.vehicle || item?.components?.vehicle;
  if (!v || !model) return null;
  clearWindows(model);
  const g = new THREE.Group(), inner = new THREE.Group();
  inner.rotation.y = Math.PI; inner.add(model); g.add(inner);
  g.updateMatrixWorld(true);
  const node = (n) => (n ? model.getObjectByName(n) || model.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(String(n))) : null);
  const at = (n) => { const o = node(n); return o ? g.worldToLocal(o.getWorldPosition(new THREE.Vector3())) : null; };
  const phys = storeSpec({ ...v, title: label }, at);
  // Each wheel's node, where it sits and how it is turned now, and our up in its parent's own frame (scale and all).
  const upIn = (o) => { const pa = o.parent; const a = pa.worldToLocal(new THREE.Vector3()), b = pa.worldToLocal(new THREE.Vector3(0, 1, 0)); return b.sub(a); };
  const axis = (x) => ({ '+X': [1, 0, 0], '-X': [-1, 0, 0], '+Y': [0, 1, 0], '-Y': [0, -1, 0], '+Z': [0, 0, 1], '-Z': [0, 0, -1] }[String(x || '+X').toUpperCase()] || [1, 0, 0]);
  const wheels = phys.wheels.map((w) => {
    const def = (v.wheels || []).find((x) => x.node === w.node) || {}, s = node(def.steer_node);
    // (A wheel the sim made up, a plane's or a helicopter's gear with no node of its own in the model: an empty in
    // its place, so it is moved like the rest and nothing is drawn.)
    let o = node(w.node);
    if (!o) { o = new THREE.Object3D(); o.name = `${w.node}~sim`; o.position.set(-w.at[0], w.at[1], -w.at[2]); g.add(o); o.updateMatrixWorld(true); }
    return { o, base: o.position.clone(), baseQ: o.quaternion.clone(), up: upIn(o), axis: new THREE.Vector3(...axis(def.spin_axis)), ang: 0,
      s, sBaseQ: s?.quaternion.clone() || null, sUp: s ? s.parent.worldToLocal(new THREE.Vector3(0, 1, 0)).sub(s.parent.worldToLocal(new THREE.Vector3())).normalize() : null };
  });
  const sw = node(v.steering?.wheel_node);
  const seats = (v.seats || []).map((x) => ({ x, p: at(x.node), eye: at(x.eye_node) })).filter((x) => x.p);
  const drv = seats.find((x) => x.x.role === 'driver') || seats[0];
  const order = drv ? [drv, ...seats.filter((x) => x !== drv)] : seats;
  const d = phys.size_m;
  const c = {
    title: label, store: true, size: [d[0], d[1], d[2]], modes: phys.modes || ['drive'], boat: !!phys.boat, phys,
    // [x, z, y] of each seat's cushion; his eyes over it by the model's own eye node.
    seats: order.map((x) => [x.p.x, x.p.z, x.p.y]),
    // An enclosed seat (exposed false: a mech's cockpit in its torso, #3910 10361): his eyes at its eye node itself,
    // ahead of the cushion as the model has it (over the cushion they were 0.4 m back, inside the mech's armour).
    eyeOff: order.map((x) => (x.x.exposed === false && x.eye ? [x.eye.x - x.p.x, x.eye.z - x.p.z] : null)),
    // Each seat's role (driver, passenger, gunner, commander...), from the store's seats.
    roles: order.map((x) => String(x.x.role || x.x.id || 'passenger')),
    seat: 0, deck: 0, eyes: drv?.eye ? Math.max(0.5, drv.eye.y - drv.p.y) : EYES,
    // What it takes (store: health, armor, ram), for crash and attack damage.
    health: v.health || null, armor: v.armor || null, ram: v.ram || null,
  };
  // The driver's hands on its wheel: the model's grip points for them (the seat's ik: hand_l, hand_r).
  // The ik's names first, then as the model has them (the jeep's seat says steering_rim_l, its model has rim_l).
  const grip = (n, side) => node(n) || (n && node(String(n).replace(/^steering_/, ''))) || node(`rim_${side}`) || node(`steering_rim_${side}`);
  const grips = drv ? [grip(drv.x.ik?.hand_l, 'l'), grip(drv.x.ik?.hand_r, 'r')] : [null, null];
  // Its doors, hatches and the jeep's windshield (the store's hatches: node, axis, open_deg, open_s): each turns on its
  // own hinge (the node is at the hinge) from shut to open (the owner, 2026-12-21: "be able to drop the windshield on
  // this jeep").
  const hatches = (v.hatches || []).map((x) => { const o = node(x.node); return o && { id: String(x.id), kind: String(x.kind || 'hatch'), o, baseQ: o.quaternion.clone(), axis: new THREE.Vector3(...axis(x.axis)), deg: Number(x.open_deg) || 90, s: Math.max(0.1, Number(x.open_s) || 0.6), lift: Math.min(0.5, Math.max(0, Number(x.lift_m) || 0)), basePos: o.position.clone(), k: 0, want: 0 }; }).filter(Boolean);
  // Its implements (the store's vehicle.implements, #3910 10261: a dozer's blade, a plow, a bucket, a ripper): each
  // node turns about its own origin (the arm's hinge) about axis, from raise_deg (carried, for driving) to lower_deg
  // (its edge on level ground) in travel_s; held at any angle between. It starts carried.
  const implementsL = (v.implements || []).slice(0, 4).map((x) => { const o = node(x.node); if (!o) return null; const raise = Number(x.raise_deg) || 0, lower = Number(x.lower_deg) || 0;
    return { id: String(x.id), kind: String(x.kind || 'blade'), o, baseQ: o.quaternion.clone(), axis: new THREE.Vector3(...axis(x.axis)), raise, lower, rate: Math.abs(lower - raise) / Math.max(0.2, Number(x.travel_s) || 3), seat: x.seat || 'driver', push: Number(x.push_n) || 0, ang: raise, want: raise, drawn: null }; }).filter(Boolean);
  // A boat's rudder (turns about its own up by the rudder's angle) and its helm (the coxswain's wheel: helm_ratio times
  // the rudder's angle about helm_axis, + left), BnB #3910 10212.
  const rn = node(v.boat?.rudder_node), hn = v.boat?.helm_node && v.boat?.helm_axis && v.boat?.helm_ratio ? node(v.boat.helm_node) : null;
  const rudder = rn ? { o: rn, baseQ: rn.quaternion.clone(), up: upIn(rn).normalize() } : null;
  const helm = hn ? { o: hn, baseQ: hn.quaternion.clone(), axis: new THREE.Vector3(...axis(v.boat.helm_axis)), ratio: +v.boat.helm_ratio } : null;
  // Its dry volumes (BnB #3910 10213, the owner's rule: water never inside a boat hull): closed meshes that are never
  // drawn and meet nothing. Each draws depth only, after the room's solid things and before its water, so water
  // behind it (inside the hull, seen from outside) is never drawn; and its box in the boat's frame, for clipping the
  // water away when the eye is inside one (a cabin, a tub), where depth cannot do it.
  const dryMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: true, side: THREE.FrontSide });
  const dry = [];
  for (const n of (Array.isArray(v.boat?.dry_volume) ? v.boat.dry_volume : []).slice(0, 16)) {
    const o = node(n);
    if (!o) continue;
    o.updateWorldMatrix(true, true);
    const inv = new THREE.Matrix4().copy(g.matrixWorld).invert(), box = new THREE.Box3();
    o.traverse((m) => { if (m.isMesh) { m.material = dryMat; m.renderOrder = 5; m.castShadow = false; m.receiveShadow = false; m.userData.dry = true; m.raycast = () => {}; m.geometry.computeBoundingBox(); box.union(m.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld))); } });
    if (!box.isEmpty()) dry.push({ o, box });
  }
  // A motorcycle's rear end (store 0.130.2, #3910 10273): the swingarm (arm_node) turns about its own +X so the wheel's
  // middle rides the suspension; each chain run turns about its own origin (the front sprocket) by the arm's change of
  // angle; the shock's spring aims its +Y at its mount and stretches along it by its length now over its rest length.
  // A wheel under its arm is carried by it, not moved itself.
  const V3 = THREE.Vector3;
  // (Store 0.130.6, #3910 10291: one left and one right unsteered wheel may share an arm, a beam axle, which follows
  // their mean travel; arm_axis "+Z" is a side wheel's wishbone, hinged about its own +Z, the wheel's upright (its
  // steer node, else the wheel) turned back by the arm's angle to stay parallel; arm_links, the upper wishbone, turn
  // about their own origins by the same angle.)
  const armOf = new Map();
  phys.wheels.forEach((w, i) => {
    const def = (v.wheels || []).find((x) => x.node === w.node) || {}, arm = node(def.arm_node), wo = wheels[i]?.o;
    if (!arm || !wo) return;
    let L = armOf.get(arm);
    if (!L) {
      const pa = arm.parent, axL = new V3(...axis(def.arm_axis || '+X'));
      const ax = axL.clone().applyQuaternion(arm.quaternion).normalize();
      const localAx = (o) => axL.clone().transformDirection(arm.matrixWorld).applyQuaternion(o.getWorldQuaternion(new THREE.Quaternion()).invert()).normalize();
      const runs = [...(def.chain_runs || []), ...(def.arm_links || []).slice(0, 2)].map(node).filter(Boolean).map((o) => ({ o, baseQ: o.quaternion.clone(), ax: localAx(o) }));
      const sp = node(def.shock_node), mt = node(def.shock_mount);
      let shock = null;
      if (sp && mt) {
        const d0 = sp.parent.worldToLocal(mt.getWorldPosition(new V3())).sub(sp.position);
        if (d0.length() > 1e-4) shock = { o: sp, mt, baseQ: sp.quaternion.clone(), baseS: sp.scale.clone(), d0: d0.clone().normalize(), L0: d0.length() };
      }
      L = { arm, baseQ: arm.quaternion.clone(), axL, ax, up: upIn(arm), wheels: [], centres: [], runs, shock, ang: 0, wishbone: String(def.arm_axis || '').toUpperCase().endsWith('Z'), localAx };
      armOf.set(arm, L);
    }
    let under = false; for (let x = wo.parent; x; x = x.parent) if (x === arm) under = true;
    wheels[i].carried = under;
    L.wheels.push(i); L.centres.push(arm.parent.worldToLocal(wo.getWorldPosition(new V3())).sub(arm.position));
    // A wishbone's upright: turned back by the arm's angle about the same axis (in the upright's own frame).
    if (L.wishbone) { const up = wheels[i].s || wo; wheels[i].upright = { o: up, ax: L.localAx(up) }; }
  });
  const links = [...armOf.values()].map((L) => ({ ...L, r0: L.centres.reduce((a, c) => a.add(c), new V3()).multiplyScalar(1 / L.centres.length) }));
  // Its side stand (two_wheel.stand_node about stand_axis): the store models it up, folded for riding, and stand_deg
  // turns it down to the ground parked (#3910 10279, every two_wheel they ship). stand_rest "down": the other way.
  const tw = v.two_wheel || {}, stO = node(tw.stand_node), restUp = tw.stand_rest !== 'down';
  const stand = stO ? { o: stO, baseQ: stO.quaternion.clone(), ax: new V3(...axis(tw.stand_axis)), deg: Number(tw.stand_deg) || 0, restUp, k: 0 } : null;
  // Its moving parts by the store's animated block (#3910 10281, the Mi-24): rotors spun by the rotor's rpm, its gear
  // turned up about its axis as it retracts, its control surfaces by the stick (input pitch: forward and back).
  const An = v.animated || {};
  const rotors = (An.rotors || []).map((x) => { const o = node(x.node); return o && { o, baseQ: o.quaternion.clone(), ax: new V3(...axis(x.axis || '+Y')), idle: +x.rpm_idle || 0, max: +x.rpm_max || 300, ang: 0 }; }).filter(Boolean);
  const gearL = (An.landing_gear || []).map((x) => { const o = node(x.node); return o && { o, baseQ: o.quaternion.clone(), ax: new V3(...axis(x.axis || '+X')), deg: +x.retract_deg || 80, s: Math.max(0.5, +x.retract_s || 4), k: 0 }; }).filter(Boolean);
  const surfaces = (An.control_surfaces || []).map((x) => { const o = node(x.node); const lim = x.limit_deg || [-15, 15]; return o && { o, baseQ: o.quaternion.clone(), ax: new V3(...axis(x.axis || '+X')), input: x.input || 'pitch', lo: +lim[0], hi: +lim[1], k: 0 }; }).filter(Boolean);
  // Its props (animated.props: a submarine's screw, a plane's propeller): idle to their rpm_max by the throttle, eased
  // over spin_up_s; a submarine's dive planes (submarine.dive_plane_nodes) about their own +X by the sim's planes.
  const propsL = (An.props || []).map((x) => { const o = node(x.node); return o && { o, baseQ: o.quaternion.clone(), ax: new V3(...axis(x.axis || '+Z')), idle: +x.rpm_idle || 0, max: +x.rpm_max || 300, up: Math.max(0.3, +x.spin_up_s || 3), f: 0, ang: 0 }; }).filter(Boolean);
  const planesL = (v.submarine?.dive_plane_nodes || []).map((n) => { const o = node(n); return o && { o, baseQ: o.quaternion.clone() }; }).filter(Boolean);
  // Its lights (bnb-vehicle lights, #3910 10592): each one's lenses, by its nodes' meshes and/or a material's name, made
  // its own (a copy, so another of the same car is not lit with it) and lit by their glow (emissive) only: a light added
  // or taken away in a room rebuilds every shader in it (seconds of freeze in VR), and a lit lens reads as a lamp.
  // mode steady | strobe (hz) | alternate (its nodes in two halves, or nodes as two lists, by turns); action siren |
  // lights | brake | reverse | always.
  const lightsL = (Array.isArray(v.lights) ? v.lights : []).map((L, k) => {
    const groups = Array.isArray(L.nodes?.[0]) ? L.nodes : [L.nodes || []];
    const meshesOf = (names) => { const out = []; for (const n of names || []) node(n)?.traverse((o) => { if (o.isMesh) out.push(o); }); return out; };
    let sets = groups.map(meshesOf);
    if (L.material) { const byMat = []; model.traverse((o) => { if (o.isMesh && [].concat(o.material).some((m) => m?.name === L.material)) byMat.push(o); }); if (!sets.flat().length) sets = [byMat]; else sets = sets.map((s0) => s0.length ? s0 : byMat); }
    if ((L.mode === 'alternate') && sets.length === 1 && sets[0].length > 1) { const all = sets[0]; sets = [all.slice(0, Math.ceil(all.length / 2)), all.slice(Math.ceil(all.length / 2))]; }
    // Its colour: one [r,g,b], one a side ([[r,g,b], [r,g,b]], a police bar's red and blue), or none: the lens glows in
    // its own colour (its emissive map, else its base map times its colour, lit white; else its colour).
    const rgb = (c) => (Array.isArray(c) && c.length >= 3 && c.slice(0, 3).every((x) => Number.isFinite(+x)) ? new THREE.Color(+c[0], +c[1], +c[2]) : null);
    const cols = Array.isArray(L.color?.[0]) ? L.color.map(rgb) : [rgb(L.color)];
    const mats = sets.map((ms) => {
      const out = [];
      for (const o of ms) {
        const own = [].concat(o.material).map((m) => (L.material && m?.name !== L.material ? m : m?.isMaterial && 'emissive' in m ? (m.userData.lampOf === k ? m : Object.assign(m.clone(), { userData: { ...m.userData, lampOf: k } })) : m));
        o.material = Array.isArray(o.material) ? own : own[0];
        for (const m of own) if (m?.userData?.lampOf === k && !out.some((x) => x.m === m)) out.push({ m, e0: m.emissive.clone(), i0: m.emissiveIntensity ?? 1 });
      }
      return out;
    });
    // (Its own colour: an emissive map lit white; with none, its base map as the glow (the same texture, no new
    // sampler a shader would be rebuilt for: three draws an emissive map only when one was there from the start).)
    mats.forEach((ms, gi) => { const c = cols[gi] || cols[0]; for (const q of ms) q.on = c ? c.clone() : q.m.emissiveMap ? new THREE.Color(1, 1, 1) : (q.m.color?.clone() || new THREE.Color(1, 1, 0.9)); });
    if (!mats.flat().length) return null;
    return { name: String(L.name || `light${k}`), mode: ['steady', 'strobe', 'alternate'].includes(L.mode) ? L.mode : 'steady', hz: Math.max(0.2, Math.min(15, +L.hz || 2)), action: String(L.action || 'lights'), glow: Math.max(0.5, Math.min(20, +L.intensity || 4)), mats, lit: null };
  }).filter(Boolean);
  const parts = { lights: lightsL, g, wheels, grips, hatches, implements: implementsL, links, stand, rotors, props: propsL, planes: planesL, gear: gearL, surfaces, rudder, helm, dry, rim: sw ? rimOf(sw, new THREE.Vector3(...axis(v.steering?.wheel_axis || '+Y')), v.steering?.ratio || 15) : null, rest: phys.rest_m };
  // A walker's legs (a store mech): its own walk and idle clips, the walk at the speed it goes over the pace it was made
  // for (forward or back), so its planted feet stay where they are on the ground; idle standing.
  if (phys.walk && clips.length) {
    const by = (n) => clips.find((c) => c.name === n) || clips.find((c) => c.name.toLowerCase().includes(n));
    const mixer = new THREE.AnimationMixer(model), wk = by(phys.walk.clip.walk), id = by(phys.walk.clip.idle);
    parts.walker = { mixer, walk: wk && mixer.clipAction(wk), idle: id && mixer.clipAction(id), mps: phys.walk.clip.walk_mps, w: 0 };
    for (const x of [parts.walker.walk, parts.walker.idle]) if (x) { x.play(); x.setEffectiveWeight(0); }
  }
  return { c, parts, g };
}

function seatMesh(flat, c, x, z) {
  const g = new THREE.Group(), box = (a, b, d, m) => new THREE.Mesh(new THREE.BoxGeometry(a, b, d), m);
  const seat = box(0.5, 0.08, 0.5, flat(0x3a4a66)); seat.position.set(0, c.seat - 0.04, 0);
  const back = box(0.5, 0.62, 0.08, flat(0x2c3950)); back.position.set(0, c.seat + 0.31, 0.27);
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, c.seat - 0.08, 12), flat(0x10151f)); post.position.set(0, (c.seat - 0.08) / 2, 0);
  g.add(seat, back, post); g.position.set(x, c.deck || 0.05, z);
  return g;
}

// The saucer: its hull's bottom at its own y 0 (the wheels reach below that), its front -Z.
export function buildCraft(c) {
  const g = new THREE.Group(), body = new THREE.Group(); g.add(body);
  const flat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.35, ...o });
  const glow = (color) => new THREE.MeshStandardMaterial({ color: 0x111111, emissive: color, emissiveIntensity: 2.2, roughness: 0.4 });
  const R = c.size[0] / 2, deck = c.deck;
  // The hull: a lathe of its outline, a rim round its widest part.
  const outline = [[0, 0], [0.9, 0.02], [1.45, 0.14], [R, 0.33], [R - 0.06, 0.42], [1.35, deck], [0, deck]].map(([x, y]) => new THREE.Vector2(x, y));
  const hull = new THREE.Mesh(new THREE.LatheGeometry(outline, 48), flat(0xc3cede, { metalness: 0.3, roughness: 0.4, side: THREE.DoubleSide }));
  const rim = new THREE.Mesh(new THREE.TorusGeometry(R - 0.02, 0.035, 8, 64), glow(0x7fe3ff)); rim.rotation.x = Math.PI / 2; rim.position.y = 0.34;
  const deckM = new THREE.Mesh(new THREE.CircleGeometry(1.36, 48), flat(0x1b2433)); deckM.rotation.x = -Math.PI / 2; deckM.position.y = deck + 0.005;
  // The dome, clear, over all four seats.
  const domeGeo = new THREE.SphereGeometry(1.36, 40, 20, 0, Math.PI * 2, 0, Math.PI / 2);
  const dome = new THREE.Mesh(domeGeo, new THREE.MeshBasicMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.1, side: THREE.DoubleSide, depthWrite: false }));
  dome.scale.y = 1.05; dome.position.y = deck; dome.renderOrder = 5;
  const domeRing = new THREE.Mesh(new THREE.TorusGeometry(1.36, 0.025, 8, 64), glow(0x7fe3ff)); domeRing.rotation.x = Math.PI / 2; domeRing.position.y = deck + 0.01;
  // Its dash in front of the driver: says the mode.
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
  const dashTex = new THREE.CanvasTexture(cv); dashTex.colorSpace = THREE.SRGBColorSpace;
  const dash = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 0.175), new THREE.MeshBasicMaterial({ map: dashTex }));
  dash.position.set(0, deck + 0.72, -0.95); dash.rotation.x = -0.5;
  const dashStand = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.7, 0.12), flat(0x2c3950)); dashStand.position.set(0, deck + 0.35, -1.0);
  body.add(hull, rim, deckM, dome, domeRing, dashStand, dash);
  for (const [x, z] of c.seats) body.add(seatMesh(flat, c, x, z));
  // Its force field (the owner, 2026-12-24: "add a force field to it that can be toggled on/off (off by default)"): a
  // faint bubble round all of it that stops what is shot or struck at it from outside, a ripple where it lands. No ray
  // meets it (his own aim and rounds go out through it).
  const fieldMat = new THREE.MeshBasicMaterial({ color: 0x66ccff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending });
  const field = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), fieldMat);
  field.scale.set(R + 0.45, deck + 1.9, R + 0.45); field.position.y = 0.55; field.visible = false; field.renderOrder = 6;
  field.userData.dry = true; field.raycast = () => {};
  body.add(field);
  // Drive: four wheels, each on a strut that folds up under the hull (t 0) and down (t 1), and two headlights.
  const wheels = [];
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const pivot = new THREE.Group(); pivot.position.set(x * 1.15, 0.12, z * 1.15);
    // Down, the tyre's bottom is ride below the hull: 0.12 - strut - wheel.
    const strut = new THREE.Mesh(new THREE.BoxGeometry(0.08, c.strut, 0.08), flat(0x444c5c)); strut.position.y = -c.strut / 2;
    const hub = new THREE.Group(); hub.position.y = -c.strut;
    const tyre = new THREE.Mesh(new THREE.CylinderGeometry(c.wheel, c.wheel, 0.2, 24), flat(0x15181f, { metalness: 0.1, roughness: 0.9 }));
    tyre.rotation.z = Math.PI / 2;
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(c.wheel * 0.55, c.wheel * 0.55, 0.21, 16), flat(0xc0c8d8, { metalness: 0.9, roughness: 0.2 })); cap.rotation.z = Math.PI / 2;
    const spin = new THREE.Group(); spin.add(tyre, cap);
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.05, c.wheel * 1.6), flat(0x7a8496)); spin.add(spoke);
    hub.add(spin); pivot.add(strut, hub); pivot.userData = { x, z, side: x, spin, hub, strut, comp: 0 };
    body.add(pivot); wheels.push(pivot);
  }
  const headL = new THREE.Group();
  for (const x of [-0.45, 0.45]) {
    const lamp = new THREE.Mesh(new THREE.CircleGeometry(0.09, 20), glow(0xfff4d6)); lamp.position.set(x, 0.3, -R + 0.08); lamp.lookAt(x, 0.22, -R - 1);
    headL.add(lamp);
  }
  // No lights of its own (a light added, taken away, shown or hidden rebuilds every material in the room: the saucer
  // froze his headset as it came and at each mode change, 2026-12-25): its headlights borrow a light the page already
  // has, lit on the ground ahead (beamAt, Vehicle.step), and its glows are its glowing parts.
  const beam = null, beamAt = new THREE.Object3D(); beamAt.position.set(0, -0.6, -R - 6); headL.add(beamAt);
  body.add(headL);
  // Fly: red to its left, green to its right, a white strobe at its back, a blue glow under it.
  const flyL = new THREE.Group();
  const nav = (color, x, z) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), glow(color)); m.position.set(x, 0.36, z); return m; };
  const strobe = nav(0xffffff, 0, R - 0.02);
  const under = new THREE.Mesh(new THREE.RingGeometry(0.6, 1.1, 48), new THREE.MeshBasicMaterial({ color: 0x4fa8ff, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }));
  under.rotation.x = Math.PI / 2; under.position.y = -0.01;
  const underLight = null;
  flyL.add(nav(0xff2a2a, -R + 0.02, 0), nav(0x2aff5a, R - 0.02, 0), strobe, under);
  body.add(flyL);
  // Water: four pods that come out from under its rim on the diagonals, each with a lit nose and a turning screw.
  const pods = [];
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    const arm = new THREE.Group(), out = new THREE.Vector3(x, 0, z).normalize();
    const pod = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.7, 6, 16), flat(0xf0a020, { metalness: 0.3, roughness: 0.4 }));
    pod.rotation.x = Math.PI / 2;
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), glow(0x3fe0ff)); nose.position.z = -0.55;
    const screw = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.05, 0.03), flat(0x8a8f99)); screw.position.z = 0.6;
    const boom = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.5), flat(0x444c5c)); boom.position.set(-x * 0.2, 0.1, -z * 0.2);
    const podG = new THREE.Group(); podG.add(pod, nose, screw);
    arm.add(podG, boom);
    arm.userData = { out, screw, home: new THREE.Vector3(x * 0.8, 0.14, z * 0.8), far: new THREE.Vector3(x * 1.45, 0.14, z * 1.45) };
    body.add(arm); pods.push(arm);
  }
  const podLight = { visible: false };   // (no light: its noses glow)
  // Its plasma gun (the owner: "saucer needs a primary laser/plasma gun"): a ball turret on the front of its rim,
  // turned and tipped by the driver's look; its nodes as a store turret's (CRAFT_GUN below drives it).
  const gun = new THREE.Group(); gun.name = 'plasma_mount'; gun.position.set(0, 0.3, -(R + 0.02)); gun.rotation.y = Math.PI;
  const gunYaw = new THREE.Group(); gunYaw.name = 'plasma_yaw';
  const gunPitch = new THREE.Group(); gunPitch.name = 'plasma_pitch'; gunPitch.position.y = 0.06;
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.13, 20, 12), flat(0x2c3950));
  const barrel = new THREE.Group(); barrel.name = 'plasma_barrel';
  const tube = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.05, 0.42, 14), flat(0x8a93a6)); tube.rotation.x = Math.PI / 2; tube.position.z = 0.24;
  const coil = new THREE.Mesh(new THREE.TorusGeometry(0.055, 0.014, 8, 20), glow(0x7dff9a)); coil.position.z = 0.36;
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), glow(0x7dff9a)); tip.position.z = 0.45;
  const muzzle = new THREE.Object3D(); muzzle.name = 'plasma_muzzle'; muzzle.position.z = 0.48;
  barrel.add(tube, coil, tip, muzzle); gunPitch.add(ball, barrel); gunYaw.add(gunPitch); gun.add(gunYaw); body.add(gun);
  g.traverse((o) => { o.frustumCulled = false; });
  // The dome lowers into the rim (the owner: "a lower top button for the saucer"): its top, a hatch shut when up.
  const top = { id: 'top', kind: 'canopy', dome, ring: domeRing, k: 0, want: 0, s: 1.4 };
  return { g, body, wheels, headL, beam, beamAt, flyL, strobe, under, underLight, pods, podLight, rim, domeRing, field: { mesh: field, mat: fieldMat, on: false, k: 0, flash: 0, t: 0 }, hatches: [top], dash: { cv, tex: dashTex } };
}

const num = (x, d) => (Number.isFinite(+x) && x !== null && x !== '' ? +x : d);

export class Vehicle {
  // h: { space() -> the group his rig and the room are in (null out of VR), rig() -> his rig, head() -> his headset's
  //      camera, walk(at, step, feet) -> the step the room allows (world), ground(at, feet) -> the solid floor's height
  //      under a world point or null (water is not ground), water(at, y) -> the height of water's top under or over a
  //      world point or null, cast(from, dir, far) -> the room's first surface along a ray, body(seat|null) -> his own
  //      body seated ({pos, yaw, height, top} in the world, kept up to date here) or standing, note(text) }
  constructor(h) {
    this.h = h; this.g = null; this.cls = 'craft'; this.driving = false; this.speed = 0; this.in = { go: 0, steer: 0, rise: 0 };
    this.anchor = null; this.seatObj = null; this.mode = 'drive'; this.t = { wheels: 1, pods: 0 };
    this.clock = 0; this.sim = null; this.yawNow = 0;
    // Held (#4784 836): it stays as it is, the sticks do nothing to it, his hands are free; the left stick pushed all
    // the way for 0.4 s takes it again. Head steering (#4784 835): off unless he turns it on, kept on this device.
    this.hold = false; this.holdPush = 0;
    // How much it is turning, speeding up or slowing, climbing or diving now (0-1): the comfort ring closes with it.
    this.motion = 0; this.lastYaw = 0; this.lastSpeed = 0; this.lastY = 0;
    this._p = new THREE.Vector3(); this._q = new THREE.Quaternion();
    // Who has the wheel: 'owner' (his sticks, his keys) or 'agent' (auto(dt) -> { go, steer, rise }: autopilot.js), and
    // the seat he sits in (0 the driver's; the agent at the wheel puts him in the next).
    this.pilot = 'owner'; this.ownerSeat = 0; this.auto = null;
    try { this.headSteer = localStorage.getItem('avatarx.vehicle.headSteer') === '1'; } catch { this.headSteer = false; }
  }

  setHold(on) {
    this.hold = !!on; this.holdPush = 0; this.in.go = 0; this.in.steer = 0; this.in.rise = 0;
    if (this.sim) { this.sim.v.set(0, 0, 0); this.sim.av.set(0, 0, 0); this.sim.acc = 0; }
    this.speed = 0;
    this.h.note?.(`${this.c.title}: ${this.hold ? 'held where it is (hands free)' : 'his to drive again'}`);
    return this.hold;
  }
  setHeadSteer(on) {
    this.headSteer = !!on;
    try { localStorage.setItem('avatarx.vehicle.headSteer', this.headSteer ? '1' : '0'); } catch { /* private window */ }
    this.h.note?.(`${this.c.title}: head steering ${this.headSteer ? 'on' : 'off'}`);
    return this.headSteer;
  }
  // Seat i's cushion in the world (0 front left: his; 1 front right; 2, 3 behind) and its front's yaw.
  seatAt(i) {
    if (!this.g) return null;
    this.g.updateMatrixWorld(true);
    const [x, z, y] = this.c.seats[i] || this.c.seats[0], e = this.g.matrixWorld.elements;
    return { pos: this.g.localToWorld(new THREE.Vector3(x, y ?? (this.c.deck || 0) + this.c.seat, z)), fwd: new THREE.Vector3(-e[8], 0, -e[10]).normalize() };
  }

  // His hands where the driver's go (the wheel's grip points), world, while he drives a store vehicle; else null.
  grips() {
    const G = this.driving && this.pilot === 'owner' && this.parts?.grips;
    if (!G || !G[0] || !G[1]) return null;
    return G.map((o) => o.getWorldPosition(new THREE.Vector3()));
  }

  get c() { return this.cls === 'store' && this.storeC ? this.storeC : CLASSES[this.cls] || CLASSES.craft; }
  get shown() { return !!this.g?.parent; }
  get craft() { return this.cls !== 'store'; }   // the saucer (its modes); a store vehicle drives only

  // The world as the physics asks it, in the space it lives in (his rig's): rays meet solid things only (a lake's
  // sheet is passed through to its bed; leaves and bodies are not met), and the water's top.
  world() {
    const sp = () => this.g?.parent || this.h.space?.();
    return {
      ray: (from, dir, far, only) => {
        const s = sp(); if (!s || !this.h.cast) return null;
        // Its own matrix and its parents', never the tree under it: in VR the space is the pivot that holds the whole
        // room, and updateMatrixWorld(true) on it for each of a frame's rays was most of a 6 fps frame on rock-hill
        // while driving (the owner, 2026-12-23: "that was really laggy on rock hill").
        s.updateWorldMatrix(true, false);
        let o = s.localToWorld(from.clone()), left = far;
        const d = dir.clone().transformDirection(s.matrixWorld);
        for (let k = 0; k < 3; k++) {
          const hit = this.h.cast(o, d, left, only);
          if (!hit) return null;
          if (hit.water) { o = hit.point.clone().addScaledVector(d, 0.03); left -= hit.distance + 0.03; continue; }
          const qi = s.getWorldQuaternion(new THREE.Quaternion()).invert();
          return { point: s.worldToLocal(hit.point.clone()), normal: hit.normal.clone().applyQuaternion(qi), distance: far - left + hit.distance };
        }
        return null;
      },
      // Anything of the room inside a box of its own frame (box: about its centre of mass, at p turned by q, in the space
      // it lives in). Unsure (no room, no answer from it): yes.
      touches: (box, p, q) => {
        const s = sp(); if (!s || !this.h.touches) return true;
        s.updateWorldMatrix(true, false);
        return this.h.touches(box, new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1)).premultiply(s.matrixWorld));
      },
      water: (at) => {
        const s = sp(); if (!s || !this.h.water) return null;
        const w = s.localToWorld(at.clone()), top = this.h.water(w, w.y + 3);
        return top == null ? null : s.worldToLocal(w.setY(top)).y;
      },
    };
  }

  // In front of him, on the ground there, facing the way he looks. The saucer comes 3.5 m off (it is 3.4 m across).
  // built: a store vehicle (buildStore), else the saucer.
  spawn(cls = 'craft', ahead = 3.5, built = null) {
    const sp = this.h.space?.(), cam = this.h.head?.();
    if (!sp || !cam) return false;
    this.away();
    this.stands = [];
    if (built) { this.cls = 'store'; this.storeC = built.c; this.storeName = cls; this.parts = built.parts; this.g = built.g; } else {
      this.cls = 'craft'; this.storeName = null;
      this.parts = buildCraft(this.c);
      this.g = this.parts.g;
    }
    this.g.traverse((o) => { o.raycast = () => {}; o.userData.vehicle = true; });
    sp.updateWorldMatrix(true, false);
    const e = cam.matrixWorld.elements, hp = new THREE.Vector3(e[12], e[13], e[14]), look = new THREE.Vector3(-e[8], 0, -e[10]);
    if (look.lengthSq() < 1e-6) look.set(0, 0, -1);
    look.normalize();
    const feet = this.h.rig().getWorldPosition(new THREE.Vector3()).y;
    // Somewhere it can stand: the ground under its middle and its four wheels near his own level and flat enough,
    // not over an edge (it would tip off it and fall: it is a real thing now). Ahead first, then round him (a ledge
    // at a cliff's top: behind him), nearer or further, facing the way he looks wherever it is.
    const side = new THREE.Vector3(-look.z, 0, look.x), [w, , d] = this.c.size;
    // A boat goes on water deep enough for its keel, ahead of him first, then round him, out to 80 m.
    if (this.c.boat) {
      const draft = this.c.phys.water.points[0]?.h / 2 || 0.5;
      let on = null;
      for (const dist of [Math.max(ahead, d), 10, 16, 24, 34, 48, 64, 80]) {
        for (const deg of [0, 25, -25, 50, -50, 80, -80, 115, -115, 150, -150, 180]) {
          const dir = look.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(deg));
          const c = hp.clone().addScaledVector(dir, dist);
          const top = this.h.water?.(c.clone().setY(feet), feet + 40);
          if (top == null) continue;
          // Its whole hull afloat: deep enough under its middle, its bow, its stern and both its sides (lying along
          // his look), and water at each of them (not a bank).
          const sideW = new THREE.Vector3(-look.z, 0, look.x);
          const deep = [[0, 0], [0, d / 2 + 1], [0, -d / 2 - 1], [w / 2 + 0.5, 0], [-w / 2 - 0.5, 0]].every(([x, z]) => {
            const q = c.clone().addScaledVector(look, z).addScaledVector(sideW, x);
            const t = this.h.water?.(q.clone().setY(top), top + 1);
            if (t == null || Math.abs(t - top) > 0.5) return false;
            const bed = this.h.ground?.(q.clone().setY(t - 0.05), t - 0.05);
            return bed == null || t - bed >= draft + 0.4;
          });
          if (!deep) continue;
          on = c.setY(top); on.dir = dir; break;
        }
        if (on) break;
      }
      if (!on) { this.h.note?.(`${this.c.title}: no water near him deep enough for it`); this.g = null; this.parts = null; return false; }
      const to = sp.worldToLocal(on.clone().add(look)), p = sp.worldToLocal(on.clone());
      sp.add(this.g);
      this.mode = 'water'; this.t = { wheels: 0, pods: 0 };
      this.sim = new VehSim(this.c.phys, this.world());
      this.sim.place(p, Math.atan2(-(to.x - p.x), -(to.z - p.z)));
      this.hpReset(); this.sync(); this.show();
      this.h.note?.(`${this.c.title}: on the water ${Math.round(on.distanceTo(hp.clone().setY(on.y)))} m from him`);
      return true;
    }
    const solid = (q) => this.h.ground?.(q.clone().setY(feet + 1.2), feet + 0.6);
    let at = null, best = null;
    const turns = [0, 25, -25, 50, -50, 80, -80, 115, -115, 150, -150, 180];
    for (const dist of [ahead, ahead + 1, ahead - 0.5, ahead + 2.5]) {
      for (const deg of turns) {
        const dir = look.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(deg));
        const c = hp.clone().addScaledVector(dir, dist); c.y = feet;
        const gy = solid(c);
        if (gy == null || Math.abs(gy - feet) > 0.8) continue;
        let ok = 0;
        for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, -1.15], [0, 1.15], [-1.15, 0], [1.15, 0]]) {
          const q = c.clone().addScaledVector(side, x * w * 0.45).addScaledVector(look, z * d * 0.45), qy = solid(q);
          if (qy != null && Math.abs(qy - gy) < 0.35) ok++;
        }
        if (!best || ok > best.ok) best = { ok, p: c.clone().setY(gy) };
        if (ok === 8) { at = c.setY(gy); break; }
      }
      if (at) break;
    }
    if (!at) this.h.note?.(`${this.c.title}: no flat ground for it near him; put where it fits best`);
    at ||= best?.p || hp.clone().addScaledVector(look, ahead).setY(feet);
    const to = sp.worldToLocal(at.clone().add(look)), p = sp.worldToLocal(at.clone());
    const yaw = Math.atan2(-(to.x - p.x), -(to.z - p.z));   // its -Z along his look
    sp.add(this.g);
    // (A helicopter flies from its gear: its one mode.)
    // (A plane flies from its wheels, a space craft from its hull: theirs too.)
    const m0 = this.c.phys?.modes?.[0];
    this.mode = m0 === 'heli' || m0 === 'plane' || (m0 === 'fly' && this.c.phys?.fly?.space) ? m0 : 'drive'; this.t = { wheels: 1, pods: 0 };
    this.sim = new VehSim(this.c.phys, this.world());
    this.sim.place(p, yaw);
    this.hpReset();
    this.sync();
    this.show();
    // Built here (the saucer): hidden until the graphics chip has its textures and shaders, then shown. (A store one
    // comes warmed already.)
    if (!built && this.h.warm) { const g = this.g; g.visible = false; this.h.warm(g).catch(() => {}).finally(() => { if (this.g === g) g.visible = true; }); }
    this.h.note?.(`${this.c.title}: put ${ahead} m in front of him`);
    return true;
  }

  // One with no one at the wheel yet (an enemy crew's, #4784, the owner: "have the agent spawn a few enemies in a
  // technical so we can drive around shooting at each other"): built, put in `sp` at the world point `at` (on the
  // ground there), its front along the world direction `look`.
  placeBuilt(name, built, sp, at, look) {
    this.stands = [];
    this.cls = 'store'; this.storeC = built.c; this.storeName = name; this.parts = built.parts; this.g = built.g;
    this.g.traverse((o) => { o.raycast = () => {}; o.userData.vehicle = true; });
    sp.add(this.g); sp.updateWorldMatrix(true, false);
    const p = sp.worldToLocal(at.clone()), to = sp.worldToLocal(at.clone().add(look));
    const m0 = this.c.phys?.modes?.[0];
    this.mode = m0 === 'heli' || m0 === 'plane' || (m0 === 'fly' && this.c.phys?.fly?.space) ? m0 : 'drive'; this.t = { wheels: 1, pods: 0 };
    this.sim = new VehSim(this.c.phys, this.world());
    this.sim.place(p, Math.atan2(-(to.x - p.x), -(to.z - p.z)));
    this.hpReset(); this.sync(); this.show();
    return true;
  }

  // Tests: put it at a world point (its hull's bottom there), facing yaw.
  putAt(at, yaw) {
    if (!this.g || !this.sim) return false;
    const sp = this.g.parent; sp.updateWorldMatrix(true, false);
    const l = sp.worldToLocal(at.clone()); l.y -= this.sim.s.lift;
    this.sim.place(l, yaw ?? this.yawNow);
    this.sync();
    return true;
  }

  away() { if (this.driving) this.leave(); this.h.inOut?.(false, true); if (this.g) this.g.removeFromParent(); this.g = null; this.sim = null; this.speed = 0; }
  clear() { this.driving = false; this.seatObj = null; if (this.g) this.g.removeFromParent(); this.g = null; this.sim = null; this.speed = 0; this.anchor = null; }

  // The ray on it (asked of its own box: nothing else meets it).
  hitBy(ray) {
    if (!this.shown || !ray?.ray) return false;
    this.g.updateMatrixWorld(true);
    const [w, h, d] = this.c.size, inv = new THREE.Matrix4().copy(this.g.matrixWorld).invert(), r = ray.ray.clone().applyMatrix4(inv);
    const p = r.intersectBox(new THREE.Box3(new THREE.Vector3(-w / 2, -0.5, -d / 2), new THREE.Vector3(w / 2, h + 0.05, d / 2)), new THREE.Vector3());
    return !!p && p.distanceTo(r.origin) < 12;
  }

  // Drive, fly or water: what it says is why when it cannot (no water under it).
  setMode(m) {
    if (!MODES[m]) return { ok: false, why: 'no such mode' };
    if (m === this.mode) return { ok: true, mode: m };
    if (m === 'water') {
      const w = this.waterHere();
      if (w == null) { this.h.note?.(`${this.c.title}: water mode refused, no water under it`); return { ok: false, why: 'no water under it: fly or drive it onto water first' }; }
    }
    // Wheels on a lake bed: no. Over water deeper than its wheels, drive waits for land.
    if (m === 'drive') {
      const top = this.waterHere(), sp = this.g.parent, w = sp.localToWorld(this.g.position.clone());
      const bed = top == null ? null : this.h.ground?.(w.clone().setY(top + 0.2), top);
      if (top != null && (bed == null || top - bed > 0.5)) { this.h.note?.(`${this.c.title}: drive mode refused over deep water`); return { ok: false, why: 'deep water under it: fly or swim it to land first' }; }
    }
    const was = this.mode; this.mode = m;
    this.sim?.setMode(m);
    this.show();
    this.h.note?.(`${this.c.title}: ${MODES[was].toLowerCase()} mode to ${MODES[m].toLowerCase()} mode${this.sim?.landing ? ' (landing on its wheels)' : ''}`);
    return { ok: true, mode: m };
  }
  nextMode() {
    if (this.hold) return null;
    const order = this.c.modes;
    for (let k = 1; k < order.length; k++) {
      const m = order[(order.indexOf(this.mode) + k) % order.length];
      if (this.setMode(m).ok) return m;
    }
    return null;
  }

  // Its lights and the dash for the mode (the wheels and pods move to theirs in step).
  show() {
    const P = this.parts;
    if (!P || this.c.store) return;
    P.headL.visible = this.mode === 'drive';
    P.flyL.visible = this.mode === 'fly';
    P.podLight.visible = this.mode === 'water';
    const col = { drive: 0xffd27f, fly: 0x7fe3ff, water: 0x3fe0ff }[this.mode];
    P.rim.material.emissive.setHex(col); P.domeRing.material.emissive.setHex(col);
    const g = P.dash.cv.getContext('2d');
    g.fillStyle = '#05070d'; g.fillRect(0, 0, 256, 64);
    g.fillStyle = `#${col.toString(16).padStart(6, '0')}`; g.font = '700 36px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(MODES[this.mode].toUpperCase(), 128, 34);
    P.dash.tex.needsUpdate = true;
  }

  // He gets in: his eyes where a seated person's are in the front left seat, facing its front; the sticks drive it.
  board(seat = 0) {
    const rig = this.h.rig?.(), cam = this.h.head?.();
    if (!this.shown || !rig || !cam || this.driving || this.wrecked) return false;
    this.ownerSeat = Math.min(seat, this.c.seats.length - 1);
    // Not at the wheel and nobody else on it: nobody drives (it stands on its brakes); he drove it from the back seat.
    this.pilot = this.ownerSeat === 0 ? 'owner' : this.pilot === 'agent' ? 'agent' : 'none';
    if (this.pilot === 'none') this.setHold?.(true);
    const inRig = this.inRig(rig, cam);
    this.anchor = { x: inRig.x, z: inRig.z, eye: inRig.y };
    this.driving = true;
    this.place();
    this.seatObj = { pos: new THREE.Vector3(), yaw: 0, height: this.c.seat, top: null, clip: null };
    this.seatWorld();
    this.h.body?.(this.seatObj);
    this.h.note?.(`${this.c.title}: he got in (${this.ownerSeat ? `seat ${this.ownerSeat + 1}` : 'the driver\'s seat'}, ${MODES[this.mode]?.toLowerCase() || 'drive'} mode)`);
    this.h.inOut?.(true);
    return true;
  }

  // He gets out: standing by its left side, on its ground. It stays where it is (on its brakes, hovering, afloat).
  leave(where = 'side') {
    const rig = this.h.rig?.();
    if (!this.driving) return false;
    this.driving = false; this.seatObj = null; this.pilot = 'owner'; this.ownerSeat = 0; this.auto = null;
    this.h.body?.(null);
    if (rig && this.g) {
      if (where === 'side') {
        const [w, , d] = this.c.size, sp = this.g.parent; sp.updateWorldMatrix(true, false);
        const sides = [[-(w / 2 + 0.6), 0], [w / 2 + 0.6, 0], [0, d / 2 + 0.6], [0, -(d / 2 + 0.6)]].map(([x, z]) => new THREE.Vector3(x, 0, z).applyAxisAngle(new THREE.Vector3(0, 1, 0), this.yawNow));
        const a = sp.localToWorld(this.g.position.clone());
        const clear = (v) => { if (!this.h.walk) return true; const sw = sp.localToWorld(this.g.position.clone().add(v)).sub(a); return this.h.walk(a.clone().setY(a.y + 1.5), sw.clone(), a.y).setY(0).length() > sw.length() * 0.9; };
        const side = sides.find(clear) || sides[0];
        rig.position.set(this.g.position.x + side.x, rig.position.y, this.g.position.z + side.z);
      }
      // On the ground beside it (it may be in the air or on water: where he can stand, else its own level).
      const sp = this.g.parent, at = sp.localToWorld(rig.position.clone().setY(this.g.position.y));
      const gy = this.h.ground?.(at.clone().setY(at.y + 2), at.y + 1);
      rig.position.y = gy != null && this.mode === 'drive' ? sp.worldToLocal(at.setY(gy)).y : this.g.position.y;
      this.h.put?.(sp.localToWorld(rig.position.clone()).y);
    }
    this.h.note?.(`${this.c.title}: he got out${where === 'side' ? '' : ' (stepped out of it)'}`);
    this.h.inOut?.(false);
    return true;
  }

  inRig(rig, cam) {
    const own = this.h.headLocal?.();
    if (own) return own.clone();
    rig.updateWorldMatrix(true, false);
    return rig.worldToLocal(new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld));
  }

  // The sticks, this frame: the left one goes (forward and back), either one steers; the right one, up and down,
  // climbs and dives in the air and dives and comes up in the water. True while he drives.
  stick(hand, x, y) {
    if (!this.driving) return false;
    if (this.pilot !== 'owner') return true;   // a passenger: the sticks are not his to drive with (nor to walk off)
    if (this.hold) {
      // Held: nothing reaches it but the left stick pushed all the way, kept there 0.4 s.
      if (hand === 'left') { this.holdPush = Math.hypot(x, y) > 0.9 ? this.holdPush + (this.dtLast || 0.016) : 0; if (this.holdPush > 0.4) this.setHold(false); }
      return true;
    }
    if (hand === 'left') { this.in.go = Math.abs(y) > 0.15 ? -y : 0; if (Math.abs(x) > 0.25) this.in.steer = x; }
    if (hand === 'right') { if (Math.abs(x) > 0.2) this.in.steer = x; if (Math.abs(y) > 0.3) this.in.rise = -y; }
    return true;
  }

  // The seat nearest a point (world), skipping those in `taken`: where E at its side puts him (the driver's door,
  // the passenger's, the gun's).
  nearestSeat(at, taken = []) {
    let best = null, bd = Infinity;
    for (let i = 0; i < this.c.seats.length; i++) {
      if (taken.includes(i)) continue;
      const s = this.seatAt(i), d = Math.hypot(s.pos.x - at.x, s.pos.z - at.z);
      if (d < bd) { bd = d; best = i; }
    }
    return best;
  }
  role(i) { return this.c.roles?.[i] || (i === 0 ? 'driver' : 'passenger'); }
  // Moved to another seat while in it (the agent takes the wheel; he takes it back): his rig goes there.
  setSeat(i) { this.ownerSeat = Math.max(0, Math.min(i, this.c.seats.length - 1)); if (this.driving) { this.place(); this.seatWorld(); } }
  // The next seat that is not the driver's, after his own, skipping those taken (the owner, 2026-12-22: "make sure
  // theres a way to switch to the next non driver seat in vehicles"); null when there is none free.
  nextSeat(taken = []) {
    const n = this.c.seats.length;
    for (let k = 1; k < n; k++) {
      const i = ((Math.max(this.ownerSeat, 0) - 1 + k) % (n - 1)) + 1;
      if (i !== this.ownerSeat && !taken.includes(i)) return i;
    }
    return null;
  }
  seatLocal() { const [x, z, y] = this.c.seats[this.ownerSeat] || this.c.seats[0]; return new THREE.Vector3(x, y ?? this.c.deck ?? 0, z); }
  // His rig on its seat: where the cushion is now (with its bumps and lean), turned to its heading only.
  place() {
    const rig = this.h.rig(), a = this.anchor, g = this.g;
    rig.rotation.set(0, this.yawNow, 0);
    const off = new THREE.Vector3(a.x, 0, a.z).applyEuler(rig.rotation);
    const eo = this.c.eyeOff?.[this.ownerSeat], local = this.seatLocal().add(new THREE.Vector3(eo?.[0] || 0, this.c.seat, eo?.[1] || 0));
    const cushion = local.applyQuaternion(g.quaternion).add(g.position);
    rig.position.set(cushion.x - off.x, cushion.y + (this.c.eyes ?? EYES) - a.eye, cushion.z - off.z);
  }
  seatWorld() {
    if (!this.seatObj || !this.g) return;
    this.g.updateMatrixWorld(true);
    const e = this.g.matrixWorld.elements;
    this.seatObj.pos.copy(this.g.localToWorld(this.seatLocal()));
    this.seatObj.yaw = Math.atan2(-e[8], -e[10]);
    // Its tilt too: on a hill an upright body went through the side and the roof (the owner, 2026-12-21: "my avatar
    // clips out of vehicles when on hills").
    (this.seatObj.up ||= new THREE.Vector3()).set(e[4], e[5], e[6]).normalize();
  }

  // Water's top under it now (world), else null.
  waterHere() {
    if (!this.g) return null;
    const sp = this.g.parent; sp.updateWorldMatrix(true, false);
    const w = sp.localToWorld(this.g.position.clone());
    return this.h.water?.(w, w.y + 2) ?? null;
  }

  // Its pose from the physics (drawn between its last two steps) and its heading.
  // The room moved (app.js moveRoom: the agent walking slides and turns the room round its own body, and carries his
  // rig with it): it goes with the room too, where it stands, how it is turned, how it moves, and where it last stood.
  // Left behind, a parked one drifted off sideways as the agent walked up beside him, and one he drove was slid out
  // over the room's ground and fell through it (the owner, 2026-12-20, the Quarter-Ton 4x4 in Rock Hill).
  carry(m) {
    if (!this.g?.parent || !this.sim) return;
    const sp = this.g.parent;
    sp.updateWorldMatrix(true, false);
    const L = sp.matrixWorld.clone().invert().multiply(m).multiply(sp.matrixWorld), turn = new THREE.Quaternion();
    L.decompose(new THREE.Vector3(), turn, new THREE.Vector3());
    const sim = this.sim;
    sim.p.applyMatrix4(L); sim.prev.p.applyMatrix4(L);
    sim.q.premultiply(turn).normalize(); sim.prev.q.premultiply(turn).normalize();
    sim.v.applyQuaternion(turn); sim.av.applyQuaternion(turn);
    if (this.safe) { this.safe.p.applyMatrix4(L); this.safe.q.premultiply(turn).normalize(); }
    this.sync();
    // Not a turn or a climb of its own: the comfort ring is not to close for the room moving.
    this.lastYaw = this.yawNow; this.lastY = this.g.position.y;
    this.g.updateMatrixWorld(true);
  }

  sync() {
    this.sim.pose(this._p, this._q);
    this.g.position.copy(this._p); this.g.quaternion.copy(this._q);
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(this._q);
    if (f.x * f.x + f.z * f.z > 1e-6) this.yawNow = Math.atan2(-f.x, -f.z);
    this.speed = this.sim.speed;
  }

  step(dt) {
    this.lightsTick(dt);
    // The saucer's headlights: a light the page has, held on the ground ahead while they are on.
    const P0 = this.parts, lit = !!(this.shown && P0?.beamAt && P0.headL?.visible && this.g?.visible);
    this.h.headlamp?.(lit ? P0.beamAt.getWorldPosition(new THREE.Vector3()) : null);
    if (!this.shown || !this.sim) return;
    this.clock += dt;
    if (this.wrecked) { this.wreckTick(dt); if (!this.shown || !this.sim) return; }
    this.burnTick(dt);
    this.depthTick(dt);
    this.dtLast = Math.min(dt, 0.05);
    const cam = this.h.head?.(), rig = this.h.rig();
    if (this.driving && cam) {
      const inRig = this.inRig(rig, cam);
      if (Math.hypot(inRig.x - this.anchor.x, inRig.z - this.anchor.z) > 0.9) { this.leave('walked'); }
    }
    const his = this.driving && this.pilot === 'owner' && !this.hold;
    const auto = this.pilot === 'agent' && this.auto && !this.hold ? this.auto(dt) : null;
    const input = this.wrecked ? { go: 0, steer: 0, rise: 0, hand: true } : his ? { ...this.in, hand: !!this.hand } : auto ? { go: auto.go || 0, steer: auto.steer || 0, rise: auto.rise || 0, hand: !!auto.hand } : { go: 0, steer: 0, rise: 0, hand: false };
    // A motorcycle or a quad: the up/down of the right stick (Space and Ctrl on the keys) is his weight, forward and
    // back; someone on it rides it (balance, weight), no one on it, it rests on its stand or falls over.
    if (this.sim.s.ride) { input.lean = input.rise || 0; input.rise = 0; input.rider = !!(this.driving || auto); }
    // A helicopter: someone at its controls keeps its engine running (no one: its rotor winds down).
    // (Wrecked, nothing is: its engine is gone, and a helicopter comes down.)
    if (this.sim.s.heli || this.sim.s.plane || this.sim.s.fly?.space) input.pilot = !this.wrecked && !!(this.driving || auto);
    // Head steering, when he has turned it on: his look off its front turns it, his look up or down climbs or dives.
    if (his && this.headSteer && cam) {
      const e = cam.matrixWorld.elements, look = new THREE.Vector3(-e[8], -e[9], -e[10]), f = this.seatAt(0).fwd;
      const off = Math.atan2(f.x * look.z - f.z * look.x, f.x * look.x + f.z * look.z);
      if (Math.abs(off) > 0.25 && !input.steer) input.steer = THREE.MathUtils.clamp((Math.abs(off) - 0.25) * Math.sign(off) * 1.6, -1, 1);
      const up = Math.asin(THREE.MathUtils.clamp(look.y, -1, 1));
      if (this.mode !== 'drive' && Math.abs(up) > 0.3 && !input.rise) input.rise = THREE.MathUtils.clamp((Math.abs(up) - 0.3) * Math.sign(up) * 2, -1, 1);
    }
    // On its wheels it does not drive into water deeper than its wheels, nor over a drop (a cliff's edge, a ledge over
    // 1.2 m): seen ahead by its stopping distance, its motor lets go and it brakes to stop short (the owner's ride is in
    // VR: a fall off a cliff is not a thing to give him by accident). Water mode floats it; fly mode takes it over.
    // (The agent at the wheel always: free on the screen is his to drive off an edge, not its.)
    // Looked for ten times a second, its answer kept between: every frame its 20-odd casts down into the room were most
    // of the vehicle's frame on rock-hill (138 of 192 ms a second, 2026-12-23: "really laggy on rock hill").
    const edgeDue = (this.edgeT = (this.edgeT || 0) - dt) <= 0 || Math.sign(input.go || 0) !== this.edgeSgn;
    if (this.mode === 'drive' && input.go && !this.sim.landing && !this.sim.s.walk && (auto || !this.h.free?.()) && !edgeDue) {
      if (this.edge) input.go = this.speed * Math.sign(input.go) > 0.4 ? -Math.sign(input.go) : 0;
    } else if (this.mode === 'drive' && input.go && !this.sim.landing && !this.sim.s.walk && (auto || !this.h.free?.())) {
      this.edgeT = 0.1; this.edgeSgn = Math.sign(input.go);
      const sp = this.g.parent, sgn = Math.sign(input.go), v = this.speed * sgn;
      const dir = new THREE.Vector3(-Math.sin(this.yawNow), 0, -Math.cos(this.yawNow)).multiplyScalar(sgn);
      const mid = sp.localToWorld(this.g.position.clone()), here = this.h.ground?.(mid.clone().setY(mid.y + 0.8), mid.y + 0.3) ?? null;
      let why = null;
      // Its path: straight on and the way its wheels are turned, its middle and both its sides (a corner swings out).
      const steer = (this.sim.wheels.find((x) => x.angle)?.angle || 0), side = new THREE.Vector3(-dir.z, 0, dir.x), probes = [];
      for (const ahead of [0.3, 0.9, 1.6 + Math.max(0, v) * Math.max(0, v) / 9]) {
        for (const turn of steer ? [0, steer * sgn] : [0]) {
          const d2 = dir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), turn);
          for (const lat of [0, -0.45, 0.45]) probes.push(this.g.position.clone().addScaledVector(d2, this.c.size[2] / 2 + ahead).addScaledVector(side, lat * this.c.size[0]));
        }
      }
      for (const pt of probes) {
        const front = sp.localToWorld(pt);
        const top = this.h.water?.(front, front.y + 1.5), bed = top == null ? null : this.h.ground?.(front.clone().setY(top + 0.2), top);
        if (top != null && (bed == null || top - bed > 0.5)) { why = 'water'; break; }
        // An edge is ground that falls away steeper than a wheel can go down (over 42 degrees from here), or none: a
        // hillside is driven down (Rock Hill's top, 2026-12-20: every slope off it read as a drop and it would not go).
        // Looked for from over a 45 degree rise ahead, and a steep face there (a rock, a bank) is in the way, not a drop:
        // from 1.5 m over it alone, Rock Hill's slopes up from its hollows found no ground and read as an edge, its motor
        // let go and the agent could not drive the truck off (the owner, 2026-12-21: "it needed me to actually drive it").
        if (here != null) {
          const run = Math.hypot(pt.x - this.g.position.x, pt.z - this.g.position.z) - this.c.size[2] / 2 + 0.6;
          let gy = this.h.ground?.(front.clone().setY(here + run + 1.5), here + run);
          if (gy == null) { const c = this.h.cast?.(front.clone().setY(here + run + 40), new THREE.Vector3(0, -1, 0), 400); gy = c && !c.water ? c.point.y : null; }
          // The agent's way is already tested for ledges a square at a time (set.js driveStepper); for it only a cliff
          // (over 2.5 m, or nothing under) stops it: Rock Hill's lumps read as edges and cut its motor on a way it had
          // found clear, ahead and backing, so it rocked where it stood.
          if (gy == null || here - gy > (auto ? Math.max(2.5, run * 1.4) : Math.max(1.2, run * 0.9))) { why = 'edge'; break; }
        }
      }
      if (why) {
        input.go = v > 0.4 ? -sgn : 0;
        if (this.edge !== why) this.h.note?.(`${this.c.title}: stopped at ${why === 'water' ? 'the water (water mode floats it)' : 'an edge (a drop ahead)'}`);
      }
      this.edge = why;
    }
    if (!this.hold) this.sim.update(dt, input);
    // Thrown off it (a bad landing, over on its side, looped): he is off and on the ground beside it, hurt by how
    // fast it was going; it lies where it fell till he picks it up (the reset).
    if (this.sim.crashed && this.driving && this.thrownAt !== this.sim.crashed.t) {
      this.thrownAt = this.sim.crashed.t;
      const c = this.sim.crashed;
      this.h.thrown?.(c.why, c.v);
      this.leave('side');
    }
    this.crashCheck();
    // Where it last stood or floated still: off the edge of the world (nothing under it, 60 m down) it comes back there.
    const sim = this.sim;
    if (sim.sleeping || (Math.abs(sim.speed) < 0.3 && (sim.contacts >= 3 || this.mode !== 'drive'))) this.safe = { p: sim.p.clone(), q: sim.q.clone() };
    // Where it stood on all its wheels and clear (twice a second at most, 2 m apart): a reset's way back.
    this.standT = (this.standT || 0) + dt;
    if (this.standT > 0.5 && this.mode === 'drive' && sim.wheels.every((x) => x.contact)) {
      this.standT = 0;
      const last = this.stands?.at(-1);
      if (!last || Math.hypot(last.x - sim.p.x, last.z - sim.p.z) > 2) {
        const e = new THREE.Euler().setFromQuaternion(sim.q, 'YXZ');
        if (this.clearAt(sim.p, e.y) != null) { (this.stands ||= []).push(sim.p.clone()); if (this.stands.length > 20) this.stands.shift(); }
      }
    }
    if (this.safe && sim.groundY == null && sim.waterTop == null && sim.p.y < this.safe.p.y - 60) {
      sim.p.copy(this.safe.p); sim.q.copy(this.safe.q); sim.v.set(0, 0, 0); sim.av.set(0, 0, 0);
      sim.prev.p.copy(sim.p); sim.prev.q.copy(sim.q); sim.sleeping = false; sim.asleep = 0;
      this.h.note?.(`${this.c.title}: fell off the edge of the room; back where it last stood`);
    }
    this.sync();
    this.animate(dt);
    if (this.driving) {
      const d = Math.max(dt, 1e-3);
      const yawRate = Math.abs(Math.atan2(Math.sin(this.yawNow - this.lastYaw), Math.cos(this.yawNow - this.lastYaw))) / d;
      const accel = Math.abs(this.speed - this.lastSpeed) / d, climb = Math.abs(this.g.position.y - this.lastY) / d;
      // Turning, a change of speed, a climb that is kept up: a bump, a jolt or a slow frame is none of them (the owner,
      // 2026-12-21, on the Proving Ground's rough ground: "a keyhole view when driving the vehicle ... your viewpoint
      // gets smaller": every bump closed it). Each past a dead zone, the climb smoothed over half a second.
      // Each one smoothed over about a second, the climb by its sign (up and down a bump cancel): read a frame at a
      // time, a jeep at 58 km/h over rough ground (its speed and heading jittering a little each bump, its body bouncing)
      // read as hard turns, jolts and climbs and the ring stayed shut to a keyhole (the owner, 2026-12-23, #4784 967:
      // "still a keyhole effect when driving fast").
      const k = Math.min(1, d * 1.2), dy = (this.g.position.y - this.lastY) / d;
      const yawS = Math.atan2(Math.sin(this.yawNow - this.lastYaw), Math.cos(this.yawNow - this.lastYaw)) / d;   // signed: a weave cancels
      this.yawF = (this.yawF || 0) + (yawS - (this.yawF || 0)) * k; void yawRate;
      this.accelF = (this.accelF || 0) + ((this.speed - this.lastSpeed) / d - (this.accelF || 0)) * k;
      this.climbF = (this.climbF || 0) + (dy - (this.climbF || 0)) * k;
      void accel; void climb;
      const want = Math.min(1, Math.max(0, Math.abs(this.yawF) - 0.15) / 0.6 + Math.max(0, Math.abs(this.accelF) - 2.5) / 8 + Math.max(0, Math.abs(this.climbF) - 2) / 6);
      this.motion += (want - this.motion) * Math.min(1, d * (want > this.motion ? 3 : 3));
      this.place();
      this.seatWorld();
    } else this.motion = 0;
    this.lastYaw = this.yawNow; this.lastSpeed = this.speed; this.lastY = this.g.position.y;
    this.lastSteer = input.steer;
    this.in.go = 0; this.in.steer = 0; this.in.rise = 0;
  }

  // The parts in step with the mode and the physics: wheels fold, each on its strut where its spring has it, steered
  // and turning as its tyre rolls (or spins, or locks); pods come out, their screws turn with the thrust; lights.
  animate(dt) {
    const P = this.parts, sim = this.sim;
    if (!P || !sim) return;
    if (this.c.store) { this.animateStore(dt); return; }
    // The force field: fades up and down, shimmers, and flares where a hit lands.
    if (P.field && (P.field.on || P.field.k > 0)) {
      const F = P.field; F.t += dt;
      F.k = F.on ? Math.min(1, F.k + dt / 0.6) : Math.max(0, F.k - dt / 0.4);
      F.flash = Math.max(0, F.flash - dt * 2.5);
      F.mat.opacity = F.k * (0.07 + 0.025 * Math.sin(F.t * 3.1) + 0.35 * F.flash);
      F.mesh.visible = F.k > 0.001;
    }
    // Its top (the dome) lowered into the rim, flattened to its ring, then out of sight; raised again.
    for (const x of P.hatches || []) {
      if (!x.dome || x.k === x.want) continue;
      x.k = x.want > x.k ? Math.min(x.want, x.k + dt / x.s) : Math.max(x.want, x.k - dt / x.s);
      const e = x.k * x.k * (3 - 2 * x.k);
      x.dome.scale.y = 1.05 * (1 - 0.97 * e); x.dome.visible = x.k < 0.999;
    }
    const k = Math.min(1, dt / 0.9);
    const wheelsOut = this.mode === 'drive' || sim.landing;
    this.t.wheels += ((wheelsOut ? 1 : 0) - this.t.wheels) * Math.min(1, k * 3);
    this.t.pods += ((this.mode === 'water' ? 1 : 0) - this.t.pods) * Math.min(1, k * 3);
    const tw = ease(THREE.MathUtils.clamp(this.t.wheels, 0, 1)), tp = ease(THREE.MathUtils.clamp(this.t.pods, 0, 1));
    const top = sim.s.wheels[0]?.at.y ?? -0.13, pivotY = 0.12;
    P.wheels.forEach((wh, i) => {
      const u = wh.userData, sw = sim.wheels[i];
      const L = tw > 0.95 && wheelsOut ? THREE.MathUtils.clamp(sw.len, 0, sim.s.susp.travel) : sim.s.susp.travel * 0.6;
      const reach = pivotY - top + L;     // from the pivot down to the hub
      u.comp = sw.c;
      u.hub.position.y = -reach;
      u.strut.scale.y = reach / this.c.strut; u.strut.position.y = -reach / 2;
      wh.rotation.set(0, wheelsOut ? sw.angle || 0 : 0, (1 - tw) * u.side * (Math.PI / 2) * 0.98);
      wh.scale.setScalar(0.25 + 0.75 * tw);
      u.spin.rotation.x -= (wheelsOut ? sw.spin || 0 : 0) * dt;
      wh.visible = tw > 0.02;
    });
    P.body.rotation.set(0, 0, 0);
    for (const p of P.pods) {
      const u = p.userData; p.position.lerpVectors(u.home, u.far, tp); p.scale.setScalar(0.2 + 0.8 * tp); p.visible = tp > 0.02;
      u.screw.rotation.z += (2 + Math.abs(this.speed) * 3) * dt * (this.mode === 'water' ? 1 : 0);
    }
    P.strobe.visible = this.mode === 'fly' && (this.clock % 1.2) < 0.12;
    P.under.material.opacity = 0.35 + 0.25 * Math.sin(this.clock * 3);
  }

  // A store vehicle's moving nodes: each wheel up and down on its spring (from where the model has it, at rest on its
  // springs), turning as it rolls; each steered wheel's knuckle by its angle; the steering wheel by the road wheels'
  // angle times the ratio (+ left).
  animateStore(dt) {
    const P = this.parts, sim = this.sim, Q = new THREE.Quaternion(), Y = new THREE.Vector3(0, 1, 0);
    if (P.walker) {
      const W = P.walker, v = sim.wv || 0, k = Math.min(1, dt * 5);
      W.w += ((Math.abs(v) > 0.03 ? 1 : 0) - W.w) * k;
      if (W.walk) { W.walk.setEffectiveWeight(W.w); W.walk.timeScale = Math.abs(v) > 0.01 ? v / W.mps : 0; }
      if (W.idle) W.idle.setEffectiveWeight(W.walk ? 1 - W.w : 1);
      W.mixer.update(dt);
    }
    P.wheels.forEach((x, i) => {
      const w = sim.wheels[i];
      if (!w || !x.o) return;
      const lift = THREE.MathUtils.clamp((w.c ?? P.rest) - P.rest, -sim.s.susp.travel, sim.s.susp.travel);
      x.o.position.copy(x.base); if (!x.carried) x.o.position.addScaledVector(x.up, lift);
      x.lift = lift;
    });
    // Each arm (a swingarm, a beam axle on two wheels, a wishbone): its angle from where its wheels' middle sits at
    // rest to where their (mean) travel puts it, about its hinge axis.
    for (const L of P.links || []) {
      const lift = L.wheels.reduce((a, i) => a + (P.wheels[i].lift || 0), 0) / L.wheels.length;
      const r1 = L.r0.clone().addScaledVector(L.up, lift), cr = new THREE.Vector3().crossVectors(L.r0, r1);
      L.ang = Math.atan2(cr.dot(L.ax), L.r0.dot(r1));
      L.arm.quaternion.copy(L.baseQ).multiply(Q.setFromAxisAngle(L.axL, L.ang));
      for (const r of L.runs) r.o.quaternion.copy(r.baseQ).multiply(Q.setFromAxisAngle(r.ax, L.ang));
      const k = L.shock;
      if (k) {
        k.mt.updateWorldMatrix(true, false);
        const d = k.o.parent.worldToLocal(k.mt.getWorldPosition(new THREE.Vector3())).sub(k.o.position), len = d.length();
        if (len > 1e-4) {
          k.o.quaternion.copy(Q.setFromUnitVectors(k.d0, d.divideScalar(len))).multiply(k.baseQ);
          k.o.scale.copy(k.baseS); k.o.scale.y *= len / k.L0;
        }
      }
      for (const i of L.wheels) if (P.wheels[i].upright) P.wheels[i].upright.ang = -L.ang;
    }
    P.wheels.forEach((x, i) => {
      const w = sim.wheels[i];
      if (!w || !x.o) return;
      const back = x.upright && x.upright.o === x.s ? Q.clone().setFromAxisAngle(x.upright.ax, x.upright.ang || 0) : null;
      x.ang += (w.spin || 0) * dt;
      x.o.quaternion.copy(x.baseQ);
      if (x.upright && x.upright.o === x.o) x.o.quaternion.multiply(Q.setFromAxisAngle(x.upright.ax, x.upright.ang || 0));
      x.o.quaternion.multiply(Q.setFromAxisAngle(x.axis, x.ang));
      if (x.s) { x.s.quaternion.copy(x.sBaseQ); if (back) x.s.quaternion.multiply(back); x.s.quaternion.multiply(Q.setFromAxisAngle(x.sUp || Y, w.angle || 0)); }
    });
    // A helicopter's rotors (their rpm: the sim's rotor share of full, an idle turn below it), gear and surfaces.
    if (P.rotors?.length) {
      const f = sim.rotor || 0;
      for (const r of P.rotors) {
        r.ang = (r.ang + (r.max * f / 60) * Math.PI * 2 * dt) % (Math.PI * 2);
        r.o.quaternion.copy(r.baseQ).multiply(Q.setFromAxisAngle(r.ax, r.ang));
      }
    }
    for (const r of P.props || []) {
      const go = sim.in.go || 0, want = this.driving || this.pilot === 'agent' ? Math.abs(go) : 0;
      r.f += clamp(want - r.f, -dt / r.up, dt / r.up);
      r.dir = go < -0.05 ? -1 : go > 0.05 ? 1 : (r.dir || 1);
      r.ang = (r.ang + r.dir * ((r.idle + (r.max - r.idle) * r.f) / 60) * Math.PI * 2 * dt) % (Math.PI * 2);
      r.o.quaternion.copy(r.baseQ).multiply(Q.setFromAxisAngle(r.ax, r.ang));
    }
    for (const x of P.planes || []) x.o.quaternion.copy(x.baseQ).multiply(Q.setFromAxisAngle(new THREE.Vector3(1, 0, 0), sim.planes || 0));
    for (const x of P.gear || []) {
      const want = sim.gearUp ? 1 : 0;
      if (x.k === want) continue;
      x.k = want > x.k ? Math.min(1, x.k + dt / x.s) : Math.max(0, x.k - dt / x.s);
      x.o.quaternion.copy(x.baseQ).multiply(Q.setFromAxisAngle(x.ax, THREE.MathUtils.degToRad(x.deg * x.k)));
    }
    for (const x of P.surfaces || []) {
      // (A plane's elevator by the stick back and forth, Space and Control; its flaps as the sim lowers them.)
      const u = x.input === 'roll' || x.input === 'yaw' ? sim.in.steer || 0 : x.input === 'flaps' ? sim.flaps || 0 : sim.s.plane ? sim.in.rise || 0 : sim.in.go || 0, want = u >= 0 ? u * x.hi : -u * x.lo;
      x.k += (want - x.k) * Math.min(1, dt * 4);
      x.o.quaternion.copy(x.baseQ).multiply(Q.setFromAxisAngle(x.ax, THREE.MathUtils.degToRad(x.k)));
    }
    if (P.stand) {
      // Down when parked (no rider, near still), up when ridden: a quarter second either way.
      const st = P.stand, still = sim.v.length() < 0.6, up = !(still && !this.driving);
      const want = st.restUp ? (up ? 0 : 1) : (up ? 1 : 0);
      if (st.k !== want) {
        st.k = want > st.k ? Math.min(want, st.k + dt / 0.25) : Math.max(want, st.k - dt / 0.25);
        st.o.quaternion.copy(st.baseQ).multiply(Q.setFromAxisAngle(st.ax, THREE.MathUtils.degToRad(st.deg * st.k)));
      }
    }
    for (const x of P.hatches || []) {
      if (x.k === x.want) continue;
      x.k = x.want > x.k ? Math.min(x.want, x.k + dt / x.s) : Math.max(x.want, x.k - dt / x.s);
      const ease = (t) => t * t * (3 - 2 * t);
      // A lift-and-swing hatch (the store's lift_m, a tank's driver lid: up 75 mm, then 56 deg): the first third of its
      // time it rises along the hull's up, then it turns; shutting, it turns back, then lowers.
      let turn = x.k;
      if (x.lift > 0) {
        if (!x.liftV) {
          // The hull's up by lift_m (the model's metres), in the hatch's parent's own frame.
          const par = x.o.parent || this.g; this.g.updateMatrixWorld(true);
          const a0 = this.g.localToWorld(new THREE.Vector3()), a1 = this.g.localToWorld(new THREE.Vector3(0, x.lift, 0));
          x.liftV = par.worldToLocal(a1).sub(par.worldToLocal(a0));
        }
        const L = 1 / 3, up = ease(Math.min(1, x.k / L));
        turn = Math.max(0, (x.k - L) / (1 - L));
        x.o.position.copy(x.basePos).addScaledVector(x.liftV, up);
      }
      const e = ease(turn);
      x.o.quaternion.copy(x.baseQ).multiply(Q.setFromAxisAngle(x.axis, THREE.MathUtils.degToRad(x.deg) * e));
    }
    // Implements: toward the angle wanted at their own pace; his up/down (Space / Control, the right stick) held moves
    // the first one's wanted angle, let go it stays where it is.
    const imps = P.implements || [];
    if (imps.length && this.driving && this.pilot === 'owner' && this.mode === 'drive' && !this.sim?.s?.ride) {
      const u = this.in.rise || 0, x = imps[0];
      if (Math.abs(u) > 0.2) { const lo = Math.min(x.raise, x.lower), hi = Math.max(x.raise, x.lower), toRaise = Math.sign(x.raise - x.lower) || -1; x.want = THREE.MathUtils.clamp(x.ang + toRaise * Math.sign(u) * x.rate * 0.25, lo, hi); }
      else if (this.heldImp) x.want = x.ang;   // let go: it stays where it is
      this.heldImp = Math.abs(u) > 0.2;
    }
    // (By the clock, not the frame's capped step: at a few frames a second its 3.5 s is still 3.5 s.)
    const nowT = performance.now(), rdt = Math.min(2, (nowT - (this.impT ?? nowT)) / 1000); this.impT = nowT;
    for (const x of imps) {
      if (x.ang !== x.want) { const d = x.want - x.ang, st = x.rate * rdt; x.ang = Math.abs(d) <= st ? x.want : x.ang + Math.sign(d) * st; }
      if (x.drawn === x.ang) continue;
      x.drawn = x.ang; x.o.quaternion.copy(x.baseQ).multiply(Q.setFromAxisAngle(x.axis, THREE.MathUtils.degToRad(x.ang)));
    }
    // A boat's rudder and helm follow its rudder's angle (+ left).
    if (P.rudder || P.helm) {
      const r = sim.rudder || 0;
      P.rudderA = (P.rudderA || 0) + (r - (P.rudderA || 0)) * 0.25;
      if (P.rudder) P.rudder.o.quaternion.copy(P.rudder.baseQ).multiply(Q.setFromAxisAngle(P.rudder.up, P.rudderA));
      if (P.helm) P.helm.o.quaternion.copy(P.helm.baseQ).multiply(Q.setFromAxisAngle(P.helm.axis, P.rudderA * P.helm.ratio));
    }
    if (P.rim) {
      const a = sim.wheels.find((w, i) => sim.s.wheels[i].steer && sim.s.wheels[i].front)?.angle || 0;
      const R = P.rim; R.o.quaternion.copy(R.baseQ).multiply(Q.setFromAxisAngle(R.axis, a * R.ratio));
      // About its own middle: its node moved so that point stays put (its node's origin may be off the wheel).
      if (R.pivot) { const sc = R.pivot.clone().multiply(R.o.scale); R.o.position.copy(sc).sub(sc.clone().applyQuaternion(Q)).applyQuaternion(R.baseQ).add(R.base); }
    }
  }

  // Reset (the owner, 2026-12-22: "a reset button to drop the vehicle upright from above like games do when you get
  // stuck/flip/crash"): where it is, its heading kept, level, still, and let fall from a little over the ground there.
  recover() {
    const sim = this.sim;
    if (!this.shown || !sim || !this.g) return { ok: false, why: 'no vehicle out' };
    if (this.wrecked) return { ok: false, why: 'it is wrecked: repair it first' };
    const e = new THREE.Euler().setFromQuaternion(sim.q, 'YXZ');
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(sim.q); fwd.y = 0;
    const yaw = fwd.lengthSq() > 1e-4 ? Math.atan2(fwd.x, fwd.z) : e.y;
    const box = new THREE.Box3().setFromObject(this.g), tall = Math.max(1, box.max.y - box.min.y);
    // A clear place for it (the owner, 2026-12-23: "i got the jeep stuck in a block of cement ... a reset drops it
    // back into the block"): where it is if that is clear, else where it last stood clear, else the nearest clear spot
    // round it. A wall's collider with no top let the ray down through to the ground inside it, and it went back in.
    const spot = this.clearSpot(sim.p, yaw) || { p: sim.p.clone(), g: this.world().ray(sim.p.clone().setY(sim.p.y + 60), new THREE.Vector3(0, -1, 0), 400)?.point.y ?? sim.p.y };
    const moved = Math.hypot(spot.p.x - sim.p.x, spot.p.z - sim.p.z);
    sim.p.x = spot.p.x; sim.p.z = spot.p.z;
    const ground = spot.g;
    sim.q.setFromEuler(new THREE.Euler(0, yaw, 0, 'YXZ'));
    sim.p.y = ground + tall + 1.2;
    this.lastRecover = { moved: +moved.toFixed(2), from: spot.from || 'here' };
    sim.v.set(0, 0, 0); sim.av.set(0, 0, 0);
    sim.prev.p.copy(sim.p); sim.prev.q.copy(sim.q); sim.sleeping = false; sim.asleep = 0;
    this.recovered = (this.recovered || 0) + 1;
    this.sync();
    this.h.note?.(`${this.c.title}: reset upright, dropped from ${(tall + 1.2).toFixed(1)} m over the ground${moved > 0.5 ? `, ${moved.toFixed(1)} m away (${spot.from}: where it was is not clear)` : ''}`);
    return { ok: true, drop: +(tall + 1.2).toFixed(2), moved: +moved.toFixed(2) };
  }

  // Is its box clear at p (its space), turned yaw: ground to drive on under all of it (up-facing, level within a
  // kerb), nothing round it from belly to roof and nothing over it. The ground's height there, or null.
  clearAt(p, yaw) {
    const w = this.world(), [wd, h, l] = this.c.size || [1.8, 1.8, 4], DOWN = new THREE.Vector3(0, -1, 0);
    const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)), side = new THREE.Vector3(fwd.z, 0, -fwd.x);
    const at = (a, b) => p.clone().addScaledVector(side, a * wd / 2).addScaledVector(fwd, b * l / 2);
    const c0 = w.ray(p.clone().setY(p.y + 60), DOWN, 400);
    if (!c0 || c0.normal.y < 0.6) return null;
    const g = c0.point.y;
    for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) {
      const q = at(a * 0.95, b * 0.95), d = w.ray(q.setY(g + 60), DOWN, 400);
      if (!d || d.normal.y < 0.6 || Math.abs(d.point.y - g) > 0.45) return null;
    }
    // Nothing over its cushion: a block whose collider has no top is met from inside by its walls and its roof.
    for (const a of [-0.8, 0, 0.8]) for (const b of [-0.8, 0, 0.8]) if (w.ray(at(a, b).setY(g + 0.35), new THREE.Vector3(0, 1, 0), h + 0.6)) return null;
    for (const y of [0.45, h * 0.8]) {
      const o = p.clone().setY(g + y);
      for (let k = 0; k < 8; k++) {
        const t = (k / 8) * Math.PI * 2, dir = fwd.clone().multiplyScalar(Math.cos(t)).addScaledVector(side, Math.sin(t)).normalize();
        const reach = Math.min(Math.abs((l / 2) / (Math.cos(t) || 1e-6)), Math.abs((wd / 2) / (Math.sin(t) || 1e-6))) + 0.3;
        if (w.ray(o, dir, reach)) return null;
      }
    }
    return g;
  }
  // The nearest clear place: here, else the places it last stood clear (newest first), else rings round it to 18 m.
  clearSpot(p, yaw) {
    let g = this.clearAt(p, yaw);
    if (g != null) return { p: p.clone(), g, from: 'here' };
    for (const st of [...(this.stands || [])].reverse()) { g = this.clearAt(st, yaw); if (g != null) return { p: st.clone(), g, from: 'where it last stood clear' }; }
    for (const r of [3, 5, 8, 12, 18]) for (let k = 0; k < 12; k++) {
      const t = (k / 12) * Math.PI * 2, q = p.clone().add(new THREE.Vector3(Math.sin(t) * r, 0, Math.cos(t) * r));
      g = this.clearAt(q, yaw); if (g != null) return { p: q, g, from: `${r} m round it` };
    }
    return null;
  }

  // Its implements: [{ id, kind, angle_deg, raised, lowered }]; implement(id, 'raise' | 'lower' | degrees) sets where it
  // goes (it travels there at its own pace). Returns { implement, angle_deg, duration_s } as the store's action does.
  implementsList() { return (this.shown && this.parts?.implements || []).map((x) => ({ id: x.id, kind: x.kind, angle_deg: +x.ang.toFixed(1), raised: Math.abs(x.ang - x.raise) < 0.5, lowered: Math.abs(x.ang - x.lower) < 0.5 })); }
  implement(id, to) {
    const L = this.shown && this.parts?.implements || [], x = L.find((h) => h.id === id) || (!id && L.length === 1 ? L[0] : null);
    if (!x) return null;
    const lo = Math.min(x.raise, x.lower), hi = Math.max(x.raise, x.lower);
    x.want = to === 'raise' ? x.raise : to === 'lower' ? x.lower : THREE.MathUtils.clamp(Number(to) || 0, lo, hi);
    this.h.hatchSound?.(x.id, x.kind);
    this.h.note?.(`${this.c.title}: ${x.id} to ${x.want} deg`);
    return { implement: x.id, angle_deg: x.want, duration_s: +(Math.abs(x.want - x.ang) / x.rate).toFixed(2) };
  }

  // Its hatches: [{ id, kind, open }]; hatch(id, open) opens or shuts one (open omitted: the other way), its sound with it.
  // Its force field (the saucer's): on or off, off when it comes out.
  get fieldOn() { return !!(this.shown && !this.wrecked && this.parts?.field?.on); }
  setField(on) {
    const F = this.shown && this.parts?.field; if (!F) return null;
    F.on = on ?? !F.on; this.h.note?.(`${this.c.title}: force field ${F.on ? 'on' : 'off'}`); this.h.fieldSound?.(F.on);
    return F.on;
  }
  // A point (world) inside the bubble; a hit on it: it flares.
  inField(p) {
    const F = this.parts?.field; if (!F || !this.g) return false;
    const l = F.mesh.worldToLocal(p.clone()); return l.length() < 1;
  }
  fieldHit() { const F = this.parts?.field; if (F) { F.flash = 1; this.fieldHits = (this.fieldHits || 0) + 1; } }
  // Where a ray (world) meets the bubble from outside, its distance; else null.
  fieldRay(from, dir, far = 400) {
    const F = this.parts?.field; if (!this.fieldOn || this.inField(from)) return null;
    F.mesh.updateMatrixWorld(true);
    const inv = F.mesh.matrixWorld.clone().invert(), o = from.clone().applyMatrix4(inv), e = from.clone().add(dir.clone().normalize()).applyMatrix4(inv).sub(o);
    const b = o.dot(e), cc = o.dot(o) - 1, aa = e.dot(e), disc = b * b - aa * cc;
    if (disc < 0) return null;
    const t = (-b - Math.sqrt(disc)) / aa;
    return t > 0 && t <= far ? t : null;
  }
  // Its lights: on by their action (the siren, the lights, its brakes, reverse, always), lit steady, flashing or by
  // turns. Only what changed is set, a lens's glow (no light is added: nothing is rebuilt).
  lightsTick(dt) {
    const L = this.shown && this.parts?.lights; if (!L?.length) return;
    this.lampT = (this.lampT || 0) + dt;
    const go = this.sim?.in?.go || 0, v = this.speed || 0;
    const want = { siren: !!this.sirenOn, lights: !!this.lightsOn, always: true, brake: !this.wrecked && (go < -0.05 && v > 0.3 || go > 0.05 && v < -0.3 || !!this.sim?.in?.hand), reverse: !this.wrecked && v < -0.2 };
    for (const x of L) {
      const on = !this.wrecked && !!want[x.action];
      x.mats.forEach((ms, gi) => {
        let lit = on;
        if (on && x.mode === 'strobe') lit = Math.floor(this.lampT * x.hz * 2) % 2 === 0;
        if (on && x.mode === 'alternate') lit = Math.floor(this.lampT * x.hz * 2) % 2 === gi % 2;
        const key = `${gi}`; x.lit ||= {};
        if (x.lit[key] === lit) return;
        x.lit[key] = lit;
        for (const q of ms) { if (lit) { q.m.emissive.copy(q.on); q.m.emissiveIntensity = x.glow; } else { q.m.emissive.copy(q.e0); q.m.emissiveIntensity = q.i0; } }
      });
    }
  }
  lights() { return (this.shown && this.parts?.lights || []).map((x) => ({ name: x.name, action: x.action, mode: x.mode, lit: Object.values(x.lit || {}).some(Boolean) })); }
  hasLight(action) { return (this.shown && this.parts?.lights || []).some((x) => x.action === action); }
  setSiren(on) { this.sirenOn = on ?? !this.sirenOn; this.h.siren?.(this.sirenOn); return this.sirenOn; }
  setLights(on) { this.lightsOn = on ?? !this.lightsOn; return this.lightsOn; }
  hatches() { return (this.shown && this.parts?.hatches || []).map((x) => ({ id: x.id, kind: x.kind, open: x.want > 0.5, ...(x.lift ? { lift_m: x.lift } : {}) })); }
  hatch(id, open) {
    const x = (this.shown && this.parts?.hatches || []).find((h) => h.id === id);
    if (!x) return null;
    x.want = (open ?? x.want < 0.5) ? 1 : 0;
    this.h.hatchSound?.(x.id, x.kind);
    this.h.note?.(`${this.c.title}: ${x.id} ${x.want ? 'opened' : 'shut'}`);
    return x.want > 0.5;
  }

  // --- Damage (the owner, 2026-12-21: "a setting (in ui and watch) to toggle crash and attack damage on vehicles ...
  // vehicles all need to have hp and certain armor"). The store's health (hp, smoke_at, fire_at, on_destroy, burn,
  // crew_exposure), armor by facing (rha_mm, slope_deg, ricochet_deg) and ram (hp_per_kj). h.damageOn(kind) says
  // whether crash or attack damage is on; h.damaged(ev) is told of each step (smoke, fire, wrecked, repaired).
  hpReset() {
    const H = this.c.health || {};
    this.hpMax = Math.max(1, +H.hp || (this.c.store ? 1500 : 2500)); this.hp = this.hpMax;
    this.wrecked = false; this.wreckT = 0; this.stage = 'ok'; this.dmg = { crash: 0, attack: 0, hits: 0, crashes: 0, ricochets: 0 };
  }
  hpInfo() { return this.shown && this.hpMax ? { hp: Math.max(0, Math.round(this.hp)), max: Math.round(this.hpMax), stage: this.stage, wrecked: !!this.wrecked } : null; }
  // Which face a hit comes in on: from a world direction the hit travels along (into it).
  face(dir) {
    const l = dir.clone().normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.yawNow);   // its own frame: -Z front
    const ax = Math.abs(l.x), ay = Math.abs(l.y), az = Math.abs(l.z);
    if (ay > ax && ay > az) return l.y < 0 ? 'top' : 'belly';
    if (az >= ax) return l.z > 0 ? 'front' : 'rear';   // travelling +Z (towards its back) came in on its front
    return 'side';
  }
  // The share of a hit that gets through its armor there: rha (its slope makes it thicker along the hit) against what
  // the round goes through (penetration.armor 0-1 as millimetres; a shaped charge, explosive, far more); a glancing
  // kinetic hit past the ricochet angle bounces off.
  through(face, pen = 0.3, type = 'ballistic', dir = null) {
    const A = this.c.armor || {}, f = A[face];
    const rha = typeof f === 'object' && f ? +f.rha_mm || 0 : +f || 0, slope = typeof f === 'object' && f ? +f.slope_deg || 0 : 0;
    if (dir && (type === 'ballistic' || type === 'energy') && +A.ricochet_deg) {
      const l = dir.clone().normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.yawNow);
      const n = { front: [0, 0, -1], rear: [0, 0, 1], top: [0, 1, 0], belly: [0, -1, 0] }[face] || [Math.sign(l.x) || 1, 0, 0];
      const cosI = Math.abs(l.dot(new THREE.Vector3(...n))), ang = THREE.MathUtils.radToDeg(Math.acos(Math.min(1, cosI))) + slope;
      if (rha > 3 && ang > +A.ricochet_deg) return 0;
    }
    const eff = rha / Math.max(0.2, Math.cos(THREE.MathUtils.degToRad(slope)));
    const goes = 4 + 30 * Math.max(0, Math.min(1, pen)) + (type === 'explosive' ? 60 : 0);
    return Math.max(eff > goes * 1.5 ? 0 : 0.02, Math.min(1, 1 - eff / goes));
  }
  // A hit: hp off, its look and the wreck by what is left.
  damage(amount, kind = 'attack') {
    if (!this.shown || this.wrecked || !(amount > 0) || !this.h.damageOn?.(kind)) return 0;
    this.hp = Math.max(0, this.hp - amount); this.dmg[kind] = (this.dmg[kind] || 0) + amount;
    const H = this.c.health || {}, f = this.hp / this.hpMax;
    const stage = this.hp <= 0 ? 'wrecked' : f <= num(H.fire_at, 0.25) ? 'fire' : f <= num(H.smoke_at, 0.5) ? 'smoke' : 'ok';
    if (stage !== this.stage) { this.stage = stage; this.h.damaged?.({ stage, hp: this.hp, max: this.hpMax }); this.h.note?.(`${this.c.title}: ${stage} (${Math.round(this.hp)}/${this.hpMax} hp)`); }
    if (this.hp <= 0) this.wreck();
    return amount;
  }
  // On fire it burns on by itself, 1 hp every few seconds till it blows up (the owner, 2026-12-23: "when a vehicle
  // reaches the point where its on fire, have it slowly lose 1 hp every few seconds like a real fire burning, before
  // the vehicle breaks/explodes"). Water over its hull puts it out where the store says water does (burn.
  // extinguished_by_water): back to smoking, at the hp it had.
  burnTick(dt) {
    if (this.stage !== 'fire' || this.wrecked || !this.shown) { this.burnT = 0; return; }
    const B = this.c.health?.burn || {};
    if (B.extinguished_by_water !== false && this.sim && (this.sim.wading?.() || 0) > 0.5) {
      this.stage = 'smoke'; this.burnT = 0;
      this.h.damaged?.({ stage: 'smoke', hp: this.hp, max: this.hpMax, doused: true });
      this.h.note?.(`${this.c.title}: the water put its fire out (${Math.round(this.hp)}/${this.hpMax} hp)`);
      return;
    }
    this.burnT = (this.burnT || 0) + Math.min(dt, 1);
    while (this.burnT >= BURN_EVERY_S && this.stage === 'fire' && !this.wrecked) { this.burnT -= BURN_EVERY_S; this.burn(1); }
  }
  // A submarine past its rated depth: a warning once; past its crush depth its hull gives, hp off faster the deeper.
  depthTick(dt) {
    const sim = this.sim; if (!sim?.s?.water?.sub || this.wrecked) return;
    if (sim.overDepth && !this.overWarned) { this.overWarned = true; this.h.note?.(`${this.c.title}: past its rated depth (${sim.s.water.sub.max_depth} m); its hull gives at ${sim.s.water.sub.crush_depth} m`); }
    if (!sim.overDepth) this.overWarned = false;
    if (sim.crushing > 0 && this.h.damageOn?.('crash') !== false) this.burn(this.hpMax * 0.04 * (1 + sim.crushing / 20) * Math.min(dt, 0.25));
  }
  // Fire's own hp off: as a hit, but not stopped by the damage settings (it is on fire already) or armor.
  burn(amount) {
    this.hp = Math.max(0, this.hp - amount); this.dmg.fire = (this.dmg.fire || 0) + amount;
    if (this.hp <= 0) { this.stage = 'wrecked'; this.h.note?.(`${this.c.title}: burned out`); this.wreck(); }
  }
  // A hit from a weapon or an enemy: through its armor on the face it came in on. Returns the hp it took.
  hit(base, { dir = null, pen = 0.3, type = 'ballistic', face = null } = {}) {
    const fc = face || (dir ? this.face(dir) : 'side'), k = this.through(fc, pen, type, dir);
    if (k <= 0) { this.dmg.ricochets++; return 0; }
    this.dmg.hits++;
    return this.damage(base * k, 'attack');
  }
  // Its own crash: the hardest closing speed since the last frame; the energy over a 4 m/s bump (a drop of 0.8 m),
  // by its ram's hp_per_kj (all of it its own: a wall does not give).
  crashCheck() {
    const sim = this.sim, v = sim.bump || 0; sim.bump = 0;
    if (v <= 4 || this.wrecked) return;
    const m = this.c.phys?.mass_kg || 1500, kj = 0.5 * m * (v * v - 16) / 1000, per = num(this.c.ram?.hp_per_kj, 0.5);
    if (this.damage(kj * per, 'crash')) this.dmg.crashes++;
  }
  // Wrecked: everyone out, it burns where it stands for wreck_s, then it is gone.
  wreck() {
    const H = this.c.health || {}, od = H.on_destroy || {};
    this.wrecked = true; this.wreckT = num(od.wreck_s, 90);
    if (this.driving && od.eject !== false) this.leave('side');
    this.h.inOut?.(false, true);
    if (this.g) this.g.traverse((o) => { if (!o.isMesh || !o.material) return; o.material = [].concat(o.material).map((m) => { const c = m.clone(); c.color?.multiplyScalar(0.18); if (c.emissive) c.emissive.setHex(0); return c; }); if (o.material.length === 1) o.material = o.material[0]; });
    this.h.damaged?.({ stage: 'wrecked', effect: od.effect || 'fire', burn: H.burn || null });
  }
  repair() { if (!this.shown) return false; const was = this.wrecked; if (was) return false; this.hp = this.hpMax; this.stage = 'ok'; this.h.damaged?.({ stage: 'ok', hp: this.hp, max: this.hpMax }); return true; }
  // Each frame, a wreck's time runs out.
  wreckTick(dt) { if (!this.wrecked) return; this.wreckT -= dt; if (this.wreckT <= 0) { this.away(); this.wrecked = false; this.h.note?.('the wreck is gone'); } }

  snapshot() {
    if (!this.shown) return { shown: false, driving: false };
    this.g.updateMatrixWorld(true);
    const w = this.g.getWorldPosition(new THREE.Vector3()), P = this.parts, sim = this.sim, st = sim.state();
    const gy = this.h.ground?.(w.clone().setY(w.y + 0.5), w.y), wy = this.h.water?.(w, w.y + 2);
    return { shown: true, driving: this.driving, cls: this.cls, at: w.toArray().map((v) => +v.toFixed(3)), yaw: +this.yawNow.toFixed(3), speed: +this.speed.toFixed(2),
      mode: this.mode, pilot: this.pilot, seat: this.ownerSeat, seats: this.c.seats.length, wheels: +this.t.wheels.toFixed(2), pods: +this.t.pods.toFixed(2), depth: +this.sim.depth().toFixed(2),
      above_ground: gy == null ? null : +(w.y - gy).toFixed(2), water_top: wy == null ? null : +wy.toFixed(2),
      lights: P.headL ? { head: P.headL.visible, fly: P.flyL.visible, pods: P.podLight.visible } : null, store: this.storeName || null, tilt: [+THREE.MathUtils.degToRad(st.pitch).toFixed(3), +THREE.MathUtils.degToRad(st.roll).toFixed(3)],
      springs: st.wheels.map((x) => x.c), space: !!this.g.parent, hold: this.hold, head_steer: this.headSteer, motion: +this.motion.toFixed(2),
      air: sim.s.plane || sim.s.fly?.space ? st.air : undefined, hp: this.hpInfo(), dmg: this.dmg, yaw_rate: +this.sim.av.y.toFixed(3), phys: { gear: st.gear, low: st.low, rpm: st.rpm, throttle: st.throttle, brake: st.brake, steer_deg: st.steer, contacts: st.contacts, asleep: st.sleeping, landing: st.landing, skid: Math.max(...st.wheels.map((x) => x.skid)), v: st.v } };
  }
}
