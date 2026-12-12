// Unique items (Bots & Borgs Items v1, store 0.97.0): a weapon the agent owns comes as a prop with an `item` part
// (serial, definition, name, class melee|ranged, sounds: action -> [{ogg, gain}]). It is held like any prop (worn by
// the agent, or in your hand in VR); this plays its own recorded sounds: draw and holster when it comes out or goes
// away, fire and the casing for a shot, swing for a fast blade. Sounds go through the page's audio graph (sound.js),
// so a video hears them too.

const SWING = { owner: 4.0, agent: 5.0, gap: 0.45 };   // tip speed (m/s) that makes a swing, and the least gap (s)

export class ItemSounds {
  constructor(sound, report = () => {}) {
    this.sound = sound;
    this.report = report;
    this.items = new Map();   // prop name -> its item part
    this.buffers = new Map(); // "prop/ogg" -> Promise<AudioBuffer>
    this.played = [];         // [{prop, action, at}] the last 50, for tests and the log
    this.swings = new Map();  // object -> {last position, last swing time}
  }

  setProps(list) {
    this.items = new Map((list || []).filter((p) => p?.item).map((p) => [p.name, p.item]));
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
        .catch((e) => { this.buffers.delete(key); throw e; }));
    }
    return this.buffers.get(key);
  }

  // The first of these actions the item has a sound for (holster, else sheathe...), one of its takes at random.
  play(prop, actions, delay = 0) {
    const item = this.itemOf(prop);
    const action = [].concat(actions).find((a) => item?.sounds?.[a]?.length);
    if (!action) return false;
    const takes = item.sounds[action];
    const take = takes[Math.floor(Math.random() * takes.length)];
    this.played.push({ prop, action, at: Date.now() });
    if (this.played.length > 50) this.played.shift();
    // A suppressor (store 0.99 stats.sound_db, the weapon with its parts) quietens its own shots.
    const db = /^(fire|shot|shoot)/.test(action) ? Number(item.stats?.sound_db) || 0 : 0;
    const gain = (take.gain ?? 1) * 10 ** (Math.max(-60, Math.min(30, db)) / 20);
    // A video records every sound at its frame and mixes them into its soundtrack (the render page is muted).
    this.onPlay?.({ prop, action, ogg: take.ogg, gain, delay });
    if (!this.sound.start()) return true;
    const ctx = this.sound.ctx;
    this.buffer(prop, take.ogg).then((buf) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = gain;
      src.connect(g).connect(this.sound.sfx());
      src.start(ctx.currentTime + delay);
    }).catch((e) => this.report('item_sound', `${prop} ${action}: ${e.message}`));
    return true;
  }

  // Worn by the agent now (state.worn): one put on is drawn, one taken off is put away.
  wornChanged(before, now) {
    for (const n of now.filter((x) => !before.includes(x))) this.play(n, ['draw', 'equip']);
    for (const n of before.filter((x) => !now.includes(x))) this.play(n, ['holster', 'sheathe', 'unequip']);
  }

  // A shot out of a held thing (fx.fire): its fire sound, then its casing hitting the floor.
  fired(obj) {
    const prop = this.propOf(obj);
    if (!prop) return false;
    this.play(prop, ['fire', 'shot']);
    if (this.itemOf(prop)?.class === 'ranged') this.play(prop, ['casing_drop'], 0.35);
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
