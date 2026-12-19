// Binoculars that work, in his hand in VR (#3910 9293: "a nice set of range finders for the user that zoom and
// everything, futuristic").
// A store prop with optics: the store's `optics: {eye_node, ray_node, zoom: [4, 8, 16], range_m}` when the page has
// it, else a model with a node named `eye` and one named `objective` or `laser` (+Z of each the way it looks).
// Brought to his eyes (the eye node by his head, looking his way) the view is through them: a round picture of what
// they point at, magnified, drawn before his eyes with the rest dark, a reticle on it, and the distance to what the
// middle is on, the zoom, the bearing and the slope. The trigger steps the zoom. Taken down, it is his own view again.
// A long gun is one too (#4784 799, the owner: "the sniper rifle scope actually works kinda like the rangefinder does
// when you bring it up and same with the AK and any other scoped weapon"): its sight brought to his eye, the view is
// down its barrel, magnified, with the range. Its trigger still fires; the stick of the hand that holds it steps the
// zoom (h.gun(x) says which guns, h.stickY(grip) reads the stick).
import * as THREE from 'three';

const HALF = 33 * Math.PI / 180;   // the picture's half angle before his eyes
// The picture 640 px a side (#4784 875, the owner: "it's very laggy with the AKM and the scope": 1024 px, drawn every
// other frame, took his headset from 20 fps to 8-13).
const DIST = 1.5, PX = 640, HUD = 768;
const ON = 0.22, OFF = 0.3;        // the eye node from his head, metres: up at, down at
const GUN_ON = 0.16, GUN_OFF = 0.24; // his eye from the line of a gun's sight: up at, down at
const num = (v, d) => (Number.isFinite(+v) ? +v : d);

export class Optics {
  // h: { renderer, scene, hands, head() -> the camera his eyes are (its matrixWorld), around() -> the room's group (the
  //      range ray), targets() -> bodies a range reads too, as rods [{a: feet, b: crown (world), r, name}], uiShown() -> what is not in a lens's picture,
  //      viewFar(), block(name) -> the store's optics block or null, note(text), buzz(hand index), rayOf(hand) }
  constructor(h) { this.h = h; this.live = new Map(); this.frame = 0; this.count = { raised: 0, zooms: 0 }; }

  // The held thing x ({node, prop}) has optics: its record, made once. Null when it has none.
  of(x) {
    if (!x?.node || !x.prop) return null;
    if (this.live.has(x.node)) return this.live.get(x.node);
    const b = this.h.block?.(x.prop) || null;
    const named = (n) => (n ? x.node.getObjectByName(n) : null);
    const eye = named(b?.eye_node) || named('eye'), ray = named(b?.ray_node) || named('laser') || named('objective');
    if (!eye || !(b || ray)) {
      const g = this.h.gun?.(x) || null;
      if (!g) { this.live.set(x.node, null); return null; }
      const zs = (Array.isArray(g.zoom) ? g.zoom : [4, 8]).map((z) => +z).filter((z) => z >= 1 && z <= 64);
      const og = { node: x.node, name: x.prop, eye: g.eye, ray: g.eye, gun: g, zooms: zs.length ? zs : [4, 8], zi: 0, range_m: THREE.MathUtils.clamp(num(g.range_m, 600), 10, 20000),
        up: false, range: null, on: '', q: null, hudAt: 0, drawn: '', stepped: false };
      this.live.set(x.node, og);
      return og;
    }
    const zooms = (Array.isArray(b?.zoom) ? b.zoom : [4, 8, 16]).map((z) => +z).filter((z) => z >= 1 && z <= 64).slice(0, 8);
    const o = { node: x.node, name: x.prop, eye, ray: ray || eye, zooms: zooms.length ? zooms : [4, 8, 16], zi: 0, range_m: THREE.MathUtils.clamp(num(b?.range_m, 2000), 10, 20000),
      up: false, range: null, on: '', q: null, hudAt: 0, drawn: '' };
    this.live.set(x.node, o);
    return o;
  }

