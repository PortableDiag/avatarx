// The built-in vehicle's physical numbers for vehsim.js (the store's vehicles bring their own: components.vehicle).
// The saucer: 900 kg, 3.4 m across, its front -Z, its body's origin at its hull's bottom (0.58 m over the ground on
// its wheels); four wheels out under its rim (2.3 m apart each way) on 0.25 m struts, all driven by an electric motor, the front two steering; it flies on
// thrusters (twice its weight) and floats on four pods and its hull; under water its dome's air keeps it upright.
export const SAUCER = {
  title: 'Saucer', mass_kg: 900, size_m: [3.4, 2.2, 3.4], forward: -1, origin_above_ground_m: 0.6,
  center_of_mass: [0, 0.38, 0], inertia_kgm2: [680, 1300, 680], drag_cd: 0.45, frontal_area_m2: 4.8,
  wheels: [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, z]) => ({ at: [x * 1.15, -0.13, z * 1.15], radius_m: 0.3, steer: z < 0, driven: true })),
  suspension: { travel_m: 0.25 },
  tyres: { mu: 1.0 },
  steering: { max_deg: 34, rate_deg_s: 120 },
  engine: { kind: 'electric', torque_nm: 180, power_kw: 90 },
  gearbox: { ratios: [8.1], final_drive: 1 },
  max_speed_mps: 12,
  hull_points: [
    ...Array.from({ length: 12 }, (_, i) => [1.68 * Math.cos((i / 12) * 2 * Math.PI), 0.33, 1.68 * Math.sin((i / 12) * 2 * Math.PI)]),
    ...Array.from({ length: 6 }, (_, i) => [0.9 * Math.cos((i / 6) * 2 * Math.PI), 0.03, 0.9 * Math.sin((i / 6) * 2 * Math.PI)]),
    ...Array.from({ length: 6 }, (_, i) => [1.25 * Math.cos((i / 6) * 2 * Math.PI + 0.5), 1.05, 1.25 * Math.sin((i / 6) * 2 * Math.PI + 0.5)]),
    [0, 0, 0], [0, 1.98, 0],
  ],
  fly: { thrust_n: 900 * 9.81 * 2, climb_mps: 4, max_mps: 16, floor_m: 0.8, ceiling_m: 150, max_tilt_deg: 22, turn_rad_s: 0.9 },
  water: {
    thrust_n: 3500, dive_mps: 1.6, flood_s: 1.5, turn_nm: 2400,
    points: [
      ...[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([x, z]) => ({ at: [x * 1.45, 0.14, z * 1.45], vol: 0.16, h: 0.4 })),
      ...Array.from({ length: 8 }, (_, i) => ({ at: [1.4 * Math.cos((i / 8) * 2 * Math.PI), 0.2, 1.4 * Math.sin((i / 8) * 2 * Math.PI)], vol: 0.09, h: 0.4 })),
      { at: [0, 0.2, 0], vol: 0.35, h: 0.4 },
      // The sealed dome's air (above its centre of mass: under water it stays upright): it takes 6 t of ballast to dive.
      ...Array.from({ length: 6 }, (_, i) => ({ at: [0.85 * Math.cos((i / 6) * 2 * Math.PI), 0.95, 0.85 * Math.sin((i / 6) * 2 * Math.PI)], vol: 0.6, h: 0.8 })),
      { at: [0, 1.55, 0], vol: 1.5, h: 0.8 },
    ],
  },
  modes: ['drive', 'fly', 'water'],
};

