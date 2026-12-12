// VR, through the browser's standard WebXR: the avatar stands on your floor at full size and looks
// at you. Talk is the way in, since a headset has no keyboard; a panel beside it shows the chat
// and has the buttons. Left stick walks, right stick turns, trigger presses.
import * as THREE from 'three';

const PANEL_W = 0.9, PANEL_H = 0.75, PX = 720, PY = 600, PANEL_REACH = 1.6;
const WPANEL_W = 0.24, WPX = 560, WPY = 720;  // the watch's HUD: a bar, 4 rows of 2, and a pager
const PPANEL_W = 0.34, PPX = 900, PPY = 1000;  // what the watch projects over itself: the notifications

// The floor a pointing ray finds within 15 m, or null: a surface facing up (a ramp or a rounded tread up to 60°), or
// the tread behind a stair's riser where the ray meets the riser. Within 4 m of the height you stand at (`feet`), with
// room above it for a person when it is not the floor you are on.
export function floorAt(room, ray, feet = 0) {
  const first = ray.intersectObject(room, true)[0];
  if (!first || first.distance >= 15 || !first.face) return null;
  const up = (h) => h.face.normal.clone().transformDirection(h.object.matrixWorld).y;
  let hit = up(first) > 0.5 ? first : null;
  if (!hit && Math.abs(up(first)) < 0.35) {
    // A riser: the tread is just past it and a little higher.
    const flat = ray.ray.direction.clone().setY(0);
    if (flat.lengthSq() > 1e-6) {
      const over = first.point.clone().addScaledVector(flat.normalize(), 0.06);
      const t = new THREE.Raycaster(over.clone().setY(first.point.y + 0.6), new THREE.Vector3(0, -1, 0), 0, 0.7).intersectObject(room, true)[0];
      if (t?.face && up(t) > 0.5) hit = t;
    }
  }
  if (!hit || Math.abs(hit.point.y - feet) > 4) return null;
  if (Math.abs(hit.point.y - feet) < 0.3) return hit;  // the floor you are on: as before
  const head = new THREE.Raycaster(hit.point.clone().setY(hit.point.y + 0.05), new THREE.Vector3(0, 1, 0), 0, 1.6).intersectObject(room, true)[0];
  return head ? null : hit;
}

export class VR {
  constructor({ renderer, scene, camera, onEnter, onExit, actions, lines, walk, doorstep, body, onPat, onWave, around, mayTurn, onPoint, onGrab, onRelease, onUse, onNote, onButton }) {
    Object.assign(this, { renderer, scene, camera, onEnter, onExit, actions, lines, walk, doorstep, body, onPat, onWave, around, mayTurn, onPoint, onGrab, onRelease, onUse, onNote, onButton });
    this.lastHand = 1;
    this.away = 0; this.turning = false;
    this.hands = [0, 1].map(() => ({ track: [], side: 0, turns: [], patted: 0 }));
    this.quiet = 0;
    this.rig = new THREE.Group();
    this.world = new THREE.Group();
    this.world.visible = false;
    // Everything but the avatar: turning this is the avatar turning to you, and its own space (reach, hair, props,
    // clips) never moves.
    this.pivot = new THREE.Group();
    this.pivot.add(this.rig, this.world);
    scene.add(this.pivot);
    this.frames = 0;
    this.turned = false;
    this.hover = null;
    this.buttons = [];
    this.lastDrawn = '';
    this.buildRoom();
    this.buildPanel();
    this.buildControllers();
    renderer.xr.addEventListener('sessionstart', () => this.started());
    renderer.xr.addEventListener('sessionend', () => this.ended());
  }

  static async supported(mode = 'immersive-vr') {
    try { return !!navigator.xr && await navigator.xr.isSessionSupported(mode); } catch { return false; }
  }

