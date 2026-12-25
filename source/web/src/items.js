// Unique items (Bots & Borgs Items v1, store 0.97.0): a weapon the agent owns comes as a prop with an `item` part
// (serial, definition, name, class melee|ranged, sounds: action -> [{ogg, gain}]). It is held like any prop (worn by
// the agent, or in your hand in VR); this plays its own recorded sounds: draw and holster when it comes out or goes
// away, fire and the casing for a shot, swing for a fast blade. Sounds go through the page's audio graph (sound.js),
// so a video hears them too.

import { partOn } from './parts.js';
import { modSounds, modsOf } from './mods.js';

const SWING = { owner: 4.0, agent: 5.0, gap: 0.45 };   // tip speed (m/s) that makes a swing, and the least gap (s)

// A take's loudness: the RMS of its loud part (the top tenth of its 10 ms windows), so a shot's quiet tail and the
// silence round it do not count.
function loudness(buf) {
  const d = buf.getChannelData(0), n = Math.max(1, Math.round(buf.sampleRate / 100)), w = [];
  for (let i = 0; i + n <= d.length; i += n) { let q = 0; for (let j = i; j < i + n; j++) q += d[j] * d[j]; w.push(q / n); }
  if (!w.length) return 0;
  w.sort((a, b) => b - a);
  const top = w.slice(0, Math.max(1, Math.ceil(w.length / 10)));
  return Math.sqrt(top.reduce((a, b) => a + b, 0) / top.length);
}

export class ItemSounds {
  constructor(sound, report = () => {}) {
    this.sound = sound;
    this.report = report;
    this.items = new Map();   // prop name -> its item part
    this.buffers = new Map(); // "prop/ogg" -> Promise<AudioBuffer>
    this.played = [];         // [{prop, action, at}] the last 50, for tests and the log
    this.swings = new Map();  // object -> {last position, last swing time}
    this.rms = new Map();     // "prop/ogg" -> its loudness (the loud part's RMS)
  }

  // A new state brings each item afresh, without the parts on its gun (worn_parts: his fitted, the agent's worn): kept
  // from the one before, so its shots never go out open until the gun is fitted again (the owner, 2026-12-24: "make
  // sure that suppressors actually make for quieter shots, a lot of weapons it didnt make a diff").
  setProps(list) {
    const was = this.items;
    this.items = new Map((list || []).filter((p) => p?.item).map((p) => [p.name, p.item]));
    for (const [n, it] of this.items) { const old = was?.get(n); if (old !== it && old?.worn_parts?.length && !it.worn_parts) it.worn_parts = old.worn_parts; }
  }

  itemOf(name) { return name ? this.items.get(name) || null : null; }

  // The prop an object belongs to (props.js tags each loaded model's root with its prop name; a clone keeps it).
  propOf(obj) {
    for (let o = obj; o; o = o.parent) if (o.userData?.prop && this.items.has(o.userData.prop)) return o.userData.prop;
    return null;
  }

  buffer(prop, ogg) {
    const key = `${prop}/${ogg}`;
    if (!this.buffers.has(key)) {
      this.buffers.set(key, fetch(`/api/props/${encodeURIComponent(prop)}/sound?file=${encodeURIComponent(ogg)}`)
        .then((r) => { if (!r.ok) throw new Error(`the server answered ${r.status}`); return r.arrayBuffer(); })
        .then((b) => this.sound.ctx.decodeAudioData(b))
        .then((buf) => { this.rms.set(key, loudness(buf)); return buf; })
        .catch((e) => { this.buffers.delete(key); throw e; }));
    }
    return this.buffers.get(key);
  }

