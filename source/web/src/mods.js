// A gun's installed weapon mods at work (the store's weapon mods, #3910 9566): each part's `effects`, read from the
// gun's item (`attachments[]`: {socket, mount_node, def, glb, effects}). Placed on the gun by props.js (the part's
// model at its mount node, tagged userData.part = its socket); here what it does:
// - muzzle {node, flash: "hide", sounds_when_on}: the round leaves from the part's own muzzle node, its flash hidden,
//   its sounds swapped (fire -> fire_suppressed) when the gun has that sound.
// - light {node, type: spot, color, intensity_cd, inner_cone_deg, outer_cone_deg, range_m, default_on}: a spot light
//   from the part's emitter along the barrel, never shadowing its own gun (the store's contract: self_shadow false).
// - laser {node, color, beam_width_m, dot_size_m, range_m, beam_visible, default_on}: a beam from the emitter along the
//   barrel to the first thing it meets, a dot there.
// - optic {eye_node, lens_node, zoom, type}: a magnified one is the gun's sight (optics.js): brought to his eye, the
//   view is through it at its zoom.
// A light or laser switches on the watch (the gun's page): the owner's pick is kept as the part `mod_<socket>_<kind>`.
import * as THREE from 'three';
import { aimOf, muzzleOf } from './fx.js';

const num = (v, d) => (Number.isFinite(+v) ? +v : d);
// Installed at the store (attachments) and worn beside the gun (worn_parts, props.js mountParts).
export const modsOf = (item) => [...(Array.isArray(item?.attachments) ? item.attachments : []), ...(Array.isArray(item?.worn_parts) ? item.worn_parts : [])].filter((a) => a && a.effects && typeof a.effects === 'object');
export const modKey = (a, kind) => `mod_${String(a.socket || a.mount_node || 'part').replace(/[^A-Za-z0-9_-]/g, '_')}_${kind}`.slice(0, 40);
export const modLabel = (a, kind) => `${a.name || a.def || 'Part'}${kind === 'light' || kind === 'laser' ? '' : ` ${kind}`}`;
// On: the owner's pick, else the part's default_on (a light or a laser on unless it says not).
export function modOn(picks, prop, a, kind) {
  const c = picks?.[prop]?.[modKey(a, kind)];
  return typeof c === 'boolean' ? c : a.effects?.[kind]?.default_on !== false;
}
// The part's model on the gun (props.js tags it with its socket), else null.
export function partNode(root, a) {
  const tag = a.socket || a.mount_node;
  let hit = null;
  root?.traverse((o) => { if (!hit && o.userData?.part === tag) hit = o; });
  return hit;
}
const inPart = (part, name) => (part && name ? part.getObjectByName(THREE.PropertyBinding.sanitizeNodeName(String(name))) || part.getObjectByName(String(name)) : null);
// The node a part's effect names, in that part's model.
export function effectNode(root, a, kind) {
  const e = a.effects?.[kind];
  return inPart(partNode(root, a), e?.node || e?.eye_node);
}
// The installed suppressor's muzzle (or any muzzle part's), else null.
export function modMuzzle(root, item) {
  for (const a of modsOf(item)) if (a.effects.muzzle) { const n = effectNode(root, a, 'muzzle'); if (n) return n; }
  return null;
}
// An installed muzzle part hides the flash.
export const flashHidden = (item) => modsOf(item).some((a) => a.effects.muzzle?.flash === 'hide' || a.effects.muzzle?.flash === false);
// The sounds an installed part names in place of the gun's own (fire -> fire_suppressed).
export const modSounds = (item) => modsOf(item).map((a) => a.effects.muzzle?.sounds_when_on).filter((s) => s && typeof s === 'object');
// A magnified optic on the gun: {eye, lens, zoom}, else null. A reflex sight (zoom 1) is looked through as it is.
export function modOptic(root, item) {
  for (const a of modsOf(item)) {
    const o = a.effects.optic;
    if (!o || num(o.zoom, 1) < 1.5) continue;
    const part = partNode(root, a), eye = inPart(part, o.eye_node || 'eye');
    if (eye) return { eye, lens: inPart(part, o.lens_node || 'lens') || eye, zoom: num(o.zoom, 4), def: a.def };
  }
  return null;
}

// A reflex sight on the gun (an optic at zoom 1, a red dot): {eye, lens}, else null. Looked through as it is: the eye
// on its line, no magnified picture.
export function modReflex(root, item) {
  for (const a of modsOf(item)) {
    const o = a.effects.optic;
    if (!o || num(o.zoom, 1) >= 1.5) continue;
    const part = partNode(root, a), eye = inPart(part, o.eye_node || 'eye');
    if (eye) return { eye, lens: inPart(part, o.lens_node || 'lens') || eye, def: a.def };
  }
  return null;
}

