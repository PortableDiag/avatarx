// Pointing at a part of the room (a click, a tap, or a VR trigger): what is there, for the agent to hear with the
// owner's next words. A set names its parts (set.json labels: {node: {label, about}}); a part with no label goes by
// its node name; a 360 picture has no parts, so only the direction is told (BnB #3910 8093/8094/8095).
import * as THREE from 'three';

const RAD = Math.PI / 180;

function named(o, root, labels) {
  let first = null;
  for (let x = o; x && x !== root; x = x.parent) {
    if (x.name && labels?.[x.name]) return x.name;
    if (!first && x.name && !/^(mesh|object|node|group|scene)?_?\d*$/i.test(x.name)) first = x.name;
  }
  return first;
}

/**
 * What the ray meets first: the agent's body, else a part of the set. Null when it meets nothing there is to name.
 * targets: { set: StageSet, body: THREE.Object3D|null, agent: name }.
 */
export function pick(raycaster, { set, body, agent }) {
  const doc = set?.doc;
  const pool = [];
  if (body?.visible) pool.push(body);
  if (set?.group?.visible) pool.push(set.group);
  // Seen only: a node in a hidden group (an escape room's later state) is not there to point at.
  const seen = (o) => { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; };
  const hits = raycaster.intersectObjects(pool, true).filter((h) => seen(h.object) && h.object !== set?.shadow && !h.object.userData.beam && !h.object.userData.shadow);
  const h = hits[0];
  if (!h) return null;
  let inBody = false;
  for (let x = h.object; x; x = x.parent) if (x === body) { inBody = true; break; }
  const at = h.point.toArray().map((v) => +v.toFixed(2));
  if (inBody) return { what: 'agent', label: agent, at };
  if (!doc) return null;
  if (doc.kind !== 'mesh') {
    // A 360: the direction from the mark, as a person would say it.
    const d = raycaster.ray.direction, yaw = Math.atan2(d.x, -d.z) / RAD, pitch = Math.asin(Math.max(-1, Math.min(1, d.y))) / RAD;
    return { set: doc.id, title: doc.title, yaw: Math.round(yaw), pitch: Math.round(pitch), at };
  }
  // Every name from the part hit up to the room (a dial ring inside the dial): what an escape room acts on.
  const chain = [];
  for (let x = h.object; x && x !== set.group; x = x.parent) { const n = x.userData?.name ?? x.name; if (n && !chain.includes(n)) chain.push(n); }
  const useNodes = new Map((doc.marks || []).filter((m) => m.uses?.node).map((m) => [m.uses.node, m.id]));
  let use = null;
  for (let x = h.object; x && x !== set.group && !use; x = x.parent) use = useNodes.get(x.userData?.name ?? x.name) || useNodes.get(x.name) || null;
  let node = named(h.object, set.group, doc.labels);
  // A part with no label of its own (a wall, the room's shell: #4784 26): the labelled thing nearest the point,
  // within NEAR (a porthole in the wall, a screen on it); else the surface, by what its name says, in the room. A raw
  // mesh name is never told as if it were a thing.
  const part = node;
  if (!node || !doc.labels?.[node]) {
    const near = nearestLabelled(set, doc.labels, h.point) || behind(set, doc.labels, raycaster.ray);
    if (near) {
      node = near;
      if (!use) use = useNodes.get(near) || null;
    }
  }
  // The room's mark the point is on (a dance spot on a stage, a seat): within 0.7 m along the floor, about its height.
  // What can be put there is offered on it (#4784 35/39).
  const mark = use || markNear(set, doc, h.point);
  if (mark) use = use || null;
  const l = node && doc.labels?.[node];
  if (!l) {
    const surface = surfaceOf(part);
    return { set: doc.id, title: doc.title, ...(part && { part }), ...(surface && { label: surface, surface: true }), at, ...(use && { use }), ...(mark && { mark }), chain };
  }
  return { set: doc.id, title: doc.title, node, label: l.label || node.replace(/[_-]+/g, ' '), about: l.about || '', at, ...(part !== node && part && { part }), ...(use && { use }), ...(mark && { mark }), chain };
}

const NEAR = 0.6;
function markNear(set, doc, point) {
  let best = null, bestD = 0.7;
  for (const m of doc.marks || []) {
    const s = set.spotOf?.(m.id);
    if (!s || Math.abs(point.y - s.pos.y) > 0.5) continue;
    const d = Math.hypot(point.x - s.pos.x, point.z - s.pos.z);
    if (d < bestD) { bestD = d; best = m.id; }
  }
  return best;
}
const box = new THREE.Box3();
// The labelled node whose bounds come nearest the point (0 inside them), within NEAR metres; null if none.
function nearestLabelled(set, labels, point) {
  if (!labels || !set.world) return null;
  let best = null, bestD = NEAR;
  set.world.traverse((o) => {
    const n = o.userData?.name ?? o.name;
    if (!n || !labels[n] || o === set.world) return;
    box.setFromObject(o);
    if (box.isEmpty()) return;
    const d = box.distanceToPoint(point);
    if (d < bestD) { bestD = d; best = n; }
  });
  return best;
}
// The first labelled node whose bounds the ray passes through, even past what it met (a planet seen through a
// porthole in the wall); null if none.
const hitAt = new THREE.Vector3();
function behind(set, labels, ray) {
  if (!labels || !set.world) return null;
  let best = null, bestD = Infinity;
  set.world.traverse((o) => {
    const n = o.userData?.name ?? o.name;
    if (!n || !labels[n] || o === set.world) return;
    box.setFromObject(o);
    if (box.isEmpty() || !ray.intersectBox(box, hitAt)) return;
    const d = hitAt.distanceTo(ray.origin);
    if (d < bestD) { bestD = d; best = n; }
  });
  return best;
}

// The kind of surface a part's name says it is (wall_right, floor, ceiling...), as words; null if it says none.
function surfaceOf(name) {
  const w = (name || '').toLowerCase();
  for (const [k, words] of [[/wall/, 'wall'], [/floor|ground/, 'floor'], [/ceil|roof/, 'ceiling'], [/door/, 'door'], [/window|glass/, 'window']]) if (k.test(w)) return words;
  return null;
}

/** The pointing, as words the owner might have said, ahead of what they did say. */
export function pointingWords(p) {
  if (!p) return '';
  if (p.what === 'agent') return '(I am pointing at you.)';
  const the = (x) => (/^(the|a|an) /i.test(x || '') ? x : `the ${x}`);  // "the the city at night"
  if (p.label && p.surface) return `(I am pointing at ${the(p.label)} of ${the(p.title)}.)`;
  if (p.label) return `(I am pointing at ${the(p.label)} in ${the(p.title)}${p.about ? `: ${p.about}` : ''}.)`;
  if (p.yaw !== undefined) {
    const side = Math.abs(p.yaw) < 30 ? 'ahead' : Math.abs(p.yaw) > 150 ? 'behind us' : p.yaw > 0 ? 'to the right' : 'to the left';
    const up = p.pitch > 20 ? ', up high' : p.pitch < -20 ? ', down on the ground' : '';
    return `(I am pointing at something in the ${p.title}, ${side}${up}.)`;
  }
  return `(I am pointing at something in the ${p.title}.)`;
}

/** A short ring where the owner pointed, gone after a moment. */
export function marker(scene, at) {
  const m = new THREE.Mesh(new THREE.RingGeometry(0.05, 0.08, 24), new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.9, depthTest: false, side: THREE.DoubleSide }));
  m.position.fromArray(at);
  m.renderOrder = 10;
  m.userData.born = performance.now();
  scene.add(m);
  return m;
}
