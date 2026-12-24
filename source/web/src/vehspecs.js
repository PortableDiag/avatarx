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
  if (/^mech/.test(String(mv.class || ''))) return mechSpec(v, ph, mv, at);
  if (String(mv.class || '') === 'boat' && v.boat) return boatSpec(v, ph, mv);
  if (String(mv.class || '') === 'air_rotor' && v.rotor) return heliSpec(v, ph, mv, at);
  if (String(mv.class || '') === 'submarine' && v.submarine) return subSpec(v, ph, mv);
  if (String(mv.class || '') === 'air_fixed_wing') return planeSpec(v, ph, mv, at, false);
  if (String(mv.class || '') === 'space') return v.space?.hover === false ? planeSpec(v, ph, mv, at, true) : spaceSpec(v, ph, mv);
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

// A store mech (movement.class mech_bipedal, #3910 10361: the Military Mech): walked, not driven (vehsim walkStep). Its
// pace is its walk clip's (gait.walk_mps, else movement.max_speed_mps), back at reverse_speed_mps, turned on the spot at
// gait.turn_dps; its feet where the model has them (legs[].foot), each on the ground. In this page's frame.
export function mechSpec(v, ph, mv, at) {
  const ga = v.gait || {}, size = ph.size_m || [4, 5, 4], mass = ph.mass_kg || 9000;
  const [cx, cy, cz] = ph.center_of_mass || [0, size[1] * 0.45, 0];
  const mps = +ga.walk_mps || +mv.max_speed_mps || 1;
  const feet = (v.legs || []).map((l) => at(l.foot)).filter(Boolean).map((p) => [p.x, p.z]);
  return {
    title: v.title, mass_kg: mass, size_m: size, forward: -1, origin_above_ground_m: 0,
    center_of_mass: [-cx, cy, -cz], wheels: [], modes: ['walk'], max_speed_mps: Math.max(mps, +mv.max_speed_mps || 0),
    ground_clearance_m: mv.ground_clearance_m ?? 1,
    hull_points: [[0, size[1] * 0.5, 0]],
    walk: {
      mps, back: +mv.reverse_speed_mps || mps * 0.6, turn: rad(+ga.turn_dps || 20), climb: rad(+mv.climb_slope_deg || 25),
      accel: Math.max(0.4, mps * 1.5), stride: +ga.stride_m || 1.2, hip: Math.min(size[1] * 0.5, 2.5), half: size[2] / 2, reach: Math.max(1.5, ga.step_height_m * 4 || 1),
      feet: feet.length >= 2 ? feet : [[-size[0] * 0.2, 0], [size[0] * 0.2, 0]],
      clip: { walk: 'walk', idle: 'idle', walk_mps: mps },
    },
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
  // Without its gear's nodes: a nose wheel and two mains under the box, the mains always behind its centre of mass
  // (an EC135's sits well aft: under a fixed spot it sat back on its tail).
  const comZ = -(ph.center_of_mass?.[2] ?? 0), mainZ = Math.min(-fus[2] * 0.08, comZ - fus[2] * 0.06), noseZ = Math.max(fus[2] * 0.38, comZ + fus[2] * 0.3);
  if (gear.length < 3) gear = [[0, noseZ], [-fus[0] * 0.9, mainZ], [fus[0] * 0.9, mainZ]].map(([x, z], i) => ({ g: { node: `gear_${i}` }, p: { x, y: 0, z } }));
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

// A fixed-wing plane (movement.class air_fixed_wing, the Cessna) or a space fighter that cannot hover (space.hover
// false): wings that lift by their angle to the air and the air's speed squared and stall past ~15 deg, drag (its
// own plus what the lift costs), a propeller's thrust (its power over its speed, capped at its static pull) or a
// jet's (the same at any speed); the stick pitches and rolls it, it turns by banking, it weathervanes into its flight
// path; on the ground a tricycle undercarriage (the nose wheel steers, the mains brake) or, a fighter with none, its
// skids. Its wing by its span (the size's width) at a light plane's aspect ratio; the fighter's by its stall speed.
export function planeSpec(v, ph, mv, at, jet) {
  const mass = ph.mass_kg || 1000, size = ph.size_m || [11, 2.7, 8.3], [span, hgt, len] = size, en = v.engine || {};
  const vmax = +mv.max_speed_mps || (jet ? 250 : 60), rhoA = 1.225, clmax = 1.5;
  const vstall = jet ? Math.max(45, vmax * 0.2) : Math.max(20, vmax * 0.42);
  const S = jet ? (mass * 9.81) / (0.5 * rhoA * vstall * vstall * clmax) : (span * span) / 7.4, AR = jet ? 3.5 : 7.4;
  // Thrust: a jet's fixed (enough for its top speed and a climb); a propeller's power x 0.8 over its speed.
  const P = (+en.power_kw || (jet ? 20000 : 120)) * 1000, static_n = jet ? mass * 9.81 * 0.9 : Math.min(P * 0.8 / 18, mass * 9.81 * 0.35);
  // Its own drag: what its top speed's thrust holds level there.
  const qv = 0.5 * rhoA * vmax * vmax, clv = (mass * 9.81) / (qv * S), ind = clv * clv / (Math.PI * 0.8 * AR);
  const tv = jet ? static_n : Math.min(static_n, P * 0.8 / vmax), cd0 = Math.max(0.015, tv / (qv * S) - ind);
  const wr = jet ? 0.45 : 0.25, travel = jet ? 0.3 : 0.15, sag = travel * 0.4;
  const [cx, cy, cz] = ph.center_of_mass || [0, hgt * 0.45, 0];
  // Its gear: a nose wheel at its front, mains a little behind its centre of mass (as on any tricycle plane).
  const nose = -len * 0.36, mains = -cz + Math.max(0.35, len * 0.06), track = Math.min(span * 0.25, 1.4 + (jet ? 2 : 0));
  // (A fighter with no gear nodes gets the same: a jet slid on its belly would never get away.)
  let wheels = [[0, nose, true], [-track, mains, false], [track, mains, false]].map(([x, z, st], i) => ({ at: [x, wr + travel - sag, z], radius_m: wr, steer: st, driven: false, brake: !st, handbrake: !st, node: `gear_${i}` }));
  // Its own gear when the model has it (animated.landing_gear: the store's C172 v2, #3910 10348): a wheel at each hub
  // (its radius its hub's height over the ground), the one nearest its middle line the nose wheel, steered; the rest
  // the mains, braked.
  const gearAt = (v.animated?.landing_gear || []).map((g) => ({ g, p: at(g.node) })).filter((x) => x.p);
  if (gearAt.length >= 3) {
    const nose = gearAt.reduce((a, b) => (Math.abs(b.p.x) < Math.abs(a.p.x) ? b : a));
    wheels = gearAt.map(({ g, p }) => { const st = g === nose.g; return { at: [p.x, p.y + travel - sag, p.z], radius_m: +g.radius_m || Math.max(0.12, p.y), steer: st, driven: false, brake: !st, handbrake: !st, node: g.node }; });
  }
  // Each strut by its own load (the lever rule about its centre of mass: the C172's nose carries 8%): all springs
  // alike, the mains sink further, so each is mounted that much higher and it rests level on its hubs as drawn.
  {
    const comZ = -cz, k = (mass / wheels.length) * 9.81 / sag, front = wheels.find((w) => w.steer), rear = wheels.filter((w) => !w.steer);
    if (front && rear.length) {
      const mz = rear.reduce((a, w) => a + w.at[2], 0) / rear.length, span_ = front.at[2] - mz;
      const fs = Math.abs(span_) > 0.1 ? clampN((comZ - mz) / span_, 0.03, 0.6) : 1 / wheels.length;
      for (const w of wheels) { const share = w.steer ? fs : (1 - fs) / rear.length; w.at[1] += sag - Math.min(travel * 0.9, (share * mass * 9.81) / k); }
    }
  }
  return {
    title: v.title, mass_kg: mass, size_m: [Math.min(span, Math.max(1.4, span * 0.14)), hgt, len], forward: -1, origin_above_ground_m: 0,
    center_of_mass: [-cx, cy, -cz], drag_cd: 0.02, frontal_area_m2: 0.5, inertia_kgm2: ph.inertia_kgm2 || [mass * (len * len) / 14, mass * (span * span + len * len) / 16, mass * (span * span) / 14],
    ground_clearance_m: mv.ground_clearance_m ?? 0.25,
    wheels, suspension: { travel_m: travel, spring_n_m: wheels.length ? (mass / wheels.length) * 9.81 / sag : 1 },
    tyres: { mu: 0.8, crr: 0.02 }, steering: { max_deg: 30 },
    engine: { kind: 'electric', torque_nm: 1, power_kw: 1 }, gearbox: { ratios: [1], final_drive: 1, reverse: 1, shift_s: 0 }, brakes: {},
    max_speed_mps: vmax, modes: ['plane'], rest_m: sag,
    plane: {
      // (Trimmed hands-off: a jet level at 60% of its top speed, a light plane at its cruise by its camber.)
      S, AR, cl0: jet ? (mass * 9.81) / (0.5 * rhoA * (vmax * 0.6) ** 2 * S) : 0.3, cla: (2 * Math.PI * AR) / (AR + 2), clmax, stall_deg: 15, cd0, e: 0.8, P, static_n, jet,
      vstall, vmax, ceiling_m: +v.space?.ceiling_m || 4200, roll_rad_s: rad(+v.space?.roll_dps || (jet ? 120 : 60)),
      pitch_rad_s: jet ? 0.9 : 0.45, bank_max: rad(jet ? 85 : 60), side_area: len * hgt * 0.5, flaps: (v.animated?.control_surfaces || []).some((x) => x.input === 'flaps'),
    },
  };
}

// A space craft that hovers (movement.class space, space.hover not false: the dropship, the shuttle, the hauler, the
// VTOL gunship): it flies as the saucer does, on thrust along its own up (it leans to go, its floor kept over the
// ground), up to its top speed, its climb a tenth of that, its lean by how fast it may speed up.
export function spaceSpec(v, ph, mv) {
  const mass = ph.mass_kg || 20000, size = ph.size_m || [10, 4, 20], vmax = +mv.max_speed_mps || 120;
  const [cx, cy, cz] = ph.center_of_mass || [0, size[1] * 0.4, 0];
  // Its landing pads: four sprung legs round its centre of mass, braked, under its hull (on bare hull points a
  // 20 t craft rocked and bounced on the page once its thrusters went off).
  const pr = 0.3, travel = 0.3, sag = 0.1, px = size[0] * 0.3, pz = size[2] * 0.28;
  const wheels = [[-px, -cz - pz], [px, -cz - pz], [-px, -cz + pz], [px, -cz + pz]].map(([x, z], i) => ({ at: [x, pr + travel - sag, z], radius_m: pr, steer: false, driven: false, brake: true, handbrake: true, node: `pad_${i}` }));
  return {
    title: v.title, mass_kg: mass, size_m: size, forward: -1, origin_above_ground_m: 0,
    center_of_mass: [-cx, cy, -cz], drag_cd: ph.drag_cd ?? 0.5, frontal_area_m2: ph.frontal_area_m2 ?? size[0] * size[1] * 0.5, inertia_kgm2: ph.inertia_kgm2,
    ground_clearance_m: Math.max(mv.ground_clearance_m ?? 0.3, 0.3), wheels, rest_m: sag,
    suspension: { travel_m: travel, spring_n_m: (mass / 4) * 9.81 / sag }, tyres: { mu: 1.0, crr: 0.05 }, steering: { max_deg: 0 },
    engine: { kind: 'electric', torque_nm: 1, power_kw: 1 }, gearbox: { ratios: [1], final_drive: 1, reverse: 1, shift_s: 0 }, brakes: {},
    max_speed_mps: vmax, modes: ['fly'],
    fly: { thrust_n: mass * 9.81 * 3, main_n: mass * 9.81 * 1.5, space_reverse: true, climb_mps: Math.max(6, vmax / 10), max_mps: vmax, floor_m: 1.5, ceiling_m: Math.min(+v.space?.ceiling_m || 5000, 5000),
      max_tilt_deg: 32, turn_rad_s: Math.min(1.2, rad(+v.space?.roll_dps || 60) * 0.8), space: true },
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
const RHO = 1000, rad = (d) => (d * Math.PI) / 180, clampN = (x, a, b) => Math.max(a, Math.min(b, x));
// A submarine (movement.class submarine, the store's submarine block: displacement, ballast, buoyancy points, prop
// thrust, dive planes, depths). Afloat on its buoyancy points with its tanks blown; flooded it dives, blown it
// surfaces, and between them trimmed it holds its depth; its planes pitch it by its speed, its rudder turns it.
export function subSpec(v, ph, mv) {
  const S = v.submarine, mass = ph.mass_kg || 20000, size = ph.size_m || [3, 3, 12], [w, hgt, l] = size;
  const disp = Math.max(mass / RHO * 1.02, +S.displacement_m3 || mass / RHO * 1.12);
  const pts = Array.isArray(S.buoyancy_points) && S.buoyancy_points.length >= 3 ? S.buoyancy_points : [[0, hgt * 0.4, -l / 3], [0, hgt * 0.4, 0], [0, hgt * 0.4, l / 3]];
  const ys = pts.map((p) => p[1]).sort((a, b) => a - b), mid = ys[Math.floor(ys.length / 2)];
  // Each point a slab of the hull its own share of the displacement, as tall as the pressure hull (twice its middle).
  const ph2 = Math.min(hgt, Math.max(0.5, 2 * mid)), vol = disp / pts.length;
  const [cx, cy, cz] = ph.center_of_mass || [0, mid, 0];
  const thrust = +S.prop_thrust_n || mass * 2, vmax = +mv.max_speed_mps || 8, vsurf = +S.surface_speed_mps || vmax * 0.6;
  const small = vmax < 3;
  return {
    title: v.title, mass_kg: mass, size_m: size, forward: -1, origin_above_ground_m: 0,
    center_of_mass: [-cx, cy, -cz], drag_cd: ph.drag_cd ?? 0.3, frontal_area_m2: ph.frontal_area_m2, inertia_kgm2: ph.inertia_kgm2,
    hull_points: hullBox(w, hgt, l, 0).map(([x, y, z]) => [x, y + 0, z]),
    wheels: [],
    water: {
      sub: {
        ballast_kg: (+S.ballast_m3 || disp * 0.14) * RHO, fill_kg_s: (+S.fill_m3_s || disp * 0.004) * RHO, vent_kg_s: (+S.vent_m3_s || disp * 0.006) * RHO,
        max_depth: +S.max_depth_m || 200, crush_depth: +S.crush_depth_m || (+S.max_depth_m || 200) * 2, periscope: +S.periscope_depth_m || null,
        planes_deg: +S.dive_plane_max_deg || 20, trim_deg: +S.trim_max_deg || 10, small, hull_h: ph2,
        // Its prop at full is its top speed's drag under (and its surface speed's at the surface, the bow wave).
        drag_long: thrust / (vmax * vmax), drag_long_surf: thrust / (vsurf * vsurf), reverse: Math.min(0.5, (+mv.reverse_speed_mps || vmax * 0.3) / vmax),
      },
      // Its trim tanks keep its weight over its buoyancy: the points' middle set under its centre of mass, along and across.
      // And its buoyancy's middle over its weight (as on any real boat: under it, it would roll over), by a tenth of its
      // height at least.
      thrust_n: thrust, points: (() => {
        const n = pts.length, mx = pts.reduce((a, p) => a - p[0], 0) / n + cx, mz = pts.reduce((a, p) => a - p[2], 0) / n + cz;
        const lift = Math.max(0, cy + 0.1 * hgt - pts.reduce((a, p) => a + p[1], 0) / n);
        return pts.map(([x, y, z]) => ({ at: [-x - mx, y + lift, -z - mz], vol, h: ph2 }));
      })(),
      drag_side: 0.5 * RHO * 1.0 * l * ph2, drag_up: 0.5 * RHO * 1.0 * w * l,
      rudder: { max_deg: 30, radius_m: small ? 0 : +mv.turn_radius_m || l * 4 },
      // (Its up-and-down drag is its hull's, along its own frame, drag_up: no world-frame damping that would stop a
      // pitched boat gliding up or down as it goes.)
      heave_damp: 15, turn_damp: mass * (small ? 2 : 0.6),
    },
    max_speed_mps: vmax,
    modes: ['water'], boat: true, sub: true,
  };
}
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