// A red dot or holo built into the gun (the store's weapon.sight.type): its eye node, the lens there too.
function builtInReflex(wd) {
  const st = wd.w?.sight?.type;
  if (!st || !/red.?dot|reflex|holo/i.test(st)) return null;
  const eye = (wd.w.sight.eye_node && wd.root.getObjectByName(wd.w.sight.eye_node)) || wd.root.getObjectByName('sight');
  return eye ? { eye, lens: eye, def: st } : null;
}

// The lights and lasers of the guns in hands, each frame.
export class Mods {
  // h: { wfx, room() -> what a laser meets, picks() -> the page's part picks, scene }
  constructor(h) { this.h = h; this.rigs = new Map(); this.ray = new THREE.Raycaster(); this.count = { lights: 0, lasers: 0 }; }

  step(objs) {
    const seen = new Set();
    for (const obj of objs) {
      if (!obj?.parent) continue;
      const wd = this.h.wfx.of(obj);
      if (!wd) continue;
      const mods = modsOf(wd.item).filter((a) => a.effects.light || a.effects.laser);
      if (!mods.length) continue;
      const muzzle = this.h.wfx.socket(wd, 'muzzle') || muzzleOf(wd.root);
      if (!muzzle) continue;
      const dir = aimOf(muzzle, wd.root);
      for (const a of mods) {
        for (const kind of ['light', 'laser']) {
          if (!a.effects[kind]) continue;
          const node = effectNode(wd.root, a, kind) || partNode(wd.root, a);
          if (!node) continue;
          const key = `${wd.root.uuid}:${modKey(a, kind)}`;
          seen.add(key);
          const on = modOn(this.h.picks(), wd.prop, a, kind);
          let r = this.rigs.get(key);
          if (!r) { r = kind === 'light' ? this.light(a.effects.light) : this.laser(a.effects.laser); r.node = node; this.rigs.set(key, r); }
          if (r.node !== node) { r.node = node; if (r.spot) node.add(r.spot, r.spot.target); }
          if (kind === 'light') this.aimLight(r, node, dir, on);
          else {
            // His colour for this gun's laser (the owner, 2026-12-24: "red green orange pink blue").
            const c = this.h.laserColor?.(wd.prop, a);
            if (c != null && r.color !== c) { r.color = c; r.beam.material.color.set(c); r.dot.material.color.set(c); }
            this.aimLaser(r, node, dir, on, wd.root);
          }
        }
      }
    }
    for (const [k, r] of this.rigs) if (!seen.has(k)) { this.drop(r); this.rigs.delete(k); }
    this.reflexStep(objs);
  }