  // The first of these actions the item has a sound for (holster, else sheathe...), one of its takes at random.
  // A part that is on the gun changes its sounds (the store's MAC-10, #3910 9359: `weapon.attachments.suppressor`
  // {default: true, sounds_when_on: {fire: "fire_suppressed", fire_loop: "fire_loop_suppressed"}}): the action named
  // there, when the item has that sound. On = its default, or what the owner switched it to (parts.js).
  worn(prop, item, actions) {
    // An installed suppressor (#3910 9566, attachments[].effects.muzzle.sounds_when_on) swaps them too.
    const on = [...Object.entries(item?.weapon?.attachments || {}).filter(([k, x]) => x && x.sounds_when_on && partOn(prop, item, k)).map(([, x]) => x),
      ...modSounds(item).map((s) => ({ sounds_when_on: s }))];
    if (!on.length) return [].concat(actions);
    const has = (t) => item.sounds?.[t]?.length || (item.worn_parts || []).some((x) => this.itemOf?.(x.prop)?.sounds?.[t]?.length);
    return [].concat(actions).flatMap((a) => { const to = on.map((x) => x.sounds_when_on[a]).find((t) => t && has(t)); return to ? [to, a] : [a]; });
  }

  // The gun as its holder has it: one item is shared by his gun and the agent's of the same kind, and each fits its
  // own parts (the owner, 2026-12-22: "the unsilenced akm sounds silenced": the agent's AKM wore the rifle suppressor,
  // his did not, and his shots took its suppressed sound). His parts are marked owner (app.js ownerParts).
  heldItem(obj, item) {
    if (!item?.worn_parts?.length || !this.agentHolds) return item;
    const agent = !!this.agentHolds(obj);
    return { ...item, worn_parts: item.worn_parts.filter((x) => !!x.owner !== agent) };
  }

  // opts: { gain (times its own), out (the node it plays into: a friend's shot through its place in the room) }.
  // How much a suppressor on the gun quietens its shots, dB (0 with none). The gun's own figure (stats.sound_db) when it
  // has one; else each suppressor on it: the part's own mods.sound_db, else 20 dB down (the store's rifle part says -20,
  // its pistol part -25); a gun made suppressed (its name says so) the same. The page's copies of the store's parts
  // carry no figures and the M9 with Suppressor's own is 0, and the suppressed takes are mastered as loud as a plain
  // shot, so every suppressed gun was as loud as an open one (the owner, 2026-12-23, #4784 969/970: "none of the
  // suppressors work, the whole point is to suppress the sound").
  suppressDb(gun, prop) {
    const own = Number(gun?.stats?.sound_db);
    if (own) return own;
    const SUP = /suppress|silenc/i, figure = (x) => { const v = Number(x?.mods?.sound_db ?? x?.stats?.sound_db); return v < 0 ? v : null; };
    let db = 0;
    for (const a of modsOf(gun)) {
      const part = this.itemOf?.(a.prop || a.def);
      if (!(a.effects?.muzzle && (SUP.test(`${a.def || ''} ${a.prop || ''} ${part?.name || ''}`) || part?.sounds?.fire_suppressed))) continue;
      db += figure(a) ?? figure(part) ?? -20;
    }
    for (const [k, x] of Object.entries(gun?.weapon?.attachments || {})) if (x?.sounds_when_on?.fire && partOn(prop, gun, k)) db += figure(x) ?? -20;
    if (!db && SUP.test(`${gun?.def || ''} ${gun?.name || ''}`)) db = -20;
    return Math.max(-40, db);
  }

  // A gun made suppressed (its name says so, the M9 with Suppressor): its own shot is the suppressed one.
  madeSuppressed(gun) { return /suppress|silenc/i.test(`${gun?.def || ''} ${gun?.name || ''}`) && !(gun?.worn_parts || []).length; }

