// A radar over the watch (#4784 769: "a radar in my watch so I can have a nice 3D sphere like that resembles like a 2D
// radar that has the target locations"): a glass ball with a radar's disc across it, he at the middle, a pip for each
// live enemy and one for the agent. It keeps the room's own bearings, not the wrist's: a pip lies from the middle
// the way the enemy lies from him, so he looks at the ball and then that way. One that flies or stands higher sits
// above the disc on a stem. The outer ring is 15 m, growing by steps to hold the farthest (shown under the ball).
import * as THREE from 'three';

const R = 0.055, STEPS = [15, 30, 60, 120, 250, 500, 1000];
const mat = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false, depthTest: false, side: THREE.DoubleSide, toneMapped: false, fog: false });

export class Radar {
  constructor(scene) {
    const g = this.group = new THREE.Group(); g.visible = false; scene.add(g);
    this.tint = [];
    const add = (o, order = 20, tint = true) => { o.renderOrder = order; g.add(o); if (tint) this.tint.push(o.material); return o; };
    add(new THREE.Mesh(new THREE.SphereGeometry(R, 32, 20), mat(0x7fe3ff, 0.07)), 19);
    const flat = (o) => { o.rotation.x = -Math.PI / 2; return o; };
    for (const r of [1 / 3, 2 / 3, 1]) add(flat(new THREE.Mesh(new THREE.RingGeometry(R * r - 0.0007, R * r + 0.0007, 64), mat(0x7fe3ff, r === 1 ? 0.9 : 0.5))));
    add(flat(new THREE.Mesh(new THREE.PlaneGeometry(2 * R, 0.0008), mat(0x7fe3ff, 0.35))));
    add(flat(new THREE.Mesh(new THREE.PlaneGeometry(0.0008, 2 * R), mat(0x7fe3ff, 0.35))));
    add(flat(new THREE.Mesh(new THREE.CircleGeometry(R, 48), mat(0x7fe3ff, 0.06))), 19);
    // The ball's outline, two ways round.
    add(new THREE.Mesh(new THREE.RingGeometry(R - 0.0006, R + 0.0006, 64), mat(0x7fe3ff, 0.3)));
    const side = add(new THREE.Mesh(new THREE.RingGeometry(R - 0.0006, R + 0.0006, 64), mat(0x7fe3ff, 0.3))); side.rotation.y = Math.PI / 2;
    this.sweep = add(new THREE.Mesh(new THREE.CircleGeometry(R, 20, 0, 0.7), mat(0x7fe3ff, 0.22)));
    this.sweep.rotation.order = 'YXZ'; this.sweep.rotation.x = -Math.PI / 2;
    // He, at the middle: an arrow the way he looks.
    this.me = add(new THREE.Mesh(new THREE.ConeGeometry(0.0035, 0.011, 3), mat(0xffffff, 1)), 22, false);
    this.me.rotation.order = 'YXZ'; this.me.rotation.x = Math.PI / 2;
    const c = document.createElement('canvas'); c.width = 256; c.height = 64;
    this.tag = add(new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, toneMapped: false, fog: false })), 22, false);
    this.tag.scale.set(0.06, 0.015, 1); this.tag.position.y = -R - 0.012; this.tag.userData.canvas = c;
    this.pips = []; this.range = STEPS[0]; this.t = 0; this.shown = [];
    g.traverse((o) => { o.userData.ui = true; o.raycast = () => {}; });
  }

  pip(i) {
    while (this.pips.length <= i) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), mat(0xff3b4d, 1)), stem = new THREE.Mesh(new THREE.CylinderGeometry(0.0004, 0.0004, 1, 5), mat(0xff3b4d, 0.6));
      for (const o of [dot, stem]) { o.renderOrder = 23; o.userData.ui = true; o.raycast = () => {}; this.group.add(o); }
      this.pips.push({ dot, stem });
    }
    return this.pips[i];
  }

  /** at: the ball's middle (world); head: his head (world); feet: his feet's height; look: the way he looks (world);
   *  targets: [{ p: Vector3 (world), kind: 'enemy' | 'boss' | 'agent' }]; scale: world units to a metre. */
  update(dt, { on, at, head, feet, look, targets = [], scale = 1, color = '#7fe3ff' }) {
    this.group.visible = !!on;
    if (!on) { this.shown = []; return; }
    this.t += dt;
    this.group.position.copy(at);
    if (color !== this.color) { this.color = color; for (const m of this.tint) m.color.set(color); }
    this.sweep.rotation.y = -this.t * 2.4;
    this.me.rotation.y = Math.atan2(look.x, look.z);
    const foes = targets.filter((t) => t.kind !== 'agent');
    const far = Math.max(0, ...foes.map((t) => Math.hypot(t.p.x - head.x, t.p.z - head.z) / scale));
    // Grows at once to hold the farthest; shrinks only when all are well inside the next ring down.
    const fit = STEPS.find((s) => s >= far * 1.05) || STEPS[STEPS.length - 1];
    if (fit > this.range || (fit < this.range && far < this.range * 0.45)) this.range = fit;
    if (!foes.length) this.range = STEPS[0];
    this.shown = targets.map((t, i) => {
      const { dot, stem } = this.pip(i), k = R / this.range / scale;
      let x = (t.p.x - head.x) * k, z = (t.p.z - head.z) * k, y = (t.p.y - feet) * k;
      const flat = Math.hypot(x, z), beyond = flat > R * 0.97;
      if (beyond) { x *= R * 0.97 / flat; z *= R * 0.97 / flat; }
      const room = Math.sqrt(Math.max(0, R * R * 0.94 - Math.min(flat, R * 0.97) ** 2));
      y = THREE.MathUtils.clamp(y, -room, room);
      const size = t.kind === 'boss' ? 0.0058 : t.kind === 'agent' ? 0.0036 : 0.004;
      dot.visible = true; dot.position.set(x, y, z);
      dot.scale.setScalar(size * (t.kind === 'agent' ? 1 : 1 + 0.2 * Math.sin(this.t * 6 + i)));
      dot.material.color.set(t.kind === 'agent' ? '#ffffff' : '#ff3b4d'); dot.material.opacity = beyond ? 0.55 : 1;
      stem.visible = Math.abs(y) > 0.004; stem.material.color.copy(dot.material.color);
      if (stem.visible) { stem.position.set(x, y / 2, z); stem.scale.set(1, Math.abs(y), 1); }
      return { kind: t.kind, at: [x, y, z].map((v) => +v.toFixed(4)), beyond, m: +(Math.hypot(t.p.x - head.x, t.p.z - head.z) / scale).toFixed(1) };
    });
    for (let i = targets.length; i < this.pips.length; i++) { this.pips[i].dot.visible = false; this.pips[i].stem.visible = false; }
    const text = `${this.range} m · ${foes.length}`;
    if (text !== this.said) {
      this.said = text;
      const cv = this.tag.userData.canvas, x = cv.getContext('2d');
      x.clearRect(0, 0, 256, 64); x.fillStyle = 'rgba(8,10,16,0.8)'; x.beginPath(); x.roundRect(40, 6, 176, 52, 22); x.fill();
      x.fillStyle = '#ffffff'; x.font = '600 34px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text, 128, 34);
      this.tag.material.map.needsUpdate = true;
    }
  }

  view() { return { shown: this.group.visible, range_m: this.range, radius_m: R, at: this.group.position.toArray().map((v) => +v.toFixed(3)), pips: this.shown }; }
}
