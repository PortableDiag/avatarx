// Weapons v2 (Bots & Borgs store 0.98.0): a store weapon fires as its definition says. Its item part carries
// `weapon` (the definition's components.weapon): fire modes and the selector, magazine, recoil, the tracer, muzzle
// flash and casing, an impact decal and burst per surface, the RPG's rocket, trail and explosion, the flamethrower's
// stream and fuel, the minigun's spin. Each effect is a model the store names by sha256, kept beside the prop
// (/api/props/<name>/fx?file=<sha>.glb); one that is not here yet is drawn as a plain stand-in. A shot still travels
// and hits through fx.js (its ray), unseen: this draws what is seen and plays what is heard.
import { Flames } from './flame.js';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { muzzleOf, aimOf, findNode } from './fx.js';
import { muzzleName, flashScale, showParts } from './parts.js';
import { modMuzzle, flashHidden } from './mods.js';

const MAX_DECALS = 160, MAX_CASINGS = 60, GRAVITY = 9.8;
const AXIS = { '+x': [1, 0, 0], '-x': [-1, 0, 0], '+y': [0, 1, 0], '-y': [0, -1, 0], '+z': [0, 0, 1], '-z': [0, 0, -1] };
const axisOf = (s, d = '+z') => new THREE.Vector3(...(AXIS[String(s || d).toLowerCase()] || AXIS[d]));
const num = (x, d) => (typeof x === 'number' && Number.isFinite(x) ? x : d);
// The store's effective stats (store 0.99: the weapon with its installed parts): a magazine, a range, else the weapon's.
const magOf = (wd) => Math.max(1, Math.round(num(wd.item.stats?.magazine, num(wd.w.magazine, 30))));
// A tube magazine fed a shell at a time (the store's Tactical Shotgun, #3910 9355: `reload.type` "tube"): what it
// holds with one in the chamber (`ammo.max_loaded`: 7 in the tube + 1), else the magazine.
const tubeOf = (wd) => wd.w.reload?.type === 'tube';
const capOf = (wd) => (tubeOf(wd) && wd.w.ammo ? Math.max(1, Math.round(num(wd.w.ammo.max_loaded, num(wd.w.ammo.tube_capacity, magOf(wd)) + num(wd.w.ammo.chamber, 0)))) : magOf(wd));
// A pellet's own way inside the pattern: `cone` is the pattern's whole angle.
const spreadDir = (dir, cone) => {
  if (!(cone > 0)) return dir.clone();
  const u = Math.abs(dir.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0), x = new THREE.Vector3().crossVectors(dir, u).normalize(), y = new THREE.Vector3().crossVectors(dir, x);
  const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * Math.tan(cone / 2);
  return dir.clone().addScaledVector(x, Math.cos(a) * r).addScaledVector(y, Math.sin(a) * r).normalize();
};
const rangeOf = (wd, d) => num(wd.item.stats?.range_m, num(wd.w.range_m, d));

// What a hit landed on, as the definition's surfaces name them: a body is flesh; else the hit mesh's and its
// material's names; else the first of concrete, stone the weapon knows.
const SURFACES = [['flesh', /skin|body|face|flesh|hand|arm|leg/i], ['glass', /glass|window|mirror|screen/i], ['metal', /metal|steel|iron|chrome|alumin|pipe|rail|car|machine/i],
  ['wood', /wood|timber|plank|table|desk|door|crate|shelf|floor_?board/i], ['water', /water|pool|lake|sea|ocean|river/i],
  ['dirt', /dirt|soil|sand|grass|mud|ground|earth|terrain/i], ['concrete', /concrete|asphalt|cement/i], ['stone', /stone|brick|rock|marble|tile|wall/i]];
export function surfaceOf(hit, surfaces) {
  const have = Object.keys(surfaces || {});
  if (!have.length) return null;
  if (hit?.object?.isBone || hit?.object?.isSkinnedMesh) return have.includes('flesh') ? 'flesh' : have[0];
  // The material first, then the node names: the courtyard's asphalt is concrete though its node is called "ground"
  // (#4784 511: it read as dirt).
  const mats = [].concat(hit?.object?.material || []).map((m) => m?.name || '').join(' ');
  const names = [];
  for (let o = hit?.object; o && names.length < 6; o = o.parent) names.push(o.name || '');
  for (const text of [mats, names.join(' ')]) for (const [s, re] of SURFACES) if (have.includes(s) && re.test(text)) return s;
  return ['concrete', 'stone', 'wood', 'dirt'].find((s) => have.includes(s)) || have[0];
}

// A surface's decal. A name in place of one (the store's "impact-dirt", #4784 511) is never a silent no-mark: the
// weapon's own object decal named so, else a plain hole the size of this weapon's own (its calibre), tinted for the
// surface, for that decal's lifetime.
const TINTS = { dirt: [0x2a2117, 0.9], stone: [0x2b2a28, 0.85], water: [0xcfe3ea, 0.35], concrete: [0x1c1b19, 0.85] };
export function decalOf(surfaces, kind) {
  const sf = surfaces?.[kind] || {};
  if (sf.decal && typeof sf.decal === 'object') return sf.decal;
  if (typeof sf.decal !== 'string' || !sf.decal) return null;
  const objs = Object.entries(surfaces).map(([k, v]) => [k, v?.decal]).filter(([, v]) => v && typeof v === 'object');
  const named = objs.find(([, v]) => [v.id, v.name].includes(sf.decal));
  if (named) return named[1];
  const like = (objs.find(([k]) => k === 'concrete') || objs.find(([k]) => k === 'stone') || objs[0])?.[1] || {};
  const [tint, opacity] = TINTS[kind] || TINTS.concrete;
  return { size_m: like.size_m, lifetime_s: kind === 'water' ? 1.5 : like.lifetime_s, normal_axis: '+Z', depth_bias_m: like.depth_bias_m, tint, opacity, named: sf.decal };
}

// A rail gun: an energy weapon whose round leaves faster than 1.5 km/s.
const isRail = (w) => w?.damage?.type === 'energy' && num(w?.projectile?.speed_mps, 0) >= 1500;
// Its fire takes are some other gun's (the same files as a ballistic gun's): the store has given it no sound of its own.
function genericFire(items, prop) {
  const mine = (items.itemOf(prop)?.sounds?.fire || []).map((t) => t.ogg);
  if (!mine.length) return true;
  for (const [n, it] of items.items) if (n !== prop && it?.weapon?.damage?.type === 'ballistic' && (it.sounds?.fire || []).some((t) => mine.includes(t.ogg))) return true;
  return false;
}
// The rail's discharge, made here: a capacitor whine rising, a sharp crack, a low thump under it.
function railZap(sound) {
  if (!sound?.start?.()) return;
  const ctx = sound.ctx, out = sound.sfx(), t = ctx.currentTime;
  const whine = ctx.createOscillator(), wg = ctx.createGain();
  whine.type = 'sawtooth'; whine.frequency.setValueAtTime(500, t); whine.frequency.exponentialRampToValueAtTime(3200, t + 0.09);
  wg.gain.setValueAtTime(0.0001, t); wg.gain.exponentialRampToValueAtTime(0.18, t + 0.07); wg.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
  whine.connect(wg).connect(out); whine.start(t); whine.stop(t + 0.13);
  const n = Math.floor(ctx.sampleRate * 0.45), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.06));
  const crack = ctx.createBufferSource(), hp = ctx.createBiquadFilter(), cg = ctx.createGain();
  crack.buffer = buf; hp.type = 'highpass'; hp.frequency.value = 1800; cg.gain.value = 0.9;
  crack.connect(hp).connect(cg).connect(out); crack.start(t + 0.1);
  const ring = ctx.createOscillator(), rg = ctx.createGain();
  ring.type = 'sine'; ring.frequency.setValueAtTime(5200, t + 0.1); ring.frequency.exponentialRampToValueAtTime(1400, t + 0.5);
  rg.gain.setValueAtTime(0.12, t + 0.1); rg.gain.exponentialRampToValueAtTime(0.0001, t + 0.55);
  ring.connect(rg).connect(out); ring.start(t + 0.1); ring.stop(t + 0.56);
  const thump = ctx.createOscillator(), tg = ctx.createGain();
  thump.type = 'sine'; thump.frequency.setValueAtTime(110, t + 0.1); thump.frequency.exponentialRampToValueAtTime(38, t + 0.4);
  tg.gain.setValueAtTime(0.7, t + 0.1); tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
  thump.connect(tg).connect(out); thump.start(t + 0.1); thump.stop(t + 0.46);
}

export class WeaponFx {
  // h: { scene, fx (fx.js), items (items.js ItemSounds), buzz?(obj), report? }
  constructor(h) {
    this.h = h;
    this.layer = new THREE.Group();
    this.layer.name = 'avatarx-weapon-fx';
    this.layer.userData.fx = true;
    h.scene.add(this.layer);
    // Two flash lights, shared: every light, lit or not, is worked out for each lit pixel in both eyes (four idle ones
    // were a fair part of his graphics card's frame, 2026-12-25).
    this.lights = Array.from({ length: 2 }, () => { const L = new THREE.PointLight(0xffffff, 0, 10, 2); L.userData.fx = true; this.layer.add(L); return { L, until: 0 }; });
    this.models = new Map();   // "prop/sha" -> Promise<Object3D|null>
    this.state = new WeakMap();  // held object -> its weapon state
    this.live = []; this.fireFx = new Flames();            // short-lived things: { obj, t, life, v?, spin?, grow?, fade?, onEnd? }
    this.decals = [];
    this.casings = [];
    this.firing = new Set();   // objects with the trigger held
    this.recoils = new Set();
    this.shots = 0; this.tracers = 0; this.impacts = []; this.explosions = 0; this.flames = 0;
    this.std = { flash: new THREE.SphereGeometry(1, 10, 8), unit: new THREE.BoxGeometry(1, 1, 1) };
  }

