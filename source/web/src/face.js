import * as THREE from 'three';

// A small picture of the agent's face for the panel beside its words (#4784 738), drawn from the body it is showing
// now, so every avatar has one (a store body, a made one, one brought in). Once per body; a canvas, null if it has no head.
export function faceShot(renderer, scene, vrm, size = 128, layers = 1) {
  const head = vrm?.humanoid?.getNormalizedBoneNode('head');
  if (!head) return null;
  vrm.scene.updateMatrixWorld(true);
  const T = THREE.Vector3, h = head.getWorldPosition(new T()), s = vrm.scene.getWorldScale(new T()).y || 1;
  const fwd = new T(0, 0, 1).applyQuaternion(vrm.scene.getWorldQuaternion(new THREE.Quaternion())).setY(0).normalize();
  const at = h.clone().add(new T(0, 0.06 * s, 0));
  const cam = new THREE.PerspectiveCamera(30, 1, 0.05 * s, 20 * s);
  cam.position.copy(at).addScaledVector(fwd, 0.62 * s).add(new T(0, 0.02 * s, 0));
  cam.lookAt(at); cam.layers.mask = layers;
  const rt = new THREE.WebGLRenderTarget(size, size, { samples: 4 });
  const xr = renderer.xr.enabled, was = renderer.getRenderTarget();
  renderer.xr.enabled = false;
  // Only its body (and the lights) drawn: a target of its own has every material in it built a second shader (three
  // builds them for linear colour there), so with the room behind it each enemy's and each prop's were built again.
  let top = vrm.scene; while (top.parent && top.parent !== scene) top = top.parent;
  const hid = [];
  for (const o of scene.children) if (o !== top && !o.isLight && o.visible) { o.visible = false; hid.push(o); }
  // (Inside its group, the room's things beside it too: each child off the way down to the body is hidden.)
  const keep = [];
  for (let o = vrm.scene; o && o !== top; o = o.parent) for (const c of o.parent?.children || []) if (c !== o && c.visible && !c.isLight) { c.visible = false; keep.push(c); }
  try { renderer.setRenderTarget(rt); renderer.clear(); renderer.render(scene, cam); }
  finally { renderer.setRenderTarget(was); renderer.xr.enabled = xr; for (const o of hid) o.visible = true; for (const o of keep) o.visible = true; }
  const px = new Uint8Array(size * size * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, size, size, px);
  rt.dispose();
  // A render target holds linear colour: made sRGB here, and the rows turned the right way up.
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) { const c = i / 255; lut[i] = Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)); }
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const g = cv.getContext('2d'), img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const a = ((size - 1 - y) * size + x) * 4, b = (y * size + x) * 4;
    img.data[b] = lut[px[a]]; img.data[b + 1] = lut[px[a + 1]]; img.data[b + 2] = lut[px[a + 2]]; img.data[b + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return cv;
}
