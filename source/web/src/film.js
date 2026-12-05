// Films on a room's screens (set.json screens: [{node, aspect, label}], Bots & Borgs, #4784 69/70): the owner's own
// video file (played from memory, never uploaded) or an https stream, drawn on each screen node with its 0-1 UVs over
// the picture; the baked frame comes back when it stops. Its sound is heard by the room like Settings › Music.
import * as THREE from 'three';

export class Film {
  constructor(sound, onChange) {
    Object.assign(this, { sound, onChange, name: '', error: '', volume: 0.8, url: null, on: [], tex: null });
    this.el = document.createElement('video');
    this.el.playsInline = true;
    this.el.loop = true;
    this.el.preload = 'auto';
    this.el.volume = this.volume;
    this.el.addEventListener('play', () => this.onChange?.());
    this.el.addEventListener('pause', () => this.onChange?.());
  }

  get playing() { return !!this.el.src && !this.el.paused; }

  setVolume(v) { this.volume = v; this.el.volume = v; }

  playFile(file) {
    if (!file || !(file.type.startsWith('video/') || /\.(mp4|webm|mkv|mov|m4v|ogv)$/i.test(file.name))) { this.error = 'that is not a video file'; this.onChange?.(); return false; }
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = URL.createObjectURL(file);
    return this.play(this.url, file.name, false);
  }

  playUrl(url) {
    if (!/^https:\/\/\S+$/.test(url)) { this.error = 'an https:// address'; this.onChange?.(); return false; }
    return this.play(url, url.replace(/^https:\/\//, '').slice(0, 60), true);
  }

  play(src, name, remote) {
    this.error = ''; this.name = name;
    this.el.crossOrigin = remote ? 'anonymous' : null;
    this.el.src = src;
    if (!remote) this.sound.hear(this.el);  // a stream without CORS would be heard as silence and muted: not tapped
    this.el.play().catch((e) => { this.error = `could not play it: ${e.message}`; this.onChange?.(); });
    if (!this.tex) { this.tex = new THREE.VideoTexture(this.el); this.tex.colorSpace = THREE.SRGBColorSpace; }
    this.onChange?.();
    return true;
  }

  toggle() {
    if (!this.el.src) return false;
    if (this.el.paused) { this.sound.start(); this.el.play().catch(() => {}); } else this.el.pause();
    return true;
  }

  stop() {
    this.el.pause();
    this.el.removeAttribute('src'); this.el.load();
    this.name = '';
    this.onChange?.();
  }

  /** Draws the film on these screen nodes (or puts their baked picture back when there is no film or no screen). */
  show(set) {
    const want = this.el.src && set?.doc?.screens?.length ? set.doc.screens.flatMap((s) => set.nodesNamed(s.node)) : [];
    const meshes = new Set();
    for (const n of want) n.traverse((m) => { if (m.isMesh) meshes.add(m); });
    for (const x of this.on) if (!meshes.has(x.m)) x.m.material = x.was;
    this.on = this.on.filter((x) => meshes.has(x.m));
    for (const m of meshes) {
      if (this.on.some((x) => x.m === m)) continue;
      this.on.push({ m, was: m.material });
      m.material = new THREE.MeshBasicMaterial({ map: this.tex, toneMapped: false });
    }
    return this.on.length;
  }
}
