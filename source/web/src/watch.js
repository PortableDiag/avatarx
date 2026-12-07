// The owner's wrist tool (#4784 398/405/416, the operator: his multitool, a page thing like the Camera, no avatar
// fitting): in VR, a clean armband on his left wrist with a display on the back of the wrist: his local time, bright when
// he raises and turns his wrist to look, dim otherwise; and a hub: an unread count and the notifications, a menu, its own
// settings, and tiles that can be added to. It rides the left controller rigidly, so it turns with his wrist.
import * as THREE from 'three';

const REF_HIPS = 0.8792;

export class Watch {
  constructor() {
    this.root = null; this.face = null; this.ctx = null; this.tex = null; this.plain = null; this.drawn = -1;
    this.on = null;  // what it is on: 'body' or 'hand'
    this.loading = null;
    this.settings = { hours: '24', seconds: false, wrist: 'left', wake: 'look', brightness: 1, size: 1, color: '#7fe3ff' };
    this.unread = 0; this.drawnKey = ''; this.level = 0; this.awake = false;
  }
  configure(st) { this.settings = { ...this.settings, ...(st || {}) }; this.on = null; this.draw(true); }
  // A clean band round the wrist (#4784 416, the operator: "a clean armband", not a 1900s watch): a slim graphite ring
  // with lit edges and a flat display on the back of the wrist. In its own frame: +X along the forearm toward the
  // hand, +Y out of the back of the wrist (the display's face), the wrist's middle R below the origin.
  load() {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const R = 0.034, W = 0.032;
      const c = document.createElement('canvas'); c.width = 512; c.height = 320;
      this.ctx = c.getContext('2d');
      this.tex = new THREE.CanvasTexture(c); this.tex.colorSpace = THREE.SRGBColorSpace; this.tex.anisotropy = 4;
      this.root = new THREE.Group(); this.root.name = 'owner-watch';
      const band = new THREE.Mesh(new THREE.CylinderGeometry(R, R, W, 64, 1, true), new THREE.MeshStandardMaterial({ color: 0x1b1f27, metalness: 0.6, roughness: 0.35, side: THREE.DoubleSide }));
      band.rotation.z = Math.PI / 2; band.position.y = -R;
      this.edgeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(this.settings.color), toneMapped: false });
      const edges = [-1, 1].map((sx) => { const e = new THREE.Mesh(new THREE.TorusGeometry(R + 0.0006, 0.0011, 8, 64), this.edgeMat); e.rotation.y = Math.PI / 2; e.position.set(sx * W / 2, -R, 0); return e; });
      const back = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.004, 0.031), new THREE.MeshStandardMaterial({ color: 0x0d1016, metalness: 0.5, roughness: 0.3 }));
      back.position.y = 0.0015;
      // The display: text along the forearm (left to right toward the hand), its top toward the far side of the wrist.
      this.face = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.03), new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false, transparent: true }));
      this.face.rotation.x = -Math.PI / 2; this.face.position.y = 0.0037;
      this.face.userData.watchFace = true;
      this.root.add(band, ...edges, back, this.face);
      // What a pointing ray takes for the watch: a ball round the wrist, not only the slim band (#4784 423).
      this.target = new THREE.Mesh(new THREE.SphereGeometry(0.07, 12, 8), new THREE.MeshBasicMaterial({ visible: false }));
      this.target.userData.ui = true;
      this.root.add(this.target);
      this.root.traverse((o) => { if (o.isMesh) o.frustumCulled = false; });
      this.draw(true);
      return this.root;
    })();
    return this.loading;
  }

  // The display: the time in big digits (24 h by default), seconds and AM/PM if set, the unread count in a red badge.
  // The time as the face shows it (its HUD's title).
  timeText() {
    const d = new Date(); let h = d.getHours();
    const m = String(d.getMinutes()).padStart(2, '0');
    if (this.settings.hours === '12') return `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
    return `${String(h).padStart(2, '0')}:${m}`;
  }
  draw(force = false) {
    if (!this.ctx) return;
    const d = new Date(), st = this.settings, sec = d.getSeconds(), key = `${d.getHours()}:${d.getMinutes()}:${st.seconds ? sec : ''}:${this.unread}:${st.hours}:${st.color}`;
    if (!force && key === this.drawnKey) return;
    this.drawnKey = key; this.drawn = sec;
    const g = this.ctx, Wd = 512, Hd = 320;
    g.clearRect(0, 0, Wd, Hd);
    g.fillStyle = '#05070b'; g.beginPath(); g.roundRect(6, 6, Wd - 12, Hd - 12, 46); g.fill();
    g.strokeStyle = st.color; g.globalAlpha = 0.5; g.lineWidth = 4; g.stroke(); g.globalAlpha = 1;
    let h = d.getHours(); const ampm = h < 12 ? 'AM' : 'PM';
    if (st.hours === '12') h = h % 12 || 12;
    const hh = st.hours === '12' ? String(h) : String(h).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0');
    const under = [st.seconds ? String(sec).padStart(2, '0') : '', st.hours === '12' ? ampm : ''].filter(Boolean).join(' ');
    g.fillStyle = st.color; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '600 168px system-ui, sans-serif';
    g.fillText(`${hh}:${mm}`, Wd / 2, Hd / 2 - (under ? 22 : 0));
    if (under) { g.font = '600 50px system-ui, sans-serif'; g.globalAlpha = 0.8; g.fillText(under, Wd / 2, Hd / 2 + 102); g.globalAlpha = 1; }
    if (this.unread > 0) {
      g.fillStyle = '#e0262e'; g.beginPath(); g.arc(Wd - 52, 52, 32, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff'; g.font = 'bold 38px system-ui, sans-serif'; g.fillText(this.unread > 9 ? '9+' : String(this.unread), Wd - 52, 54);
    }
    if (this.edgeMat) this.edgeMat.color.set(st.color);
    this.tex.needsUpdate = true;
  }

  // Each frame in VR: on that hand's controller, rigidly, so it turns one-for-one with your wrist (#4784 407: on the
  // body's forearm it never turned, because the body's arm follows where your hand is, not its twist). It sits
  // behind the grip on the back of the wrist: the grip's -X on the left hand, +X on the right (WebXR grip space: X
  // runs out of the back of the hand that way), sized to the body when there is one.
  step(body, grip, eye, view, dt) {
    if (!this.root) return;
    this.draw();
    const side = this.settings.wrist === 'right' ? 'right' : 'left', sz = this.settings.size || 1, out = side === 'left' ? -1 : 1;
    if (!grip) { this.root.visible = false; return; }
    if (this.root.parent !== grip || this.on !== `hand-${side}`) {
      grip.add(this.root); this.on = `hand-${side}`;
      // Face (+Y) to the back of the hand, the band across the forearm, the crown toward the hand.
      this.root.rotation.set(0, 0, 0);
      this.root.rotateY(Math.PI / 2);
      this.root.rotateX(out * Math.PI / 2);
      // On the right wrist the face turns half round, so the time reads upright with the hand to your left.
      if (out > 0) this.root.rotateY(Math.PI);
    }
    const hips = body?.humanoid?.getNormalizedBoneNode('hips');
    const hy = hips ? hips.getWorldPosition(new THREE.Vector3()).y - body.scene.getWorldPosition(new THREE.Vector3()).y : REF_HIPS;
    const k = THREE.MathUtils.clamp((hy > 0.4 ? hy : REF_HIPS) / REF_HIPS, 0.75, 1.3);
    this.root.position.set(out * 0.034 * k, -0.012, 0.085 * k);
    this.root.scale.setScalar(sz * k);
    this.root.visible = true;
    // Awake: its face toward your eyes and it near the middle of your view.
    this.root.updateMatrixWorld(true);
    const at = this.root.getWorldPosition(new THREE.Vector3()), n = new THREE.Vector3(0, 1, 0).transformDirection(this.root.matrixWorld);
    const to = eye.clone().sub(at).normalize(), fwd = view ? new THREE.Vector3(0, 0, -1).transformDirection(view.matrixWorld) : to.clone().negate();
    this.awake = this.aimed || this.settings.wake === 'always' || (n.dot(to) > 0.5 && fwd.dot(to.clone().negate()) > Math.cos(35 * Math.PI / 180));
    // Dim, not dark: it reads as on at a glance, and full when you look (#4784 407: at 6% it read as dead).
    const want = (this.awake ? 1 : 0.3) * (this.settings.brightness || 1);
    this.level += (want - this.level) * Math.min(1, (dt || 0.016) * 8);
    if (this.face) { this.face.material.color.setScalar(this.level); this.face.material.opacity = 0.35 + 0.65 * Math.min(1, this.level); }
    if (this.edgeMat) this.edgeMat.color.set(this.settings.color).multiplyScalar(0.25 + 0.75 * this.level);
  }
  hide() { if (this.root) this.root.visible = false; }
}
