// The owner's wrist tool (#4784 398/405/416, the operator: his multitool, a page thing like the Camera, no avatar
// fitting): in VR, a clean armband on his left wrist with a display on the back of the wrist: his local time, bright when
// he raises and turns his wrist to look, dim otherwise; and a hub: an unread count and the notifications, a menu, its own
// settings, and tiles that can be added to. It rides the left controller rigidly, so it turns with his wrist.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const REF_HIPS = 0.8792;

// His health along the face's foot (the owner, 2026-12-20: "the watch and the fps hud need a health indicator"): a bar
// green to amber to red as it falls, a heart and the number at its left. hp: { hp, max } or null (nothing drawn).
export const healthColor = (f) => (f > 0.6 ? '#3ddc84' : f > 0.3 ? '#ffb020' : '#ff4d55');
function healthBar(g, x, y, w, h, hp, fs) {
  if (!hp || !hp.max) return;
  const f = Math.max(0, Math.min(1, hp.hp / hp.max)), c = healthColor(f), lw = fs * 3.4;
  g.save();
  g.font = `700 ${fs}px system-ui, sans-serif`; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = c;
  g.fillText(`\u2665 ${Math.round(hp.hp)}`, x, y + h / 2 + 1);
  g.fillStyle = 'rgba(255,255,255,0.12)'; g.beginPath(); g.roundRect(x + lw, y, w - lw, h, h / 2); g.fill();
  if (f > 0) { g.fillStyle = c; g.shadowColor = c; g.shadowBlur = 10; g.beginPath(); g.roundRect(x + lw, y, Math.max(h, (w - lw) * f), h, h / 2); g.fill(); }
  g.restore();
}

