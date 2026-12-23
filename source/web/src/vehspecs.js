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