  // The weapon part of a held object's item (v2 only: it has fire_control, a tracer, a flash or a stream), else null.
  of(obj) {
    const prop = this.h.items.propOf(obj);
    const item = this.h.items.heldItem ? this.h.items.heldItem(obj, this.h.items.itemOf(prop)) : this.h.items.itemOf(prop);
    const w = item?.weapon;
    if (!w || w.class === 'melee' || !(w.fire_control || w.tracer || w.muzzle_flash || w.projectile?.kind)) return null;
    const root = this.rootOf(obj, prop);
    if (w.attachments) showParts(prop, item, root);
    return { prop, item, w, root };
  }

  rootOf(obj, prop) {
    let r = obj;
    for (let o = obj; o; o = o.parent) if (o.userData?.prop === prop) r = o;
    return r;
  }

  st(obj, wd) {
    let s = this.state.get(obj);
    if (!s) {
      const fc = wd.w.fire_control || {};
      const order = fc.selector?.order || fc.mode_order || [fc.default_mode || 'semi'];
      const fuel = wd.w.fuel;
      s = { mode: fc.selector?.default || fc.default_mode || order.find((m) => m !== 'safe') || 'semi', order,
        rounds: fuel ? num(fuel.capacity_units, 100) : (this.h.magazine?.(wd) ?? capOf(wd)), reloading: 0, next: 0, n: 0, spin: 0, yaw: 1, held: false, pressed: false };
      this.state.set(obj, s);
    }
    return s;
  }

  // An effect model: its scene, loaded once a prop (cloned for each use), else null when the page does not have it.
  model(prop, sha, item) {
    if (!sha) return Promise.resolve(null);
    const key = `${prop}/${sha}`;
    if (!this.models.has(key)) {
      const here = !item?.fx_files || item.fx_files.includes(sha);
      this.models.set(key, !here ? Promise.resolve(null) : fetch(`/api/props/${encodeURIComponent(prop)}/fx?file=${encodeURIComponent(sha)}`)
        .then((r) => { if (!r.ok) throw new Error(`the server answered ${r.status}`); return r.arrayBuffer(); })
        .then((b) => new GLTFLoader().parseAsync(b, ''))
        .then((g) => { this.loaded = (this.loaded || 0) + 1; g.scene.traverse((o) => { o.userData.fx = true; if (o.material) { for (const m of [].concat(o.material)) { m.depthWrite = false; m.transparent = true; } } }); return g.scene; })
        .catch((e) => { this.h.report?.('weapon_fx', `${prop} ${sha.slice(0, 8)}: ${e.message}`); return null; }));
    }
    return this.models.get(key);
  }

  // A copy of that model into the scene now (a stand-in meanwhile, swapped when it loads), or the stand-in alone.
  // The stand-in comes at its own size in metres; the model at the definition's scale (modelScale). The group's own
  // scale is left for the effect's growth (1 at its start), so it grows either the same way.
  spawn(wd, sha, standIn, modelScale = 1) {
    const g = new THREE.Group();
    g.userData.fx = true;
    const s = standIn?.();
    if (s) { s.userData.fx = true; g.add(s); }
    this.layer.add(g);
    if (sha) this.model(wd.prop, sha, wd.item).then((m) => { if (m && g.parent) { if (s) g.remove(s); const c = m.clone(true); c.scale.multiplyScalar(modelScale); g.add(c); } });
    return g;
  }

  // A blast's light, from a pool of four kept in the scene at all times and dark when idle (the owner, 2026-12-24: "when
  // a truck exploded it really lagged": a light added for a blast and taken away after it changed the scene's light
  // count twice, and every material in the room was rebuilt each time, a 21 s freeze on his VR PC).
  // A light held at `at` (a saucer's headlights on the ground ahead) until at is null: the first shared light, kept
  // from blasts while it is held (they take the other).
  holdLight(at) {
    if (!this.lights) return;
    const s = this.lights[0];
    if (!at) { if (s.held) { s.held = false; s.until = 0; s.L.intensity = 0; } return; }
    s.held = true; s.until = Infinity; s.L.position.copy(at); s.L.color.setHex(0xfff4d6); s.L.intensity = 30; s.L.distance = 22;
  }
  // A lightning flash: one of the shared lights, lit for life s.
  flashAt(at, life = 0.18, color = 0xdfe8ff, intensity = 6, distance = 30) {
    this.live.push({ obj: this.blastLight(color, intensity, distance, at), t: 0, life, light: intensity, keep: true });
  }
  blastLight(color, intensity, distance, at) {
    if (!this.lights) {
      this.lights = Array.from({ length: 2 }, () => { const L = new THREE.PointLight(0xffffff, 0, 10, 2); L.userData.fx = true; this.layer.add(L); return { L, until: 0 }; });
    }
    const now = performance.now(), slot = this.lights.reduce((a, b) => (b.until < a.until ? b : a));
    slot.L.color.set(color); slot.L.distance = distance; slot.L.intensity = intensity; slot.L.position.copy(at); slot.until = now + 600;
    this.blastLights = (this.blastLights || 0) + 1;
    return slot.L;
  }

  // A stand-in ball of light, r metres.
  ball(color, r, opacity = 0.9, add = false) {
    const m = new THREE.Mesh(this.std.flash, this.glow(color, opacity));
    m.scale.setScalar(r);
    if (add) m.material.blending = THREE.AdditiveBlending;
    return m;
  }

  glow(color, opacity = 0.9) {
    return new THREE.MeshBasicMaterial({ color, transparent: true, opacity, toneMapped: false, depthWrite: false });
  }

  socket(wd, name, re) {
    // A part taken off may name another muzzle (the MAC-10 without its suppressor: muzzle_bare).
    // An installed muzzle part (a suppressor, #3910 9566): the round leaves from its own muzzle node.
    if (name === 'muzzle') { const m = modMuzzle(wd.root, wd.item); if (m) return m; }
    if (name === 'muzzle') { const bare = muzzleName(wd.prop, wd.item); if (bare !== 'muzzle') { const b = findNode(wd.root, new RegExp(`(^|[_\\-.\\s])${bare}$`, 'i')); if (b) return b; } }
    const n = wd.item.sockets?.[name] || name;
    return findNode(wd.root, new RegExp(`(^|[_\\-.\\s])${n}$`, 'i')) || (re ? findNode(wd.root, re) : null);
  }

  // The trigger on a store weapon (owner in VR, or the agent's clip): true when this handled it.
  trigger(obj, on) {
    const wd = this.of(obj);
    if (!wd) return false;
    const s = this.st(obj, wd);
    const fc = wd.w.fire_control || {};
    const mode = fc.modes?.[s.mode] || { trigger: 'press', rounds_per_second: num(wd.w.rate, 4) };
    if (!on) {
      if (s.held) this.release(obj, wd, s);
      s.held = false; s.pressed = false;
      return true;
    }
    s.pressed = true;
    if (mode.trigger === 'blocked') { this.h.items.play(wd.prop, ['safety', 'dry_fire']); return true; }
    // A tube being fed fires what is in it: the pull ends the reload there. Any other reload is waited out.
    if (s.reloading > 0) { if (s.tube && s.rounds > 0) { s.reloading = 0; s.onReloaded = null; s.tube = false; } else return true; }
    if (s.rounds <= 0) { this.h.items.play(wd.prop, ['dry_fire']); this.reload(obj); return true; }
    if (s.burst > 0) return true;   // a burst still going: this press is part of it
    if (mode.trigger === 'hold' || wd.w.projectile?.kind === 'flame_stream') {
      s.held = true;
      this.firing.add(obj);
      const spin = fc.spin;
      if (spin) this.h.items.play(wd.prop, [fc.sound_cycle?.start || 'spin_up']);
      return true;
    }
    this.shot(obj);   // semi or a single: one round a press
    // A burst (the store's 93R: modes.burst {rounds_per_burst: 3, rounds_per_second: 18.33, trigger: press}): the
    // rest of its rounds follow at its rate from the one press, as many as the magazine still has (the owner,
    // 2026-12-20: "the 93R is ... semi auto": every press fired one).
    const per = Math.floor(num(mode.rounds_per_burst, 1));
    if (per > 1 && s.rounds > 0) {
      s.burst = Math.min(per - 1, s.rounds);
      s.burstGap = 1 / Math.max(1, num(mode.rounds_per_second, 15));
      s.burstNext = (this.clock || 0) + s.burstGap;
      (this.bursting ||= new Set()).add(obj);
    }
    return true;
  }

  release(obj, wd, s) {
    this.firing.delete(obj);
    if (s.loopH) { s.loopH.stop(); s.loopH = null; }
    const fc = wd.w.fire_control || {};
    if (fc.spin) this.h.items.play(wd.prop, [fc.sound_cycle?.end || 'spin_down']);
    if (wd.w.projectile?.kind === 'flame_stream') this.flameOff(obj);
  }

  // The point a held thing is aimed at now (world), kept for its rounds for a moment; null to stop.
  aimAt(obj, point) {
    const wd = this.of(obj);
    if (!wd) return;
    const s = this.st(obj, wd);
    s.aimAt = point ? point.clone() : null; s.aimAtT = performance.now();
  }