export class Watch {
  constructor() {
    this.root = null; this.face = null; this.ctx = null; this.tex = null; this.plain = null; this.drawn = -1;
    this.on = null;  // what it is on: 'body' or 'hand'
    this.loading = null;
    this.settings = { hours: '24', seconds: false, wrist: 'left', wake: 'look', brightness: 1, size: 1, ui: 1, color: '#7fe3ff', style: 'card', body: 'device', trim: 'chrome' };
    this.unread = 0; this.hp = null; this.drawnKey = ''; this.level = 0; this.awake = false;
  }
  configure(st) { this.settings = { ...this.settings, ...(st || {}) }; this.on = null; this.draw(true); }
  // A clean band round the wrist (#4784 416, the operator: "a clean armband", not a 1900s watch): a slim graphite ring
  // with lit edges and a flat display on the back of the wrist. In its own frame: +X along the forearm toward the
  // hand, +Y out of the back of the wrist (the display's face), the wrist's middle R below the origin.
  load() {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      // The armband (the owner, 2026-12-12: "just really improve the original watch look"): a rounded graphite band
      // 6.6 cm wide, lit at both edges, with a curved glass display wrapped over the back of the wrist (5.8 cm along
      // the forearm, 3.6 cm round it) in a raised black bezel.
      const R = 0.034, W = 0.066, T = 0.004, L = 0.058, ARC = 0.036;
      const c = document.createElement('canvas'); c.width = 512; c.height = 320;
      this.ctx = c.getContext('2d');
      this.tex = new THREE.CanvasTexture(c); this.tex.colorSpace = THREE.SRGBColorSpace; this.tex.anisotropy = 8;
      this.root = new THREE.Group(); this.root.name = 'owner-watch';
      // The band: a lathe of its cross-section (inner wall, rounded edges, outer face), round the forearm's axis (X).
      const bandMat = new THREE.MeshStandardMaterial({ color: 0x2a2f38, metalness: 0.85, roughness: 0.32, side: THREE.DoubleSide });
      const band = new THREE.Mesh(new THREE.LatheGeometry(this.constructor.bandProfile(R, W, T), 96), bandMat);
      band.rotation.z = Math.PI / 2; band.position.y = -R;
      this.edgeMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(this.settings.color), toneMapped: false });
      const edges = [-1, 1].map((sx) => { const e = new THREE.Mesh(new THREE.TorusGeometry(R + T / 2, 0.0009, 8, 96), this.edgeMat); e.rotation.y = Math.PI / 2; e.position.set(sx * W / 2, -R, 0); return e; });
      // The bezel: a curved black slab standing 2 mm off the band, a little bigger than the glass.
      const top = R + T + 0.0022, A = ARC / (top + 0.0003);
      const back = new THREE.Mesh(this.constructor.curvedSlab(L + 0.007, A + 0.007 / top, R + T - 0.0005, top, R), new THREE.MeshStandardMaterial({ color: 0x07090d, metalness: 0.4, roughness: 0.18, side: THREE.DoubleSide, flatShading: true }));
      // The display: the glass on the bezel, curved with it; text along the forearm, its top toward the far side.
      this.face = new THREE.Mesh(this.constructor.curvedPatch(L, A, top + 0.0003, R), new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false, transparent: true, side: THREE.DoubleSide }));
      this.face.userData.watchFace = true;
      this.faceRise = top + 0.0003 - R;
      this.band = [band, ...edges, back];
      this.root.add(...this.band, this.face);
      // The gauntlet (the owner's pick, 2026-12-12): a rigid shell from the cuff to a closed fist, its 'display' node
      // the plate the face sits on. Its frame is the band's (+X to the hand, +Y out of the back of the wrist), so it
      // hangs off the root with that node on the root's origin; on the right wrist, mirrored.
      this.gauntlet = null;
      new GLTFLoader().loadAsync('/assets/gauntlet-left.glb').then((g) => {
        const s = g.scene; s.name = 'watch-gauntlet';
        s.updateMatrixWorld(true);
        const d = s.getObjectByName('display');
        this.displayAt = d ? d.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3(-0.055, 0.0567, 0);
        s.traverse((o) => { if (o.isMesh) { o.frustumCulled = false; o.userData.ui = false; } });
        this.gauntlet = s; this.root.add(s); this.on = null;
      }).catch(() => { this.gauntlet = null; });
      // The wrist devices (the owner's pick, 2026-12-12): the cuff with a screen is the watch, in the band's frame
      // (origin on the screen's middle), the time printed on its screen in his colour; its partner rides the other
      // wrist. Their 'accent' strips take his colour.
      const sc = document.createElement('canvas'); sc.width = 1024; sc.height = 466;
      this.sctx = sc.getContext('2d');
      this.stex = new THREE.CanvasTexture(sc); this.stex.colorSpace = THREE.SRGBColorSpace; this.stex.anisotropy = 8; this.stex.flipY = false;   // glTF UVs
      this.device = null; this.partner = null; this.accents = [];
      const dress = (s) => {
        s.traverse((o) => {
          if (!o.isMesh) return;
          o.frustumCulled = false;
          if (o.material?.name === 'screen') { o.material = new THREE.MeshBasicMaterial({ map: this.stex, toneMapped: false }); o.userData.watchFace = true; this.screen = o; }
          else if (o.material?.name === 'accent') { o.material = o.material.clone(); this.accents.push(o.material); }
        });
        return s;
      };
      const gl = new GLTFLoader();
      gl.loadAsync('/assets/wrist-device-left.glb').then((g) => { this.device = dress(g.scene); this.device.name = 'watch-device'; this.root.add(this.device); this.draw(true); }).catch(() => {});
      gl.loadAsync('/assets/wrist-device-right.glb').then((g) => { this.partner = dress(g.scene); this.partner.name = 'watch-partner'; this.partner.visible = false; this.draw(true); }).catch(() => {});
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
    const d = new Date(), st = this.settings, sec = d.getSeconds(), key = `${d.getHours()}:${d.getMinutes()}:${st.seconds ? sec : ''}:${this.unread}:${this.hp ? `${this.hp.hp}/${this.hp.max}` : ''}:${st.hours}:${st.color}:${d.getDate()}`;
    if (!force && key === this.drawnKey) return;
    this.drawnKey = key; this.drawn = sec;
    // The glass, edge to edge (the bezel frames it): a deep tint of the watch's colour, a faint line grid, the time
    // large with a soft glow, the date under it, and the alerts as a chip at the right.
    const g = this.ctx, Wd = 512, Hd = 320, col = st.color;
    g.clearRect(0, 0, Wd, Hd);
    const bg = g.createLinearGradient(0, 0, 0, Hd); bg.addColorStop(0, '#0a1018'); bg.addColorStop(1, '#03050a');
    g.fillStyle = bg; g.fillRect(0, 0, Wd, Hd);
    g.save(); g.globalAlpha = 0.07; g.strokeStyle = col; g.lineWidth = 1;
    for (let y = 8; y < Hd; y += 16) { g.beginPath(); g.moveTo(0, y); g.lineTo(Wd, y); g.stroke(); }
    g.restore();
    const glow = g.createRadialGradient(Wd * 0.42, Hd * 0.45, 10, Wd * 0.42, Hd * 0.45, Wd * 0.55);
    glow.addColorStop(0, col + '33'); glow.addColorStop(1, col + '00'); g.fillStyle = glow; g.fillRect(0, 0, Wd, Hd);
    let h = d.getHours(); const ampm = h < 12 ? 'AM' : 'PM';
    if (st.hours === '12') h = h % 12 || 12;
    const hh = st.hours === '12' ? String(h) : String(h).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0');
    const right = this.unread > 0 ? 118 : 0, cx = (Wd - right) / 2 + 6;
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.font = '600 150px system-ui, sans-serif';
    g.shadowColor = col; g.shadowBlur = 26; g.fillStyle = col;
    g.fillText(`${hh}:${mm}`, cx, 182);
    g.shadowBlur = 0;
    const extra = [st.seconds ? String(sec).padStart(2, '0') : '', st.hours === '12' ? ampm : ''].filter(Boolean).join(' ');
    const date = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).toUpperCase();
    g.font = '600 40px system-ui, sans-serif'; g.fillStyle = '#d8e6f2'; g.globalAlpha = 0.85;
    g.fillText(extra ? `${date}  ·  ${extra}` : date, cx, 252);
    g.globalAlpha = 1;
    // A thin accent under the date.
    g.fillStyle = col; g.globalAlpha = 0.55; g.fillRect(cx - 70, 272, 140, 3); g.globalAlpha = 1;
    if (this.unread > 0) {
      const x = Wd - right + 6, y = 70, w = right - 22, hgt = 180;
      g.fillStyle = 'rgba(224,38,46,0.16)'; g.strokeStyle = '#ff4d55'; g.lineWidth = 3;
      g.beginPath(); g.roundRect(x, y, w, hgt, 22); g.fill(); g.stroke();
      // A bell.
      const bx = x + w / 2, by = y + 58;
      g.fillStyle = '#ff6b72'; g.beginPath(); g.moveTo(bx - 22, by + 14); g.quadraticCurveTo(bx - 22, by - 28, bx, by - 30); g.quadraticCurveTo(bx + 22, by - 28, bx + 22, by + 14); g.lineTo(bx + 28, by + 22); g.lineTo(bx - 28, by + 22); g.closePath(); g.fill();
      g.beginPath(); g.arc(bx, by + 30, 7, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff'; g.font = 'bold 54px system-ui, sans-serif'; g.textBaseline = 'middle';
      g.fillText(this.unread > 99 ? '99+' : String(this.unread), bx, y + 135);
      g.textBaseline = 'alphabetic';
    }
    healthBar(g, 18, 290, Wd - 36, 20, this.hp, 22);
    if (this.edgeMat) this.edgeMat.color.set(st.color);
    this.tex.needsUpdate = true;
    this.drawScreen(d);
  }

  // Each frame in VR: on that hand's controller, rigidly, so it turns one-for-one with your wrist (#4784 407: on the
  // body's forearm it never turned, because the body's arm follows where your hand is, not its twist). It sits
  // behind the grip on the back of the wrist: the grip's -X on the left hand, +X on the right (WebXR grip space: X
  // runs out of the back of the hand that way), sized to the body when there is one.
  step(body, grip, eye, view, dt, other) {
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
    // Worn as the gauntlet: the band hidden, the face down on its plate; real size whatever the face's size.
    const gl = this.settings.body === 'gauntlet' && !!this.gauntlet, dv = this.settings.body === 'device' && !!this.device;
    for (const b of this.band || []) b.visible = !gl && !dv;
    if (this.face) this.face.visible = !dv;
    if (this.device) { this.device.visible = dv; this.device.scale.setScalar(1 / sz); }
    // The partner on the other wrist, as the watch sits on its own (mirrored side), at the body's size.
    if (this.partner) {
      const on = dv && !!other && !!this.settings.partner;   // hidden until it has a use (the owner, 2026-12-12)
      if (on && this.partner.parent !== other) {
        other.add(this.partner);
        this.partner.rotation.set(0, 0, 0); this.partner.rotateY(Math.PI / 2); this.partner.rotateX(-out * Math.PI / 2);
        if (-out > 0) this.partner.rotateY(Math.PI);
      }
      this.partner.visible = on;
      if (on) { this.partner.position.set(-out * 0.034 * k, -0.012, 0.085 * k); this.partner.scale.setScalar(k); }
    }
    if (this.gauntlet) {
      this.gauntlet.visible = gl;
      if (gl) {
        const m = out > 0 ? -1 : 1, d = this.displayAt;
        this.gauntlet.scale.set(m / sz, 1 / sz, 1 / sz);
        this.gauntlet.position.set(-m * d.x / sz, -d.y / sz, -d.z / sz);
      }
    }
    if (this.face) this.face.position.y = gl ? 0.0012 - this.faceRise : 0;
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
    if (this.screen) this.screen.material.color.setScalar(Math.max(0.45, this.level));
    this.tintAccents(this.level);
  }
  hide() { if (this.root) this.root.visible = false; if (this.partner) this.partner.visible = false; }

  // The device's screen (11 x 5 cm, wide): the time in his colour, large and clean, the date under it, a red count
  // when anything is new.
  drawScreen(d) {
    const g = this.sctx; if (!g) return;
    const st = this.settings, col = st.color, W = 1024, H = 466;
    g.fillStyle = '#020407'; g.fillRect(0, 0, W, H);
    const glow = g.createRadialGradient(W / 2, H / 2, 20, W / 2, H / 2, W * 0.5);
    glow.addColorStop(0, col + '2a'); glow.addColorStop(1, col + '00'); g.fillStyle = glow; g.fillRect(0, 0, W, H);
    let h = d.getHours(); const ampm = h < 12 ? 'AM' : 'PM';
    if (st.hours === '12') h = h % 12 || 12;
    const hh = st.hours === '12' ? String(h) : String(h).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0');
    g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.font = '600 250px system-ui, sans-serif'; g.shadowColor = col; g.shadowBlur = 30; g.fillStyle = col;
    g.fillText(`${hh}:${mm}`, W / 2, 290);
    g.shadowBlur = 0;
    const extra = [st.seconds ? String(d.getSeconds()).padStart(2, '0') : '', st.hours === '12' ? ampm : ''].filter(Boolean).join(' ');
    const date = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }).toUpperCase();
    g.font = '600 56px system-ui, sans-serif'; g.fillStyle = '#d8e6f2'; g.globalAlpha = 0.85;
    g.fillText(extra ? `${date}  ·  ${extra}` : date, W / 2, 392); g.globalAlpha = 1;
    if (this.unread > 0) {
      g.fillStyle = '#e0262e'; g.beginPath(); g.arc(W - 80, 80, 50, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff'; g.font = 'bold 60px system-ui, sans-serif'; g.textBaseline = 'middle';
      g.fillText(this.unread > 9 ? '9+' : String(this.unread), W - 80, 83); g.textBaseline = 'alphabetic';
    }
    healthBar(g, 40, 420, W - 80, 30, this.hp, 30);
    this.stex.needsUpdate = true;
  }
  // His colour on the devices' strips, at the watch's brightness.
  // The strips: chrome (the default), black, lime green, or his watch colour lit with the screen.
  tintAccents(level) {
    const t = this.settings.trim || 'chrome';
    for (const m of this.accents || []) {
      if (t === 'chrome') { m.color.set(0xe8ecf2); m.metalness = 1; m.roughness = 0.12; m.emissive?.set(0x000000); }
      else if (t === 'black') { m.color.set(0x0c0d10); m.metalness = 0.6; m.roughness = 0.3; m.emissive?.set(0x000000); }
      else {
        const c = t === 'lime' ? '#7dff3a' : this.settings.color;
        m.color.set(c).multiplyScalar(0.35 + 0.4 * level); m.metalness = 0.2; m.roughness = 0.4;
        if (m.emissive) { m.emissive.set(c); m.emissiveIntensity = 0.25 + 0.75 * level; }
      }
    }
  }

  // The band's cross-section for a lathe (r out from the forearm's axis, y along it): flat inside, rounded edges.
  static bandProfile(R, W, T) {
    const p = [], cap = (cy, t0, t1) => { for (let i = 0; i <= 10; i++) { const t = t0 + (t1 - t0) * (i / 10); p.push(new THREE.Vector2(R + T / 2 + Math.cos(t) * T / 2, cy + Math.sin(t) * T / 2)); } };
    cap(W / 2 - T / 2, Math.PI, 0);          // inner wall up to the hand-side edge, round it
    cap(-W / 2 + T / 2, 0, -Math.PI);        // the outer face back, round the elbow-side edge
    p.push(p[0].clone());
    return p;
  }
  // A patch of a cylinder round the forearm's axis (X), centred on the back of the wrist: L along X, A radians
  // round it, at radius r; the root's origin is r0 above the axis. u runs along X (toward the hand), v round it.
  static curvedPatch(L, A, r, r0, nx = 8, na = 24) {
    const pos = [], uv = [], nor = [], idx = [];
    for (let j = 0; j <= na; j++) for (let i = 0; i <= nx; i++) {
      const x = -L / 2 + (i / nx) * L, a = -A / 2 + (j / na) * A;
      pos.push(x, r * Math.cos(a) - r0, r * Math.sin(a)); nor.push(0, Math.cos(a), Math.sin(a)); uv.push(i / nx, 1 - j / na);
    }
    for (let j = 0; j < na; j++) for (let i = 0; i < nx; i++) { const k = j * (nx + 1) + i; idx.push(k, k + 1, k + nx + 1, k + 1, k + nx + 2, k + nx + 1); }
    const g = new THREE.BufferGeometry(); g.setIndex(idx);
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    return g;
  }
  // A closed curved slab between radii r1 and r2 (the bezel), as one geometry.
  static curvedSlab(L, A, r1, r2, r0) {
    const at = (x, a, r) => [x, r * Math.cos(a) - r0, r * Math.sin(a)];
    const pts = [], quad = (p0, p1, p2, p3) => pts.push(...p0, ...p1, ...p2, ...p0, ...p2, ...p3), N = 24;
    for (let j = 0; j < N; j++) {
      const a0 = -A / 2 + (j / N) * A, a1 = -A / 2 + ((j + 1) / N) * A;
      quad(at(-L / 2, a0, r2), at(L / 2, a0, r2), at(L / 2, a1, r2), at(-L / 2, a1, r2));
      quad(at(-L / 2, a0, r1), at(-L / 2, a1, r1), at(L / 2, a1, r1), at(L / 2, a0, r1));
      for (const x of [-L / 2, L / 2]) quad(at(x, a0, r1), at(x, a1, r1), at(x, a1, r2), at(x, a0, r2));
    }
    for (const a of [-A / 2, A / 2]) quad(at(-L / 2, a, r1), at(L / 2, a, r1), at(L / 2, a, r2), at(-L / 2, a, r2));
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); g.computeVertexNormals();
    return g;
  }
}
