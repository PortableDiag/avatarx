// A 3D set (bnb-set/1): a room or a 360 scene the avatar stands in. It is moved so its mark lies where the
// avatar already stands, facing the way it faces: nothing else on the page has to know where it is.
// - the set's own lights light the body (a set without any keeps the page's);
// - the camera stays inside the set's limits, and walls it names step aside when the camera is behind them;
// - a soft patch of shadow keeps the feet on the floor.
import * as THREE from 'three';
import { litByTorch } from './torch.js';
const moverC = new THREE.Vector3();
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';
// Rays against a room go through a tree of its triangles, not every one of them (#4784 589/591: Big Rock Lake is
// 190,000 triangles; every body's walk casts eight rays a frame, and the enemies' too: the frame stalls were these).
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;
// A bounds tree over packed positions (interleaved, or quantized int16 normalized: KHR_mesh_quantization) came out
// wrong, and a ray through it met nothing: the Proving Ground's terrain was no ground, its vehicles fell through and
// the agent could not drive off the garage floor (the owner, 2026-12-21, "fell off the edge of the room"). Such a
// geometry's positions are made plain floats first (a copy; the shape is the same).
function bvh(geo) {
  if (!geo || geo.boundsTree || geo.index === undefined) return;
  const pa = geo.attributes.position;
  if (pa && (pa.isInterleavedBufferAttribute || pa.normalized || !(pa.array instanceof Float32Array))) {
    const f = new Float32Array(pa.count * 3);
    for (let i = 0; i < pa.count; i++) { f[i * 3] = pa.getX(i); f[i * 3 + 1] = pa.getY(i); f[i * 3 + 2] = pa.getZ(i); }
    geo.setAttribute('position', new THREE.BufferAttribute(f, 3));
    geo.computeBoundingBox(); geo.computeBoundingSphere();
  }
  try { geo.computeBoundsTree(); } catch { /* left to the plain cast */ }
}

import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { roomLoader, prepRoom, lightTextures } from './gltf.js';

const RAD = Math.PI / 180;

/** A yaw (any degrees) inside [a, b]; a > b wraps past 180. */
export function inRange(yaw, [a, b]) {
  const y = ((yaw + 180) % 360 + 360) % 360 - 180;
  return a <= b ? y >= a && y <= b : y >= a || y <= b;
}

/** What a set's loop says at t seconds (BnB #3910 6035): a UV shift, a brightness or a distance along its axis. */
export function loopAt(l, t) {
  if (l.type === 'frames') {
    const k = Math.floor(t * Math.min(12, l.fps)) % l.count;
    return [(k % l.cols) * l.du, Math.floor(k / l.cols) * l.dv];
  }
  const turn = 2 * Math.PI * (t / Math.max(0.5, l.period_s) + (l.phase || 0));  // never faster than twice a second
  if (l.type === 'swing') return Math.min(25, l.angle_deg) * RAD * Math.sin(2 * Math.PI * (t / Math.max(3, l.period_s) + (l.phase || 0)));
  return l.type === 'pulse' ? l.min + (l.max - l.min) * (0.5 - 0.5 * Math.cos(turn)) : l.amount_m * Math.sin(turn);
}

/** A mark more than 5 cm over the floor stands on what is there (a table top, BnB #3910 8153): how far up. */
// Above or below the room's floor (BnB #3910 9018: levels under the Farmhouse, marks at -4.2, -9.4, -20.5 m).
export function raised(m, floor) { const up = (m.position?.[1] ?? floor) - floor; return Math.abs(up) > 0.05 ? up : 0; }

/** A mark's camera limits, its heights over the room's floor. A set on raised ground (the owner, 2026-12-22: the
 *  Proving Ground, its floor at 5.65 m, gave 6.85 to 8.05 m: his own feet's height and a bit, and the page put the
 *  camera 7 m over him looking straight down, "only a birds eye view") may give them as heights in the set's own
 *  frame: a low end from the mark's own height to 3 m over it is read that way. */
export function camLimits(doc, m) {
  const c = m && doc?.camera?.[m.id];
  if (!c?.height_m) return c || null;
  const floor = +doc.floor_y || 0, y = m.position?.[1] ?? floor, [lo, hi] = c.height_m;
  if (Math.abs(floor) > 0.5 && lo >= y - 0.05 && lo - y <= 3) return { ...c, height_m: [lo - floor, hi - floor], absolute: true };
  return c;
}

/** A set's floors (#4784 508: storeys inside its buildings) as marks to stand on, apart from its own marks: each
 *  with its name (building, label) and a camera framing for indoors unless it brings its own. */
// A path loop's course (BnB #4784 524): a closed uniform Catmull-Rom curve through its points, walked by the share of
// its length; the node is built at points[0] facing along the curve there.
export function pathCourse(l, toLocal = (p) => new THREE.Vector3(...p)) {
  const pts = l.points.map(toLocal);
  const curve = new THREE.CatmullRomCurve3(pts, true, 'catmullrom', 0.5);
  const yaw = (u) => { const d = curve.getTangentAt(u); return Math.atan2(d.x, d.z); };
  return { curve, p0: pts[0].clone(), yaw0: yaw(0), yaw, period: Math.min(600, Math.max(10, l.period_s)), phase: l.phase || 0 };
}
const UP = new THREE.Vector3(0, 1, 0);
// Where the node is at time t: turned about the vertical through points[0] by its heading, then carried along.
export function pathPose(c, at, t, node) {
  const u = (((t / c.period + c.phase) % 1) + 1) % 1;
  const turn = c.yaw(u) - c.yaw0;
  node.quaternion.setFromAxisAngle(UP, turn);
  node.matrixAutoUpdate = true; node.position.copy(at).sub(c.p0).applyAxisAngle(UP, turn).add(c.curve.getPointAt(u));
  return u;
}

export function withFloors(doc) {
  const floors = Array.isArray(doc?.floors) ? doc.floors : [];
  if (!floors.length) return doc;
  const marks = [...doc.marks], camera = { ...doc.camera }, labels = { ...(doc.labels || {}) };
  for (const f of floors) {
    if (marks.some((m) => m.id === f.id)) continue;
    const name = f.building ? `${f.building}, ${f.label}` : f.label, y = f.position[1];
    marks.push({ id: f.id, use: ['stand'], position: f.position, facing_deg: f.facing_deg || 0, clear_radius_m: 0.5, floor: { label: f.label, building: f.building || '', name } });
    camera[f.id] = f.camera || { arc_deg: [-180, 180], distance_m: [0.6, 2.4], height_m: [y + 0.4, y + 2.1] };
    labels[f.id] = { ...(labels[f.id] || {}), label: name };
  }
  return { ...doc, marks, camera, labels };
}

/** The mark to stand on: main, or the first. */
export function mainMark(doc) { return doc.marks.find((m) => m.id === 'main') || doc.marks[0]; }

/** Where a light stands, in the set's own directions (+Z = front at facing 0, +X = the avatar's left there). */
export function lightFrom(doc, light) {
  if (doc.kind !== 'equirect') return new THREE.Vector3(...light.from);
  const yaw = (180 - (light.at_deg[0] - doc.front_deg)) * RAD, up = light.at_deg[1] * RAD;
  return new THREE.Vector3(Math.sin(yaw) * Math.cos(up), Math.sin(up), Math.cos(yaw) * Math.cos(up)).multiplyScalar(8);
}

/**
 * What a 360 picture lies on: the floor, flat out to ground_radius, then a half sphere of that same radius round
 * the mark; projected from the eye (BnB #3910 5943). The picture's column `front` (+ = to the right) is at -Z.
 */