  // Under a plain background: a floor of the background's own colour that fades into it at the edge, so you stand
  // somewhere that belongs to the sky (a grid read as a workshop floor under the nebula, 2026-12-03).
  buildRoom() {
    this.floorTex = new THREE.CanvasTexture(document.createElement('canvas'));
    const floor = new THREE.Mesh(new THREE.CircleGeometry(6, 64), new THREE.MeshBasicMaterial({ map: this.floorTex, transparent: true, depthWrite: false }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.01;
    this.room = new THREE.Group();  // hidden in a set, which brings its own floor
    this.room.add(floor);
    this.world.add(this.room);
    this.floorFor('nebula');
  }

  floorFor(name) {
    const look = { nebula: ['#1a2348', 0.9, true], dusk: ['#3b2650', 0.9, false], studio: ['#b4bccb', 1, false], black: ['#16181d', 0.95, false] }[name] || ['#141a2a', 0.85, false];
    if (this.floorLook === look) return;
    this.floorLook = look;
    const [color, alpha, stars] = look;
    const c = this.floorTex.image; c.width = c.height = 512;
    const g = c.getContext('2d'), r = g.createRadialGradient(256, 256, 0, 256, 256, 256);
    r.addColorStop(0, color); r.addColorStop(0.55, color); r.addColorStop(1, `${color}00`);  // fades in its own colour, not through black
    g.clearRect(0, 0, 512, 512); g.globalAlpha = alpha; g.fillStyle = r; g.fillRect(0, 0, 512, 512);
    if (stars) {
      // A few faint points in the floor, as if the platform were glass over the same space.
      g.globalAlpha = 1;
      for (let i = 0; i < 260; i++) {
        const a = Math.random() * Math.PI * 2, d = Math.sqrt(Math.random()) * 230, x = 256 + Math.cos(a) * d, y = 256 + Math.sin(a) * d;
        g.fillStyle = `rgba(200,215,255,${(0.15 + Math.random() * 0.45) * (1 - d / 256)})`;
        g.fillRect(x, y, Math.random() < 0.15 ? 2 : 1, Math.random() < 0.15 ? 2 : 1);
      }
    }
    this.floorTex.colorSpace = THREE.SRGBColorSpace;
    this.floorTex.needsUpdate = true;
  }

  buildPanel() {
    const c = document.createElement('canvas');
    c.width = PX; c.height = PY;
    this.ctx = c.getContext('2d');
    this.tex = new THREE.CanvasTexture(c);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.panel = new THREE.Mesh(new THREE.PlaneGeometry(PANEL_W, PANEL_H), new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, side: THREE.DoubleSide }));
    this.panel.userData.ui = true;
    this.panel.position.set(0.95, 1.3, 0.55);
    this.panel.lookAt(0, 1.3, 1.5);
    // The handle (#4784 328): a bar under the menu to take it by, lit when a hand or a ray is on the menu.
    const bar = new THREE.Mesh(new THREE.CapsuleGeometry(0.018, 0.28, 4, 12).rotateZ(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x64748b }));
    bar.position.set(0, -PANEL_H / 2 - 0.045, 0.005);
    bar.userData.ui = true;
    this.panel.add(bar);
    this.handle = bar;
    this.world.add(this.panel);
    // The watch's HUD (the owner, 2026-12-06): a panel of its own, apart from the room's menu, pinned over the watch.
    const wc = document.createElement('canvas');
    wc.width = WPX; wc.height = WPY;
    this.wctx = wc.getContext('2d');
    this.wtex = new THREE.CanvasTexture(wc);
    this.wtex.colorSpace = THREE.SRGBColorSpace;
    this.wpanel = new THREE.Mesh(new THREE.PlaneGeometry(WPANEL_W, WPANEL_W * WPY / WPX), new THREE.MeshBasicMaterial({ map: this.wtex, transparent: true, side: THREE.DoubleSide }));
    this.wpanel.userData.ui = true;
    this.wpanel.visible = false;
    this.wpanel.renderOrder = 5;
    this.world.add(this.wpanel);
    this.wristMenu = null; this.wristAnchor = null; this.wbuttons = []; this.wDrawn = ''; this.wPage = 0; this.wristNav = null;
    // The projection (the owner, 2026-12-07): a bigger screen the watch throws up over itself, a table to read and
    // press (the notifications); text sized to read at arm's length.
    const pc = document.createElement('canvas');
    pc.width = PPX; pc.height = PPY;
    this.pctx = pc.getContext('2d');
    this.ptex = new THREE.CanvasTexture(pc);
    this.ptex.colorSpace = THREE.SRGBColorSpace;
    this.ppanel = new THREE.Mesh(new THREE.PlaneGeometry(PPANEL_W, PPANEL_W * PPY / PPX), new THREE.MeshBasicMaterial({ map: this.ptex, transparent: true, side: THREE.DoubleSide }));
    this.ppanel.userData.ui = true; this.ppanel.visible = false; this.ppanel.renderOrder = 6;
    this.world.add(this.ppanel);
    this.projection = null; this.pbuttons = []; this.pDrawn = '';
    // The floating panel can be put away (the owner, 2026-12-07): the watch has the same menu and brings it back.
    this.panelHidden = localStorage.getItem('avatarx.panelHidden') === '1';
  }
  setPanelShown(on) {
    this.panelHidden = !on;
    try { localStorage.setItem('avatarx.panelHidden', on ? '0' : '1'); } catch { /* private mode */ }
    if (on) { this.panelForce = true; this.panelGo = null; }
    this.panelHeld = false; this.lastDrawn = ''; this.wDrawn = '';
  }

  buildControllers() {
    this.controllers = [0, 1].map((i) => {
      const con = this.renderer.xr.getController(i);
      // Which hand this slot is, as the headset says (slots are in the order the controllers woke, not left then right).
      for (const o of [con, this.renderer.xr.getControllerGrip(i)]) { o.addEventListener('connected', (e) => { o.userData.hand = e.data?.handedness || ''; }); o.addEventListener('disconnected', () => { o.userData.hand = ''; }); }
      const ray = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]), new THREE.LineBasicMaterial({ color: 0x22d3ee }));
      ray.scale.z = 3;
      ray.userData.ui = true;  // headset furniture: not in a photo (capture.js)
      con.add(ray);
      con.userData.ray = ray;
      // The trigger: a toy held in that hand uses it (unless the ray is on the panel); else press or point.
      con.addEventListener('selectstart', () => { this.lastHand = i; if (!this.hit(con) && this.onUse?.(i, this.gripOf(i), true)) { con.userData.using = true; return; } this.press(con); });
      con.addEventListener('selectend', () => { if (con.userData.using) { con.userData.using = false; this.onUse?.(i, this.gripOf(i), false); } });
      // The grip button: take a thing (onGrab), let go of it (onRelease).
      // On the menu, the grip takes the menu itself: it moves with your hand until you let go (#4784 313).
      con.addEventListener('squeezestart', () => {
        if (!this.panelHeld && this.onPanel(con, i)) { this.panelHeld = { con, home: this.panel.parent }; this.panelGo = null; con.attach(this.panel); this.buzz(i, 0.3, 30); return; }
        this.onGrab?.(i, this.gripOf(i), this.rayFrom(con));
      });
      con.addEventListener('squeezeend', () => {
        if (this.panelHeld?.con === con) { this.panelHeld.home.attach(this.panel); this.panelHeld = null; this.panelMoved = true; this.keepPanelDist(); return; }
        this.onRelease?.(i, this.gripOf(i));
      });
      this.rig.add(con);
      const grip = this.renderer.xr.getControllerGrip(i);
      // A plain marker: the browser's own controller models come from a CDN the page's policy refuses.
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.018, 12, 12), new THREE.MeshStandardMaterial({ color: 0xa78bfa }));
      dot.userData.ui = true;
      grip.add(dot);
      this.rig.add(grip);
      return con;
    });
    this.raycaster = new THREE.Raycaster();
  }

  // mode 'ar': the same, with your own room seen through the headset (or a phone's camera) and no floor of ours.
  async enter(mode = 'vr') {
    this.mode = mode;
    const session = await navigator.xr.requestSession(mode === 'ar' ? 'immersive-ar' : 'immersive-vr', { optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'] });
    this.renderer.xr.setReferenceSpaceType('local-floor');
    // three draws into a projection layer wherever the browser offers one, without asking for the session's
    // 'layers' feature. On a PC headset through Brave (2026-12-03) such a session never got one frame (the
    // headset called the page not responding), while the older XRWebGLLayer drew at once (/vr-check: 0 frames
    // against 702). So the page always takes XRWebGLLayer: three looks for createProjectionLayer only here.
    const B = typeof XRWebGLBinding !== 'undefined' ? XRWebGLBinding.prototype : null;
    const had = B && Object.getOwnPropertyDescriptor(B, 'createProjectionLayer');
    if (had) delete B.createProjectionLayer;
    try {
      await this.renderer.xr.setSession(session);
    } finally {
      if (had) Object.defineProperty(B, 'createProjectionLayer', had);
    }
  }

  exit() { this.renderer.xr.getSession()?.end(); }

  started() {
    this.face(0);
    this.savedBackground = this.scene.background;
    this.ar = this.mode === 'ar';
    // The floor is the page's to show or hide (a set brings its own); AR only hides it for the session.
    this.roomShown = this.room.visible;
    if (this.ar) { this.room.visible = false; this.scene.background = null; }
    this.home();
    this.rig.add(this.camera);
    this.world.visible = true;
    this.camera.clearViewOffset();
    this.frames = 0;
    this.lastDrawn = '';
    this.onEnter?.();
  }

  ended() {
    this.face(0);
    this.world.visible = false;
    if (this.ar) { this.scene.background = this.savedBackground; this.room.visible = this.roomShown; this.ar = false; }
    this.scene.add(this.camera);
    this.rig.position.set(0, 0, 0);
    this.onExit?.();
  }

  press(con) {
    // One press, one action: a trigger can report selectstart twice in a row.
    const now = performance.now();
    if (now - (this.lastPress || 0) < 350) return;
    this.lastPress = now;
    const b = this.hit(con);
    if (b) { const wrist = this.wbuttons.includes(b) || this.pbuttons.includes(b); if (wrist) this.onWristPress?.(b.label); this.onSurface?.(wrist ? 'wrist' : 'panel'); b.fn(); this.lastDrawn = ''; return; }
    // Move armed (the panel's Move): the trigger on a floor takes you there (#4784 233).
    if (this.moving) { this.moving = false; this.lastDrawn = ''; if (this.goTo(this.raycaster)) return; }
    // Not on the panel: the trigger points at whatever the ray meets in the room.
    this.onPoint?.(this.raycaster);
  }

  // Takes you (the headset) to the floor the ray meets, if it meets one within 15 m; false if not. You stand at that
  // floor's height: a stair's tread, a landing, a storey up or down (#4784 508), never more than 4 m from where you
  // are, and only where a person fits (1.6 m clear above it).
  goTo(ray) {
    const room = this.around?.();
    if (!room) return false;
    const feet = this.rig.getWorldPosition(new THREE.Vector3()).y;
    const hit = floorAt(room, ray, feet);
    if (!hit) { this.onNote?.('vr_move', 'no floor where pointed'); return false; }
    const head = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
    const want = new THREE.Vector3(hit.point.x - head.x, hit.point.y - feet, hit.point.z - head.z);
    // The first thing the ray meets must be that floor (a wall in the way stops it), so no clamp: the stick's walk
    // limit would stop a jump at the table in between.
    const step = want;
    this.rig.position.add(step.applyAxisAngle(new THREE.Vector3(0, 1, 0), -(this.pivot?.rotation.y || 0)));
    this.onNote?.('vr_move', `to ${hit.point.toArray().map((v) => v.toFixed(2)).join(' ')}`);
    this.bringPanel();
    return true;
  }

  // What a hand holds things in: the controller's grip pose, else the controller.
  gripOf(i) { const g = this.renderer.xr.getControllerGrip(i); return g.visible ? g : this.controllers[i]; }

  // The controller's own ray, for things pointed at.
  rayFrom(con) {
    const r = new THREE.Raycaster(), m = new THREE.Matrix4().extractRotation(con.matrixWorld);
    r.ray.origin.setFromMatrixPosition(con.matrixWorld);
    r.ray.direction.set(0, 0, -1).applyMatrix4(m);
    return r;
  }

  // Is this hand on the menu: its ray on the menu or the handle anywhere (not only on a button), or the hand
  // itself within 15 cm of either (#4784 328: the grip took the menu only when the ray sat on a button).
  onPanel(con, i) {
    if (this.panelHidden) return false;
    const m = new THREE.Matrix4().extractRotation(con.matrixWorld);
    this.raycaster.ray.origin.setFromMatrixPosition(con.matrixWorld);
    this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(m);
    if (this.raycaster.intersectObjects([this.panel, this.handle], false).length) return true;
    const g = this.gripOf(i);
    if (!g) return false;
    const at = new THREE.Vector3().setFromMatrixPosition(g.matrixWorld);
    const local = this.panel.worldToLocal(at.clone());
    const near = Math.abs(local.z) < 0.15 && Math.abs(local.x) < PANEL_W / 2 + 0.1 && local.y < PANEL_H / 2 + 0.1 && local.y > -PANEL_H / 2 - 0.15;
    return near;
  }

  hit(con) {
    const m = new THREE.Matrix4().extractRotation(con.matrixWorld);
    this.raycaster.ray.origin.setFromMatrixPosition(con.matrixWorld);
    this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(m);
    if (this.ppanel.visible) {
      const pj = this.raycaster.intersectObject(this.ppanel)[0];
      if (pj?.uv) { const x = pj.uv.x * PPX, y = (1 - pj.uv.y) * PPY; return this.pbuttons.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || { label: '', fn: () => {} }; }
    }
    if (this.wpanel.visible) {
      const w = this.raycaster.intersectObject(this.wpanel)[0];
      if (w?.uv) { const x = w.uv.x * WPX, y = (1 - w.uv.y) * WPY; return this.wbuttons.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || { label: '', fn: () => {} }; }
    }
    // The watch itself, from the other hand: a button like any other (it wins over a prop in that hand, and lights up
    // when the ray is on it), #4784 423.
    if (this.watchTarget?.parent && this.wristAnchor && this.raycaster.intersectObject(this.watchTarget, false).length) {
      const own = this.wristAnchor.getWorldPosition(new THREE.Vector3()).distanceTo(this.raycaster.ray.origin) < 0.2;
      if (!own) return this.watchButton;
    }
    if (this.panelHidden) return null;
    const h = this.raycaster.intersectObject(this.panel)[0];
    if (!h?.uv) return null;
    const x = h.uv.x * PX, y = (1 - h.uv.y) * PY;
    return this.buttons.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || null;
  }

  move(dt) {
    const session = this.renderer.xr.getSession();
    if (!session) return;
    for (const src of session.inputSources) {
      // The face buttons (xr-standard 4: A/X, 5: B/Y), on press: a weapon's reload and fire selector (onButton).
      const bs = src.gamepad?.buttons;
      if (bs && this.onButton) {
        const i = this.controllers.findIndex((c) => c.userData.hand === src.handedness);
        for (const [k, name] of [[4, 'a'], [5, 'b']]) {
          const down = !!bs[k]?.pressed, key = `${src.handedness}${k}`;
          this.btn ||= {};
          if (down && !this.btn[key] && i >= 0) this.onButton(i, name);
          this.btn[key] = down;
        }
      }
      const axes = src.gamepad?.axes;
      if (!axes || axes.length < 2) continue;
      // The thumbstick (2, 3), else a touchpad (0, 1): PC controllers report theirs on either (#4784 233).
      const stick = axes.length >= 4 && Math.hypot(axes[2], axes[3]) > 0.05;
      const x = stick ? axes[2] : axes[0], y = stick ? axes[3] : axes[1];
      // Holding the menu: a stick pushes it out or pulls it in along your hand (#4784 411: it went only as far
      // as an arm reaches), 0.25 to 3 m; it does not walk or turn you meanwhile.
      if (this.panelHeld) {
        if (Math.abs(y) > 0.2) {
          const d = THREE.MathUtils.clamp(-this.panel.position.z - y * dt * 1.2, 0.25, 3);
          this.panel.position.z = -d;
        }
        continue;
      }
      if (src.handedness === 'left' && Math.hypot(x, y) > 0.2) {
        // From the matrix itself: getWorldDirection works it out again without the rig's and the room's turn.
        const e = this.renderer.xr.getCamera().matrixWorld.elements;
        const dir = new THREE.Vector3(-e[8], 0, -e[10]);
        dir.y = 0; dir.normalize();
        const side = new THREE.Vector3(-dir.z, 0, dir.x);
        const step = new THREE.Vector3().addScaledVector(dir, -y * dt * 1.4).addScaledVector(side, x * dt * 1.4);
        const head = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
        const feet = this.rig.getWorldPosition(new THREE.Vector3()).y;
        const to = this.walk ? this.walk(head, step, feet) : step;
        this.rig.position.add(to.applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.pivot.rotation.y));
      }
      if (src.handedness === 'right') {
        if (Math.abs(x) > 0.6 && !this.turned) { this.rig.rotation.y -= Math.sign(x) * Math.PI / 6; this.turned = true; }
        if (Math.abs(x) < 0.3) this.turned = false;
      }
    }
  }

  draw() {
    this.panel.visible = !this.panelHidden;
    if (this.panelHidden) return;
    const all = this.actions();
    // Buttons with a picture (a photo, a video's frame) are tiles in a grid at the top, 3 to a row (#4784 216: names
    // told him nothing); the rest are the usual buttons below.
    const tiles = all.filter((a) => a.image), acts = all.filter((a) => !a.image);
    const lines = tiles.length ? [] : this.lines();
    const stamp = JSON.stringify([all.map((a) => [a.label, !!a.image?.complete || !!a.image?.width]), lines, this.hover?.label]);
    if (stamp === this.lastDrawn) return;
    this.lastDrawn = stamp;
    const g = this.ctx;
    g.clearRect(0, 0, PX, PY);
    g.fillStyle = 'rgba(16,23,38,0.92)';
    g.beginPath(); g.roundRect(0, 0, PX, PY, 24); g.fill();
    g.font = '26px system-ui, sans-serif';
    g.textBaseline = 'top';
    // Buttons in rows of up to 5 (a menu of things has many), from the bottom up; the chat above them.
    const per = acts.length <= 6 ? Math.max(1, acts.length) : 5, rows = Math.ceil(acts.length / per);
    let y = PY - 110 - (rows - 1) * 72;
    for (const l of lines.slice().reverse()) {
      const wrapped = wrap(g, l.text, PX - 60).slice(-5);
      y -= wrapped.length * 32 + 12;
      if (y < 16) break;
      g.fillStyle = l.role.includes('user') ? '#22D3EE' : '#E6EDF7';
      wrapped.forEach((t, i) => g.fillText(t, 30, y + i * 32));
    }
    this.buttons = [];
    const TW = (PX - 48 - 2 * 12) / 3, TH = Math.round(TW * 0.75);
    for (const [k, a] of tiles.slice(0, 6).entries()) {
      const b = { x: 24 + (k % 3) * (TW + 12), y: 24 + Math.floor(k / 3) * (TH + 40), w: TW, h: TH + 30, label: a.label, fn: a.fn };
      this.buttons.push(b);
      g.fillStyle = this.hover?.label === a.label ? '#22D3EE' : '#1E2942';
      g.beginPath(); g.roundRect(b.x - 4, b.y - 4, b.w + 8, b.h + 8, 12); g.fill();
      const img = a.image, iw = img.naturalWidth || img.videoWidth || img.width, ih = img.naturalHeight || img.videoHeight || img.height;
      if (iw && ih) {
        const k2 = Math.min(TW / iw, TH / ih), dw = iw * k2, dh = ih * k2;
        try { g.drawImage(img, b.x + (TW - dw) / 2, b.y + (TH - dh) / 2, dw, dh); } catch { /* not drawable yet */ }
      }
      if (a.badge) { g.fillStyle = 'rgba(0,0,0,0.6)'; g.beginPath(); g.roundRect(b.x + 6, b.y + 6, 70, 28, 8); g.fill(); g.fillStyle = '#fff'; g.font = '600 18px system-ui, sans-serif'; g.fillText(a.badge, b.x + 12, b.y + 11); }
      g.fillStyle = this.hover?.label === a.label ? '#05070D' : '#E6EDF7';
      g.font = '18px system-ui, sans-serif'; g.textAlign = 'center';
      g.fillText(a.caption || a.label, b.x + TW / 2, b.y + TH + 6);
      g.textAlign = 'left'; g.font = '26px system-ui, sans-serif';
    }
    for (const [k, a] of acts.entries()) {
      const row = Math.floor(k / per), col = k % per, inRow = Math.min(per, acts.length - row * per);
      const w = (PX - 48 - (inRow - 1) * 12) / inRow, x = 24 + col * (w + 12);
      const b = { x, y: PY - 84 - (rows - 1 - row) * 72, w, h: 62, label: a.label, fn: a.fn };
      this.buttons.push(b);
      g.fillStyle = this.hover?.label === a.label ? '#22D3EE' : '#1E2942';
      g.beginPath(); g.roundRect(b.x, b.y, b.w, b.h, 12); g.fill();
      g.fillStyle = this.hover?.label === a.label ? '#05070D' : '#E6EDF7';
      g.textAlign = 'center';
      g.font = '600 26px system-ui, sans-serif';
      const fit = Math.min(26, Math.floor(26 * (b.w - 12) / Math.max(1, g.measureText(a.label).width)));
      if (fit < 26) g.font = `600 ${Math.max(14, fit)}px system-ui, sans-serif`;
      g.fillText(a.label, b.x + b.w / 2, b.y + 17 + (26 - Math.max(14, Math.min(26, fit))) / 2);
      g.textAlign = 'left';
      g.font = '26px system-ui, sans-serif';
    }
    this.tex.needsUpdate = true;
  }

  // Where you come in: in front of the avatar, which faces you.
  home() {
    this.face(0);
    // The menu back beside the avatar, where you come in.
    if (this.panel) this.panelGo = null;
    this.panel?.position.set(0.95, 1.3, 0.55);
    this.panel?.lookAt(0, 1.3, 1.5);
    this.rig.position.set(0, 0, this.doorstep?.() ?? 1.5);
    this.rig.rotation.set(0, 0, 0);
  }

  face(yaw) {
    this.pivot.rotation.y = yaw;
    const a = this.around?.();   // the set stands round the avatar too
    if (a) a.rotation.y = yaw;
    this.pivot.updateMatrixWorld(true);
    this.away = 0;
    if (!yaw) this.turning = false;
  }

  // The avatar turns to you when you have stood well to its side for a moment, unless a move is playing.
  turn(dt) {
    if (!this.mayTurn?.()) { this.away = 0; this.turning = false; return; }
    const eyes = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
    if (Math.hypot(eyes.x, eyes.z) < 0.35) return;
    const off = Math.atan2(eyes.x, eyes.z);
    if (!this.turning) {
      this.away = Math.abs(off) > 0.75 ? this.away + dt : 0;
      if (this.away < 0.7) return;
      this.turning = true;
    }
    if (Math.abs(off) < 0.06) { this.turning = false; this.away = 0; return; }
    const speed = Math.min(1.6, 0.25 + Math.abs(off) * 2);
    const by = Math.sign(off) * Math.min(Math.abs(off), speed * dt);
    const yaw = this.pivot.rotation.y - by;
    this.face(yaw);
    this.turning = true;
  }

  buzz(i, strength = 0.5, ms = 60) {
    const src = this.renderer.xr.getSession()?.inputSources?.[i];
    src?.gamepad?.hapticActuators?.[0]?.pulse?.(strength, ms)?.catch?.(() => {});
  }

  // Where each of your hands is: the controller's grip, or the wrist of a tracked hand. Null when not seen.
  handAt(i) {
    const grip = this.renderer.xr.getControllerGrip(i), wrist = this.renderer.xr.getHand(i).joints?.wrist;
    const o = wrist?.visible ? wrist : grip.visible ? grip : this.controllers[i].visible ? this.controllers[i] : null;
    return o ? new THREE.Vector3().setFromMatrixPosition(o.matrixWorld) : null;
  }

  // Your hands and the avatar: a hand on its head is a pat; a raised hand swung side to side is a wave.
  touch(now) {
    const body = this.body?.(), eyes = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
    if (!body?.head) return;
    const right = new THREE.Vector3().setFromMatrixColumn(this.renderer.xr.getCamera().matrixWorld, 0);
    this.hands.forEach((h, i) => {
      const at = this.handAt(i);
      if (!at) { h.turns = []; h.from = null; return; }
      // A pat: within reach of the crown.
      const near = at.distanceTo(body.head) < body.reach;
      if (near && !h.near && now - h.patted > 2500) { h.patted = now; this.buzz(i); this.onPat?.(); }
      h.near = near;
      // A wave: up by the face, three swings of 7 cm or more in a second and a half.
      if (at.y < eyes.y - 0.35) { h.turns = []; h.from = null; return; }
      const x = at.clone().sub(eyes).dot(right);
      if (h.from == null) { h.from = h.peak = x; h.way = 0; return; }
      if (!h.way) { if (Math.abs(x - h.from) > 0.07) { h.way = Math.sign(x - h.from); h.peak = x; } return; }
      if ((x - h.peak) * h.way > 0) h.peak = x;
      const back = x - h.peak;
      if (Math.abs(back) > 0.07) {
        h.way = Math.sign(back); h.peak = x;
        h.turns = [...h.turns.filter((t) => now - t < 1500), now];
        if (h.turns.length >= 3 && now > this.quiet) { this.quiet = now + 5000; h.turns = []; this.onWave?.(); }
      }
    });
  }

  // Where the head is, as a look target; null outside VR.
  // The menu stays to hand (#4784 303): walked or moved more than PANEL_REACH from it, it comes back in front of you,
  // a little to the right, at chest height, facing you. Never while a ray is on it (a press would miss).
  // The menu comes to you now: you were seated or moved (the chair, a teleport), so where it was is no use.
  bringPanel() { this.panelForce = true; }
  // How far off you keep the menu: what you set it to last, kept on this device (0.8 m at first).
  panelDist() { const d = +(localStorage.getItem('avatarx.panelDist') || 0); return d >= 0.3 && d <= 3.5 ? d : 0.8; }
  keepPanelDist() {
    const eye = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld), at = this.panel.getWorldPosition(new THREE.Vector3());
    const d = Math.hypot(at.x - eye.x, at.z - eye.z);
    // Kept within reach of the stick's own range (the stick's 3 m runs from the hand, a little ahead of the eyes: a
    // panel pushed all the way out was 3.1-3.3 m off them, and was thrown back to 0.8 m).
    if (Number.isFinite(d)) try { localStorage.setItem('avatarx.panelDist', THREE.MathUtils.clamp(d, 0.3, 3.5).toFixed(2)); } catch { /* private mode */ }
  }

  // The watch's HUD: shown while it has a menu and the watch shows; just over the watch, turned to your eyes.
  stepWrist() {
    const on = !!(this.wristMenu && this.wristAnchor);
    this.wpanel.visible = on;
    if (!on) { this.ppanel.visible = false; return; }
    const eye = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
    const a = this.wristAnchor.getWorldPosition(new THREE.Vector3());
    const to = eye.clone().sub(a); to.y = 0; if (to.lengthSq() < 1e-6) to.set(0, 0, 1);
    const go = a.addScaledVector(to.normalize(), -0.02); go.y += 0.05 + WPANEL_W * WPY / WPX / 2;
    this.wpanel.parent.updateMatrixWorld(true);
    this.wpanel.position.copy(this.wpanel.parent.worldToLocal(go));
    this.wpanel.updateMatrixWorld(true);
    this.wpanel.lookAt(eye);
    this.drawWrist();
    // The projection: over the HUD, a little further off, turned to your eyes.
    const pon = !!this.projection;
    this.ppanel.visible = pon;
    if (pon) {
      const hudTop = WPANEL_W * WPY / WPX / 2, ph = PPANEL_W * PPY / PPX;
      const base = this.wpanel.getWorldPosition(new THREE.Vector3());
      const back = eye.clone().sub(base); back.y = 0; if (back.lengthSq() < 1e-6) back.set(0, 0, 1); back.normalize();
      const at = base.addScaledVector(back, -0.06); at.y += hudTop + 0.025 + ph / 2;
      this.ppanel.position.copy(this.ppanel.parent.worldToLocal(at));
      this.ppanel.updateMatrixWorld(true);
      this.ppanel.lookAt(eye);
      this.drawProjection();
    }
  }

  // The watch's HUD: a bar (back, the page's title and the time, home, the panel on or off), 4 rows of 2, and a pager
  // when a page has more (the owner, 2026-12-07: a watch to do a large number of things from, and futuristic: lit
  // edges, cut corners, drawn icons, not flat boxes). A switch shows on or off.
  drawWrist() {
    const all = this.wristMenu?.items || [], nav = this.wristNav || {}, title = this.wristMenu?.title || '';
    const per = 8, pages = Math.max(1, Math.ceil(all.length / per));
    this.wPage = Math.min(Math.max(0, this.wPage || 0), pages - 1);
    const acts = all.slice(this.wPage * per, this.wPage * per + per);
    const time = this.wristTitle?.() || '';
    const stamp = JSON.stringify([all.map((a) => [a.label, a.caption, a.badge, a.on, a.icon, !!(a.image && (a.image.tagName === 'CANVAS' ? a.image.width : a.image.complete && a.image.naturalWidth))]), title, time, this.wPage, !!nav.back, nav.panelShown, this.hover?.label, this.wristColor]);
    if (stamp === this.wDrawn) return;
    this.wDrawn = stamp;
    const g = this.wctx, color = this.wristColor || '#7fe3ff';
    g.clearRect(0, 0, WPX, WPY);
    hudFrame(g, WPX, WPY, color);
    this.wbuttons = [];
    const key = (b, icon, { lit = false } = {}) => { this.wbuttons.push(b); hudKey(g, b, icon, color, lit || this.hover?.label === b.label); };
    // The bar: back, the page's name over the time (home: the time, big), home and the panel switch.
    const BH = 70, BY = 20;
    if (nav.back) key({ x: 20, y: BY, w: 76, h: BH, label: '◀ back', fn: nav.back }, 'back');
    // Right to left: close (top right), the panel switch, home.
    if (nav.close) key({ x: WPX - 96, y: BY, w: 76, h: BH, label: '✕ close', fn: nav.close }, 'close');
    const rx = nav.close ? WPX - 180 : WPX - 96;
    if (nav.panel) key({ x: rx, y: BY, w: 76, h: BH, label: nav.panelShown ? '▣ hide panel' : '▣ show panel', fn: nav.panel }, nav.panelShown ? 'panel-on' : 'panel-off', { lit: false });
    if (nav.home) key({ x: rx - 84, y: BY, w: 76, h: BH, label: '⌂ home', fn: nav.home }, 'home');
    const tx0 = nav.back ? 108 : 28, tw = rx - 100 - tx0;
    g.textAlign = 'left'; g.textBaseline = 'middle';
    if (title) {
      g.fillStyle = '#E6F6FF'; fitFont(g, title, tw, 40, 700); g.fillText(title.toUpperCase(), tx0, BY + 24);
      g.fillStyle = color; g.font = '600 24px ui-monospace, Menlo, monospace'; g.globalAlpha = 0.85; g.fillText(time, tx0, BY + 56); g.globalAlpha = 1;
    } else {
      g.save(); g.shadowColor = color; g.shadowBlur = 18; g.fillStyle = color; g.font = '700 60px ui-monospace, Menlo, monospace'; g.fillText(time, tx0, BY + BH / 2 + 2); g.restore();
    }
    rule(g, 20, BY + BH + 14, WPX - 40, color);
    // The page: 4 rows of 2.
    const top = BY + BH + 30, gap = 12, cols = 2, rows = 4, foot = pages > 1 ? 80 : 0;
    const h = Math.floor((WPY - top - 22 - foot - (rows - 1) * gap) / rows), w = (WPX - 40 - (cols - 1) * gap) / cols;
    for (const [k, a] of acts.entries()) {
      const b = { x: 20 + (k % cols) * (w + gap), y: top + Math.floor(k / cols) * (h + gap), w, h, label: a.label, fn: a.fn };
      this.wbuttons.push(b);
      hudTile(g, b, a, color, this.hover?.label === a.label);
    }
    if (pages > 1) {
      const y = WPY - 22 - 64;
      key({ x: 20, y, w: 140, h: 64, label: '◀ page', fn: () => { this.wPage = (this.wPage + pages - 1) % pages; this.wDrawn = ''; } }, 'back');
      key({ x: WPX - 160, y, w: 140, h: 64, label: 'page ▶', fn: () => { this.wPage = (this.wPage + 1) % pages; this.wDrawn = ''; } }, 'next');
      // The page dots.
      for (let i = 0; i < pages; i++) { g.fillStyle = i === this.wPage ? color : 'rgba(148,163,184,0.45)'; g.beginPath(); g.arc(WPX / 2 + (i - (pages - 1) / 2) * 26, y + 32, i === this.wPage ? 8 : 6, 0, Math.PI * 2); g.fill(); }
    }
    g.textAlign = 'left'; g.textBaseline = 'top';
    this.wtex.needsUpdate = true;
  }

  // The projection: a title bar (its name, a count, a button or two, close), then either a table of rows (each a
  // sender, a time and the first lines of its text; unread ones lit) or one row open in full with its actions.
  drawProjection() {
    const pj = this.projection, color = this.wristColor || '#7fe3ff';
    const stamp = JSON.stringify([pj.title, pj.count, (pj.rows || []).map((r) => [r.id, r.unread, r.from, r.when]), pj.open?.id, pj.open?.text, (pj.actions || []).map((a) => a.label), pj.page, this.hover?.label, color]);
    if (stamp === this.pDrawn) return;
    this.pDrawn = stamp;
    const g = this.pctx;
    g.clearRect(0, 0, PPX, PPY);
    hudFrame(g, PPX, PPY, color);
    this.pbuttons = [];
    const key = (b, icon, text) => { this.pbuttons.push(b); hudKey(g, b, icon, color, this.hover?.label === b.label, text); };
    // The bar.
    g.textAlign = 'left'; g.textBaseline = 'middle';
    if (pj.open) key({ x: 28, y: 26, w: 84, h: 76, label: '◀ list', fn: pj.back }, 'back');
    const tx = pj.open ? 132 : 36;
    const head = (pj.open ? pj.open.from || '' : pj.title).toUpperCase(), side = pj.open ? pj.open.when : pj.count || '';
    g.font = '700 46px system-ui, sans-serif'; const hw = Math.min(g.measureText(head).width, PPX - 140 - tx - 170);
    g.save(); g.shadowColor = color; g.shadowBlur = 14; g.fillStyle = '#E6F6FF'; g.fillText(head, tx, 64, hw); g.restore();
    if (side) { g.fillStyle = color; g.font = '700 26px ui-monospace, Menlo, monospace'; g.fillText(side, tx + hw + 20, 68); }
    key({ x: PPX - 112, y: 26, w: 84, h: 76, label: '✕ close', fn: pj.close }, 'close');
    rule(g, 28, 120, PPX - 56, color);
    const foot = 104, bottom = PPY - foot - 18;
    if (pj.open) {
      // One in full: the whole text, big.
      g.textBaseline = 'top'; g.fillStyle = '#E6EDF7'; g.font = '500 38px system-ui, sans-serif';
      const lines = wrap(g, pj.open.text, PPX - 96);
      lines.slice(0, 15).forEach((l, i) => g.fillText(l, 48, 150 + i * 50));
    } else if (!(pj.rows || []).length) {
      g.textAlign = 'center'; g.fillStyle = '#94A3B8'; g.font = '500 36px system-ui, sans-serif'; g.fillText(pj.empty || 'Nothing here', PPX / 2, PPY / 2);
    } else {
      // The table: six rows a page.
      const per = 5, pages = Math.ceil(pj.rows.length / per), page = Math.min(pj.page || 0, pages - 1);
      const rh = Math.floor((bottom - 140 - (per - 1) * 10) / per);
      pj.rows.slice(page * per, page * per + per).forEach((r, k) => {
        const b = { x: 28, y: 140 + k * (rh + 10), w: PPX - 56, h: rh, label: `row ${r.id}`, fn: r.fn };
        this.pbuttons.push(b);
        const lit = this.hover?.label === b.label;
        chamfer(g, b.x, b.y, b.w, b.h, 14);
        g.fillStyle = lit ? hexA(color, 0.9) : r.unread ? hexA(color, 0.12) : 'rgba(148,163,184,0.06)'; g.fill();
        g.strokeStyle = hexA(color, lit ? 1 : r.unread ? 0.7 : 0.25); g.lineWidth = 2; g.stroke();
        if (r.unread && !lit) { g.save(); g.shadowColor = color; g.shadowBlur = 12; g.fillStyle = color; g.fillRect(b.x + 10, b.y + 16, 6, b.h - 32); g.restore(); }
        const ink = lit ? '#05070D' : '#E6EDF7', dim = lit ? '#05070D' : '#94A3B8';
        icon(g, r.icon || 'bell', b.x + 56, b.y + 40, 34, lit ? '#05070D' : color);
        g.textAlign = 'left'; g.textBaseline = 'middle';
        g.fillStyle = lit ? '#05070D' : color; g.font = '700 30px system-ui, sans-serif'; g.fillText(r.from, b.x + 96, b.y + 40, b.w - 300);
        g.textAlign = 'right'; g.fillStyle = dim; g.font = '500 24px ui-monospace, Menlo, monospace'; g.fillText(r.when, b.x + b.w - 24, b.y + 40);
        g.textAlign = 'left'; g.fillStyle = ink; g.font = `${r.unread ? 600 : 400} 28px system-ui, sans-serif`;
        const lines = wrap(g, r.text, b.w - 124);
        const shown = lines.slice(0, 2); if (lines.length > 2) shown[1] = clip(g, shown[1] + ' …', b.w - 124);
        shown.forEach((l, i) => g.fillText(l, b.x + 96, b.y + 82 + i * 34));
      });
      if (pages > 1) {
        g.textAlign = 'center'; g.fillStyle = '#94A3B8'; g.font = '600 26px ui-monospace, Menlo, monospace'; g.fillText(`${page + 1} / ${pages}`, PPX / 2, PPY - foot / 2 - 18);
      }
    }
    // The actions along the foot.
    const acts = pj.actions || [], aw = Math.min(260, (PPX - 56 - (acts.length - 1) * 14) / Math.max(1, acts.length));
    acts.forEach((a, i) => key({ x: 28 + i * (aw + 14), y: PPY - foot - 10, w: aw, h: foot - 16, label: a.label, fn: a.fn }, a.icon || null, a.label));
    g.textAlign = 'left'; g.textBaseline = 'top';
    this.ptex.needsUpdate = true;
  }

  followPanel(dt) {
    if (this.panelHeld) return;  // in your hand
    const cam = this.renderer.xr.getCamera();
    const eye = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    const at = this.panel.getWorldPosition(new THREE.Vector3());
    if (!this.panelGo) {
      // Where you put it stays (#4784 411): it comes back only when you are a metre further off than you set it.
      if (!this.panelForce && (this.hover || Math.hypot(at.x - eye.x, at.z - eye.z) < Math.max(PANEL_REACH, this.panelDist() + 1))) return;
      this.panelForce = false;
      const f = cam.getWorldDirection(new THREE.Vector3()); f.y = 0;
      if (f.lengthSq() < 1e-6) f.set(0, 0, -1);
      f.normalize().applyAxisAngle(new THREE.Vector3(0, 1, 0), -0.5);
      const go = eye.clone().addScaledVector(f, this.panelDist()); go.y = eye.y - 0.3;
      // Kept in the space you and the room share (the avatar turning to you turns it too).
      this.panel.parent.updateMatrixWorld(true);
      this.panelGo = this.panel.parent.worldToLocal(go);
    }
    const p = this.panel.position.lerp(this.panelGo, Math.min(1, dt * 5));
    if (p.distanceTo(this.panelGo) < 0.01) { p.copy(this.panelGo); this.panelGo = null; }
    this.panel.updateMatrixWorld(true);
    this.panel.lookAt(eye.x, this.panel.getWorldPosition(new THREE.Vector3()).y, eye.z);
  }

  update(dt) {
    if (!this.renderer.xr.isPresenting) return null;
    this.frames++;
    this.move(dt);
    this.hover = null;
    for (const c of this.controllers) { const h = this.hit(c); if (h) this.hover = h; }
    const lit = this.panelHeld || this.controllers.some((c, i) => this.onPanel(c, i));
    this.handle.material.color.setHex(this.panelHeld ? 0x22d3ee : lit ? 0xe2e8f0 : 0x64748b);
    this.handle.scale.setScalar(lit ? 1.25 : 1);
    this.followPanel(dt);
    this.draw();
    this.stepWrist();
    this.turn(dt);
    this.touch(performance.now());
    return new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
  }
}

