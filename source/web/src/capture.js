// Photos and videos from a camera in the scene (#4784 165-170): a view drawn into a canvas, kept on the server as a
// JPEG or a WebM (POST /api/captures), where the owner manages them and the agent lists, fetches and sends them.
// The camera toy in VR uses it (a quick press a photo, held a video), and so does the agent's ask for one.
import * as THREE from 'three';

const PHOTO = [1280, 960], CLIP = [640, 480], FPS = 15, MAX_CLIP = 60;

// For the owner: his own, and the agent's taken for him in his session (the owner, 2026-12-11: they show the detail
// body as he sees it), unless it was asked plain.
const mine = (meta) => (meta.by === 'owner' || meta.by === 'agent') && !meta.plain;

export class Shooter {
  // o: { renderer, scene, upload(blob, meta) -> Promise, note(kind, text) }
  constructor(o) {
    Object.assign(this, o);
    this.rec = null;
  }

  // The camera's view now, in a canvas (the scene drawn once more, outside the headset's own view).
  // own: the owner's own photo or video (his camera): it shows what he sees, a body in detail too. Anything the agent
  // takes (to send, to post) shows the plain body (the operator, 2026-12-06: detail is never public, never correspondence).
  draw(cam, [w, h], canvas = null, scene = this.scene, own = false) {
    this.prep?.(own);  // a private body's plain twin takes its pose first, or, his own, the detail body shows
    const rt = new THREE.WebGLRenderTarget(w, h); rt.texture.colorSpace = THREE.SRGBColorSpace;
    const xrOn = this.renderer.xr.enabled, was = this.renderer.getRenderTarget();
    const aspect = cam.aspect;
    // Every capture camera sees as far as the room's own view does (a far landmark in a full-scale set, #4784 383).
    const far = this.far?.() || 0;
    if (cam.isPerspectiveCamera && far > cam.far) { cam.far = far; cam.updateProjectionMatrix(); }
    if (cam.isPerspectiveCamera && Math.abs(cam.aspect - w / h) > 1e-3) { cam.aspect = w / h; cam.updateProjectionMatrix(); }
    cam.updateMatrixWorld(true);
    const px = new Uint8Array(w * h * 4);
    // A photo sees bodies whole: the wearer's own head too (layer 10), not the headless copy for their eyes (9).
    const mask = cam.layers.mask;
    cam.layers.enable(10); cam.layers.disable(9);
    // The headset's own furniture (the panel, the rays, the hand dots) is not in the picture.
    const hidden = [];
    scene.traverse((o) => { if (o.userData.ui && o.visible) hidden.push(o); });
    for (const o of hidden) o.visible = false;
    this.renderer.xr.enabled = false;
    // A camera at the wearer's own eyes (a photo of what he sees in VR) draws none of his own body, as his eyes see
    // it: his whole head, there for mirrors and other cameras, sat around the lens as a black blob (the owner, 2026-12-11).
    const undoHead = cam.userData.eye ? this.hideOwnHead?.() : null;
    try {
      this.renderer.setRenderTarget(rt);
      this.renderer.render(scene, cam);
      this.renderer.readRenderTargetPixels(rt, 0, 0, w, h, px);
    } finally {
      undoHead?.();
      this.renderer.setRenderTarget(was); this.renderer.xr.enabled = xrOn;
      for (const o of hidden) o.visible = true;
      cam.layers.mask = mask;
      this.after?.(own);
      if (cam.isPerspectiveCamera && cam.aspect !== aspect) { cam.aspect = aspect; cam.updateProjectionMatrix(); }
    }
    const c = canvas || Object.assign(document.createElement('canvas'), { width: w, height: h });
    const g = c.getContext('2d');
    const img = g.createImageData(w, h);
    // Rows come bottom first.
    for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
    g.putImageData(img, 0, 0);
    return { canvas: c, rt };
  }

  // A photo: kept on the server; returns { texture (for a print), meta }.
  async photo(cam, meta = {}, scene = undefined) {
    const { canvas, rt } = this.draw(cam, PHOTO, null, scene, mine(meta));
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.9));
    const kept = blob ? await this.upload(blob, meta).catch((e) => { this.note?.('capture_failed', e.message); return null; }) : null;
    return { texture: rt.texture, meta: kept };
  }

  get recording() { return !!this.rec; }

  // A video of what camFn() sees from now until stopClip (at most MAX_CLIP s, or `seconds`).
  startClip(camFn, meta = {}, seconds = MAX_CLIP) {
    if (this.rec || typeof MediaRecorder === 'undefined') return false;
    const canvas = Object.assign(document.createElement('canvas'), { width: CLIP[0], height: CLIP[1] });
    this.draw(camFn(), CLIP, canvas, undefined, mine(meta));
    const stream = canvas.captureStream(FPS);
    // With the sound: the room, the agent's voice and your mic, as heard (#4784: a clip came out silent).
    const audio = this.audio?.() || null;
    for (const t of audio?.stream.getAudioTracks() || []) stream.addTrack(t);
    const sound = !!audio?.live;
    const type = [...(sound ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus'] : []), 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t));
    const mr = new MediaRecorder(stream, type ? { mimeType: type, videoBitsPerSecond: 2_500_000, audioBitsPerSecond: 96_000 } : undefined);
    const parts = [];
    mr.ondataavailable = (e) => { if (e.data?.size) parts.push(e.data); };
    const rec = { mr, canvas, camFn, meta, own: mine(meta), sound, t0: performance.now(), next: 0, max: Math.min(MAX_CLIP, seconds) };
    rec.done = new Promise((res) => {
      mr.onstop = async () => {
        audio?.stop();
        const secs = (performance.now() - rec.t0) / 1000;
        const blob = new Blob(parts, { type: 'video/webm' });
        res(blob.size ? await this.upload(blob, { ...meta, seconds: secs.toFixed(1) }).catch((e) => { this.note?.('capture_failed', e.message); return null; }) : null);
      };
    });
    mr.start(1000);
    this.rec = rec;
    return true;
  }

  stopClip() {
    const r = this.rec;
    if (!r) return null;
    this.rec = null;
    if (r.mr.state !== 'inactive') r.mr.stop();
    return r.done;
  }

  // Each frame: while recording, the view is drawn FPS times a second; the length cap ends it.
  update() {
    const r = this.rec;
    if (!r) return;
    const now = performance.now();
    if ((now - r.t0) / 1000 >= r.max) { this.stopClip(); return; }
    if (now < r.next) return;
    r.next = now + 1000 / FPS;
    const { rt } = this.draw(r.camFn(), CLIP, r.canvas, undefined, r.own);
    rt.dispose();
  }
}
