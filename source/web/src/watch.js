// The owner's wristwatch (#4784 398/405, the operator: his wrist tool, a page thing like the Camera, no avatar
// fitting): in VR, a digital watch on your wrist with your local time, waking when you look at it, and a hub: an
// unread count and the notifications, a menu, its own settings, and tiles that can be added to. Bots & Borgs' model: origin on the
// forearm's axis under the watch, +X toward the hand (the crown), +Y the face; its dial node watch_face takes the
// picture (UV 0..1, 12 o'clock at v 0). With your body on, it rides the body's left forearm where the store placed it
// (leftLowerArm, 0.216 m along, scaled to the body); with no body, it rides the left controller, just behind the grip,
// its face turned to your eyes about the forearm.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const REF_HIPS = 0.8792, AT = [0.21607, 0.00034, 0.00599], ROT_Y = -1.421 * Math.PI / 180;

export class Watch {
  constructor() {
    this.root = null; this.face = null; this.ctx = null; this.tex = null; this.plain = null; this.drawn = -1;
    this.on = null;  // what it is on: 'body' or 'hand'
    this.loading = null;
    this.settings = { hours: '24', seconds: false, wrist: 'left', wake: 'look', brightness: 1, size: 1, color: '#7fe3ff' };
    this.unread = 0; this.drawnKey = ''; this.level = 0; this.awake = false;
  }
  configure(st) { this.settings = { ...this.settings, ...(st || {}) }; this.on = null; this.draw(true); }
  load() {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const g = await new GLTFLoader().loadAsync('/assets/watch.glb');
      const c = document.createElement('canvas'); c.width = c.height = 256;
      this.ctx = c.getContext('2d');
      this.tex = new THREE.CanvasTexture(c); this.tex.flipY = false; this.tex.colorSpace = THREE.SRGBColorSpace;
      this.root = new THREE.Group(); this.root.name = 'owner-watch';
      this.root.add(g.scene);
      g.scene.traverse((o) => {
        if (!o.isMesh) return;
        o.frustumCulled = false;
        if (o.name === 'watch_face' || o.parent?.name === 'watch_face' || [].concat(o.material).some((m) => m?.name === 'watch_face')) {
          this.face = o;
          o.material = new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false });
          o.userData.watchFace = true;
        }
      });
      this.draw(true);
      return this.root;
    })();
    return this.loading;
  }
  // The face: the time in big digits (24 h by default), seconds if wanted, the unread count in a red badge.
  draw(force = false) {
    if (!this.ctx) return;
    const d = new Date(), st = this.settings, sec = d.getSeconds(), key = `${d.getHours()}:${d.getMinutes()}:${st.seconds ? sec : ''}:${this.unread}:${st.hours}:${st.color}`;
    if (!force && key === this.drawnKey) return;
    this.drawnKey = key; this.drawn = sec;
    const g = this.ctx, R = 128;
    g.clearRect(0, 0, 256, 256);
    g.fillStyle = '#0a0d12'; g.beginPath(); g.arc(R, R, R, 0, Math.PI * 2); g.fill();
    let h = d.getHours(); const ampm = h < 12 ? 'AM' : 'PM';
    if (st.hours === '12') h = h % 12 || 12;
    const hh = st.hours === '12' ? String(h) : String(h).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0');
    g.fillStyle = st.color; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = 'bold 92px system-ui, sans-serif';
    g.fillText(`${hh}:${mm}`, R, R - (st.seconds || st.hours === '12' ? 12 : 0));
    g.font = 'bold 34px system-ui, sans-serif';
    const under = [st.seconds ? String(sec).padStart(2, '0') : '', st.hours === '12' ? ampm : ''].filter(Boolean).join(' ');
    if (under) g.fillText(under, R, R + 58);
    if (this.unread > 0) {
      g.fillStyle = '#e0262e'; g.beginPath(); g.arc(R, R - 88, 22, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#fff'; g.font = 'bold 28px system-ui, sans-serif'; g.fillText(this.unread > 9 ? '9+' : String(this.unread), R, R - 87);
    }
    this.tex.needsUpdate = true;
  }
  // Each frame in VR: on the body's forearm (the wrist the settings say) when there is a body, else on that hand's
  // controller; awake (bright) while you look at it, dim otherwise, unless it is set to stay on.
  step(body, grip, eye, view, dt) {
    if (!this.root) return;
    this.draw();
    const side = this.settings.wrist === 'right' ? 'right' : 'left', sz = this.settings.size || 1;
    const arm = body?.humanoid?.getNormalizedBoneNode(`${side}LowerArm`);
    if (arm) {
      if (this.root.parent !== arm || this.on !== `body-${side}`) {
        arm.add(this.root); this.on = `body-${side}`;
        const hips = body.humanoid.getNormalizedBoneNode('hips');
        const hy = hips ? hips.getWorldPosition(new THREE.Vector3()).y - body.scene.getWorldPosition(new THREE.Vector3()).y : REF_HIPS;
        this.k = THREE.MathUtils.clamp((hy > 0.4 ? hy : REF_HIPS) / REF_HIPS, 0.6, 1.6) / (arm.getWorldScale(new THREE.Vector3()).x || 1);
        // The right arm runs the other way in the body's own frame (+X is the body's left): mirrored along it.
        this.root.position.set(side === 'left' ? AT[0] : -AT[0], AT[1], AT[2]).multiplyScalar(this.k);
        this.root.rotation.set(0, side === 'left' ? ROT_Y : Math.PI - ROT_Y, 0);
      }
      this.root.scale.setScalar(this.k * sz);
    } else if (grip) {
      if (this.root.parent !== grip || this.on !== `hand-${side}`) { grip.add(this.root); this.on = `hand-${side}`; }
      // Behind the grip, along the forearm (+Z of the grip); the crown toward the hand (-Z); the face rolled about the
      // forearm toward your eyes.
      this.root.scale.setScalar(sz);
      this.root.position.set(0, -0.01, 0.1);
      const toEye = grip.worldToLocal(eye.clone()).sub(this.root.position); toEye.z = 0;
      const roll = toEye.lengthSq() > 1e-6 ? Math.atan2(toEye.x, toEye.y) : 0;
      this.root.rotation.set(0, 0, 0);
      this.root.rotateY(Math.PI / 2);
      this.root.rotateX(roll);
    } else { this.root.visible = false; return; }
    this.root.visible = true;
    // Awake: its face toward your eyes and it near the middle of your view.
    this.root.updateMatrixWorld(true);
    const at = this.root.getWorldPosition(new THREE.Vector3()), n = new THREE.Vector3(0, 1, 0).transformDirection(this.root.matrixWorld);
    const to = eye.clone().sub(at).normalize(), fwd = view ? new THREE.Vector3(0, 0, -1).transformDirection(view.matrixWorld) : to.clone().negate();
    this.awake = this.settings.wake === 'always' || (n.dot(to) > 0.5 && fwd.dot(to.clone().negate()) > Math.cos(35 * Math.PI / 180));
    const want = (this.awake ? 1 : 0.06) * (this.settings.brightness || 1);
    this.level += (want - this.level) * Math.min(1, (dt || 0.016) * 8);
    if (this.face) this.face.material.color.setScalar(this.level);
  }
  hide() { if (this.root) this.root.visible = false; }
}
