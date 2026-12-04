// A soft dark patch on the floor under a body, so it stands on the ground instead of floating over it: a set with a
// bright, speckled or mirrored floor (sky reflected in a lake) gave the feet nothing to stand on (2026-12-03).
import * as THREE from 'three';

let tex = null;
function texture() {
  if (tex) return tex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(0,0,0,0.55)');
  r.addColorStop(0.5, 'rgba(0,0,0,0.3)');
  r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  tex = new THREE.CanvasTexture(c);
  return tex;
}

export function makeShadow() {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(0.8, 0.8), new THREE.MeshBasicMaterial({ map: texture(), transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;
  m.renderOrder = 1;
  m.userData.shadow = true;
  return m;
}

// Under the body's hips, on its floor (the body's own y), as wide as the body is scaled.
const hips = new THREE.Vector3();
export function placeShadow(sh, vrm, show = true) {
  const h = vrm?.humanoid?.getNormalizedBoneNode('hips');
  sh.visible = !!(show && h && vrm.scene.visible);
  if (!sh.visible) return;
  h.getWorldPosition(hips);
  sh.position.set(hips.x, vrm.scene.position.y + 0.004, hips.z);
  sh.scale.setScalar(vrm.scene.scale.x);
}
