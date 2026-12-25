// Props: small glTF models (a phone, a mug, a chair) that a clip holds or stands beside. Each comes with
// placements per clip (store.rs parse_attach): a VRM humanoid bone, in VRM 1.0's normalized bone space
// (+Y up, +Z the model's forward), or "floor", in the avatar's own space; position in metres, rotation
// in degrees (XYZ), the .glb's origin at its grip or contact point. A prop shows only while a clip it
// names plays. No props, or one that fails to load, and every clip plays exactly as before.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { Spring, Breakable } from './propphys.js';
import { partClip, showParts } from './parts.js';

const DEG = Math.PI / 180;
// A copy of a loaded model for one holder. A skinned one (the backpack flamethrower's hose) is copied with its
// skeleton, so its mesh follows the copy's joints and not the cached original's.
function copyOf(root) {
  let skinned = false;
  root.traverse((o) => { if (o.isSkinnedMesh) skinned = true; });
  return skinned ? cloneSkinned(root) : root.clone(true);
}
const FLIP_Q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);
const cache = new Map();  // "name@rev" -> Promise<{root, animations}>
// A store gun's installed parts and skin (store 0.99), by prop name: put on the model once, as it loads, so every copy
// of it (the agent's hand, yours in VR) shows them. A new part or skin changes the prop's rev, so it loads again.
const looks = new Map();

// A sight's glass made clear (the owner, 2026-12-24: "the red dot sight should be transparent glass, it's got a glare
// so you can't see through it"): the store's red dots name it MAT_OpticGlass and leave it opaque, metal by glTF's
// default, a grey plate. A faint tint, no mirror, not hiding what is behind it; its reticle (emissive) stays as it is.
const GLASS = /optic.?glass|lens/i;   // (a sight's own: a vehicle's windows are left as they are)
export function clearGlass(root) {
  let n = 0;
  root.traverse((o) => {
    if (!o.isMesh) return;
    const lensNode = /^lens$/i.test(o.name) || /^lens$/i.test(o.parent?.name || '');
    const fix = (m) => {
      if (!m || !(GLASS.test(m.name || '') || (lensNode && !m.emissiveMap && !(m.emissive?.getHex?.() > 0)))) return m;
      if (m.transparent && m.opacity <= 0.35) return m;   // its own clear glass, left as made
      const c = m.clone();
      c.transparent = true; c.opacity = 0.1; c.depthWrite = false;
      if ('metalness' in c) { c.metalness = 0; c.roughness = 0.05; }
      if (c.color) c.color.setRGB(0.75, 0.95, 0.85);
      if ('envMapIntensity' in c) c.envMapIntensity = 0.2;
      n++; return c;
    };
    o.material = Array.isArray(o.material) ? o.material.map(fix) : fix(o.material);
  });
  return n;
}

let warmModel = null;
export function setModelWarm(f) { warmModel = f; }
export function loadModel(name, rev, file = null) {
  const key = `${name}~${file || ''}@${rev}`;
  const q = file ? `?file=${encodeURIComponent(file)}` : '';
  if (!cache.has(key)) {
    cache.set(key, fetch(`/api/props/${encodeURIComponent(name)}/file${q}`).then(async (r) => {
      if (!r.ok) throw new Error(`the server answered ${r.status}`);
      const g = await new GLTFLoader().parseAsync(await r.arrayBuffer(), '');
      const root = g.scene || g.scenes?.[0];
      if (!root) throw new Error('no scene in the model');
      root.traverse((o) => { o.frustumCulled = false; });
      clearGlass(root);
      root.userData.prop = name;  // which prop a clone of it is (an item's sounds, items.js)
      if (!file && looks.has(name)) await dress(name, root, looks.get(name)).catch((e) => console.warn(`${name}: its parts or skin: ${e.message}`));
      // Its textures and shaders made before anyone draws it (the owner, 2026-12-25: the page froze 2-3 s each time a
      // pistol went into his hand in VR, its first frame building them).
      if (warmModel) await warmModel(root).catch(() => {});
      return { root, animations: g.animations || [] };
    }).catch((err) => { cache.delete(key); throw err; }));
  }
  return cache.get(key);
}

// A model for a picture only (a menu's thumbnail): the loaded one when it is already in use, else read for this once
// and not kept (its root has userData.loose: the caller frees it after drawing). Kept, the thumbnails held every model
// of the library (300 MB on a phone after the rest went lazy, the owner's, 2026-12-24).
export function modelForPicture(name, rev) {
  const kept = cache.get(`${name}~@${rev}`);
  if (kept) return kept.then((m) => m.root.clone(true));
  return fetch(`/api/props/${encodeURIComponent(name)}/file`).then(async (r) => {
    if (!r.ok) throw new Error(`the server answered ${r.status}`);
    const g = await new GLTFLoader().parseAsync(await r.arrayBuffer(), '');
    const root = g.scene || g.scenes?.[0];
    if (!root) throw new Error('no scene in the model');
    clearGlass(root);
    if (looks.has(name)) await dress(name, root, looks.get(name)).catch(() => {});
    root.userData.loose = true;
    return root;
  });
}
export function freeModel(root) {
  root.traverse((o) => {
    o.geometry?.dispose?.();
    for (const m of Array.isArray(o.material) ? o.material : o.material ? [o.material] : []) {
      for (const v of Object.values(m)) if (v?.isTexture) v.dispose();
      m.dispose?.();
    }
  });
}

// A store item's effect or accessory model (Weapons v2), by its sha256 name: the page's copy.
const fxCache = new Map();
function loadFx(name, file) {
  const key = `${name}~${file}`;
  if (!fxCache.has(key)) {
    fxCache.set(key, fetch(`/api/props/${encodeURIComponent(name)}/fx?file=${encodeURIComponent(file)}`).then(async (r) => {
      if (!r.ok) throw new Error(`the server answered ${r.status}`);
      const g = await new GLTFLoader().parseAsync(await r.arrayBuffer(), '');
      const root = g.scene || g.scenes?.[0];
      if (!root) throw new Error('no scene in the model');
      clearGlass(root);
      // Each mesh's glTF mesh and primitive: a fitted weapon's mesh region (its loaded magazine) names them.
      const assoc = g.parser?.associations;
      root.traverse((o) => {
        o.frustumCulled = false;
        const a = o.isMesh ? assoc?.get(o) : null;
        if (a && a.meshes !== undefined) { o.userData.gltfMesh = a.meshes; o.userData.gltfPrim = a.primitives ?? 0; }
      });
      return root;
    }).catch((err) => { fxCache.delete(key); throw err; }));
  }
  return fxCache.get(key);
}

