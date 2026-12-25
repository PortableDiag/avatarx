// Fire and smoke that look like fire and smoke (the owner, 2026-12-21: "try to use realistic fire/explosions/flames,
// the yellow and orange spheres are not passable anymore"). Each puff is a quad turned to the eye, drawn by a shader:
// a moving noise field, rising, with a ragged edge, coloured along a heat ramp: white-yellow at its hottest, orange,
// deep red, then soot. Its heat falls as it lives, so a fireball burns out into the smoke it leaves. No textures:
// nothing to fetch and nothing that tiles.
import * as THREE from 'three';

// (The page draws with a logarithmic depth buffer: these write depth the same way, or the ground in front hid all of a
// fire but what stood against the sky.)
const VERT = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float uRot;
varying vec2 vUv;
void main() {
  vUv = uv;
  float s = length(modelMatrix[0].xyz);
  vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  float c = cos(uRot), n = sin(uRot);
  vec2 p = vec2(c * position.x - n * position.y, n * position.x + c * position.y);
  mv.xy += p * s * 2.0;
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`;

const FRAG = /* glsl */ `
#include <logdepthbuf_pars_fragment>
uniform float uTime, uSeed, uHeat, uAlpha, uRise, uSoft;
uniform vec3 uSmoke;
varying vec2 vUv;
float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float noise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float v = 0.0, a = 0.5; for (int i = 0; i < OCT; i++) { v += a * noise(p); p = p * 2.03 + 1.7; a *= 0.5; } return v; }
void main() {
  #include <logdepthbuf_fragment>
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 0.97) discard;   // the quad's corners: out before any noise is worked out
  vec3 q = vec3(p * 1.7, uSeed) + vec3(0.0, -uTime * uRise, uTime * 0.4);
  float n = fbm(q * 1.9);
  float edge = 1.0 - smoothstep(0.25, 1.0, r + (n - 0.5) * uSoft);
  float d = edge * smoothstep(0.05, 0.35, n) * (1.0 - smoothstep(0.72, 0.97, r));   // nothing at the quad's sides
  if (d < 0.01) discard;
  float h = clamp(uHeat * (0.45 + n) * (1.25 - r * 0.8), 0.0, 1.7);
  vec3 c;
  if (h > 1.0) c = mix(vec3(1.0, 0.74, 0.3), vec3(1.0, 0.97, 0.85), h - 1.0);
  else if (h > 0.55) c = mix(vec3(0.98, 0.36, 0.06), vec3(1.0, 0.74, 0.3), (h - 0.55) / 0.45);
  else if (h > 0.22) c = mix(vec3(0.42, 0.07, 0.02), vec3(0.98, 0.36, 0.06), (h - 0.22) / 0.33);
  else c = mix(uSmoke * (0.55 + n * 0.8), vec3(0.42, 0.07, 0.02), smoothstep(0.12, 0.22, h));
  float bright = 0.8 + smoothstep(0.3, 1.2, h) * 2.4;
  float a = d * uAlpha * (h > 0.22 ? 1.0 : 0.82);
  // Premultiplied: fire adds its light to what is behind it (it glows, it does not paint over), smoke covers it.
  float fire = smoothstep(0.2, 0.6, h);
  vec3 lit = 1.0 - exp(-c * bright * 1.15);   // a soft clip: white-hot, never green where red runs out first
  gl_FragColor = vec4(lit * a, a * mix(1.0, 0.25, fire));
}`;

export class Flames {
  constructor() {
    this.geo = new THREE.PlaneGeometry(1, 1);
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1.6);
    this.base = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, toneMapped: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, premultipliedAlpha: true,
      uniforms: { uTime: { value: 0 }, uSeed: { value: 0 }, uHeat: { value: 1 }, uAlpha: { value: 1 }, uRise: { value: 0.8 }, uSoft: { value: 0.9 }, uRot: { value: 0 }, uSmoke: { value: new THREE.Color(0x3a3734) } },
    });
    // Smoke is soft: three layers of noise are enough for it, and it is most of what fills the view.
    this.soot = this.base.clone(); this.soot.defines = { OCT: 3 }; this.base.defines = { OCT: 4 };
    this.made = 0;
  }

  // One puff, r metres across its middle. heat: 1.5 a fireball's core, 1 a flame, 0.1 smoke. smoke: its soot colour.
  puff({ r = 0.3, heat = 1, alpha = 1, rise = 0.8, smoke = 0x3a3734, soft = 0.9 } = {}) {
    const m = new THREE.Mesh(this.geo, (heat < 0.3 ? this.soot : this.base).clone());
    const u = m.material.uniforms;
    u.uSeed.value = Math.random() * 50; u.uHeat.value = heat; u.uAlpha.value = alpha; u.uRise.value = rise; u.uSoft.value = soft;
    u.uRot.value = Math.random() * Math.PI * 2; u.uSmoke.value = new THREE.Color(smoke);
    m.scale.setScalar(r); m.userData.fx = true; m.userData.flame = { heat, alpha };
    this.made++;
    return m;
  }

  // Each frame: its time on, its heat down by cool over its life k (0..1), its alpha out by the end.
  static tick(m, dt, k, cool = 1, fadeIn = 0.08) {
    const u = m.material?.uniforms, f = m.userData.flame;
    if (!u || !f) return;
    u.uTime.value += dt;
    u.uHeat.value = f.heat * Math.max(0, 1 - k * cool);
    const a = Math.min(1, k / Math.max(1e-3, fadeIn)) * (1 - k) ** 1.3;
    u.uAlpha.value = f.alpha * a;
  }
}
