// On-hit status effects (store 0.117.0, #3910 9567; combat rules v1, the store's items-api "On-hit status effects"):
// a gun's `weapon.on_hit` entries, each {status, chance, duration_s, stacks_max, visual {overlay, tint}, sound_action}
// plus its status's own numbers. Kept on each NPC (n.st), as the contract says:
// - every landed hit that does damage rolls each entry's chance once; a success adds a stack (to stacks_max) and sets
//   the time left back to duration_s; at its end every stack drops at once.
// - freeze: moves and acts at (1 - slow) while on; at freeze_at_stacks frozen solid for frozen_s, then the freeze ends.
// - burn: dps x stacks a second; a burning one sets alight (one stack, no spread) any other within spread_m; water
//   puts it out when extinguished_by_water.
// - shock: stunned stun_s, then the shock jumps to up to chain_count others, each the nearest not yet hit within
//   chain_range_m of the last: they get the shock and its stun, no weapon damage, and jump no further.
// - corrode: dps x stacks a second (its armour shred has no armour to shred on the page's NPCs).
// - poison: dps x stacks a second (heal_block: the page's NPCs do not heal).
// - stun: no moving or acting for duration_s. A stun or freeze-solid that ends leaves 1 s before another can start.
// - burn puts out freeze, freeze puts out burn. Ticks are game HP: the weapon's base damage is what one hit's share
//   of the NPC's health is worth. A kill by a tick or a jumped shock is the weapon's that put it on.
// - visual.overlay (frost, fire, sparks, acid, toxic) is drawn on the body while it lasts, its colour times tint.
import * as THREE from 'three';

const num = (v, d) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : d);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const STATUSES = ['freeze', 'burn', 'shock', 'corrode', 'poison', 'stun'];
const LOCK_S = 1;
const LOOK = {
  frost: { color: 0xcfeaff, n: 70, rise: 0, spread: 1, size: 0.05, flicker: 0.15 },
  fire: { color: 0xff7a1a, n: 90, rise: 1.2, spread: 0.8, size: 0.09, flicker: 0.6 },
  sparks: { color: 0xa8d8ff, n: 50, rise: 0, spread: 1.15, size: 0.04, flicker: 1 },
  acid: { color: 0x8cff3a, n: 60, rise: -0.8, spread: 0.9, size: 0.05, flicker: 0.3 },
  toxic: { color: 0x7cd04a, n: 70, rise: 0.25, spread: 1.4, size: 0.12, flicker: 0.2 },
};
// A soft round spot for the particles (squares otherwise), made once.
let DOT = null;
function dot() {
  if (DOT) return DOT;
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const x = c.getContext('2d'), g = x.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.35, 'rgba(255,255,255,0.75)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g; x.fillRect(0, 0, 64, 64);
  DOT = new THREE.CanvasTexture(c); DOT.colorSpace = THREE.SRGBColorSpace;
  return DOT;
}
const OVERLAY_OF = { freeze: 'frost', burn: 'fire', shock: 'sparks', corrode: 'acid', poison: 'toxic', stun: 'none' };

// The entries a weapon carries, cleaned: known statuses, numbers in the contract's ranges, at most 4.
export function entriesOf(onHit) {
  if (!Array.isArray(onHit)) return [];
  return onHit.slice(0, 4).filter((e) => e && STATUSES.includes(e.status)).map((e) => ({
    ...e,
    chance: clamp(num(e.chance, 0), 0, 1), duration_s: clamp(num(e.duration_s, 3), 0.1, 10), stacks_max: clamp(Math.round(num(e.stacks_max, 1)), 1, 10),
    overlay: (e.visual && typeof e.visual === 'object' ? e.visual.overlay : null) || OVERLAY_OF[e.status],
    tint: Array.isArray(e.visual?.tint) && e.visual.tint.length === 3 ? e.visual.tint.map((v) => clamp(num(v, 1), 0, 1)) : null,
  }));
}

export class Statuses {
  // h: { live() -> the NPCs, hurt(n, hp fraction, src) -> applies a tick (kills with src's weapon), inWater(n) -> bool,
  //      sound(weapon, action), world() }
  constructor(h) { this.h = h; this.applied = 0; this.ticks = 0; this.chained = 0; this.spreads = 0; this.rand = Math.random; this.log = []; }

  // A landed hit on n by `weapon` (with its entries and its one-hit HP worth): each entry rolls.
  hit(n, weapon, entries, worth, by) {
    if (!n || n.dead || !entries?.length) return;
    for (const e of entries) if (this.rand() < e.chance) this.apply(n, e, { weapon, worth, by }, false);
  }

