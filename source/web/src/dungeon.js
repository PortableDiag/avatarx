// A dungeon made new for each playthrough (the owner, 2026-12-18: "a dungeon crawler map with the agent, but its
// unique on each playthrough and generated (from a preset group of tunnels/corridors) so that its new each time with
// diff enemies and spawn locations"). From a seed: pieces on a grid of 6 m cells joined door to door (a start room,
// corridors, corners, rooms, a boss room at the far end), every unused doorway walled, enemy spots in the rooms, and
// the enemies of this run drawn from those here.
//
// The pieces are a kit's (bnb-kit/1, from the store: kit.json pieces [{id, kind, cells, doors, spawns, weight}]); until
// a kit is here the page's own stand-ins, the same shapes drawn plainly (stone floor, walls, ceiling, torches).
import * as THREE from 'three';

export const CELL = 6, HIGH = 4, DOOR_W = 3, DOOR_H = 3;
const SIDES = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] }, OPP = { n: 's', s: 'n', e: 'w', w: 'e' };
const TURN = ['n', 'e', 's', 'w'];

// The stand-in kit: each piece's cells (its own grid, [0,0] first) and doorways.
export const STAND_IN = [
  { id: 'start', kind: 'start', cells: [[0, 0]], doors: [{ cell: [0, 0], side: 's' }], weight: 0 },
  { id: 'corridor', kind: 'corridor', cells: [[0, 0]], doors: [{ cell: [0, 0], side: 'n' }, { cell: [0, 0], side: 's' }], weight: 5 },
  { id: 'long-corridor', kind: 'corridor', cells: [[0, 0], [0, 1]], doors: [{ cell: [0, 0], side: 'n' }, { cell: [0, 1], side: 's' }], weight: 3 },
  { id: 'corner', kind: 'corner', cells: [[0, 0]], doors: [{ cell: [0, 0], side: 's' }, { cell: [0, 0], side: 'e' }], weight: 4 },
  { id: 'tee', kind: 'tee', cells: [[0, 0]], doors: [{ cell: [0, 0], side: 's' }, { cell: [0, 0], side: 'e' }, { cell: [0, 0], side: 'w' }], weight: 3 },
  { id: 'cross', kind: 'cross', cells: [[0, 0]], doors: TURN.map((side) => ({ cell: [0, 0], side })), weight: 1.5 },
  { id: 'room', kind: 'room', cells: [[0, 0]], doors: [{ cell: [0, 0], side: 's' }, { cell: [0, 0], side: 'n' }, { cell: [0, 0], side: 'e' }], weight: 3, spawns: [[-1.5, 0, -1.5], [1.5, 0, 1]] },
  { id: 'big-room', kind: 'big_room', cells: [[0, 0], [1, 0], [0, 1], [1, 1]], doors: [{ cell: [0, 1], side: 's' }, { cell: [1, 0], side: 'n' }, { cell: [1, 1], side: 'e' }, { cell: [0, 0], side: 'w' }], weight: 2, spawns: [[1, 0, 1], [4.5, 0, 0.5], [0.5, 0, 5], [5, 0, 5]] },
  { id: 'dead-end', kind: 'dead_end', cells: [[0, 0]], doors: [{ cell: [0, 0], side: 's' }], weight: 0.6, spawns: [[0, 0, -1.5]] },
  { id: 'boss', kind: 'boss', cells: [[0, 0], [1, 0], [0, 1], [1, 1], [0, 2], [1, 2]], doors: [{ cell: [0, 2], side: 's' }], weight: 0, spawns: [[3, 0, 6]] },
];

// The same random numbers from the same seed (mulberry32).
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const pickW = (r, list) => { const sum = list.reduce((s, x) => s + x.w, 0); let k = r() * sum; for (const x of list) { k -= x.w; if (k <= 0) return x; } return list[list.length - 1]; };

