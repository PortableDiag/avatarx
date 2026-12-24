// What the page plays, as four numbers a room reacts to (BnB #3910 8200): bass 20-150 Hz, mid 150-2k, high 2k-10k
// and level (RMS), each 0..1, smoothed 80 ms up and 300 ms down. Silence leaves every band at 0, so a room plays as
// it always did. The music is the owner's own: files picked here (never uploaded) or an https stream.

const BANDS = { bass: [20, 150], mid: [150, 2000], high: [2000, 10000] };

export class Sound {
  constructor() {
    this.ctx = null;
    this.an = null;
    this.srcs = new Map();      // <audio> → its source node, made once (an element can be tapped only once)
    this.listen = null;         // the element whose sound the analyser hears
    this.bands = { level: 0, bass: 0, mid: 0, high: 0 };
    this.beat = null;           // { bpm, last (s, performance clock), conf } while music with a steady beat plays
    this.env = [];              // [time s, onset strength], the last WINDOW seconds
    this.prev = null;
    this.nextTempo = 0;
    this.cand = null;
  }

  /** Onset strength this frame: how much the spectrum rose since the last, low end counted double (kicks, then snares). */
  onset(hz) {
    const f = this.freq, prev = this.prev || (this.prev = new Uint8Array(f.length));
    const lo = Math.round(250 / hz), hi = Math.min(f.length, Math.round(3000 / hz));
    let flux = 0;
    for (let i = 1; i < hi; i++) { const d = f[i] - prev[i]; if (d > 0) flux += i < lo ? 2 * d : d; }
    prev.set(f);
    return flux / (hi + lo);
  }