// Each installed part's model at the gun's mount node, its own origin there (the part's author puts the mount at its
// origin, BnB #3910 8613); the skin's textures on the gun's materials of those names. A file not here yet is left out.
const ROLES = {
  base_color: (m, t) => { t.colorSpace = THREE.SRGBColorSpace; m.map = t; m.color?.set(0xffffff); },
  normal: (m, t) => { m.normalMap = t; },
  metallic_roughness: (m, t) => { m.metalnessMap = t; m.roughnessMap = t; m.metalness = 1; m.roughness = 1; },
  emissive: (m, t) => { t.colorSpace = THREE.SRGBColorSpace; m.emissiveMap = t; m.emissive?.set(0xffffff); },
  occlusion: (m, t) => { m.aoMap = t; },
};
// A socket with no node (store weapon mods, #3910 9566: the Glock v11's optic, rail_under, mag_base) is a place in the
// gun's glTF frame: a node made there, once, under the gun's scene root; one that `follows` a moving part (the optic on
// the slide) is put under that part, where it was.
export function mountAt(root, item, socket, given = null) {
  const m = (given && typeof given === 'object' ? given : null) || (socket && item.mounts?.[socket]);
  if (!m || !Array.isArray(m.position)) return null;
  const tag = `mount_${socket}`;
  const have = root.getObjectByName(tag);
  // In the gun's frame: where its own socket nodes are (a body's fitted model has them under a scale_root of its own).
  const sk = Object.values(item.sockets || {}).map((v) => root.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(String(v))) || root.getObjectByName(String(v))).find(Boolean);
  const frame = sk?.parent || root;
  if (have) return have;
  const n = new THREE.Object3D();
  n.name = tag;
  n.position.fromArray(m.position);
  if (Array.isArray(m.rotation) && m.rotation.length === 4) n.quaternion.fromArray(m.rotation).normalize();
  else if (Array.isArray(m.rotation) && m.rotation.length === 3) n.rotation.set(...m.rotation.map((d) => THREE.MathUtils.degToRad(+d || 0)));
  frame.add(n);
  const f = m.follows && (root.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(m.follows)) || root.getObjectByName(m.follows));
  if (f) { root.updateMatrixWorld(true); f.attach(n); }
  return n;
}
// The socket a worn gun part goes on: the store's own (fits[].socket), else by what it is.
export function partSocket(p) {
  const it = p?.item;
  if (it?.kind !== 'attachment') return null;
  // The store's own (components.attachment.fits [{class, socket}], #3910 10434), else an older fits list.
  const own = Array.isArray(it.attachment?.fits) ? it.attachment.fits : Array.isArray(it.fits) ? it.fits : [];
  const f = own.find((x) => x?.socket);
  if (f) return String(f.socket);
  const id = `${it.def || p.name} ${it.name || ''}`.toLowerCase();
  if (/suppress|silenc|muzzle|compensat|brake|flash.?hider/.test(id)) return 'muzzle';
  if (/scope|sight|optic|reflex|holo|red.?dot/.test(id)) return 'sight';
  // A laser or a weapon light: under the barrel, on the gun's rail (its socket `rail`, else `underbarrel`).
  if (/laser|light|torch|flashlight/.test(id)) return 'rail';
  return null;
}
// The node a worn part goes on: a sight on the store's optic mount (the rail, its place in the gun's glTF frame, the
// owner 2026-12-24: "red dot sights arent sitting on the guns centered/square, they seem to be left aligned on the
// rail": the gun's `sight` node is its iron sight's, off the rail's middle on some), else the gun's socket node.
export function partNode(root, item, sock) {
  if (sock === 'sight' && item?.mounts?.optic?.position) { const n = mountAt(root, item, 'optic'); if (n) return n; }
  const node = item?.sockets?.[sock];
  return node ? root.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(String(node))) || root.getObjectByName(String(node)) : null;
}
// What a sight on the optic mount covers (the gun's own iron sight pieces under it): hidden while it is on, shown again
// when it comes off.
export function coverFor(root, item, sock, on) {
  if (sock !== 'sight') return;
  for (const c of Array.isArray(item?.mounts?.optic?.covers) ? item.mounts.optic.covers : []) {
    const x = root.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(String(c))) || root.getObjectByName(String(c));
    if (x) x.visible = !on;
  }
}
// A part's model on a gun's socket node: the part's own `mount` node on it (the store re-axes a part to the gun frame and
// sets its mount origin). holder: the group the part's model sits in, made child of the socket node here.
export function mountOn(node, holder, model) {
  node.add(holder); holder.position.set(0, 0, 0); holder.quaternion.identity(); holder.scale.set(1, 1, 1);
  const m = model.getObjectByName('mount');
  if (!m) return;
  holder.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(model.matrixWorld).invert().multiply(m.matrixWorld), pos = new THREE.Vector3(), q = new THREE.Quaternion(), k = new THREE.Vector3();
  inv.decompose(pos, q, k);
  new THREE.Matrix4().compose(pos, q, new THREE.Vector3(1, 1, 1)).invert().decompose(model.position, model.quaternion, k);
}
// What a worn part does on the gun: a muzzle part hides the flash, fires from its own muzzle node, and swaps each
// sound it has a suppressed take of (fire -> fire_suppressed).
export function partEffects(p, sock) {
  // A sight: a red dot (reflex, holographic) is looked through as it is, a scope at its zoom (its "4x" in its name, else
  // 4). Their copies here carry no effects, and with none the AKM's own long-gun scope took the aim, so a red dot read as
  // a scope (the owner, 2026-12-23, #4784 971: "the red dot sight should not look like a scope ... it should look like a
  // red dot sight").
  if (sock === 'sight' || sock === 'optic') {
    const own = p.item?.effects?.optic;
    if (own) return { optic: own };
    const id = `${p.item?.def || p.name || ''} ${p.item?.name || ''}`.toLowerCase(), zx = /(\d+(?:\.\d+)?)\s*x\b/.exec(id);
    if (/red.?dot|reflex|holo/.test(id)) return { optic: { type: 'reflex', zoom: 1, eye_node: 'eye', lens_node: 'lens' } };
    if (/scope/.test(id)) return { optic: { type: 'magnified', zoom: zx ? +zx[1] : 4, eye_node: 'eye', lens_node: 'lens' } };
    return {};
  }
  if (/^rail|underbarrel/.test(sock)) {
    const own = p.item?.attachment?.effects || p.item?.effects || {}, id = `${p.item?.def || p.name || ''} ${p.item?.name || ''}`.toLowerCase(), out = {};
    if (own.laser || /laser/.test(id)) out.laser = own.laser || { node: 'emitter', color: [1, 0.05, 0.03], beam_visible: true, default_on: true };
    if (own.light || /light|torch/.test(id)) out.light = own.light || { node: 'emitter', candela: 12000, cone_deg: 22, default_on: true };
    return out;
  }
  if (sock !== 'muzzle') return {};
  const sw = {};
  for (const k of Object.keys(p.item?.sounds || {})) { const m = /^(.*)_suppressed$/.exec(k); if (m) sw[m[1]] = k; }
  return { muzzle: { node: 'muzzle', flash: /suppress|silenc|flash.?hider/i.test(`${p.item.def} ${p.item.name}`) ? 'hide' : 'show', sounds_when_on: sw } };
}

async function dress(name, root, item) {
  const jobs = [];
  for (const a of Array.isArray(item.attachments) ? item.attachments : []) {
    if (!a?.glb || !item.fx_files?.includes(a.glb) || !(a.mount_node || a.socket)) continue;
    // mount_node: a node's name, or the mount place itself (the docs: "a string or an object"), or none (the socket's).
    const named = typeof a.mount_node === 'string' ? a.mount_node : '';
    const want = named ? THREE.PropertyBinding.sanitizeNodeName(named) : '';
    const node = (named && (root.getObjectByName(want) || root.getObjectByName(named))) || mountAt(root, item, a.socket, typeof a.mount_node === 'object' ? a.mount_node : null);
    // What the part covers on the gun (its own iron sight under a scope) is hidden while it is on.
    const mm = item.mounts?.[a.socket] || (typeof a.mount_node === 'object' ? a.mount_node : null);
    for (const c of Array.isArray(mm?.covers) ? mm.covers : []) { const x = root.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(String(c))) || root.getObjectByName(String(c)); if (x) x.visible = false; }
    if (!node) { console.warn(`${name}: no mount node ${a.mount_node || a.socket} for its ${a.def || 'part'}`); continue; }
    jobs.push(loadFx(name, a.glb).then((part) => {
      const c = part.clone(true);
      c.userData.part = a.socket || a.mount_node;
      c.userData.prop = name;
      node.add(c);
    }));
  }
  const mats = item.skin?.materials && typeof item.skin.materials === 'object' ? item.skin.materials : {};
  const loader = new THREE.TextureLoader();
  const done = new Map();
  for (const [slot, roles] of Object.entries(mats)) {
    root.traverse((o) => {
      if (!o.isMesh) return;
      const list = Array.isArray(o.material) ? o.material : [o.material];
      list.forEach((m, i) => {
        if (m?.name !== slot) return;
        // One painted copy per material, shared by every mesh that uses it.
        let painted = done.get(m);
        if (!painted) {
          painted = m.clone();
          done.set(m, painted);
          for (const [role, f] of Object.entries(roles || {})) {
            if (!ROLES[role] || !item.tex_files?.includes(f)) continue;
            jobs.push(loader.loadAsync(`/api/props/${encodeURIComponent(name)}/tex?file=${encodeURIComponent(f)}`).then((t) => {
              t.flipY = false;  // glTF's texture convention
              ROLES[role](painted, t);
              painted.needsUpdate = true;
            }));
          }
        }
        if (Array.isArray(o.material)) o.material[i] = painted; else o.material = painted;
      });
    });
  }
  const r = await Promise.allSettled(jobs);
  const bad = r.filter((x) => x.status === 'rejected');
  if (bad.length) throw new Error(`${bad.length} of ${r.length} files did not load: ${bad[0].reason?.message || bad[0].reason}`);
}

// A talk loop (talk-loop, talk-loop-2, store-talk-loop...): ordinary talking. It never brings a prop
// unless the move is a performance (owner, 2026-11-15: no mic for normal talking).
export const TALK_LOOP = /(^|[-_])talk[-_]loop([-_]\d+)?$/;
export function isTalk(name) { return clipKeys(name).some((k) => TALK_LOOP.test(k)); }

// A clip's name as a prop lists it: the page may hold it as bnb-<name> (named after a built-in), and
// a broad version as <name>-broad.
// A weapon's own talk loop (weapon-<id>-<stance>-talk-loop[-n]): the gun stays in the hand while it talks (the owner,
// 2026-12-13: "while the grip was there the gun disappears when it talks"). Its pack places the gun for the stance's
// idle, the same grip; the talk loop is placed as that.
// Its aim-, fire- and auto-talk loops (weapon-<id>-<stance>-aim-talk-loop, -fire-, -auto-) are placed as its aim, fire, auto
// (#4784 823, the owner: "speak while shooting action for the AKM makes the gun disappear"): their names fell outside
// this, so no placement was found and the gun left the hands for as long as the line lasted.
// Seated too (#4784 966, the owner in the jeep: "as soon as you start talking, the AKM disappears"): the seated talk
// loop fell outside it the same way.
const WEAPON_TALK = /^(?:bnb-)?weapon-(.+?)-(standing|seated|crouching|prone|walking-aim|walking)(?:-(aim|fire|auto))?-talk[-_]loop(?:[-_]\d+)?$/;
export function weaponTalk(name, prop) {
  const m = WEAPON_TALK.exec(name || '');
  // A pair's talk loop (weapon-<gun>-with-<shield>-...) keeps both: the gun and the shield (#4784 661).
  const mine = m && (!prop || m[1] === prop || m[1].startsWith(`${prop}-with-`) || m[1].endsWith(`-with-${prop}`));
  if (!mine) return null;
  const base = `weapon-${m[1]}-${m[2]}`;
  // Held up: its aim (else its fire), then the stance's idle; plain: the idle.
  const up = m[3] === 'auto' ? [`${base}-auto`, `${base}-fire`, `${base}-aim`] : m[3] === 'fire' ? [`${base}-fire`, `${base}-auto`, `${base}-aim`] : m[3] === 'aim' ? [`${base}-aim`, `${base}-fire`] : [];
  return { prop: m[1], idle: `${base}-idle`, up };
}
export function clipKeys(name) {
  if (!name) return [];
  const keys = [name];
  const bare = name.replace(/^bnb-/, '');
  if (bare !== name) keys.push(bare);
  for (const k of [...keys]) if (k.endsWith('-broad')) keys.push(k.slice(0, -6));
  // A placement kept before pages took 120-character names was cut at 60 (#4784 637: the pistol's with-shield grips
  // under weapon-compact-9mm-pistol-with-clear-riot-shield-standi): the cut name finds it until the store resends it.
  for (const k of [...keys]) if (k.length > 60) keys.push(k.slice(0, 60));
  return keys;
}