// A piece turned by q quarter turns clockwise (seen from above, north -Z): its cells, doors and spots.
function turned(piece, q) {
  const rot = ([x, z]) => { let p = [x, z]; for (let i = 0; i < q; i++) p = [-p[1], p[0]]; return p; };
  const side = (s) => TURN[(TURN.indexOf(s) + q) % 4];
  const cells = piece.cells.map(rot);
  const doors = piece.doors.map((d) => ({ cell: rot(d.cell), side: side(d.side) }));
  // Its spots: in the piece's frame (cell [0,0] centre at 0), x and z in metres.
  const spawns = (piece.spawns || []).map(([x, y, z]) => { let p = [x, z]; for (let i = 0; i < q; i++) p = [-p[1], p[0]]; return [p[0], y, p[1]]; });
  return { cells, doors, spawns };
}

/** The layout of one dungeon: placed pieces {piece, q, at:[i,j] (its [0,0] cell), cells, doors, spawns}, the joins
 *  between cells, the start, the boss room and the enemy spots (metres, the dungeon's frame: cell [i,j]'s centre at
 *  (i*CELL, 0, j*CELL)). */
export function layout(seed, opts = {}) {
  // Too small (boxed in early) or no boss room: the next try of the same seed, the same every time.
  let best = null;
  for (let k = 0; k < 8; k++) {
    const L = grow((seed + k * 0x9e3779b1) >>> 0, opts);
    L.seed = seed;
    if (!best || L.placed.length > best.placed.length) best = L;
    if (L.boss && L.placed.length >= (opts.size || 22) * 0.8) return L;
  }
  return best;
}