  // What is drawn before his eyes: the dark, the round picture, the reticle and the words. Made when first raised.
  view() {
    if (this.v) return this.v;
    const rt = new THREE.WebGLRenderTarget(PX, PX, { samples: 0 }); rt.texture.colorSpace = THREE.SRGBColorSpace;
    const flat = (m) => Object.assign(m, { depthTest: false, depthWrite: false, fog: false, toneMapped: false });
    const r = DIST * Math.tan(HALF), g = new THREE.Group();
    const dark = new THREE.Mesh(new THREE.RingGeometry(r * 0.995, 40, 64), flat(new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.DoubleSide, transparent: true })));   // with the see-through things, to be drawn after the menu and the watch
    const pic = new THREE.Mesh(new THREE.CircleGeometry(r, 64), flat(new THREE.MeshBasicMaterial({ map: rt.texture, transparent: true })));
    const c = document.createElement('canvas'); c.width = HUD; c.height = HUD;
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const hud = new THREE.Mesh(new THREE.PlaneGeometry(r * 2, r * 2), flat(new THREE.MeshBasicMaterial({ map: tex, transparent: true })));
    dark.renderOrder = 10000; pic.renderOrder = 10001; hud.renderOrder = 10002;
    g.add(dark, pic, hud);
    g.traverse((o) => { o.userData.ui = true; o.userData.lensView = true; o.frustumCulled = false; o.raycast = () => {}; });
    g.matrixAutoUpdate = false; g.visible = false;
    this.h.scene.add(g);
    const cam = new THREE.PerspectiveCamera(10, 1, 0.1, 5000);
    this.v = { g, rt, cam, canvas: c, tex, ctx: c.getContext('2d') };
    return this.v;
  }

  // The trigger with it in hand: the next zoom. True: it has optics.
  use(x, on, hand) {
    const o = this.of(x);
    if (!o || o.gun) return false;   // a gun's trigger fires it
    if (!on) return true;
    o.zi = (o.zi + 1) % o.zooms.length; o.drawn = ''; this.count.zooms++;
    this.h.buzz?.(hand);
    this.h.note?.(`${o.name}: ${o.zooms[o.zi]}x`);
    return true;
  }

  // How it sits in his hand: looking along his pointing ray, the eyepieces to him, upright.
  inHand(obj, i) {
    if (!obj.getObjectByName('eye') || !(obj.getObjectByName('objective') || obj.getObjectByName('laser'))) return false;
    // A quarter turn from the pointing ray (#4784 811, the owner: "have the rangefinder sit at 90 degrees in your hand,
    // because right now it's really hard to put it up to your face"): it looked along the ray like a pistol, so it
    // came to his eyes only with the controller held out in front of his face, pointing ahead. Now it is held as
    // binoculars are: the hand raised beside his face, fingers up (the ray pointing up), and it looks out past the
    // little-finger side of the fist, its eyepieces back to him and its top to the ray's way.
    // Its own frame: +Z the way it looks, +Y its top. In the ray's: looking along -Y, its top along -Z.
    obj.userData.rayR = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -1, 0)));
    obj.userData.aimRay = this.h.rayOf?.(i) || null;
    return true;
  }

  range(o, from, dir) {
    const ray = new THREE.Raycaster(from, dir, 0.3, o.range_m);
    const seen = (q) => { for (let p = q; p; p = p.parent) if (!p.visible || p.userData?.ui || p.userData?.sky || /^sky(box|dome)?(_|$)/i.test(p.name || '')) return false; return true; };
    // The room by its ray index (the set's cast: only the parts near the line), not every surface of it.
    let best = null;
    if (this.h.cast) { const c = this.h.cast(from, dir, o.range_m); if (c) best = { m: c.point.distanceTo(from), on: c.name || '' }; }
    else {
      const root = this.h.around?.();
      const hit = root ? ray.intersectObject(root, true).find((q) => seen(q.object) && !inside(q.object, o.node)) : null;
      best = hit ? { m: hit.distance, on: hit.object.name || hit.object.parent?.name || '' } : null;
    }
    // Bodies (the agent, enemies) as an upright rod each, feet to crown: a cast at a skinned mesh poses every vertex.
    const near = new THREE.Vector3(), on = new THREE.Vector3();
    for (const t of this.h.targets?.() || []) {
      if (ray.ray.distanceSqToSegment(t.a, t.b, near, on) > t.r * t.r) continue;
      const m = near.distanceTo(from) - t.r * 0.5;
      if (m < 0.3 || m > o.range_m) continue;
      if (!best || m < best.m) best = { m, on: t.name };
    }
    return best;
  }

  step(dt) {
    this.frame++;
    const head = this.h.head?.();
    let shown = null;
    const held = new Map([...this.h.hands.held.values()].map((x) => [x.node, x]));
    // Parked in the air too (#4784 852, the owner: hover the rangefinder somewhere and walk up and put his face to it,
    // hands free): a parked thing with optics is looked through as one held.
    for (const f of this.h.hands.flying || []) if (f.parked && f.prop && !held.has(f.node)) held.set(f.node, { node: f.node, prop: f.prop, parked: true });
    const gripOf = new Map([...this.h.hands.held.entries()].map(([grip, x]) => [x.node, grip]));
    for (const [node, o] of this.live) { if (!held.has(node)) { if (o?.up) o.up = false; if (!node.parent) this.live.delete(node); } }
    if (head && this.h.renderer.xr.isPresenting) {
      const hp = new THREE.Vector3().setFromMatrixPosition(head.matrixWorld), he = head.matrixWorld.elements, look = new THREE.Vector3(-he[8], -he[9], -he[10]).normalize();
      for (const x of held.values()) {
        const o = this.of(x);
        if (!o) continue;
        o.eye.updateWorldMatrix(true, false);
        const ee = o.eye.matrixWorld.elements, at = new THREE.Vector3(ee[12], ee[13], ee[14]), aim = o.gun ? o.gun.dir() : new THREE.Vector3(ee[8], ee[9], ee[10]).normalize();
        // A gun's sight sits a hand or two before the eye, on its barrel's line: a little further off than a pair
        // of binoculars pressed to the face, and looking closer to where he looks (a gun held at the chest is not up).
        const d = at.distanceTo(hp), ok = aim.dot(look) > 0.7;
        let up = o.up ? d < OFF && aim.dot(look) > 0.5 : d < ON && ok;
        if (o.gun) {
          // A natural shooting pose, not the scope pushed into his face (#4784 805/807, the owner: "I shouldn't have
          // to pull it all the way up ... it should be like a natural shooting pose"): his eye near the line of the
          // sight (the line through it along the barrel), the sight anywhere from at his eye to an arm ahead of it,
          // the barrel looking about where he looks.
          const to = at.clone().sub(hp), along = to.dot(aim), off = to.addScaledVector(aim, -along).length(), same = aim.dot(look);
          up = o.up ? off < GUN_OFF && along > -0.15 && along < 0.9 && same > 0.6 : off < GUN_ON && along > -0.08 && along < 0.75 && same > 0.8;
        }
        // Its zoom, by the stick of the hand that holds it: pushed up the next one in, pulled down the next one out.
        if (o.gun && up) {
          const y = this.h.stickY?.(gripOf.get(x.node)) || 0;
          if (Math.abs(y) > 0.7 && !o.stepped) {
            const zi = THREE.MathUtils.clamp(o.zi + (y < 0 ? 1 : -1), 0, o.zooms.length - 1);
            if (zi !== o.zi) { o.zi = zi; o.drawn = ''; this.count.zooms++; this.h.note?.(`${o.name}: ${o.zooms[o.zi]}x`); }
            o.stepped = true;
          } else if (Math.abs(y) < 0.3) o.stepped = false;
        }
        if (up && !o.up) { this.count.raised++; o.q = null; this.h.note?.(`${o.name}: to his eyes, ${o.zooms[o.zi]}x`); }
        if (!up && o.up) this.h.note?.(`${o.name}: down`);
        o.up = up;
        if (up && !shown) shown = o;
      }
    }
    const v = this.v;
    if (!shown) { if (v) v.g.visible = false; this.shown = null; return; }
    const o = shown, w = this.view(), zoom = o.zooms[o.zi];
    this.shown = o;
    // Before his eyes, this frame's head.
    w.g.matrix.copy(head.matrixWorld).multiply(new THREE.Matrix4().makeTranslation(0, 0, -DIST));
    w.g.matrixWorld.copy(w.g.matrix); w.g.matrixWorldNeedsUpdate = false;
    for (const c of w.g.children) c.matrixWorld.multiplyMatrices(w.g.matrixWorld, c.matrix);
    // The lens: where the thing's ray node is, the way it looks (+Z), steadied the more the higher the zoom (a hand's
    // tremble at 16x is the whole picture).
    o.ray.updateWorldMatrix(true, false);
    // (A gun: from its muzzle, down its barrel, upright as the gun is held.)
    const gdir = o.gun ? o.gun.dir() : null;
    const from = o.gun ? o.gun.from() : new THREE.Vector3().setFromMatrixPosition(o.ray.matrixWorld);
    const want = o.gun
      ? new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(from, from.clone().add(gdir), Math.abs(gdir.y) > 0.98 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0)))
      : new THREE.Quaternion().setFromRotationMatrix(o.ray.matrixWorld).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI));
    o.q = o.q ? o.q.slerp(want, 1 - Math.exp(-dt * 40 / Math.sqrt(zoom))) : want.clone();
    const cam = w.cam;
    cam.position.copy(from); cam.quaternion.copy(o.q);
    cam.fov = 2 * Math.atan(Math.tan(HALF) / zoom) * 180 / Math.PI; cam.far = Math.max(this.h.viewFar?.() || 5000, 100); cam.near = 0.2;
    cam.updateProjectionMatrix(); cam.updateMatrixWorld(true);
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(o.q);
    // The range, ten times a second.
    const now = performance.now();
    if (now >= o.hudAt) {
      o.hudAt = now + 250;
      const r = this.range(o, from, dir);
      o.range = r ? r.m : null; o.on = r ? r.on : '';
      this.hint = o.gun ? 'STICK: ZOOM' : 'TRIGGER: ZOOM';
      this.drawHud(o, zoom, dir);
    }
    // The picture, every other frame (the scene drawn once more through a narrow lens: most of it is culled).
    // Every third frame when the headset is slow (under 30 fps), else every other.
    this.slow = (this.slow ?? 0) * 0.9 + (this.h.dt?.() > 0.034 ? 0.1 : 0);
    if (this.frame % (this.slow > 0.5 ? 3 : 2) === 0 || !w.drawnOnce) {
      w.drawnOnce = true;
      const r = this.h.renderer, xrOn = r.xr.enabled, was = r.getRenderTarget(), ui = this.h.uiShown?.() || [];
      const hid = ui.filter((q) => q.visible); for (const q of hid) q.visible = false;
      const nodeWas = o.node.visible; o.node.visible = false; w.g.visible = false;
      cam.layers.mask = head.layers?.mask ?? cam.layers.mask;
      r.xr.enabled = false;
      try { r.setRenderTarget(w.rt); r.render(this.h.scene, cam); } finally { r.setRenderTarget(was); r.xr.enabled = xrOn; o.node.visible = nodeWas; for (const q of hid) q.visible = true; }
    }
    w.g.visible = true;
  }

  drawHud(o, zoom, dir) {
    const w = this.view(), g = w.ctx, S = HUD, c = S / 2;
    const bearing = (Math.atan2(dir.x, -dir.z) * 180 / Math.PI + 360) % 360, slope = Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1)) * 180 / Math.PI;
    const range = o.range == null ? '----' : o.range < 100 ? o.range.toFixed(1) : Math.round(o.range).toString();
    const sl = Math.round(slope) || 0;
    const stamp = `${zoom}|${range}|${Math.round(bearing)}|${sl}|${this.hint || ''}`;
    if (stamp === o.drawn) return;
    o.drawn = stamp;
    g.clearRect(0, 0, S, S);
    const cy = '#3df2ff', red = '#ff4a5a';
    g.strokeStyle = cy; g.fillStyle = cy; g.lineWidth = 2; g.globalAlpha = 0.9;
    // the reticle: a ring, four ticks, a dot
    g.beginPath(); g.arc(c, c, 34, 0, Math.PI * 2); g.stroke();
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { g.beginPath(); g.moveTo(c + dx * 46, c + dy * 46); g.lineTo(c + dx * 120, c + dy * 120); g.stroke(); }
    g.fillStyle = red; g.beginPath(); g.arc(c, c, 3, 0, Math.PI * 2); g.fill();
    // the rim and its ticks
    g.strokeStyle = cy; g.globalAlpha = 0.5; g.lineWidth = 3; g.beginPath(); g.arc(c, c, c - 6, 0, Math.PI * 2); g.stroke();
    for (let a = 0; a < 360; a += 10) { const r0 = c - 6, r1 = c - (a % 30 ? 18 : 30), t = a * Math.PI / 180; g.beginPath(); g.moveTo(c + Math.sin(t) * r0, c - Math.cos(t) * r0); g.lineTo(c + Math.sin(t) * r1, c - Math.cos(t) * r1); g.stroke(); }
    g.globalAlpha = 1; g.textAlign = 'center'; g.textBaseline = 'middle';
    const box = (x, y, wd, ht) => { g.fillStyle = 'rgba(4,14,20,0.55)'; g.beginPath(); g.roundRect(x - wd / 2, y - ht / 2, wd, ht, 8); g.fill(); };
    // the range, under the reticle
    box(c, c + 190, 250, 76);
    g.fillStyle = o.range == null ? '#8aa0a8' : red; g.font = '600 54px ui-monospace, monospace'; g.fillText(`${range} m`, c, c + 192);
    g.fillStyle = cy; g.font = '500 20px ui-monospace, monospace'; g.fillText('RANGE', c, c + 142);
    // the zoom, the bearing, the slope
    box(c, c - 210, 130, 50); g.fillStyle = cy; g.font = '600 34px ui-monospace, monospace'; g.fillText(`${zoom}x`, c, c - 208);
    box(c - 215, c, 130, 46); g.fillStyle = cy; g.font = '500 28px ui-monospace, monospace'; g.fillText(`${String(Math.round(bearing) % 360).padStart(3, '0')}°`, c - 215, c + 2);
    box(c + 215, c, 130, 46); g.fillStyle = cy; g.fillText(`${sl > 0 ? '+' : ''}${sl}°`, c + 215, c + 2);
    g.font = '500 18px ui-monospace, monospace'; g.fillStyle = 'rgba(61,242,255,0.7)'; g.fillText(this.hint || 'TRIGGER: ZOOM', c, c + 250);
    w.tex.needsUpdate = true;
  }

  clear() { for (const o of this.live.values()) if (o) o.up = false; if (this.v) this.v.g.visible = false; this.shown = null; }

  snapshot() {
    const o = this.shown;
    return { ...this.count, has: [...this.live.values()].filter(Boolean).map((q) => q.name), up: !!o, zoom: o ? o.zooms[o.zi] : null, zooms: o?.zooms || null, range: o?.range == null ? null : +o.range.toFixed(1), on: o?.on || '',
gun: !!o?.gun,
      fov: o && this.v ? +this.v.cam.fov.toFixed(2) : null, shown: !!this.v?.g.visible };
  }
}
function inside(o, root) { for (let x = o; x; x = x.parent) if (x === root) return true; return false; }
