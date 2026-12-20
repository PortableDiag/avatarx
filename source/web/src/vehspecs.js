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