function grow(seed, { pieces = STAND_IN, size = 22 } = {}) {
  const r = rng(seed), used = new Map(), placed = [], open = [], joins = new Set();
  const key = (i, j) => `${i},${j}`;
  const put = (piece, q, at) => {
    const t = turned(piece, q), cells = t.cells.map(([x, z]) => [x + at[0], z + at[1]]);
    if (cells.some(([i, j]) => used.has(key(i, j)))) return null;
    const p = { piece, q, at, cells, doors: t.doors.map((d) => ({ cell: [d.cell[0] + at[0], d.cell[1] + at[1]], side: d.side })), spawns: t.spawns.map(([x, y, z]) => [x + at[0] * CELL, y, z + at[1] * CELL]), n: placed.length };
    for (const [i, j] of cells) used.set(key(i, j), p);
    placed.push(p);
    return p;
  };
  const start = pieces.find((p) => p.kind === 'start') || pieces[0];
  size = Math.max(size, pieces.minPieces || 0);
  const s = put(start, Math.floor(r() * 4), [0, 0]);
  s.depth = 0;
  for (const d of s.doors) open.push({ d, from: s });
  const kinds = pieces.filter((p) => p.weight > 0 && p.kind !== 'boss' && p.kind !== 'start' && p.kind !== 'cap');
  // Grow: an open doorway at random, a piece that fits it (turned so one of its doorways meets it), where it is free.
  let tries = 0;
  while (placed.length < size && open.length && tries++ < size * 40) {
    const k = Math.floor(r() * open.length), { d, from } = open[k];
    const to = [d.cell[0] + SIDES[d.side][0], d.cell[1] + SIDES[d.side][1]];
    if (used.has(key(...to))) { open.splice(k, 1); continue; }
    // Rooms and dead ends thin out the further from the start; corridors carry on.
    // With one doorway left open, never a piece of one door (a room or a dead end that ends it at two pieces).
    const last = open.length <= 1;
    const piece = pickW(r, kinds.filter((p) => !last || p.doors.length > 1).map((p) => ({ ...p, w: p.weight * (p.kind === 'dead_end' && placed.length < size * 0.6 ? 0.2 : 1) }))).id;
    const pc = kinds.find((p) => p.id === piece);
    let done = null;
    for (const q of [0, 1, 2, 3].sort(() => r() - 0.5)) {
      const t = turned(pc, q);
      for (const pd of t.doors.filter((x) => x.side === OPP[d.side])) {
        const at = [to[0] - pd.cell[0], to[1] - pd.cell[1]];
        done = put(pc, q, at);
        if (done) { done.depth = from.depth + 1; joins.add(`${key(...d.cell)}|${key(...to)}`); joins.add(`${key(...to)}|${key(...d.cell)}`); for (const x of done.doors) if (!(x.cell[0] === to[0] && x.cell[1] === to[1] && x.side === OPP[d.side])) open.push({ d: x, from: done }); break; }
      }
      if (done) break;
    }
    open.splice(k, 1);
  }
  // The boss room at the deepest open doorway it fits.
  const boss = pieces.find((p) => p.kind === 'boss');
  let bossAt = null;
  if (boss) {
    for (const { d, from } of [...open].sort((a, b) => b.from.depth - a.from.depth)) {
      const to = [d.cell[0] + SIDES[d.side][0], d.cell[1] + SIDES[d.side][1]];
      if (used.has(key(...to))) continue;
      for (const q of [0, 1, 2, 3]) {
        const t = turned(boss, q), pd = t.doors.find((x) => x.side === OPP[d.side]);
        if (!pd) continue;
        bossAt = put(boss, q, [to[0] - pd.cell[0], to[1] - pd.cell[1]]);
        if (bossAt) { bossAt.depth = from.depth + 1; joins.add(`${key(...d.cell)}|${key(...to)}`); joins.add(`${key(...to)}|${key(...d.cell)}`); break; }
      }
      if (bossAt) break;
    }
  }
  // Neighbouring cells of one piece are open to each other.
  for (const p of placed) for (const [i, j] of p.cells) for (const [, [di, dj]] of Object.entries(SIDES)) if (used.get(key(i + di, j + dj)) === p) joins.add(`${key(i, j)}|${key(i + di, j + dj)}`);
  // Enemy spots: the pieces' own, never in the start; the boss room's kept apart.
  const spawns = [], bossSpots = [];
  // The boss's own spot (a kit's boss_spawn), turned with its room.
  if (bossAt?.piece.boss_spawn) { const t = turned({ cells: [], doors: [], spawns: [bossAt.piece.boss_spawn] }, bossAt.q).spawns[0]; bossSpots.push({ position: [t[0] + bossAt.at[0] * CELL, t[1], t[2] + bossAt.at[1] * CELL], boss: true }); }
  for (const p of placed) {
    // None in the start or next to it: he comes in to quiet.
    if (p === s || p.depth < 2) continue;
    for (const sp of p.spawns) (p === bossAt ? (bossAt.piece.boss_spawn ? spawns : bossSpots) : spawns).push({ position: sp, depth: p.depth, piece: p.piece.id });
    // A corridor's middle too, now and then.
    if (!p.spawns.length && p.depth > 1 && r() < 0.35) spawns.push({ position: [p.at[0] * CELL, 0, p.at[1] * CELL], depth: p.depth, piece: p.piece.id });
  }
  // Every doorway left facing an empty cell: closed (a kit's door cap there, turned so its own doorway meets it).
  const caps = [];
  for (const p of placed) for (const d of p.doors) {
    const to = [d.cell[0] + SIDES[d.side][0], d.cell[1] + SIDES[d.side][1]];
    if (!used.has(key(...to))) caps.push({ cell: to, side: OPP[d.side] });
  }
  const sd = s.doors[0];
  return { seed, placed, joins, used, start: s, boss: bossAt, spawns, bossSpots, caps, facing: { n: 180, e: 90, s: 0, w: -90 }[sd.side] };
}

// Plain stone, drawn once: a canvas texture with blocks.
let stoneTex = null;
function stone() {
  if (stoneTex) return stoneTex;
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'); g.fillStyle = '#6b6660'; g.fillRect(0, 0, 256, 256);
  for (let y = 0; y < 8; y++) for (let x = 0; x < 4; x++) {
    const v = 90 + Math.floor(Math.random() * 30); g.fillStyle = `rgb(${v},${v - 4},${v - 10})`;
    g.fillRect(x * 64 + (y % 2) * 32 + 2, y * 32 + 2, 60, 28);
  }
  stoneTex = new THREE.CanvasTexture(c); stoneTex.wrapS = stoneTex.wrapT = THREE.RepeatWrapping; stoneTex.colorSpace = THREE.SRGBColorSpace;
  return stoneTex;
}

