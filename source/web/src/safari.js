// The safari (#3910 10457, the owner: "a safari level or something where we're stuck in the jeep start to finish, and
// then a bunch of stuff pops up that we gotta shoot or whatever and drive around"). A track the page joins anew each
// run from the store's kit (bnb-kit/1, theme safari, #3910 10600): 32 m cells, from the ranger camp, one route piece
// after another (a fork's other way capped), to the old lodge, the veld filled in round it. Its route (the pieces'
// paths joined), its ambushes along it, its props (instanced: hundreds of trees and bushes are a few draws), the
// animals that live there (never targets) and its sky.
import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { rng } from './dungeon.js';

const SIDES = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] }, OPP = { n: 's', s: 'n', e: 'w', w: 'e' }, TURN = ['n', 'e', 's', 'w'];
const COL = /^col_/i, COL_WATER = /^col_water/i;
const pickW = (r, list) => { const sum = list.reduce((s, x) => s + x.w, 0); let k = r() * sum; for (const x of list) { k -= x.w; if (k <= 0) return x; } return list[list.length - 1]; };
// A quarter turn clockwise seen from above (north -z): (x, z) -> (-z, x), as the kit says; in three, -90 deg about +y.
const rotXZ = (x, z, q) => { for (let i = 0; i < q; i++) [x, z] = [-z, x]; return [x, z]; };
const sideOf = (s, q) => TURN[(TURN.indexOf(s) + q) % 4];
const key = (i, j) => `${i},${j}`;

/** A piece's point [x, y, z] in its own frame, turned q and placed with its cell [0,0] at `at`, in metres. */
export function place([x, y, z], q, at, cell) { const [a, b] = rotXZ(x, z, q); return [a + at[0] * cell, y, b + at[1] * cell]; }
/** Its facing (deg, 0 = +z, 90 = +x) turned q. */
const faceOf = (f, q) => (((+f || 0) - q * 90) % 360 + 360) % 360;

/** One run's track: placed pieces in order from the camp to the lodge, each with the way it is driven. */
export function layout(seed, kit) {
  for (let k = 0; k < 24; k++) { const L = grow((seed + k * 0x9e3779b1) >>> 0, kit); if (L) { L.seed = seed; return L; } }
  return null;
}