  /** The audio graph, once the page has been touched (a context made before that is suspended and mutes what it taps). */
  start() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.an = this.ctx.createAnalyser();
      this.an.fftSize = 2048;
      this.an.smoothingTimeConstant = 0;
      this.freq = new Uint8Array(this.an.frequencyBinCount);
      this.wave = new Uint8Array(this.an.fftSize);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx.state !== 'closed';
  }

  /** Sounds heard from where they are (the owner, 2026-12-24: "make sure the audio makes sense, as in I can track the
   *  location of a sound and it doesn't just lead me in circles"): a 3D source (HRTF: which side, in front or behind,
   *  above, and fainter with distance) at `where` (a world point, or a thing it follows while it sounds), into sfx().
   *  The ear is his head (setEar: () => { p, fwd, up } in the world), set every frame (hearAt). opts: ref_m (full
   *  loudness inside it), max_m, rolloff. Returns the node to connect a source to, or sfx() with no place. */
  spot(where, opts = {}) {
    const bus = this.sfx();
    if (!where || !bus) return bus;
    const pan = this.ctx.createPanner();
    pan.panningModel = 'HRTF'; pan.distanceModel = 'inverse';
    pan.refDistance = opts.ref_m ?? 2; pan.maxDistance = opts.max_m ?? 400; pan.rolloffFactor = opts.rolloff ?? 1;
    const at = (q) => { pan.positionX.value = q.x; pan.positionY.value = q.y; pan.positionZ.value = q.z; };
    if (where.isObject3D) { (this.follow ||= new Set()).add({ pan, obj: where, at, until: this.ctx.currentTime + (opts.for_s ?? 8) }); where.updateWorldMatrix?.(true, false); at(where.getWorldPosition(where.position.clone())); }
    else at(where);
    pan.connect(bus);
    this.hearAt();
    return pan;
  }

  setEar(fn) { this.ear = fn; }

  /** His ears where his head is; the sources that follow a thing moved with it. Each frame (and at once for a new one). */
  hearAt() {
    const L = this.ctx?.listener, e = this.ear?.();
    if (L?.positionX && e) {
      L.positionX.value = e.p.x; L.positionY.value = e.p.y; L.positionZ.value = e.p.z;
      L.forwardX.value = e.fwd.x; L.forwardY.value = e.fwd.y; L.forwardZ.value = e.fwd.z;
      L.upX.value = e.up.x; L.upY.value = e.up.y; L.upZ.value = e.up.z;
    }
    if (!this.follow?.size) return;
    const now = this.ctx.currentTime;
    for (const f of this.follow) {
      if (now > f.until || !f.obj.parent) { this.follow.delete(f); continue; }
      f.at(f.obj.getWorldPosition(this.tmpV ||= f.obj.position.clone()));
    }
  }

  /** Where short sounds (an item's shot, a blade's swing) play: one node to the speakers, which a video's mix hears too. */
  sfx() {
    if (!this.sfxNode && this.start()) { this.sfxNode = this.ctx.createGain(); this.sfxNode.connect(this.ctx.destination); }
    return this.sfxNode;
  }

  /** Route an element through the graph (it still plays as before) and let the analyser hear it. */
  hear(el) {
    if (!el || !this.start()) return false;
    let s = this.srcs.get(el);
    if (!s) {
      try { s = this.ctx.createMediaElementSource(el); } catch { return false; }
      s.connect(this.ctx.destination);
      this.srcs.set(el, s);
    }
    if (this.listen === el) return true;
    if (this.listen) try { this.srcs.get(this.listen)?.disconnect(this.an); } catch { /* not connected */ }
    s.connect(this.an);
    this.listen = el;
    return true;
  }

  /** What a video hears (#4784: clips had no sound): the room's own sound (every element routed here, `els` tapped
   *  first) and live streams (the agent's voice, your mic), mixed into one track. stop() unhooks it. */
  mix(els = [], streams = []) {
    if (!this.start()) return null;
    const out = this.ctx.createMediaStreamDestination(), hooked = [];
    for (const el of els) if (el && !this.srcs.has(el)) {
      try { const s = this.ctx.createMediaElementSource(el); s.connect(this.ctx.destination); this.srcs.set(el, s); } catch { /* not tappable */ }
    }
    for (const s of this.srcs.values()) { s.connect(out); hooked.push(s); }
    if (this.sfx()) { this.sfxNode.connect(out); hooked.push(this.sfxNode); }
    for (const st of streams) {
      if (!st?.getAudioTracks?.().length) continue;
      try { const s = this.ctx.createMediaStreamSource(st); s.connect(out); hooked.push(s); } catch { /* ended */ }
    }
    return { stream: out.stream, live: hooked.length, stop: () => { for (const s of hooked) try { s.disconnect(out); } catch { /* gone */ } } };
  }

  /** Every frame: the bands, smoothed. */
  step(dt) {
    if (this.ctx?.state === 'running') this.hearAt();   // his ears and the moving sources, each frame
    const b = this.bands;
    if (!this.an || !this.listen || this.listen.paused) {
      for (const k in b) b[k] = Math.max(0, b[k] - b[k] * Math.min(1, dt / 0.3));
      this.env.length = 0; this.beat = null; this.cand = null;
      return b;
    }
    this.an.getByteFrequencyData(this.freq);
    this.an.getByteTimeDomainData(this.wave);
    const hz = this.ctx.sampleRate / this.an.fftSize;
    const now = performance.now() / 1000;
    this.env.push([now, this.onset(hz)]);
    while (this.env.length && this.env[0][0] < now - WINDOW) this.env.shift();
    if (now >= this.nextTempo) { this.nextTempo = now + 0.5; this.tempo(now); }
    const raw = {};
    for (const [k, [lo, hi]] of Object.entries(BANDS)) {
      const a = Math.max(1, Math.round(lo / hz)), z = Math.min(this.freq.length - 1, Math.round(hi / hz));
      let sum = 0;
      for (let i = a; i <= z; i++) sum += this.freq[i];
      raw[k] = Math.min(1, sum / Math.max(1, z - a + 1) / 200);
    }
    let sq = 0;
    for (const v of this.wave) sq += ((v - 128) / 128) ** 2;
    raw.level = Math.min(1, Math.sqrt(sq / this.wave.length) * 3);
    for (const k in b) {
      const up = raw[k] > b[k];
      b[k] += (raw[k] - b[k]) * Math.min(1, dt / (up ? 0.08 : 0.3));
    }
    return b;
  }
}