// Hull plating, drawn once: panels with seams and rivets (a starship's stand-in walls, floor and ceiling).
let plateTex = null;
function plate() {
  if (plateTex) return plateTex;
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'); g.fillStyle = '#7c8590'; g.fillRect(0, 0, 256, 256);
  const r = rng(11);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 2; x++) {
    const v = 112 + Math.floor(r() * 22); g.fillStyle = `rgb(${v},${v + 6},${v + 14})`; g.fillRect(x * 128 + 3, y * 64 + 3, 122, 58);
    g.fillStyle = 'rgba(40,46,56,0.8)'; for (const [px, py] of [[8, 8], [117, 8], [8, 53], [117, 53]]) g.fillRect(x * 128 + px, y * 64 + py, 3, 3);
  }
  plateTex = new THREE.CanvasTexture(c); plateTex.wrapS = plateTex.wrapT = THREE.RepeatWrapping; plateTex.colorSpace = THREE.SRGBColorSpace;
  return plateTex;
}

// Old wallpaper (stripes, a faded damask dot) and floorboards, drawn once: the haunted house's stand-ins.
let paperTex = null, boardTex = null;
function paper() {
  if (paperTex) return paperTex;
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'); g.fillStyle = '#4a3c44'; g.fillRect(0, 0, 256, 256);
  for (let x = 0; x < 256; x += 32) { g.fillStyle = 'rgba(120,96,104,0.35)'; g.fillRect(x, 0, 12, 256); }
  const r = rng(13);
  for (let y = 16; y < 256; y += 32) for (let x = 16; x < 256; x += 32) { g.fillStyle = 'rgba(150,120,90,0.25)'; g.beginPath(); g.arc(x + ((y / 32) % 2) * 16, y, 5, 0, 7); g.fill(); }
  for (let k = 0; k < 40; k++) { g.fillStyle = `rgba(20,14,12,${0.1 + r() * 0.2})`; g.fillRect(r() * 256, r() * 256, 2 + r() * 30, 2 + r() * 50); }   // stains
  paperTex = new THREE.CanvasTexture(c); paperTex.wrapS = paperTex.wrapT = THREE.RepeatWrapping; paperTex.colorSpace = THREE.SRGBColorSpace;
  return paperTex;
}
function boards() {
  if (boardTex) return boardTex;
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const g = c.getContext('2d'), r = rng(17);
  for (let y = 0; y < 256; y += 21) { const v = 70 + Math.floor(r() * 25); g.fillStyle = `rgb(${v},${Math.round(v * 0.72)},${Math.round(v * 0.5)})`; g.fillRect(0, y, 256, 20); g.fillStyle = 'rgba(0,0,0,0.5)'; g.fillRect(Math.floor(r() * 256), y, 2, 20); }
  boardTex = new THREE.CanvasTexture(c); boardTex.wrapS = boardTex.wrapT = THREE.RepeatWrapping; boardTex.colorSpace = THREE.SRGBColorSpace;
  return boardTex;
}

/** The stand-in dungeon, drawn: floors, ceilings, walls (a doorway where two cells join across a piece's edge, open
 *  within a piece) and a torch glow in each piece. theme 'ship': a starship's corridors instead (hull plating, a lit
 *  strip down each wall, ceiling light panels, door frames lit at their edges). Returns the group (its frame). */