function grow(seed, kit) {
  const r = rng(seed), cell = +kit.grid?.cell_m || 32, P = new Map(kit.pieces.map((p) => [p.id, p])), L = kit.layout || {};
  const start = P.get(L.start || 'start-camp'), boss = P.get(L.boss || 'finish-lodge'), cap = P.get(L.cap || 'track-end');
  const route = kit.pieces.filter((p) => p.role === 'route' && +p.weight > 0);
  if (!start || !boss || !route.length) return null;
  const min = +L.pieces_min || 14, max = +L.pieces_max || 22, want = min + Math.floor(r() * (max - min + 1));
  const used = new Map(), placed = [], caps = [];
  const fits = (cells) => cells.every(([i, j]) => !used.has(key(i, j)));
  const take = (p) => { for (const [i, j] of p.cells) used.set(key(i, j), p); };
  const turnedCells = (piece, q, at) => piece.cells.map(([x, z]) => { const [a, b] = rotXZ(x, z, q); return [a + at[0], b + at[1]]; });
  const doorsOf = (piece, q, at) => piece.doors.map((d) => { const [a, b] = rotXZ(d.cell[0], d.cell[1], q); return { cell: [a + at[0], b + at[1]], side: sideOf(d.side, q), own: d.side, cell0: d.cell }; });
  const out = (d) => [d.cell[0] + SIDES[d.side][0], d.cell[1] + SIDES[d.side][1]];
  // The camp, its one doorway the way on.
  const q0 = Math.floor(r() * 4), s = { piece: start, q: q0, at: [0, 0] };
  s.cells = turnedCells(start, q0, s.at); s.doors = doorsOf(start, q0, s.at); s.entry = null; s.exit = s.doors[0];
  take(s); placed.push(s);
  let open = s.exit;
  for (let n = 0; n < want; n++) {
    const to = out(open); if (used.has(key(...to))) return null;
    let done = null;
    for (let tries = 0; tries < 12 && !done; tries++) {
      const pc = pickW(r, route.map((p) => ({ p, w: +p.weight }))).p;
      for (const q of [0, 1, 2, 3].sort(() => r() - 0.5)) {
        const d0 = pc.doors.map((d, k) => ({ d, k })).filter(({ d }) => sideOf(d.side, q) === OPP[open.side]);
        for (const { d } of d0) {
          const [a, b] = rotXZ(d.cell[0], d.cell[1], q), at = [to[0] - a, to[1] - b];
          const cells = turnedCells(pc, q, at); if (!fits(cells)) continue;
          const doors = doorsOf(pc, q, at), entry = doors.find((x) => x.own === d.side && x.cell[0] === to[0] && x.cell[1] === to[1]);
          const exits = doors.filter((x) => x !== entry && !cells.some(([i, j]) => i === out(x)[0] && j === out(x)[1]));
          // Each way out must face an empty cell (a fork's other way gets the cap); the one taken, one with room past it.
          const free = exits.filter((x) => !used.has(key(...out(x))) && !cells.some(([i, j]) => key(i, j) === key(...out(x))));
          if (free.length !== exits.length || !free.length) continue;
          // (Only a way its paths join to the one it came in by: a fork entered by a branch leaves by its stem.)
          const joined = (x) => !pc.route?.length || pc.route.some((w) => w.doors?.includes(entry.own) && w.doors?.includes(x.own));
          const roomy = free.filter(joined).filter((x) => { const c = out(x); return Object.values(SIDES).some(([di, dj]) => !used.has(key(c[0] + di, c[1] + dj)) && !cells.some(([i, j]) => i === c[0] + di && j === c[1] + dj)); });
          if (!roomy.length) continue;
          const exit = roomy[Math.floor(r() * roomy.length)];
          done = { piece: pc, q, at, cells, doors, entry, exit, others: free.filter((x) => x !== exit) };
          break;
        }
        if (done) break;
      }
    }
    if (!done) return null;
    take(done); placed.push(done);
    for (const o of done.others) { const c = out(o); if (cap && !used.has(key(...c))) { const cq = (TURN.indexOf(OPP[o.side]) - TURN.indexOf(cap.doors[0].side) + 4) % 4; const cp = { piece: cap, q: cq, at: c, cells: [c] }; take(cp); caps.push(cp); } }
    open = done.exit;
  }
  // The lodge at the end, its doorway meeting the last.
  const to = out(open); let end = null;
  for (const q of [0, 1, 2, 3]) {
    const d = boss.doors[0]; if (sideOf(d.side, q) !== OPP[open.side]) continue;
    const [a, b] = rotXZ(d.cell[0], d.cell[1], q), at = [to[0] - a, to[1] - b], cells = turnedCells(boss, q, at);
    if (!fits(cells)) continue;
    end = { piece: boss, q, at, cells, doors: doorsOf(boss, q, at) }; end.entry = end.doors[0]; end.exit = null; break;
  }
  if (!end) return null;
  take(end); placed.push(end);
  // The veld round it: every empty cell within fill_cells of the track.
  const fillers = (L.filler || []).map((id) => P.get(id)).filter(Boolean), fill = [], F = +L.fill_cells || 2;
  if (fillers.length) for (const p of [...placed, ...caps]) for (const [i, j] of p.cells) for (let di = -F; di <= F; di++) for (let dj = -F; dj <= F; dj++) {
    const c = [i + di, j + dj]; if (used.has(key(...c))) continue;
    const f = { piece: fillers[Math.floor(r() * fillers.length)], q: Math.floor(r() * 4), at: c, cells: [c] }; used.set(key(...c), f); fill.push(f);
  }
  // The way it is driven: each piece's path from the doorway it is entered by to the one it is left by.
  const path = [], spans = [];
  for (const p of placed) {
    const paths = p.piece.route || []; let pts = null, loop = false;
    // (Which way each path runs, by where its ends are: the end nearest the doorway it is entered by first; the camp's,
    // the end nearest its way out last. A door's middle, in the piece's own frame: its cell's centre and half a cell out.)
    const mid = (d) => [d.cell0[0] * cell + SIDES[d.own][0] * cell / 2, d.cell0[1] * cell + SIDES[d.own][1] * cell / 2];
    const near = (pt, m) => Math.hypot(pt[0] - m[0], pt[2] - m[1]);
    const orient = (w, door, first) => { const q = w.points.slice(); if (!door || q.length < 2) return q; const m = mid(door), a = near(q[0], m), b = near(q[q.length - 1], m); return (first ? b < a : a < b) ? q.reverse() : q; };
    if (p === s) { const w = paths[0]; if (w) pts = orient(w, p.exit, false); }
    else if (p === end) { const w = paths[0]; if (w) { loop = !!w.loop; pts = loop ? w.points.slice() : orient(w, p.entry, true); if (loop) { const m = mid(p.entry); let k0 = 0, d0 = Infinity; pts.forEach((x, k) => { const d = near(x, m); if (d < d0) { d0 = d; k0 = k; } }); pts = [...pts.slice(k0), ...pts.slice(0, k0)]; } } }
    else {
      const w = paths.find((x) => x.doors?.includes(p.entry.own) && x.doors?.includes(p.exit.own)) || paths[0];
      if (w) pts = orient(w, p.entry, true);
    }
    const from = path.length;
    for (const pt of pts || []) path.push(place(pt, p.q, p.at, cell));
    spans.push({ p, from, to: path.length, loop });
  }
  return { cell, placed, caps, fill, start: s, end, path, spans, kit };
}

