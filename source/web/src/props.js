// Props: small glTF models (a phone, a mug, a chair) that a clip holds or stands beside. Each comes with
// placements per clip (store.rs parse_attach): a VRM humanoid bone, in VRM 1.0's normalized bone space
// (+Y up, +Z the model's forward), or "floor", in the avatar's own space; position in metres, rotation
// in degrees (XYZ), the .glb's origin at its grip or contact point. A prop shows only while a clip it
// names plays. No props, or one that fails to load, and every clip plays exactly as before.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const DEG = Math.PI / 180;
const cache = new Map();  // "name@rev" -> Promise<{root, animations}>
// A store gun's installed parts and skin (store 0.99), by prop name: put on the model once, as it loads, so every copy
// of it (the agent's hand, yours in VR) shows them. A new part or skin changes the prop's rev, so it loads again.
const looks = new Map();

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
      root.userData.prop = name;  // which prop a clone of it is (an item's sounds, items.js)
      if (!file && looks.has(name)) await dress(name, root, looks.get(name)).catch((e) => console.warn(`${name}: its parts or skin: ${e.message}`));
      return { root, animations: g.animations || [] };
    }).catch((err) => { cache.delete(key); throw err; }));
  }
  return cache.get(key);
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
      root.traverse((o) => { o.frustumCulled = false; });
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
async function dress(name, root, item) {
  const jobs = [];
  for (const a of Array.isArray(item.attachments) ? item.attachments : []) {
    if (!a?.glb || !item.fx_files?.includes(a.glb) || !a.mount_node) continue;
    const want = THREE.PropertyBinding.sanitizeNodeName(String(a.mount_node));
    const node = root.getObjectByName(want) || root.getObjectByName(String(a.mount_node));
    if (!node) { console.warn(`${name}: no mount node ${a.mount_node} for its ${a.def || 'part'}`); continue; }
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
export function clipKeys(name) {
  if (!name) return [];
  const keys = [name];
  const bare = name.replace(/^bnb-/, '');
  if (bare !== name) keys.push(bare);
  for (const k of [...keys]) if (k.endsWith('-broad')) keys.push(k.slice(0, -6));
  return keys;
}

// A prop's slots: its own model, and each other build (a Santa hat per hair family) a placement may name
// with `file`, kept as <name>~<file>. Only one slot of a prop shows at a time.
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
    // Floor props stand in the avatar's space as the viewer sees it (+Z forward), whatever the file's.
    this.floor = new THREE.Group();
    this.floor.name = 'avatarx-props-floor';
    this.floor.userData.notBody = true;
    vrm.scene.add(this.floor);
    this.floor.quaternion.copy(vrm.scene.quaternion).invert();
    // For tests on a real page: each prop, whether it shows, where it is and where its bone is.
    window.__propsBody = () => ({ hash: this.hash, store: this.store, flip: this.flip, meta: vrm.meta?.metaVersion });
    window.__flipProps = (on) => { this.flip = on; for (const h of this.held.values()) if (h.frame?.parent && h.frame.parent !== this.floor) h.frame.rotation.set(0, on ? Math.PI : 0, 0); };
    window.__bone = (b) => vrm.humanoid?.getNormalizedBoneNode(b)?.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(4)) || null;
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
    return Promise.all(this.list.flatMap((p) => slots(p).filter((s) => !this.held.has(s.key)).map((s) => this.load(p, s))));
  }

  async load(p, s = slots(p)[0]) {
    const slot = { rev: s.rev, file: s.file, obj: null, frame: null, holder: null, at: null, mixer: null, anims: [], loop: null, lastT: null };
    this.held.set(s.key, slot);
    try {
      const model = await loadModel(p.name, p.rev, s.file);
      if (this.held.get(s.key) !== slot) return;
      const obj = model.root.clone(true);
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
      this.onLoad?.(obj);
    } catch (err) {
      this.report('prop_failed', `${s.key}: ${err.message}`);
    }
  }

  drop(name) {
    const h = this.held.get(name);
    h?.frame?.parent?.remove(h.frame);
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
  placementFor(p, clip) {
    if (this.unsupported(p, clip)) return null;
    for (const k of clipKeys(clip)) {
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

  // active: the clips driving the body now, the one that shows most first ([{name, weight}]).
  update(active, dt = 0) {
    // A hand holding a worn item (a weapon, #4784): another prop's clip placement on that hand stays away, so a
    // blaster clip plays with the pistol in hand, not a second gun beside it.
    const itemHands = new Set(this.list.filter((p) => p.item && this.worn.includes(p.name)).map((p) => this.wornAt(p)?.bone).filter((b) => b && b !== 'floor'));
    for (const p of this.list) {
      const base = this.held.get(p.name);
      if (!base?.frame) continue;
      const mine = slots(p).map((s) => this.held.get(s.key)).filter((x) => x?.frame);
      const shown = mine.some((x) => x.frame.visible);
      let at = null;
      let by = null;
      for (const a of active) {
        if (isTalk(a.name) && !this.performance) continue;
        // Shown from a quarter in and kept to a tenth out, so a weight hovering near one line never flickers.
        if (a.weight < (shown ? 0.1 : 0.25)) continue;
        at = this.placementFor(p, a.name);
        // A stand-in piece of furniture (the seated clip's chair) is for open ground: on a room's own seat it is
        // dropped (#4784 104: a red chair appeared through the Board Room's). stand_in from the store; "chair" until then.
        if (at && this.roomSeat && (p.stand_in === 'seat' || (!p.stand_in && /^(chair|stool|seat)$/.test(p.name)))) at = null;
        // The pack's own rule: a placement marked when "performance" shows only in a performance video.
        if (at && at.when === 'performance' && !this.performance) at = null;
        // A hand already holding something (a room's cocoa mug handed over, #4784 291): the clip's own copy stays away,
        // and the clip plays with what is in the hand.
        if (at && at.bone !== 'floor' && this.handFull?.(at.bone)) at = null;
        if (at && itemHands.has(at.bone) && !(p.item && this.worn.includes(p.name))) at = null;
        // show: [on, off] seconds into the clip: only then (a hand closing on it in an -in clip, opening in -out).
        if (at && Array.isArray(at.show) && typeof a.t === 'number' && (a.t < at.show[0] || a.t > at.show[1])) at = null;
        if (at) { by = a; break; }
      }
      // Worn (#4784 96): no clip of its own placing it now, so it sits where it is worn, unless its put-on or
      // take-off clip is playing: that clip's own placement (its show window) is the hand bringing it there.
      if (!at && this.worn.includes(p.name)) {
        const own = [p.keep_on?.put_on, p.keep_on?.take_off].filter(Boolean);
        const busy = own.length && active.some((a) => a.weight > 0.1 && clipKeys(a.name).some((k) => own.includes(k)));
        if (!busy) at = this.wornAt(p);
      }
      // The build this placement names, when it is here; else the prop's own model.
      const h = (at?.file && mine.find((x) => x.file === at.file)) || base;
      for (const x of mine) if (x !== h || !at) { x.frame.visible = false; this.animate(x, null, null, dt); }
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
      this.animate(h, at, by, dt);
    }
  }

  // A fire clip (fire, shoot) on a prop with a muzzle shoots at the placement's fire_at seconds, else its prop_anim's
  // times, else 0.1 s in, each pass (#4784 305). A held laser beams by itself (fx.js).
  fireCheck(h, at, by, dt) {
    const t = typeof by?.t === 'number' ? by.t : null;
    const prev = h.fireT;
    h.fireT = t;
    // A store weapon's handling clip (weapon-<id>-<stance>-<action>) with its own fire times fires at them, auto too.
    if (t === null || !this.onFire || !((Array.isArray(at.fire_at) && /^weapon-/.test(by.name || '')) || /(^|[-_])(fire|shoot|shot)([-_]|$)/i.test(by.name || ''))) return;
    const times = [].concat(at.fire_at ?? at.prop_anim?.at ?? 0.1).filter((x) => typeof x === 'number');
    const crossed = times.some((x) => (prev === null || prev === undefined || prev > t) ? (x <= t && x >= t - Math.max(dt, 1e-3)) : (x > prev && x <= t));
    if (crossed) this.onFire(h.obj);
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
