// A forest made new for each playthrough (the owner, 2026-12-23: "a forest kit and spaceship kit, similar in concept
// to the dungeon kit"): open ground, not corridors. From a seed: clearings joined by trails (the start's in the
// middle, the boss's the furthest along the trails), dense trees between them and a wall of them round the edge, rocks
// and logs, a camp at the start, a feature in each clearing, enemy spots in the clearings and on the trails.
//
// Until the store's forest kit is here, the page's own stand-ins: trees, rocks and logs drawn plainly. Its trunks,
// rocks, logs and the ground are its collision (collider meshes); leaves and bushes are walked through.
import * as THREE from 'three';
import { rng } from './dungeon.js';

export const RADIUS = 70;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const segDist = (p, a, b) => {
  const dx = b[0] - a[0], dz = b[1] - a[1], L = dx * dx + dz * dz || 1;
  const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dz);
};

/** The layout of one forest: clearings [{at:[x,z], r, depth, kind}], trails [[i, j]], the boss clearing's index, the
 *  ground's height at (x, z), enemy spots and the boss's (metres, the forest's frame, the start clearing at 0). */
export function layout(seed) {
  const r = rng(seed ^ 0x2f6b1d37);
  const clear = [{ at: [0, 0], r: 9, depth: 0, kind: 'start' }];
  for (let tries = 0; clear.length < 10 && tries < 600; tries++) {
    const a = r() * Math.PI * 2, d = 18 + r() * (RADIUS - 30), at = [Math.cos(a) * d, Math.sin(a) * d];
    if (clear.every((c) => Math.hypot(c.at[0] - at[0], c.at[1] - at[1]) > c.r + 16)) clear.push({ at, r: 6 + r() * 4, depth: 0, kind: 'clearing' });
  }
  // The trails: the shortest tree joining them all (Prim), and two short loops so it is not one way through.
  const trails = [], inTree = new Set([0]), dist = (i, j) => Math.hypot(clear[i].at[0] - clear[j].at[0], clear[i].at[1] - clear[j].at[1]);
  while (inTree.size < clear.length) {
    let best = null;
    for (const i of inTree) for (let j = 0; j < clear.length; j++) if (!inTree.has(j) && (!best || dist(i, j) < best[2])) best = [i, j, dist(i, j)];
    trails.push([best[0], best[1]]); inTree.add(best[1]);
  }
  const extra = [];
  for (let i = 0; i < clear.length; i++) for (let j = i + 1; j < clear.length; j++) if (!trails.some(([a, b]) => (a === i && b === j) || (a === j && b === i))) extra.push([i, j, dist(i, j)]);
  extra.sort((a, b) => a[2] - b[2]).slice(0, 2).filter((e) => e[2] < 40).forEach(([i, j]) => trails.push([i, j]));
  // Each clearing's depth along the trails (in metres, from the start); the boss's is the furthest of them.
  const far = clear.map((_, i) => (i ? Infinity : 0)), todo = [0];
  while (todo.length) { const i = todo.shift(); for (const [a, b] of trails) { const j = a === i ? b : b === i ? a : -1; if (j >= 0 && far[i] + dist(i, j) < far[j]) { far[j] = far[i] + dist(i, j); todo.push(j); } } }
  let boss = 1;
  for (let i = 1; i < clear.length; i++) if (far[i] > far[boss]) boss = i;
  clear[boss].kind = 'boss'; clear[boss].r = 13;
  const hops = clear.map(() => Infinity); hops[0] = 0;
  for (let k = 0; k < clear.length; k++) for (const [a, b] of trails) { hops[b] = Math.min(hops[b], hops[a] + 1); hops[a] = Math.min(hops[a], hops[b] + 1); }
  clear.forEach((c, i) => { c.depth = hops[i]; });
  const feats = ['camp', 'ruin', 'stones', 'cabin', 'logs'];
  clear.forEach((c, i) => { if (c.kind === 'clearing') c.feature = feats[Math.floor(r() * feats.length)]; });
  // The ground: gentle rises, flat in the clearings and soft on the trails.
  const ph = [r() * 6.3, r() * 6.3, r() * 6.3, r() * 6.3];
  const trailD = (x, z) => Math.min(...trails.map(([a, b]) => segDist([x, z], clear[a].at, clear[b].at)));
  const clearD = (x, z) => Math.min(...clear.map((c) => Math.hypot(x - c.at[0], z - c.at[1]) - c.r));
  const height = (x, z) => {
    const h = 0.9 * Math.sin(x * 0.07 + ph[0]) * Math.cos(z * 0.06 + ph[1]) + 0.45 * Math.sin(x * 0.17 + z * 0.13 + ph[2]) + 0.25 * Math.cos(z * 0.23 - x * 0.11 + ph[3]);
    const flat = Math.min(smooth(0, 6, clearD(x, z)), 0.35 + 0.65 * smooth(1, 5, trailD(x, z)));
    return (h - 0.9 * Math.sin(ph[0]) * Math.cos(ph[1]) * 0) * flat;
  };
  // Enemy spots: in every clearing past the first ring (he walks out to quiet), and now and then on a trail.
  const spawns = [], bossSpots = [];
  clear.forEach((c, i) => {
    if (c.kind === 'start') return;
    if (c.kind === 'boss') { bossSpots.push({ position: [c.at[0], height(c.at[0], c.at[1]), c.at[1]] }); }
    if (c.depth < 2 && c.kind !== 'boss') return;
    const n = c.kind === 'boss' ? 3 : 2 + Math.floor(r() * 2);
    for (let k = 0; k < n; k++) { const a = r() * Math.PI * 2, d = c.r * (0.35 + r() * 0.3), x = c.at[0] + Math.cos(a) * d, z = c.at[1] + Math.sin(a) * d; spawns.push({ position: [x, height(x, z), z], depth: c.depth, piece: c.kind }); }
  });
  for (const [a, b] of trails) {
    if (Math.max(clear[a].depth, clear[b].depth) < 2 || r() > 0.5) continue;
    const x = (clear[a].at[0] + clear[b].at[0]) / 2, z = (clear[a].at[1] + clear[b].at[1]) / 2;
    spawns.push({ position: [x, height(x, z), z], depth: Math.max(clear[a].depth, clear[b].depth), piece: 'trail' });
  }
  // The start faces down its first trail.
  const first = trails.find(([a, b]) => a === 0 || b === 0), to = clear[first[0] === 0 ? first[1] : first[0]].at;
  const facing = THREE.MathUtils.radToDeg(Math.atan2(to[0], to[1]));
  return { seed, clear, trails, boss: clear[boss], bossIndex: boss, height, trailD, clearD, spawns, bossSpots, facing };
}

