// A room's sounds at places (set.json `sounds`, BnB #3910 9338; the owner: "the creek is really loud like it just
// sounds like static" when it was in the room's one loop): each is a seamless loop heard from its own place, full at
// the middle, fading to nothing at its radius_m, and to the side it lies on from his head. One file may serve many
// places (five along a creek): each starts at its own point in the loop, so they do not ring together. A sound starts
// the first time he comes within its radius and stops with the room.
import * as THREE from 'three';

export class PlacedSounds {
  constructor() { this.ctx = null; this.list = []; this.buffers = new Map(); this.doc = null; }

  room(doc, group, world) {
    if (doc === this.doc) return;
    this.stop();
    this.doc = doc; this.group = group; this.world = world;
    this.list = (doc?.sounds || []).map((s, i) => (s.stored
      ? { id: s.id, key: s.stored, url: `/api/sets/${encodeURIComponent(doc.id)}/sound-at/${i}?v=${String(s.sha256 || s.stored).slice(-20)}`, node: s.node, position: s.position, volume: s.volume ?? 1, radius: +s.radius_m || 10, want: 0, d: null }
      : null)).filter(Boolean);
  }

  stop() {
    for (const e of this.list) { try { e.src?.stop(); } catch { /* never started */ } e.g?.disconnect(); e.pan?.disconnect(); e.src = null; }
    this.list = []; this.doc = null;
  }

  // Its place in the room's own frame: the position given, or the middle of the node named.
  place(e) {
    if (e.at !== undefined) return e.at;
    if (Array.isArray(e.position)) return (e.at = new THREE.Vector3(...e.position.map((v) => +v || 0)));
    const o = this.group?.getObjectByName(e.node) || this.group?.getObjectByName(String(e.node).replace(/[^\w-]/g, '_'));
    if (!o) return (e.at = null);
    this.world.updateMatrixWorld(true);
    return (e.at = this.world.worldToLocal(new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3())));
  }

  /** head: his head or the camera (world); right: his right, a unit vector (world); level: the room sound's level, 0 to 1. */
  update(head, right, level) {
    if (!this.list.length || !this.world) return;
    const scale = this.world.getWorldScale(new THREE.Vector3()).x || 1, now = this.ctx?.currentTime || 0;
    for (const e of this.list) {
      const at = this.place(e);
      if (!at) continue;
      const p = this.world.localToWorld(at.clone()), d = p.distanceTo(head) / scale;
      e.d = d; e.want = d >= e.radius ? 0 : e.volume * (1 - d / e.radius) ** 2 * level;
      if (e.want > 0 && !e.src) this.start(e);
      if (!e.g) continue;
      const to = p.sub(head).setY(0);
      e.side = to.lengthSq() > 1e-6 ? THREE.MathUtils.clamp(to.normalize().dot(right), -1, 1) * 0.85 * Math.min(1, d / 1.5) : 0;
      e.g.gain.setTargetAtTime(e.want, now, 0.08); e.pan.pan.setTargetAtTime(e.side, now, 0.08);
    }
  }

  start(e) {
    if (e.loading || (e.failed || 0) >= 3) return;
    try { this.ctx ||= new (window.AudioContext || window.webkitAudioContext)(); } catch { e.failed = 3; return; }
    const ctx = this.ctx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    e.loading = true;
    if (!this.buffers.has(e.url)) this.buffers.set(e.url, fetch(e.url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.status)))).then((b) => ctx.decodeAudioData(b)));
    this.buffers.get(e.url).then((buf) => {
      e.loading = false;
      if (!this.list.includes(e) || e.src) return;
      const src = ctx.createBufferSource(), g = ctx.createGain(), pan = ctx.createStereoPanner();
      src.buffer = buf; src.loop = true; g.gain.value = 0;
      src.connect(g).connect(pan).connect(ctx.destination);
      src.start(0, Math.random() * buf.duration);
      Object.assign(e, { src, g, pan });
    }).catch(() => { e.loading = false; e.failed = (e.failed || 0) + 1; this.buffers.delete(e.url); });
  }

  view() { return { context: this.ctx?.state || null, sounds: this.list.map((e) => ({ id: e.id, away_m: e.d == null ? null : +e.d.toFixed(2), level: +e.want.toFixed(3), playing: !!e.src, side: +(e.side || 0).toFixed(2), failed: e.failed || 0 })) }; }
}
