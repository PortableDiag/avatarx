// The Nebula background (the owner, 2026-12-16: "does not look like a real nebula. Needs to be completely redone"):
// a sky of glowing gas (hydrogen red-magenta, oxygen teal) in folds and filaments, dark dust lanes across it, a bright
// core, and stars of every size and colour, thickest along a band like the galaxy's. Drawn once into a cube texture,
// so it costs nothing per frame in the headset.
import * as THREE from 'three';

const VERT = `varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const FRAG = `
precision highp float;
varying vec3 vDir;
float h13(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 h33(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
float noise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h13(i), h13(i + vec3(1,0,0)), f.x), mix(h13(i + vec3(0,1,0)), h13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h13(i + vec3(0,0,1)), h13(i + vec3(1,0,1)), f.x), mix(h13(i + vec3(0,1,1)), h13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 7; i++) { s += a * noise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; } return s; }
// Filaments: the folds where a warped field crosses its middle.
float ridged(vec3 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 6; i++) { s += a * (1.0 - abs(noise(p) * 2.0 - 1.0)); p = p * 2.1 + vec3(5.2, 1.3, 7.7); a *= 0.5; } return s; }
// One layer of stars: a point in some cells of a grid on the sphere's direction, sized by how far into it the pixel is.
vec3 stars(vec3 d, float scale, float density, float size) {
  vec3 p = d * scale, c = floor(p), o = h33(c);
  if (o.x > density) return vec3(0.0);
  vec3 at = c + 0.15 + 0.7 * h33(c + 17.0);
  float r = length(p - at) / size;
  float b = exp(-r * r * 3.0) * (0.35 + 1.65 * pow(o.y, 3.0));
  float t = o.z;   // colour: blue-white through white to orange
  vec3 col = t < 0.33 ? vec3(0.7, 0.8, 1.0) : t < 0.8 ? vec3(1.0, 0.97, 0.92) : vec3(1.0, 0.78, 0.55);
  return col * b;
}
void main() {
  vec3 d = normalize(vDir);
  // The band the gas and the stars gather on, tilted across the sky.
  vec3 n = normalize(vec3(0.25, 0.92, 0.3));
  float band = exp(-pow(dot(d, n) / 0.42, 2.0));
  // Domain-warped gas.
  vec3 q = d * 2.2;
  vec3 w = vec3(fbm(q + 3.1), fbm(q + vec3(8.3, 1.7, 4.4)), fbm(q + vec3(2.2, 6.6, 9.9)));
  float gas = fbm(q * 1.4 + w * 2.6);
  float fil = ridged(q * 2.3 + w * 3.2);
  // The bright core, off to one side of the band.
  vec3 coreDir = normalize(vec3(0.55, 0.12, -0.83));
  float core = pow(max(dot(d, coreDir), 0.0), 9.0);
  float dens = pow(smoothstep(0.5, 0.92, gas), 1.6) * (0.08 + 1.1 * band) + 0.8 * core * smoothstep(0.35, 0.8, gas);
  float fils = pow(smoothstep(0.55, 1.0, fil), 3.0) * band * dens * 2.2;
  // Emission: hydrogen (deep red to magenta) in the thick of it, oxygen (teal) toward the hot middle.
  float oxy = smoothstep(0.45, 0.95, fbm(q * 1.9 + w * 1.5 + 11.0)) * (0.4 + 1.4 * core);
  vec3 ha = mix(vec3(0.6, 0.03, 0.12), vec3(0.9, 0.12, 0.42), smoothstep(0.4, 0.9, gas));
  vec3 o3 = vec3(0.10, 0.55, 0.62);
  vec3 emit = (ha * dens + o3 * oxy * dens * 1.2 + vec3(1.0, 0.5, 0.62) * fils) * 0.7;
  emit += vec3(1.0, 0.7, 0.62) * pow(core, 3.0) * 0.6;   // its glow
  // Reflection haze: faint blue where it is thin.
  emit += vec3(0.02, 0.035, 0.09) * smoothstep(0.35, 0.7, gas) * band;
  // Dust lanes: dark, sharp-edged, across the brightest parts.
  float dust = smoothstep(0.5, 0.66, fbm(q * 2.6 + w * 4.0 + 23.0)) * (0.4 + 0.6 * band);
  emit *= 1.0 - 0.92 * dust;
  // Stars: many faint, fewer bright; thicker in the band and dimmed behind the dust.
  vec3 st = stars(d, 420.0, 0.22 + 0.25 * band, 0.16) * 0.45 + stars(d, 190.0, 0.28 + 0.4 * band, 0.13) + stars(d, 70.0, 0.12 + 0.2 * band, 0.07) * 1.6;
  st += vec3(0.9, 0.92, 1.0) * pow(noise(d * 900.0), 18.0) * band * 0.8;   // the unresolved milk of the band
  float bright = 0.0; vec3 bc = floor(d * 14.0), bo = h33(bc);
  if (bo.x < 0.18) { vec3 at = bc + 0.2 + 0.6 * h33(bc + 5.0); float r = length(d * 14.0 - at); bright = exp(-r * r * 900.0) * 2.5 + exp(-r * 22.0) * 0.18; }
  st += vec3(0.95, 0.95, 1.0) * bright;
  vec3 col = vec3(0.0006, 0.0008, 0.002) + emit + st * (1.0 - 0.8 * dust);
  // Tone: a soft shoulder.
  col = col / (1.0 + col * 0.4);
  gl_FragColor = vec4(col, 1.0);   // linear: the texture is read as linear
}`;

let made = null;
// The cube texture, made once per page (size per face: 1024, 512 on a weak device), in half floats: the dark sky
// banded in 8 bits.
export function nebulaSky(renderer, size = 1024) {
  if (made) return made;
  const rt = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 64, 32), new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, side: THREE.BackSide, depthWrite: false })));
  const cam = new THREE.CubeCamera(0.1, 100, rt);
  const xr = renderer.xr.enabled; renderer.xr.enabled = false;
  cam.update(renderer, scene);
  renderer.xr.enabled = xr;
  scene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
  made = rt.texture;
  return made;
}