// The beat (BnB #3910 8204): onsets over the last WINDOW seconds, binned at 100 Hz, autocorrelated over 70-180 bpm with
// a soft pull toward 120 (so a song is not read at half or double its tempo), then the phase that puts most onsets on
// beats. A new tempo is taken once two readings in a row agree; a weak beat (speech, ambient) gives none.
const WINDOW = 8, RATE = 100;
Sound.prototype.tempo = function tempo(now) {
  const env = this.env;
  if (!env.length || now - env[0][0] < 4) { this.beat = null; return; }
  // The frames read on a steady 100 Hz grid, between neighbouring frames (summing them into bins instead left a
  // pattern of full and empty bins at the frame rate, which read as a beat in plain noise).
  const n = Math.round((now - env[0][0]) * RATE), e = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++) {
    const t = env[0][0] + i / RATE;
    while (j < env.length - 2 && env[j + 1][0] <= t) j++;
    const [t0, v0] = env[j], [t1, v1] = env[Math.min(j + 1, env.length - 1)];
    e[i] = t1 > t0 ? v0 + (v1 - v0) * Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : v0;
  }
  let mean = 0;
  for (const v of e) mean += v / n;
  // Signed about the mean for the correlation (noise then correlates to ~0 at every lag); only the rises for the phase.
  const z = new Float32Array(n);
  for (let i = 0; i < n; i++) { z[i] = e[i] - mean; e[i] = Math.max(0, z[i]); }
  const ac = (lag) => { let s = 0; for (let i = lag; i < n; i++) s += z[i] * z[i - lag]; return s / (n - lag); };
  const zero = ac(0);
  if (!(zero > 0)) { this.beat = null; return; }
  const lo = Math.floor((60 / 180) * RATE), hi = Math.ceil((60 / 70) * RATE);
  const score = [];
  let best = -1, bestS = -Infinity;
  for (let lag = lo - 1; lag <= hi + 1; lag++) {
    const bpm = (60 * RATE) / lag, prior = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
    score[lag] = ac(lag);
    if (lag >= lo && lag <= hi && score[lag] * prior > bestS) { bestS = score[lag] * prior; best = lag; }
  }
  const conf = score[best] / zero;
  if (conf < 0.12) { this.beat = null; this.cand = null; return; }
  // The peak between bins.
  const [a, c, d] = [score[best - 1], score[best], score[best + 1]];
  const shift = a - 2 * c + d < 0 ? (0.5 * (a - d)) / (a - 2 * c + d) : 0;
  const period = (best + Math.max(-0.5, Math.min(0.5, shift))) / RATE, bpm = 60 / period;
  // The phase: the offset from now whose comb over the window holds the most onset.
  const L = period * RATE;
  let off = 0, offS = -1;
  for (let o = 0; o < Math.ceil(L); o++) {
    let s = 0;
    for (let x = n - 1 - o; x >= 0; x -= L) s += e[Math.round(x)] || 0;
    if (s > offS) { offS = s; off = o; }
  }
  const last = env[0][0] + (n - 1 - off) / RATE;
  const same = (x, y) => Math.abs(x / y - 1) < 0.03;
  if (this.beat && same(bpm, this.beat.bpm)) this.beat = { bpm: 0.7 * this.beat.bpm + 0.3 * bpm, last, conf };
  else if (this.cand && same(bpm, this.cand)) this.beat = { bpm, last, conf };
  this.cand = bpm;
};

