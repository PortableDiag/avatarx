// Courses: the race and explore modes (bnb-exp/1, #3910 10501), on any map whose experiences block names them.
// Race: to the start, a count of three, then its checkpoints in order and the finish, timed (a limit if the rules have
// timer_s), the best time kept for the room. Explore: every place of interest on the map, in any order, timed.
// On foot or in a vehicle alike. Its markers: one pool of beacons (a ring on the ground and a column of light) made
// once and sharing one material, so starting or finishing a course builds no shader.
import * as THREE from 'three';

const POOL = 16;

export class Course {
  // h: { me() -> world Vector3 (him, or what he drives), world() -> the room's Object3D, scene, note(kind, text),
  //      toast(text, ms), best(kind) / setBest(kind, s), warm(obj) }
  constructor(h) {
    this.h = h; this.on = null;
    this.mat = new THREE.MeshBasicMaterial({ color: 0x40e0ff, transparent: true, opacity: 0.45, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    const ring = new THREE.TorusGeometry(1, 0.06, 6, 40).rotateX(Math.PI / 2), col = new THREE.CylinderGeometry(1, 1, 1, 24, 1, true).translate(0, 0.5, 0);
    this.group = new THREE.Group(); this.group.name = 'course-beacons';
    this.beacons = Array.from({ length: POOL }, () => {
      const g = new THREE.Group(), r = new THREE.Mesh(ring, this.mat), c = new THREE.Mesh(col, this.mat);
      c.scale.set(0.35, 30, 0.35); g.add(r, c); g.visible = false; g.frustumCulled = false; this.group.add(g); return g;
    });
    h.scene.add(this.group);
  }

  // The plan from a room's doc: { gates: [{ id, at: local [x,y,z], r }], start, finish, pois } by the ids its block uses.
  static plan(doc, type) {
    const ex = doc?.experiences, sup = (ex?.supports || []).find((x) => x.type === type);
    if (!sup) return null;
    const prim = ex.primitives || {}, pts = prim.points || [], marks = doc.marks || [];
    const at = (id) => {
      const s = String(id || '');
      if (s.startsWith('marks:')) { const m = marks.find((x) => x.id === s.slice(6)); return m?.position?.length === 3 ? { id: s, at: m.position, r: Math.max(2.5, +m.clear_radius_m || 0) } : null; }
      if (s.startsWith('spawns:')) { const m = (doc.spawns || []).find((x) => x.id === s.slice(7)); return m?.position?.length === 3 ? { id: s, at: m.position, r: 3 } : null; }
      const p = pts.find((x) => x.id === s); return p?.position?.length === 3 ? { id: s, at: p.position, r: Math.max(2, +p.radius_m || 4) } : null;
    };
    const u = sup.uses || {};
    if (type === 'race') {
      const start = at(u.start?.[0]), finish = at(u.finish?.[0]), gates = (u.checkpoints || []).map(at).filter(Boolean);
      if (!start || !finish) return null;
      return { type, start, gates: [...gates, finish], overrides: sup.overrides || {} };
    }
    if (type === 'explore') {
      const pois = (u.pois || []).map(at).filter(Boolean);
      return pois.length ? { type, pois, overrides: sup.overrides || {} } : null;
    }
    return null;
  }

  begin(plan, rules = {}) {
    this.end(null);
    if (!plan) return false;
    const limit = +rules.timer_s || 0;
    this.on = { ...plan, rules, limit: limit > 0 ? limit : 0, t: 0, phase: plan.type === 'race' ? 'to-start' : 'go', next: 0, seen: new Set(), count: 0 };
    this.h.warm?.(this.group);
    if (plan.type === 'race') this.h.toast('Race: to the start (the blue light)', 4000);
    else this.h.toast(`Explore: ${plan.pois.length} places to find (the blue lights)`, 4000);
    this.h.note('course', plan.type === 'race' ? `race on: ${plan.gates.length - 1} checkpoints and the finish` : `explore on: ${plan.pois.length} places`);
    this.show();
    return true;
  }

  // Over: won (a time), lost (out of time) or stopped (null).
  end(how) {
    const c = this.on; this.on = null;
    for (const b of this.beacons) b.visible = false;
    if (!c || !how) return c;
    const s = +c.t.toFixed(1), best = this.h.best(c.type);
    if (how === 'won') {
      const better = !best || s < best; if (better) this.h.setBest(c.type, s);
      const text = `${c.type === 'race' ? 'Finished' : 'All found'}: ${fmt(s)}${better ? (best ? ` · new best (was ${fmt(best)})` : ' · best') : ` · best ${fmt(best)}`}`;
      this.h.toast(text, 7000); this.h.note('course', text); this.h.done?.(c.type, 'won', s);
    } else { const text = `Out of time (${fmt(c.limit)})`; this.h.toast(text, 6000); this.h.note('course', text); this.h.done?.(c.type, 'lost', s); }
    return c;
  }

  // Where its beacons stand: the race's next mark (the start, a checkpoint, the finish); every place not yet found.
  show() {
    const c = this.on, w = this.h.world();
    for (const b of this.beacons) b.visible = false;
    if (!c || !w) return;
    const list = c.type === 'race' ? [c.phase === 'to-start' || c.phase === 'count' ? c.start : c.gates[c.next]].filter(Boolean) : c.pois.filter((p) => !c.seen.has(p.id)).slice(0, POOL);
    const s = w.getWorldScale(new THREE.Vector3()).x || 1;
    list.forEach((p, i) => { const b = this.beacons[i]; b.position.copy(w.localToWorld(new THREE.Vector3(...p.at))); b.scale.setScalar(p.r * s); b.children[1].scale.y = 30 / Math.max(0.2, p.r); b.visible = true; });
    this.mat.color.setHex(c.type === 'race' && c.next === c.gates.length - 1 && c.phase === 'go' ? 0xffd040 : 0x40e0ff);
  }

  near(p) {
    const w = this.h.world(), me = this.h.me(); if (!w || !me) return false;
    const at = w.localToWorld(new THREE.Vector3(...p.at)), s = w.getWorldScale(new THREE.Vector3()).x || 1;
    return Math.hypot(me.x - at.x, me.z - at.z) < p.r * s && Math.abs(me.y - at.y) < 8 * s;
  }

  tick(dt) {
    const c = this.on; if (!c) return;
    this.mat.opacity = 0.35 + 0.15 * Math.sin(performance.now() / 250);
    if (c.type === 'race') {
      if (c.phase === 'to-start') { if (this.near(c.start)) { c.phase = 'count'; c.cnt = 3; this.h.toast('3', 900); } return; }
      if (c.phase === 'count') {
        c.cnt -= dt;
        if (c.cnt <= 0) { c.phase = 'go'; c.t = 0; this.h.toast('Go!', 1200); this.show(); }
        else if (Math.ceil(c.cnt) !== Math.ceil(c.cnt + dt)) this.h.toast(String(Math.ceil(c.cnt)), 900);
        return;
      }
      c.t += dt;
      if (c.limit && c.t > c.limit) { this.end('lost'); return; }
      const g = c.gates[c.next];
      if (g && this.near(g)) {
        c.next++;
        if (c.next >= c.gates.length) { this.end('won'); return; }
        this.h.toast(`Checkpoint ${c.next} of ${c.gates.length - 1} · ${fmt(c.t)}`, 2500); this.show();
      }
      return;
    }
    c.t += dt;
    if (c.limit && c.t > c.limit) { this.end('lost'); return; }
    for (const p of c.pois) {
      if (c.seen.has(p.id) || !this.near(p)) continue;
      c.seen.add(p.id);
      if (c.seen.size >= c.pois.length) { this.end('won'); return; }
      this.h.toast(`Found ${c.seen.size} of ${c.pois.length} · ${fmt(c.t)}`, 2500); this.show();
    }
  }

  state() {
    const c = this.on; if (!c) return null;
    return c.type === 'race'
      ? { type: 'race', phase: c.phase, checkpoint: c.next, of: c.gates.length - 1, t: +c.t.toFixed(1), limit: c.limit || null }
      : { type: 'explore', found: c.seen.size, of: c.pois.length, t: +c.t.toFixed(1), limit: c.limit || null };
  }
}

export const fmt = (s) => { const m = Math.floor(s / 60), r = s - m * 60; return m ? `${m}:${r.toFixed(1).padStart(4, '0')}` : `${r.toFixed(1)} s`; };
