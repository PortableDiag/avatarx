// A patch the agent chooses, on what it wears (#4784 806, the owner: "the patch on your helmet can be any design ...
// that the agent wants. Something that can be controlled by the agent"). A worn thing's hook-and-loop panels (nodes
// named loop*, patch*: the ACH helmet's loop_back and loop_top) each carry the picture the agent set, fitted inside
// the panel with its shape kept, standing a hair off it on its outward side.
import * as THREE from 'three';

const PANEL = /^(loop|patch)([_\-.\s]|$)/i;

export class Patches {
  constructor() { this.tex = null; this.id = ''; this.made = new Set(); }

  // The picture (an <img>, loaded) under its id; null takes the patches off.
  set(id, img) {
    if (id === this.id) return;
    this.id = id || '';
    for (const m of this.made) { m.removeFromParent(); m.geometry.dispose(); m.material.dispose(); }
    this.made.clear();
    if (this.tex) { this.tex.dispose(); this.tex = null; }
    if (id && img) { this.tex = new THREE.Texture(img); this.tex.colorSpace = THREE.SRGBColorSpace; this.tex.anisotropy = 4; this.tex.needsUpdate = true; this.aspect = (img.naturalWidth || img.width || 1) / (img.naturalHeight || img.height || 1); }
  }

  // Every panel under root (a worn prop's model) gets one, once. How many it has now.
  dress(root) {
    if (!this.tex || !root) return 0;
    let n = 0;
    root.traverse((o) => {
      if (!o.isMesh || !PANEL.test(o.name || '') || o.userData.patch) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const b = o.geometry.boundingBox, size = b.getSize(new THREE.Vector3()), mid = b.getCenter(new THREE.Vector3());
      // The panel's face: its thinnest side is its depth; outward is away from the middle of the thing it is on.
      const ax = ['x', 'y', 'z'].sort((p, q) => size[p] - size[q]), depth = ax[0];
      root.updateMatrixWorld(true);
      const whole = new THREE.Box3().setFromObject(root).getCenter(new THREE.Vector3()), here = o.localToWorld(mid.clone());
      const out = new THREE.Vector3(); out[depth] = 1;
      const outW = out.clone().transformDirection(o.matrixWorld);
      if (outW.dot(here.clone().sub(whole)) < 0) out.negate();
      // Upright: the panel's own up is the side nearer the world's up (a patch on the back reads the right way up).
      const [u, v] = [ax[1], ax[2]].map((k) => { const d = new THREE.Vector3(); d[k] = 1; return d; });
      const upness = (d) => Math.abs(d.clone().transformDirection(o.matrixWorld).y);
      let up = upness(u) >= upness(v) ? u : v; const across = up === u ? v : u;
      if (up.clone().transformDirection(o.matrixWorld).y < 0) up = up.clone().negate();
      const wide = size[['x', 'y', 'z'].find((k) => across[k])], tall = size[['x', 'y', 'z'].find((k) => Math.abs(up[k]))];
      let w = wide * 0.94, h = w / this.aspect;
      if (h > tall * 0.94) { h = tall * 0.94; w = h * this.aspect; }
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, side: THREE.FrontSide, polygonOffset: true, polygonOffsetFactor: -2, toneMapped: false }));
      const right = new THREE.Vector3().crossVectors(up, out).normalize();
      m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(right, up.clone().normalize(), out.clone().normalize()));
      m.position.copy(mid).addScaledVector(out, size[depth] / 2 + 0.0012);
      m.name = 'avatarx-patch'; m.raycast = () => {}; m.userData.notBody = true;
      o.add(m); o.userData.patch = m; this.made.add(m);
      m.addEventListener('removed', () => { if (o.userData.patch === m) o.userData.patch = null; });
    });
    for (const m of this.made) if (m.parent) n++;
    return n;
  }
}
