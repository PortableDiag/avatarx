// The agent finds its own way (#4784 764, 765: "you seem to get stuck if it's not a beeline ... ideally you'll also be
// able to freely walk"). No map of the room is kept: the room's own step test (set.js walk: the body's width at two
// heights, a floor to stand on, a step up of 0.45 m, down of 0.6 m) is asked "may I step from here to there" for the
// squares the search reaches, nearest-looking first, a few milliseconds a frame. First the straight line is tried
// (nothing to find where the way is clear); then a search round what stands between; then the way found is pulled
// straight wherever the body can go directly.
//
// step(at {x, y, z}, dx, dz) -> the height it would stand at after that step, or null when it may not be taken.
const DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];

export class Planner {
  constructor({ step, from, to, cell = 0.5, maxNodes = 5000, greed = 1.5, partial = false }) {
    Object.assign(this, { stepFn: step, from: { ...from }, to: { ...to }, cell, maxNodes, greed, calls: 0, phase: 'line', result: undefined, allowPartial: partial });
    this.dist = Math.hypot(to.x - from.x, to.z - from.z);
    this.linePos = { ...from }; this.lineLeft = this.dist;
  }

  // Straight from a to b by steps of a cell: the height at the end, or null where it is barred.
  walkLine(a, b) {
    let at = { ...a }, left = Math.hypot(b.x - a.x, b.z - a.z);
    while (left > 1e-3) {
      const len = Math.min(this.cell, left), dx = (b.x - at.x) / left * len, dz = (b.z - at.z) / left * len;
      this.calls++;
      const y = this.stepFn(at, dx, dz);
      if (y == null) return null;
      at = { x: at.x + dx, y, z: at.z + dz }; left -= len;
    }
    return at.y;
  }

  // A few milliseconds of the search: 'busy', or the way as [{x, y, z}, ...] (empty: straight there), or null (none found).
  // Out of time: the search ends here, and with partial the way to the nearest square it reached is the answer
  // (the hunt, 2026-12-24: on a slow frame rate the search ran out of its 14 s and gave nothing, and the agent stood
  // 35 m off for good).
  stop() { this.stopped = true; return this.run(50); }

  run(ms = 5, now = () => performance.now()) {
    if (this.result !== undefined) return this.result;
    const t0 = now(), over = () => now() - t0 > ms;
    if (this.phase === 'line') {
      while (this.lineLeft > 1e-3) {
        const len = Math.min(this.cell, this.lineLeft), dx = (this.to.x - this.linePos.x) / this.lineLeft * len, dz = (this.to.z - this.linePos.z) / this.lineLeft * len;
        this.calls++;
        const y = this.stepFn(this.linePos, dx, dz);
        if (y == null) { this.phase = 'search'; this.begin(); break; }
        this.linePos = { x: this.linePos.x + dx, y, z: this.linePos.z + dz }; this.lineLeft -= len;
        if (over()) return 'busy';
      }
      if (this.phase === 'line') return (this.result = []);
    }
    if (this.phase === 'search') {
      const c = this.cell, key = (i, j) => i * 65536 + j;
      while (this.open.length && !this.stopped) {
        if (over()) return 'busy';
        const n = this.pop();
        if (n.closed) continue;
        n.closed = true;
        const px = this.from.x + n.i * c, pz = this.from.z + n.j * c;
        // The square nearest the place so far: with no whole way, the way there is still a way on (#4784 869).
        const hn = Math.hypot(this.to.x - px, this.to.z - pz);
        if (!this.best || hn < this.best.h) this.best = { n, h: hn };
        if (Math.hypot(this.to.x - px, this.to.z - pz) <= c * 1.5) {
          // The last step, off the squares to the place itself.
          this.calls++;
          const y = this.stepFn({ x: px, y: n.y, z: pz }, this.to.x - px, this.to.z - pz);
          if (y != null || Math.hypot(this.to.x - px, this.to.z - pz) < 0.3) {
            const way = [];
            for (let q = n; q; q = q.prev) way.push({ x: this.from.x + q.i * c, y: q.y, z: this.from.z + q.j * c });
            way.reverse(); way.push({ ...this.to, y: y ?? n.y });
            this.way = way; this.phase = 'pull'; this.pullAt = 0; this.pulled = [way[0]];
            break;
          }
        }
        if (this.nodes.size >= this.maxNodes) { this.open.length = 0; break; }
        for (const [di, dj, w] of DIRS) {
          const i = n.i + di, j = n.j + dj, k = key(i + 32768, j + 32768);
          let m = this.nodes.get(k);
          if (m?.closed) continue;
          const g = n.g + w * c;
          if (m && m.g <= g) continue;
          // Not far out of the way: a detour of over twice the straight line and 20 m is no walk.
          const x = this.from.x + i * c, z = this.from.z + j * c;
          const h = Math.hypot(this.to.x - x, this.to.z - z);
          if (g + h > this.dist * 2.5 + 20) continue;
          this.calls++;
          const y = this.stepFn({ x: px, y: n.y, z: pz }, di * c, dj * c);
          if (y == null) continue;
          if (!m) { m = { i, j }; this.nodes.set(k, m); }
          Object.assign(m, { g, y, prev: n, f: g + h * this.greed });
          this.push(m);
        }
      }
      // None the whole way: as near as it got, when that is a good step nearer (a body in trees goes on round them,
      // and searches again from there). partial says so.
      if (this.phase === 'search' && this.allowPartial && this.best && this.best.h < this.dist - 2) {
        const way = [];
        for (let q = this.best.n; q; q = q.prev) way.push({ x: this.from.x + q.i * c, y: q.y, z: this.from.z + q.j * c });
        way.reverse(); this.partial = true;
        if (way.length < 2) return (this.result = null);
        this.way = way; this.phase = 'pull'; this.pullAt = 0; this.pulled = [way[0]];
      }
      if (this.phase === 'search') return (this.result = null);
    }
    // Pulled straight: from each point kept, the furthest later point the body can walk to directly.
    // (Its time looked at between the lines tried, not only between points kept: up to 40 lines of up to 40 steps
    // each went by unchecked, frames of a quarter to half a second with an enemy looking for its way.)
    while (this.pullAt < this.way.length - 1) {
      if (over()) return 'busy';
      this.pullJ ??= Math.min(this.way.length - 1, this.pullAt + 40);
      let best = this.pullAt + 1;
      while (this.pullJ > this.pullAt + 1) {
        if (this.walkLine(this.way[this.pullAt], this.way[this.pullJ]) != null) { best = this.pullJ; break; }
        this.pullJ--;
        if (over()) return 'busy';
      }
      this.pulled.push(this.way[best]); this.pullAt = best; this.pullJ = undefined;
    }
    return (this.result = this.pulled.slice(1));
  }

  begin() {
    this.nodes = new Map(); this.open = [];
    const s = { i: 0, j: 0, g: 0, y: this.from.y, prev: null, f: this.dist * this.greed };
    this.nodes.set(32768 * 65536 + 32768, s); this.push(s);
  }
  push(n) { const h = this.open; h.push(n); let i = h.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (h[p].f <= h[i].f) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } }
  pop() {
    const h = this.open, top = h[0], last = h.pop();
    if (h.length) { h[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && h[l].f < h[m].f) m = l; if (r < h.length && h[r].f < h[m].f) m = r; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } }
    return top;
  }
}
