// The enemies' own recorded sounds (bnb-npc/1 `sounds`, BnB #2119 901): each a positional source where the enemy stands
// (inverse distance, the row's or the block's ref, max and rolloff), a random take of the row's files (not the one just
// played), pitched at random in its range and at its gain.
//  - clip events (attack, strike, fire, death, death_impact, footstep, clip) when their clip plays, at_s into it (a list:
//    one each), again on every loop of a looping clip; footstep's row by the ground's surface, else the one with none;
//  - bark: every interval_s while alive and not attacking; alert: when it first comes at him (again after it stood a
//    while); hit: when it is hurt;
//  - ambient: a loop while it lives; move: a loop while one of its `clips` plays; loops fade 0.2 s and stop at death.
// All in the room's own metres: the listener is his head (or the chase view's camera) in that frame each frame.

const EV_ROLES = { attack: ['attack'], strike: ['attack'], fire: ['attack'], death: ['death', 'death_front'], death_impact: ['death', 'death_front'], footstep: ['walk', 'run'] };
const rnd = (a, b) => a + Math.random() * (b - a);
const range = (x, d) => (Array.isArray(x) && x.length >= 2 ? [+x[0], +x[1]] : Number.isFinite(+x) ? [+x, +x] : d);

export class NpcAudio {
  // sound: the page's graph (sound.js); h: { world() -> the room's group, ear() -> { p, fwd, up } in world, surface(n) ->
  // the ground's surface name under an enemy or null, report(kind, text) }
  constructor(sound, h) {
    this.sound = sound; this.h = h;
    this.bufs = new Map();   // url -> Promise<AudioBuffer>
    this.played = [];        // [{ npc, event, file }] the last 80, for tests
    this.count = { played: 0, failed: 0, loops: 0 };
    this.on = true;
  }

  url(n, file) { return `/api/npcs/${encodeURIComponent(n.def.id)}/sounds/${encodeURIComponent(String(file).split('/').pop())}`; }

  buffer(url) {
    let b = this.bufs.get(url);
    if (!b) {
      b = fetch(url, { credentials: 'same-origin' }).then((r) => { if (!r.ok) throw new Error(`${r.status}`); return r.arrayBuffer(); })
        .then((a) => this.sound.ctx.decodeAudioData(a));
      b.catch(() => this.bufs.delete(url));
      this.bufs.set(url, b);
    }
    return b;
  }

  rows(n, event) { return (n.def.sounds?.rows || []).filter((r) => r?.event === event && Array.isArray(r.files) && r.files.length); }

  // Where it is, in the room's metres.
  at(n) {
    const w = this.h.world(), p = n.holder.getWorldPosition(n.holder.position.clone());
    return w ? w.worldToLocal(p) : p;
  }

  // A positional source on it: a panner fed by a gain.
  voice(n, row) {
    const ctx = this.sound.ctx, S = n.def.sounds || {}, bus = this.sound.sfx();
    if (!ctx || !bus) return null;
    const pan = ctx.createPanner();
    pan.panningModel = 'HRTF'; pan.distanceModel = 'inverse';
    pan.refDistance = Math.max(0.1, +(row.ref_distance_m ?? S.ref_distance_m ?? 2));
    pan.maxDistance = Math.max(pan.refDistance, +(row.max_distance_m ?? S.max_distance_m ?? 40));
    pan.rolloffFactor = Math.max(0, +(row.rolloff ?? S.rolloff ?? 1));
    const p = this.at(n); pan.positionX.value = p.x; pan.positionY.value = p.y + 1; pan.positionZ.value = p.z;
    const g = ctx.createGain(); g.gain.value = Math.max(0, +(row.gain ?? 1));
    g.connect(pan).connect(bus);
    return { pan, g };
  }

  pick(n, row) {
    const f = row.files, key = `${row.event}:${row.clip || ''}:${row.surface || ''}`;
    n.sndLast ||= {};
    let i = Math.floor(Math.random() * f.length);
    if (f.length > 1 && i === n.sndLast[key]) i = (i + 1 + Math.floor(Math.random() * (f.length - 1))) % f.length;
    n.sndLast[key] = i;
    return f[i]?.file;
  }