// A prop's slots: its own model, and each other build (a Santa hat per hair family) a placement may name
// with `file`, kept as <name>~<file>. Only one slot of a prop shows at a time.
// A [[t, value]] track at t: linear between keys, held past its ends.
function track1(keys, t) {
  if (!keys.length) return 0;
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1] = keys[i];
    if (t <= t1) { const [t0, v0] = keys[i - 1]; return t1 > t0 ? v0 + (v1 - v0) * (t - t0) / (t1 - t0) : v1; }
  }
  return keys[keys.length - 1][1];
}

// A recorded video's frame span: a moving node shows the farthest travel in the span the frame stands for, so a shot's
// slide (rear for 50 ms, shorter than a frame at 30 fps) is seen fully back on the frame that holds it (store #4784 468).
// Live playback samples the track as it is (0).
let frameSpan = 0;
export function setFrameSpan(s) { frameSpan = s > 0 ? s : 0; }
function trackPeak(keys, t) {
  if (!frameSpan) return track1(keys, t);
  const a = t - frameSpan;
  let d = track1(keys, t);
  for (const v of [track1(keys, a), ...keys.filter(([k]) => k > a && k < t).map(([, v]) => v)]) if (Math.abs(v) > Math.abs(d)) d = v;
  return d;
}

// A prop track of [t, x, y, z, rx, ry, rz] at t: positions and angles linear between keys.
function trackAt(track, t) {
  if (t <= track[0][0]) return track[0];
  for (let i = 1; i < track.length; i++) {
    if (t <= track[i][0]) {
      const a = track[i - 1], b = track[i];
      const u = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 1;
      return a.map((x, j) => x + (b[j] - x) * u);
    }
  }
  return track[track.length - 1];
}

// A weapon node turned deg degrees about an axis through a pivot, both in the weapon's own space (its fitted model's
// root), from its rest place and turn.
const _m = new THREE.Matrix4(), _r = new THREE.Matrix4(), _ax = new THREE.Vector3();
export function rotateNode(f, node, axis, pivot, deg) {
  let rest = f.restTurn?.get(node);
  f.restTurn ||= new Map();
  if (!rest) {
    f.root.updateWorldMatrix(true, true);
    rest = { p: node.position.clone(), q: node.quaternion.clone(), s: node.scale.clone(), inRoot: f.root.matrixWorld.clone().invert().multiply(node.matrixWorld) };
    f.restTurn.set(node, rest);
  }
  if (!deg || !Array.isArray(axis)) { node.position.copy(rest.p); node.quaternion.copy(rest.q); node.scale.copy(rest.s); return; }
  const pv = Array.isArray(pivot) ? pivot.map((x) => +x || 0) : [0, 0, 0];
  _ax.set(+axis[0] || 0, +axis[1] || 0, +axis[2] || 0);
  if (_ax.lengthSq() < 1e-9) return;
  _ax.normalize();
  // In the root's space: about the pivot, then into the node's parent.
  _r.makeTranslation(pv[0], pv[1], pv[2]).multiply(_m.makeRotationAxis(_ax, deg * Math.PI / 180)).multiply(new THREE.Matrix4().makeTranslation(-pv[0], -pv[1], -pv[2])).multiply(rest.inRoot);
  f.root.updateWorldMatrix(true, false);
  node.parent.updateWorldMatrix(true, false);
  _m.copy(node.parent.matrixWorld).invert().multiply(f.root.matrixWorld).multiply(_r);
  _m.decompose(node.position, node.quaternion, node.scale);
}

// A weapon node moved d metres along an axis of the weapon's own space (its fitted model's root), from its rest place.
const _v = new THREE.Vector3();
function slideNode(f, node, axis, d) {
  let rest = f.rest.get(node);
  if (!rest) {
    // Its rest place in the root's space, once.
    f.root.updateWorldMatrix(true, true);
    rest = { local: node.position.clone(), inRoot: f.root.worldToLocal(node.getWorldPosition(new THREE.Vector3())) };
    f.rest.set(node, rest);
  }
  if (!d) { node.position.copy(rest.local); return; }
  f.root.updateWorldMatrix(true, false);
  node.parent.updateWorldMatrix(true, false);
  _v.set(axis[0], axis[1], axis[2]).multiplyScalar(d).add(rest.inRoot);
  node.position.copy(node.parent.worldToLocal(f.root.localToWorld(_v)));
}

// A mesh region (glTF mesh m, primitive k, its vertices) hidden by drawing that primitive without the triangles that
// use them; shown again with its own index. Each copy of the model swaps its own mesh's geometry only.
function cutRegion(f, name, r, hide) {
  let c = f.cut.get(name);
  if (!c) {
    c = { meshes: [] };
    const verts = new Set(r.vertices || []);
    f.root.traverse((o) => {
      if (!o.isMesh || o.userData.gltfMesh !== r.mesh || (o.userData.gltfPrim ?? 0) !== r.primitive) return;
      const g = o.geometry, idx = g.index;
      const keep = [];
      const n = idx ? idx.count : g.attributes.position.count;
      for (let i = 0; i + 2 < n; i += 3) {
        const a = idx ? idx.getX(i) : i, b = idx ? idx.getX(i + 1) : i + 1, cc = idx ? idx.getX(i + 2) : i + 2;
        if (!verts.has(a) && !verts.has(b) && !verts.has(cc)) keep.push(a, b, cc);
      }
      const cut = new THREE.BufferGeometry();
      for (const [k, v] of Object.entries(g.attributes)) cut.setAttribute(k, v);
      cut.morphAttributes = g.morphAttributes;
      cut.setIndex(keep);
      for (const gr of g.groups) cut.addGroup(gr.start, gr.count, gr.materialIndex);
      cut.boundingSphere = g.boundingSphere; cut.boundingBox = g.boundingBox;
      c.meshes.push({ o, full: g, cut });
    });
    f.cut.set(name, c);
  }
  for (const m of c.meshes) m.o.geometry = hide ? m.cut : m.full;
}

function slots(p) {
  const out = [{ key: p.name, file: null, rev: p.rev }];
  for (const [f, r] of Object.entries(p.files || {})) out.push({ key: `${p.name}~${f}`, file: f, rev: `${p.rev}/${r}` });
  return out;
}

// Does this body have an arm on that side: any part of it moved by the arm's own bones (or hung on them)? A body without
// one (a monolith) still has the bones a VRM must have, so a prop in its hand would hang in the air.
function hasArm(vrm, side) {
  const root = vrm.humanoid?.getRawBoneNode(`${side}UpperArm`) || vrm.humanoid?.getRawBoneNode(`${side}Hand`);
  if (!root) return false;
  const arm = new Set();
  root.traverse((o) => arm.add(o));
  let found = false;
  root.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && !o.name.startsWith('avatarx-')) found = true; });
  if (!found) vrm.scene.traverse((o) => {
    if (found || !o.isSkinnedMesh) return;
    const mine = o.skeleton.bones.map((b) => arm.has(b));
    const ix = o.geometry.attributes.skinIndex;
    const w = o.geometry.attributes.skinWeight;
    if (!mine.includes(true) || !ix || !w) return;
    for (let i = 0; i < ix.count && !found; i++) for (let k = 0; k < 4; k++) if (mine[ix.getComponent(i, k)] && w.getComponent(i, k) > 0.1) { found = true; break; }
  });
  return found;
}
const ARM_BONE = /^(left|right)(Hand|Thumb|Index|Middle|Ring|Little|LowerArm|UpperArm)/;

