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
  const hits = raycaster.intersectObjects(pool, true).filter((h) => h.object.visible && h.object !== set?.shadow && !h.object.userData.beam && !h.object.userData.shadow);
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
  const useNodes = new Map((doc.marks || []).filter((m) => m.uses?.node).map((m) => [m.uses.node, m.id]));
  let use = null;
  for (let x = h.object; x && x !== set.group && !use; x = x.parent) use = useNodes.get(x.userData?.name ?? x.name) || useNodes.get(x.name) || null;
  const node = named(h.object, set.group, doc.labels);
  if (!node) return { set: doc.id, title: doc.title, at, ...(use && { use }) };
  const l = doc.labels?.[node];
  return { set: doc.id, title: doc.title, node, label: l?.label || node.replace(/[_-]+/g, ' '), about: l?.about || '', at, ...(use && { use }) };
}

/** The pointing, as words the owner might have said, ahead of what they did say. */
export function pointingWords(p) {
  if (!p) return '';
  if (p.what === 'agent') return '(I am pointing at you.)';
  if (p.label) return `(I am pointing at the ${p.label} in the ${p.title}${p.about ? `: ${p.about}` : ''}.)`;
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