/** The set doc for a safari of this seed: marks (the jeep's place), spawns, lights and fog from the kit. */
export function doc(seed, kit) {
  const lay = layout(seed, kit);
  if (!lay) return null;
  const c = lay.cell, s = lay.start, vs = s.piece.vehicle_spawn || { position: [0, 0, 0], facing_deg: 0 };
  const at = place(vs.position, s.q, s.at, c), face = faceOf(vs.facing_deg, s.q);
  const foot = [], veh = [];
  for (const p of lay.placed.slice(2)) {
    for (const f of p.piece.attack_mode?.foot_spawns || []) foot.push({ id: `spot-${foot.length}`, position: place(f.position, p.q, p.at, c), tags: ['enemy'] });
    for (const v of p.piece.attack_mode?.vehicle_spawns || []) veh.push({ ...v, position: place(v.position, p.q, p.at, c), facing_deg: faceOf(v.facing_deg, p.q) });
  }
  const Lk = kit.lighting || {}, sun = Lk.sun?.direction || [0.5, -0.5, 0.5];
  const bs = lay.end.piece.boss_spawn;
  return {
    id: 'safari', kind: 'dungeon', theme: 'safari', format: 'bnb-set/1', title: 'Safari', seed, kit_id: kit.id,
    sha256: `safari${String(seed).padStart(10, '0')}0000000000000000000000000000000000000000000000000000000`.slice(0, 64),
    floor_y: 0, units: 'm', lighting: 'page', open_air: ['ground'],
    // He stands 4.5 m behind the jeep's place facing along it: it is put 4.5 m ahead of him, facing his way.
    marks: [{ id: 'main', position: [at[0] - Math.sin(face * Math.PI / 180) * 4.5, at[1], at[2] - Math.cos(face * Math.PI / 180) * 4.5], facing_deg: face, use: ['stand', 'talk'], clear_radius_m: 1 }],
    camera: { main: { arc_deg: [-180, 180], distance_m: [1.2, 3.6], height_m: [0.4, 3] } },
    lights: [{ type: 'ambient', color: Lk.ambient?.color || '#b9a487', intensity: (+Lk.ambient?.intensity || 0.55) * 1.4 }, { type: 'directional', color: Lk.sun?.color || '#ffc98a', intensity: +Lk.sun?.intensity || 2.6, from: sun.map((v) => -v * 60) }],
    fog: Lk.fog ? { color: Lk.fog.color, near_m: Lk.fog.near_m, far_m: Lk.fog.far_m } : undefined,
    spawns: foot, boss_spawns: bs ? [{ position: place(bs, lay.end.q, lay.end.at, c), tags: ['enemy', 'boss'] }] : [],
    attack_mode: { npcs: kit.attack_mode?.npcs || [], vehicle_spawns: veh, max_alive: 6 },
    safari: { vehicle: kit.vehicle?.id || 'vehicle-quarter-ton-4x4', at, facing_deg: face, pieces: lay.placed.length },
    tags: ['safari', 'outdoor', 'generated'], pieces: lay.placed.length, view_distance_m: Math.round((+Lk.fog?.far_m || 420) + 40),
  };
}