// A store vehicle's spec (its item's components.vehicle, store vehicles v1: SI, its own sources cited) for vehsim.js,
// in the frame it is drawn in here: the store's model turned half round (its +Z front to our -Z), so x and z change
// sign. at(name): a node of its model in that frame (null when the model has none).
export function storeSpec(v, at) {
  const ph = v.physics || {}, sp = v.suspension || {}, ty = v.tyres || {}, st = v.steering || {}, en = v.engine || {}, gb = v.gearbox || {}, br = v.brakes || {}, mv = v.movement || {};
  const travel = sp.travel_m ?? 0.15, rest = sp.rest_m ?? travel * 0.4;
  const [cx, cy, cz] = ph.center_of_mass || [0, (ph.size_m?.[1] || 1.5) * 0.4, 0];
  const wheels = (v.wheels || []).map((w) => {
    const p = at(w.node);
    // The strut's top: the hub where the model has it (sitting on its springs), up by the travel left above it.
    return p && { at: [p.x, p.y + travel - rest, p.z], radius_m: w.radius_m || 0.35, steer: !!w.steer, driven: w.driven !== false, brake: w.brake !== false, handbrake: w.handbrake ?? null, node: w.node };
  }).filter(Boolean);
  const electric = /electric/.test(String(en.kind || ''));
  if (String(mv.class || '') === 'boat' && v.boat) return boatSpec(v, ph, mv);
  if (String(mv.class || '') === 'air_rotor' && v.rotor) return heliSpec(v, ph, mv, at);
  return {
    title: v.title, mass_kg: ph.mass_kg || 1500, size_m: ph.size_m || [1.8, 1.5, 4], forward: -1, origin_above_ground_m: 0,
    center_of_mass: [-cx, cy, -cz], drag_cd: ph.drag_cd, frontal_area_m2: ph.frontal_area_m2, ground_clearance_m: mv.ground_clearance_m,
    wheels,
    suspension: { travel_m: travel, spring_n_m: sp.spring_n_m, damper_bump_ns_m: sp.damper_bump_ns_m, damper_rebound_ns_m: sp.damper_rebound_ns_m, anti_roll_n_m: sp.anti_roll_n_m },
    // One grip for the sim's tyre (it takes one): between its rolling and its sideways figures.
    tyres: { mu: ((ty.mu_long ?? 0.9) + (ty.mu_lat ?? ty.mu_long ?? 0.9)) / 2, mu_long: ty.mu_long ?? null, mu_lat: ty.mu_lat ?? null, mu_kinetic: ty.mu_kinetic ?? ty.mu_slide ?? null, crr: ty.rolling_resistance ?? 0.015 },
    steering: { max_deg: st.max_deg ?? 32, ackermann: st.ackermann ?? 1 },
    engine: electric ? { kind: 'electric', torque_nm: en.torque_nm || Math.max(...(en.torque_curve || [[0, 300]]).map((x) => x[1])), power_kw: en.power_kw } :
      { kind: en.kind || 'gasoline', torque_curve: en.torque_curve, idle_rpm: en.idle_rpm, redline_rpm: en.redline_rpm, power_kw: en.power_kw },
    gearbox: { ratios: gb.ratios || [3, 1.8, 1.2, 1], final_drive: gb.final_drive || 4, reverse: gb.reverse || 3.5, shift_s: gb.shift_s ?? 0.4, low: gb.transfer_low || null,
      // An automatic's torque converter (its stall ratio: the store's, else a heavy-duty one's 2.0).
      converter: gb.automatic ? gb.converter_stall_ratio ?? gb.stall_ratio ?? 2.0 : null },
    brakes: { torque_nm: br.torque_nm, front_bias: br.front_bias },
    max_speed_mps: mv.max_speed_mps || null,
    modes: ['drive'], rest_m: rest,
    // A motorcycle (two_wheel) or a quad (straddle seats on four wheels): ridden, its rider's balance and weight.
    ...(v.two_wheel ? { two_wheel: v.two_wheel, ride: 'bike' } : (v.seats || []).some((x) => /straddle/.test(String(x.pose || ''))) ? { ride: 'quad' } : {}),
  };
}

