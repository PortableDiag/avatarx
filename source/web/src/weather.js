// Weather on the hologram (#4784 984, the owner: "weather that I can add like snow or rain or whatever to your
// hologram"): a column of it round the agent, from over its head to its feet, that he switches from the watch (the
// Weather row: off, snow, rain, storm, embers). It follows the body (a group of its own beside it, not in it: what
// measures the body, its framing, its hits, never counts the flakes), and the small copy over his watch has its own.
import * as THREE from 'three';

export const KINDS = ['off', 'snow', 'rain', 'storm', 'embers'];
export const LABEL = { off: 'off', snow: 'snow', rain: 'rain', storm: 'storm', embers: 'embers' };

const R = 0.75, TOP = 2.4;   // metres round it and up from its feet (scaled with the body)
const SPEC = {
  snow: { n: 420, fall: [0.35, 0.7], drift: 0.25, size: 0.035, color: 0xffffff, opacity: 0.95 },
  rain: { n: 360, fall: [5.5, 7.5], drift: 0.05, len: 0.16, color: 0xaad4ff, opacity: 0.55 },
  storm: { n: 700, fall: [8, 10], drift: 0.6, len: 0.22, color: 0x9fc4ff, opacity: 0.6, flash: true },
  embers: { n: 160, fall: [-0.5, -0.25], drift: 0.35, size: 0.03, color: 0xff8a3a, opacity: 0.95, glow: true },
};

let dotTex = null;
function dot() {
  if (dotTex) return dotTex;
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const g = c.getContext('2d'), r = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(0.45, 'rgba(255,255,255,0.8)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 32, 32);
  dotTex = new THREE.CanvasTexture(c); return dotTex;
}

export class Weather {
  // flash(at, life): a lightning flash lit at `at` for life s, by a light the page already has (a light added or taken
  // away rebuilds every material in the room: storm weather froze his headset 8.8 s, 2026-12-25).
  constructor(flash = null) {
    this.flash = flash;
    this.group = new THREE.Group(); this.group.name = 'weather'; this.kind = 'off'; this.fx = null; this.t = 0;
  }

  set(kind) {
    kind = KINDS.includes(kind) ? kind : 'off';
    if (kind === this.kind && (this.fx || kind === 'off')) return;
    this.kind = kind; this.clear();
    if (kind === 'off') return;
    const s = SPEC[kind], n = s.n, streak = !!s.len;
    const pos = new Float32Array(n * 3 * (streak ? 2 : 1)), drops = [];
    for (let i = 0; i < n; i++) drops.push(this.spawn(s, Math.random() * TOP));
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const common = { color: s.color, transparent: true, opacity: s.opacity, depthWrite: false, blending: s.glow ? THREE.AdditiveBlending : THREE.NormalBlending };
    const obj = streak ? new THREE.LineSegments(geo, new THREE.LineBasicMaterial(common))
      : new THREE.Points(geo, new THREE.PointsMaterial({ ...common, size: s.size, map: dot(), sizeAttenuation: true }));
    obj.frustumCulled = false; obj.renderOrder = 2; obj.raycast = () => {};   // never hit by a ray (shots, picks)
    this.group.add(obj);
    const light = !!(s.flash && this.flash);
    this.fx = { s, obj, pos, drops, light, next: 2 + Math.random() * 5, flashT: 0 };
    this.step(0);
  }

  spawn(s, y) {
    const a = Math.random() * Math.PI * 2, r = R * Math.sqrt(Math.random());
    const v = s.fall[0] + Math.random() * (s.fall[1] - s.fall[0]);
    return { x: Math.cos(a) * r, y: v < 0 ? (y ?? 0) : (y ?? TOP), z: Math.sin(a) * r, v, ph: Math.random() * 6.28 };
  }

  clear() {
    if (!this.fx) return;
    this.fx.obj.geometry.dispose(); this.fx.obj.material.dispose(); this.group.clear(); this.fx = null;
  }

  // Each frame: `at` the body's feet (world), `scale` its size (1 a person's), `visible` whether it is drawn now.
  step(dt, at = null, scale = 1, visible = true) {
    this.group.visible = !!this.fx && visible;
    if (!this.fx) return;
    if (at) this.group.position.copy(at);
    this.group.scale.setScalar(scale || 1);
    const f = this.fx, s = f.s, streak = !!s.len; this.t += dt;
    for (let i = 0; i < f.drops.length; i++) {
      const d = f.drops[i];
      d.y -= d.v * dt;
      d.x += Math.sin(this.t * 1.3 + d.ph) * s.drift * dt; d.z += Math.cos(this.t * 1.1 + d.ph) * s.drift * dt;
      if (d.y < 0 || d.y > TOP || d.x * d.x + d.z * d.z > R * R * 1.6) f.drops[i] = this.spawn(s, d.v < 0 ? 0 : TOP);
      const q = f.drops[i], k = i * 3 * (streak ? 2 : 1);
      f.pos[k] = q.x; f.pos[k + 1] = q.y; f.pos[k + 2] = q.z;
      if (streak) { f.pos[k + 3] = q.x - s.drift * 0.05; f.pos[k + 4] = q.y + s.len; f.pos[k + 5] = q.z; }
    }
    f.obj.geometry.attributes.position.needsUpdate = true;
    if (f.light) {
      f.next -= dt;
      if (f.next <= 0 && visible) { f.next = 3 + Math.random() * 7; this.flash(this.group.localToWorld(new THREE.Vector3(0.6, TOP, 0.4)), 0.18); }
    }
  }

  snapshot() { return { kind: this.kind, shown: this.group.visible, n: this.fx?.drops.length || 0, parent: this.group.parent?.name || this.group.parent?.type || null, at: this.group.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(2)) }; }
}
