// A store vehicle's own recorded sound (store vehicles v1, components.vehicle.audio): the engine from its loops, each
// recorded at one rpm on load or off it, crossfaded between the two nearest the engine's rpm now and pitched to it,
// on-load and off-load blended by the throttle; a shift's clunk with the engine ducked as the store says; the tyres
// rolling by speed and squealing by how far they slip; the springs' bumps, a crash, the horn; started and stopped
// with him getting in and out. Inside it, the cab's muffling (interior_gain_db, interior_lowpass_hz). The owner,
// 2026-12-20: "the driving needs to be very good and realistic".

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

export class VehAudio {
  // items: ItemSounds (its buffer(prop, ogg) fetches and decodes a take of a prop); sound: the page's graph.
  constructor(sound, items, report = () => {}) {
    this.sound = sound; this.items = items; this.report = report;
    this.on = null;   // { prop, item, audio, bus, filter, engine: [{layer, src, g}], roll, skid, duck }
    this.played = []; // [{action, at}] for tests
  }

  // The layers of a role (engine_loop, tire_roll...) and a take of an action.
  layers(role) { return (this.on?.audio.layers || []).filter((l) => l.role === role); }
  take(action) { const t = this.on?.item.sounds?.[action]; return t?.length ? t[Math.floor(Math.random() * t.length)] : null; }

  // A sound looped from now, silent until its gain is set: { src, g, layer }.
  loop(layer, bus) {
    const t = this.take(layer.action), ctx = this.sound.ctx;
    if (!t) return null;
    const g = ctx.createGain(); g.gain.value = 0; g.connect(bus);
    const h = { layer, g, src: null, base: t.gain ?? 1 };
    this.items.buffer(this.on.prop, t.ogg).then((buf) => {
      if (!this.on || this.on.bus !== bus) return;
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
      // Each loop from its own point, so the engine's layers do not beat against each other.
      src.connect(g); src.start(0, Math.random() * Math.max(0, buf.duration - 0.05));
      h.src = src;
    }).catch((e) => this.report('vehicle_sound', `${layer.action}: ${e.message}`));
    return h;
  }

  // Once: a start, a shift, a bump, a crash, the horn.
  once(action, gain = 1) {
    const t = this.take(action), ctx = this.sound.ctx;
    if (!t || !this.on) return false;
    this.played.push({ action, at: Date.now() }); if (this.played.length > 60) this.played.shift();
    const bus = this.on.bus;
    this.items.buffer(this.on.prop, t.ogg).then((buf) => {
      if (!this.on || this.on.bus !== bus) return;
      const src = ctx.createBufferSource(); src.buffer = buf;
      const g = ctx.createGain(); g.gain.value = gain * (t.gain ?? 1);
      src.connect(g).connect(bus); src.start();
    }).catch((e) => this.report('vehicle_sound', `${action}: ${e.message}`));
    return true;
  }

  // He got in: the engine starts, its loops come up under it. prop: the vehicle's prop name; item: its item part.
  start(prop, item, audio) {
    this.stop(true);
    if (!audio?.layers?.length || !item?.sounds || !this.sound.start()) return false;
    const ctx = this.sound.ctx;
    const bus = ctx.createGain();
    const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = audio.interior_lowpass_hz || 20000;
    bus.gain.value = 10 ** ((audio.interior_gain_db || 0) / 20);
    bus.connect(filter).connect(this.sound.sfx());
    this.on = { prop, item, audio, bus, filter, engine: [], roll: null, skid: null, rattle: null, duck: 1, gear: 0, t: 0, startT: 0.9, lastC: [] };
    this.once('eng_start');
    this.on.engine = this.layers('engine_loop').map((l) => this.loop(l, bus)).filter(Boolean);
    const roll = this.layers('tire_roll'), skid = this.layers('tire_skid')[0], rattle = this.layers('body_rattle')[0], whine = this.layers('transmission_whine')[0];
    this.on.roll = (roll.find((l) => l.surface === 'gravel') || roll.find((l) => l.surface === 'dirt') || roll[0]) ? this.loop(roll.find((l) => l.surface === 'gravel') || roll[0], bus) : null;
    this.on.skid = skid ? this.loop(skid, bus) : null;
    this.on.rattle = rattle ? this.loop(rattle, bus) : null;
    this.on.whine = whine ? this.loop(whine, bus) : null;
    return true;
  }

  // He got out (or it went away): the engine stops (its stop sound unless gone at once).
  stop(now = false) {
    const on = this.on;
    if (!on) return;
    if (!now) this.once('eng_stop');
    const ctx = this.sound.ctx, end = ctx.currentTime + (now ? 0.02 : 0.4);
    for (const h of [...on.engine, on.roll, on.skid, on.rattle, on.whine].filter(Boolean)) {
      try { h.g.gain.setTargetAtTime(0, ctx.currentTime, now ? 0.01 : 0.12); h.src?.stop(end + 0.3); } catch { /* not started */ }
    }
    this.siren(false);
    const bus = on.bus;
    setTimeout(() => { try { bus.disconnect(); } catch { /* gone */ } }, now ? 100 : 2500);
    this.on = null;
  }