export function build(lay, theme = 'dungeon') {
  const g = new THREE.Group(); g.name = theme === 'ship' ? 'starship' : 'dungeon';
  const ship = theme === 'ship', haunt = theme === 'haunted', tex = ship ? plate() : haunt ? paper() : stone();
  if (haunt) g.name = 'haunted-house';
  const mat = (rep, tint = 0xffffff, t0 = tex) => { const t = t0.clone(); t.needsUpdate = true; t.repeat.set(rep[0], rep[1]); return new THREE.MeshStandardMaterial({ map: t, color: tint, roughness: ship ? 0.55 : 0.95, metalness: ship ? 0.35 : 0 }); };
  const floorM = haunt ? mat([2, 2], 0xffffff, boards()) : mat([3, 3], ship ? 0x6a7078 : 0xb8aa98), wallM = mat([3, 2], ship ? 0xc8d0da : 0xffffff), ceilM = haunt ? mat([2, 2], 0x6a5a50, boards()) : mat([3, 3], ship ? 0x9098a2 : 0x8a8a8a), doorM = haunt ? mat([1, 1], 0x8a6a50, boards()) : mat([1, 1], ship ? 0x5a626c : 0xffffff);
  const trimM = new THREE.MeshStandardMaterial({ color: 0x3a2418, roughness: 0.8 });
  const glowM = new THREE.MeshBasicMaterial({ color: 0x9fd8ff }), bossGlowM = new THREE.MeshBasicMaterial({ color: 0xff5544 });
  const box = (w, h, d, m, x, y, z, name) => { const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(x, y, z); b.name = name; b.receiveShadow = true; g.add(b); return b; };
  const key = (i, j) => `${i},${j}`;
  const T = 0.3, side = CELL / 2;
  for (const p of lay.placed) {
    for (const [i, j] of p.cells) {
      const x = i * CELL, z = j * CELL;
      box(CELL, 0.2, CELL, floorM, x, -0.1, z, 'floor');
      box(CELL, 0.2, CELL, ceilM, x, HIGH + 0.1, z, 'ceiling');
      for (const [sd, [di, dj]] of Object.entries(SIDES)) {
        const ni = i + di, nj = j + dj, joined = lay.joins.has(`${key(i, j)}|${key(ni, nj)}`);
        const same = lay.used.get(key(ni, nj)) === p;
        if (joined && same) continue;   // open within the piece
        // Only one of two cells draws a shared wall (the one north or west of it), unless the other is empty.
        const other = lay.used.get(key(ni, nj));
        if (other && (sd === 's' || sd === 'e')) continue;
        const along = sd === 'n' || sd === 's', cx = x + di * side, cz = z + dj * side;
        if (!joined) {
          box(along ? CELL + T : T, HIGH, along ? T : CELL + T, wallM, cx, HIGH / 2, cz, 'wall');
          // A starship's wall: a lit strip at waist height, just off its face (inward, toward this cell).
          // A haunted house's wall: a dark wood skirting board.
          if (haunt) box(along ? CELL - 0.3 : 0.05, 0.22, along ? 0.05 : CELL - 0.3, trimM, cx - di * (T / 2 + 0.025), 0.11, cz - dj * (T / 2 + 0.025), 'skirting');
          if (ship) { const s = box(along ? CELL - 0.4 : 0.04, 0.06, along ? 0.04 : CELL - 0.4, p === lay.boss ? bossGlowM : glowM, cx - di * (T / 2 + 0.03), 1.1, cz - dj * (T / 2 + 0.03), 'strip'); s.userData.fx = true; s.userData.beam = true; }
          continue;
        }
        // A doorway: wall either side of it, a lintel over it.
        const part = (CELL - DOOR_W) / 2, off = DOOR_W / 2 + part / 2;
        for (const sg of [-1, 1]) box(along ? part + T / 2 : T, HIGH, along ? T : part + T / 2, wallM, cx + (along ? sg * off : 0), HIGH / 2, cz + (along ? 0 : sg * off), 'wall');
        box(along ? DOOR_W : T, HIGH - DOOR_H, along ? T : DOOR_W, doorM, cx, DOOR_H + (HIGH - DOOR_H) / 2, cz, 'lintel');
        // Its frame lit (a starship's doorway): a glowing edge up each side and across the top.
        if (ship) for (const sg of [-1, 1]) { const e = box(along ? 0.08 : T + 0.06, DOOR_H, along ? T + 0.06 : 0.08, glowM, cx + (along ? sg * DOOR_W / 2 : 0), DOOR_H / 2, cz + (along ? 0 : sg * DOOR_W / 2), 'door-edge'); e.userData.fx = true; e.userData.beam = true; }
      }
      // A light panel in the ceiling of each cell.
      if (ship) { const l = box(2.2, 0.05, 0.7, p === lay.boss ? bossGlowM : glowM, x, HIGH - 0.02, z, 'ceiling-light'); l.userData.fx = true; l.userData.beam = true; }
    }
    // A torch: a warm glowing ember on a wall of the piece's first cell (its light is the room's ambient warmth).
    const [i, j] = p.cells[0];
    if (ship) continue;
    if (haunt) {
      // A candle on a small table (the boss room's burns green), its light a flickering one of its own.
      const tx = i * CELL - side + 0.6, tz = j * CELL - side + 0.6;
      box(0.6, 0.8, 0.6, trimM, tx, 0.4, tz, 'table');
      const flame = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.12, 6), new THREE.MeshBasicMaterial({ color: p === lay.boss ? 0x66ff88 : 0xffc070 }));
      flame.position.set(tx, 1.0, tz); flame.name = 'candle'; flame.userData.fx = true; g.add(flame);
      const L = new THREE.PointLight(p === lay.boss ? 0x66ff88 : 0xffa050, 3, 8, 2); L.position.set(tx, 1.15, tz); L.userData.flicker = true; g.add(L);
      continue;
    }
    const ember = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshBasicMaterial({ color: p === lay.boss ? 0xff4422 : 0xffaa44 }));
    ember.position.set(i * CELL - side + 0.3, 2.4, j * CELL); ember.name = 'torch'; ember.userData.fx = true; g.add(ember);
  }
  // The candles flicker (each its own beat); now and then all of them dip at once, as if something passed.
  if (haunt) {
    const lights = []; g.traverse((o) => { if (o.isLight && o.userData.flicker) lights.push(o); });
    let t = 0, dip = 0;
    g.userData.step = (dt) => {
      t += dt; dip = Math.max(0, dip - dt); if (Math.random() < dt * 0.05) dip = 0.6;
      lights.forEach((L, k) => { L.intensity = 3 * (0.75 + 0.25 * Math.sin(t * 9 + k * 2.1) * Math.sin(t * 5.7 + k)) * (dip > 0 ? 0.25 : 1); });
    };
  }
  return g;
}