// Grass and bark, drawn once.
let grassTex = null;
function grass() {
  if (grassTex) return grassTex;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d'); g.fillStyle = '#7a8a5a'; g.fillRect(0, 0, 128, 128);
  const r = rng(7);
  for (let k = 0; k < 900; k++) { const v = 0.75 + r() * 0.5; g.fillStyle = `rgba(${Math.round(90 * v)},${Math.round(118 * v)},${Math.round(64 * v)},0.7)`; g.fillRect(r() * 128, r() * 128, 1.5, 3 + r() * 3); }
  grassTex = new THREE.CanvasTexture(c); grassTex.wrapS = grassTex.wrapT = THREE.RepeatWrapping; grassTex.colorSpace = THREE.SRGBColorSpace; grassTex.repeat.set(40, 40);
  return grassTex;
}

/** The stand-in forest, drawn: the ground (its own collider), the trees (instanced: three kinds, trunks a collider in
 *  tiles of 24 m so a step casts only those near it), rocks and logs, each clearing's feature, the camp fire and the
 *  boss's ring of stones, a sky. Returns { group, step(dt, at) }. */
export function build(lay) {
  const g = new THREE.Group(); g.name = 'forest';
  const r = rng(lay.seed ^ 0x51ed27), H = lay.height, S = RADIUS + 14;
  const solid = (m) => { m.userData.collider = true; m.userData.solidAnyway = true; return m; };
  const hidden = new THREE.MeshBasicMaterial({ visible: false });
  // The ground: grass, trails worn to earth.
  const geo = new THREE.PlaneGeometry(S * 2, S * 2, 110, 110); geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position, col = new Float32Array(pos.count * 3), c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i); pos.setY(i, H(x, z));
    const worn = 1 - smooth(1.2, 2.6, lay.trailD(x, z)), bare = 1 - smooth(-3, 0, lay.clearD(x, z));
    c.setRGB(1, 1, 1).lerp(new THREE.Color(0.62, 0.5, 0.38), Math.max(worn, bare * 0.35)); col.set([c.r, c.g, c.b], i * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.computeVertexNormals();
  const ground = solid(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: grass(), vertexColors: true, roughness: 1 })));
  ground.name = 'ground'; ground.receiveShadow = true; g.add(ground);
  // The trees: a jittered grid, none in a clearing or on a trail, thick past the edge (a wall of them).
  const kinds = [
    { name: 'pine', trunk: 0x5a4030, leaf: 0x2f4a2c, w: 0.45 },
    { name: 'oak', trunk: 0x4e3a2a, leaf: 0x46602e, w: 0.35 },
    { name: 'birch', trunk: 0xd9d4c8, leaf: 0x6c8a3a, w: 0.2 },
  ];
  const trees = kinds.map(() => []);
  for (let x = -S + 2; x < S - 2; x += 3.3) for (let z = -S + 2; z < S - 2; z += 3.3) {
    const px = x + (r() - 0.5) * 2.6, pz = z + (r() - 0.5) * 2.6, out = Math.hypot(px, pz) > RADIUS;
    if (!out && (lay.clearD(px, pz) < 1.5 || lay.trailD(px, pz) < 2.6 || r() > 0.62)) continue;
    let k = r(), ki = 0; for (; ki < kinds.length - 1 && k > kinds[ki].w; ki++) k -= kinds[ki].w;
    trees[ki].push({ x: px, z: pz, y: H(px, pz), s: 0.75 + r() * 0.65, a: r() * 6.3 });
  }
  const tile = new Map();
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
  kinds.forEach((kd, ki) => {
    const list = trees[ki]; if (!list.length) return;
    const trunkH = kd.name === 'pine' ? 3 : 3.4, trunkG = new THREE.CylinderGeometry(0.16, 0.28, trunkH, 7); trunkG.translate(0, trunkH / 2, 0);
    const parts = [[trunkG, kd.trunk]];
    if (kd.name === 'pine') for (let k = 0; k < 3; k++) { const cg = new THREE.ConeGeometry(1.9 - k * 0.5, 2.6, 9); cg.translate(0, 2.4 + k * 1.5, 0); parts.push([cg, kd.leaf]); }
    else { const bg = new THREE.IcosahedronGeometry(kd.name === 'oak' ? 2.2 : 1.6, 1); bg.scale(1, 0.85, 1); bg.translate(0, trunkH + 0.9, 0); parts.push([bg, kd.leaf]); }
    for (const [pg, color] of parts) {
      const im = new THREE.InstancedMesh(pg, new THREE.MeshStandardMaterial({ color, roughness: 0.95, flatShading: pg !== trunkG }), list.length);
      list.forEach((t, i) => { q.setFromAxisAngle(up, t.a); m4.compose(new THREE.Vector3(t.x, t.y - 0.1, t.z), q, new THREE.Vector3(t.s, t.s, t.s)); im.setMatrixAt(i, m4); });
      im.name = `tree-${kd.name}`; im.userData.beam = pg !== trunkG;   // leaves: walked through, not ground
      g.add(im);
    }
    // Their trunks' collision, by tile.
    for (const t of list) { const key = `${Math.floor(t.x / 24)},${Math.floor(t.z / 24)}`; if (!tile.has(key)) tile.set(key, []); tile.get(key).push(t); }
  });
  const merge = (geos) => {
    let n = 0; for (const x of geos) n += x.attributes.position.count;
    const p = new Float32Array(n * 3), idx = []; let o = 0;
    for (const x of geos) { p.set(x.attributes.position.array, o * 3); const ix = x.index.array; for (let i = 0; i < ix.length; i++) idx.push(ix[i] + o); o += x.attributes.position.count; }
    const m = new THREE.BufferGeometry(); m.setAttribute('position', new THREE.BufferAttribute(p, 3)); m.setIndex(idx); return m;
  };
  for (const [key, list] of tile) {
    const cols = list.map((t) => { const cg = new THREE.CylinderGeometry(0.3 * t.s, 0.3 * t.s, 4, 6); cg.translate(t.x, t.y + 2, t.z); return cg; });
    const m = solid(new THREE.Mesh(merge(cols), hidden)); m.name = `collision_trunks_${key}`; g.add(m);
  }
  // The edge: no way out past the trees.
  const ring = new THREE.CylinderGeometry(RADIUS + 3, RADIUS + 3, 8, 48, 1, true); ring.translate(0, 2, 0);
  const edge = solid(new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide }))); edge.name = 'collision_edge'; g.add(edge);
  // Rocks and logs: about, a few in each clearing's edge.
  const rockM = new THREE.MeshStandardMaterial({ color: 0x8a867c, roughness: 1, flatShading: true }), barkM = new THREE.MeshStandardMaterial({ color: 0x5b4532, roughness: 1 });
  const rock = (x, z, s) => { const m = solid(new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), rockM)); m.position.set(x, H(x, z) + s * 0.25, z); m.scale.set(1, 0.6 + r() * 0.4, 0.8 + r() * 0.4); m.rotation.y = r() * 6; m.name = 'rock'; g.add(m); return m; };
  const log = (x, z, len, a) => { const m = solid(new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.32, len, 8), barkM)); m.rotation.set(0, a, Math.PI / 2, 'YXZ'); m.position.set(x, H(x, z) + 0.28, z); m.name = 'log'; g.add(m); return m; };
  for (let k = 0; k < 60; k++) {
    const a = r() * 6.3, d = r() * RADIUS, x = Math.cos(a) * d, z = Math.sin(a) * d;
    if (lay.trailD(x, z) < 2.5 || lay.clearD(x, z) < -2) continue;
    if (r() < 0.6) rock(x, z, 0.4 + r() * 0.9); else log(x, z, 2.5 + r() * 2.5, r() * 6.3);
  }
  // Bushes: walked through.
  const bushG = new THREE.IcosahedronGeometry(0.7, 0), bushes = [];
  for (let k = 0; k < 260; k++) { const a = r() * 6.3, d = r() * RADIUS, x = Math.cos(a) * d, z = Math.sin(a) * d; if (lay.trailD(x, z) > 1.8 && lay.clearD(x, z) > -1) bushes.push([x, z, 0.6 + r() * 0.8]); }
  const bush = new THREE.InstancedMesh(bushG, new THREE.MeshStandardMaterial({ color: 0x3f5a2a, roughness: 1, flatShading: true }), bushes.length);
  bushes.forEach(([x, z, s], i) => { m4.compose(new THREE.Vector3(x, H(x, z) + 0.3 * s, z), q.identity(), new THREE.Vector3(s, s * 0.7, s)); bush.setMatrixAt(i, m4); });
  bush.userData.beam = true; bush.name = 'bushes'; g.add(bush);
  // Each clearing's feature.
  const fires = [];
  const fire = (x, z, color = 0xff8a3a) => {
    for (let k = 0; k < 5; k++) { const a = (k / 5) * 6.3; const s = solid(new THREE.Mesh(new THREE.DodecahedronGeometry(0.22, 0), rockM)); s.position.set(x + Math.cos(a) * 0.6, H(x, z) + 0.1, z + Math.sin(a) * 0.6); g.add(s); }
    const ember = new THREE.Mesh(new THREE.ConeGeometry(0.35, 0.8, 7), new THREE.MeshBasicMaterial({ color })); ember.position.set(x, H(x, z) + 0.4, z); ember.userData.fx = true; ember.name = 'fire'; g.add(ember);
    const L = new THREE.PointLight(color, 6, 14, 2); L.position.set(x, H(x, z) + 1, z); g.add(L); fires.push({ L, ember, base: 6 });
  };
  const tentM = new THREE.MeshStandardMaterial({ color: 0x7a6a48, roughness: 1, flatShading: true });
  const tent = (x, z, a) => { const m = solid(new THREE.Mesh(new THREE.ConeGeometry(1.4, 1.8, 4), tentM)); m.position.set(x, H(x, z) + 0.9, z); m.rotation.y = a + Math.PI / 4; m.name = 'tent'; g.add(m); };
  const wallM = new THREE.MeshStandardMaterial({ color: 0x8c8478, roughness: 1 });
  const block = (x, z, w, h, d, a, mat = wallM) => { const m = solid(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat)); m.position.set(x, H(x, z) + h / 2 - 0.05, z); m.rotation.y = a; g.add(m); return m; };
  for (const cl of lay.clear) {
    const [cx, cz] = cl.at, a0 = r() * 6.3, off = (d, a) => [cx + Math.cos(a0 + a) * d, cz + Math.sin(a0 + a) * d];
    if (cl.kind === 'start') { fire(cx + 2.5, cz + 2.5); tent(...off(5.5, 0.6), a0); tent(...off(5.5, 2.2), a0 + 1); log(...off(3.8, 1.4), 2.4, a0 + 1.4); continue; }
    if (cl.kind === 'boss') {
      // A ring of standing stones, a red glow at its heart.
      for (let k = 0; k < 9; k++) { const [x, z] = off(cl.r - 2, (k / 9) * 6.3); block(x, z, 1.1, 2.6 + r() * 1.2, 0.7, a0 + (k / 9) * 6.3, rockM); }
      fire(cx, cz, 0xff3322); continue;
    }
    if (cl.feature === 'camp') { fire(...off(1, 0)); tent(...off(4, 1), a0); log(...off(2.6, 3), 2.2, a0); }
    else if (cl.feature === 'ruin') { block(...off(3, 0), 5, 2.2, 0.5, a0); block(...off(3.2, 1.6), 3, 1.4, 0.5, a0 + 1.57); block(...off(-3, 0), 2, 0.9, 0.5, a0); }
    else if (cl.feature === 'stones') { for (let k = 0; k < 5; k++) rock(...off(2 + r() * 3, k * 1.25), 0.8 + r() * 0.7); }
    else if (cl.feature === 'cabin') {
      const [x, z] = off(2, 0), a = a0, w = 4.5, d = 3.5, hh = 2.4;
      const wall = (lx, lz, ww, dd) => block(x + Math.cos(a) * lx - Math.sin(a) * lz, z + Math.sin(a) * lx + Math.cos(a) * lz, ww, hh, dd, -a, barkM);
      wall(0, -d / 2, w, 0.25); wall(-w / 2, 0, 0.25, d); wall(w / 2, 0, 0.25, d); wall(-1.4, d / 2, 1.7, 0.25); wall(1.4, d / 2, 1.7, 0.25);
      const roof = new THREE.Mesh(new THREE.ConeGeometry(3.4, 1.4, 4), tentM); roof.position.set(x, H(x, z) + hh + 0.65, z); roof.rotation.y = -a + Math.PI / 4; roof.scale.set(1, 1, 0.8); g.add(roof);
    } else { log(...off(2, 0), 4, a0); log(...off(2.6, 0.3), 3.5, a0 + 0.2); }
  }
  // The sky: a dome round him (inside the view distance, 110 m; past the fog's end, so it meets the trees in the fog's
  // own colour at the rim), blue overhead.
  const SKY = 100, skyG = new THREE.SphereGeometry(SKY, 24, 12), sc = new Float32Array(skyG.attributes.position.count * 3);
  for (let i = 0; i < skyG.attributes.position.count; i++) { const y = skyG.attributes.position.getY(i) / SKY; c.set(0x9db3a6).convertSRGBToLinear().lerp(new THREE.Color(0.48, 0.66, 0.86), smooth(0, 0.6, y)); sc.set([c.r, c.g, c.b], i * 3); }
  skyG.setAttribute('color', new THREE.BufferAttribute(sc, 3));
  const sky = new THREE.Mesh(skyG, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, depthWrite: false, fog: false }));
  sky.userData.sky = true; sky.userData.beam = true; sky.renderOrder = -10; sky.name = 'sky'; g.add(sky);
  g.add(new THREE.HemisphereLight(0xcfe2ff, 0x3a4a2a, 0.9));
  let t = 0;
  const step = (dt, me) => { t += dt; if (me) sky.position.set(me.x, 0, me.z); fires.forEach((f, i) => { const k = 0.8 + 0.2 * Math.sin(t * 11 + i * 1.7) * Math.sin(t * 7.3 + i); f.L.intensity = f.base * k; f.ember.scale.y = 0.85 + 0.25 * k; }); };
  return { group: g, step, trees: trees.reduce((n, l) => n + l.length, 0) };
}