export function panorama(eye, r, front, cols = 192) {
  // Rows from the zenith down: even in angle to the rim, then even in distance, so the floor is not smeared.
  const rim = Math.atan2(eye, r), rows = [];
  for (let i = 0; i <= 64; i++) rows.push(Math.PI / 2 - (Math.PI / 2 + rim) * i / 64);
  for (let i = 1; i <= 64; i++) rows.push(-Math.atan2(eye, r * (1 - i / 64)));
  const pos = [], uv = [], idx = [];
  for (const up of rows) {
    for (let c = 0; c <= cols; c++) {
      const a = (c / cols - 0.5) * 2 * Math.PI - front * RAD, dy = Math.sin(up), dx = Math.sin(a) * Math.cos(up), dz = -Math.cos(a) * Math.cos(up);
      const t = up < -rim - 1e-9 ? eye / -dy : -eye * dy + Math.sqrt(Math.max(0, eye * eye * dy * dy - eye * eye + r * r));
      pos.push(dx * t, Math.max(0, eye + dy * t), dz * t);
      uv.push(c / cols, 0.5 + up / Math.PI);
    }
  }
  const w = cols + 1;
  for (let y = 0; y < rows.length - 1; y++) {
    for (let c = 0; c < cols; c++) { const k = y * w + c; idx.push(k, k + w, k + 1, k + 1, k + w, k + w + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/** The camera distance and opening that keep a framing made for `dist` inside the set's limits. */
export function fitDistance(dist, fov, [lo, hi]) {
  const d = Math.min(hi, Math.max(lo, dist));
  if (d === dist) return { dist: d, fov };
  return { dist: d, fov: Math.min(75, 2 * Math.atan(Math.tan(fov * RAD / 2) * dist / d) / RAD) };
}

function shadowPatch() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d'), r = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  r.addColorStop(0, 'rgba(0,0,0,0.5)'); r.addColorStop(0.45, 'rgba(0,0,0,0.26)'); r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.004;
  m.renderOrder = 1;
  return m;
}

// --- live surfaces (BnB #3910 8200) ---------------------------------------------------------------------------
// A shader is a SaverX-style `mainImage(out vec4, in vec2)` in GLSL ES 3.00, drawn on a named node of the room, with
// iTime, iResolution (the node's picture size) and any uniforms the set gives; its `audio` names uniforms that carry
// the page's sound bands. One that does not compile here keeps the node's baked look, and is reported, never black.
function glslType(v) { return Array.isArray(v) ? `vec${v.length}` : 'float'; }
function declared(code, name) { return new RegExp(`\\buniform\\s+\\w+\\s+${name}\\b`).test(code); }
export function shaderBody(code, sh) {
  const want = { iTime: 'float', iResolution: 'vec3' };
  for (const [k, v] of Object.entries(sh.uniforms || {})) want[k] = glslType(v);
  for (const u of Object.values(sh.audio || {})) want[u] = 'float';
  const decls = Object.entries(want).filter(([k]) => !declared(code, k)).map(([k, t]) => `uniform ${t} ${k};`).join('\n');
  return `${decls}\nvarying vec2 vUv;\n${code}\n`;
}
let scratch = null;
/** Does it compile? In a scratch WebGL2 context, as the page will build it; '' when it does, else the log. */
export function shaderError(code, sh) {
  if (!/\bmainImage\s*\(/.test(code)) return 'no mainImage(out vec4, in vec2)';
  scratch ||= document.createElement('canvas').getContext('webgl2');
  if (!scratch) return 'this browser has no WebGL2';
  const body = shaderBody(code, sh).replace(/\bvarying\b/g, 'in');
  const src = `#version 300 es\nprecision highp float;\nprecision highp int;\n${body}out vec4 o_;\nvoid main() { vec4 c = vec4(0.0); mainImage(c, vUv * iResolution.xy); o_ = c; }\n`;
  const s = scratch.createShader(scratch.FRAGMENT_SHADER);
  scratch.shaderSource(s, src);
  scratch.compileShader(s);
  const ok = scratch.getShaderParameter(s, scratch.COMPILE_STATUS);
  const log = ok ? '' : (scratch.getShaderInfoLog(s) || 'it did not compile').trim().slice(0, 300);
  scratch.deleteShader(s);
  return log;
}
// Drawn once a frame into a picture, which the node then shows: drawn on the node itself it ran once per screen pixel
// it covered, so its cost had no ceiling as the camera came close (the store's Cosmic Claw over a whole OnePlus 12
// screen: 35 ms a frame, twice the budget). The picture is as big as the node shows on screen (re-measured twice a
// second, in steps), in the node's picture's shape, its long side 256 px to SHADER_MAX: 768 on a touch device (about
// 8 ms on that phone), 2048 elsewhere; in a headset, SHADER_MAX.
const SHADER_MAX = matchMedia?.('(pointer: coarse)').matches ? 768 : 2048;
const STEPS = [256, 384, 512, 768, 1024, 1536, 2048];
function sizeFor(shape, long) {
  const want = STEPS.find((x) => x >= Math.min(SHADER_MAX, long)) || SHADER_MAX, k = Math.min(SHADER_MAX, want) / Math.max(shape[0], shape[1], 1);
  return [Math.max(1, Math.round(shape[0] * k)), Math.max(1, Math.round(shape[1] * k))];
}
// uv: the part of the texture the node's faces use, {lo, hi}: a sprite sheet's frame is a small patch of it (the Cosmic
// Claw's window, 7% x 10%), so the picture covers that patch alone; iResolution and fragCoord stay the texture's, so the
// shader draws exactly what it drew on the node.
function shaderSurface(code, sh, size, uv) {
  const shape = [size[0] * (uv.hi[0] - uv.lo[0]), size[1] * (uv.hi[1] - uv.lo[1])];
  const [w, h] = sizeFor(shape, 512);
  const lo = { value: new THREE.Vector2(...uv.lo) }, hi = { value: new THREE.Vector2(...uv.hi) };
  const uniforms = { iTime: { value: 0 }, iResolution: { value: new THREE.Vector3(size[0], size[1], 1) }, uvLo_: lo, uvHi_: hi };
  for (const [k2, v] of Object.entries(sh.uniforms || {})) uniforms[k2] = { value: Array.isArray(v) ? new THREE[`Vector${v.length}`](...v) : v };
  for (const u of Object.values(sh.audio || {})) uniforms[u] = { value: 0 };
  const mat = new THREE.ShaderMaterial({
    uniforms, depthTest: false, depthWrite: false,
    vertexShader: 'uniform vec2 uvLo_;\nuniform vec2 uvHi_;\nvarying vec2 vUv;\nvoid main() { vUv = mix(uvLo_, uvHi_, uv); gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `${shaderBody(code, sh)}void main() { vec4 c = vec4(0.0); mainImage(c, vUv * iResolution.xy); gl_FragColor = vec4(c.rgb, 1.0); }`,
  });
  const rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  const quad = new THREE.Scene();
  quad.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat));
  // The node shows the picture as it was drawn: no colour conversion, as when the shader drew on the node itself.
  const show = new THREE.ShaderMaterial({
    uniforms: { map: { value: rt.texture }, uvLo_: lo, uvHi_: hi }, side: THREE.DoubleSide,
    // With the page's logarithmic depth (app.js): its depth written the same way, or it sorts wrong against the room.
    vertexShader: '#include <common>\n#include <logdepthbuf_pars_vertex>\nvarying vec2 vUv;\nvoid main() {\nvUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);\n#include <logdepthbuf_vertex>\n}',
    fragmentShader: '#include <logdepthbuf_pars_fragment>\nuniform sampler2D map;\nuniform vec2 uvLo_;\nuniform vec2 uvHi_;\nvarying vec2 vUv;\nvoid main() {\n#include <logdepthbuf_fragment>\ngl_FragColor = vec4(texture2D(map, (vUv - uvLo_) / (uvHi_ - uvLo_)).rgb, 1.0);\n}',
  });
  return { mat, rt, quad, show, size: [w, h], shape, nextSize: 0 };
}
const quadCam = new THREE.Camera();
function dropShaders(list) {
  for (const x of list || []) { x.rt?.dispose(); x.mat?.dispose(); x.quad?.children[0]?.geometry.dispose(); x.show?.dispose(); }
}
/** How much a loop moves with the sound: 1 in silence, up to 1 + its gains with every band full. */
export function audioGain(audio, bands) {
  if (!audio || !bands) return 1;
  let g = 1;
  for (const [k, v] of Object.entries(audio)) g += (Number(v) || 0) * (bands[k] || 0);
  return g;
}

import { build as buildDungeon, buildKit, kitPieces, layout as dungeonLayout } from './dungeon.js';
import { build as buildSafari } from './safari.js';
import { build as buildForest, layout as forestLayout } from './forest.js';

// A room's frame that recomputes all its parts only when it has itself moved, and is walked by forced calls once a frame (the owner, 2026-12-23: the
// Proving Ground under 10 fps in VR on his VR PC). Some fifteen per-frame callers asked for updateMatrixWorld(true) on
// it: its 4452 parts recomputed several times a frame, 6 ms of every frame with nothing else going on.
// Anything put in such a room, at any depth (the room's model placed in it, a kit piece, a wreck's piece put back):
// its own subtree is brought up to date there and then, so a part frozen before it got there still gets its place.
let steadyHooked = false;
function hookSteady() {
  if (steadyHooked) return;
  steadyHooked = true;
  const P = THREE.Object3D.prototype, add = P.add;
  const steady = (o) => { for (let x = o; x; x = x.parent) if (x.userData?.steady) return true; return false; };
  P.add = function (...objs) {
    const r = add.apply(this, objs);
    if (steady(this)) for (const o of objs) if (o && o !== this && o.parent === this) o.updateMatrixWorld(true);
    return r;
  };
}
/** Tests: how many parts under a room hold a world matrix a full update would change (should be 0). */
export function staleMatrices(world) {
  const was = new Map(); world.traverse((o) => was.set(o, o.matrixWorld.clone()));
  THREE.Object3D.prototype.updateMatrixWorld.call(world, true);
  let n = 0; for (const [o, m] of was) { const a = m.elements, b = o.matrixWorld.elements; for (let i = 0; i < 16; i++) if (Math.abs(a[i] - b[i]) > 1e-4) { n++; break; } }
  return n;
}
let steadyNo = 0, worldMoves = 0;
/** Tests: how many times a room's world matrix changed (each one a walk of all its parts). */
export const worldMoved = () => worldMoves;
/** Called once at the start of each frame (app.js). */
export function steadyFrame() { steadyNo++; }
function steadyWorld(world) {
  hookSteady();
  world.userData.steady = true;
  let key = null, walked = -1;
  world.updateMatrixWorld = function (force) {
    if (this.matrixAutoUpdate) this.updateMatrix();
    if (this.parent) this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix); else this.matrixWorld.copy(this.matrix);
    this.matrixWorldNeedsUpdate = false;
    const e = this.matrixWorld.elements;
    let moved = !key;
    if (key) for (let i = 0; i < 16; i++) if (e[i] !== key[i]) { moved = true; break; }
    if (moved) { key = e.slice(); worldMoves++; }
    // Moved: every part, as a forced update did. Else a forced call walks it once a frame (what changed under it, as
    // three does unforced): walking its 6000 parts was itself the cost, some fifteen times a frame. The renderer's
    // own (unforced) pass before it draws still walks it, so what it draws is current.
    if (!moved && force && walked === steadyNo) return;
    if (force) walked = steadyNo;
    for (const c of this.children) c.updateMatrixWorld(moved);
  };
}

// A collision mesh that is ground or a wall (collision_*), not a water collider (collision_water_*).
const WATER_COLLIDER = /^(collision|collider|col)[_ -]water/i;
function groundCollider(o) {
  if (!o.userData.collider) return false;
  for (let q = o; q; q = q.parent) if (WATER_COLLIDER.test(q.name || '')) return false;
  return true;
}

// The still pieces of a room in one draw each per material and 32 m square (see the room's load). Returns counts.
function batchStatic(room, named, units = new Set()) {
  const CELL = 64, keep = /water|lake|sea|ocean|river|leaf|leaves|foliage|grass|tree|bush|lamp|light|bulb|neon|glass|window|sky|door|flag|smoke|fire|sign/i;
  room.updateMatrixWorld(true);
  const groups = new Map(), drop = [], skip = {};
  // Where it may join others: the room (a still piece), or the one destructible's node it is in (they show, hide and
  // break as one: a car's 10-50 parts become one a material); never anything else the set names, never a piece that
  // flies alone.
  const home = (o) => {
    for (let x = o; x && x !== room; x = x.parent) {
      const nm = x.userData?.name ?? x.name;
      if (units.has(nm) || units.has(x.name)) return x === o ? null : x;
      if (named.has(x.name) || named.has(x.userData?.name)) return null;
      if (x.matrixAutoUpdate) return null;
    }
    return room;
  };
  let before = 0;
  room.traverse((o) => {
    if (!o.isMesh) return;
    before++;
    const why = (k) => { skip[k] = (skip[k] || 0) + 1; };
    if (o.userData.collider) return why('collider');
    if (o.isSkinnedMesh || o.isInstancedMesh || o.morphTargetInfluences || Array.isArray(o.material)) return why('kind');
    const m = o.material, g = o.geometry;
    if (!m || !g?.attributes?.position || m.userData?.sky || m.side === THREE.BackSide) return why('material');
    const u = home(o);
    if (!u) return why('live');
    // See-through: only inside one unit (a car's windows), never across the room (their order behind each other).
    if ((m.transparent || m.alphaTest > 0) && u === room) return why('see-through');
    if (u === room && keep.test(`${o.name} ${o.userData?.name || ''} ${m.name || ''}`)) return why('name');
    let cell = '';
    if (u === room) { const c = (g.boundingBox || (g.computeBoundingBox(), g.boundingBox)).getCenter(new THREE.Vector3()).applyMatrix4(o.matrixWorld).applyMatrix4(room.matrixWorld.clone().invert()); cell = `${Math.floor(c.x / CELL)},${Math.floor(c.z / CELL)}`; }
    const key = `${u.uuid}|${m.uuid}|${Object.keys(g.attributes).sort().join(',')}${g.index ? ':i' : ':n'}|${cell}`;
    if (!groups.has(key)) groups.set(key, { u, m, list: [] });
    groups.get(key).list.push(o);
  });
  let made = 0, merged = 0;
  for (const { u, m, list } of groups.values()) {
    if (list.length < 2) continue;
    const inv = u.matrixWorld.clone().invert();
    const geos = list.map((o) => { const q = o.geometry.clone(); q.morphAttributes = {}; q.applyMatrix4(inv.clone().multiply(o.matrixWorld)); return q; });
    const one = mergeGeometries(geos, false);
    for (const q of geos) q.dispose();
    if (!one) continue;
    const mesh = new THREE.Mesh(one, m);
    mesh.name = `batch_${list[0].name || 'piece'}`; mesh.userData.batch = list.length;
    mesh.castShadow = list.some((o) => o.castShadow); mesh.receiveShadow = list.some((o) => o.receiveShadow);
    mesh.renderOrder = list[0].renderOrder;
    one.computeBoundingSphere(); one.computeBoundingBox();
    u.add(mesh); mesh.matrixAutoUpdate = false; mesh.updateMatrixWorld(true);
    made++; merged += list.length; drop.push(...list);
  }
  for (const o of drop) o.removeFromParent();
  return { before, after: before - merged + made, merged, made, skip };
}

export class StageSet {
  constructor(scene, pageLights, maxTexture) {
    Object.assign(this, { scene, pageLights, maxTexture, doc: null, group: null, limits: null, shadow: null });
    this.usual = pageLights.map((l) => l.intensity);
  }

  /** Loads a set and puts it on the stage, unless another was asked for meanwhile; the one before it goes. */
  async load(doc, wanted = () => true) {
    doc = withFloors(doc);
    const url = `/api/sets/${encodeURIComponent(doc.id)}/file?v=${doc.sha256.slice(0, 12)}`;
    const mark = mainMark(doc), group = new THREE.Group(), world = new THREE.Group(), hide = [], loops = [], shaders = [], shaderNotes = [], turnNodes = [];
    steadyWorld(world);
    if (doc.kind === 'dungeon' && doc.theme === 'safari') {
      // The safari of this seed (safari.js), joined from its kit: its col_* nodes alone are met and walked.
      const kit = doc.kit_id && this.kitOf?.(doc.kit_id), loader = new GLTFLoader();
      const made = await buildSafari(doc.seed, kit, (file) => loader.loadAsync(`/api/kits/${encodeURIComponent(kit.id)}/${encodeURIComponent(file)}`));
      world.add(made.group); world.userData.colliders = true; this.dungeonStep = made.step; this.safari = made;
    } else if (doc.kind === 'dungeon' && doc.theme === 'forest') {
      // A forest from its seed (forest.js): its ground, trunks, rocks and logs are its collision.
      const made = buildForest(forestLayout(doc.seed));
      world.add(made.group); world.userData.colliders = true; this.dungeonStep = made.step; this.safari = null;
    } else if (doc.kind === 'dungeon') {
      // Made here from its seed (dungeon.js): the same seed, the same dungeon; of the kit's own pieces when it is here.
      const kit = doc.kit_id && this.kitOf?.(doc.kit_id), pieces = kitPieces(kit);
      if (pieces) {
        const loader = new GLTFLoader();
        const made = await buildKit(dungeonLayout(doc.seed, { pieces }), kit, (file) => loader.loadAsync(`/api/kits/${encodeURIComponent(kit.id)}/${encodeURIComponent(file)}`).then((x) => x.scene));
        world.add(made.group); this.dungeonStep = made.step;
      } else { const b = buildDungeon(dungeonLayout(doc.seed), doc.theme); world.add(b); this.dungeonStep = b.userData.step || null; }
    } else if (doc.kind === 'equirect') {
      this.dungeonStep = null; this.safari = null;
      const tex = await new THREE.TextureLoader().loadAsync(url);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;  // the ground is seen at a slant
      const sky = new THREE.Mesh(panorama(doc.eye_height_m, doc.ground_radius_m, doc.front_deg), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, depthWrite: false }));
      sky.renderOrder = -10;
      sky.position.y = -0.005;
      sky.userData.sky = true;
      world.add(sky);
    } else {
      // (Where its loading is, for a phone's log: the owner's phone died loading the Proving Ground, 2026-12-23.)
      this.dungeonStep = null; this.safari = null;
      const t0 = performance.now(), sec = () => `${((performance.now() - t0) / 1000).toFixed(1)} s`;
      this.phase = 'fetching';
      const gltf = await roomLoader().loadAsync(url, (e) => { this.phase = e.total && e.loaded >= e.total ? `parsing since ${sec()}` : `fetching ${Math.round(e.loaded / 1e6)}${e.total ? ` of ${Math.round(e.total / 1e6)}` : ''} MB, ${sec()}`; }), room = gltf.scene;
      this.phase = `parsed at ${sec()}, preparing`;
      this.prep = await prepRoom(gltf);
      this.phase = `prepared at ${sec()}, textures`;
      this.prep.textures = lightTextures(room, this.maxTexture || 0);
      this.phase = `textures at ${sec()}, the rest`;
      world.userData.colliders = room.userData.colliders;
      // Its pieces never move in it (a set has no animation; the room moves as a whole): each one's matrix made once,
      // not again every frame for every node (the Proving Ground: 17% of a frame went on that, the owner 2026-12-21).
      // A node set.json names anywhere (a grabbable, a door, a loop, a game's piece) and all under it stay live.
      room.updateMatrixWorld(true);
      const named = new Set(), names = (v) => { if (typeof v === 'string') named.add(v); else if (v && typeof v === 'object') for (const x of Object.values(v)) names(x); };
      // (Not its destructibles' nodes: they only show and hide; a piece that flies is let move then, destruct.js. 82 of
      // them on the Proving Ground held 1500 nodes live, 8 ms of every frame in VR.)
      { const { destructibles: _d, ...rest } = doc; void _d; names(rest); }
      const freeze = (o, live) => { live ||= named.has(o.name) || named.has(o.userData?.name); if (o !== room && !live) o.matrixAutoUpdate = false; for (const c of o.children) freeze(c, live); };
      freeze(room, false);
      // Its drawn pieces batched (#4784 993, the owner in Inner City Block: "It's just lag in general and it needs to be
      // optimized": 990-2252 draw calls a frame, draw 43-95 ms of it): in a room with collision meshes (the drawn ones
      // are only seen there, never walked or cast at for ground), the still, plain pieces that share a material and a
      // 32 m square become one; anything the set names, a destructible's parts, lamps, water, glass, foliage and
      // anything see-through stay as they are.
      if (room.userData.colliders && !this.noBatch) {
        const units = new Set();
        for (const d of doc.destructibles || []) {
          // its own node, what it hides and shows, its stages': each a unit; its pieces fly alone (named, kept whole)
          for (const n of [d.node, ...(d.on_destroy?.hide || []), d.on_destroy?.show, ...(d.stages || []).flatMap((st) => [...(st.hide || []), ...[].concat(st.show || [])])]) if (typeof n === 'string') units.add(n);
          names(d);
        }
        try { this.batched = batchStatic(room, named, units); } catch (e) { this.batched = { error: String(e?.message || e) }; }
      }
      for (const h of doc.hide || []) {
        const nodes = [];
        // The loader rewrites a node's name (spaces, dots) and keeps the true one in userData.
        room.traverse((o) => { if (h.nodes.includes(o.userData?.name ?? o.name) || h.nodes.includes(o.name)) nodes.push(o); });
        hide.push({ nodes, when: h.when_camera_deg });
      }
      for (const l of doc.loops || []) {
        if (!['frames', 'pulse', 'sway', 'swing', 'path'].includes(l.type)) continue;
        room.traverse((o) => {
          if ((o.userData?.name ?? o.name) !== l.node && o.name !== l.node) return;
          const loop = { l, node: o, at: o.position.clone(), axis: l.axis && new THREE.Vector3(...l.axis).normalize(), maps: [], colors: [] };
          if (l.type === 'sway') loop.axis = new THREE.Vector3(...l.axis);
          if (l.type === 'swing') loop.pivot = o.parent.worldToLocal(new THREE.Vector3(...l.pivot));  // the room is not placed yet: world is the set's own
          // Round a closed course (BnB #4784 524): the curve in the node's parent's frame (no turn or scale above it).
          if (l.type === 'path') loop.course = pathCourse(l, (p) => o.parent.worldToLocal(new THREE.Vector3(...p)));
          if (l.type === 'frames' || l.type === 'pulse') {
            o.traverse((m) => {
              if (!m.isMesh) return;
              // Its own material (the room shares one), the picture itself still held once.
              if (!m.userData.own) { m.material = m.material.clone(); m.userData.own = true; if (m.material.map) m.material.map = m.material.map.clone(); }
              if (l.type === 'frames' && m.material.map) loop.maps.push([m.material.map, m.material.map.offset.clone()]);
              if (l.type === 'pulse') loop.colors.push([m.material.color, m.material.color.clone()]);
            });
          }
          loops.push(loop);
        });
      }
      // A beam of light is seen through and walked through, and drawn after everything solid.
      room.traverse((o) => {
        if (!(doc.beams || []).some((b) => b === (o.userData?.name ?? o.name) || b === o.name)) return;
        o.traverse((m) => { if (m.isMesh) { m.userData.beam = true; m.renderOrder = 5; m.material.depthWrite = false; } });
      });
      world.add(room);
      litByTorch(room);   // a flashlight lights its baked surfaces
      // An escape room (adventure/1): its later states' nodes come in a second file, in the same frame as the room.
      if (doc.adventure?.states_file?.sha256) {
        try {
          const { scene: later } = await roomLoader().loadAsync(`/api/sets/${encodeURIComponent(doc.id)}/states?v=${doc.adventure.states_file.sha256.slice(0, 12)}`);
          later.userData.states = true;
          world.add(later); litByTorch(later);
        } catch { /* the room starts as it is: the steps still run, their later looks are missing */ }
      }
      // Turnables turn about a pivot given in the set's frame: kept in each node's parent's frame now, while the
      // room is not placed yet (world is the set's own frame).
      world.updateMatrixWorld(true);
      for (const t of doc.adventure?.turnables || []) {
        let node = null;
        world.traverse((o) => { if (!node && ((o.userData?.name ?? o.name) === t.node || o.name === t.node)) node = o; });
        if (!node?.parent) continue;
        const inv = node.parent.matrixWorld.clone().invert();
        turnNodes.push({ t, node, pivot: new THREE.Vector3(...t.pivot).applyMatrix4(inv), axis: new THREE.Vector3(...t.axis).transformDirection(inv).normalize(), pos: node.position.clone(), quat: node.quaternion.clone() });
      }
      for (const [i, sh] of (doc.shaders || []).entries()) {
        if (!sh.stored) continue;
        const nodes = [];
        room.traverse((o) => { if ((o.userData?.name ?? o.name) === sh.node || o.name === sh.node) nodes.push(o); });
        if (!nodes.length) { shaderNotes.push({ node: sh.node, error: 'no such node' }); continue; }
        let code = '';
        try {
          const r = await fetch(`/api/sets/${encodeURIComponent(doc.id)}/shader/${i}?v=${sh.stored.slice(7, 19)}`);
          code = r.ok ? await r.text() : '';
        } catch { /* left baked */ }
        const error = code ? shaderError(code, sh) : 'not fetched';
        shaderNotes.push({ node: sh.node, error });
        if (error) continue;
        let size = [512, 512];
        nodes[0].traverse((m) => { const img = m.isMesh && m.material?.map?.image; if (img?.width && size[0] === 512) size = [img.width, img.height]; });
        // The UV patch its faces use.
        const ulo = [Infinity, Infinity], uhi = [-Infinity, -Infinity];
        for (const n of nodes) n.traverse((m) => {
          const a = m.isMesh && m.geometry.attributes.uv;
          if (a) for (let i = 0; i < a.count; i++) { const u = a.getX(i), v = a.getY(i); ulo[0] = Math.min(ulo[0], u); ulo[1] = Math.min(ulo[1], v); uhi[0] = Math.max(uhi[0], u); uhi[1] = Math.max(uhi[1], v); }
        });
        const uv = ulo[0] < uhi[0] && ulo[1] < uhi[1] ? { lo: ulo, hi: uhi } : { lo: [0, 0], hi: [1, 1] };
        const surf = shaderSurface(code, sh, size, uv);
        for (const n of nodes) n.traverse((m) => { if (m.isMesh) m.material = surf.show; });
        shaderNotes[shaderNotes.length - 1].size = surf.size;
        shaders.push({ sh, ...surf, nodes });
      }
    }
    const floor = doc.kind === 'equirect' ? 0 : doc.floor_y;
    // Lamps (type point, BnB #3910 10433): each at its node (or `from`), lit until the destructible on that node (or
    // the one it names) breaks. Only the nearest few are real lights (8, 4 in VR: his headset runs 20-25 fps); the
    // rest are left to the room's baked pools. A light pool, its lights moved to the lamps nearest him.
    const lamps = (doc.lights || []).filter((l) => l.type === 'point').slice(0, 256).map((l) => {
      let node = null;
      // (In the room's world, which holds its model: `room` is the model branch's own, and out here it threw, so a
      // room with lamps on its nodes never came up at all, 2026-12-25.)
      if (l.node) world.traverse((o) => { if (!node && ((o.userData?.name ?? o.name) === l.node || o.name === String(l.node).replace(/[.\s]/g, '_'))) node = o; });
      const at = Array.isArray(l.from) && l.from.length === 3 ? new THREE.Vector3(...l.from.map(Number)) : null;
      return (node || at) ? { l, node, at, color: new THREE.Color(l.color || '#ffd9a0'), intensity: Math.max(0, Math.min(50, +l.intensity || 4)), range: Math.max(1, Math.min(60, +l.range_m || 12)) } : null;
    }).filter(Boolean);
    // (Four at most, the same count everywhere: a light at 0 still costs every lit pixel in both eyes, and a count that
    // changes rebuilds every shader in the room. Eight, four of them dark in VR, were half his card's lighting work.)
    const lampPool = lamps.length ? Array.from({ length: Math.min(4, lamps.length) }, () => { const p = new THREE.PointLight(0xffffff, 0, 10, 2); world.add(p); return p; }) : [];
    const lights = (doc.lights || []).filter((l) => l.type !== 'point').map((l) => {
      const o = l.type === 'ambient' ? new THREE.AmbientLight(l.color, l.intensity) : new THREE.DirectionalLight(l.color, l.intensity);
      if (l.type === 'directional') {
        o.target.position.set(mark.position[0], floor + 1, mark.position[2]);
        o.position.copy(lightFrom(doc, l)).add(new THREE.Vector3(mark.position[0], floor, mark.position[2]));
        world.add(o.target);
      }
      world.add(o);
      return o;
    });
    const raise = raised(mark, floor);
    world.position.set(-mark.position[0], -(floor + raise), -mark.position[2]);
    const turn = new THREE.Group();
    turn.rotation.y = -mark.facing_deg * RAD;
    turn.add(world);
    const shadow = shadowPatch();
    group.add(turn, shadow);
    // Its textures sent to the graphics chip and its shaders built before it shows (BnB #3910 9105: Big Rock Lake's 8K
    // sky froze a frame for 3.4 s the first time he looked at it, a minute into the room).
    if (wanted()) { try { await this.warm?.(group); } catch { /* drawn, it does the same later */ } }
    const old = this.group;
    if (!wanted()) { this.drop(group); dropShaders(shaders); return false; }
    if (old) this.clear();
    Object.assign(this, { lamps, lampPool, lampT: 0, doc, group, hide, loops, shaders, shaderNotes, turnNodes, t: 0, mark, shadow, limits: camLimits(doc, mark), solid: null, world, turn, floor, raise });
    // The ray index, once the room is up and drawn (a big room's takes a moment: not in the frame it appears in).
    this.phase = 'shown, its ray index next';
    setTimeout(() => { if (this.doc === doc) try { this.index(); this.phase = 'up'; } catch { /* left to the first step */ } }, 400);
    this.pageLights.forEach((l, i) => { l.intensity = lights.length ? 0 : this.usual[i]; l.visible = !lights.length; });
    this.scene.add(group);
    this.setFog(doc, world);
    return true;
  }

  /** The set's own distance fog (bnb-set `fog`: { color sRGB hex, near_m, far_m }, #2119 914): linear, in the room's
   *  metres; its sky and anything marked bnb_nobake are not fogged. None given: no fog, as before. */
  setFog(doc, world) {
    if (this.ownFog && this.scene.fog === this.ownFog) this.scene.fog = null;
    this.ownFog = null;
    const f = doc?.fog, near = Number(f?.near_m), far = Number(f?.far_m), view = Number(doc?.view_distance_m) || Infinity;
    if (!f || !/^#?[0-9a-f]{6}$/i.test(String(f.color || '')) || !(near >= 0) || !(far > near) || far > view + 1e-6) return;
    const sc = world?.getWorldScale(new THREE.Vector3()).x || 1;
    this.ownFog = new THREE.Fog(new THREE.Color(String(f.color).replace(/^#?/, '#')), near * sc, far * sc);
    this.scene.fog = this.ownFog;
    this.group?.traverse((o) => {
      if (!o.isMesh) return;
      const sky = o.userData?.bnb_nobake || /^sky(box|dome)?(_|$)/i.test(o.name || o.parent?.name || '');
      for (const m of [].concat(o.material)) if (m && (sky || m.userData?.bnb_nobake)) m.fog = false;
    });
  }

  /** Stand at another mark (a room prop's: the chair, the deck): the room moves so that mark is where the body is. */
  // A mark is down while the destructible it stands on (its `on`, #3910 10264: a roof's stand mark on its building) is
  // destroyed; back when it is rebuilt. downOf(id) is the page's (destruct.js).
  markDown(m) { return !!(m?.on && this.downOf?.(String(m.on))); }

  standAt(id) {
    let m = this.doc?.marks.find((x) => x.id === id) || (this.doc && mainMark(this.doc));
    if (this.markDown(m)) m = this.doc && mainMark(this.doc);
    if (!m || !this.world) return null;
    this.raise = raised(m, this.floor);
    this.world.position.set(-m.position[0], -(this.floor + this.raise), -m.position[2]);
    this.turn.rotation.y = -m.facing_deg * RAD;
    this.mark = m;
    this.limits = camLimits(this.doc, m) || camLimits(this.doc, mainMark(this.doc));
    return m;
  }

  /** Where a mark is now, in the page's world: its floor point and the way it faces (yaw, radians), for a body put
   * there (a meeting's guest, 0.4.57). Follows the room as it is placed now (the mark stood on, a pole fit, VR's turn). */
  spotOf(id) {
    const m = this.doc?.marks.find((x) => x.id === id);
    if (!m || !this.world) return null;
    this.group.updateMatrixWorld(true);
    const pos = this.world.localToWorld(new THREE.Vector3(m.position[0], this.floor + raised(m, this.floor), m.position[2]));
    const f = (m.facing_deg || 0) * RAD, dir = new THREE.Vector3(Math.sin(f), 0, Math.cos(f)).transformDirection(this.world.matrixWorld);
    return { mark: id, pos, yaw: Math.atan2(dir.x, dir.z), uses: m.uses || null, use: m.use || [] };
  }

  /** A named node of the room, or null. */
  nodeObject(name) {
    let node = null;
    if (name) this.world?.traverse((o) => { if (!node && ((o.userData?.name ?? o.name) === name || o.name === name)) node = o; });
    return node;
  }

  /** A grabbable thing (set.json grabbables, Bots & Borgs 0.89) by node or label, or null. */
  grabbable(asked) {
    const w = (x) => String(x || '').toLowerCase().replace(/[-_]+/g, ' ').replace(/^(the|a|an) /, '').trim();
    return (this.doc?.grabbables || []).find((g) => g.node === asked || w(g.node) === w(asked) || w(g.label) === w(asked)) || null;
  }

  /** Puts a grabbable's node in a hand: under `bone` (a body's normalized bone), at its grip (the props API frame:
   * +Z forward in VRM 1.0, half a turn for 0.x: flip), keeping its size in the world. Returns the release, which
   * puts it back where it was when the set says home (else it stays where it was let go, in the room). */
  grabInto(g, bone, flip = false) {
    const node = this.nodeObject(g.node);
    if (!node || !bone) return null;
    const home = { parent: node.parent, pos: node.position.clone(), quat: node.quaternion.clone(), scale: node.scale.clone() };
    const ws = node.getWorldScale(new THREE.Vector3());
    const frame = new THREE.Group(); frame.name = `avatarx-grab-${g.node}`; frame.userData.notBody = true;
    frame.rotation.set(0, flip ? Math.PI : 0, 0);
    bone.add(frame);
    const [x, y, z] = g.grip?.position || [0, 0, 0];
    const [rx, ry, rz] = g.grip?.rotation_deg || [0, 0, 0];
    frame.add(node);
    node.matrixAutoUpdate = true; node.position.set(x, y, z);
    node.rotation.set(rx * RAD, ry * RAD, rz * RAD, 'XYZ');
    frame.updateMatrixWorld(true);
    const fs = frame.getWorldScale(new THREE.Vector3());
    node.scale.set(ws.x / fs.x, ws.y / fs.y, ws.z / fs.z);
    const release = () => {
      if (g.home === false) { node.updateMatrixWorld(true); home.parent.attach(node); } else {
        node.matrixAutoUpdate = true; home.parent.add(node); node.position.copy(home.pos); node.quaternion.copy(home.quat); node.scale.copy(home.scale);
      }
      frame.parent?.remove(frame);
    };
    return { release, node, frame };
  }

  /** Every node of the room (both files) by its name. */
  nodesNamed(name) {
    const out = [];
    if (name) this.world?.traverse((o) => { if ((o.userData?.name ?? o.name) === name || o.name === name) out.push(o); });
    return out;
  }

  /** Sets a turnable to a position (0..positions-1): its start pose turned step_deg times that about its pivot. */
  turnTo(name, at) {
    const k = this.turnNodes?.find((x) => x.t.node === name);
    if (!k) return false;
    const q = new THREE.Quaternion().setFromAxisAngle(k.axis, (k.t.step_deg || 0) * at * RAD);
    k.node.matrixAutoUpdate = true; k.node.position.copy(k.pos).sub(k.pivot).applyQuaternion(q).add(k.pivot);
    k.node.quaternion.copy(q).multiply(k.quat);
    return true;
  }

  /** A named node's middle in the page's world, or null. */
  nodeCentre(name) {
    let node = null;
    this.world?.traverse((o) => { if (!node && ((o.userData?.name ?? o.name) === name || o.name === name)) node = o; });
    return node ? new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3()) : null;
  }

  /** Moves the room along the floor so the middle of a named node (a pole) is at `at` (a world point beside the body):
   * the body stays where it is and plays its clip as made. Undone by the next standAt. Returns the move, or null. */
  fitNode(name, at) {
    if (!this.world || !this.turn) return null;
    let node = null;
    this.world.traverse((o) => { if (!node && ((o.userData?.name ?? o.name) === name || o.name === name)) node = o; });
    if (!node) return null;
    this.group.updateMatrixWorld(true);
    const c = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3());
    const want = this.turn.worldToLocal(at.clone()), got = this.turn.worldToLocal(c.clone());
    const dx = want.x - got.x, dz = want.z - got.z;
    if (Math.hypot(dx, dz) > 1) return null;  // a node that far off is not the one the mark means
    this.world.position.x += dx; this.world.position.z += dz;
    this.group.updateMatrixWorld(true);
    return { node: name, moved: +Math.hypot(dx, dz).toFixed(3) };
  }

  /** The room props a person can use here: marks with `uses` (BnB #3910 8095), each {mark, node, clip, prop, label}. */
  uses() {
    const main = this.doc && mainMark(this.doc);
    // A place to stand that is not the main mark (the board room's table top): offered too, with no clip of its own.
    const places = (this.doc?.marks || []).filter((m) => m !== main && !m.uses?.clip && (m.use || []).includes('stand') && !this.markDown(m)).map((m) => ({
      mark: m.id, node: '', clip: '', prop: '', seat: null, floor: m.floor || null,
      label: m.floor ? `go to ${m.floor.name}` : `stand on ${this.doc.labels?.[m.id]?.label || m.id.replace(/[-_]+/g, ' ')}`,
    }));
    const all = (this.doc?.marks || []).filter((m) => m.uses?.clip && !this.markDown(m)).map((m) => ({
      mark: m.id, node: m.uses.node || '', clip: m.uses.clip, prop: m.uses.prop || '', seat: typeof m.uses.seat_height_m === 'number' ? m.uses.seat_height_m : null,
      reach: typeof m.uses.reach_height_m === 'number' ? m.uses.reach_height_m : null,
      // A perch (a stool, a bunk's edge: BnB #3910 8166): the feet hang, so the thighs are not swung to the floor.
      perch: /perch/.test(m.uses.clip) || (m.use || []).includes('perch'),
      label: m.uses.label || this.doc.labels?.[m.uses.node]?.label || (m.use || []).find((v) => !['stand', 'talk', 'dance'].includes(v)) || m.id,
    }));
    // Two of a kind (the train's two window seats): numbered, so each button and each name is one place.
    const was = all.map((u) => u.label);
    all.forEach((u, i) => {
      const same = was.filter((l) => l === was[i]).length;
      if (same > 1) u.label = `${was[i]} ${was.slice(0, i + 1).filter((l) => l === was[i]).length}`;
    });
    return all.concat(places);
  }

  drop(group) {
    group.traverse((o) => {
      o.geometry?.dispose();
      for (const m of [].concat(o.material || [])) {
        for (const v of Object.values(m)) if (v?.isTexture) { v.dispose(); v.image?.close?.(); }
        m.dispose();
      }
    });
  }

  // The pool's lights on the nearest lamps still standing, each 0.4 s (a lamp's destructible broken: it is out).
  placeLamps(camera, dt) {
    if (!this.lamps?.length || !this.world) return;
    this.lampT -= dt;
    if (this.lampT > 0) return;
    this.lampT = 0.4;
    const eye = this.world.worldToLocal(camera.getWorldPosition(new THREE.Vector3()));
    const n = this.lampPool.length;
    const pos = (x) => (x.node ? this.world.worldToLocal(x.node.getWorldPosition(new THREE.Vector3())) : x.at.clone());
    const out = (x) => !!(this.lampDown?.(x.l.destructible ? String(x.l.destructible) : null, x.l.node ? String(x.l.node) : null));
    const near = this.lamps.filter((x) => !out(x)).map((x) => ({ x, p: pos(x) })).map((o) => ({ ...o, d: o.p.distanceToSquared(eye) })).sort((a, b) => a.d - b.d).slice(0, n);
    this.lampPool.forEach((L, i) => {
      const o = near[i];
      // Off by its strength, never hidden: a light shown or hidden recompiles every material (a hitch).
      if (!o) { L.intensity = 0; return; }
      L.position.copy(o.p); L.color.copy(o.x.color); L.intensity = o.x.intensity; L.distance = o.x.range;
    });
    this.lampsLit = near.length;
  }

  clear() {
    if (!this.group) return;
    this.scene.remove(this.group);
    if (this.ownFog && this.scene.fog === this.ownFog) this.scene.fog = null;
    this.ownFog = null;
    this.drop(this.group);
    dropShaders(this.shaders);
    Object.assign(this, { doc: null, group: null, hide: [], loops: [], shaders: [], shaderNotes: [], limits: null, shadow: null });
    this.pageLights.forEach((l, i) => { l.intensity = this.usual[i]; l.visible = true; });
  }

  /** A live surface's picture, as big as its node shows on screen now (its box's corners, projected). */
  sizeShader(x, camera, r, headset) {
    let long = SHADER_MAX;
    if (!headset && !r.xr.isPresenting) {
      const box = new THREE.Box3(), px = r.getDrawingBufferSize(new THREE.Vector2());
      for (const n of x.nodes) box.expandByObject(n);
      const lo = new THREE.Vector2(Infinity, Infinity), hi = new THREE.Vector2(-Infinity, -Infinity), v = new THREE.Vector3();
      for (let i = 0; i < 8; i++) {
        v.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).project(camera);
        if (v.z > 1) continue;  // behind the camera
        lo.min(new THREE.Vector2(v.x, v.y)); hi.max(new THREE.Vector2(v.x, v.y));
      }
      const clamp = (a) => Math.max(-1, Math.min(1, a));
      long = lo.x === Infinity ? 256 : Math.max((clamp(hi.x) - clamp(lo.x)) * px.x, (clamp(hi.y) - clamp(lo.y)) * px.y) / 2;
    }
    const [w, h] = sizeFor(x.shape, long);
    if (w === x.size[0] && h === x.size[1]) return;
    x.rt.setSize(w, h);
    x.size = [w, h];
    const note = this.shaderNotes?.find((n) => n.node === x.sh.node);
    if (note) note.size = [w, h];
  }

  /** Every frame: the walls the camera stands behind step aside, the shadow follows the hips. */
  // A room's own sky (a node named sky, a shell hundreds of metres across with him inside it) is drawn round the
  // eyes and behind everything, wherever he walks to. Left round the room's origin, its far side went past the far
  // plane once he was out from the middle: a black patch in the sky that moved as he looked about (#3910 9295).
  skyFollow(camera) {
    if (this.skyOf !== this.group) {
      this.skyOf = this.group; this.skies = [];
      this.group.traverse((o) => {
        if (!o.isMesh || o.userData.sky || !/^sky(box|dome)?(_|$)/i.test(o.name || o.parent?.name || '')) return;
        if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
        const r = o.geometry.boundingSphere.radius * (o.getWorldScale(new THREE.Vector3()).x || 1);
        if (!(r >= 300)) return;
        // Its own copy of the material first: a room that paints everything with one material (the cartoon Big Rock
        // Lake: `room_unlit` on the sky, the land, the cliffs) lost its depth everywhere, drew in the wrong order and
        // had no ground to point at.
        o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone();
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) { m.depthTest = false; m.depthWrite = false; m.fog = false; }
        o.renderOrder = -1000; o.frustumCulled = false;
        this.skies.push({ o, home: o.position.clone() });
      });
    }
    if (!this.skies.length) return;
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);
    for (const { o, home } of this.skies) {
      // As it was made it is right from the room's middle: it goes as far from there as he has.
      o.parent.updateWorldMatrix(true, false); this.world.updateWorldMatrix(true, false);
      const at = o.parent.worldToLocal(eye.clone()), mid = o.parent.worldToLocal(this.world.localToWorld(new THREE.Vector3()));
      o.matrixAutoUpdate = true; o.position.copy(home).add(at.sub(mid)); o.updateMatrixWorld(true);
    }
  }

  update(camera, hips, height, inside = false, dt = 0) {
    if (!this.group) return;
    this.skyFollow(camera);
    this.t += dt;
    const r = this.renderer;
    this.placeLamps(camera, dt);
    for (const x of this.shaders || []) {
      const { sh, mat, rt, quad } = x;
      if (r && this.t >= x.nextSize) { x.nextSize = this.t + 0.5; this.sizeShader(x, camera, r, inside); }
      mat.uniforms.iTime.value = this.t;
      for (const [band, u] of Object.entries(sh.audio || {})) mat.uniforms[u].value = this.bands?.[band] || 0;
      if (!r) continue;
      // Into its picture, outside any headset view (a render target in an XR frame must not take the XR camera).
      const xr = r.xr.enabled, was = r.getRenderTarget();
      r.xr.enabled = false;
      r.setRenderTarget(rt);
      r.render(quad, quadCam);
      r.setRenderTarget(was);
      r.xr.enabled = xr;
    }
    if (!this.still) for (const x of this.loops) {
      const g = audioGain(x.l.audio, this.bands);
      const v = x.l.type === 'frames' ? loopAt(x.l, this.t) : loopAt(x.l, this.t) * g;
      if (x.l.type === 'frames') for (const [map, base] of x.maps) map.offset.set(base.x + v[0], base.y + v[1]);
      else if (x.l.type === 'pulse') for (const [color, base] of x.colors) color.copy(base).multiplyScalar(v);
      else if (x.l.type === 'path') pathPose(x.course, x.at, this.t, x.node);
      else if (x.l.type === 'swing') {
        // About its pivot; the node itself has no turn of its own.
        x.node.quaternion.setFromAxisAngle(x.axis, v);
        x.moved = x.at.clone().sub(x.pivot).applyQuaternion(x.node.quaternion).add(x.pivot);
        x.node.matrixAutoUpdate = true; x.node.position.copy(x.moved);
      }
    }
    // After any turn of the same node: turn first, then move.
    if (!this.still) for (const x of this.loops) if (x.l.type === 'sway') {
      const turned = this.loops.find((y) => y.node === x.node && y.l.type === 'swing');
      x.node.matrixAutoUpdate = true; x.node.position.copy(turned?.moved || x.at).addScaledVector(x.axis, loopAt(x.l, this.t) * audioGain(x.l.audio, this.bands));
    }
    // World positions: in VR the camera rides a rig.
    const at = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld);   // never getWorldPosition on the headset camera: it drops the rig (vr.js lookOf)
    const yaw = Math.atan2(at.x, at.z) / RAD + this.mark.facing_deg;
    for (const h of this.hide) for (const n of h.nodes) n.visible = true;
    // Standing in the room every wall is there; what is hidden all round (the day's window, at night) stays hidden.
    for (const h of this.hide) if (inside ? h.when[1] - h.when[0] >= 360 : inRange(yaw, h.when)) for (const n of h.nodes) n.visible = false;
    if (this.shadow && hips) {
      const size = Math.max(0.3, height * 0.55);
      const up = Math.max(0, hips.y / Math.max(0.2, height) - 0.55);   // a jump: the patch thins
      const at = this.group.worldToLocal(hips.clone());  // in VR the set turns round the avatar
      this.shadow.position.x = at.x; this.shadow.position.z = at.z;
      this.shadow.scale.set(size, size, 1);
      this.shadow.material.opacity = Math.max(0.2, 1 - up * 2.5);
    }
  }

  /** The camera kept inside the set's limits (its arc, its distance and its height, around the mark). */
  clampControls(controls) {
    const [a, b] = this.limits.arc_deg;
    const all = b - a >= 359;
    controls.minAzimuthAngle = all ? -Infinity : a * RAD;
    controls.maxAzimuthAngle = all ? Infinity : b * RAD;
    controls.maxDistance = this.limits.distance_m[1];
    // The heights are over the room's floor; a raised mark's feet are `raise` over it.
    // Below the floor (a basement mark) the camera keeps 10 cm over his own feet, not over the room's floor far above.
    const r = this.raise || 0, hi = this.limits.height_m[1] - r, lo = Math.max(r < 0 ? 0.1 : 0.1 - r, this.limits.height_m[0] - r);
    const d = Math.max(0.01, controls.object.position.distanceTo(controls.target));
    const polar = (y) => Math.acos(Math.min(1, Math.max(-1, (y - controls.target.y) / d)));
    controls.minPolarAngle = Math.max(0.15, polar(hi));
    controls.maxPolarAngle = Math.max(controls.minPolarAngle + 0.01, Math.min(Math.PI * 0.62, polar(lo)));
  }

  /** The room's pieces indexed for rays (a tree over each piece's triangles) and boxed for steps. Built when the room
   *  has come up, not at the first step: until someone walked, every ray (the Move ring each frame, a spawn pick,
   *  the binoculars' range) went through every triangle, 89 ms a ray in the Deep Dark Woods' 513,825 (#3910 9331:
   *  "it's laggy"); 1.5 ms in a small room. */
  /** Leaves are walked through: a cut-out card (alphaTest) of a plant, by its material's or its node's name. Sapling
   *  boughs were walls (#4784 768: enemies that came in among saplings never took a step, and "are they still here?");
   *  a cut-out that is not a plant (a chain-link fence, a grille) still stops. */
  // All of a piece is leaves (one material, and that a leafy one): never met by a cast, so never cast at (the Forest
  // Arena's grass, ferns and canopy each spread over the whole map: every ray went through all their triangles and
  // its hits were thrown away after).
  leafObj(o) { return !Array.isArray(o.material) && this.leafy({ object: o, face: null }); }

  leafy(h) {
    const m = [].concat(h.object.material)[h.face?.materialIndex || 0];
    if (!m || !(m.alphaTest > 0)) return false;
    this.leafMemo ||= new WeakMap();
    let memo = this.leafMemo.get(h.object); if (!memo) this.leafMemo.set(h.object, memo = new Map());
    if (!memo.has(m)) {
      const re = /leaf|leaves|bough|foliage|frond|fern|grass|bush|shrub|sapling|plant|ivy|vine|weed|flower|canopy|needle|twig|reed|moss|branch|hedge|crop|corn|wheat|tree/i;
      let yes = re.test(m.name || '');
      for (let q = h.object; q && q !== this.group && !yes; q = q.parent) yes = re.test(q.name || '');
      memo.set(m, yes);
    }
    return memo.get(m);
  }

  index() {
    if (!this.group || this.solid || this.doc?.kind === 'equirect') return;
    this.solid = [];
    this.group.traverse((o) => { if (o.isMesh && o !== this.shadow && !o.userData.beam) this.solid.push(o); });
    // A room with collision meshes (collision_*): they alone are walked on and met, its drawn meshes are not. A water
    // collider alone is no such room (a lake's top is no ground: with only that, a room lost all its land and a
    // vehicle fell through it, 2026-12-23).
    if (this.solid.some(groundCollider)) this.solid = this.solid.filter((o) => o.userData.collider || o.userData.solidAnyway);
    for (const o of this.solid) if (!o.isSkinnedMesh) bvh(o.geometry);
    // A room with colliders: its drawn meshes (what the eye, the pointer and the chase camera meet) get their bounds
    // trees too, a few at a time after it is up, so a cast at them is no walk over every triangle (the Vehicle Proving
    // Ground, 1.26 M triangles: his aim line and the camera each went over all of them a frame, 3-4 fps, the owner
    // 2026-12-21: "this map is too laggy to use right now").
    if (this.solid.length && this.solid.some(groundCollider)) {
      const todo = [], g = this.group;
      // (Only what is shown: a destructible's wreck and its stages stay hidden until it breaks, and their trees, built
      // at load for all 1143 of the Proving Ground's shapes, were memory its page did not have, 2026-12-23. Cast at
      // before then, one is walked over plainly.)
      const shown = (o) => { for (let x = o; x && x !== g; x = x.parent) if (!x.visible) return false; return true; };
      g.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && !o.userData.collider && o.geometry?.attributes?.position && !o.geometry.boundsTree && shown(o)) todo.push(o); });
      const seen = new Set(), step = () => {
        if (this.group !== g) return;
        const t0 = performance.now();
        while (todo.length && performance.now() - t0 < 8) { const o = todo.shift(), geo = o.geometry; if (seen.has(geo) || geo.boundsTree) continue; seen.add(geo); bvh(geo); }
        if (todo.length) setTimeout(step, 30);
      };
      setTimeout(step, 500);
    }
    // Each surface's box in the room's own frame (the room moves round the body, its pieces do not move in it): a
    // step only looks at the pieces near it. Every piece cast at every step set six enemies in attack mode at 8%
    // idle in Pripyat Courtyard (#4784 647: "when you turn on attack mode it gets really laggy").
    this.world.updateMatrixWorld(true);
    const inv = this.world.matrixWorld.clone().invert();
    this.solidBox = this.solid.map((o) => { try { return new THREE.Box3().setFromObject(o).applyMatrix4(inv).expandByScalar(0.5); } catch { return null; } });
  }

  // A part of the room taken out of what is walked on and met, or put back (a destructible's walls fall: their
  // collision goes; its rubble's comes). objs: nodes, every mesh under each counts.
  setSolid(objs, on) {
    this.index();
    if (!this.solid) return;
    this.world.updateMatrixWorld(true);
    const inv = this.world.matrixWorld.clone().invert(), colliders = this.solid.some(groundCollider);
    for (const root of objs) root?.traverse((o) => {
      if (!o.isMesh || o.isSkinnedMesh) return;
      const i = this.solid.indexOf(o);
      if (!on && i >= 0) { this.solid.splice(i, 1); this.solidBox?.splice(i, 1); }
      else if (on && i < 0 && (!colliders || o.userData.collider)) {
        bvh(o.geometry); this.solid.push(o);
        this.solidBox?.push(new THREE.Box3().setFromObject(o).applyMatrix4(inv).expandByScalar(0.5));
      }
    });
  }

  /** In VR: how far a step from `at` (the head) along `step` may go, kept off the walls and inside the set; `feet` is
   *  the height you stand at. The step's y is the climb to the floor there: a stair's next tread, a ramp, the
   *  storey you walk onto (#4784 508: a stair could not be climbed). */
  // body: { half, heights } for something wider or lower than a person (an enemy: #4784 767, "the NPCs are able to
  // clip through pretty much everything": a 1.2 m spider was tested as a 0.4 m person at chest height).
  // fall: his own walk (not an enemy's, not the agent's): over a ledge with ground or water somewhere under it he steps
  // off it and falls (the owner, 2026-12-20: "make sure you can walk off the edge in Big Rock Lake"); this.steppedOff
  // says he did.
  // lift: how high a jump has him over his feet (FPS): his body's rays go up with it, and what is under him then (a
  // rock's top he jumps onto) is where he lands (the owner, 2026-12-20: "standing/jumping on rocks is very glitchy").
  // Things that move in the room and are walked on and met but are not the room (a vehicle out: the owner, 2026-12-21:
  // "i cant seem to jump ontop of cars ... i just clip into it"). movers() gives their meshes; they take no part in
  // anyone's pointing (their own raycast is off), so they are cast here by the mesh's own (bounds-tree) cast.
  moverHits(ray, list) {
    const out = [];
    for (const o of list) { bvh(o.geometry); THREE.Mesh.prototype.raycast.call(o, ray, out); }
    return out.sort((a, b) => a.distance - b.distance);
  }
  castAll(ray, shown, movers) {
    const h = ray.intersectObjects(shown, false);
    if (!movers.length) return h;
    return h.concat(this.moverHits(ray, movers)).sort((a, b) => a.distance - b.distance);
  }

  walk(at, step, feet = 0, plan = false, body = null, fall = false, lift = 0) {
    // A face's slope as the ray met it (dy: the ray's way, 1 up or -1 down): a collider is met from either side
    // (gltf.js), and the Proving Ground's terrain faces down: read as its back, every step there was a cliff and he
    // could not walk at all (the owner, 2026-12-22: "i cant seem to walk around in the vehicle proving ground").
    const seenY = (q, dy) => { const y = q.face.normal.clone().transformDirection(q.object.matrixWorld).y; return y * dy > 0 ? -y : y; };   // plan: a question, not a step (nav.js): no sliding, and the true height there
    // A person's rays: the chest, the waist and just over the step (0.5 m): with the chest and waist only, a rock
    // 0.45-0.9 m high was under them and over the floor probe, and he (and the agent) walked into it.
    const half = body?.half ?? 0.2, heights = body?.heights ?? [1.35, 0.9, 0.5];
    if (!this.group || step.lengthSq() < 1e-10) return step;
    const out = step.clone();
    if (this.doc.kind === 'equirect') {
      // The picture is true from the mark; near the dome it stretches.
      const far = Math.max(1.8, this.doc.ground_radius_m * 0.6), to = at.clone().add(out);
      const d = Math.hypot(to.x, to.z);
      if (d > far && d > Math.hypot(at.x, at.z)) out.set(0, 0, 0);
      return out;
    }
    this.index();
    // The room's own surfaces only: an enemy walking in it (npcs put in the room's frame), a body or anything skinned is
    // not a wall. A cast at a skinned mesh poses every vertex on the CPU (#4784 640: one frog walking took the page to
    // 10 fps), and an enemy's own body blocked its own way (#4784 644: "it can't move towards us even though it's trying").
    const P = at.clone().applyMatrix4(this.world.matrixWorld.clone().invert());
    const R = (2.2 * step.length() + 1.6 + half) / (this.world.getWorldScale(new THREE.Vector3()).x || 1);
    const shown = this.solid.filter((o, i) => {
      if (o.isSkinnedMesh) return false;
      const b = this.solidBox?.[i];
      if (b && !b.isEmpty() && b.distanceToPoint(P) > R) return false;
      if (!o.userData.collider) for (let a = o; a; a = a.parent) if (!a.visible || a.userData?.npc) return false;
      return true;
    });
    // Only the moving things' meshes near enough to be met this step (each ray was cast at every mesh of every
    // vehicle in the room, its matrix inverted for each: a quarter of the page's time with a few enemies afoot).
    const reach = 2.2 * step.length() + 1.6 + half;
    const movers = body?.noMovers ? [] : (this.movers?.() || []).filter((o) => {
      const g = o.geometry; if (!g) return false;
      if (!g.boundingSphere) g.computeBoundingSphere();
      const c = moverC.copy(g.boundingSphere.center).applyMatrix4(o.matrixWorld);
      const r = g.boundingSphere.radius * o.matrixWorld.getMaxScaleOnAxis();
      return c.distanceTo(at) <= r + reach + 3;
    });
    let hit = null, ground = null;
    const free = (v) => {
      const len = v.length();
      if (len < 1e-6) return true;
      const dir = v.clone().normalize(), ray = new THREE.Raycaster(at.clone(), dir, 0, 2 * len + 0.1 + half);
      // A body, not a point: the middle and each shoulder, so the end of a wall is not slipped past.
      const across = new THREE.Vector3(-dir.z, 0, dir.x);
      for (const side of [0, -half, half]) for (const y of heights) {
        ray.ray.origin.copy(at).addScaledVector(across, side).setY(feet + lift + y);
        const h = this.castAll(ray, shown, movers).find((q) => !this.leafy(q));
        if (h) { hit = h; this.barred = h; return false; }
      }
      // A wide body's sides (a big enemy, half over 0.3 m): a step that takes it nearer a wall beside it than its own
      // half. Its rays all looked ahead, along a wall it walked beside, and the Calibur walked half into it (the owner:
      // "big enemies clip through the wall still").
      if (half > 0.3) {
        const sideRay = new THREE.Raycaster(at.clone(), across.clone(), 0, half);
        // Refused when a wall comes nearer there than it was (round a thin wall's end, the shoulders' rays went past
        // it on either side); along one at the same distance, walked.
        const gap = (from, sd, y) => { sideRay.ray.origin.copy(from).setY(feet + lift + y); sideRay.ray.direction.copy(sd); const q = this.castAll(sideRay, shown, movers).find((x) => !this.leafy(x)); return q || null; };
        const to = at.clone().add(v);
        // All round it: each side, ahead, and each corner fore and aft (a wall's end met slantwise, or passed at its
        // end as it turns round it, is between them; the Calibur had its middle 8 cm inside a wall's end).
        const back = dir.clone().negate();
        const sides = [across.clone(), across.clone().negate(), dir.clone(), across.clone().add(dir).normalize(), across.clone().negate().add(dir).normalize(),
          across.clone().add(back).normalize(), across.clone().negate().add(back).normalize()];
        for (const sd of sides) {
          for (const y of heights) {
            const h = gap(to, sd, y);
            if (!h) continue;
            const was = gap(at, sd, y);
            if (!was || was.distance > h.distance + 1e-3) { hit = h; this.barred = h; return false; }
          }
        }
      }
      // Head room there: a rock that leans out over the way (a boulder's underside between the rays, 0.9-1.1 m up)
      // passed under the waist ray and was inside the chest ray's start, and he walked in under it, the rock through
      // his chest and eyes (the owner on Rock Hill, 2026-12-21: "I walked up to a rock and clipped through it").
      // Straight up from just over the step at the step's end, each shoulder and the middle, to the top of his head.
      const low = Math.min(...heights), top = body?.top ?? Math.max(...heights) + 0.35;
      const upRay = new THREE.Raycaster(at.clone(), new THREE.Vector3(0, 1, 0), 0, top - low);
      for (const side of [0, -half, half]) {
        upRay.ray.origin.copy(at).add(v).addScaledVector(across, side).setY(feet + lift + low);
        const h = this.castAll(upRay, shown, movers).find((q) => !this.leafy(q) && q.face && seenY(q, 1) < -0.2);
        if (h) { hit = h; this.barred = h; return false; }
      }
      // And a floor to stand on there: never out through an open side.
      // (a little ahead: the head's place is a frame old).
      // A step up of up to 0.45 m (a stair's tread, a kerb) or down of 0.6 m is walked; more is a ledge.
      // Only a surface that faces up is floor (#4784 607): never a branch, a wire or the side of something.
      // The first surface met going down is the one stood on: one too steep (a rock's side) is a wall, never looked
      // through to the ground under the rock (that sank him into it).
      let steep = null;
      const floorHit = (hits) => {
        const q = hits.find((x) => !this.leafy(x));
        if (!q) return null;
        if (q.face && seenY(q, -1) <= 0.6) { steep = q; return null; }
        return q;
      };
      const down = new THREE.Raycaster(at.clone().add(v).addScaledVector(v.clone().normalize(), 0.25).setY(feet + lift + 0.45), new THREE.Vector3(0, -1, 0), 0, 1.05 + lift);
      const g = floorHit(this.castAll(down, shown, movers));
      // Under the step itself too (the probe looks a little ahead): the height to stand at now.
      const here = floorHit(this.castAll(new THREE.Raycaster(at.clone().add(v).setY(feet + lift + 0.45), new THREE.Vector3(0, -1, 0), 0, 1.05 + lift), shown, movers));
      if (steep && (!g || !here)) { hit = steep; this.barred = steep; return false; }
      ground = here ? here.point.y : g ? g.point.y : null;
      if (!g && fall && !plan) {
        // Off the edge: anything under it to land on (a floor, rocks, a lake's top), 400 m at most.
        const deep = new THREE.Raycaster(at.clone().add(v).addScaledVector(v.clone().normalize(), 0.25).setY(feet - 0.5), new THREE.Vector3(0, -1, 0), 0, 400);
        // (the room's surfaces that far down: the walk's own list is only those within a step of him)
        const under = this.solid.filter((o) => { if (o.isSkinnedMesh) return false; if (!o.userData.collider) for (let q = o; q; q = q.parent) if (!q.visible || q.userData?.npc) return false; return true; });
        const any = deep.intersectObjects(under, false).find((q) => !this.leafy(q));
        if (any) { ground = here ? here.point.y : null; this.steppedOff = { below: any.point.y, at: performance.now() }; return true; }
      }
      if (!g) this.barred = null;
      return !!g;
    };
    const climb = (v) => {
      if (ground == null) return v;
      const dy = ground - feet;
      v.y = plan || Math.abs(dy) < 0.04 ? dy : dy * 0.5;
      return v;
    };
    if (free(out)) return climb(out);
    if (plan) return null;
    // A jump at something up to 2 m high (a rock's top, a ledge, a car's roof): he climbs onto it, if there is room for
    // him there (the owner, 2026-12-21: "jumping in general should work well"; vehicles for high ground in an attack).
    if (lift > 0.25 && hit) {
      const dir = out.clone().setY(0);
      if (dir.lengthSq() > 1e-8) {
        dir.normalize();
        const top = at.clone().addScaledVector(dir, half + 0.45);
        const dn = new THREE.Raycaster(top.clone().setY(feet + 2.15), new THREE.Vector3(0, -1, 0), 0, 1.9);
        const t = this.castAll(dn, shown, movers).find((q) => !this.leafy(q));
        if (t?.face && seenY(t, -1) > 0.7 && t.point.y > feet + 0.3 && t.point.y < feet + 2.05) {
          const roomUp = new THREE.Raycaster(t.point.clone().setY(t.point.y + 0.05), new THREE.Vector3(0, 1, 0), 0, 1.7);
          // And a way across onto it at his height over it (from out here, where the rock's faces meet the rays): a
          // boulder taller than the probe's start had it start inside the rock, and a "top" inside it was found.
          const across = new THREE.Raycaster(at.clone(), dir, 0, half * 2 + 0.45);
          const blocked = [0.3, 0.9, 1.5].some((y) => { across.ray.origin.copy(at).setY(t.point.y + y); return !!this.castAll(across, shown, movers).find((q) => !this.leafy(q)); });
          if (!blocked && !this.castAll(roomUp, shown, movers).find((q) => !this.leafy(q))) {
            this.mantled = { at: performance.now(), up: +(t.point.y - feet).toFixed(2) };
            return out.copy(top).sub(at).setY(t.point.y - feet);
          }
        }
      }
    }
    // Along the wall, when straight on is barred: along its own face, so a room turned to face you slides the same
    // (sliding along the world's axes crept into a turned wall a little each step, and then through it).
    const slides = [];
    if (hit?.face) {
      const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).setY(0);
      if (n.lengthSq() > 1e-6) { n.normalize(); slides.push(out.clone().addScaledVector(n, -out.dot(n))); }
    }
    for (const slide of slides) if (slide.lengthSq() > 1e-10 && free(slide)) return climb(slide);
    return out.set(0, 0, 0);
  }

  /** "May I step from here to there", in the room's own frame, for finding a way (nav.js): (at {x, y, z}, dx, dz) ->
   *  the height stood at after, or null. Asked in pieces of 12 cm or less: a log or a rock lower than the body's rays
   *  is only seen by the floor under each piece, and a half-metre stride stepped clean over one the walker then met. */
  stepper(body = null) {
    const w = this.world, a = new THREE.Vector3(), d = new THREE.Vector3();
    return (at, dx, dz) => {
      const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.125)), sc = w.getWorldScale(d).x || 1;
      let y = at.y;
      for (let i = 0; i < n; i++) {
        w.localToWorld(a.set(at.x + dx * i / n, y, at.z + dz * i / n));
        const len = Math.hypot(dx, dz) / n * sc;
        const out = this.walk(a, d.set(dx, 0, dz).transformDirection(w.matrixWorld).multiplyScalar(len), a.y, true, body);
        if (!out) return null;
        y += out.y / sc;
      }
      return y;
    };
  }

  /** "May a vehicle go from here to there", in the room's own frame, for its driver's way (autopilot.js): (at {x, y, z},
   *  dx, dz) -> the height of the ground after, or null. A vehicle is not a walker: no step up over a kerb's height,
   *  no slope steeper than it climbs, its whole width clear from just over its belly to its roof, ground under both
   *  its sides (not half over a ledge), no deep water (water: (world point, y) -> the water's top or null; isWater(mesh):
   *  a water surface, never driven on).
   *  o: { half (m, half its width, with a margin), clear (its belly over the ground), top (its roof), slope (the rise
   *  it takes a metre: tan of its steepest grade), water }. */
  driveStepper(o = {}) {
    const half = o.half ?? 1, clear = o.clear ?? 0.35, top = o.top ?? 1.6, slope = o.slope ?? 0.47, w = this.world;
    const A = new THREE.Vector3(), DOWN = new THREE.Vector3(0, -1, 0);
    const groundW = (p) => {
      // The first surface under a point (world): its height, if it faces up enough to drive on.
      // Water (o.isWater(mesh)) is no ground to a wheel.
      const h = this.cast(p.clone().setY(p.y + 2.5), DOWN, 8);
      return h && h.normal.y > 0.6 && !o.isWater?.(h.object) ? h.point.y : null;
    };
    return (at, dx, dz) => {
      if (!this.group) return null;
      const from = w.localToWorld(A.set(at.x, at.y, at.z)).clone(), to = w.localToWorld(A.set(at.x + dx, at.y, at.z + dz)).clone();
      const step = to.clone().sub(from).setY(0), len = step.length();
      if (len < 1e-6) return at.y;
      const dir = step.clone().divideScalar(len), side = new THREE.Vector3(-dir.z, 0, dir.x);
      const g = groundW(to);
      if (g == null) return null;
      const rise = g - from.y;
      if (Math.abs(rise) > len * slope + 0.12) return null;
      // The ground along the way every 25 cm: a slope it climbs, not a wall's height in one stride (a 1.4 m diagonal
      // step took a 0.7 m block's side for a slope, and over it the way went).
      let prev = from.y;
      for (let d = 0.25; d < len + 1e-6; d += 0.25) {
        const gy = groundW(from.clone().addScaledVector(dir, Math.min(d, len)));
        if (gy == null || Math.abs(gy - prev) > 0.25 * slope + 0.15) return null;
        prev = gy;
      }
      // Ground under its whole width, at the step's middle and its end, near the ground under its middle: nothing
      // over a kerb's height under any part of it (a rock beside the way it fits between: the side rays start inside
      // it there and never see it), no drop under a side (a ledge tips it).
      const mid = from.clone().add(to).multiplyScalar(0.5);
      for (const c of [mid, to]) for (const k of [-1, -0.5, 0.5, 1]) {
        const gs = groundW(c.clone().addScaledVector(side, k * half));
        if (gs == null || gs - g > 0.35 + Math.abs(k) * half * 0.25 || g - gs > 0.6 + Math.abs(k) * half * 0.25) return null;
      }
      // Its whole width clear along the step, from over its belly to near its roof.
      for (const lat of [-half, 0, half]) for (const y of [clear, (clear + top) / 2, top * 0.9]) {
        const o2 = from.clone().addScaledVector(side, lat).setY(from.y + y);
        const h = this.cast(o2, dir, len + 0.4);
        if (h && h.normal.y < 0.6) return null;
      }
      if (o.water) { const t = o.water(to, g + 3); if (t != null && t - g > 0.5) return null; }
      return w.worldToLocal(to.setY(g)).y;
    };
  }

  /** Room at its sides: how far to move something off a wall it walks along, so half its body is not in the wall
   *  (the step test looks ahead only; an enemy slid along a wall with its middle 2 cm from it, #4784 767). `dir` is
   *  the way it goes; the answer is a move across that, in the world, zero when both sides are clear or both shut. */
  aside(at, dir, y, half) {
    const out = new THREE.Vector3();
    if (!this.group || this.doc.kind === 'equirect' || dir.lengthSq() < 1e-10) return out;
    this.index();
    const across = new THREE.Vector3(-dir.z, 0, dir.x).normalize();
    const P = at.clone().applyMatrix4(this.world.matrixWorld.clone().invert()), R = (half + 1.2) / (this.world.getWorldScale(new THREE.Vector3()).x || 1);
    const shown = this.solid.filter((o, i) => {
      if (o.isSkinnedMesh) return false;
      const b = this.solidBox?.[i];
      if (b && !b.isEmpty() && b.distanceToPoint(P) > R) return false;
      if (!o.userData.collider) for (let q = o; q; q = q.parent) if (!q.visible || q.userData?.npc) return false;
      return true;
    });
    const ray = new THREE.Raycaster(at.clone().setY(at.y + y), across, 0, half);
    const gap = (sign) => { ray.ray.direction.copy(across).multiplyScalar(sign); const h = ray.intersectObjects(shown, false).find((q) => !this.leafy(q)); return h ? h.distance : null; };
    const l = gap(1), r = gap(-1);
    if (l != null && r == null) out.copy(across).multiplyScalar(-(half - l));
    else if (r != null && l == null) out.copy(across).multiplyScalar(half - r);
    return out;
  }

  /** The room's first surface along a line (world): {point, normal, name} or null. For a body that crawls on things
   *  (npcs.js, #4784 773): the normal is the face's, in the world, turned to face the line's start. Leaves are no
   *  surface, nor is a body or anything hidden. */
  cast(from, dir, far, only = null) {
    if (!this.group || this.doc.kind === 'equirect') return null;
    this.index();
    const sc = this.world.getWorldScale(new THREE.Vector3()).x || 1;
    const P = from.clone().applyMatrix4(this.world.matrixWorld.clone().invert()), R = far / sc + 0.5;
    // (only: the pieces a touches() found, already sorted out: cast at them alone.)
    const shown = only || this.solid.filter((o, i) => {
      if (o.isSkinnedMesh || this.leafObj(o)) return false;
      const b = this.solidBox?.[i];
      if (b && !b.isEmpty() && b.distanceToPoint(P) > R) return false;
      if (!o.userData.collider) for (let q = o; q; q = q.parent) if (!q.visible || q.userData?.npc) return false;
      return true;
    });
    const h = new THREE.Raycaster(from, dir.clone().normalize(), 0, far).intersectObjects(shown, false).find((q) => q.face && !this.leafy(q));
    if (!h) return null;
    const normal = h.face.normal.clone().transformDirection(h.object.matrixWorld);
    if (normal.dot(dir) > 0) normal.negate();
    return { point: h.point.clone(), normal, distance: h.distance, name: h.object.name || h.object.parent?.name || '', object: h.object };
  }

  /** Does anything solid of the room meet this box (box in its own frame; m: that frame to the world)? By each piece's
   *  bounds tree, triangle against box, the pieces far from it passed over by their boxes. Unsure: yes. */
  touches(box, m) {
    if (!this.group || this.doc.kind === 'equirect') return [];
    this.index();
    const met = [];
    const lb = box.clone().applyMatrix4(this.world.matrixWorld.clone().invert().multiply(m)), toMesh = new THREE.Matrix4();
    for (let i = 0; i < this.solid.length; i++) {
      const o = this.solid[i];
      if (o.isSkinnedMesh || this.leafObj(o)) continue;
      const b = this.solidBox?.[i];
      if (b && !b.isEmpty() && !b.intersectsBox(lb)) continue;
      if (!o.userData.collider) { let hid = false; for (let q = o; q; q = q.parent) if (!q.visible || q.userData?.npc) { hid = true; break; } if (hid) continue; }
      const bt = o.geometry?.boundsTree;
      if (!bt || o.isInstancedMesh) return true;
      if (bt.intersectsBox(box, toMesh.copy(o.matrixWorld).invert().multiply(m))) met.push(o);
    }
    return met;
  }

  /** Is the air clear for a step (something that flies): rays at these heights over `at`, the body's width. */
  clearAir(at, step, heights, half = 0.3) {
    if (!this.group || this.doc.kind === 'equirect') return true;
    this.index();
    const len = step.length();
    if (len < 1e-6) return true;
    const dir = step.clone().normalize(), across = new THREE.Vector3(-dir.z, 0, dir.x), ray = new THREE.Raycaster(at.clone(), dir, 0, 2 * len + 0.2 + half);
    const P = at.clone().applyMatrix4(this.world.matrixWorld.clone().invert()), R = (2.2 * len + 4 + half) / (this.world.getWorldScale(new THREE.Vector3()).x || 1);
    const shown = this.solid.filter((o, i) => {
      if (o.isSkinnedMesh) return false;
      const b = this.solidBox?.[i];
      if (b && !b.isEmpty() && b.distanceToPoint(P) > R) return false;
      if (!o.userData.collider) for (let q = o; q; q = q.parent) if (!q.visible || q.userData?.npc) return false;
      return true;
    });
    for (const side of [0, -half, half]) for (const y of heights) {
      ray.ray.origin.copy(at).addScaledVector(across, side).setY(at.y + y);
      if (ray.intersectObjects(shown, false).some((q) => !this.leafy(q))) return false;
    }
    return true;
  }

  /** Where somebody coming in by VR stands: in front of the avatar, as near as the set's camera may be, never past it. */
  doorstep(usual = 1.5) {
    return this.limits ? Math.min(Math.max(usual, Math.min(this.limits.distance_m[0], 2)), this.limits.distance_m[1]) : usual;
  }
}