/** Its route and ambushes in the doc's frame, for the ride (app.js): path points, each piece's span, the ambushes
 *  (where, what kind, how many, the point on the path that springs it), the speeds. */
export function ride(seed, kit) {
  const lay = layout(seed, kit); if (!lay) return null;
  const c = lay.cell, ambushes = [];
  for (const sp of lay.spans) {
    const p = sp.p, n = sp.to - sp.from;
    for (const a of p.piece.ambush || []) {
      if (sp.p === lay.start || lay.placed.indexOf(p) < 1) continue;
      const k = sp.from + Math.max(0, Math.min(n - 1, Math.round((+a.route_frac || 0.5) * (n - 1))));
      ambushes.push({ id: a.id, kind: a.kind, at: place(a.position, p.q, p.at, c), facing_deg: faceOf(a.facing_deg, p.q), max: Math.max(1, Math.min(6, +a.max || 3)), spread: +a.spread_m || 3, spring: k, piece: p.piece.id });
    }
  }
  ambushes.sort((a, b) => a.spring - b.spring);
  const bossFrom = lay.spans[lay.spans.length - 1].from;
  return { path: lay.path, spans: lay.spans.map((x) => ({ id: x.p.piece.id, from: x.from, to: x.to, loop: x.loop, kph: +x.p.piece.speed_kph || 30 })), ambushes, bossFrom, kinds: kit.ambush?.kinds || {} };
}

/** The safari, drawn: every placed piece's model, its colliders (col_*) hidden and met, its props instanced, its
 *  animals, its sky. Returns { group, step(dt, me) }. */
