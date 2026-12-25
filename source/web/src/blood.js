// Blood where an enemy is hit (the owner, 2026-12-24: "red blood on the anime girls when damaged or any humans,
// robots can show oil so black blood, aliens etc you can do blue green whatever species it is"): a spray of drops
// from the hit, falling under gravity, and a splat where they land on the room, fading after a while.
// The colour: the definition's own (blood: "#rrggbb" or { color }, false for none), else read from what it is.
import * as THREE from 'three';

const OIL = 0x0b0b0d;
const KINDS = [
  [/robot|android|droid|mech|drone|turret|\bbot\b|-bot\b|cyborg|machine|sentry|monowheel|kestrel|patrol/i, OIL],
  [/narwhal|squid|octo|jelly|hermit|crab|shrimp|lobster/i, 0x2a52d8],   // blue (copper blood)
  [/alien|xeno|slime|blob|spider|bug|insect|larva|hive/i, 0x3fae2a],   // green
  [/zombie|ghoul|undead|hazmat/i, 0x4a0a08],   // old and dark
];
export function bloodColor(def) {
  const own = def?.blood;
  if (own === false || own === 'none') return null;
  const c = typeof own === 'string' ? own : own?.color;
  if (c && /^#?[0-9a-f]{6}$/i.test(c)) return parseInt(c.replace('#', ''), 16);
  const words = `${def?.id || ''} ${def?.title || ''} ${(def?.tags || []).join(' ')} ${def?.species || ''}`;
  for (const [re, col] of KINDS) if (re.test(words)) return col;
  return 0x8a0b0b;   // red: people, animals, everything else that bleeds
}

const DROPS = 140, SPLATS = 48;
export class Blood {
  // root(): the room's own node (it moves under him while he drives): drops and splats are kept in its frame.
  // cast(world from, world dir, far): the room's first surface there, or null.
  constructor(root, { cast } = {}) {
    this.root = root; this.cast = cast;
    this.drops = []; this.splats = []; this.made = 0;
    this.geo = new THREE.SphereGeometry(1, 6, 4);
    this.disc = new THREE.CircleGeometry(1, 14); this.disc.rotateX(-Math.PI / 2);
  }
  mat(col, op = 1) { return new THREE.MeshStandardMaterial({ color: col, roughness: 0.35, metalness: col === OIL ? 0.6 : 0.05, transparent: op < 1, opacity: op, depthWrite: op >= 1 }); }
  drop(o) { o.m.parent?.remove(o.m); o.m.material.dispose(); }
  mesh(geo, mat) { const m = new THREE.Mesh(geo, mat); m.frustumCulled = false; m.userData.ui = true; m.raycast = () => {}; return m; }
  // A hit at p (world), the round going along dir (world); k: how hard (a headshot more).
  spray(p, dir, col, k = 1) {
    const R = this.root();
    if (col == null || !p || !R) return;
    this.made++; R.updateWorldMatrix(true, false);
    const inv = new THREE.Matrix4().copy(R.matrixWorld).invert();
    const back = (dir ? dir.clone() : new THREE.Vector3(0, 0, 1)).setY(0).normalize().transformDirection(inv);
    const n = Math.round(Math.min(14, 5 + 5 * k));
    for (let i = 0; i < n; i++) {
      if (this.drops.length >= DROPS) this.drop(this.drops.shift());
      const m = this.mesh(this.geo, this.mat(col)); m.scale.setScalar(0.012 + Math.random() * 0.018);
      m.position.copy(R.worldToLocal(p.clone()));
      // Mostly out the far side with the round, some back towards the shooter, all with a little rise.
      const v = back.clone().multiplyScalar((Math.random() < 0.7 ? 1 : -0.6) * (1 + Math.random() * 2.2))
        .add(new THREE.Vector3((Math.random() - 0.5) * 1.6, Math.random() * 1.4, (Math.random() - 0.5) * 1.6));
      R.add(m); this.drops.push({ m, v, col, t: 0 });
    }
  }
  splat(at, col) {
    const R = this.root(); if (!R) return;
    if (this.splats.length >= SPLATS) this.drop(this.splats.shift());
    const m = this.mesh(this.disc, this.mat(col, 0.92)), r = 0.05 + Math.random() * 0.09;
    m.scale.set(r, 1, r * (0.7 + Math.random() * 0.6)); m.rotation.y = Math.random() * Math.PI; m.renderOrder = 2;
    m.position.copy(R.worldToLocal(at.clone())); m.position.y += 0.006;
    R.add(m); this.splats.push({ m, t: 0 });
  }
  step(dt) {
    const R = this.root();
    if (!(dt > 0) || !R) return;
    // (The room's own matrix only: its whole update walked all its parts, some 6000, every frame.)
    if (!this.drops.length && !this.splats.length) return;
    R.updateWorldMatrix(true, false);
    const sc = R.getWorldScale(new THREE.Vector3()).x || 1;
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i]; d.t += dt; d.v.y -= 9.8 * dt;
      const step = d.v.clone().multiplyScalar(dt), len = step.length();
      const hit = this.cast && len > 1e-5 ? this.cast(R.localToWorld(d.m.position.clone()), step.clone().transformDirection(R.matrixWorld), len * sc + 0.02) : null;
      if (hit || d.t > 2.5) {
        const up = hit && (!hit.face || hit.face.normal.clone().transformDirection(hit.object.matrixWorld).y > 0.5);
        if (up && Math.random() < 0.45) this.splat(hit.point, d.col);
        this.drop(d); this.drops.splice(i, 1); continue;
      }
      d.m.position.add(step);
    }
    // A splat stays 30 s, then fades out over 5.
    for (let i = this.splats.length - 1; i >= 0; i--) {
      const s = this.splats[i]; s.t += dt;
      if (s.t > 30) { s.m.material.transparent = true; s.m.material.opacity = Math.max(0, 0.92 * (1 - (s.t - 30) / 5)); }
      if (s.t > 35) { this.drop(s); this.splats.splice(i, 1); }
    }
  }
  clear() { for (const o of [...this.drops, ...this.splats]) this.drop(o); this.drops = []; this.splats = []; }
  info() { return { drops: this.drops.length, splats: this.splats.length, made: this.made, colors: [...new Set(this.drops.map((d) => d.col))] }; }
}