  apply(n, e, src, chained) {
    if (!n || n.dead) return;
    const st = (n.st ||= {});
    const now = n.stClock || 0;
    // Opposites: burn puts freeze out, freeze puts burn out.
    if (e.status === 'burn' && st.freeze) this.end(n, 'freeze');
    if (e.status === 'freeze' && st.burn) this.end(n, 'burn');
    if (e.status === 'freeze' && n.frozen > 0) return;   // freeze hits on a frozen one add nothing
    // Fire rounds heat it up first (the owner, 2026-12-24: "shot with the fire ammo enough times should ignite which
    // ignite causes per second damage"): ignite_hits landed within heat_s of each other set it alight; one already
    // burning takes the stack at once. Its heat cools off between.
    if (e.status === 'burn' && !chained && num(e.ignite_hits, 1) > 1 && !st.burn) {
      const cool = clamp(num(e.heat_s, 4), 0.5, 15);
      n.heat = (n.heatAt != null && now - n.heatAt <= cool ? n.heat || 0 : 0) + 1; n.heatAt = now;
      this.log.push({ npc: n.id, status: 'heat', stacks: n.heat, chained: false });
      if (this.log.length > 40) this.log.shift();
      if (n.heat < Math.round(num(e.ignite_hits, 1))) return;
      n.heat = 0; this.ignited = (this.ignited || 0) + 1;
    }
    const s = st[e.status] ||= { stacks: 0, left: 0, e, src };
    s.stacks = Math.min(e.stacks_max, s.stacks + 1); s.left = e.duration_s; s.e = e; s.src = src;
    this.applied++;
    this.log.push({ npc: n.id, status: e.status, stacks: s.stacks, chained: !!chained });
    if (this.log.length > 40) this.log.shift();
    if (e.sound_action) this.h.sound?.(src.weapon, e.sound_action);
    const locked = (n.lockUntil || 0) > now;
    if (e.status === 'freeze' && s.stacks >= clamp(Math.round(num(e.freeze_at_stacks, e.stacks_max)), 1, e.stacks_max) && !locked) n.frozen = clamp(num(e.frozen_s, 1), 0.1, 5);
    if (e.status === 'stun' && !locked) n.stun = Math.max(n.stun || 0, e.duration_s);
    if (e.status === 'shock') {
      if (!locked) n.stun = Math.max(n.stun || 0, clamp(num(e.stun_s, 0.5), 0, 2));
      if (!chained) this.chain(n, e, src);
    }
    this.overlay(n);
  }

  // The shock jumps: the nearest not yet hit within chain_range_m of the last, up to chain_count.
  chain(from, e, src) {
    const hit = new Set([from]), range = clamp(num(e.chain_range_m, 0), 0, 10);
    let last = from;
    for (let i = 0; i < clamp(Math.round(num(e.chain_count, 0)), 0, 5); i++) {
      const at = last.holder.position;
      let best = null, bd = Infinity;
      for (const m of this.h.live()) {
        if (m.dead || hit.has(m)) continue;
        const d = m.holder.position.distanceTo(at);
        if (d <= range && d < bd) { best = m; bd = d; }
      }
      if (!best) break;
      hit.add(best);
      this.arc(last, best, e);
      this.apply(best, e, src, true);
      this.chained++;
      last = best;
    }
  }

  end(n, status) {
    const st = n.st || {};
    if (!st[status]) return;
    delete st[status];
    if (status === 'freeze' && n.frozen > 0) { n.frozen = 0; n.lockUntil = (n.stClock || 0) + LOCK_S; }
    this.overlay(n);
  }

  // Each frame for n: its timers, its ticks, its spread; the dt it moves and acts by (0 while held still).
  step(n, dt) {
    n.stClock = (n.stClock || 0) + dt;
    const st = n.st;
    if (!st && !(n.stun > 0) && !(n.frozen > 0)) { n.stK = 1; return dt; }
    if (n.dead) { this.clearOf(n); return dt; }
    if (n.stun > 0) { n.stun -= dt; if (n.stun <= 0) { n.stun = 0; n.lockUntil = n.stClock + LOCK_S; } }
    if (n.frozen > 0) { n.frozen -= dt; if (n.frozen <= 0) { n.frozen = 0; n.lockUntil = n.stClock + LOCK_S; if (st?.freeze) this.end(n, 'freeze'); } }
    for (const [k, s] of Object.entries(st || {})) {
      const e = s.e;
      if (['burn', 'corrode', 'poison'].includes(k)) {
        const dps = clamp(num(e.dps, 0), 0, k === 'burn' ? 50 : 30);
        if (dps > 0 && s.src.worth > 0) { this.ticks++; if (this.h.hurt(n, dps * s.stacks * dt * s.src.worth, s.src)) return 0; }
      }
      if (k === 'burn') {
        if (e.extinguished_by_water && this.h.inWater?.(n)) { this.end(n, 'burn'); continue; }
        const sm = clamp(num(e.spread_m, 0), 0, 3);
        if (sm > 0) for (const m of this.h.live()) {
          if (m === n || m.dead || m.st?.burn) continue;
          if (m.holder.position.distanceTo(n.holder.position) <= sm) { this.spreads++; this.apply(m, { ...e, spread_m: 0, stacks_max: e.stacks_max }, s.src, true); }
        }
      }
      s.left -= dt;
      if (s.left <= 0) this.end(n, k);
    }
    this.animate(n, dt);
    if (n.frozen > 0 || n.stun > 0) { n.stK = 0; return 0; }
    const slow = n.st?.freeze ? clamp(num(n.st.freeze.e.slow, 0), 0, 0.9) : 0;
    n.stK = 1 - slow;
    return dt * (1 - slow);
  }

