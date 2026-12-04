// A bare VR check (/vr-check): LANAgent's working recipe on this page's three.js, a cube and a floor, nothing else.
// Each test counts the frames the headset asks for (the browser's own, and three's), shows the result and logs it.
import * as THREE from 'three';

const out = document.getElementById('out');
const say = (t) => { out.textContent += t + '\n'; };
const note = (kind, n) => navigator.sendBeacon?.('/api/client-log', new Blob([JSON.stringify({ kind, note: String(n).slice(0, 200) })], { type: 'application/json' }));

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight * 0.6);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.xr.enabled = true;
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b1020);
const camera = new THREE.PerspectiveCamera(70, innerWidth / (innerHeight * 0.6), 0.05, 50);
camera.position.set(0, 1.6, 2);
scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 2));
const cube = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.4, 0.4), new THREE.MeshStandardMaterial({ color: 0x22d3ee }));
cube.position.set(0, 1.4, -1);
scene.add(cube, new THREE.GridHelper(10, 20, 0x22d3ee, 0x334455));
let threeFrames = 0;
renderer.setAnimationLoop(() => {
  if (renderer.xr.isPresenting) threeFrames++;
  cube.rotation.y += 0.02;
  renderer.render(scene, camera);
});

const gpu = (() => { try { const gl = renderer.getContext(), x = gl.getExtension('WEBGL_debug_renderer_info'); return x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : '?'; } catch { return '?'; } })();
say(`Browser: ${navigator.userAgent}`);
say(`Graphics: ${gpu}`);
say(`Secure page: ${isSecureContext}. WebXR: ${!!navigator.xr}. Projection layers offered: ${typeof XRWebGLBinding !== 'undefined' && 'createProjectionLayer' in XRWebGLBinding.prototype}`);
navigator.xr?.isSessionSupported('immersive-vr').then((y) => say(`Headset seen: ${y}`));

// plain: three decides (a projection layer where the browser offers one); webgl-layer: the older XRWebGLLayer.
async function test(kind) {
  const t0 = performance.now();
  let raw = 0, hidden = null;
  threeFrames = 0;
  try {
    const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'] });
    const vis = [session.visibilityState];
    session.addEventListener('visibilitychange', () => vis.push(session.visibilityState));
    if (kind === 'webgl-layer' && typeof XRWebGLBinding !== 'undefined') {
      hidden = Object.getOwnPropertyDescriptor(XRWebGLBinding.prototype, 'createProjectionLayer');
      delete XRWebGLBinding.prototype.createProjectionLayer;
    }
    await renderer.xr.setSession(session);
    if (hidden) Object.defineProperty(XRWebGLBinding.prototype, 'createProjectionLayer', hidden);
    const layer = session.renderState.layers?.length ? 'projection layer' : session.renderState.baseLayer ? 'XRWebGLLayer' : 'none';
    const count = () => { raw++; if (renderer.xr.getSession() === session) session.requestAnimationFrame(count); };
    session.requestAnimationFrame(count);
    say(`[${kind}] started in ${Math.round(performance.now() - t0)} ms (${layer}). Look in the headset: a turning cube. Ends by itself in 8 s.`);
    await new Promise((r) => setTimeout(r, 8000));
    const res = `[${kind}] ${layer}: browser frames ${raw}, three frames ${threeFrames}, headset said ${vis.join(' > ')}`;
    say(res + (raw > 0 ? '  WORKS' : '  NO FRAMES'));
    note('vrcheck', res);
    await session.end().catch(() => {});
  } catch (e) {
    if (hidden) Object.defineProperty(XRWebGLBinding.prototype, 'createProjectionLayer', hidden);
    say(`[${kind}] failed: ${e.name}: ${e.message}`);
    note('vrcheck', `[${kind}] failed: ${e.name}: ${e.message}`);
  }
}
document.getElementById('a').onclick = () => test('plain');
document.getElementById('b').onclick = () => test('webgl-layer');
