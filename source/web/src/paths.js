// A room's cleared ways (set.json `paths`, #3910 9312/9313): [{id, points: [[x, y, z], ...], marks: [ids]}], points at
// ground height in room metres, paths meeting at shared points. The walker went in a straight line from mark to mark
// and was held up by whatever stood between (the Deep Dark Woods: 16 of 34 legs); with paths it goes to the nearest
// point of a way, along the ways that join, and off at the place asked. Only x and z are used: its feet follow the floor.
const JOIN = 0.3;      // points nearer than this are one point (where two paths meet)
const REACH = 8;       // a way further than this from either end is not taken (the store keeps marks within 6 m)

const graphs = new WeakMap();
function graphOf(paths) {
  let g = graphs.get(paths);
  if (g) return g;
  const nodes = [], adj = [], segs = [], cells = new Map();
  const cell = (x, z) => `${Math.round(x / JOIN)},${Math.round(z / JOIN)}`;
  const nodeAt = (x, z) => {
    const cx = Math.round(x / JOIN), cz = Math.round(z / JOIN);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const n of cells.get(`${cx + i},${cz + j}`) || []) if (Math.hypot(nodes[n][0] - x, nodes[n][1] - z) <= JOIN) return n;
    }
    const n = nodes.push([x, z]) - 1; adj.push([]);
    const k = cell(x, z); if (!cells.has(k)) cells.set(k, []); cells.get(k).push(n);
    return n;
  };
  for (const p of Array.isArray(paths) ? paths.slice(0, 32) : []) {
    let last = -1;
    for (const q of Array.isArray(p?.points) ? p.points.slice(0, 2000) : []) {
      if (!Array.isArray(q) || !Number.isFinite(+q[0]) || !Number.isFinite(+q[2])) continue;
      const n = nodeAt(+q[0], +q[2]);
      if (last >= 0 && last !== n) { const d = Math.hypot(nodes[n][0] - nodes[last][0], nodes[n][1] - nodes[last][1]); adj[n].push([last, d]); adj[last].push([n, d]); segs.push([last, n]); }
      last = n;
    }
  }
  g = { nodes, adj, segs };
  graphs.set(paths, g);
  return g;
}

// The nearest place on any way to a point: { at: [x, z], d, a, b, t } on the piece a-b.
function nearest(g, p) {
  let best = null;
  for (const [a, b] of g.segs) {
    const A = g.nodes[a], B = g.nodes[b], vx = B[0] - A[0], vz = B[1] - A[1], l2 = vx * vx + vz * vz;
    const t = l2 ? Math.max(0, Math.min(1, ((p[0] - A[0]) * vx + (p[1] - A[1]) * vz) / l2)) : 0;
    const at = [A[0] + vx * t, A[1] + vz * t], d = Math.hypot(p[0] - at[0], p[1] - at[1]);
    if (!best || d < best.d) best = { at, d, a, b, t, len: Math.sqrt(l2) };
  }
  return best;
}

// The way from one place to another by the room's paths: { points: [[x, z], ...] (the places to pass, the last one
// where it leaves the ways), length (metres, with the steps on and off) }, or null when no way serves (no paths,
// either end too far from one, or the ends on ways that do not join).
export function routeOn(paths, from, to) {
  if (!Array.isArray(paths) || !paths.length) return null;
  const g = graphOf(paths);
  if (!g.segs.length) return null;
  const s = nearest(g, from), e = nearest(g, to);
  if (!s || !e || s.d > REACH || e.d > REACH) return null;
  const on = s.d + e.d;
  // Both ends by the same piece: straight along it.
  if ((s.a === e.a && s.b === e.b) || (s.a === e.b && s.b === e.a)) {
    const pts = [s.at, e.at];
    return { points: pts, length: on + Math.hypot(e.at[0] - s.at[0], e.at[1] - s.at[1]) };
  }
  // Dijkstra from the piece it joins at to the piece it leaves by.
  const N = g.nodes.length, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  dist[s.a] = s.t * s.len; dist[s.b] = (1 - s.t) * s.len;
  const heap = [[dist[s.a], s.a], [dist[s.b], s.b]];
  const push = (x) => { heap.push(x); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => {
    const top = heap[0], lastX = heap.pop();
    if (heap.length) { heap[0] = lastX; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } }
    return top;
  };
  heap.sort((x, y) => x[0] - y[0]);
  while (heap.length) {
    const [d, n] = pop();
    if (done[n]) continue;
    done[n] = 1;
    for (const [m, w] of g.adj[n]) if (d + w < dist[m]) { dist[m] = d + w; prev[m] = n; push([dist[m], m]); }
  }
  const viaA = dist[e.a] + e.t * e.len, viaB = dist[e.b] + (1 - e.t) * e.len;
  if (!Number.isFinite(Math.min(viaA, viaB))) return null;
  const chain = [];
  for (let n = viaA <= viaB ? e.a : e.b; n >= 0; n = prev[n]) chain.push(g.nodes[n]);
  chain.reverse();
  return { points: [s.at, ...chain, e.at], length: on + Math.min(viaA, viaB) };
}