  // Once: a take of a row.
  fire(n, row) {
    if (!this.on || !this.sound.start()) return false;
    const file = this.pick(n, row), v = file && this.voice(n, row);
    if (!v) return false;
    const [lo, hi] = range(row.pitch, [1, 1]);
    this.played.push({ npc: n.def.id, event: row.event, file }); if (this.played.length > 80) this.played.shift();
    this.count.played++;
    (n.sndV ||= []).push(v); if (n.sndV.length > 8) n.sndV.shift();
    this.buffer(this.url(n, file)).then((buf) => {
      const src = this.sound.ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = rnd(lo, hi);
      src.connect(v.g); src.start();
      src.onended = () => { v.g.disconnect(); const k = n.sndV?.indexOf(v); if (k >= 0) n.sndV.splice(k, 1); };
    }).catch((e) => { this.count.failed++; this.h.report?.('npc_sound', `${n.def.id} ${row.event}: ${e.message}`); });
    return true;
  }

  event(n, event, clipName = null) {
    let rows = this.rows(n, event);
    if (clipName != null) rows = rows.filter((r) => this.clipOf(n, r, event).includes(clipName));
    if (event === 'footstep' && rows.length) {
      const s = this.h.surface?.(n);
      const m = rows.filter((r) => s && r.surface === s);
      rows = m.length ? m : rows.filter((r) => !r.surface).length ? rows.filter((r) => !r.surface) : rows.slice(0, 1);
    }
    for (const r of rows) this.fire(n, r);
    return rows.length;
  }

  // The clip names a row is for: its own clip (a role or a clip's name), else its event's roles'.
  clipOf(n, row, event) {
    const c = n.def.clips || {}, out = [];
    const roles = row.clip ? [row.clip] : EV_ROLES[event] || [];
    for (const r of roles) { out.push(r); if (c[r]) out.push(c[r]); }
    return out;
  }

  // A loop (ambient, move): faded in, kept on the enemy, faded out by stopLoop.
  loop(n, row, key) {
    if (!this.on || !this.sound.start()) return;
    const file = this.pick(n, row), v = file && this.voice(n, row);
    if (!v) return;
    const ctx = this.sound.ctx, want = v.g.gain.value;
    v.g.gain.value = 0; v.g.gain.setTargetAtTime(want, ctx.currentTime, 0.07);
    (n.sndLoops ||= {})[key] = v; this.count.loops++;
    const [lo, hi] = range(row.pitch, [1, 1]);
    this.buffer(this.url(n, file)).then((buf) => {
      if (n.sndLoops?.[key] !== v) return;
      const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true; src.playbackRate.value = rnd(lo, hi);
      src.connect(v.g); src.start(0, Math.random() * Math.max(0, buf.duration - 0.05)); v.src = src;
    }).catch((e) => { this.count.failed++; this.h.report?.('npc_sound', `${n.def.id} ${row.event}: ${e.message}`); });
  }

  stopLoop(n, key) {
    const v = n.sndLoops?.[key];
    if (!v) return;
    delete n.sndLoops[key];
    const ctx = this.sound.ctx;
    v.g.gain.setTargetAtTime(0, ctx.currentTime, 0.07);
    setTimeout(() => { try { v.src?.stop(); } catch { /* not started */ } v.g.disconnect(); }, 400);
  }

  stopAll(n) { for (const k of Object.keys(n.sndLoops || {})) this.stopLoop(n, k); }

