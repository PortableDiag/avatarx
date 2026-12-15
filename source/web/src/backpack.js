// The agent's backpack (#4784 695, the store's 0.113 row): where each thing in it sits on the pack, and a collider
// that keeps long hair out of the pack while it is worn. The contents are the server's (state.backpack); the store
// gives the pack's stow points and hair collider and each stowable item's offset, all per base body.
import * as THREE from 'three';
import { VRMSpringBoneCollider, VRMSpringBoneColliderShapeCapsule } from '@pixiv/three-vrm';

const DEG = Math.PI / 180;

// The base a body is built on (black, white, netrunner): the store's own word for it on this body's fit, else from
// its store name, else white (the standard family).
export function baseOf(prop, hash, store) {
  const own = prop?.fits?.[hash]?.base;
  if (typeof own === 'string') return own;
  const s = String(store || '').toLowerCase();
  if (/netrunner/.test(s)) return 'netrunner';
  if (/black/.test(s)) return 'black';
  return 'white';
}

const pick = (byBase, base) => byBase?.[base] || byBase?.white || (byBase && Object.values(byBase)[0]) || null;

// A placement on the chest: the stow point, then the item's own offset in the point's frame. null: hidden inside.
export function stowPlacement(pack, item, point, base) {
  const pt = pick(pack?.stow_points, base)?.[point];
  if (!pt) return undefined;
  if (pt.show === false) return null;
  const off = pick(item?.stow?.offset, base) || {};
  const m = (x) => {
    const q = Array.isArray(x.quaternion) && x.quaternion.length === 4 ? new THREE.Quaternion(...x.quaternion)
      : new THREE.Quaternion().setFromEuler(new THREE.Euler(...(x.rotation || [0, 0, 0]).map((d) => d * DEG), 'XYZ'));
    return new THREE.Matrix4().compose(new THREE.Vector3(...(x.position || [0, 0, 0])), q, new THREE.Vector3(1, 1, 1));
  };
  const out = m(pt).multiply(m(off));
  const p = new THREE.Vector3(), q = new THREE.Quaternion();
  out.decompose(p, q, new THREE.Vector3());
  const e = new THREE.Euler().setFromQuaternion(q, 'XYZ');
  return { bone: pt.bone || 'chest', position: p.toArray().map((v) => +v.toFixed(5)), rotation: [e.x, e.y, e.z].map((r) => +(r / DEG).toFixed(3)), stowed: point };
}

// The pack worn now, and its contents' placements (name -> placement, null when inside), for this body.
export function stowed(state, props, hash, store) {
  const list = props || [];
  const pack = list.find((p) => p.stow_points && (state?.worn || []).includes(p.name));
  const out = new Map();
  if (!pack) return { pack: null, map: out };
  const base = baseOf(pack, hash, store);
  for (const e of state?.backpack || []) {
    const item = list.find((p) => p.name === e.item);
    const at = item && stowPlacement(pack, item, e.point, base);
    if (at !== undefined) out.set(e.item, at);
  }
  return { pack, base, map: out };
}

// Long hair off the pack: a capsule on the chest, added to every spring joint's colliders while the pack is worn.
export class HairGuard {
  constructor() { this.on = null; }

  set(vrm, pack, base, flip) {
    const key = pack ? `${pack.name}@${base}` : null;
    if (this.on?.key === key && this.on?.vrm === vrm) return;
    this.clear();
    const c = pack && pick(pack.hair_collider, base);
    const chest = c && vrm?.humanoid?.getNormalizedBoneNode(c.bone || 'chest');
    const joints = [...(vrm?.springBoneManager?.joints || [])];
    if (!chest || !joints.length) return;
    const holder = new THREE.Object3D();
    holder.rotation.y = flip ? Math.PI : 0;
    chest.add(holder);
    const r = Math.max(0.01, +c.radius || 0.07), half = Math.max(0, (+c.height || 0.3) / 2 - r);
    const shape = new VRMSpringBoneColliderShapeCapsule({ offset: new THREE.Vector3(0, -half, 0), tail: new THREE.Vector3(0, half, 0), radius: r });
    const collider = new VRMSpringBoneCollider(shape);
    collider.position.set(...(c.center || [0, 0, 0]));
    holder.add(collider);
    const group = { colliders: [collider], name: 'backpack' };
    for (const j of joints) j.colliderGroups = [...(j.colliderGroups || []), group];
    this.on = { key, vrm, holder, collider, group, joints };
  }

  // Each frame, before the springs move: the collider where the chest is now.
  step() { this.on?.collider.updateWorldMatrix(true, false); }

  clear() {
    if (!this.on) return;
    for (const j of this.on.joints) j.colliderGroups = (j.colliderGroups || []).filter((g) => g !== this.on.group);
    this.on.holder.removeFromParent();
    this.on = null;
  }

  get active() { return !!this.on; }
}