export class Props {
  constructor(vrm, report = () => {}) {
    this.lazy = Props.lazyDefault;   // a phone's (app.js): set before its first sync
    this.vrm = vrm;
    this.report = report;
    this.list = [];       // [{name, rev, clips, fits, files}]
    this.held = new Map(); // slot key (name, or name~build) -> { rev, obj, holder, at }
    this.arms = { left: hasArm(vrm, 'left'), right: hasArm(vrm, 'right') };
    this.seated = new WeakMap(); // a clip's placement -> the family seat made from it
    this.hash = null;     // the worn VRM's sha256, for per-body fits
    this.store = null;    // the worn body's store name ("racer-blue"), for props the store says do not fit it
    this.performance = false;  // a performance video: talk loops may bring their props
    this.worn = [];       // props worn until taken off (state.worn): on their bone whatever plays
    this.stowed = new Map();  // things in the backpack (state.backpack): name -> their place on the pack, null inside
    this.wornCache = new Map();
    // A VRM 0.x model faces -Z in its own (and its normalized bones') space; VRM 1.0 faces +Z. Placements
    // are written for 1.0, so on a 0.x model a bone prop's frame turns half a circle first.
    this.flip = vrm.meta?.metaVersion === '0';
    // This body's standing hip height (rest pose, metres above its feet), for placements made to scale.
    this.hips = (() => {
      try {
        vrm.scene.updateMatrixWorld(true);
        const h = vrm.humanoid?.getNormalizedBoneNode('hips')?.getWorldPosition(new THREE.Vector3());
        const root = vrm.scene.getWorldPosition(new THREE.Vector3());
        return h ? h.y - root.y : null;
      } catch { return null; }
    })();
    // The widest shoulder at rest, sideways from the hips in the avatar's own space (+x its left): a backpack
    // weapon's hose is kept outside the body on the right by it (Bots & Borgs llms.txt, Backpack flamethrower).
    this.armSpan = (() => {
      try {
        const inv = this.avatarFrame().invert();
        const at = (b) => vrm.humanoid?.getNormalizedBoneNode(b)?.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv);
        const h = at('hips'), l = at('leftUpperArm'), r = at('rightUpperArm');
        return h ? Math.max(l ? Math.abs(l.x - h.x) : 0, r ? Math.abs(r.x - h.x) : 0) : 0.2;
      } catch { return 0.2; }
    })();
    // Floor props stand in the avatar's space as the viewer sees it (+Z forward), whatever the file's.
    this.floor = new THREE.Group();
    this.floor.name = 'avatarx-props-floor';
    this.floor.userData.notBody = true;
    vrm.scene.add(this.floor);
    this.floor.quaternion.copy(vrm.scene.quaternion).invert();
    // For tests on a real page: each prop, whether it shows, where it is and where its bone is.
    window.__propsBody = () => ({ hash: this.hash, store: this.store, flip: this.flip, meta: vrm.meta?.metaVersion });
    window.__flipProps = (on) => { this.flip = on; for (const h of this.held.values()) if (h.frame?.parent && h.frame.parent !== this.floor) h.frame.rotation.set(0, on ? Math.PI : 0, 0); };
    window.__bonePos = (b) => vrm.humanoid?.getNormalizedBoneNode(b)?.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(4)) || null;
    // Tests: a backpack weapon's tank, wand and hose joints, and the back bone, in the avatar's own space (+x its left).
    window.__backpack = () => {
      const inv = this.avatarFrame().invert();
      const a = (o) => (o ? o.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv).toArray().map((v) => +v.toFixed(4)) : null);
      return [...this.held].filter(([, h]) => h.bp && !h.bp.none && h.frame?.visible).map(([n, h]) => ({
        name: n, tank: a(h.bp.tank), back: a(h.bp.tank.getObjectByName('back')), wand: a(h.bp.wand), joints: h.bp.joints.map(a),
        chest: a(this.vrm.humanoid?.getNormalizedBoneNode('chest')), upperChest: a(this.vrm.humanoid?.getNormalizedBoneNode('upperChest')),
        hips: a(this.vrm.humanoid?.getNormalizedBoneNode('hips')), armSpan: +this.armSpan.toFixed(4),
        // The back socket and the tank in the back bone's own frame (+Z its forward): behind it whatever the torso turns.
        ...(() => {
          const bone = this.vrm.humanoid?.getNormalizedBoneNode(h.at?.back_bone || 'chest') || this.vrm.humanoid?.getNormalizedBoneNode('chest');
          const inBone = (o) => { if (!o || !bone) return null; const p = bone.worldToLocal(o.getWorldPosition(new THREE.Vector3())); if (this.flip) p.applyQuaternion(FLIP_Q); return p.toArray().map((v) => +v.toFixed(4)); };
          return { backInBone: inBone(h.bp.tank.getObjectByName('back')), tankInBone: inBone(h.bp.tank) };
        })() }));
    };
    window.__propsWhy = (prop, clip) => { const p = this.list.find((x) => x.name === prop); return p && { arms: this.arms, hash: (this.hash || '').slice(0, 12), store: this.store, unsupported: this.unsupported(p, clip), at: !!this.placementFor(p, clip), roomSeat: !!this.roomSeat, hasClip: !!p.clips?.[clip] }; };
    window.__props = () => [...this.held].map(([n, h]) => {
      const w = (o) => (o ? o.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(4)) : null);
      return { name: n, loaded: !!h.frame, visible: !!h.frame?.visible, bone: h.at?.bone || null,
        parent: h.frame?.parent?.name || null, at: w(h.holder), boneAt: w(h.frame?.parent), rev: h.rev, scale: +h.holder?.scale.x.toFixed(4), hips: this.hips,
        anims: h.anims.map((c) => c.name), looping: h.loop?.getClip().name || null,
        playing: h.mixer ? h.anims.filter((c) => h.mixer.existingAction(c)?.isRunning()).map((c) => c.name) : [] };
    });
  }

  // The props in the state: new ones load, gone ones go. Loading never blocks a clip.
  sync(list) {
    this.list = Array.isArray(list) ? list : [];
    for (const p of this.list) {
      if (p.item && (p.item.attachments?.length || p.item.skin)) looks.set(p.name, p.item); else looks.delete(p.name);
    }
    const want = new Map(this.list.flatMap((p) => slots(p).map((s) => [s.key, s.rev])));
    for (const [n, h] of this.held) {
      if (want.get(n) !== h.rev) this.drop(n);
    }
    // Lazy (a phone): only what is worn now; the rest when a clip takes it (lazyStep). Every prop at once
    // was 233 files, 900 MB, on the owner's library: his phone's page died a minute in, every room (2026-12-24).
    const now = this.lazy ? this.list.filter((p) => this.needed(p)) : this.list;
    return Promise.all(now.flatMap((p) => slots(p).filter((s) => !this.held.has(s.key)).map((s) => this.load(p, s))));
  }

  // Wanted now (lazy): worn, or held by a clip that is playing.
  needed(p, active = null) {
    if (this.worn.includes(p.name)) return true;   // (keep_on is how a worn one is held, not a reason to load it)
    return !!active?.some((x) => x.weight > 0 && this.placementFor(p, x.name));
  }

  // Twice a second, two at a time: the props a clip now playing (or a worn one) needs, loaded.
  lazyStep(active) {
    const now = performance.now();
    if (now - (this.lazyT || 0) < 500) return;
    this.lazyT = now;
    let loading = [...this.held.values()].filter((h) => !h.frame && !h.failed).length;
    for (const p of this.list) {
      if (loading >= 2) break;
      if (!this.needed(p, active)) continue;
      for (const sl of slots(p)) if (!this.held.has(sl.key) && loading < 2) { this.load(p, sl); loading++; }
    }
  }

  async load(p, s = slots(p)[0]) {
    const slot = { rev: s.rev, file: s.file, obj: null, frame: null, holder: null, at: null, mixer: null, anims: [], loop: null, lastT: null };
    this.held.set(s.key, slot);
    try {
      const model = await loadModel(p.name, p.rev, s.file);
      if (this.held.get(s.key) !== slot) return;
      const obj = copyOf(model.root);
      // The prop's own glTF animations (a page that flips, rain from a cloud), played by name from its placement.
      if (model.animations.length) { slot.mixer = new THREE.AnimationMixer(obj); slot.anims = model.animations; }
      // frame: the bone's (or the floor's) space turned to VRM 1.0's; holder: the placement in it.
      const frame = new THREE.Group();
      frame.name = `avatarx-prop-${s.key}`;
      frame.userData.notBody = true;
      frame.visible = false;
      const holder = new THREE.Group();
      holder.add(obj);
      frame.add(holder);
      slot.obj = obj;
      slot.frame = frame;
      slot.holder = holder;
      // A string that swings, a prop a shot breaks (BnB #4784 659).
      if (p.spring) { const sp = new Spring(obj, p.spring); if (sp.ok) slot.spring = sp; }
      if (p.hit) slot.breakable = new Breakable(obj, p.hit);
      this.onLoad?.(obj);
    } catch (err) {
      slot.failed = true;   // (lazyStep: not counted as loading, never asked again)
      this.report('prop_failed', `${s.key}: ${err.message}`);
    }
  }

  drop(name) {
    const h = this.held.get(name);
    h?.frame?.parent?.remove(h.frame);
    for (const m of h?.mags?.values() || []) m.frame.parent?.remove(m.frame);
    this.held.delete(name);
    for (const [k, g] of this.acc || []) if (k.startsWith(name + '|')) { g.frame.parent?.remove(g.frame); this.acc.delete(k); }
  }

  // An item's worn accessories (Weapons v2: a sword's scabbard and belt hanger on the hips), on their bone while
  // the item is on this body, at the store's placement for it (placement.standard, BnB #3910 8585), in the same
  // frame as a prop's. One whose model is not here yet waits for it.
  wear(p, on) {
    const acc = Array.isArray(p.item?.accessories) ? p.item.accessories : [];
    if (!acc.length) return;
    const have = (this.acc ||= new Map());
    for (const a of acc) {
      const key = `${p.name}|${a.id || a.glb}`;
      let g = have.get(key);
      const pl = a.placement?.standard;
      if (!on || !pl || !a.glb || !p.item.fx_files?.includes(a.glb)) { if (g) g.frame.visible = false; continue; }
      if (!g) {
        g = { frame: new THREE.Group(), holder: new THREE.Group() };
        g.frame.add(g.holder);
        g.frame.userData.accessory = a.id || a.glb;
        have.set(key, g);
        loadFx(p.name, a.glb).then((root) => { if (have.get(key) === g) g.holder.add(root.clone(true)); })
          .catch((e) => this.report('prop_failed', `${p.name} accessory ${a.id || a.glb}: ${e.message}`));
      }
      const hb = this.vrm.humanoid;
      const bone = hb?.getNormalizedBoneNode(pl.bone || a.bone) || (a.fallback_bone ? hb?.getNormalizedBoneNode(a.fallback_bone) : null);
      if (!bone) { g.frame.visible = false; continue; }
      if (g.frame.parent !== bone) { bone.add(g.frame); g.frame.rotation.set(0, this.flip ? Math.PI : 0, 0); }
      if (g.pl !== pl) {
        const [x, y, z] = Array.isArray(pl.position) ? pl.position : [0, 0, 0];
        const [rx, ry, rz] = Array.isArray(pl.rotation) ? pl.rotation : [0, 0, 0];
        g.holder.position.set(x, y, z);
        g.holder.rotation.set(rx * DEG, ry * DEG, rz * DEG, 'XYZ');
        g.holder.scale.setScalar(typeof pl.scale === 'number' && pl.scale > 0 ? pl.scale : 1);
        g.pl = pl;
      }
      g.frame.visible = true;
    }
  }

  // Wait for the props these clips use (a video's first frame must have its phone in hand).
  async ready(names, ms = 15000) {
    const keys = new Set(names.flatMap(clipKeys));
    const pending = this.list.filter((p) => Object.keys(p.clips || {}).some((c) => keys.has(c)));
    const until = performance.now() + ms;
    if (this.lazy) for (const p of pending) for (const sl of slots(p)) if (!this.held.has(sl.key)) this.load(p, sl);
    const keys2 = pending.flatMap((p) => slots(p).map((s) => s.key));
    while (keys2.some((k) => !this.held.get(k)?.frame) && performance.now() < until) {
      if (keys2.every((k) => !this.held.has(k))) break;
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  // The worn avatar (from the state): its file's sha256 picks a per-body fit, its store body name the
  // props the store marks unsupported on it.
  setBody(a) { this.hash = a?.sha256 || null; this.store = a?.store || null; }

  // Does the store say this prop does not fit the worn body for this clip?
  unsupported(p, clip) {
    const keys = clipKeys(clip);
    // This very body (by its sha256): the store fitted it and says the prop does not fit (a mug on a head with no mouth).
    const own = this.hash && p.fits?.[this.hash]?.unsupported;
    if (own && (!own.clips?.length || own.clips.some((c) => keys.includes(c)))) return true;
    // A placement solved on this very body says it does fit: the store's fit comes before the pack's list.
    if (this.hash && keys.some((k) => p.fits?.[this.hash]?.clips?.[k])) return false;
    if (!this.store || !Array.isArray(p.unsupported)) return false;
    return p.unsupported.some((u) => u.bodies?.includes(this.store) && (!u.clips?.length || u.clips.some((c) => keys.includes(c))));
  }

  // The prop's placement for a clip: the worn body's own fit, else its family's seat (hand size, hair: the
  // clip's own timing and animation stay), else the pack's. None where it does not fit this body.
  // A clip several props have a placement for (the crown clips: every helmet, crown and fur hat) played for one of
  // them: that one alone shows in it, for the next 20 s. Played for none (a gesture by name): the worn ones among
  // them, else the first, never the lot.
  clipFor(clip, name) { (this.clipOwners ||= []).push({ keys: clipKeys(clip), name, until: performance.now() + 20000 }); }
  sharedOut(p, clip) {
    if (p.item) return false;
    const keys = clipKeys(clip), now = performance.now();
    if (this.clipOwners?.length) this.clipOwners = this.clipOwners.filter((o) => o.until > now);
    const own = (this.clipOwners || []).filter((o) => o.keys.some((k) => keys.includes(k)));
    if (own.length) return !own.some((o) => o.name === p.name) && own.some((o) => this.shares(o.name, keys));
    // Only wearables that share a put-on or take-off or hold clip of the same name are told apart this way.
    if (!p.keep_on?.slot) return false;
    const same = this.list.filter((q) => !q.item && q.keep_on?.slot === p.keep_on.slot && keys.some((k) => q.clips?.[k] || (this.hash && q.fits?.[this.hash]?.clips?.[k])));
    if (same.length < 2) return false;
    const worn = same.filter((q) => this.worn.includes(q.name));
    return worn.length ? !worn.includes(p) : same[0] !== p;
  }
  shares(name, keys) { const q = this.list.find((x) => x.name === name); return !!q && keys.some((k) => q.clips?.[k] || (this.hash && q.fits?.[this.hash]?.clips?.[k])); }
  placementFor(p, clip) {
    // A part that is on plays another hold's clip (the MAC-10's stock: <move>_smg), and the gun sits by that clip's fit.
    const fits = this.hash && p.fits?.[this.hash]?.clips;
    if (fits && p.item?.weapon?.attachments) clip = partClip(p.name, p.item, clip, (c) => !!fits[c]);
    if (this.unsupported(p, clip)) return null;
    const wt = weaponTalk(clip, p.name);
    for (const k of [...clipKeys(clip), ...(wt ? [...wt.up.flatMap(clipKeys), ...clipKeys(wt.idle), ...clipKeys(wt.idle.replace(/-idle$/, '-carry'))] : [])]) {
      const fit = this.hash && p.fits?.[this.hash]?.clips?.[k];
      if (fit) return fit;
      const at = p.clips?.[k];
      if (!at) continue;
      const side = ARM_BONE.exec(at.bone)?.[1];
      if (side && !this.arms[side]) return null;
      const seat = this.store && Object.values(p.families || {}).find((f) => f.bodies?.includes(this.store));
      if (!seat) return at;
      // Made once per clip placement and seat: update() moves the prop only when its placement is another one.
      const had = this.seated.get(at);
      if (had?.seat === seat) return had.at;
      const { bodies, ...own } = seat;
      const { when, show, prop_loop, prop_anim } = at;
      const made = { ...(when && { when }), ...(show && { show }), ...(prop_loop && { prop_loop }), ...(prop_anim && { prop_anim }), ...own };
      this.seated.set(at, { seat, at: made });
      return made;
    }
    return null;
  }

  // Where a worn prop sits: the store's keep_on (its loop placement less the clip-only parts), this body's family
  // seat over it; without keep_on (a prop saved before it), its looping clip's placement, else its first clip's.
  wornAt(p) {
    const key = `${p.name}@${p.rev}@${this.hash}@${this.store}`;
    if (this.wornCache.has(key)) return this.wornCache.get(key);
    const strip = (x) => { if (!x) return null; const { show, when, prop_anim, put_on, take_off, broad, ...rest } = x; return rest; };
    let at = null;
    // The store says it does not fit this very body (the plain Santa hat on Spacer Black: "the hat does not sit securely
    // on this hairstyle", #4784 1011): not shown worn, rather than another body's copy hanging oversize over the head.
    const nofit = this.hash && p.fits?.[this.hash]?.unsupported;
    if (nofit && !nofit.clips?.length) {
      this.report('prop_unfit', `${p.name}: does not fit this body (${nofit.reason || 'the store says so'})`);
      this.wornCache.set(key, null); return null;
    }
    // Furniture is not worn (a chair stands where its clip has it, never at the hand): a saved worn chair shows nothing.
    if (!p.keep_on && (p.stand_in || /^(chair|stool|seat|desk|table|bench|sofa)$/.test(p.name))) { this.wornCache.set(key, null); return null; }
    if (p.keep_on?.placement) {
      const seat = this.store && Object.values(p.families || {}).find((f) => f.bodies?.includes(this.store));
      if (seat) { const { bodies, ...own } = seat; at = { ...strip(p.keep_on.placement), ...own }; } else at = strip(p.keep_on.placement);
    } else {
      const names = Object.keys(p.clips || {});
      const pick = names.find((n) => /loop/.test(n)) || names[0];
      at = pick ? strip(this.placementFor(p, pick)) : null;
    }
    this.wornCache.set(key, at);
    return at;
  }

  // Does a prop take this clip's place for the built-in pole?
  replacesPole(clip) {
    const p = this.list.find((x) => x.name === 'pole');
    return !!(p && this.placementFor(p, clip) && this.held.get('pole')?.frame);
  }

  // A round along `ray` (a Raycaster, its far set): the nearest shown breakable prop it meets takes `damage`. Its
  // name, the point and whether it broke, or null.
  // Tests: a prop's string and break state (the most any joint is turned off its rest, the balloon's place).
  springView(name) {
    const h = this.held.get(name);
    if (!h?.obj) return null;
    const ang = (h.spring?.joints || []).map((j) => j.bone.quaternion.angleTo(j.q0));
    const b = h.breakable;
    const node = (n) => { const o = h.obj.getObjectByName(n); return o ? o.getWorldPosition(new THREE.Vector3()).toArray() : null; };
    return { joints: ang.length, maxTurn: ang.length ? Math.max(...ang) : 0, broken: !!b?.broken, limp: !!b?.limp, shown: !!h.frame?.visible,
      balloon: node('balloon'), balloonVisible: !!h.obj.getObjectByName('balloon')?.visible, tip: node(h.spring?.def.chain.at(-1) || '') };
  }

  shotAt(ray, damage = 1, scene = null) {
    let best = null;
    for (const [key, h] of this.held) {
      if (!h.breakable || !h.frame?.visible) continue;
      const q = h.breakable.hitBy(ray);
      if (q && (!best || q.distance < best.q.distance)) best = { key, h, q };
    }
    if (!best) return null;
    const broke = best.h.breakable.take(damage, scene);
    return { name: best.key.split('~')[0], point: best.q.point, distance: best.q.distance, broke, effect: best.h.breakable.def.on_break?.effect || null };
  }

  // active: the clips driving the body now, the one that shows most first ([{name, weight}]).
  update(active, dt = 0) {
    if (this.lazy) this.lazyStep(active);
    // A hand holding a worn item (a weapon, #4784): another prop's clip placement on that hand stays away, so a
    // blaster clip plays with the pistol in hand, not a second gun beside it.
    const itemHands = new Set(this.list.filter((p) => p.item && this.worn.includes(p.name)).map((p) => this.wornAt(p)?.bone).filter((b) => b && b !== 'floor'));
    // The hands an item's own clip holds now (the pistol's aim): another worn item kept in that hand (a longsword
    // worn too, #4784 441) stays out of it while the clip plays, not drawn at full length in the same hand.
    const clipHands = new Set();
    // The items an item clip is playing now: one gun at a time (the owner, 2026-12-10: the Glock stayed in hand while the
    // AKM reloaded at the chest), so another item worn in a hand is put away for the whole clip.
    const clipItems = new Set();
    // One worn item to a hand (#4784 630: three guns worn showed in the right hand together on a walk): the first worn
    // there, the one the carry pose is for; the others are away until a clip of theirs takes the hand.
    const handHas = new Map();
    for (const n of this.worn) {
      const p = this.list.find((x) => x.name === n && x.item), b = p && this.wornAt(p)?.bone;
      if (b && /Hand$/.test(b) && !handHas.has(b)) handHas.set(b, n);
    }
    for (const p of this.list) {
      if (!p.item) continue;
      const a = active.find((x) => x.weight >= 0.1 && this.placementFor(p, x.name));
      const bone = a && this.placementFor(p, a.name)?.bone;
      if (a) clipItems.add(p.name);
      if (bone && bone !== 'floor' && a.weight >= 0.25) clipHands.add(bone);
    }
    // What each hand shows this frame (#4784 735: the laser pointer and the Glock in the right hand together): one thing
    // to a hand, the one a clip holds there most; worn and held by no clip counts least, the first such one kept.
    const handShown = new Map();
    for (const p of this.list) {
      const base = this.held.get(p.name);
      if (!base?.frame) continue;
      // A gun part worn beside its gun (a suppressor bought and worn, not installed at the store) goes on the gun
      // (mountParts), never in a hand of its own (#4784 864: a silver cylinder in front of the face, the AKM aside).
      if (partSocket(p) && this.worn.includes(p.name)) continue;
      const mine = slots(p).map((s) => this.held.get(s.key)).filter((x) => x?.frame);
      const shown = mine.some((x) => x.frame.visible);
      let at = null;
      let by = null;
      for (const a of active) {
        if (isTalk(a.name) && !this.performance && !weaponTalk(a.name, p.name)) continue;
        // Shown from a quarter in and kept to a tenth out, so a weight hovering near one line never flickers.
        if (a.weight < (shown ? 0.1 : 0.25)) continue;
        at = this.placementFor(p, a.name);
        if (at && this.sharedOut(p, a.name)) at = null;
        // A stand-in piece of furniture (the seated clip's chair) is for open ground: on a room's own seat it is
        // dropped (#4784 104: a red chair appeared through the Board Room's). stand_in from the store; "chair" until then.
        if (at && this.roomSeat && (p.stand_in === 'seat' || (!p.stand_in && /^(chair|stool|seat)$/.test(p.name)))) at = null;
        // The pack's own rule: a placement marked when "performance" shows only in a performance video.
        if (at && at.when === 'performance' && !this.performance) at = null;
        // A hand already holding something (a room's cocoa mug handed over, #4784 291): the clip's own copy stays away,
        // and the clip plays with what is in the hand.
        if (at && at.bone !== 'floor' && this.handFull?.(at.bone)) at = null;
        // An item's own clip always takes its hand (the AKM's aim while the Glock is worn in that hand, which steps aside:
        // clipHands); a plain prop's clip there gives way to the worn item.
        // Only a clip the worn item has a placement of its own for (a blaster clip with the pistol worn): a plain prop's
        // own move (the laser's point, #4784 735) takes the hand, and the one-to-a-hand rule below puts the item away.
        if (at && itemHands.has(at.bone) && !p.item && this.list.some((q) => q.item && this.worn.includes(q.name) && this.wornAt(q)?.bone === at.bone && this.placementFor(q, a.name))) at = null;
        // show: [on, off] seconds into the clip: only then (a hand closing on it in an -in clip, opening in -out).
        if (at && Array.isArray(at.show) && typeof a.t === 'number' && (a.t < at.show[0] || a.t > at.show[1])) at = null;
        if (at) { by = a; break; }
      }
      // Worn (#4784 96): no clip of its own placing it now, so it sits where it is worn, unless its put-on or
      // take-off clip is playing: that clip's own placement (its show window) is the hand bringing it there.
      if (!at && this.worn.includes(p.name)) {
        const own = [p.keep_on?.put_on, p.keep_on?.take_off].filter(Boolean);
        const busy = own.length && active.some((a) => a.weight > 0.1 && clipKeys(a.name).some((k) => own.includes(k)));
        if (!busy) {
          at = this.wornAt(p);
          if (at && p.item && (clipHands.has(at.bone) || (/Hand$/.test(at.bone) && [...clipItems].some((n) => n !== p.name)))) at = null;
          if (at && p.item && /Hand$/.test(at.bone) && handHas.get(at.bone) !== p.name) at = null;
          // A weapon video shows only the items its own clips use (the owner, 2026-12-11: a Glock left in the hand
          // stood there before and after an RPG video's moves).
          if (at && p.item && this.onlyItems && !this.onlyItems.has(p.name) && /Hand$/.test(at.bone)) at = null;
        }
      }
      // In the backpack (#4784 695): on the pack at its stow point, or out of sight inside it.
      if (!at && this.stowed.has(p.name)) at = this.stowed.get(p.name);
      if (at && /Hand$/.test(at.bone)) {
        const w = by ? by.weight : 0, o = handShown.get(at.bone);
        if (o && w > o.w) { if (o.h) o.h.frame.visible = false; this.wear(o.p, false); }
        else if (o) at = null;
      }
      // The build this placement names, when it is here; else the prop's own model.
      const h = (at?.file && mine.find((x) => x.file === at.file)) || base;
      if (at && /Hand$/.test(at.bone)) handShown.set(at.bone, { p, h, w: by ? by.weight : 0 });
      for (const x of mine) if (x !== h || !at) {
        x.frame.visible = false; this.animate(x, null, null, dt);
        // Put away: whole again, its string at rest, for the next time it is shown.
        x.breakable?.restore(); if (x.spring) for (const j of x.spring.joints) j.tail = null;
      }
      this.wear(p, !!at);
      if (!at) continue;
      const floor = at.bone === 'floor';
      const parent = floor ? this.floor : this.vrm.humanoid?.getNormalizedBoneNode(at.bone);
      if (!parent) { h.frame.visible = false; continue; }
      if (h.frame.parent !== parent) {
        parent.add(h.frame);
        h.frame.rotation.set(0, this.flip && !floor ? Math.PI : 0, 0);
      }
      if (h.at !== at) {
        const k = at.scale_with === 'body' && at.ref_hips > 0 && this.hips > 0.1 ? this.hips / at.ref_hips : 1;
        const [x, y, z] = at.position || [0, 0, 0];
        const [rx, ry, rz] = at.rotation || [0, 0, 0];
        h.holder.position.set(x * k, y * k, z * k);
        h.holder.rotation.set(rx * DEG, ry * DEG, rz * DEG, 'XYZ');
        h.holder.scale.setScalar((at.scale || 1) * k);
        h.at = at;
      }
      h.frame.visible = true;
      this.fireCheck(h, at, by, dt);
      if (h === base && p.item) this.fitted(p, h, at, by);
      this.animate(h, at, by, dt);
      if (at.back_bone) this.backpack(h, at);
      if (h.spring) { h.frame.updateMatrixWorld(true); h.spring.step(dt, !!h.breakable?.limp); }
      h.breakable?.step(dt);
    }
    for (const p of this.list) {
      const h = this.held.get(p.name);
      if (h?.mags && !h.frame?.visible) for (const m of h.mags.values()) m.frame.visible = false;
    }
    this.mountParts();
  }

  // Worn gun parts (kind "attachment") on the shown gun that has their socket: the part's own `mount` node on the
  // gun's socket node (the store re-axes a part to the gun frame and sets its mount origin), so it moves with the gun.
  // The gun then fires through it: its own muzzle node, the flash hidden, its suppressed sounds (wornParts).
  mountParts() {
    const guns = this.list.filter((g) => g.item?.weapon && g.item.sockets && this.worn.includes(g.name));
    // The owner's own fitted parts (app.js ownerParts) stay; the agent's worn ones are found again each frame.
    for (const g of guns) { g.item.worn_parts = (g.item.worn_parts || []).filter((x) => x.owner); const gh = this.held.get(g.name), r = gh && (gh.fit?.root || gh.obj); if (r) coverFor(r, g.item, 'sight', false); }
    for (const p of this.list) {
      const sock = partSocket(p), h = this.held.get(p.name);
      if (!sock || !h?.frame) continue;
      if (!this.worn.includes(p.name)) continue;
      let on = null;
      for (const g of guns) {
        const gh = this.held.get(g.name);
        if (!gh?.frame?.visible || !g.item.sockets[sock]) continue;
        const root = gh.fit?.root || gh.obj, n = root && partNode(root, g.item, sock);
        if (n) { on = { g, n }; coverFor(root, g.item, sock, true); break; }
      }
      if (!on) { h.frame.visible = false; continue; }
      if (h.frame.parent !== on.n) { on.n.add(h.frame); h.frame.rotation.set(0, 0, 0); h.frame.position.set(0, 0, 0); h.frame.scale.set(1, 1, 1); }
      if (h.mountedOn !== on.n) {
        const m = h.obj.getObjectByName('mount');
        h.holder.position.set(0, 0, 0); h.holder.rotation.set(0, 0, 0); h.holder.scale.setScalar(1); h.at = null;
        if (m) { h.obj.updateMatrixWorld(true); const inv = new THREE.Matrix4().copy(h.obj.matrixWorld).invert().multiply(m.matrixWorld); const pos = new THREE.Vector3(), q = new THREE.Quaternion(), k = new THREE.Vector3(); inv.decompose(pos, q, k); const back = new THREE.Matrix4().compose(pos, q, new THREE.Vector3(1, 1, 1)).invert(); back.decompose(h.holder.position, h.holder.quaternion, k); }
        h.obj.userData.part = sock;
        h.mountedOn = on.n;
      }
      h.frame.visible = true;
      if (!on.g.item.worn_parts.some((x) => x.prop === p.name)) on.g.item.worn_parts.push({ socket: sock, def: p.name, prop: p.name, effects: partEffects(p, sock) });
    }
  }

  // A store weapon fitted to this body (store 0.103): its fitted model in place of the plain one (its slide or carrier a
  // node of its own), and the clip's mechanics each frame: that node along its track (locked back on an empty
  // magazine), the loaded magazine shown or not, the spare and dropped magazines on their tracks.
  fitted(p, h, at, by) {
    // The body's fitted model, or the clip's own (the MAC-10's SMG hold, #3910 9372: stock out and a front strap, a
    // gun file of its own with its own magazine region and mechanisms). Each is made once and kept: going between
    // the holds swaps them at once.
    const all = this.hash && p.fits?.[this.hash];
    const own = at.model && p.item.fx_files?.includes(at.model) ? at.model : null;
    const fit = own ? { model: own, ...(all?.models?.[own] || {}) } : all?.weapon;
    const want = own || (fit?.model && p.item.fx_files?.includes(fit.model) ? fit.model : null);
    if (h.fitWant !== want) {
      h.fitWant = want;
      if (!h.baseKids) h.baseKids = [...h.obj.children];
      h.fitMade ||= new Map();
      const swap = (kids) => { for (const c of [...h.obj.children]) h.obj.remove(c); for (const c of kids) h.obj.add(c); h.turned = new Set(); };
      const use = (f) => { swap([f.root]); h.fit = f; showParts(p.name, p.item, f.root); };
      if (!want) { swap(h.baseKids); h.fit = null; } else if (h.fitMade.has(want)) use(h.fitMade.get(want)); else {
        loadFx(p.name, want).then((root) => {
          if (!h.obj) return;
          const c = copyOf(root);
          c.userData.prop = p.name;
          if (looks.has(p.name)) dress(p.name, c, looks.get(p.name)).catch((e) => console.warn(`${p.name}: fitted parts or skin: ${e.message}`));
          const f = { root: c, rest: new Map(), cut: new Map() };
          h.fitMade.set(want, f);
          if (h.fitWant === want) use(f);
        }).catch((e) => { h.fitWant = undefined; this.report('prop_failed', `${p.name} fitted model: ${e.message}`); });
      }
    }
    const f = h.fit;
    const mech = at.mech || {};
    const t = typeof by?.t === 'number' ? by.t : null;
    const name = by?.name || '';
    // A reload clip starting: the weapon's magazine refills as the clip plays it (weaponfx's reload).
    const reloading = /-reload$/.test(name);
    if (reloading && t !== null && (h.mechT === null || h.mechT === undefined || h.mechT > t || h.mechClip !== name)) this.onReload?.(h.obj);
    // A reload clip played through: the magazine is full (a render measured the count staying at 0 after it: every later
    // shot then showed the slide locked back, the owner 2026-12-10).
    if (h.mechClip && /-reload$/.test(h.mechClip) && h.mechClip !== name) this.onReloaded?.(h.obj);
    // A tube-fed gun's shell clips (#3910 9357): a round in as the hand seats each shell (`load_at`: reload_shell's
    // seat, once a pass of its loop; reload_empty's shell into the chamber).
    if (t !== null && Array.isArray(at.load_at) && /-reload_(shell|empty)$/.test(name)) {
      const prev = h.mechClip === name && typeof h.mechT === 'number' ? h.mechT : -1;
      for (const x of at.load_at) if (prev <= t ? prev < x && t >= x : prev < x || t >= x) this.onShell?.(h.obj);
    }
    h.mechT = t; h.mechClip = name;
    // The weapon's own track on its placement's bone (the AKM's reload moves the rifle against the chest): the holder
    // follows it; the next placement puts it back (update() sets a new one when `at` changes).
    if (Array.isArray(mech.track) && mech.track.length > 1 && t !== null) {
      const k = trackAt(mech.track, t);
      const s = at.scale || 1;
      h.holder.position.set(k[1], k[2], k[3]);
      h.holder.rotation.set(k[4] * DEG, k[5] * DEG, k[6] * DEG, 'XYZ');
      h.holder.scale.setScalar(s);
      h.at = null;
    }
    if (!f) return;
    const empty = (this.rounds?.(h.obj) ?? 1) <= 0;
    // Moving nodes: the clip's track, else rest; a mechanism that locks on empty stays back after the last round.
    const nodes = { ...Object.fromEntries(Object.entries(fit?.mechanisms || {}).map(([, m]) => [m.node, { axis: m.axis, keys: null, travel: m.travel_m, lock: m.lock_on_empty }])) };
    // A hinged part (BnB #4784 731: a bipod's legs, a fire selector, a folding stock): kind "rotate", turned by its
    // track's angle (degrees, linear between keys) about axis through pivot_m, both in the weapon's space; 0 = its rest.
    for (const [k, tr] of Object.entries(mech.nodes || {})) {
      const n = tr.node || k;
      if (tr.kind === 'rotate') nodes[n] = { rotate: true, axis: tr.axis, pivot: tr.pivot_m, keys: tr.track || tr.keys };
      else nodes[n] = { ...(nodes[n] || {}), axis: tr.axis, keys: tr.keys };
    }
    // One that turned in the last clip and has no track in this one goes back to its rest.
    for (const node of h.turned || []) if (!Object.entries(nodes).some(([n, m]) => m.rotate && f.root.getObjectByName(n) === node)) rotateNode(f, node, [0, 1, 0], [0, 0, 0], 0);
    h.turned = new Set();
    for (const [n, m] of Object.entries(nodes)) {
      const node = f.root.getObjectByName(n);
      if (!node || !Array.isArray(m.axis)) continue;
      if (m.rotate) { rotateNode(f, node, m.axis, m.pivot, m.keys && t !== null ? track1(m.keys, t) : 0); h.turned.add(node); continue; }
      let d = m.keys && t !== null ? trackPeak(m.keys, t) : 0;
      if (m.lock && empty && !reloading) d = Math.max(d, m.travel || 0);
      slideNode(f, node, m.axis, d);
    }
    // Mesh regions a clip shows only in windows (the loaded magazine out between drop and seat).
    for (const [n, r] of Object.entries(fit?.regions || {})) {
      const w = mech.vis?.[n];
      const show = !w || t === null || w.some(([a, b]) => t >= a && t <= b);
      cutRegion(f, n, r, !show);
    }
    // The clip's other props (magazines): their own models on a bone, along their tracks, in their windows.
    h.mags ||= new Map();
    for (const [n, m] of h.mags) if (!mech.props?.[n]) m.frame.visible = false;
    for (const [n, pr] of Object.entries(mech.props || {})) {
      let m = h.mags.get(n);
      const show = t !== null && pr.visible?.some(([a, b]) => t >= a && t <= b) && pr.model && p.item.fx_files?.includes(pr.model);
      if (!show) { if (m) m.frame.visible = false; continue; }
      if (!m || m.model !== pr.model) {
        if (m) m.frame.parent?.remove(m.frame);
        m = { model: pr.model, frame: new THREE.Group(), holder: new THREE.Group() };
        m.frame.add(m.holder);
        m.frame.userData.notBody = true;
        h.mags.set(n, m);
        loadFx(p.name, pr.model).then((root) => { if (h.mags.get(n) === m) m.holder.add(root.clone(true)); }).catch(() => {});
      }
      const bone = this.vrm.humanoid?.getNormalizedBoneNode(pr.bone);
      if (!bone) { m.frame.visible = false; continue; }
      if (m.frame.parent !== bone) { bone.add(m.frame); m.frame.rotation.set(0, this.flip ? Math.PI : 0, 0); }
      const k = trackAt(pr.track, t);
      m.holder.position.set(k[1], k[2], k[3]);
      m.holder.rotation.set(k[4] * DEG, k[5] * DEG, k[6] * DEG, 'XYZ');
      m.frame.visible = true;
    }
  }

  // The avatar's own frame in the world: its root, turned half a circle on a VRM 0.x model (which faces -Z), so +x is
  // always the avatar's left and +Z its forward.
  avatarFrame() {
    const sc = this.vrm.scene;
    sc.updateWorldMatrix(true, false);
    const pos = new THREE.Vector3(), q = new THREE.Quaternion(), k = new THREE.Vector3();
    sc.matrixWorld.decompose(pos, q, k);
    if (this.flip) q.multiply(FLIP_Q);
    return new THREE.Matrix4().compose(pos, q, new THREE.Vector3(1, 1, 1));
  }

  // A backpack weapon (a placement with back_bone, the GLB root's extras.hose_constraint), exactly as Bots & Borgs
  // films it (llms.txt, Playing a weapon > Backpack flamethrower). After the clip's pose for this frame: the wand stays
  // in the hand as placed (WAND); the tank goes on the back bone, turned with it from rest (TANK); the nine hose joints
  // blend between the two and keep outside the body on the right. Only joint transforms are written, never the mesh.
  backpack(h, at) {
    const root = h.fit?.root || h.obj;
    if (!root) return;
    if (h.bp?.root !== root) {
      let w = null;
      root.traverse((o) => { if (!w && o.userData?.hose_constraint) w = o; });
      const hc = w?.userData.hose_constraint;
      const wand = w?.getObjectByName('wand'), tank = w?.getObjectByName('tank-backpack');
      const back = tank?.getObjectByName('back');
      const joints = Array.isArray(hc?.frames) ? hc.frames.map((f, i) => w.getObjectByName(`hose-${i}`)) : [];
      h.bp = wand && tank && back && joints.length && joints.every(Boolean)
        ? { root, hc, wand, tank, joints, S: back.position.clone(), tankQ: w.quaternion.clone().multiply(tank.quaternion) }
        : { root, none: true };
    }
    const bp = h.bp;
    if (bp.none) return;
    const hb = this.vrm.humanoid;
    const bone = hb?.getNormalizedBoneNode(at.back_bone) || hb?.getNormalizedBoneNode('chest');
    if (!bone) return;
    h.frame.updateWorldMatrix(true, true);
    const v = () => new THREE.Vector3(), q4 = () => new THREE.Quaternion();
    // WAND: as placed under the hand. Its scale (the author mesh's normalisation times the placement's) is the scale
    // inside both matrices.
    const WAND = bp.wand.matrixWorld.clone();
    const wq = q4(), ws = v();
    WAND.decompose(v(), wq, ws);
    const s = ws.x;
    // TANK: the back bone's turn from rest (a normalized bone rests unturned in the avatar's frame) times the tank's rest
    // turn in the GLB; its "back" socket at the bone + that turn x back_position.
    const bq = bone.getWorldQuaternion(q4());
    if (this.flip) bq.multiply(FLIP_Q);
    const tq = bq.clone().multiply(bp.tankQ);
    const bp3 = Array.isArray(at.back_position) ? at.back_position : [0, -0.06, -0.18];
    const point = bone.getWorldPosition(v()).add(new THREE.Vector3(...bp3).applyQuaternion(bq));
    const tt = point.sub(bp.S.clone().multiplyScalar(s).applyQuaternion(tq));
    const TANK = new THREE.Matrix4().compose(tt, tq, new THREE.Vector3(s, s, s));
    const put = (node, world) => {
      node.parent.updateWorldMatrix(true, false);
      new THREE.Matrix4().copy(node.parent.matrixWorld).invert().multiply(world).decompose(node.position, node.quaternion, node.scale);
      node.updateMatrixWorld(true);
    };
    put(bp.tank, TANK);
    // The hose: each joint's centre blended tank to wand, its turn slerped (the shortest arc) with the scale divided out
    // and put back, and kept outside the body on the right.
    const frame = this.avatarFrame(), inv = frame.clone().invert();
    const hips = hb.getNormalizedBoneNode('hips')?.getWorldPosition(v()).applyMatrix4(inv);
    const flankX = (hips ? hips.x : 0) - this.armSpan - 0.18;
    bp.hc.frames.forEach((f, i) => {
      const c = new THREE.Vector3(...(Array.isArray(f.source_center) ? f.source_center : [0, 0, 0]));
      const mix = Math.min(1, Math.max(0, +f.mix || 0));
      const d = c.clone().applyMatrix4(TANK).lerp(c.clone().applyMatrix4(WAND), mix);
      const route = Math.max(0, (i - 1) / 7);
      const pull = Math.sqrt(Math.max(0, Math.sin(Math.PI * route)));
      if (pull > 0) {
        const a = d.clone().applyMatrix4(inv);
        a.x -= Math.max(0, a.x - flankX) * pull;
        d.copy(a.applyMatrix4(frame));
      }
      const jq = tq.clone().slerp(wq, mix);
      const jt = d.sub(c.clone().multiplyScalar(s).applyQuaternion(jq));
      put(bp.joints[i], new THREE.Matrix4().compose(jt, jq, new THREE.Vector3(s, s, s)));
    });
  }

  // A fire clip (fire, shoot) on a prop with a muzzle shoots at the placement's fire_at seconds, else its prop_anim's
  // times, else 0.1 s in, each pass (#4784 305). A held laser beams by itself (fx.js).
  fireCheck(h, at, by, dt) {
    const t = typeof by?.t === 'number' ? by.t : null;
    // A clip just started (another clip, or this one from its start again): from before 0, so a fire event at 0 counts.
    const fresh = h.fireClip !== by?.name || h.fireT === null || h.fireT === undefined || h.fireT > t;
    const prev = fresh ? -1e-6 : h.fireT;
    h.fireT = t; h.fireClip = by?.name;
    // A store weapon's handling clip (weapon-<id>-<stance>-<action>) with its own fire times fires at them, auto too.
    if (t === null || !this.onFire || !((Array.isArray(at.fire_at) && /^weapon-/.test(by.name || '')) || /(^|[-_])(fire|shoot|shot)([-_]|$)/i.test(by.name || ''))) return;
    // A spin-up or spin-down clip (fire_start, fire_end) fires only at its own fire times: by default none (the
    // minigun's spin-down fired a round after the fight, #4784 716).
    if (!Array.isArray(at.fire_at) && /fire_(start|end)$/.test(by.name || '')) return;
    const times = [].concat(at.fire_at ?? at.prop_anim?.at ?? 0.1).filter((x) => typeof x === 'number');
    const crossed = times.some((x) => x > prev && x <= t);
    if (crossed) this.onFire(h.obj, by?.name || "");
  }

  // The prop's own animations while it shows: prop_loop loops for as long as it shows; prop_anim plays once
  // each time the clip passes one of its `at` times (a page flipping at 2.5 s and 6 s).
  animate(h, at, by, dt) {
    if (!h.mixer) return;
    const clip = (name) => h.anims.find((c) => c.name === name);
    const want = at?.prop_loop?.name || null;
    if (h.loop && h.loop.getClip().name !== want) { h.loop.stop(); h.loop = null; }
    if (want && !h.loop && clip(want)) { h.loop = h.mixer.clipAction(clip(want)); h.loop.setLoop(THREE.LoopRepeat, Infinity).play(); }
    const t = typeof by?.t === 'number' ? by.t : null;
    if (at?.prop_anim?.name && Array.isArray(at.prop_anim.at) && t !== null && clip(at.prop_anim.name)) {
      const prev = h.lastT;
      // Crossed since the last frame (a looping clip that wrapped counts from 0 again).
      const crossed = at.prop_anim.at.some((x) => (prev === null || prev > t) ? (x <= t && x > t - Math.max(dt, 1e-3)) : (x > prev && x <= t));
      if (crossed) {
        const act = h.mixer.clipAction(clip(at.prop_anim.name));
        act.setLoop(THREE.LoopOnce, 1); act.clampWhenFinished = true; act.reset().play();
      }
    }
    h.lastT = at ? t : null;
    if (at) h.mixer.update(dt);
  }

  dispose() {
    for (const n of [...this.held.keys()]) this.drop(n);
    this.floor.parent?.remove(this.floor);
  }
}