function wrap(g, text, width) {
  const out = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (g.measureText(next).width > width && line) { out.push(line); line = word; } else line = next;
  }
  if (line) out.push(line);
  return out;
}

// The watch's look (the owner, 2026-12-07: "futuristic", not flat boxes): a dark glass plate with lit corner
// brackets and faint scan lines; keys and tiles with cut corners and lit edges; icons drawn as strokes in the accent.
function hexA(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); const n = m ? parseInt(m[1], 16) : 0x7fe3ff;
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}
function chamfer(g, x, y, w, h, c) {
  g.beginPath(); g.moveTo(x + c, y); g.lineTo(x + w, y); g.lineTo(x + w, y + h - c); g.lineTo(x + w - c, y + h); g.lineTo(x, y + h); g.lineTo(x, y + c); g.closePath();
}
function hudFrame(g, W, H, color) {
  const bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, 'rgba(4,10,20,0.93)'); bg.addColorStop(1, 'rgba(2,6,14,0.95)');
  chamfer(g, 4, 4, W - 8, H - 8, 34); g.fillStyle = bg; g.fill();
  g.strokeStyle = hexA(color, 0.35); g.lineWidth = 2; g.stroke();
  g.save(); g.globalAlpha = 0.035; g.fillStyle = color; for (let y = 8; y < H; y += 6) g.fillRect(8, y, W - 16, 1); g.restore();
  g.save(); g.strokeStyle = color; g.lineWidth = 5; g.shadowColor = color; g.shadowBlur = 14; const L = 46;
  for (const [x, y, dx, dy] of [[10, 10, 1, 1], [W - 10, 10, -1, 1], [10, H - 10, 1, -1], [W - 10, H - 10, -1, -1]]) { g.beginPath(); g.moveTo(x + dx * L, y); g.lineTo(x, y); g.lineTo(x, y + dy * L); g.stroke(); }
  g.restore();
}
function rule(g, x, y, w, color) {
  const gr = g.createLinearGradient(x, 0, x + w, 0); gr.addColorStop(0, hexA(color, 0)); gr.addColorStop(0.15, hexA(color, 0.7)); gr.addColorStop(0.85, hexA(color, 0.7)); gr.addColorStop(1, hexA(color, 0));
  g.fillStyle = gr; g.fillRect(x, y, w, 2);
}
function fitFont(g, text, w, px, weight) { do { g.font = `${weight} ${px}px system-ui, sans-serif`; px -= 2; } while (g.measureText(text.toUpperCase()).width > w && px > 16); }
function clip(g, t, w) { while (t.length > 2 && g.measureText(t).width > w) t = t.slice(0, -3) + '…'; return t; }
// A small key: an icon, or a short word.
function hudKey(g, b, name, color, lit, text) {
  chamfer(g, b.x, b.y, b.w, b.h, 12);
  if (lit) { g.save(); g.shadowColor = color; g.shadowBlur = 18; g.fillStyle = hexA(color, 0.92); g.fill(); g.restore(); } else { g.fillStyle = hexA(color, 0.07); g.fill(); }
  g.strokeStyle = hexA(color, lit ? 1 : 0.55); g.lineWidth = 2; g.stroke();
  const ink = lit ? '#04070D' : color;
  if (text) {
    const ic = name ? 40 : 0; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = lit ? '#04070D' : '#E6F6FF';
    let px = 30; do { g.font = `600 ${px}px system-ui, sans-serif`; px -= 2; } while (g.measureText(text).width > b.w - 28 - ic && px > 16);
    if (name) icon(g, name, b.x + 34, b.y + b.h / 2, 30, ink);
    g.fillText(text, b.x + (b.w + ic) / 2, b.y + b.h / 2 + 1);
  } else if (name) icon(g, name, b.x + b.w / 2, b.y + b.h / 2, Math.min(b.w, b.h) * 0.46, ink);
}
// A tile of a page: its icon at the left, its name (and a caption) beside it; a switch at the right if it has one.
function hudTile(g, b, a, color, lit) {
  chamfer(g, b.x, b.y, b.w, b.h, 16);
  if (lit) { g.save(); g.shadowColor = color; g.shadowBlur = 20; g.fillStyle = hexA(color, 0.92); g.fill(); g.restore(); }
  else { const gr = g.createLinearGradient(b.x, b.y, b.x, b.y + b.h); gr.addColorStop(0, hexA(color, 0.11)); gr.addColorStop(1, hexA(color, 0.03)); g.fillStyle = gr; g.fill(); }
  g.strokeStyle = hexA(color, lit ? 1 : 0.42); g.lineWidth = 2; g.stroke();
  const ink = lit ? '#04070D' : '#E6F6FF', acc = lit ? '#04070D' : color;
  const sw = a.on === true || a.on === false;
  // A photo or a video's frame (#4784 431): the picture fills the tile, its name and time on a strip along the foot,
  // a clip's length in the corner.
  if (a.image) {
    const pic = a.image.tagName === 'CANVAS' ? (a.image.width > 0 ? a.image : null) : (a.image.complete && a.image.naturalWidth > 0 ? a.image : null);
    const x = b.x + 8, y = b.y + 8, w = b.w - 16, h = b.h - 16;
    g.save(); chamfer(g, x, y, w, h, 10); g.clip();
    if (pic) { const iw = pic.naturalWidth || pic.width, ih = pic.naturalHeight || pic.height, k = Math.max(w / iw, h / ih); g.drawImage(pic, x + (w - iw * k) / 2, y + (h - ih * k) / 2, iw * k, ih * k); }
    else { g.fillStyle = hexA(color, 0.12); g.fillRect(x, y, w, h); icon(g, 'photo', x + w / 2, y + h / 2 - 10, h * 0.35, hexA(color, 0.6)); }
    const sh = Math.min(48, h * 0.42), sg = g.createLinearGradient(0, y + h - sh - 10, 0, y + h); sg.addColorStop(0, 'rgba(2,6,14,0)'); sg.addColorStop(0.35, 'rgba(2,6,14,0.78)'); sg.addColorStop(1, 'rgba(2,6,14,0.9)');
    g.fillStyle = sg; g.fillRect(x, y + h - sh - 10, w, sh + 10);
    g.restore();
    g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = '#E6F6FF'; g.font = '650 20px system-ui, sans-serif';
    g.fillText(clip(g, a.caption ? `${a.label} \u00b7 ${a.caption}` : a.label, w - 16), x + 10, y + h - 16);
    if (a.badge && a.badge !== 'new') {
      g.font = '700 20px ui-monospace, Menlo, monospace'; const bw = g.measureText(a.badge).width + 14;
      g.fillStyle = 'rgba(2,6,14,0.8)'; g.beginPath(); g.roundRect(x + w - bw - 6, y + 6, bw, 26, 6); g.fill();
      g.fillStyle = color; g.fillText(a.badge, x + w - bw + 1, y + 19);
    }
    return;
  }
  const ic = a.icon ? 52 : 0;
  if (false) {
  } else if (a.icon) icon(g, a.icon, b.x + 18 + 18, b.y + b.h / 2, 34, acc);
  if (a.badge === 'new' || (a.badge && !a.image)) { g.save(); g.shadowColor = '#ff3b4d'; g.shadowBlur = 12; g.fillStyle = '#ff3b4d'; g.beginPath(); g.arc(b.x + b.w - 18, b.y + 18, 9, 0, Math.PI * 2); g.fill(); g.restore(); }
  if (sw) {
    const pw = 58, ph = 30, x = b.x + b.w - pw - 14, y = b.y + (b.h - ph) / 2;
    g.beginPath(); g.roundRect(x, y, pw, ph, ph / 2); g.fillStyle = a.on ? (lit ? '#04070D' : color) : 'rgba(51,65,85,0.9)'; g.fill();
    g.fillStyle = a.on ? (lit ? color : '#04070D') : '#94A3B8'; g.beginPath(); g.arc(a.on ? x + pw - ph / 2 : x + ph / 2, y + ph / 2, ph / 2 - 5, 0, Math.PI * 2); g.fill();
  }
  const x0 = b.x + 16 + ic, room = b.w - 30 - ic - (sw ? 72 : 0);
  let px = Math.min(30, Math.floor(b.h * (a.caption ? 0.27 : 0.32))), lines, most = a.caption ? 1 : 2;
  for (;;) { g.font = `650 ${px}px system-ui, sans-serif`; lines = wrap(g, a.label, room); if ((lines.length <= most && lines.every((l) => g.measureText(l).width <= room)) || px <= 16) break; px -= 2; }
  lines = lines.slice(0, most);
  g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = ink;
  const y0 = b.y + b.h / 2 - (a.caption ? px * 0.55 : (lines.length - 1) * px * 0.6);
  lines.forEach((l, i) => g.fillText(l, x0, y0 + i * px * 1.2, room));
  if (a.caption) { g.font = `500 ${Math.round(px * 0.74)}px system-ui, sans-serif`; g.fillStyle = lit ? '#04070D' : hexA(color, 0.8); g.fillText(clip(g, a.caption, room), x0, b.y + b.h / 2 + px * 0.72, room); }
}
// Icons, drawn as strokes so they stay sharp and take the accent: centred at (cx, cy), about s across.
function icon(g, name, cx, cy, s, color) {
  if (!name) return;
  const r = s / 2;
  g.save(); g.translate(cx, cy); g.strokeStyle = color; g.fillStyle = color; g.lineWidth = Math.max(2, s / 12); g.lineCap = 'round'; g.lineJoin = 'round';
  const P = (pts, close) => { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x * r, y * r) : g.moveTo(x * r, y * r))); if (close) g.closePath(); g.stroke(); };
  const C = (x, y, rr, fill) => { g.beginPath(); g.arc(x * r, y * r, rr * r, 0, Math.PI * 2); fill ? g.fill() : g.stroke(); };
  switch (name) {
    case 'back': g.beginPath(); g.moveTo(-0.45 * r, 0); g.lineTo(0.35 * r, -0.6 * r); g.lineTo(0.35 * r, 0.6 * r); g.closePath(); g.fill(); break;
    case 'next': g.beginPath(); g.moveTo(0.45 * r, 0); g.lineTo(-0.35 * r, -0.6 * r); g.lineTo(-0.35 * r, 0.6 * r); g.closePath(); g.fill(); break;
    case 'home': P([[-0.8, 0], [0, -0.75], [0.8, 0]]); P([[-0.55, -0.15], [-0.55, 0.75], [0.55, 0.75], [0.55, -0.15]]); break;
    case 'close': P([[-0.6, -0.6], [0.6, 0.6]]); P([[0.6, -0.6], [-0.6, 0.6]]); break;
    case 'panel-on': g.strokeRect(-0.8 * r, -0.6 * r, 1.6 * r, 1.2 * r); g.fillRect(-0.5 * r, -0.3 * r, 1.0 * r, 0.6 * r); break;
    case 'panel-off': g.setLineDash([s / 8, s / 10]); g.strokeRect(-0.8 * r, -0.6 * r, 1.6 * r, 1.2 * r); g.setLineDash([]); break;
    case 'talk': for (const [x, h] of [[-0.6, 0.3], [-0.3, 0.7], [0, 1], [0.3, 0.6], [0.6, 0.35]]) P([[x, -h * 0.8], [x, h * 0.8]]); break;
    case 'mute': P([[-0.6, -0.3], [-0.6, 0.3]]); P([[-0.2, -0.7], [-0.2, 0.7]]); P([[-0.8, 0.8], [0.8, -0.8]]); break;
    case 'bell': g.beginPath(); g.moveTo(-0.65 * r, 0.45 * r); g.quadraticCurveTo(-0.5 * r, 0.2 * r, -0.5 * r, -0.15 * r); g.arc(0, -0.15 * r, 0.5 * r, Math.PI, 0); g.quadraticCurveTo(0.5 * r, 0.2 * r, 0.65 * r, 0.45 * r); g.closePath(); g.stroke(); C(0, 0.68, 0.14, true); break;
    case 'hand': P([[-0.5, 0.8], [-0.5, -0.2]]); P([[-0.2, 0], [-0.2, -0.75]]); P([[0.1, 0], [0.1, -0.85]]); P([[0.4, 0], [0.4, -0.6]]); P([[-0.5, -0.2], [-0.75, -0.45]]); P([[-0.5, 0.8], [0.4, 0.8], [0.4, 0]]); break;
    case 'sword': P([[-0.7, 0.7], [0.65, -0.65]]); P([[-0.6, 0.2], [-0.2, 0.6]]); P([[-0.8, 0.8], [-0.62, 0.62]]); break;
    case 'me': C(0, -0.45, 0.3); g.beginPath(); g.arc(0, 0.85 * r, 0.7 * r, Math.PI * 1.1, Math.PI * 1.9); g.stroke(); break;
    case 'agent': g.strokeRect(-0.6 * r, -0.45 * r, 1.2 * r, 1.0 * r); C(-0.25, 0.05, 0.12, true); C(0.25, 0.05, 0.12, true); P([[0, -0.45], [0, -0.75]]); C(0, -0.82, 0.1, true); break;
    case 'room': P([[0, -0.8], [0.75, -0.4], [0.75, 0.45], [0, 0.85], [-0.75, 0.45], [-0.75, -0.4]], true); P([[-0.75, -0.4], [0, 0], [0.75, -0.4]]); P([[0, 0], [0, 0.85]]); break;
    case 'gear': C(0, 0, 0.32); for (let i = 0; i < 8; i++) { const t = i * Math.PI / 4; P([[Math.cos(t) * 0.5, Math.sin(t) * 0.5], [Math.cos(t) * 0.8, Math.sin(t) * 0.8]]); } break;
    case 'photo': g.strokeRect(-0.8 * r, -0.5 * r, 1.6 * r, 1.1 * r); C(0, 0.05, 0.3); P([[-0.35, -0.5], [-0.2, -0.75], [0.2, -0.75], [0.35, -0.5]]); break;
    case 'shutter': C(0, 0, 0.75); C(0, 0, 0.35, true); break;
    case 'move': P([[0, -0.8], [0, 0.8]]); P([[-0.8, 0], [0.8, 0]]); P([[-0.2, -0.6], [0, -0.8], [0.2, -0.6]]); P([[-0.2, 0.6], [0, 0.8], [0.2, 0.6]]); P([[-0.6, -0.2], [-0.8, 0], [-0.6, 0.2]]); P([[0.6, -0.2], [0.8, 0], [0.6, 0.2]]); break;
    case 'exit': P([[0.1, -0.75], [-0.7, -0.75], [-0.7, 0.75], [0.1, 0.75]]); P([[-0.2, 0], [0.8, 0]]); P([[0.5, -0.3], [0.8, 0], [0.5, 0.3]]); break;
    case 'sound': P([[-0.75, -0.25], [-0.4, -0.25], [0, -0.6], [0, 0.6], [-0.4, 0.25], [-0.75, 0.25]], true); g.beginPath(); g.arc(0.05 * r, 0, 0.45 * r, -0.8, 0.8); g.stroke(); g.beginPath(); g.arc(0.05 * r, 0, 0.75 * r, -0.8, 0.8); g.stroke(); break;
    case 'list': for (const y of [-0.5, 0, 0.5]) { C(-0.65, y, 0.08, true); P([[-0.35, y], [0.75, y]]); } break;
    case 'check': P([[-0.65, 0], [-0.2, 0.45], [0.7, -0.5]]); break;
    case 'trash': P([[-0.7, -0.5], [0.7, -0.5]]); P([[-0.2, -0.5], [-0.15, -0.75], [0.15, -0.75], [0.2, -0.5]]); P([[-0.5, -0.5], [-0.4, 0.8], [0.4, 0.8], [0.5, -0.5]]); break;
    case 'level': P([[-0.7, 0.6], [-0.7, 0.2]]); P([[-0.25, 0.6], [-0.25, -0.15]]); P([[0.2, 0.6], [0.2, -0.45]]); P([[0.65, 0.6], [0.65, -0.8]]); break;
    case 'star': P([0, 1, 2, 3, 4, 5].map((i) => { const t = -Math.PI / 2 + i * 4 * Math.PI / 5; return [Math.cos(t) * 0.8, Math.sin(t) * 0.8]; }), true); break;
    case 'store': P([[-0.7, -0.3], [-0.55, -0.75], [0.55, -0.75], [0.7, -0.3]]); P([[-0.7, -0.3], [-0.6, 0.75], [0.6, 0.75], [0.7, -0.3]]); P([[-0.25, -0.05], [-0.25, 0.1]]); break;
    default: C(0, 0, 0.5);
  }
  g.restore();
}