  // A red dot or a holo's reticle as the real ones are: seen out along the bore, where the rounds go (#4784 1019, the
  // owner: "smg with a holo sight all lined up on a target still doesn't hit it": the sight's glass was all there was,
  // and lined up through it his eye was on no line the rounds took). The dot is a real point 40 m down the barrel's
  // line, so both eyes see it out there; it shows only while his eye looks through the sight's glass at it.
  reflexStep(objs) {
    const eye = this.h.eye?.();
    const used = new Set();
    if (eye) for (const obj of objs) {
      if (!obj?.parent) continue;
      const wd = this.h.wfx.of(obj);
      const rf = wd && (modReflex(wd.root, wd.item) || builtInReflex(wd));
      if (!rf) continue;
      const muzzle = this.h.wfx.socket(wd, 'muzzle') || muzzleOf(wd.root);
      if (!muzzle) continue;
      const key = wd.root.uuid; used.add(key);
      let d = this.dots?.get(key);
      if (!d) { (this.dots ||= new Map()).set(key, d = this.reticle(/holo|eotech/i.test(`${rf.def || ''} ${wd.w?.sight?.type || ''}`))); }
      const M = muzzle.getWorldPosition(new THREE.Vector3()), D = aimOf(muzzle, wd.root).normalize();
      const T = M.clone().addScaledVector(D, 40);
      const L = rf.lens.getWorldPosition(new THREE.Vector3());
      // His eye's line to the dot through the glass: within the glass's round, the glass between them, near his eye.
      // (Either eye: he sights with one.)
      let off = 9, along = 0;
      for (const e of eye) {
        const n = T.clone().sub(e).normalize(), a = L.clone().sub(e).dot(n), o = L.clone().sub(e).addScaledVector(n, -a).length();
        if (o < off) { off = o; along = a; }
      }
      d.visible = along > 0.02 && along < 0.6 && off < (rf.r || 0.022);
      d.position.copy(T);
      this.count.dots = (this.count.dots || 0) + (d.visible ? 1 : 0);
      this.lastDot = { visible: d.visible, off: +off.toFixed(4), along: +along.toFixed(3) };
    }
    for (const [k, d] of this.dots || []) if (!used.has(k)) { d.parent?.remove(d); d.material.map?.dispose(); d.material.dispose(); this.dots.delete(k); }
  }
  reticle(holo) {
    const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d');
    x.fillStyle = x.strokeStyle = '#ff3324'; x.shadowColor = '#ff3324'; x.shadowBlur = 6;
    x.beginPath(); x.arc(64, 64, holo ? 5 : 9, 0, Math.PI * 2); x.fill();
    if (holo) { x.lineWidth = 4; x.beginPath(); x.arc(64, 64, 52, 0, Math.PI * 2); x.stroke(); }
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending, toneMapped: false }));
    // 40 m off: the dot about 3 MOA, a holo's ring about 65 MOA across.
    sp.scale.setScalar(holo ? 0.9 : 0.14); sp.renderOrder = 9990; sp.userData.ui = true; sp.raycast = () => {}; sp.frustumCulled = false; sp.visible = false;
    this.h.scene.add(sp);
    return sp;
  }

  light(e) {
    // The store's candela in the page's light: its rooms are lit at about 2, so a 12000 cd light is about 100 here.
    const c = Array.isArray(e.color) ? new THREE.Color(...e.color.map((v) => num(v, 1))) : new THREE.Color(1, 1, 1);
    const spot = new THREE.SpotLight(c, 0, num(e.range_m, 40), THREE.MathUtils.degToRad(THREE.MathUtils.clamp(num(e.outer_cone_deg, 20), 2, 60)), 0, 2);
    const inner = num(e.inner_cone_deg, 5), outer = Math.max(inner + 1, num(e.outer_cone_deg, 20));
    spot.penumbra = THREE.MathUtils.clamp(1 - inner / outer, 0, 1);
    spot.castShadow = false;   // never its own gun's shadow (self_shadow false)
    spot.userData.ui = true;
    this.count.lights++;
    return { spot, full: THREE.MathUtils.clamp(num(e.intensity_cd, 12000) / 120, 5, 400) };
  }

  aimLight(r, node, dir, on) {
    if (r.spot.parent !== node) node.add(r.spot, r.spot.target);
    // Its target along the barrel, in the emitter's own frame.
    const q = node.getWorldQuaternion(new THREE.Quaternion()).invert();
    r.spot.position.set(0, 0, 0);
    r.spot.target.position.copy(dir).applyQuaternion(q).multiplyScalar(2);
    r.spot.intensity = on ? r.full : 0;   // off by its strength, not removed: a light taken out recompiles every material
  }

  laser(e) {
    const c = Array.isArray(e.color) ? new THREE.Color(...e.color.map((v) => num(v, 1))) : new THREE.Color(1, 0.05, 0.03);
    const mat = new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending });
    const w = THREE.MathUtils.clamp(num(e.beam_width_m, 0.0015), 0.0008, 0.01);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(w / 2, w / 2, 1, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.5), mat);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(THREE.MathUtils.clamp(num(e.dot_size_m, 0.012), 0.004, 0.05) / 2, 10, 8), mat.clone());
    dot.material.opacity = 0.95;
    for (const m of [beam, dot]) { m.userData.ui = true; m.userData.beam = true; m.frustumCulled = false; m.raycast = () => {}; }
    beam.visible = e.beam_visible !== false;
    this.h.scene.add(beam, dot);
    this.count.lasers++;
    return { beam, dot, range: THREE.MathUtils.clamp(num(e.range_m, 120), 1, 500), showBeam: e.beam_visible !== false };
  }

  aimLaser(r, node, dir, on, root) {
    if (!on) { r.beam.visible = false; r.dot.visible = false; r.hit = null; return; }
    const from = node.getWorldPosition(new THREE.Vector3());
    this.ray.set(from, dir); this.ray.far = r.range;
    const room = this.h.room?.();
    const hit = room ? this.ray.intersectObject(room, true).find((h) => h.face && !h.object.userData?.ui && !h.object.userData?.beam && !isIn(h.object, root) && seen(h.object)) : null;
    const len = hit ? hit.distance : r.range;
    r.beam.visible = r.showBeam;
    r.beam.position.copy(from);
    r.beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
    r.beam.scale.set(1, 1, len);
    r.dot.visible = !!hit;
    if (hit) r.dot.position.copy(hit.point).addScaledVector(dir, -0.002);
    r.hit = hit ? hit.point.toArray().map((v) => +v.toFixed(3)) : null;
  }

  drop(r) {
    if (r.spot) { r.spot.parent?.remove(r.spot); r.spot.target.parent?.remove(r.spot.target); r.spot.dispose?.(); }
    for (const m of [r.beam, r.dot]) if (m) { m.parent?.remove(m); m.geometry.dispose(); m.material.dispose(); }
  }

  clear() { for (const r of this.rigs.values()) this.drop(r); this.rigs.clear(); }

  snapshot() {
    if (this.lastDot) this.count.lastDot = this.lastDot;
    return [...this.rigs.entries()].map(([k, r]) => ({ key: k.split(':')[1], color: r.beam ? '#' + r.beam.material.color.getHexString() : undefined, light: r.spot ? +r.spot.intensity.toFixed(1) : undefined, laser: r.beam ? (r.dot.visible || r.beam.visible) : undefined, hit: r.hit || null }));
  }
}

function isIn(o, root) { for (let x = o; x; x = x.parent) if (x === root) return true; return false; }
function seen(o) { for (let x = o; x; x = x.parent) if (x.visible === false) return false; return true; }
