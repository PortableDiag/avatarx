// The rooms' loader (#3910 9804: higher-detail sets). Besides plain glTF it reads:
// - KTX2/Basis textures (KHR_texture_basisu): small on the GPU; the transcoder is served by the page (/assets/basis/);
// - meshopt-compressed geometry (EXT_meshopt_compression);
// - lightmaps: a material's extras {"lightmap": <texture index>, "lightmap_intensity": n, "lightmap_texcoord": 1,
//   "lightmap_encoding": "srgb" | "linear"} (its second UV set and linear unless said);
// - LODs: MSFT_lod (a node's lower-detail nodes, switch distances from extras "lod_m" or 15 m, 40 m, ...), and
//   sibling nodes named <name>_LOD0, <name>_LOD1, ... (distances from LOD0's extras "lod_m", else 0, 15, 40, ...);
// - collision: nodes named collision_* (or under one) are never drawn; when a room has them, they alone are walked
//   on and collided with (set.js: solid).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

let ktx2 = null, gpu = null;
// How its textures' transcoding goes (a phone's log: the owner's sat 50 s past its room's download and died there,
// 2026-12-23): the GPU's formats it found, how many started, done, failed, and its workers' errors.
export const ktx2Stats = { formats: '', started: 0, done: 0, failed: 0, workerErrors: 0, last: '' };
/** The page's renderer, once: KTX2 picks the texture format its GPU takes. */
export function useRenderer(r) { gpu = r; }
const LOD_M = [0, 15, 40, 90, 200];

/** A GLTFLoader that reads KTX2 and meshopt (the renderer: for the GPU's texture formats). */
export function roomLoader(renderer = gpu) {
  const l = new GLTFLoader();
  if (renderer) {
    if (!ktx2) {
      ktx2 = new KTX2Loader().setTranscoderPath('/assets/basis/');
      try { ktx2.detectSupport(renderer); } catch { ktx2 = null; }
      // Its workers from the page's own worker file (its own CSP lets the transcoder's bindings run; the page's does
      // not), not from the blob it would make (a blob worker has the page's CSP).
      if (ktx2) {
        const c = ktx2.workerConfig || {};
        ktx2Stats.formats = Object.keys(c).filter((k) => c[k] === true).map((k) => k.replace('Supported', '')).join(' ') || 'none';
        const mk = ktx2._createTexture?.bind(ktx2);
        if (mk) ktx2._createTexture = (...a) => { ktx2Stats.started++; return mk(...a).then((t) => { ktx2Stats.done++; return t; }, (e) => { ktx2Stats.failed++; ktx2Stats.last = String(e?.message || e).slice(0, 80); throw e; }); };
        const init = ktx2.init.bind(ktx2);
        ktx2.init = () => init().then(() => {
          ktx2.workerPool.setWorkerCreator(() => {
            const w = new Worker('/assets/basis/ktx2-worker.js'), bin = ktx2.transcoderBinary.slice(0);
            w.addEventListener('error', (e) => { ktx2Stats.workerErrors++; ktx2Stats.last = String(e.message || 'worker error').slice(0, 80); });
            w.postMessage({ type: 'init', config: ktx2.workerConfig, transcoderBinary: bin }, [bin]);
            return w;
          });
        });
      }
    }
    if (ktx2) l.setKTX2Loader(ktx2);
  }
  l.setMeshoptDecoder(MeshoptDecoder);
  return l;
}

const nameOf = (o) => o.userData?.name ?? o.name ?? '';
const COLLIDER = /^collision([_ -]|\d|$)/i;