export async function build(seed, kit, load) {
  const lay = layout(seed, kit), g = new THREE.Group(); g.name = 'safari';
  if (!lay) return { group: g, step: () => {} };
  const c = lay.cell, P = new Map(kit.pieces.map((p) => [p.id, p])), files = new Map();
  const model = (file) => { if (!files.has(file)) files.set(file, load(file)); return files.get(file); };
  const hidden = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
  const lods = [], holders = [];
  // Past the fog's far end nothing is seen: cells and props beyond it are not drawn at all.
  const FAR = (+kit.lighting?.fog?.far_m || 420) + 20;
  const colliders = (root) => root.traverse((o) => {
    for (let q = o; q && q !== root.parent; q = q.parent) if (COL.test(q.name || '') || COL.test(q.userData?.name || '')) {
      if (o.isMesh) { o.userData.collider = true; o.userData.solidAnyway = true; o.material = hidden; if (COL_WATER.test(q.name || '')) o.name = `collision_water_${o.name}`; }
      o.visible = false; break;
    }
  });
  const putPiece = async (p) => {
    const root = (await model(p.piece.file)).scene.clone(true), holder = new THREE.Group();
    holder.add(root); holder.position.set(p.at[0] * c, 0, p.at[1] * c); holder.rotation.y = -p.q * Math.PI / 2; holder.name = `piece-${p.piece.id}`;
    colliders(root);
    for (const n of p.piece.hidden_at_rest || []) { const o = root.getObjectByName(n); if (o) o.visible = false; }
    const L = p.piece.lods;
    if (Array.isArray(L)) for (const l of L) { const near = root.getObjectByName(l.node), far = l.far && root.getObjectByName(l.far); if (near) lods.push({ near, far, m: +l.switch_m || +l.max_m || 60, at: new THREE.Vector3(p.at[0] * c, 1, p.at[1] * c) }); }
    // (A route piece's grass by cell: its nodes of each level's prefix shown from the last level's reach to their own.)
    else if (Array.isArray(L?.levels)) {
      holder.updateMatrixWorld(true);
      const box = new THREE.Box3();
      L.levels.forEach((lv, i) => {
        const min = i ? +L.levels[i - 1].max_m || 0 : 0, max = +lv.max_m || 60, pre = String(lv.prefix || '');
        if (!pre) return;
        root.traverse((o) => { if (o !== root && (o.name || '').startsWith(pre) && !(o.parent?.name || '').startsWith(pre)) { box.setFromObject(o); if (!box.isEmpty()) lods.push({ band: o, min, max, at: box.getCenter(new THREE.Vector3()).setY(1) }); } });
      });
    }
    root.traverse((o) => { if (o.isMesh && o.visible && !o.userData.collider) { o.receiveShadow = true; } });
    g.add(holder); holders.push({ o: holder, x: p.at[0] * c, z: p.at[1] * c, r: Math.max(1, ...p.cells.map(([i, j]) => Math.hypot(i - p.at[0], j - p.at[1]))) * c + c * 0.75 });
  };
  const all = [...lay.placed, ...lay.caps, ...lay.fill];
  await Promise.all(all.map(putPiece));
  // Props: each prop piece's meshes as instanced meshes, near and far (its lod nodes), the instances from every
  // placed piece's scatter list. Trees get a trunk capsule each (a collider), rocks their own col_hull.
  const want = new Map();
  for (const p of all) for (const s of p.piece.scatter || []) {
    const pp = P.get(s.piece); if (!pp) continue;
    const at = place(s.position, p.q, p.at, c), yaw = THREE.MathUtils.degToRad(-(+s.yaw_deg || 0)) - p.q * Math.PI / 2;
    if (!want.has(pp.id)) want.set(pp.id, []);
    want.get(pp.id).push({ at, yaw, s: +s.scale || 1 });
  }
  const props = [], m4 = new THREE.Matrix4(), qq = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), sc = new THREE.Vector3();
  const colG = [];
  await Promise.all([...want].map(async ([id, list]) => {
    const pp = P.get(id), root = (await model(pp.file)).scene.clone(true); root.updateMatrixWorld(true);
    const levels = (pp.lods?.length ? pp.lods : [{ node: null, max_m: 400 }]).map((l, i, a) => ({ node: l.node ? root.getObjectByName(l.node) : root, max: +l.max_m || 400, min: i ? +a[i - 1].max_m || 0 : 0 }));
    for (const lv of levels) {
      if (!lv.node) continue;
      lv.node.traverse((o) => {
        if (!o.isMesh || COL.test(o.name || '') || COL.test(o.parent?.name || '')) return;
        const im = new THREE.InstancedMesh(o.geometry, o.material, list.length); im.name = `prop-${id}`;
        const local = o.matrixWorld.clone();
        list.forEach((t, i) => { qq.setFromAxisAngle(up, t.yaw); m4.compose(new THREE.Vector3(...t.at), qq, sc.setScalar(t.s)).multiply(local); im.setMatrixAt(i, m4); });
        im.computeBoundingSphere(); im.userData.beam = true; im.frustumCulled = true;
        props.push({ im, list, min: lv.min, max: lv.max, all: im.instanceMatrix.array.slice() });
        g.add(im);
      });
    }
    // Their collision: a capsule (trees: a trunk), or their own col_ nodes.
    const col = pp.collision || {};
    if (col.mode === 'capsule') for (const t of list) { const cg = new THREE.CylinderGeometry((+col.radius_m || 0.2) * t.s * 1.3, (+col.radius_m || 0.2) * t.s * 1.3, (+col.height_m || 3) * t.s, 6); cg.translate(t.at[0], t.at[1] + (+col.height_m || 3) * t.s / 2, t.at[2]); colG.push(cg); }
    if (col.mode === 'nodes' || !col.mode) root.traverse((o) => {
      if (!o.isMesh || !(COL.test(o.name || '') || COL.test(o.parent?.name || ''))) return;
      for (const t of list) { const geo = o.geometry.clone(); qq.setFromAxisAngle(up, t.yaw); geo.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(...t.at), qq, sc.setScalar(t.s)).multiply(o.matrixWorld)); colG.push(geo); }
    });
  }));
  // (All the props' colliders as one hidden mesh: met by rays and wheels, never drawn.)
  if (colG.length) {
    let n = 0; for (const x of colG) n += x.attributes.position.count;
    const pos = new Float32Array(n * 3), idx = []; let o = 0;
    for (const x of colG) { pos.set(x.attributes.position.array.subarray(0, x.attributes.position.count * 3), o * 3); if (x.index) for (const v of x.index.array) idx.push(v + o); else for (let k = 0; k < x.attributes.position.count; k++) idx.push(o + k); o += x.attributes.position.count; }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setIndex(idx);
    const m = new THREE.Mesh(geo, hidden); m.name = 'collision_props'; m.userData.collider = true; m.userData.solidAnyway = true; m.visible = false; g.add(m);
  }
  const herdG = new THREE.Group(); herdG.name = 'animals'; g.add(herdG);
  // The animals that live there: never targets (walked and shot through), moving off from the jeep within 25 m.
  const herd = [];
  // (The veld's own only next to the track: the hundred cells round it would put 300 skinned animals in the room.)
  const routeCells = new Set([...lay.placed, ...lay.caps].flatMap((p) => p.cells.map(([i, j]) => key(i, j))));
  const besideTrack = (p) => !lay.fill.includes(p) || p.cells.some(([i, j]) => [-1, 0, 1].some((di) => [-1, 0, 1].some((dj) => routeCells.has(key(i + di, j + dj)))));
  await Promise.all(all.filter(besideTrack).flatMap((p) => (p.piece.ambient || []).map(async (a) => {
    const ap = P.get(a.piece); if (!ap) return;
    const gl = await model(ap.file);
    for (let k = 0; k < Math.max(1, +a.count || 1); k++) {
      const o = cloneSkinned(gl.scene), r = rng((seed ^ (k + 1) * 7919 ^ herd.length * 104729) >>> 0);
      const at = place(a.position, p.q, p.at, c), sp = +a.spread_m || 0;
      o.position.set(at[0] + (r() - 0.5) * sp * 2, at[1], at[2] + (r() - 0.5) * sp * 2);
      o.rotation.y = THREE.MathUtils.degToRad(faceOf(a.facing_deg, p.q) + (r() - 0.5) * 40);
      o.traverse((m) => { m.userData.beam = true; m.userData.ambient = true; if (m.isMesh) m.frustumCulled = false; });
      o.name = `animal-${ap.id}`;
      const clips = gl.animations || [], mixer = clips.length ? new THREE.AnimationMixer(o) : null, clip = (n) => clips.find((x) => x.name === n) || clips.find((x) => x.name.toLowerCase().includes(n));
      const h = { o, mixer, clip, home: o.position.clone(), mode: a.clip || null, act: null, t: r() * 3 };
      h.play = (n) => { if (!mixer || h.mode === n && h.act) return; const cl = clip(n); if (!cl) return; const x = mixer.clipAction(cl); x.reset().fadeIn(0.3).play(); if (h.act && h.act !== x) h.act.fadeOut(0.3); h.act = x; h.mode = n; };
      if (a.clip) h.play(a.clip); else h.still = true;
      if (h.act) h.act.time = r() * (h.act.getClip().duration || 1);
      herd.push(h); herdG.add(o); h.near = true;
    }
  })));
  // The sky: its piece round him, unlit, past the fog.
  const skyP = P.get(kit.layout?.sky || 'sky');
  let sky = null;
  if (skyP) {
    sky = (await model(skyP.file)).scene.clone(true); sky.name = 'sky';
    sky.traverse((o) => { o.userData.sky = true; o.userData.beam = true; if (o.isMesh) { o.renderOrder = -10; const m = o.material; o.material = new THREE.MeshBasicMaterial({ map: m.map || m.emissiveMap || null, color: m.map || m.emissiveMap ? 0xffffff : m.color, side: THREE.BackSide, depthWrite: false, fog: false }); o.frustumCulled = false; } });
    // (Inside the view's far end: a dome of 1800 m past it is not drawn at all.)
    const bs = new THREE.Box3().setFromObject(sky).getBoundingSphere(new THREE.Sphere()), view = (+kit.lighting?.fog?.far_m || 420) + 40;
    if (bs.radius > view * 0.9) sky.scale.setScalar((view * 0.9) / bs.radius);
    g.add(sky);
  }
  // Its pieces and props never move in it: each one's matrix made once (a room that moves with a ride walks them all).
  g.updateMatrixWorld(true);
  for (const h of holders) h.o.traverse((o) => { o.matrixAutoUpdate = false; });
  for (const p of props) p.im.matrixAutoUpdate = false;
  const hemi = kit.lighting?.hemisphere; if (hemi) g.add(new THREE.HemisphereLight(hemi.sky || 0x9fb3c8, hemi.ground || 0x8a6d48, (+hemi.intensity || 0.45) * 1.4));
  let lodT = 0;
  const step = (dt, me) => {
    lodT -= dt;
    if (sky && me) sky.position.set(me.x, 0, me.z);
    if (lodT <= 0 && me) {
      lodT = 0.5;
      for (const h of holders) h.o.visible = Math.hypot(h.x - me.x, h.z - me.z) - h.r < FAR;
      for (const l of lods) { const d = l.at.distanceTo(me); if (l.band) { l.band.visible = d >= l.min && d < l.max; continue; } const n = d < l.m; l.near.visible = n; if (l.far) l.far.visible = !n; }
      // Each prop level: only the instances in its band (near detail near, far beyond), packed to the front.
      for (const p of props) {
        let n = 0; const A = p.im.instanceMatrix.array;
        for (let i = 0; i < p.list.length; i++) {
          const t = p.list[i].at, d = Math.hypot(t[0] - me.x, t[2] - me.z);
          if (d < p.min || d >= Math.min(p.max, FAR)) continue;
          A.set(p.all.subarray(i * 16, i * 16 + 16), n * 16);
          n++;
        }
        p.im.count = n; p.im.instanceMatrix.needsUpdate = true;
      }
    }
    // The animals: grazing; off at a walk, then a run, from him within 25 m; back home once he has gone.
    // (Only those within 160 m drawn and moving: a skinned animal costs every frame wherever it is.)
    // (Out of the room's tree, not only hidden: when the room moves, everything under it, bones and all, is worked out
    // again; 200 animals far off cost most of a frame while the agent rode, 2026-12-25.)
    // The nearest 24 within 160 m (each one's bones are worked out every frame the room moves: 13 ms for 60 of them).
    if (lodT === 0.5 && me) {
      const by = herd.map((h) => [Math.hypot(h.o.position.x - me.x, h.o.position.z - me.z), h]).filter((x) => x[0] < 160).sort((a, b) => a[0] - b[0]).slice(0, 24), keep = new Set(by.map((x) => x[1]));
      for (const h of herd) { const n = keep.has(h); if (n !== h.near) { h.near = n; if (n) herdG.add(h.o); else h.o.removeFromParent(); } }
    }
    for (const h of herd) {
      if (!h.near) continue;
      h.mixer?.update(dt);
      if (h.still || !me) continue;
      const away = new THREE.Vector3(h.o.position.x - me.x, 0, h.o.position.z - me.z), d = away.length();
      let speed = 0, dir = null;
      if (d < 25) { speed = d < 14 ? 7 : 2.2; dir = away.normalize(); h.play(d < 14 ? 'run' : 'walk'); }
      else if (h.o.position.distanceTo(h.home) > 2) { const back = h.home.clone().sub(h.o.position).setY(0); if (d > 45) { speed = 1.6; dir = back.normalize(); h.play('walk'); } else h.play(h.mode === 'run' || h.mode === 'walk' ? 'idle' : h.mode); }
      else if (h.mode === 'run' || h.mode === 'walk') h.play('graze');
      if (dir) { h.o.position.addScaledVector(dir, speed * dt); const yaw = Math.atan2(dir.x, dir.z); h.o.rotation.y += Math.atan2(Math.sin(yaw - h.o.rotation.y), Math.cos(yaw - h.o.rotation.y)) * Math.min(1, dt * 4); }
    }
  };
  return { group: g, step, herd: herd.length, props: props.length, pieces: all.length };
}