  play(prop, actions, delay = 0, held = null, opts = {}) {
    let item = held || this.itemOf(prop);
    const gun = item, gunProp = prop;
    // A part worn on the gun (props.js mountParts: a suppressor bought and worn, not installed) has its own sound for
    // the swapped action (fire_suppressed): that take, from the part's own files.
    const own = (a) => item?.sounds?.[a]?.length;
    const all = this.worn(prop, item, actions);
    let action = all.find(own);
    for (const a of all) {
      if (a === action) break;
      const part = (item?.worn_parts || []).map((x) => x.prop).find((n) => this.itemOf(n)?.sounds?.[a]?.length);
      if (part) { prop = part; item = this.itemOf(part); action = a; break; }
    }
    if (!action) return false;
    const takes = item.sounds[action];
    const take = takes[Math.floor(Math.random() * takes.length)];
    // Its other takes loaded now too: each one first heard was fetched and decoded then, and came late (a shot whose
    // sound followed it by most of a second on a busy machine).
    if (this.sound.ctx) for (const t of takes) if (t !== take) this.buffer(prop, t.ogg).catch(() => {});
    this.played.push({ prop, action, at: Date.now() });
    if (this.played.length > 50) this.played.shift();
    // A suppressor (store 0.99 stats.sound_db, the weapon with its parts) quietens its own shots.
    // A suppressed take of its own plays as it is mastered (the store's are 13 dB under the plain shot, 2026-12-24; the
    // owner: "too quiet and its not realistic, too loud and its not realistic"); only an open take is brought down.
    const sup = /suppress|silenc/i.test(action) || (this.madeSuppressed(gun) && /^(fire|shot|shoot)/.test(action));
    const db = /^(fire|shot|shoot)/.test(action) && !sup ? this.suppressDb(gun, gunProp) : 0;
    // A flamethrower's roar at under half (the owner, 2026-12-12: "its audio is too loud").
    const roar = item.weapon?.projectile?.kind === 'flame_stream' && /^(fire|ignite|flame)/.test(action) ? 0.4 : 1;
    // (Its own suppressed take is already that: only the open one is muffled here.)
    const muffle = db < 0;
    // A suppressed take as loud as a suppressor is: about 10 dB under this gun's own open shot, by the takes' own
    // loudness (#4784 1016, the owner: "it made the existing suppressor sound even more quiet, which is unrealistic":
    // the store's pistol suppressor take sits 20 dB under a plain 9mm, its rifle one 11 dB under the AKM).
    let level = 1;
    if (sup && /^(fire|shot|shoot)/.test(action)) {
      const open = (gun?.sounds?.fire || gun?.sounds?.shot || []).map((t) => `${gunProp}/${t.ogg}`);
      for (const k of open) if (!this.rms.has(k) && this.sound.ctx) this.buffer(gunProp, k.slice(gunProp.length + 1)).catch(() => {});
      const o = open.map((k) => this.rms.get(k)).filter((x) => x > 0), me = this.rms.get(`${prop}/${take.ogg}`);
      if (o.length && me > 0) level = Math.max(0.5, Math.min(8, (o.reduce((x, y) => x + y, 0) / o.length) / me * 0.316));
      this.lastLevel = level;
    }
    const gain = roar * level * (take.gain ?? 1) * 10 ** (Math.max(-60, Math.min(30, db)) / 20) * (opts.gain ?? 1);
    // A video records every sound at its frame and mixes them into its soundtrack (the render page is muted).
    this.onPlay?.({ prop, action, ogg: take.ogg, gain, delay, muffle });
    if (!this.sound.start()) return true;
    const ctx = this.sound.ctx;
    this.buffer(prop, take.ogg).then((buf) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = gain;
      const at = ctx.currentTime + delay;
      // A suppressed shot with no take of its own (the open one, quieter) sounded the same as the open gun, only softer
      // (the owner, 2026-12-24: "make sure guns with suppressors sound right, not identical to the unsuppressed
      // version"): its crack taken off (under 1.5 kHz), its boom's tail cut short, a touch quicker: the thump.
      if (muffle) {
        src.playbackRate.value = 1.06;
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1500; lp.Q.value = 0.6;
        const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 90;
        g.gain.setValueAtTime(gain, at); g.gain.setValueAtTime(gain, at + 0.09); g.gain.exponentialRampToValueAtTime(Math.max(1e-4, gain * 0.02), at + 0.38);
        src.connect(hp).connect(lp).connect(g);
      } else src.connect(g);
      // From where it is (opts.at: a world point or the thing that sounds; a turret, a gun, a blast).
      g.connect(opts.out || (opts.at ? this.sound.spot(opts.at, { for_s: buf.duration + delay + 0.5, ref_m: opts.ref_m }) : this.sound.sfx()));
      src.start(at);
      // Kept while it sounds, so putting things away can stop it (#4784 672).
      (this.live ||= new Set()).add(src); src.onended = () => this.live.delete(src);
    }).catch((e) => this.report('item_sound', `${prop} ${action}: ${e.message}`));
    return true;
  }

  // Every sound of a thing still playing, stopped (#4784 672: "even though I pushed the put things away button, it
  // still kept looping the audio and I couldn't stop it until I reloaded the page"). Their count.
  hush() {
    let n = 0;
    for (const src of this.live || []) { try { src.stop(); n++; } catch { /* already ended */ } }
    this.live?.clear();
    return n;
  }

  // Worn by the agent now (state.worn): one put on is drawn, one taken off is put away.
  wornChanged(before, now) {
    for (const n of now.filter((x) => !before.includes(x))) this.play(n, ['draw', 'equip']);
    for (const n of before.filter((x) => !now.includes(x))) this.play(n, ['holster', 'sheathe', 'unequip']);
  }

  // A shot out of a held thing (fx.fire): its fire sound, then its casing hitting the floor.
  // A sound held on, looping, until stopped (a minigun's rapid fire while its trigger is down, #4784 690): { stop() },
  // or null when the thing has no such sound.
  loop(prop, actions, held = null, opts = {}) {
    const item = held || this.itemOf(prop);
    const action = this.worn(prop, item, actions).find((a) => item?.sounds?.[a]?.length);
    if (!action || !this.sound.start()) return null;
    const take = item.sounds[action][0], ctx = this.sound.ctx;
    const h = { src: null, stopped: false, stop() { this.stopped = true; try { this.src?.stop(); } catch { /* ended */ } } };
    this.played.push({ prop, action, at: Date.now() });
    this.buffer(prop, take.ogg).then((buf) => {
      if (h.stopped) return;
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      const db = /^fire/.test(action) && !/suppress|silenc/i.test(action) ? this.suppressDb(item, prop) : 0;
      const g = ctx.createGain(); g.gain.value = (take.gain ?? 1) * 10 ** (db / 20);   // a suppressed minigun's stream too
      if (db < 0 && !/suppress|silenc/i.test(action)) {   // muffled as a single shot is (play)
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1500; lp.Q.value = 0.6;
        src.connect(lp).connect(g);
      } else src.connect(g);
      g.connect(opts.at ? this.sound.spot(opts.at, { for_s: 3600 }) : this.sound.sfx()); src.start();
      h.src = src; (this.live ||= new Set()).add(src); src.onended = () => this.live.delete(src);
    }).catch((e) => this.report('item_sound', `${prop} ${action}: ${e.message}`));
    return h;
  }

  // quiet: its round's own report is left out (a held loop is sounding it).
  fired(obj, quiet = false) {
    const prop = this.propOf(obj);
    if (!prop) return false;
    // From the gun (his in his hand, the agent's, a turret's): its shot heard where it is.
    if (!quiet) this.play(prop, ['fire', 'shot'], 0, this.heldItem(obj, this.itemOf(prop)), { at: obj });
    if (this.itemOf(prop)?.class === 'ranged') this.play(prop, ['casing_drop'], 0.35, null, { at: obj.getWorldPosition(obj.position.clone()).setY(obj.getWorldPosition(obj.position.clone()).y - 1) });
    return true;
  }

  // Each frame, for each blade held and showing: its tip's speed; fast enough, a swing (who: owner or agent).
  step(dt, held) {
    const now = performance.now() / 1000;
    const seen = new Set();
    for (const { obj, who } of held) {
      const prop = this.propOf(obj);
      if (!prop || this.itemOf(prop)?.class !== 'melee') continue;
      seen.add(obj);
      const tip = obj.getObjectByName('tip') || obj;
      const at = tip.getWorldPosition(tip.position.clone());
      const s = this.swings.get(obj);
      if (s && dt > 0) {
        const v = at.distanceTo(s.at) / dt;
        if (v > SWING[who] && now - s.last > SWING.gap) { s.last = now; this.play(prop, ['swing']); }
        s.at = at;
      } else this.swings.set(obj, { at, last: 0 });
    }
    for (const o of this.swings.keys()) if (!seen.has(o)) this.swings.delete(o);
  }
}