/** The set doc for a forest of this seed. */
export function doc(seed) {
  const lay = layout(seed);
  const spawns = lay.spawns.map((s, k) => ({ id: `spot-${k}`, position: s.position, tags: ['enemy'], depth: s.depth }));
  const [bx, bz] = lay.boss.at, cells = [];
  for (let x = -lay.boss.r; x <= lay.boss.r; x += 6) for (let z = -lay.boss.r; z <= lay.boss.r; z += 6) if (Math.hypot(x, z) <= lay.boss.r) cells.push([bx + x, bz + z]);
  return {
    id: 'forest', kind: 'dungeon', theme: 'forest', format: 'bnb-set/1', title: 'Forest', seed, sha256: `forest${String(seed).padStart(10, '0')}00000000000000000000000000000000000000000000000000000000`.slice(0, 64),
    floor_y: 0, units: 'm', lighting: 'page', open_air: ['ground'], kit_id: null,
    marks: [{ id: 'main', position: [0, 0, 0], facing_deg: lay.facing, use: ['stand', 'talk'], clear_radius_m: 1 }],
    camera: { main: { arc_deg: [-180, 180], distance_m: [1.2, 3.6], height_m: [0.4, 3] } },
    lights: [{ type: 'ambient', color: '#d8e6d0', intensity: 0.8 }, { type: 'directional', color: '#fff1d6', intensity: 2.2, from: [20, 40, 12] }],
    fog: { color: '#9db3a6', near_m: 30, far_m: 95 },
    spawns, boss_spawns: lay.bossSpots.map((s) => ({ position: s.position, tags: ['enemy', 'boss'] })), boss_room: cells,
    enemies: null, bosses: null, tags: ['forest', 'outdoor', 'generated'], pieces: lay.clear.length, view_distance_m: 110,
  };
}
