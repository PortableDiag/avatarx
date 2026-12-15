// A flashlight on a baked room (the owner, 2026-12-13: it "doesn't actually work to illuminate dark places"). The
// store's rooms are unlit (KHR_materials_unlit: their light is baked into the colours), and an unlit material ignores
// every scene light, so a SpotLight only lit bodies and props. Each unlit room material gets a cheap term of its own:
// the surface's colour (its picture and vertex colour, the bake's darkness taken out to its hue) times the beam,
// a cone from the torch with a soft edge, falling off over about 12 m. It does not stop at walls; the beam is short.
import * as THREE from 'three';

export const torch = {
  pos: { value: new THREE.Vector3() },
  dir: { value: new THREE.Vector3(0, 0, -1) },
  cos: { value: Math.cos(0.38) },
  color: { value: new THREE.Color(0xfff1d0) },
  on: { value: 0 },
  seen: 0,   // when the torch was last drawn (performance.now()): one put away or dropped goes dark
  lit: false,
};

const VERT_PARS = 'varying vec3 vTorchW;\n';
const VERT = `
  { vec4 tw = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    tw = instanceMatrix * tw;
  #endif
  #ifdef USE_BATCHING
    tw = batchingMatrix * tw;
  #endif
    vTorchW = ( modelMatrix * tw ).xyz; }
`;
const FRAG_PARS = 'varying vec3 vTorchW;\nuniform vec3 torchPos;\nuniform vec3 torchDir;\nuniform float torchCos;\nuniform vec3 torchColor;\nuniform float torchOn;\n';
const FRAG = `
  if ( torchOn > 0.0 ) {
    vec3 tl = vTorchW - torchPos; float td = length( tl );
    float tc = dot( tl / max( td, 1e-4 ), torchDir );
    float cone = smoothstep( torchCos, mix( torchCos, 1.0, 0.45 ), tc );
    float fall = torchOn * 2.2 / ( 1.0 + 0.09 * td * td ) * ( 1.0 - smoothstep( 9.0, 14.0, td ) );
    vec3 alb = diffuse;
  #ifdef USE_MAP
    alb *= texture2D( map, vMapUv ).rgb;
  #endif
  #if defined( USE_COLOR ) || defined( USE_COLOR_ALPHA )
    alb *= vColor.rgb;
  #endif
    // The bake's darkness taken out (a black corner is a dark surface in the dark, not a black one): its hue at a
    // middling brightness, so the beam shows what is there.
    alb = alb / max( max( alb.r, max( alb.g, alb.b ) ), 0.04 ) * 0.55;
    outgoingLight += alb * torchColor * cone * fall;
  }
`;

/** Each unlit material under root takes the torch's beam (once; a material shared across meshes is patched once). */
export function litByTorch(root) {
  root.traverse((o) => {
    if (!o.isMesh || o.userData.sky || o.userData.beam) return;
    for (const m of [].concat(o.material || [])) {
      if (!m?.isMeshBasicMaterial || m.userData.torch) continue;
      m.userData.torch = true;
      const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey?.bind(m);
      m.onBeforeCompile = (sh, r) => {
        prev?.call(m, sh, r);
        Object.assign(sh.uniforms, { torchPos: torch.pos, torchDir: torch.dir, torchCos: torch.cos, torchColor: torch.color, torchOn: torch.on });
        sh.vertexShader = sh.vertexShader.replace('void main() {', VERT_PARS + 'void main() {').replace('#include <project_vertex>', '#include <project_vertex>' + VERT);
        sh.fragmentShader = sh.fragmentShader.replace('void main() {', FRAG_PARS + 'void main() {').replace('#include <opaque_fragment>', FRAG + '#include <opaque_fragment>');
      };
      m.customProgramCacheKey = () => `torch|${prevKey ? prevKey() : ''}`;
      m.needsUpdate = true;
    }
  });
}

/** Each frame: on while a lit torch was drawn in the last 0.25 s. */
export function torchTick(now = performance.now()) {
  torch.on.value = torch.lit && now - torch.seen < 250 ? 1 : 0;
}