// How fast a clip plays now: the song's bpm over the clip's (taking the clip at x0.5/1/2, whichever is nearest), only
// inside 0.8-1.25 so a move is never visibly rushed or dragged, and nudged by at most 6% so its beats (beat0, then
// every beat) land on the song's. No music, no steady beat, or a clip with no bpm: as made.
export function beatRate(tempo, beat, clipT, now) {
  if (!tempo?.bpm || !beat?.bpm) return { rate: 1, locked: false };
  let cb = tempo.bpm, r = beat.bpm / cb;
  for (const m of [0.5, 2]) { const x = beat.bpm / (tempo.bpm * m); if (Math.abs(Math.log(x)) < Math.abs(Math.log(r))) { r = x; cb = tempo.bpm * m; } }
  if (r < 0.8 || r > 1.25) return { rate: 1, locked: false };
  const frac = (x) => x - Math.floor(x);
  const pc = frac((clipT - (tempo.beat0 || 0)) / (60 / cb)), pm = frac((now - beat.last) / (60 / beat.bpm));
  let e = pm - pc;
  if (e > 0.5) e -= 1; else if (e < -0.5) e += 1;
  return { rate: r * (1 + Math.max(-0.06, Math.min(0.06, 0.25 * e))), locked: true, err: e, bpm: cb };
}

/** The music player: a list of the owner's files, or one stream, on its own volume. */
export class Music {
  constructor(sound, onChange) {
    Object.assign(this, { sound, onChange, list: [], at: 0, url: '', name: '', volume: 0.6, error: '' });
    this.el = this.fresh(true);
  }

  fresh(tapped) {
    const el = new Audio();
    el.preload = 'auto';
    el.volume = this.volume ?? 0.6;
    el.addEventListener('ended', () => this.next());
    el.addEventListener('play', () => this.onChange?.());
    el.addEventListener('pause', () => this.onChange?.());
    el.dataset.tapped = tapped ? '1' : '';
    return el;
  }

  get playing() { return !!this.el.src && !this.el.paused; }

  setVolume(v) { this.volume = v; this.el.volume = v; }

  /** Files picked on this device: played from memory, never sent anywhere. */
  playFiles(files) {
    for (const f of this.list) URL.revokeObjectURL(f.url);
    this.list = [...files].filter((f) => f.type.startsWith('audio/') || /\.(mp3|ogg|m4a|wav|flac|aac|opus)$/i.test(f.name)).map((f) => ({ url: URL.createObjectURL(f), name: f.name }));
    this.at = 0;
    this.url = '';
    if (!this.list.length) { this.error = 'none of those is a sound file'; this.onChange?.(); return false; }
    return this.play(this.list[0].url, this.list[0].name, false);
  }

  /** A stream by its https address. One that does not allow other sites to read it (CORS) still plays, but the room
   * cannot hear it, so it does not react. */
  playUrl(url) {
    if (!/^https:\/\/\S+$/.test(url)) { this.error = 'an https:// address'; this.onChange?.(); return false; }
    this.list = [];
    this.url = url;
    return this.play(url, url.replace(/^https:\/\//, '').slice(0, 60), true);
  }

  play(src, name, remote) {
    this.error = '';
    this.name = name;
    if (!this.el.dataset.tapped) { this.el.pause(); this.el = this.fresh(true); }
    const el = this.el;
    el.crossOrigin = remote ? 'anonymous' : null;
    el.src = src;
    this.sound.hear(el);
    el.play().catch(() => {});
    if (remote) {
      el.addEventListener('error', () => {
        if (this.el !== el || this.url !== src) return;
        // No CORS: play it untapped (the graph would hear silence and mute it); the room stays as it is.
        this.el = this.fresh(false);
        this.el.src = src;
        this.el.play().catch((e) => { this.error = `could not play it: ${e.message}`; this.onChange?.(); });
        this.error = 'playing, but this stream does not let the room hear it';
        this.onChange?.();
      }, { once: true });
    }
    this.onChange?.();
    return true;
  }

  next() {
    if (!this.list.length) return;
    this.at = (this.at + 1) % this.list.length;
    this.play(this.list[this.at].url, this.list[this.at].name, false);
  }

  toggle() {
    if (!this.el.src) return false;
    if (this.el.paused) { this.sound.start(); this.el.play().catch(() => {}); } else this.el.pause();
    return true;
  }

  stop() { this.el.pause(); this.onChange?.(); }
}
