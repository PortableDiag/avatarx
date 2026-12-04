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

  /** Every frame: the bands, smoothed. */
  step(dt) {
    const b = this.bands;
    if (!this.an || !this.listen || this.listen.paused) {
      for (const k in b) b[k] = Math.max(0, b[k] - b[k] * Math.min(1, dt / 0.3));
      return b;
    }
    this.an.getByteFrequencyData(this.freq);
    this.an.getByteTimeDomainData(this.wave);
    const hz = this.ctx.sampleRate / this.an.fftSize;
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