/** This run's enemies: three to five of those here, from the seed. */
export function cast(seed, enemies) {
  const r = rng(seed ^ 0x5bd1e995);
  return [...enemies].sort().map((id) => [r(), id]).sort((a, b) => a[0] - b[0]).map(([, id]) => id).slice(0, 3 + Math.floor(r() * 3));
}

/** A kit's pieces for layout(): the store's kit.json (bnb-kit/1), its sizes kept. */
export function kitPieces(kit) {
  const list = (kit?.pieces || []).map((p) => ({ ...p, weight: +p.weight || 0 }));
  list.minPieces = Math.min(40, kit?.layout?.pieces_min || 0);
  return list.length ? list : null;
}

/** The kit's dungeon, drawn: each piece's own model at its cells, turned (the kit's turn (x,z)->(-z,x) is -90 degrees
 *  about +y in three), a door cap in each doorway left open, and the light: the kit's ambient, and a few point lights
 *  that go to the torches nearest him (a light per torch, 60 of them, would cost a headset every frame). Returns
 *  { group, torches, step(dt, at) }. */
export async function buildKit(lay, kit, load) {
  const g = new THREE.Group(); g.name = 'dungeon';
  const files = new Map();
  const model = (file) => { if (!files.has(file)) files.set(file, load(file)); return files.get(file); };
  const torches = [], doors = [], lods = [];
  const putPiece = async (piece, q, at) => {
    const root = (await model(piece.file)).clone(true);
    const holder = new THREE.Group(); holder.add(root);
    holder.position.set(at[0] * CELL, 0, at[1] * CELL); holder.rotation.y = -q * Math.PI / 2;
    holder.name = `piece-${piece.id}`;
    root.traverse((o) => { if (/^fx_/.test(o.name) || /^fx_/.test(o.userData?.name || '')) o.traverse((m) => { m.userData.fx = true; }); });
    g.add(holder);
    // Its doors that move (the spaceship kit's sliding leaves, the haunted house's hinged ones, #3910 10253/10255):
    // each leaf's rest kept, its open place or turn from the kit; opened when someone is within 2.5 m of the door.
    for (const d of piece.doors || []) {
      if (!d.node || !(d.slide || d.swing)) continue;
      const leaves = [];
      for (const l of d.slide || []) { const o = root.getObjectByName(l.node); if (o) leaves.push({ o, rest: o.position.clone(), to: o.position.clone().add(new THREE.Vector3(...(l.dir || [0, 0, 0])).multiplyScalar(+d.open_m || 1.5)) }); }
      for (const l of d.swing || []) { const o = root.getObjectByName(l.node); if (o) leaves.push({ o, restY: o.rotation.y, deg: THREE.MathUtils.degToRad(+l.deg || 0) }); }
      if (!leaves.length) continue;
      const mid = turned({ cells: [], doors: [], spawns: [[d.cell[0] * CELL + SIDES[d.side][0] * CELL / 2, 0, d.cell[1] * CELL + SIDES[d.side][1] * CELL / 2]] }, q).spawns[0];
      doors.push({ at: new THREE.Vector3(mid[0] + at[0] * CELL, 1, mid[2] + at[1] * CELL), leaves, s: Math.max(0.05, +d.open_s || 0.6), t: 0, held: 0 });
    }
    // Its near/far swaps: the detailed node near, its stand-in (fx_) past switch_m from the piece's middle.
    for (const l of piece.lods || []) { const near = root.getObjectByName(l.node), far = l.far && root.getObjectByName(l.far); if (near) lods.push({ near, far, m: +l.switch_m || 15, at: new THREE.Vector3(at[0] * CELL, 1, at[1] * CELL) }); }
    for (const l of piece.lights || []) {
      const t = turned({ cells: [], doors: [], spawns: [l.position] }, q).spawns[0];
      torches.push({ at: new THREE.Vector3(t[0] + at[0] * CELL, t[1], t[2] + at[1] * CELL), color: l.color || '#ff9a4d', cd: +l.intensity_cd || 18, range: +l.range_m || 9, flicker: !!l.flicker });
    }
  };
  await Promise.all(lay.placed.map((p) => putPiece(p.piece, p.q, p.at)));
  const cap = (kit.pieces || []).find((p) => p.kind === 'cap');
  if (cap) {
    const capDoor = cap.doors?.[0]?.side || 'n';
    await Promise.all(lay.caps.map((c) => putPiece(cap, (TURN.indexOf(c.side) - TURN.indexOf(capDoor) + 4) % 4, c.cell)));
  }
  const amb = kit.lighting?.ambient || {};
  // A lit dungeon in a headset: the kit's ambient lifted (its 0.35 is for many lights), a low fill from above.
  g.add(new THREE.AmbientLight(amb.color || '#2b3140', Math.max(0.9, +amb.intensity || 0.35) * 1.6));
  g.add(new THREE.HemisphereLight(0xffd9b0, 0x202430, 0.7));
  const pool = Array.from({ length: 6 }, () => { const L = new THREE.PointLight(0xff9a4d, 0, 9, 2); g.add(L); return L; });
  let t = 0, pickT = 0, near = [], lodT = 0;
  const step = (dt, me, others = []) => {
    t += dt; pickT -= dt; lodT -= dt;
    // Doors: open while he or anyone is near (held 3 s after they go), eased both ways.
    for (const d of doors) {
      const by = (me && d.at.distanceTo(me.clone().setY(1)) < 2.5) || others.some((o) => Math.hypot(o.x - d.at.x, o.z - d.at.z) < 2.5);
      d.held = by ? 3 : Math.max(0, d.held - dt);
      const was = d.t; d.t = Math.min(1, Math.max(0, d.t + (d.held > 0 ? 1 : -1) * dt / d.s));
      if (d.t === was) continue;
      const e = d.t * d.t * (3 - 2 * d.t);
      for (const l of d.leaves) { if (l.to) l.o.position.lerpVectors(l.rest, l.to, e); else l.o.rotation.y = l.restY + l.deg * e; }
    }
    if (lodT <= 0 && me) { lodT = 0.4; for (const l of lods) { const n = l.at.distanceTo(me) < l.m; l.near.visible = n; if (l.far) l.far.visible = !n; } }
    if (pickT <= 0 && me) { pickT = 0.5; near = torches.map((x) => [x.at.distanceToSquared(me), x]).sort((a, b) => a[0] - b[0]).slice(0, pool.length).map((x) => x[1]); }
    pool.forEach((L, i) => {
      const x = near[i];
      if (!x) { L.intensity = 0; return; }
      L.position.copy(x.at); L.color.set(x.color); L.distance = x.range;
      const f = x.flicker ? 0.85 + 0.15 * Math.sin(t * 11 + i * 1.7) * Math.sin(t * 7.3 + i) : 1;
      L.intensity = x.cd * 0.35 * f;
    });
  };
  return { group: g, torches, step, doors };
}