  // Each frame, after the enemies moved.
  update(dt, live) {
    const ctx = this.sound.ctx;
    // Ones gone from the room (cleared, the room changed): their loops stop.
    const now = new Set(live);
    for (const n of this.seen || []) if (!now.has(n)) this.stopAll(n);
    this.seen = now;
    if (!ctx || ctx.state !== 'running') { for (const n of live) this.track(n); return; }
    this.listen();
    for (const n of live) {
      if (!n.def.sounds?.rows?.length) continue;
      // Its voices follow it.
      if (n.sndV?.length || n.sndLoops) {
        const p = this.at(n);
        for (const v of [...(n.sndV || []), ...Object.values(n.sndLoops || {})]) { v.pan.positionX.value = p.x; v.pan.positionY.value = p.y + 1; v.pan.positionZ.value = p.z; }
      }
      if (n.dead) {
        if (!n.sndDead) {
          n.sndDead = true; this.stopAll(n);
          // No death clip: its voice now, and its body's landing as it falls.
          if (!n.act || !/death/i.test(n.actName || '')) { this.event(n, 'death'); setTimeout(() => this.event(n, 'death_impact'), 600); }
        }
        this.clipEvents(n);
        continue;
      }
      // Hurt.
      if (n.sndHp != null && n.hp < n.sndHp - 1e-6) this.event(n, 'hit');
      n.sndHp = n.hp;
      // Alert: it comes at him (after it stood 6 s or more, again).
      const moving = n.state === 'walk' || n.state === 'run' || n.state === 'attack';
      if (moving && !n.sndAlert) { n.sndAlert = true; this.event(n, 'alert'); }
      n.sndStill = moving ? 0 : (n.sndStill || 0) + dt;
      if (n.sndStill > 6) n.sndAlert = false;
      // Bark, while it lives and is not attacking.
      for (const r of this.rows(n, 'bark')) {
        n.sndBark ||= new Map();
        let t = n.sndBark.get(r);
        if (t == null) { const [a, b] = range(r.interval_s, [6, 14]); t = rnd(a * 0.3, b); }
        t -= dt;
        if (t <= 0 && n.state !== 'attack') { this.fire(n, r); const [a, b] = range(r.interval_s, [6, 14]); t = rnd(a, b); }
        n.sndBark.set(r, t);
      }
      // Ambient: on while it lives.
      for (const [i, r] of this.rows(n, 'ambient').entries()) if (!n.sndLoops?.[`a${i}`]) this.loop(n, r, `a${i}`);
      // Move: on while one of its clips plays.
      for (const [i, r] of this.rows(n, 'move').entries()) {
        const names = (r.clips || []).flatMap((c) => [c, n.def.clips?.[c]]).filter(Boolean);
        const on = names.includes(n.actName);
        if (on && !n.sndLoops?.[`m${i}`]) this.loop(n, r, `m${i}`);
        else if (!on && n.sndLoops?.[`m${i}`]) this.stopLoop(n, `m${i}`);
      }
      this.clipEvents(n);
    }
  }

  // Before the sound can play (no touch yet): its clip's playhead is still followed, so nothing fires late at once.
  track(n) { if (n.act) { n.sndClip = n.actName; n.sndT = n.act.time; } }

  // Clip events crossed since the last frame: at_s into the clip now playing (on its loop's wrap too).
  clipEvents(n) {
    const a = n.act, name = n.actName;
    if (!a || !name) return;
    // A new clip from its start; the same one gone back (its loop's wrap, or played again) fires what it passed.
    const t = a.time, fresh = n.sndClip !== name;
    const prev = fresh ? -1e-6 : n.sndT ?? -1e-6;
    const wrapped = !fresh && t < prev - 1e-4;
    n.sndClip = name; n.sndT = t;
    for (const r of n.def.sounds.rows) {
      const ev = r?.event;
      if (!ev || ev === 'bark' || ev === 'alert' || ev === 'hit' || ev === 'ambient' || ev === 'move') continue;
      if (!Array.isArray(r.files) || !r.files.length) continue;
      if (!this.clipOf(n, r, ev).includes(name)) continue;
      if (ev === 'footstep' && r.surface) { const s = this.h.surface?.(n); if (s !== r.surface && (s || this.rows(n, 'footstep').some((q) => !q.surface))) continue; }
      if (ev === 'footstep' && !r.surface && this.h.surface?.(n) && this.rows(n, 'footstep').some((q) => q.surface === this.h.surface(n))) continue;
      const ats = Array.isArray(r.at_s) ? r.at_s : [r.at_s ?? 0];
      for (const x of ats) {
        const at = +x || 0;
        const hit = wrapped ? at > prev || at <= t : at > prev && at <= t;
        if (hit) this.fire(n, r);
      }
    }
  }

  // His ears: where his head is (the chase view's camera in third person), in the room's metres.
  listen() {
    const e = this.h.ear?.(), w = this.h.world(), L = this.sound.ctx.listener;
    if (!e || !L.positionX) return;
    const p = w ? w.worldToLocal(e.p.clone()) : e.p;
    const inv = w ? w.matrixWorld.clone().invert() : null;
    const f = inv ? e.fwd.clone().transformDirection(inv) : e.fwd, u = inv ? e.up.clone().transformDirection(inv) : e.up;
    L.positionX.value = p.x; L.positionY.value = p.y; L.positionZ.value = p.z;
    L.forwardX.value = f.x; L.forwardY.value = f.y; L.forwardZ.value = f.z;
    L.upX.value = u.x; L.upY.value = u.y; L.upZ.value = u.z;
  }

  clear(live) { for (const n of live || []) this.stopAll(n); }

  snapshot() { return { ...this.count, last: this.played.slice(-12) }; }
}