  // Every held trigger let go and every stream put out (putting things away, #4784 672).
  releaseAll() {
    for (const obj of [...this.firing]) { const wd = this.of(obj), s = wd && this.state.get(obj); if (s) { if (s.held) this.release(obj, wd, s); if (s.loopH) { s.loopH.stop(); s.loopH = null; } s.held = false; s.pressed = false; } if (s?.lit) this.flameOff(obj); }
    this.firing.clear();
  }

  // The selector: the next mode in its order (safe, auto, semi...), with its click.
  cycleMode(obj) {
    const wd = this.of(obj);
    if (!wd) return null;
    const s = this.st(obj, wd);
    if (s.order.length < 2) return s.mode;
    s.mode = s.order[(s.order.indexOf(s.mode) + 1) % s.order.length];
    this.h.items.play(wd.prop, [wd.w.fire_control?.selector?.sound_action || 'select_fire', 'safety']);
    if (s.held) { this.release(obj, wd, s); s.held = false; }
    return s.mode;
  }

  // A reload the clip finished: the magazine full now, whatever is left of the reload time.
  reloaded(obj) {
    const wd = this.of(obj);
    if (!wd) return;
    const s = this.st(obj, wd);
    if (s.tube) { s.tube = false; s.reloading = 0; s.onReloaded = null; s.rounds = this.h.magazine?.(wd) ?? capOf(wd); return; }   // its reload clip ended: full
    if (s.onReloaded) { s.reloading = 0; const f = s.onReloaded; s.onReloaded = null; f(); return; }
    s.rounds = wd.w.fuel ? num(wd.w.fuel.capacity_units, 100) : (this.h.magazine?.(wd) ?? capOf(wd));
  }

  // A shell seated by a clip (props.js, the fitted reload_shell / reload_empty): its round and its sound now. A timed
  // loading under way ends: the clip is doing it.
  shell(obj) {
    const wd = this.of(obj);
    if (!wd || !tubeOf(wd)) return false;
    const s = this.st(obj, wd), r = wd.w.reload, cap = this.h.magazine?.(wd) ?? capOf(wd), empty = s.rounds <= 0;
    if (s.tube) { s.tube = false; s.reloading = 0; s.onReloaded = null; }
    if (s.rounds >= cap) return false;
    s.rounds = Math.min(cap, s.rounds + Math.max(1, Math.round(num(r.rounds_per_insert, 1)))); this.shells = (this.shells || 0) + 1;
    this.h.items.play(wd.prop, [r.insert_sound || 'shell_insert', 'mag_in']);
    if (empty) setTimeout(() => this.h.items.play(wd.prop, [r.empty_chamber_close_sound || 'bolt_release', 'charge']), 420);
    return true;
  }

  reload(obj) {
    const wd = this.of(obj);
    if (!wd) return false;
    const s = this.st(obj, wd);
    if (s.reloading > 0) return true;
    // Watched, so its reload time runs out and the magazine fills: a gun fired a round a press (the agent's pistol)
    // was never in the held-trigger list, and its reload never ended (#4784 676: left slide back and empty).
    (this.watched ||= new Set()).add(obj);
    const fuel = wd.w.fuel;
    // In a game the store's reload time and magazine rule (a shot sooner would not count).
    s.reloading = this.h.reloadTime?.(wd) ?? (fuel ? num(fuel.reload_s, 4) : wd.w.projectile?.kind === 'rocket' ? 2.6 : 1.8);
    s.reloadTotal = s.reloading;
    // A tube (#3910 9355): a shell at a time, each with its insert sound and its round, until it is full; from empty
    // the first goes in the chamber and the action closes on it. Not in a game: there the store's reload time rules.
    if (tubeOf(wd) && !fuel && this.h.reloadTime?.(wd) == null) {
      const cap = this.h.magazine?.(wd) ?? capOf(wd), r = wd.w.reload;
      if (s.rounds >= cap) { s.reloading = 0; return true; }
      const per = Math.max(0.15, num(r.insert_s, 0.55)), each = Math.max(1, Math.round(num(r.rounds_per_insert, 1))), empty = s.rounds <= 0;
      if (s.held) { this.release(obj, wd, s); s.held = false; }
      s.reloading = per; s.tube = true; let first = true;
      this.h.onReload?.(obj, wd);
      const shell = () => {
        s.rounds = Math.min(cap, s.rounds + each); this.shells = (this.shells || 0) + 1;
        this.h.items.play(wd.prop, [r.insert_sound || 'shell_insert', 'mag_in']);
        if (first && empty) setTimeout(() => this.h.items.play(wd.prop, [r.empty_chamber_close_sound || 'bolt_release', 'charge']), 200);
        first = false;
        if (s.rounds < cap) { s.reloading = per; s.onReloaded = shell; } else s.tube = false;
      };
      s.onReloaded = shell;
      return true;
    }
    if (s.held) { this.release(obj, wd, s); s.held = false; }
    this.h.items.play(wd.prop, ['mag_out', 'reload']);
    this.h.onReload?.(obj, wd);
    s.onReloaded = () => {
      s.rounds = fuel ? num(fuel.capacity_units, 100) : (this.h.magazine?.(wd) ?? capOf(wd));
      this.h.items.play(wd.prop, ['mag_in']);
      setTimeout(() => this.h.items.play(wd.prop, ['rack', 'charge', 'slide_release']), 250);
      const loaded = wd.w.projectile?.loaded_node && findNode(wd.root, new RegExp(wd.w.projectile.loaded_node, 'i'));
      if (loaded && wd.w.projectile.restore_loaded_on_reload !== false) loaded.visible = true;
    };
    return true;
  }

  // One round out of the muzzle: the shot (fx.js: its ray and hit), the flash, the tracer, the casing, the kick.
  shot(obj) {
    const wd = this.of(obj);
    if (!wd) return false;
    const s = this.st(obj, wd);
    const { w } = wd;
    const muzzle = this.socket(wd, 'muzzle') || muzzleOf(wd.root);
    if (!muzzle) return false;
    const at = muzzle.getWorldPosition(new THREE.Vector3());
    // Aimed at something (the agent at an enemy): the round goes from the muzzle to it, where its hit is scored. Along
    // the barrel it went into the ground when a clip held the gun low (#4784 673: "you're shooting into the ground ...
    // but the NPC in front of you still died").
    const aim = s.aimAt && performance.now() - s.aimAtT < 600 ? s.aimAt : null;
    const dir = aim && aim.distanceTo(at) > 0.3 ? aim.clone().sub(at).normalize() : aimOf(muzzle, wd.root);
    s.rounds = Math.max(0, s.rounds - 1); s.n++;
    this.shots++;
    this.h.noise?.(at, flashHidden(wd.item) ? 0.35 : 1);   // heard by what listens for shots (a suppressed one nearer)
    const barrel = aimOf(muzzle, wd.root);
    this.lastShot = { at: at.toArray().map((v) => +v.toFixed(3)), dir: dir.toArray().map((v) => +v.toFixed(3)), aimed: !!aim, off_deg: +(barrel.angleTo(dir) * 180 / Math.PI).toFixed(1), yaw_off_deg: +((Math.atan2(dir.x, dir.z) - Math.atan2(barrel.x, barrel.z) + 9 * Math.PI) % (2 * Math.PI) * 180 / Math.PI - 180).toFixed(1), pitch_off_deg: +((Math.asin(dir.y) - Math.asin(Math.max(-1, Math.min(1, barrel.y)))) * 180 / Math.PI).toFixed(1) };
    // A game listening (game.js): the round in its terms; what it hands back rides with a rocket to its blast.
    const tok = this.h.onShot?.(obj, wd, at, dir) || null;
    const p = w.projectile || {};
    if (p.kind === 'rocket') this.rocket(wd, s, at, dir, tok);
    else {
      const speed = Math.min(num(p.speed_mps, 300), 400);
      // Buckshot (`damage.pellets`, `damage.spread_deg`): that many go out of one shell, each its own way in the
      // pattern and each its own hit; one round, one flash, one casing.
      const pellets = Math.max(1, Math.min(24, Math.round(num(w.damage?.pellets, 1)))), cone = THREE.MathUtils.degToRad(num(w.damage?.spread_deg, 0));
      let shot = null;
      for (let i = 0; i < pellets; i++) {
        const d = pellets > 1 ? spreadDir(dir, cone) : dir;
        const one = this.h.fx.launch(obj, at, d, { speed, life: Math.min(3, rangeOf(wd, 200) / speed), gravity: 0.3, onHit: (hit, dd) => this.impact(wd, hit, dd) });
        shot ||= one;
        if (pellets > 1) { this.pellets = (this.pellets || 0) + 1; this.h.onPellet?.(obj, wd, at, d, pellets); }
      }
      // A rail gun (an energy round faster than 1.5 km/s): its slug is unseen at that speed, so its path is drawn as the
      // rail's discharge, a white-blue line to what it hit that fades (the owner, 2026-12-21: "the rail gun shows no rail").
      if (isRail(w)) this.rail(wd, at, dir, obj);
      const t = w.tracer;
      if (t && num(t.every_nth_round, 1) > 0 && (s.n - 1 - num(t.first_round, 0)) % Math.max(1, num(t.every_nth_round, 1)) === 0) this.tracer(wd, shot, t);
      // Its action runs after each shell while there is another to feed.
      if (tubeOf(wd) && s.rounds > 0) setTimeout(() => this.h.items.play(wd.prop, ['bolt_cycle']), 90);
    }
    this.flash(wd, muzzle, w.muzzle_flash);
    if (w.casing) this.casing(wd, w.casing);
    this.kick(obj, wd, s);
    // A rail gun the store sounds as an ordinary rifle (its fire takes are the AKM's): its own discharge instead, an
    // electric whine into a crack and a thump (the owner, 2026-12-21: the rail gun "sounds like the pistol").
    const railed = isRail(w) && genericFire(this.h.items, wd.prop);
    this.h.items.fired(obj, !!s.loopH || railed);
    if (railed) railZap(this.h.items.sound);
    this.h.fx.fired++;
    if (p.kind === 'rocket' && p.hide_loaded_on_fire) { const l = findNode(wd.root, new RegExp(p.loaded_node || 'loaded', 'i')); if (l) l.visible = false; }
    if (w.backblast) this.backblast(wd, w.backblast);
    if (s.rounds <= 0 && w.fire_control?.clip_cycle?.stop_at_empty !== false && s.held) { this.release(obj, wd, s); s.held = false; }
    return true;
  }