// A store helicopter (movement.class air_rotor, its rotor block; #3910 10281, the Mi-24): its main rotor's thrust
// (max_thrust_n at full rpm, by the air's density, more in ground effect, more again past translational lift), the
// rotor's rpm wound up by the engine while someone is at the controls (spin_up_s) and down without them (or kept
// turning in autorotation by the air coming up through it), its gear (animated.landing_gear) as its wheels on the
// ground. Its hull: the fuselage's box, not size_m's (that is the rotor disc, 16.8 m across on the Mi-24).
// In this page's frame (x and z flipped, its front -Z).
export function heliSpec(v, ph, mv, at) {
  const r = v.rotor || {}, A = v.animated || {}, mass = ph.mass_kg || 5000, size = ph.size_m || [12, 4, 14];
  const R = Math.max(1, +r.radius_m || size[0] / 2);
  // The fuselage: as long as the size less the rotor's overhang at the front, a fifth as wide, the height of the hub.
  const hub = at(r.main_rotor_node)?.y ?? size[1] * 0.8;
  const fus = [Math.max(1.6, Math.min(size[0], size[2]) * 0.16), Math.max(1.5, hub * 0.85), Math.max(4, size[2] * 0.9)];
  const wr = 0.33, travel = 0.25, sag = 0.1;
  let gear = (A.landing_gear || []).map((g) => ({ g, p: at(g.node) })).filter((x) => x.p);
  // Without its gear's nodes: a nose wheel and two mains under the box.
  if (gear.length < 3) gear = [[0, fus[2] * 0.38], [-fus[0] * 0.9, -fus[2] * 0.08], [fus[0] * 0.9, -fus[2] * 0.08]].map(([x, z], i) => ({ g: { node: `gear_${i}` }, p: { x, y: 0, z } }));
  const front = Math.max(...gear.map((x) => x.p.z));
  const wheels = gear.map((x) => ({ at: [x.p.x, wr + travel - sag, x.p.z], radius_m: wr, steer: x.p.z === front, driven: false, brake: x.p.z !== front, handbrake: x.p.z !== front, node: x.g.node }));
  const [cx, cy, cz] = ph.center_of_mass || [0, fus[1] * 0.45, 0];
  const rot = (A.rotors || []).find((x) => x.node === r.main_rotor_node) || (A.rotors || [])[0] || {};
  return {
    title: v.title, mass_kg: mass, size_m: fus, forward: -1, origin_above_ground_m: 0,
    center_of_mass: [-cx, cy, -cz], drag_cd: ph.drag_cd ?? 0.6, frontal_area_m2: ph.frontal_area_m2 ?? fus[0] * fus[1],
    ground_clearance_m: mv.ground_clearance_m ?? 0.5,
    wheels, suspension: { travel_m: travel, spring_n_m: (mass / wheels.length) * 9.81 / sag },
    tyres: { mu: 0.75, crr: 0.02 }, steering: { max_deg: 45 },
    engine: { kind: 'electric', torque_nm: 1, power_kw: 1 }, gearbox: { ratios: [1], final_drive: 1, reverse: 1, shift_s: 0 }, brakes: {},
    max_speed_mps: mv.max_speed_mps || null, modes: ['heli'], rest_m: sag,
    heli: {
      thrust_n: +r.max_thrust_n || mass * 9.81 * 1.3, radius_m: R, hub_m: hub, ground_effect_m: +r.ground_effect_m || 2 * R,
      ceiling_m: +r.ceiling_m || 4000, climb_mps: +r.max_climb_mps || 10, max_mps: +mv.max_speed_mps || 70,
      reverse_mps: +mv.reverse_speed_mps || 10, cyclic_deg: +r.cyclic_max_deg || 8,
      // The rotor's wind-up: the model's own spin_up_s a quarter as long (40 s on the Mi-24 is its real start; a game
      // waits 10 s), its idle share of full rpm.
      spin_up_s: Math.max(3, (+rot.spin_up_s || 24) / 4), idle: rot.rpm_idle && rot.rpm_max ? rot.rpm_idle / rot.rpm_max : 0.65,
      autorotation: r.autorotation !== false,
    },
  };
}

// A store boat (movement.class boat, its boat block): it floats on its buoyancy points, its displacement holding its
// mass up at its draft (the model's origin is its waterline's centre: there it sits at rest); its hull's drag by its
// hull_drag_cd on the part under water, less once it planes; its prop pushes it, its rudder turns it by the water
// going past (a boat at rest barely turns: only the prop's wash over the rudder), to its turn_radius_m at speed.
// In this page's frame (x and z flipped, its front -Z).
export function boatSpec(v, ph, mv) {
  const b = v.boat, mass = ph.mass_kg || 2000, size = ph.size_m || [2.5, 1.5, 8], [w, , l] = size;
  const draft = Math.max(0.1, +b.draft_m || 0.5), disp = Math.max(0.05, +b.displacement_m3 || mass / RHO);
  const pts = (Array.isArray(b.buoyancy_points) && b.buoyancy_points.length >= 3 ? b.buoyancy_points : [[-w / 3, 0, l / 3], [w / 3, 0, l / 3], [-w / 3, 0, -l / 3], [w / 3, 0, -l / 3]]);
  // Each takes an even share, centred on the waterline, twice the draft tall: at rest half in (its mass held up).
  const vol = (2 * disp) / pts.length;
  const [cx, cy, cz] = ph.center_of_mass || [0, -draft * 0.3, 0];
  const cd = +b.hull_drag_cd || 0.4, wet = w * draft;
  return {
    title: v.title, mass_kg: mass, size_m: size, forward: -1, origin_above_ground_m: 0,
    center_of_mass: [-cx, cy, -cz], drag_cd: ph.drag_cd ?? 0.6, frontal_area_m2: ph.frontal_area_m2,
    inertia_kgm2: ph.inertia_kgm2,
    // Its hull meets a shore or a bank by its box from the keel up.
    hull_points: hullBox(w, size[1], l, draft),
    wheels: [],
    water: {
      boat: true, thrust_n: +b.prop_thrust_n || mass * 3, points: pts.map(([x, , z]) => ({ at: [-x, 0, -z], vol, h: 2 * draft })),
      // Along it: half rho Cd A, A its wetted cross-section; across it a keel's (12 times); up and down its flat bottom's.
      drag_long: 0.5 * RHO * cd * wet, drag_side: 0.5 * RHO * 1.2 * l * draft, drag_up: 0.5 * RHO * 1.1 * w * l * 0.6,
      plane_mps: +b.planing_speed_mps || null,
      rudder: { max_deg: +b.rudder_max_deg || 35, radius_m: +mv.turn_radius_m || l * 3 },
      heave_damp: 900, turn_damp: mass * 1.2,
    },
    max_speed_mps: mv.max_speed_mps || null,
    modes: ['water'], boat: true,
  };
}
const RHO = 1000;
// A box's bottom edge at the keel and its sides up to the gunwale: what meets a shore.
function hullBox(w, h, l, draft) {
  const out = [], y0 = -draft, y1 = h - draft;
  for (const y of [y0, (y0 + y1) / 2]) for (const x of [-w / 2, 0, w / 2]) for (const z of [-l / 2, -l / 4, 0, l / 4, l / 2]) if (Math.abs(x) > 0 || Math.abs(z) === l / 2) out.push([x, y, z]);
  out.push([0, y0, 0]);
  return out;
}