  // Each frame: the engine's rpm and load, the gear, the speed, the wheels' slip and springs, a hit.
  update(dt, sim) {
    const on = this.on;
    if (!on || !sim) return;
    const ctx = this.sound.ctx, now = ctx.currentTime, set = (h, v, tc = 0.05) => h?.g.gain.setTargetAtTime(v, now, tc);
    on.t += dt;
    // The engine: on load with the throttle down, off it when let go; each layer's rpm the nearest two of its load.
    const rpm = Math.max(sim.rpm || 0, 500), load = clamp((sim.throttle || 0) * 1.4, 0, 1);
    const up = clamp(on.t / on.startT, 0, 1);   // under the start sound, the loops come up
    on.duck += (1 - on.duck) * Math.min(1, dt / Math.max(0.05, on.duckRelease || 0.35));
    const pick = (mode) => {
      const ls = on.engine.filter((h) => (mode === 'on' ? h.layer.load === 'on' : h.layer.load !== 'on')).sort((a, b) => a.layer.rpm - b.layer.rpm);
      const w = new Map();
      if (!ls.length) return w;
      if (rpm <= ls[0].layer.rpm) w.set(ls[0], 1);
      else if (rpm >= ls[ls.length - 1].layer.rpm) w.set(ls[ls.length - 1], 1);
      else for (let i = 0; i < ls.length - 1; i++) {
        const a = ls[i], b = ls[i + 1];
        if (rpm >= a.layer.rpm && rpm <= b.layer.rpm) { const f = (rpm - a.layer.rpm) / (b.layer.rpm - a.layer.rpm); w.set(a, Math.cos(f * Math.PI / 2)); w.set(b, Math.sin(f * Math.PI / 2)); }
      }
      return w;
    };
    const wOn = pick('on'), wOff = pick('off');
    for (const h of on.engine) {
      const gain = ((wOn.get(h) || 0) * load + (wOff.get(h) || 0) * (1 - load)) * h.base * up * on.duck;
      set(h, gain, 0.04);
      if (h.src) h.src.playbackRate.setTargetAtTime(clamp(rpm / h.layer.rpm, 0.5, 2), now, 0.04);
    }
    // A shift: the clunk, and the engine ducked by the store's figures.
    if (sim.gear !== on.gear) {
      if (on.gear) {
        const sh = this.layers('gear_shift').find((l) => l.duck_engine) || this.layers('gear_shift')[0];
        if (sh) { this.once(sh.action, 0.8); if (sh.duck_engine) { on.duck = sh.duck_engine.gain ?? 0.2; on.duckRelease = sh.duck_engine.release_s ?? 0.35; } }
      }
      on.gear = sim.gear;
    }
    const v = Math.abs(sim.speed || 0), touching = (sim.wheels || []).filter((w) => w.contact);
    // The tyres on the ground: louder and higher as it goes faster; nothing in the air.
    set(on.roll, touching.length ? clamp(v / 14, 0, 1) * 0.9 * (on.roll?.base ?? 1) : 0, 0.1);
    if (on.roll?.src) on.roll.src.playbackRate.setTargetAtTime(clamp(0.75 + v / 30, 0.6, 1.6), now, 0.1);
    // Slip: the squeal by the most any tyre slides, only when moving or spinning up.
    const slip = Math.max(0, ...touching.map((w) => w.skid || 0));
    set(on.skid, (v > 1.5 || load > 0.5) && slip > 0.12 ? clamp((slip - 0.12) * 2.2, 0, 1) * (on.skid?.base ?? 1) : 0, 0.06);
    // Rough going: the body's rattle by how hard its springs are working.
    let work = 0;
    (sim.wheels || []).forEach((w, i) => { const c = w.c || 0, was = on.lastC[i] ?? c; work = Math.max(work, Math.abs(c - was) / Math.max(dt, 1e-3)); on.lastC[i] = c; });
    set(on.rattle, clamp(work / 0.8, 0, 1) * clamp(v / 4, 0, 1) * 0.7 * (on.rattle?.base ?? 1), 0.08);
    set(on.whine, clamp(v / 20, 0, 1) * load * 0.35 * (on.whine?.base ?? 1), 0.1);
    // A spring hit hard (a bump, a landing): its thump; a hard hit on the body: the crash.
    if (work > 1.6 && v > 2 && on.t - (on.bumpT || 0) > 0.25) { on.bumpT = on.t; this.once('bump', clamp(work / 4, 0.3, 1)); }
    if ((sim.impact || 0) > 3) { this.once('impact_crash', clamp(sim.impact / 10, 0.3, 1)); sim.impact = 0; } else if (sim.impact) sim.impact = 0;
  }

  horn() { return this.once('horn'); }
  // Its siren (the store's alarm layers, a police car's wail and yelp loops): on, the next of them each time it is
  // put on (wail, then yelp...); off, it stops. False: it has none.
  siren(on) {
    const h0 = this.sirenH; this.sirenH = null;
    if (h0) { try { const ctx = this.sound.ctx; h0.g.gain.setTargetAtTime(0, ctx.currentTime, 0.05); h0.src?.stop(ctx.currentTime + 0.4); } catch { /* not started */ } }
    if (!on || !this.on) return false;
    const ls = [...this.layers('alarm'), ...this.layers('siren')];
    if (!ls.length) return false;
    const l = ls[(this.sirenN = ((this.sirenN ?? -1) + 1)) % ls.length], h = this.loop(l, this.on.bus);
    if (!h) return false;
    h.g.gain.value = h.base * (l.gain ?? 1); this.sirenH = h;
    this.played.push({ action: l.action, at: Date.now() });
    return l.action;
  }
  hasSiren() { return !!(this.layers('alarm').length || this.layers('siren').length); }
  state() { return this.on ? { prop: this.on.prop, layers: this.on.engine.length, playing: this.on.engine.filter((h) => h.src).length, played: this.played.slice(-10).map((x) => x.action) } : null; }
}