  // The look on its body: the strongest status's overlay and every tint on its colours.
  overlay(n) {
    const st = n.st || {};
    const on = Object.values(st).filter((s) => s.e.overlay && s.e.overlay !== 'none' && LOOK[s.e.overlay]);
    const want = on.map((s) => s.e.overlay);
    const have = n.fxs || (n.fxs = new Map());
    for (const [k, p] of have) if (!want.includes(k)) { p.removeFromParent(); p.geometry.dispose(); p.material.dispose(); have.delete(k); }
    for (const s of on) if (!have.has(s.e.overlay)) have.set(s.e.overlay, this.cloud(n, s.e.overlay, s.e.tint));
    // Tint: multiplies the body's colour while on; back when none is.
    const tint = Object.values(st).map((s) => s.e.tint).filter(Boolean).reduce((a, t) => a.map((v, i) => v * t[i]), [1, 1, 1]);
    const key = tint.map((v) => v.toFixed(3)).join(',');
    if (n.tintKey === key) return;
    n.tintKey = key;
    n.body.traverse((o) => {
      if (!o.isMesh) return;
      for (const m of [].concat(o.material)) {
        if (!m.color) continue;
        m.userData.c0 ??= m.color.getHex();
        m.color.setHex(m.userData.c0).multiply(new THREE.Color(...tint));
      }
    });
  }

  cloud(n, kind, tint) {
    const L = LOOK[kind], tall = num(n.def.height_m, 1.8), wide = Math.max(0.3, num(n.def.footprint_m, 0.6) * 0.5) * L.spread;
    const g = new THREE.BufferGeometry(), pos = new Float32Array(L.n * 3), seed = new Float32Array(L.n);
    for (let i = 0; i < L.n; i++) {
      const a = Math.random() * Math.PI * 2, r = wide * (0.6 + Math.random() * 0.4);
      pos[i * 3] = Math.cos(a) * r; pos[i * 3 + 1] = Math.random() * tall; pos[i * 3 + 2] = Math.sin(a) * r; seed[i] = Math.random();
    }
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const c = new THREE.Color(L.color); if (tint) c.multiply(new THREE.Color(...tint));
    const p = new THREE.Points(g, new THREE.PointsMaterial({ color: c, size: L.size * 1.6, map: dot(), transparent: true, opacity: 0.85, depthWrite: false, blending: kind === 'fire' || kind === 'sparks' ? THREE.AdditiveBlending : THREE.NormalBlending, toneMapped: false }));
    p.userData = { kind, seed, tall, wide, t: 0, ui: true };
    p.frustumCulled = false; p.raycast = () => {};
    n.body.parent.add(p);   // the holder: it turns and moves with the body, not with its bones
    return p;
  }

  animate(n, dt) {
    for (const p of n.fxs?.values() || []) {
      const u = p.userData, L = LOOK[u.kind], a = p.geometry.attributes.position;
      u.t += dt;
      if (L.rise) for (let i = 0; i < a.count; i++) {
        let y = a.getY(i) + L.rise * dt * (0.5 + u.seed[i]);
        if (y > u.tall) y = 0; if (y < 0) y = u.tall;
        a.setY(i, y);
      }
      if (L.rise) a.needsUpdate = true;
      p.material.opacity = 0.85 - L.flicker * 0.5 * (0.5 + 0.5 * Math.sin(u.t * 23 + n.id));
      if (u.kind === 'sparks') p.rotation.y += dt * 6;
    }
  }

  // A shock's arc between two: a short bright line, gone in a fifth of a second.
  arc(a, b, e) {
    const w = this.h.world?.();
    if (!w) return;
    const p = (n) => n.holder.position.clone().setY(n.holder.position.y + num(n.def.height_m, 1.8) * 0.6);
    const g = new THREE.BufferGeometry().setFromPoints([p(a), p(b)]);
    const c = new THREE.Color(0xa8d8ff); if (e.tint) c.multiply(new THREE.Color(...e.tint));
    const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: 1, toneMapped: false }));
    l.userData.ui = true; l.raycast = () => {};
    w.add(l);
    setTimeout(() => { l.removeFromParent(); g.dispose(); l.material.dispose(); }, 200);
  }

  clearOf(n) {
    if (n.st) for (const k of Object.keys(n.st)) delete n.st[k];
    n.frozen = 0; n.stun = 0;
    this.overlay(n);
    n.st = null;
  }

  snapshot() {
    return { applied: this.applied, ticks: this.ticks, chained: this.chained, spreads: this.spreads, log: this.log.slice(-12) };
  }
}