  flash(wd, muzzle, f) {
    if (flashHidden(wd.item)) return;   // a suppressor's: no flash
    const g = this.spawn(wd, f?.glb, () => this.ball(0xfff0b0, 0.035, 0.9, true), num(f?.scale, 1) * flashScale(wd.prop, wd.item));
    muzzle.getWorldPosition(g.position);
    g.quaternion.copy(muzzle.getWorldQuaternion(new THREE.Quaternion()));
    if (f?.random_roll) g.rotateOnAxis(axisOf(f.forward_axis), Math.random() * Math.PI * 2);
    this.live.push({ obj: g, t: 0, life: num(f?.duration_s, 0.05), follow: muzzle, fade: true });
  }

  rail(wd, at, dir, skip) {
    const far = rangeOf(wd, 900), hit = this.h.fx.cast?.(at, dir, far, skip);
    const end = hit?.point ? hit.point.clone() : at.clone().addScaledVector(dir, far), len = Math.max(0.1, end.distanceTo(at));
    const sc = 1;
    const g = new THREE.Group(); g.userData.fx = true; g.name = 'rail';
    const rgba = wd.w.tracer?.color_rgba, col = rgba ? new THREE.Color(...rgba.slice(0, 3)) : new THREE.Color(0x9fd8ff);
    const core = new THREE.Mesh(new THREE.CylinderGeometry(0.006 * sc, 0.006 * sc, 1, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.5), this.glow(new THREE.Color(0xffffff), 1));
    const halo = new THREE.Mesh(new THREE.CylinderGeometry(0.03 * sc, 0.03 * sc, 1, 10, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.5), this.glow(col, 0.45));
    halo.material.blending = THREE.AdditiveBlending;
    for (const m of [core, halo]) { m.scale.set(1, 1, len); g.add(m); }
    // Its spiral round the line, as a rail's slug ionises the air (a ring of glow every 0.6 m along it).
    const rings = Math.min(80, Math.floor(len / (0.6 * sc)));
    const ringGeo = new THREE.TorusGeometry(0.035 * sc, 0.006 * sc, 4, 12), ringMat = this.glow(col, 0.5); ringMat.blending = THREE.AdditiveBlending;
    for (let i = 1; i <= rings; i++) { const r = new THREE.Mesh(ringGeo, ringMat); r.position.z = -i * 0.6 * sc; r.rotation.z = i * 0.7; g.add(r); }
    this.layer.add(g); this.layer.worldToLocal?.(g.position.copy(at));
    const lq = this.layer.getWorldQuaternion?.(new THREE.Quaternion()).invert() || new THREE.Quaternion();
    g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), dir.clone().normalize()).premultiply(lq);
    this.rails = (this.rails || 0) + 1;
    this.lastRail = { at: at.toArray().map((v) => +v.toFixed(2)), len: +len.toFixed(1), hit: !!hit };
    this.live.push({ obj: g, t: 0, life: 0.6, beam: [core, halo, ringMat] });
  }

  tracer(wd, shot, t) {
    const len = num(t.length_m, 0.35), dia = Math.max(num(t.diameter_m, 0.002), 0.002) * 2;
    const c = t.color_rgba || [1, 0.6, 0.2, 1];
    const g = this.spawn(wd, t.glb, () => {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(dia, dia, 1, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.5), this.glow(new THREE.Color(c[0], c[1], c[2]), num(c[3], 1)));
      m.scale.set(1, 1, len);
      return m;
    });
    this.tracers++;
    this.live.push({ obj: g, t: 0, life: Math.max(num(t.duration_s, 0.04), 0.05) * 3, shot, axis: axisOf(t.forward_axis) });
  }

  casing(wd, c) {
    const at = this.socket(wd, c.socket || 'ejection');
    const from = (at || this.socket(wd, 'muzzle') || wd.root);
    const g = this.spawn(wd, c.glb, () => new THREE.Mesh(new THREE.CylinderGeometry(0.005, 0.005, 0.03, 6), new THREE.MeshStandardMaterial({ color: 0xc9a14a, metalness: 0.8, roughness: 0.3 })));
    from.getWorldPosition(g.position);
    const q = (c.space === 'weapon-local' ? wd.root : from).getWorldQuaternion(new THREE.Quaternion());
    // The store's own throw (initial_velocity_mps, in the weapon's space), else a direction and a speed.
    const iv = Array.isArray(c.initial_velocity_mps) && c.initial_velocity_mps.length === 3 ? new THREE.Vector3(...c.initial_velocity_mps.map((x) => num(x, 0))) : null;
    const d = iv ? iv.applyQuaternion(q) : new THREE.Vector3(...(Array.isArray(c.direction) ? c.direction : [1, 0.6, 0])).normalize().applyQuaternion(q).multiplyScalar(num(c.velocity_mps, 3));
    const v = d.multiplyScalar(0.85 + Math.random() * 0.3);
    const gv = Array.isArray(c.gravity_mps2) && c.gravity_mps2.length === 3 ? new THREE.Vector3(...c.gravity_mps2.map((x) => num(x, 0))) : new THREE.Vector3(0, -GRAVITY, 0);
    // Where it lands: the room's ground under it, found once (#4784 725: they all stopped at the page's zero height,
    // which in a room on a slope or with the floor below it is mid-air, and hung there); none found, it falls on and
    // is gone at the end of its life.
    const floor = this.h.groundBelow?.(g.position) ?? null;
    this.casings.push({ obj: g, v, g: gv, floor, spin: new THREE.Vector3(Math.random() * 20, Math.random() * 20, 0), t: 0, life: Math.min(num(c.lifetime_s, 6), 10) });
    while (this.casings.length > MAX_CASINGS) { const o = this.casings.shift(); this.layer.remove(o.obj); }
  }

  kick(obj, wd, s) {
    const r = wd.w.fire_control?.recoil;
    if (!r) return;
    s.yaw = r.yaw_policy === 'alternating-per-shot' ? -s.yaw : (Math.random() < 0.5 ? -1 : 1);
    const m = num(wd.item.stats?.recoil_mult, 1);
    // In the agent's hands the body takes the kick and the gun goes with it (#4784 850, the owner: "show some
    // recoil/jiggle and move with the rifle rather than just the rifle move in its hands").
    if (this.h.bodyKick?.(obj, { pitch: THREE.MathUtils.degToRad(num(r.pitch_deg, 1)) * m, yaw: THREE.MathUtils.degToRad(num(r.yaw_deg, 0)) * s.yaw * m, rec: Math.max(0.02, num(r.recovery_s, 0.1)) })) {
      this.kicks = (this.kicks || 0) + 1;
      return;
    }
    // With the muzzle's climb, a short push back along the barrel (#4784 681: "recoil on the weapons on the model
    // during shots. Just a little bit, not too much, so it looks real"): about 6 mm a degree of the store's pitch
    // (a pistol's 2.5 deg: 1.5 cm), the gun alone, never the arm; back where it was by the end of the recovery.
    const muzzle = this.socket(wd, 'muzzle') || muzzleOf(wd.root);
    let back = null;
    if (muzzle && obj.parent) {
      const fw = aimOf(muzzle, wd.root).clone().negate();
      const inv = obj.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
      back = fw.applyQuaternion(inv).normalize().multiplyScalar(Math.min(0.03, 0.006 * num(r.pitch_deg, 1) * m) / (obj.parent.getWorldScale(new THREE.Vector3()).x || 1));
    }
    if (s.kick?.back) obj.position.sub(s.kick.back.clone().multiplyScalar(s.kick.at || 0));   // a shot before the last settled
    s.kick = { pitch: THREE.MathUtils.degToRad(num(r.pitch_deg, 1)) * m, yaw: THREE.MathUtils.degToRad(num(r.yaw_deg, 0)) * s.yaw * m, rec: Math.max(0.02, num(r.recovery_s, 0.1)), t: 0, back, at: 0 };
    this.kicks = (this.kicks || 0) + 1;
    this.recoils.add(obj);
    this.h.buzz?.(obj);
  }

  impact(wd, hit, dir) {
    const surfaces = wd.w.impact?.surfaces || {};
    const kind = surfaceOf(hit, surfaces);
    const sf = surfaces[kind] || {};
    this.impacts.push(kind); if (this.impacts.length > 50) this.impacts.shift();
    if (sf.sound_action) this.h.items.play(wd.prop, [sf.sound_action]);
    const normal = hit.face?.normal ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : dir.clone().negate();
    const d = decalOf(surfaces, kind);
    if (d && !(hit.object?.isBone && d.follow_hit_bone === false && kind === 'flesh' && false)) {
      const size = num(d.size_m, 0.02);
      let g = this.spawn(wd, d.glb, () => { const m = new THREE.Mesh(new THREE.CircleGeometry(0.5, 12), new THREE.MeshBasicMaterial({ color: d.tint ?? 0x1a1612, transparent: true, opacity: d.opacity ?? 0.85, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 })); m.scale.setScalar(size); return m; });
      g.position.copy(hit.point).addScaledVector(normal, num(d.depth_bias_m, 0.0005) + 0.0005);
      g.quaternion.setFromUnitVectors(axisOf(d.normal_axis), normal);
      g.rotateOnAxis(axisOf(d.normal_axis), Math.random() * Math.PI * 2);
      // On what it struck (#4784 981, the owner: "bullet marks on the map should stay in place for a while after I
      // shoot"): left in the scene, a mark stayed where the wall was when the room next moved round him (the agent's
      // walk, his drive), so it slid off the wall; on the wall it goes with it, and with a car or a pane that breaks.
      // A body is met on spheres round its bones, so that point is in the air by it, not on its skin: no mark there,
      // even one the store has follow the bone (it hung in the air by the body and went where it went); the blood
      // is its own.
      if (hit.object?.isBone) { this.layer.remove(g); g = null; }
      else if (hit.object && !hit.object.isSkinnedMesh && hit.object.parent) hit.object.attach(g);
      if (g) this.decals.push({ obj: g, t: 0, life: num(d.lifetime_s, 30) });
      while (this.decals.length > MAX_DECALS) { const o = this.decals.shift(); o.obj.parent?.remove(o.obj); }
    }
    const f = typeof sf.fx === 'object' ? sf.fx : null;
    const count = Math.min(num(f?.count, 3), 12);
    for (let i = 0; i < count; i++) {
      const g = this.spawn(wd, f?.glb, () => { const m = new THREE.Mesh(this.std.unit, this.glow(kind === 'flesh' ? 0x7a1010 : 0xbfb6a8, 0.8)); m.scale.setScalar(0.008); return m; });
      g.position.copy(hit.point);
      const out = normal.clone().add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.8)).normalize();
      this.live.push({ obj: g, t: 0, life: num(f?.lifetime_s, 0.35), v: out.multiplyScalar(num(f?.speed_mps, 2)), fade: true, fall: true });
    }
  }

  rocket(wd, s, at, dir, tok = null) {
    const p = wd.w.projectile;
    const g = this.spawn(wd, p.glb, () => new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.5, 8).rotateX(Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x4b5320 })));
    g.position.copy(at);
    g.quaternion.setFromUnitVectors(axisOf(p.forward_axis), dir);
    // Its motor burning (the owner, 2026-12-20: "I don't see any missiles or rockets"): a white-hot core and a flame
    // behind it, added light, so a rocket at 300 m/s reads as a streak and not as nothing.
    const back = axisOf(p.forward_axis).clone().negate();
    const core = this.ball(0xfff2c0, 0.09, 1, true), flame = this.ball(0xff9a2a, 0.07, 0.85, true);
    core.userData.fx = flame.userData.fx = true;
    core.position.copy(back).multiplyScalar(0.3); flame.position.copy(back).multiplyScalar(0.55); flame.scale.set(0.07, 0.07, 0.07);
    flame.lookAt(back.clone().multiplyScalar(2)); flame.scale.z = 0.35;
    g.add(core, flame);
    const r = { obj: g, t: 0, life: Math.min(6, rangeOf(wd, 500) / num(p.cruise_speed_mps, 200)), dir: dir.clone(), speed: num(p.speed_mps, 115), cruise: num(p.cruise_speed_mps, 295), wd, smoke: 0, rocket: true, motor: flame, laid: at.clone() };
    this.rockets = (this.rockets || 0) + 1;
    r.onEnd = (at2) => this.explode(wd, at2 || g.position.clone(), tok);
    this.live.push(r);
  }

  // A blast (the owner, 2026-12-20: "good explosions"): a white flash, a fireball of several hot balls swelling and
  // going dark, a flash of light on all round it, a ring running out along the ground, sparks and bits thrown out and
  // falling, then smoke rising and spreading. The store's own fireball and smoke models in place of the balls when it
  // has them. Sized by its blast. quiet: the look alone (its damage is someone else's).
  explode(wd, at, tok = null, quiet = false) {
    const e = wd.w.explosive || {};
    const fx = e.fx || {};
    this.explosions++;
    // An energy round (the saucer's plasma gun): a burst of its own colour, no fire and no smoke pall (the owner,
    // 2026-12-21: its explosions were "kind of meh").
    if (wd.w.damage?.type === 'energy' && !fx.glb) { this.plasmaBurst(wd, at, 1.5 * Math.max(0.6, num(e.blast_radius_m, 1.2))); this.h.items.play(wd.prop, [e.sound_action || 'explosion', 'impact_stone'], 0, null, { at: at.clone(), ref_m: 6 }); if (!quiet) this.h.onExplode?.(at, num(e.blast_radius_m, 1.2), tok, e, wd); return; }
    const rad = num(fx.radius_m, num(e.blast_radius_m, 2)), R = Math.max(0.4, rad);
    // The fireball: puffs of fire round the blast, swelling and rising as they burn down to soot; a white-hot
    // core for its first instant.
    const core = this.spawn(wd, null, () => this.fireFx.puff({ r: R * 0.25, heat: 1.9, rise: 1.4 }));
    core.position.copy(at); const cf = core.children[0];
    this.live.push({ obj: core, t: 0, life: 0.22, grow: 2.0, fire: cf, cool: 0.6, fadeIn: 0.02 });
    // (The store's blast and smoke models are balls (the owner, 2026-12-21: "the yellow and orange spheres are not
    // passable"): drawn here instead, unless the store marks its model use_model.)
    if (fx.glb && fx.use_model) {
      const g = this.spawn(wd, fx.glb, null); g.position.copy(at); g.scale.setScalar(0.2);
      this.live.push({ obj: g, t: 0, life: num(fx.duration_s, 0.8), grow: 1.3, fade: true });
    }
    // A grenade is a flash, a burst of dust and earth and a pall of smoke, little fire (#4784 1018, the owner: "grenade
    // explosions, especially incendiary ones, are sloppy ... should look realistic without lagging everything to
    // hell"): fewer fire puffs (each is noise worked out on every pixel it covers, in both eyes), dust in their place.
    // An incendiary: a white-hot spray, then a patch that burns where it landed.
    const inc = !!e.incendiary;
    if (inc) { this.burnPatch(at, Math.max(1.2, R * 0.7), num(e.burn_s, 9)); }
    const dusty = !inc && !!e.grenade;
    if (dusty) for (let i = 0; i < 6; i++) {
      const off = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.3, Math.random() - 0.5).multiplyScalar(R * 0.6);
      const f = this.spawn(wd, null, () => this.fireFx.puff({ r: R * (0.18 + Math.random() * 0.08), heat: 0.08, alpha: 0.85, rise: 0.2, smoke: [0x6b5a45, 0x7a6a55, 0x5a4c3c][i % 3], soft: 1.2 }));
      f.position.copy(at).add(off);
      this.live.push({ obj: f, t: -Math.random() * 0.04, wait: true, life: 1.6 + Math.random() * 1.2, grow: 2.2 + Math.random(), fire: f.children[0], cool: 1, fadeIn: 0.04,
        v: off.clone().setY(0).normalize().multiplyScalar(R * 2.2).add(new THREE.Vector3(0, R * (0.8 + Math.random()), 0)), drag: 3.2 });
    }
    const nFire = dusty || inc ? 3 : Math.min(10, 6 + Math.round(R));
    for (let i = 0; i < nFire; i++) {
      const off = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.7, Math.random() - 0.5).multiplyScalar(R * 0.7);
      const f = this.spawn(wd, null, () => this.fireFx.puff({ r: R * (0.16 + Math.random() * 0.1), heat: 1.5 + Math.random() * 0.3, rise: 0.9 + Math.random() * 0.6 }));
      f.position.copy(at).add(off);
      this.live.push({ obj: f, t: -Math.random() * 0.06, wait: true, life: 0.7 + Math.random() * 0.5, grow: 1.8 + Math.random() * 0.8, fire: f.children[0], cool: 1.05, fadeIn: 0.05,
        v: off.clone().normalize().multiplyScalar(R * 1.1).add(new THREE.Vector3(0, R * 0.5, 0)), drag: 2.6 });
    }
    this.live.push({ obj: this.blastLight(0xffa040, 40 * R, R * 12, at), t: 0, life: 0.35, light: 40 * R, keep: true });
    if (!dusty && !inc) {
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.8, 1, 48), this.glow(0xffd9a0, 0.6));
    ring.material.side = THREE.DoubleSide; ring.material.blending = THREE.AdditiveBlending; ring.rotation.x = -Math.PI / 2; ring.userData.fx = true;
    const rg = new THREE.Group(); rg.add(ring); rg.position.copy(at).add(new THREE.Vector3(0, 0.1, 0)); rg.scale.setScalar(R * 0.3); rg.userData.fx = true; this.layer.add(rg);
    this.live.push({ obj: rg, t: 0, life: 0.4, grow: R * 2.2, fade: true });
    }
    for (let i = 0; i < Math.min(18 + Math.round(R * 4), 40); i++) {
      const hot = i % 3 !== 0; this.blastSparks = (this.blastSparks || 0) + 1;
      const sp = this.spawn(wd, null, () => this.ball(inc ? 0xfff1c8 : hot ? 0xffcf70 : 0x3a3228, hot || inc ? 0.025 : 0.05, 1, hot || inc));
      sp.position.copy(at);
      const d = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9 + 0.1, Math.random() - 0.5).normalize();
      this.live.push({ obj: sp, t: 0, life: 0.6 + Math.random() * 0.9, v: d.multiplyScalar((6 + Math.random() * 10) * Math.sqrt(R)), fall: true, fade: hot });
    }
    // The smoke it leaves: soot-dark rising into grey, swelling, hanging a few seconds (the store's smoke model when it
    // has one).
    const nSmoke = Math.min(num(fx.smoke_count, dusty ? 5 : inc ? 2 : 8), 10);
    for (let i = 0; i < nSmoke; i++) {
      const sm = this.spawn(wd, fx.use_model ? fx.smoke_glb : null, () => this.fireFx.puff({ r: R * (0.14 + Math.random() * 0.1), heat: 0.06, alpha: 0.8, rise: 0.35, smoke: [0x56524e, 0x6e6964, 0x8a847c][i % 3], soft: 1.1 }), Math.max(1, R * 0.5));
      sm.position.copy(at).add(new THREE.Vector3(Math.random() - 0.5, 0.2 + Math.random() * 0.6, Math.random() - 0.5).multiplyScalar(R * 0.8));
      const fl = sm.children[0]?.userData?.flame ? sm.children[0] : null;
      this.live.push({ obj: sm, t: -0.12 - Math.random() * 0.3, wait: true, life: 2.8 + Math.random() * 2, grow: 2.6 + Math.random(), fire: fl, cool: 1, fadeIn: 0.12, fade: !fl,
        v: new THREE.Vector3((Math.random() - 0.5) * 0.6, 0.7 + Math.random() * 0.9, (Math.random() - 0.5) * 0.6).multiplyScalar(Math.sqrt(R)), drag: 0.35 });
    }
    this.h.items.play(wd.prop, [e.sound_action || 'explosion', 'impact_stone'], 0, null, { at: at.clone(), ref_m: 6 });   // heard from the blast
    if (!quiet) this.h.onExplode?.(at, rad, tok, e, wd);
  }

  // Where an incendiary landed: flames licking up across a patch r m round it for secs, a smoke column over them,
  // dying down at the end. A puff every 0.12 s at most (a few dozen up at once).
  burnPatch(at, r, secs) {
    const g = new THREE.Group(); g.userData.fx = true; this.layer.add(g);
    let acc = 0;
    this.live.push({ obj: g, t: 0, life: secs, every: (dt, x) => {
      acc += dt; const left = 1 - x.t / secs;
      while (acc > 0.12) {
        acc -= 0.12;
        const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * r * (0.5 + 0.5 * left);
        const p = at.clone().add(new THREE.Vector3(Math.cos(a) * d, 0.05, Math.sin(a) * d));
        this.emitFire(p, { r: (0.25 + Math.random() * 0.2) * (0.5 + left), heat: 1.25 + Math.random() * 0.3, life: 0.9 + Math.random() * 0.5, rise: 1.1 });
        if (Math.random() < 0.25) this.emitFire(p.clone().add(new THREE.Vector3(0, 0.8, 0)), { r: 0.5 + Math.random() * 0.3, smoke: 0x3a3734, life: 2.5, rise: 0.8, alpha: 0.6 });
      }
    } });
  }

  // Fire where something burns (a damaged or wrecked vehicle, BnB health.on_destroy): one puff of flame or smoke,
  // rising, or (burst) a fireball of them all at once.
  emitFire(at, { r = 0.4, heat = 1.3, life = 1.2, rise = 1.4, smoke = null, alpha = 0.9 } = {}) {
    if ((this.firePuffs || 0) > 260) return null;
    const g = this.spawn(null, null, () => this.fireFx.puff({ r, heat, alpha, rise: smoke ? 0.4 : 1.4, ...(smoke ? { smoke, soft: 1.1 } : {}) }));
    g.position.copy(at);
    this.firePuffs = (this.firePuffs || 0) + 1; this.burning = (this.burning || 0) + 1;
    this.live.push({ obj: g, t: 0, life: life * (0.8 + Math.random() * 0.4), grow: smoke ? 3 : 1.6, fire: g.children[0], cool: 1, fadeIn: smoke ? 0.15 : 0.06, onEnd: () => { this.firePuffs--; },
      v: new THREE.Vector3((Math.random() - 0.5) * 0.3, rise * (0.7 + Math.random() * 0.6), (Math.random() - 0.5) * 0.3), drag: 0.4 });
    return g;
  }
  // Water thrown up (a vehicle into a lake, its bow spray: the owner, 2026-12-23, the water "was just like a top layer
  // or texture"): drops that fly up and out, fall back under gravity and shrink away, and a white mist over them.
  // Two shared materials (a drop shrinks, it does not fade: no material per drop).
  splash(at, { n = 20, speed = 4, spread = 1, r = 0.06, mist = 0, along = null } = {}) {
    if ((this.drops || 0) > 240) return;
    this.dropMats ||= [this.glow(0xcfe6f2, 0.8), this.glow(0xf4f9fc, 0.7)];
    for (let i = 0; i < n; i++) {
      const g = this.spawn(null, null, () => { const m = new THREE.Mesh(this.std.flash, this.dropMats[i & 1]); m.scale.setScalar(r * (0.6 + Math.random() * 0.9)); return m; });
      const a = Math.random() * Math.PI * 2, out = spread * (0.3 + Math.random());
      g.position.copy(at).add(new THREE.Vector3(Math.cos(a) * out * 0.4, 0, Math.sin(a) * out * 0.4));
      const v = new THREE.Vector3(Math.cos(a) * out * speed * 0.35, speed * (0.55 + Math.random() * 0.7), Math.sin(a) * out * speed * 0.35);
      if (along) v.addScaledVector(along, 0.6 + Math.random() * 0.4);
      this.drops = (this.drops || 0) + 1; this.splashes = (this.splashes || 0) + 1;
      this.live.push({ obj: g, t: 0, life: 0.5 + Math.random() * 0.9, v, up: -9.81, grow: 0.25, onEnd: () => { this.drops--; } });
    }
    for (let i = 0; i < mist; i++) this.emitFire(at.clone().add(new THREE.Vector3((Math.random() - 0.5) * spread, 0.15 + Math.random() * 0.4, (Math.random() - 0.5) * spread)), { r: 0.3 + spread * 0.25, heat: 0.06, life: 1.4, rise: 0.5, smoke: 0xe6edf1, alpha: 0.4 });
  }
  burst(at, R = 2) {
    this.bursts = (this.bursts || 0) + 1;
    for (let i = 0; i < 10; i++) {
      const g = this.emitFire(at.clone().add(new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.6, Math.random() - 0.5).multiplyScalar(R)), { r: R * (0.22 + Math.random() * 0.12), heat: 1.6, life: 0.9, rise: R * 0.8 });
      if (g) { const x = this.live[this.live.length - 1]; x.grow = 2.2; x.cool = 1.05; }
    }
    for (let i = 0; i < 8; i++) this.emitFire(at.clone().add(new THREE.Vector3(Math.random() - 0.5, 0.3 + Math.random(), Math.random() - 0.5).multiplyScalar(R)), { r: R * 0.25, heat: 0.06, life: 3.5, rise: 1.2, smoke: 0x3a3632, alpha: 0.8 });
    this.live.push({ obj: this.blastLight(0xff8a30, 60 * R, R * 14, at.clone().setY(at.y + 0.5)), t: 0, life: 0.5, light: 60 * R, keep: true });
  }

  plasmaBurst(wd, at, R) {
    const rgba = wd.w.tracer?.color_rgba, col = rgba ? new THREE.Color(...rgba.slice(0, 3)) : new THREE.Color(0x7fe7ff), hex = col.getHex();
    const white = new THREE.Color(0xffffff).lerp(col, 0.2).getHex();
    this.plasmaBursts = (this.plasmaBursts || 0) + 1;
    const flash = this.spawn(wd, null, () => this.ball(white, R * 0.4, 1, true)); flash.position.copy(at);
    this.live.push({ obj: flash, t: 0, life: 0.14, grow: 2.6, fade: true });
    const shell = this.spawn(wd, null, () => this.ball(hex, R * 0.45, 0.7, true)); shell.position.copy(at); shell.scale.setScalar(0.3);
    this.live.push({ obj: shell, t: 0, life: 0.45, grow: 2.4, fade: true });
    this.live.push({ obj: this.blastLight(hex, 50 * R, R * 10, at), t: 0, life: 0.3, light: 50 * R, keep: true });
    for (const tilt of [-Math.PI / 2, Math.random() * Math.PI]) {
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.85, 1, 48), this.glow(hex, 0.75));
      ring.material.side = THREE.DoubleSide; ring.material.blending = THREE.AdditiveBlending; ring.rotation.x = tilt; ring.userData.fx = true;
      const rg = new THREE.Group(); rg.add(ring); rg.position.copy(at); rg.scale.setScalar(R * 0.25); rg.userData.fx = true; this.layer.add(rg);
      this.live.push({ obj: rg, t: 0, life: 0.35, grow: R * 2.6, fade: true });
    }
    for (let i = 0; i < 26; i++) {
      const sp = this.spawn(wd, null, () => this.ball(i % 4 ? hex : white, 0.035, 1, true)); sp.position.copy(at);
      const d = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.8 + 0.05, Math.random() - 0.5).normalize();
      this.live.push({ obj: sp, t: 0, life: 0.35 + Math.random() * 0.5, v: d.multiplyScalar((5 + Math.random() * 9) * Math.sqrt(R)), fall: true, fade: true });
    }
    // A wisp of what it burned: thin, short.
    for (let i = 0; i < 4; i++) {
      const sm = this.spawn(wd, null, () => this.ball(0x5a5f66, R * 0.18, 0.35)); sm.position.copy(at).add(new THREE.Vector3(Math.random() - 0.5, 0.1, Math.random() - 0.5).multiplyScalar(R * 0.5));
      this.live.push({ obj: sm, t: 0, life: 1.2 + Math.random() * 0.6, v: new THREE.Vector3(0, 0.6 + Math.random() * 0.5, 0), grow: 1.8, fade: true });
    }
  }

  backblast(wd, b) {
    const at = this.socket(wd, b.socket || 'backblast');
    if (!at) return;
    const q = wd.root.getWorldQuaternion(new THREE.Quaternion());
    const d = new THREE.Vector3(...(Array.isArray(b.direction) ? b.direction : [0, 0, -1])).normalize().applyQuaternion(q);
    for (let i = 0; i < 8; i++) {
      const g = this.spawn(wd, null, () => this.ball(i < 3 ? 0xffb050 : 0x777777, 0.08, 0.6));
      at.getWorldPosition(g.position);
      this.live.push({ obj: g, t: 0, life: 0.6, v: d.clone().add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.5)).multiplyScalar(4), grow: 6, fade: true });
    }
  }

  // The flamethrower while its trigger is held: particles out of the nozzle, fuel going down; its flame stays lit.
  flameTick(obj, wd, s, dt) {
    const p = wd.w.projectile, v = p.visual || {};
    const muzzle = this.socket(wd, 'muzzle') || muzzleOf(wd.root);
    if (!muzzle) return;
    const use = num(wd.w.fuel?.units_per_second, 10) * dt;
    if (s.rounds <= 0) { this.h.items.play(wd.prop, ['dry_fire']); this.release(obj, wd, s); s.held = false; return; }
    s.rounds = Math.max(0, s.rounds - use);
    // A stream of water (the Water Blaster, projectile.medium "water", BnB #3910 9593): the store's own drops, falling
    // under its gravity; the stand-ins blue and unlit, not glowing fire that rises.
    const water = p.medium === 'water';
    if (!s.lit) {
      const mf = wd.w.muzzle_flash || {};
      s.lit = this.spawn(wd, mf.glb, () => this.ball(water ? 0x9fd8ff : 0xffb040, 0.015, 0.7, !water), num(mf.scale, 0.4));
      this.h.items.play(wd.prop, ['fire_start', 'fire', 'ignite']);
    }
    muzzle.getWorldPosition(s.lit.position);
    // The stand-in needs more, smaller puffs than the store's flame model to read as one stream.
    s.acc = (s.acc || 0) + dt * num(v.particles_per_second, 60) * (v.glb && wd.item.fx_files?.includes(v.glb) ? 1 : 3);
    const due = Math.floor(s.acc);
    const dir = aimOf(muzzle, wd.root);
    const at = muzzle.getWorldPosition(new THREE.Vector3());
    const spread = THREE.MathUtils.degToRad(num(p.spread_deg, 6)) * num(wd.item.stats?.spread_mult, 1);
    while (s.acc >= 1) {
      s.acc -= 1;
      this.flames++;
      // The stand-in: a small glowing puff, added light (a jet, not a ball), hot near the nozzle and orange out.
      const hot = Math.random();
      const g = this.spawn(wd, v.glb, () => (water ? this.ball(hot < 0.5 ? 0x8ccfff : 0xd8f1ff, 0.014, 0.7, false) : this.fireFx.puff({ r: 0.03, heat: 1.15 + hot * 0.4, alpha: 0.9, rise: 1.6 })), num(v.scale, 1) * 0.15);
      const d = dir.clone().add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(spread * 2)).normalize();
      const tur = num(v.turbulence_mps, 0.6);
      const vel = d.multiplyScalar(num(p.speed_mps, 20) * (0.8 + Math.random() * 0.3));
      // Spread over the frame it was due in: a slow frame still makes a stream, not a clump at the nozzle.
      const age = Math.random() * Math.min(dt, 0.1);
      g.position.copy(at).addScaledVector(vel, age);
      this.live.push({ obj: g, t: age, life: num(v.particle_lifetime_s, num(p.lifetime_s, 0.75)), v: vel,
        tur, from: at.clone(), fade: water, up: water ? num(v.gravity_mps2?.[1], -9.81) : 1.2, flame: !water, water, fire: water ? null : g.children[0]?.userData?.flame ? g.children[0] : null, cool: 1.1, fadeIn: 0.04 });
      if (water) this.waters = (this.waters || 0) + 1;
    }
    // The stream's reach: one ray each tick, scorch where it stops.
    s.scorch = (s.scorch || 0) + dt;
    if (s.scorch > num(p.tick_s, 0.1)) {
      s.scorch = 0;
      this.h.onFlame?.(obj, wd, at, dir);
      const hit = this.h.fx.cast(at, dir, rangeOf(wd, 8), wd.root);
      if (hit) this.h.fx.hits++;
    }
  }

  flameOff(obj) {
    const s = this.state.get(obj);
    if (s?.lit) { this.layer.remove(s.lit); s.lit = null; }
    const wd = this.of(obj);
    if (wd) this.h.items.play(wd.prop, ['fire_end']);
  }

  update(dt) {
    // The page's own clock, moved by each frame's dt: a recorded video runs slower than real time with a fixed dt, and a
    // held trigger on the wall clock spent a whole magazine in a moment of video (the owner, 2026-12-10: the slide stayed
    // back as if empty while it fired).
    this.clock = (this.clock || 0) + Math.max(0, dt || 0);
    const now = this.clock;
    // A burst's rounds after the first, at its rate, the trigger up or not (a burst is not cut short by letting go).
    for (const obj of [...(this.bursting || [])]) {
      const s = this.state.get(obj);
      if (!s || !obj.parent || !(s.burst > 0) || s.reloading > 0) { this.bursting.delete(obj); if (s) s.burst = 0; continue; }
      for (let k = 0; k < 4 && now >= s.burstNext && s.burst > 0 && s.rounds > 0; k++) { s.burstNext += s.burstGap; s.burst--; this.shot(obj); }
      if (!(s.burst > 0) || s.rounds <= 0) { s.burst = 0; this.bursting.delete(obj); }
    }
    for (const obj of [...this.firing]) {
      const wd = this.of(obj);
      const s = wd && this.state.get(obj);
      if (!wd || !s?.held || !obj.parent) { this.firing.delete(obj); if (s?.loopH) { s.loopH.stop(); s.loopH = null; } if (s?.lit) this.flameOff(obj); continue; }
      if (wd.w.projectile?.kind === 'flame_stream') { this.flameTick(obj, wd, s, dt); continue; }
      const fc = wd.w.fire_control || {};
      if (fc.spin) {
        s.spin = Math.min(1, s.spin + dt / Math.max(0.05, num(fc.spin.up_s, 0.6)));
        // At speed: its rapid fire, one sound looping, not a report a round (#4784 690, the store's sound_cycle.loop).
        if (s.spin >= 1 && !s.loopH && s.rounds > 0) s.loopH = this.h.items.loop?.(wd.prop, [fc.sound_cycle?.loop || 'fire_loop', 'fire_loop', 'spin_loop'], wd.item, { at: obj }) || null;
        if (fc.spin.fire_only_at_full_speed && s.spin < 1) continue;
      }
      const rps = num(fc.modes?.[s.mode]?.rounds_per_second, num(wd.w.rate, 8));
      // Every round due since the last frame (a slow frame still fires the weapon's rate), a few at most.
      const gap = 1 / Math.max(0.5, rps);
      if (s.next < now - 0.25) s.next = now;
      for (let k = 0; k < 8 && now >= s.next && s.rounds > 0 && s.held; k++) { s.next += gap; this.shot(obj); }
    }
    // The minigun's barrels: up to speed while held, down after.
    for (const [obj] of [...this.firing].map((o) => [o])) void obj;
    for (const o of this.spinning || []) void o;
    for (const obj of this.recoils) {
      const s = this.state.get(obj), k = s?.kick;
      if (!k) { this.recoils.delete(obj); continue; }
      const was = k.t / k.rec;
      k.t += dt;
      const f = (x) => (x < 0.15 ? x / 0.15 : Math.max(0, 1 - (x - 0.15) / 0.85));
      const d = f(Math.min(1, k.t / k.rec)) - f(Math.min(1, was));
      obj.rotateX(-k.pitch * d); obj.rotateY(k.yaw * d);
      if (k.back) { obj.position.addScaledVector(k.back, d); k.at += d; this.kickPeak = Math.max(this.kickPeak || 0, k.at * k.back.length()); }
      if (k.t >= k.rec) { if (k.back && Math.abs(k.at) > 1e-6) obj.position.addScaledVector(k.back, -k.at); s.kick = null; this.recoils.delete(obj); }
    }
    this.tickSpin(dt);
    for (const obj of this.reloadingList()) {
      const s = this.state.get(obj);
      s.reloading -= dt;
      if (s.reloading <= 0) { s.reloading = 0; const f = s.onReloaded; s.onReloaded = null; f?.(); }   // (it may set the next shell's)
    }
    for (const x of this.live) {
      // A rail's line ages at most 1/20 s a frame: at a slow frame (his headset's 5-7 s hitches) it is seen, not gone
      // before it was ever drawn.
      x.t += x.beam ? Math.min(dt, 0.05) : dt;
      const k = Math.min(1, Math.max(0, x.t) / x.life);
      if (x.wait) { x.obj.visible = x.t >= 0; if (x.t < 0) continue; }
      if (x.every) x.every(dt, x);
      if (x.fire) Flames.tick(x.fire, dt, k, x.cool ?? 1, x.fadeIn ?? 0.08);
      if (x.follow) { x.follow.getWorldPosition(x.obj.position); }
      if (x.beam) { const f = k < 0.35 ? 1 : (1 - (k - 0.35) / 0.65) ** 1.5; x.beam[0].material.opacity = f; x.beam[1].material.opacity = 0.45 * f; x.beam[2].opacity = 0.5 * f; x.beam[1].scale.x = x.beam[1].scale.y = 1 + 2 * k; }
      if (x.shot) {
        const m = x.shot.mesh;
        x.obj.position.copy(m.position);
        if (x.shot.v.lengthSq() > 0) x.obj.quaternion.setFromUnitVectors(x.axis, x.shot.v.clone().normalize());
        if (x.shot.life <= 0) x.t = x.life;
      }
      if (x.rocket) {
        x.speed = Math.min(x.cruise, x.speed + (x.cruise - x.speed) * dt * 3);
        const from = x.obj.position.clone(), step = x.dir.clone().multiplyScalar(x.speed * dt);
        // What it meets on this step: the room, or an enemy's body (bodies are not in the room's cast: without this a
        // rocket flew through the zombie it was fired at and went off on the ground behind it).
        const hit = this.h.fx.cast(from, x.dir, step.length(), x.wd.root), foe = this.h.foeOnWay?.(from, x.dir, hit ? hit.distance : step.length());
        if (foe) { x.t = x.life; x.at = foe; this.h.fx.hits++; this.foeHits = (this.foeHits || 0) + 1; }
        else if (hit) { x.t = x.life; x.at = hit.point.clone(); this.h.fx.hits++; } else x.obj.position.add(step);
        x.motor.scale.z = 0.25 + Math.random() * 0.25;   // its flame flickers
        // Its trail: a puff every 35 cm of the way it has come (by time, at its speed they were 12 m apart), bright near
        // the motor and grey as it spreads; no more than 40 a frame.
        const tr = x.wd.w.projectile.trail || {};
        if (x.t > num(tr.starts_after_s, 0.03)) {
          // At most 8 a frame (a slow frame at 300 m/s is 15 m of way: spaced out then, and each puff the bigger), and
          // never over 500 trail puffs in the air at once.
          const way = x.obj.position.clone().sub(x.laid), len = way.length(), gap = Math.max(0.35, len / 8), n = this.puffs > 500 ? 0 : Math.floor(len / gap), big = gap / 0.35;
          if (!n && this.puffs > 500) x.laid.copy(x.obj.position);
          for (let i = 1; i <= n; i++) {
            this.puffs = (this.puffs || 0) + 1; this.trailPuffs = (this.trailPuffs || 0) + 1;
            const sm = this.spawn(x.wd, tr.smoke_glb, () => this.fireFx.puff({ r: 0.08 * Math.min(3, Math.sqrt(big)), heat: i === n ? 1.1 : 0.12, alpha: 0.7, rise: 0.3, smoke: 0x9a9894, soft: 1.1 }), 0.6);
            sm.position.copy(x.laid).addScaledVector(way, (i * gap) / len);
            this.live.push({ obj: sm, t: 0, life: num(tr.smoke_lifetime_s, 1.2) * 1.6 + Math.random() * 0.6, grow: 5 + Math.random() * 2, fade: !sm.children[0]?.userData?.flame, fire: sm.children[0]?.userData?.flame ? sm.children[0] : null, cool: 1, fadeIn: 0.05, puff: true, v: new THREE.Vector3((Math.random() - 0.5) * 0.3, 0.35, (Math.random() - 0.5) * 0.3) });
          }
          if (n) x.laid.addScaledVector(way, (n * gap) / len);
        } else x.laid.copy(x.obj.position);
      }
      if (x.v) {
        if (x.fall) x.v.y -= GRAVITY * 0.3 * dt;
        if (x.up) x.v.y += x.up * dt;
        if (x.tur) x.v.add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(x.tur * dt * 6));
        if (x.flame) x.v.multiplyScalar(Math.max(0, 1 - dt * 0.9));
        if (x.drag) x.v.multiplyScalar(Math.max(0, 1 - dt * x.drag));
        x.obj.position.addScaledVector(x.v, dt);
      }
      if (x.light) x.obj.intensity = x.light * (1 - k) * (1 - k);
      if (x.grow) { const s0 = x.s0 ?? (x.s0 = x.obj.scale.x); x.obj.scale.setScalar(s0 + (x.grow - s0) * k); }
      // A flame widens with the way it has come, not with time: thin at the nozzle, a broad tongue metres out.
      if (x.flame) {
        // Stretched along its way, so the stream reads as a jet.
        const r = 1 + Math.min(x.obj.position.distanceTo(x.from), 6) * 2.2;
        x.obj.lookAt(x.obj.position.clone().add(x.v));
        x.obj.scale.set(r, r, r * 2.5);
      }
      if (x.fade) x.obj.traverse((o) => { for (const m of [].concat(o.material || [])) if (m) { m.transparent = true; m.opacity = (m.userData.o0 ??= m.opacity) * (1 - k); } });
    }
    for (const x of this.live) if (x.t >= x.life) { x.onEnd?.(x.at); if (x.keep) x.obj.intensity = 0; else this.layer.remove(x.obj); if (x.puff) this.puffs--; }
    this.live = this.live.filter((x) => x.t < x.life);
    for (const c of this.casings) {
      c.t += dt;
      if (!c.resting) {
        c.v.addScaledVector(c.g, dt);
        c.obj.position.addScaledVector(c.v, dt);
        c.obj.rotation.x += c.spin.x * dt; c.obj.rotation.y += c.spin.y * dt;
        if (c.floor !== null && c.obj.position.y <= c.floor + 0.005) { c.obj.position.y = c.floor + 0.005; c.resting = true; }
      }
    }
    for (const c of this.casings) if (c.t > c.life) this.layer.remove(c.obj);
    this.casings = this.casings.filter((c) => c.t <= c.life);
    for (const d of this.decals) {
      d.t += dt;
      if (d.t > d.life - 1) d.obj.traverse((o) => { for (const m of [].concat(o.material || [])) if (m) { m.transparent = true; m.opacity = (m.userData.o0 ??= m.opacity) * Math.max(0, d.life - d.t); } });
    }
    for (const d of this.decals) if (d.t >= d.life) d.obj.parent?.remove(d.obj);
    this.decals = this.decals.filter((d) => d.t < d.life);
  }

  reloadingList() {
    const out = [];
    for (const obj of this.watched || []) { const s = this.state.get(obj); if (s?.reloading > 0) out.push(obj); }
    return out;
  }

  // The minigun's barrel node turns with its spin; a held weapon is watched here so its reload and spin run.
  tickSpin(dt) {
    this.watched ||= new Set();
    for (const obj of this.firing) this.watched.add(obj);
    for (const obj of [...this.watched]) {
      if (!obj.parent) { this.watched.delete(obj); continue; }
      const wd = this.of(obj), s = wd && this.state.get(obj);
      const spin = wd?.w.fire_control?.spin;
      if (!spin || !s) continue;
      if (!s.held) s.spin = Math.max(0, s.spin - dt / Math.max(0.05, num(spin.down_s, 0.8)));
      const node = findNode(wd.root, new RegExp(spin.node || 'barrels', 'i'));
      if (node && s.spin > 0) node.rotateOnAxis(axisOf(spin.axis || '+z'), s.spin * num(spin.revolutions_per_second, 8) * Math.PI * 2 * dt);
    }
  }

  // Seen by the reload and spin ticks from the moment it is held (a reload can start with the trigger up).
  hold(obj) { (this.watched ||= new Set()).add(obj); }

  // What the counter shows: rounds in it, its capacity, the mode, and how far a reload has gone (0 to 1, else null;
  // a tube's reload goes a shell at a time, its rounds counting up).
  ammo(obj) {
    const wd = this.of(obj);
    if (!wd) return null;
    const s = this.st(obj, wd), fuel = wd.w.fuel;
    const cap = fuel ? num(fuel.capacity_units, 100) : (this.h.magazine?.(wd) ?? capOf(wd));
    const p = s.reloading > 0 && !s.tube && s.reloadTotal > 0 ? 1 - s.reloading / s.reloadTotal : null;
    return { rounds: Math.max(0, Math.floor(s.rounds)), cap, mode: s.mode || null, reloading: s.reloading > 0, p, tube: !!s.tube, fuel: !!fuel };
  }

  modeOf(obj) {
    const wd = this.of(obj);
    if (!wd) return null;
    const s = this.st(obj, wd);
    return { mode: s.mode, rounds: Math.round(s.rounds), reloading: s.reloading > 0 };
  }

  snapshot() {
    return { shots: this.shots, tracers: this.tracers, rails: this.rails || 0, lastRail: this.lastRail || null, impacts: this.impacts.slice(-10), decals: this.decals.length, casings: this.casings.length,
      live: this.live.length, explosions: this.explosions, plasmaBursts: this.plasmaBursts || 0, burning: this.burning || 0, bursts: this.bursts || 0, rocketsFired: this.rockets || 0, foeHits: this.foeHits || 0, trailPuffs: this.trailPuffs || 0, blastLights: this.blastLights || 0, blastSparks: this.blastSparks || 0, models: this.loaded || 0, flames: this.flames, waters: this.waters || 0, firing: this.firing.size, lastShot: this.lastShot || null, kicks: this.kicks || 0, pellets: this.pellets || 0, shells: this.shells || 0, kickPeak: +(this.kickPeak || 0).toFixed(4) };
  }
}
