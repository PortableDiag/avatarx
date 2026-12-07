// The owner's wristwatch (#4784 398, the operator: "a wristwatch", for him alone, a page thing like the Camera, no
// avatar fitting): in VR, a watch on your left forearm showing your own local time. Bots & Borgs' model: origin on the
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
  }
  load() {
    if (this.loading) return this.loading;
    this.loading = (async () => {
      const [g, img] = await Promise.all([new GLTFLoader().loadAsync('/assets/watch.glb'), new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = '/assets/watch-face.png'; })]);
      this.plain = img;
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
        }
      });
      this.draw(true);
      return this.root;
    })();
    return this.loading;
  }
  // The dial: the plain face, the hour, minute and second hands at your local time.
  draw(force = false) {
    if (!this.ctx) return;
    const d = new Date(), sec = d.getSeconds();
    if (!force && sec === this.drawn) return;
    this.drawn = sec;
    const g = this.ctx, R = 128;
    g.clearRect(0, 0, 256, 256); g.drawImage(this.plain, 0, 0, 256, 256);
    const hand = (turn, len, w, col) => {
      const a = turn * Math.PI * 2;
      g.strokeStyle = col; g.lineWidth = w; g.lineCap = 'round';
      g.beginPath(); g.moveTo(R - Math.sin(a) * len * 0.15, R + Math.cos(a) * len * 0.15); g.lineTo(R + Math.sin(a) * len, R - Math.cos(a) * len); g.stroke();
    };
    const m = d.getMinutes() + sec / 60, h = (d.getHours() % 12) + m / 60;
    hand(h / 12, R * 0.5, 9, '#1b1b1f');
    hand(m / 60, R * 0.74, 6, '#1b1b1f');
    hand(sec / 60, R * 0.8, 2.5, '#c0262d');
    g.fillStyle = '#1b1b1f'; g.beginPath(); g.arc(R, R, 7, 0, Math.PI * 2); g.fill();
    this.tex.needsUpdate = true;
  }
  // Each frame in VR: on the body's left forearm when there is a body, else on the left controller.
  step(body, grip, eye) {
    if (!this.root) return;
    this.draw();
    const arm = body?.humanoid?.getNormalizedBoneNode('leftLowerArm');
    if (arm) {
      if (this.root.parent !== arm || this.on !== 'body') {
        arm.add(this.root); this.on = 'body';
        const hips = body.humanoid.getNormalizedBoneNode('hips');
        const hy = hips ? hips.getWorldPosition(new THREE.Vector3()).y - body.scene.getWorldPosition(new THREE.Vector3()).y : REF_HIPS;
        const k = THREE.MathUtils.clamp((hy > 0.4 ? hy : REF_HIPS) / REF_HIPS, 0.6, 1.6);
        const ws = arm.getWorldScale(new THREE.Vector3()).x || 1;
        this.root.position.set(...AT).multiplyScalar(k / ws);
        this.root.rotation.set(0, ROT_Y, 0);
        this.root.scale.setScalar(k / ws);
      }
      this.root.visible = true;
      return;
    }
    if (!grip) { this.root.visible = false; return; }
    if (this.root.parent !== grip || this.on !== 'hand') { grip.add(this.root); this.on = 'hand'; this.root.scale.setScalar(1); }
    // Behind the grip, along the forearm (+Z of the grip); the crown toward the hand (-Z); the face rolled about the
    // forearm toward your eyes.
    this.root.position.set(0, -0.01, 0.1);
    const toEye = grip.worldToLocal(eye.clone()).sub(this.root.position); toEye.z = 0;
    const roll = toEye.lengthSq() > 1e-6 ? Math.atan2(toEye.x, toEye.y) : 0;
    this.root.rotation.set(0, 0, 0);
    this.root.rotateY(Math.PI / 2);  // the watch's +X (crown) along the grip's -Z
    this.root.rotateX(roll);         // its +Y (face) about the forearm toward you
    this.root.visible = true;
  }
  hide() { if (this.root) this.root.visible = false; }
}