// Ridden machines' figures for scripts/bike-test.mjs (the store's own motorcycles and quads bring theirs): a 450
// motocross bike and a 450 sport quad, by the published figures of their class, in this page's frame (front -Z).
// The bike: 105 kg ready to ride, 1.485 m wheelbase, 26.5 deg rake, 115 mm trail, 21/18 in wheels, 310 mm of travel
// both ends, a 450 single (50 Nm at 7500, 46 kW at 9000, 11500 limit) through 5 gears (first to 70 km/h, fifth to
// 155) and a 13:48 chain.
const R450 = { torque_curve: [[2000, 30], [4000, 40], [6000, 47], [7500, 50], [9000, 48], [10500, 42], [11500, 35]], idle_rpm: 1800, redline_rpm: 11500, power_kw: 46 };
export const DIRT_BIKE = {
  title: 'Motocross 450', mass_kg: 105, size_m: [0.83, 1.28, 2.18], forward: -1, origin_above_ground_m: 0,
  center_of_mass: [0, 0.6, -0.04], drag_cd: 0.9, frontal_area_m2: 0.55, ground_clearance_m: 0.335,
  wheels: [{ at: [0, 0.36 + 0.31 - 0.1, -0.74], radius_m: 0.365, steer: true, driven: false }, { at: [0, 0.345 + 0.31 - 0.1, 0.745], radius_m: 0.345, steer: false, driven: true }],
  // Sprung to a third of its travel with him on it (race sag), damped hard as a motocross bike is (rebound most:
  // a jump's landing must not throw it back up).
  suspension: { travel_m: 0.31, spring_n_m: 9000, damper_bump_ns_m: 900, damper_rebound_ns_m: 1700 },
  tyres: { mu: 1.0, mu_long: 1.05, mu_lat: 0.95, crr: 0.03 },
  steering: { max_deg: 38, ackermann: 0, rate_deg_s: 300 },
  engine: { kind: 'gasoline', ...R450 },
  gearbox: { ratios: [2.2, 1.75, 1.42, 1.18, 1.0].map((r) => r * 2.6), final_drive: 48 / 13, reverse: 0, shift_s: 0.08 },
  brakes: { torque_nm: 900, front_bias: 0.7 },
  two_wheel: { wheelbase_m: 1.485, rake_deg: 26.5, trail_m: 0.115, max_lean_deg: 46, lean_rate_dps: 90, countersteer_deg: 3, countersteer_s: 0.2, balance_speed_mps: 2.5, stand_lean_deg: 10 },
  modes: ['drive'],
};
// The quad: 184 kg ready to ride, 1.26 m wheelbase, 1.0 m track, 10/9 in wheels on 0.26 m of travel, the same 450
// through 5 gears to a solid rear axle, front steering.
export const SPORT_QUAD = {
  title: 'Sport quad 450', mass_kg: 184, size_m: [1.17, 1.14, 1.84], forward: -1, origin_above_ground_m: 0, ride: 'quad',
  center_of_mass: [0, 0.48, -0.02], drag_cd: 0.95, frontal_area_m2: 0.9, ground_clearance_m: 0.28,
  wheels: [[-0.5, -0.63, 0.28, true], [0.5, -0.63, 0.28, true], [-0.48, 0.63, 0.255, false], [0.48, 0.63, 0.255, false]].map(([x, z, r, front]) => ({ at: [x, r + 0.26 - 0.1, z], radius_m: r, steer: front, driven: !front })),
  suspension: { travel_m: 0.26 },
  tyres: { mu: 0.95, crr: 0.03 },
  steering: { max_deg: 32, ackermann: 0.6, rate_deg_s: 220 },
  engine: { kind: 'gasoline', ...R450, power_kw: 40 },
  gearbox: { ratios: [1.94, 1.59, 1.33, 1.13, 1.0].map((r) => r * 2.45), final_drive: 3.6, reverse: 2.9 * 2.45, shift_s: 0.1 },
  brakes: { torque_nm: 700, front_bias: 0.6 },
  modes: ['drive'],
};