/** After loading: lightmaps, LODs and colliders. Returns what it did (for the page's notes and the tests). */
export async function prepRoom(gltf) {
  const room = gltf.scene, parser = gltf.parser, json = parser?.json || {}, did = { lightmaps: 0, lods: 0, colliders: 0 };
  // Lightmaps.
  const mats = new Set();
  room.traverse((o) => { if (o.isMesh) for (const m of [].concat(o.material)) mats.add(m); });
  for (const m of mats) {
    const i = m.userData?.lightmap;
    if (!Number.isInteger(i) || !parser) continue;
    try {
      const t = await parser.getDependency('texture', i);
      // Its UV set (lightmap_texcoord, 1 unless said) and its encoding (lightmap_encoding "srgb": read as sRGB, else
      // it shows too bright and flat; #3910 9807); a texture named only here is still loaded by its index.
      t.channel = Number.isInteger(m.userData.lightmap_texcoord) ? m.userData.lightmap_texcoord : 1; t.flipY = false;
      t.colorSpace = String(m.userData.lightmap_encoding || '').toLowerCase() === 'srgb' ? THREE.SRGBColorSpace : THREE.LinearSRGBColorSpace;
      m.lightMap = t; m.lightMapIntensity = Number(m.userData.lightmap_intensity ?? 1);
      m.needsUpdate = true; did.lightmaps++;
    } catch { /* a bad index: no lightmap */ }
  }
  // MSFT_lod.
  if (parser?.associations && (json.extensionsUsed || []).includes('MSFT_lod')) {
    const byNode = new Map();
    room.traverse((o) => { const a = parser.associations.get(o); if (a?.nodes !== undefined && !o.isLOD) byNode.set(a.nodes, o); });
    for (const [ni, o] of byNode) {
      const ext = json.nodes?.[ni]?.extensions?.MSFT_lod;
      if (!ext?.ids?.length || !o.parent) continue;
      const dist = json.nodes[ni].extras?.lod_m || LOD_M;
      const levels = [o];
      for (const id of ext.ids) { try { levels.push((await parser.getDependency('node', id)).clone()); } catch { break; } }
      did.lods += makeLod(o, levels, dist);
    }
  }
  // Named LODs.
  const groups = new Map();
  room.traverse((o) => { const m = /^(.*)_LOD(\d+)$/i.exec(nameOf(o)); if (m && o.parent) { const k = o.parent.uuid + '|' + m[1]; if (!groups.has(k)) groups.set(k, []); groups.get(k)[+m[2]] = o; } });
  for (const levels of groups.values()) {
    const ls = levels.filter(Boolean);
    if (ls.length < 2) continue;
    did.lods += makeLod(ls[0], ls, ls[0].userData?.lod_m || LOD_M);
  }
  // Colliders: never drawn (not visible), still met by rays: set.js and the ground check take them by their flag.
  // (One double-sided copy of each material the colliders share, not one per mesh: the Proving Ground's 4000 collider
  // meshes made 4000 copies of a few materials, and with its destructibles its page ran out of memory loading on his
  // VR PC, 2026-12-23.)
  const twoSided = new Map(), both = (m) => { let c = twoSided.get(m); if (!c) { c = m.clone(); c.side = THREE.DoubleSide; twoSided.set(m, c); } return c; };
  room.traverse((o) => {
    for (let q = o; q; q = q.parent) if (COLLIDER.test(nameOf(q))) {
      // Met from either side: a collider is never drawn, and the Proving Ground's terrain faces down (a ray from above
      // went through it: no ground, vehicles fell through, the owner 2026-12-21).
      if (o.isMesh) { o.userData.collider = true; did.colliders++; o.material = [].concat(o.material).map(both); if (o.material.length === 1) o.material = o.material[0]; }
      o.visible = false;
      break;
    }
  });
  room.userData.colliders = did.colliders > 0;
  room.userData.prep = did;
  return did;
}

// A room's textures lighter (the owner, 2026-12-23: "fps crashes on mobile"; the Proving Ground held 115 MB of its
// GPU-compressed textures in the page's memory as well as on the GPU, its phone tab killed a minute in): on a phone
// its top mip levels go until it is no bigger than maxDim (each a quarter of its memory), and once on the GPU its
// copy in the page goes (a room's textures are never sent again: a lost context reloads the page).
export function lightTextures(root, maxDim = 0) {
  const seen = new Set(), did = { textures: 0, dropped: 0, freedMB: 0 };
  root.traverse((o) => {
    for (const m of [].concat(o.material || [])) for (const t of Object.values(m)) {
      if (!t?.isTexture || seen.has(t)) continue;
      seen.add(t); did.textures++;
      if (!t.isCompressedTexture || !Array.isArray(t.mipmaps) || !t.mipmaps.length || t.isCompressedArrayTexture) continue;
      if (maxDim) {
        while (t.mipmaps.length > 1 && Math.max(t.mipmaps[0].width, t.mipmaps[0].height) > maxDim) { t.mipmaps.shift(); did.dropped++; }
        t.image = { ...t.image, width: t.mipmaps[0].width, height: t.mipmaps[0].height };
      }
      const prev = t.onUpdate;
      t.onUpdate = function (tex) {
        prev?.call(this, tex);
        for (const mm of this.mipmaps || []) { did.freedMB += (mm.data?.byteLength || 0) / 1e6; mm.data = null; }
        this.userData.freed = true;
      };
    }
  });
  return did;
}

// Levels in place of the first: a THREE.LOD where it was, the levels at its own place each.
function makeLod(first, levels, dist) {
  const parent = first.parent, lod = new THREE.LOD();
  lod.name = nameOf(first).replace(/_LOD0$/i, '');
  lod.position.copy(first.position); lod.quaternion.copy(first.quaternion); lod.scale.copy(first.scale);
  parent.add(lod);
  lod.updateMatrix();
  const inv = lod.matrix.clone().invert();
  levels.forEach((o, i) => {
    // Each level where it was authored, relative to the first (a named level sits in the same parent; an MSFT_lod one
    // is the node itself, placed as the first).
    const same = o.parent === parent;
    if (o.parent) o.parent.remove(o);
    if (same) { o.updateMatrix(); o.matrix.premultiply(inv).decompose(o.position, o.quaternion, o.scale); } else { o.position.set(0, 0, 0); o.quaternion.identity(); o.scale.set(1, 1, 1); }
    lod.addLevel(o, Number(dist[i] ?? LOD_M[i] ?? i * 50));
  });
  return 1;
}