/** The set doc for a dungeon of this seed: the page's set fields (marks, camera, spawns, lights, attack_mode). */
export function doc(seed, { kit = null, theme = 'dungeon' } = {}) {
  const lay = layout(seed, kitPieces(kit) ? { pieces: kitPieces(kit) } : {});
  const ship = theme === 'ship', haunt = theme === 'haunted', id = ship ? 'starship' : haunt ? 'haunted-house' : 'dungeon';
  const spawns = lay.spawns.map((s, k) => ({ id: `spot-${k}`, position: s.position, tags: ['enemy'], depth: s.depth }));
  const start = lay.start.at;
  return {
    id, kind: 'dungeon', theme, format: 'bnb-set/1', title: ship ? 'Starship' : haunt ? 'Haunted House' : 'Dungeon', seed, sha256: `${id}${String(seed).padStart(10, '0')}0000000000000000000000000000000000000000000000000000`.slice(0, 64),
    floor_y: 0, units: 'm', lighting: 'page', open_air: [], kit_id: kit?.id || null,
    marks: [{ id: 'main', position: [start[0] * CELL, 0, start[1] * CELL], facing_deg: lay.facing, use: ['stand', 'talk'], clear_radius_m: 1 }],
    camera: { main: { arc_deg: [-180, 180], distance_m: [1.2, 3.2], height_m: [0.4, 2.6] } },
    ...(haunt ? { fog: { color: '#1a1820', near_m: 6, far_m: 30 } } : {}),
    lights: haunt ? [{ type: 'ambient', color: '#8a90b0', intensity: 0.35 }, { type: 'directional', color: '#9aa4c8', intensity: 0.3, from: [3, 8, 4] }] : ship ? [{ type: 'ambient', color: '#cfe4ff', intensity: 1.2 }, { type: 'directional', color: '#e4f0ff', intensity: 1.2, from: [3, 8, 4] }] : [{ type: 'ambient', color: '#ffd9a8', intensity: 1.1 }, { type: 'directional', color: '#ffe2bc', intensity: 1.4, from: [3, 8, 4] }],
    spawns, boss_spawns: lay.bossSpots.map((s) => ({ position: s.position, tags: ['enemy', 'boss'] })),
    boss_room: lay.boss ? lay.boss.cells.map(([i, j]) => [i * CELL, j * CELL]) : null,
    enemies: kit?.attack_mode?.npcs || null, bosses: kit?.attack_mode?.bosses || null,
    tags: [id, 'indoor', 'generated'], pieces: lay.placed.length, view_distance_m: 120,
  };
}
