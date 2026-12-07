// VR, through the browser's standard WebXR: the avatar stands on your floor at full size and looks
// at you. Talk is the way in, since a headset has no keyboard; a panel beside it shows the chat
// and has the buttons. Left stick walks, right stick turns, trigger presses.
import * as THREE from 'three';

const PANEL_W = 0.9, PANEL_H = 0.75, PX = 720, PY = 600, PANEL_REACH = 1.6;
const WPANEL_W = 0.22, WPX = 540, WPY = 600;  // the watch's HUD

export class VR {
  constructor({ renderer, scene, camera, onEnter, onExit, actions, lines, walk, doorstep, body, onPat, onWave, around, mayTurn, onPoint, onGrab, onRelease, onUse, onNote }) {
    Object.assign(this, { renderer, scene, camera, onEnter, onExit, actions, lines, walk, doorstep, body, onPat, onWave, around, mayTurn, onPoint, onGrab, onRelease, onUse, onNote });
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
    this.wristMenu = null; this.wristAnchor = null; this.wbuttons = []; this.wDrawn = '';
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
    if (b) { if (this.wbuttons.includes(b)) this.onWristPress?.(b.label); b.fn(); this.lastDrawn = ''; return; }
    // Move armed (the panel's Move): the trigger on a floor takes you there (#4784 233).
    if (this.moving) { this.moving = false; this.lastDrawn = ''; if (this.goTo(this.raycaster)) return; }
    // Not on the panel: the trigger points at whatever the ray meets in the room.
    this.onPoint?.(this.raycaster);
  }

  // Takes you (the headset) to the floor the ray meets, if it meets one within 15 m; false if not.
  goTo(ray) {
    const room = this.around?.();
    if (!room) return false;
    const first = ray.intersectObject(room, true)[0];
    const hit = first && first.distance < 15 && first.face && first.face.normal.clone().transformDirection(first.object.matrixWorld).y > 0.7 ? first : null;
    if (!hit) { this.onNote?.('vr_move', 'no floor where pointed'); return false; }
    const head = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
    const want = new THREE.Vector3(hit.point.x - head.x, 0, hit.point.z - head.z);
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
    const h = this.raycaster.intersectObject(this.panel)[0];
    if (!h?.uv) return null;
    const x = h.uv.x * PX, y = (1 - h.uv.y) * PY;
    return this.buttons.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || null;
  }

  move(dt) {
    const session = this.renderer.xr.getSession();
    if (!session) return;
    for (const src of session.inputSources) {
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
        const to = this.walk ? this.walk(head, step) : step;
        this.rig.position.add(to.applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.pivot.rotation.y));
      }
      if (src.handedness === 'right') {
        if (Math.abs(x) > 0.6 && !this.turned) { this.rig.rotation.y -= Math.sign(x) * Math.PI / 6; this.turned = true; }
        if (Math.abs(x) < 0.3) this.turned = false;
      }
    }
  }

  draw() {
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
    if (!on) return;
    const eye = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
    const a = this.wristAnchor.getWorldPosition(new THREE.Vector3());
    const to = eye.clone().sub(a); to.y = 0; if (to.lengthSq() < 1e-6) to.set(0, 0, 1);
    const go = a.addScaledVector(to.normalize(), -0.02); go.y += 0.05 + WPANEL_W * WPY / WPX / 2;
    this.wpanel.parent.updateMatrixWorld(true);
    this.wpanel.position.copy(this.wpanel.parent.worldToLocal(go));
    this.wpanel.updateMatrixWorld(true);
    this.wpanel.lookAt(eye);
    this.drawWrist();
  }

  drawWrist() {
    const acts = this.wristMenu?.items || [], title = this.wristTitle?.() || '';
    const stamp = JSON.stringify([acts.map((a) => [a.label, a.caption, a.badge]), title, this.hover?.label]);
    if (stamp === this.wDrawn) return;
    this.wDrawn = stamp;
    const g = this.wctx;
    g.clearRect(0, 0, WPX, WPY);
    g.fillStyle = 'rgba(8,12,22,0.94)'; g.beginPath(); g.roundRect(0, 0, WPX, WPY, 36); g.fill();
    g.strokeStyle = this.wristColor || '#7fe3ff'; g.globalAlpha = 0.6; g.lineWidth = 4; g.stroke(); g.globalAlpha = 1;
    g.fillStyle = '#E6EDF7'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '700 64px system-ui, sans-serif';
    g.fillText(title, WPX / 2, 58);
    const top = 108, gap = 10, cols = acts.length > 6 ? 2 : 1, rows = Math.max(1, Math.ceil(acts.length / cols));
    const h = Math.min(90, (WPY - top - 18 - (rows - 1) * gap) / rows), w = (WPX - 36 - (cols - 1) * gap) / cols;
    this.wbuttons = [];
    for (const [k, a] of acts.entries()) {
      const b = { x: 18 + (k % cols) * (w + gap), y: top + Math.floor(k / cols) * (h + gap), w, h, label: a.label, fn: a.fn };
      this.wbuttons.push(b);
      const lit = this.hover?.label === a.label;
      g.fillStyle = lit ? '#22D3EE' : '#1E2942'; g.beginPath(); g.roundRect(b.x, b.y, b.w, b.h, 14); g.fill();
      if (a.badge) { g.fillStyle = '#ef4444'; g.beginPath(); g.arc(b.x + b.w - 20, b.y + 20, 9, 0, Math.PI * 2); g.fill(); }
      let px = Math.min(36, Math.floor(h * (a.caption ? 0.34 : 0.42)));
      g.font = `600 ${px}px system-ui, sans-serif`;
      const tw = g.measureText(a.label).width;
      if (tw > b.w - 20) { px = Math.max(16, Math.floor(px * (b.w - 20) / tw)); g.font = `600 ${px}px system-ui, sans-serif`; }
      g.fillStyle = lit ? '#05070D' : '#E6EDF7';
      if (a.caption) {
        g.fillText(a.label, b.x + b.w / 2, b.y + b.h * 0.36);
        g.font = `${Math.round(px * 0.72)}px system-ui, sans-serif`; g.fillStyle = lit ? '#05070D' : '#94A3B8';
        g.fillText(a.caption, b.x + b.w / 2, b.y + b.h * 0.74);
      } else g.fillText(a.label, b.x + b.w / 2, b.y + b.h / 2);
    }
    g.textAlign = 'left'; g.textBaseline = 'top';
    this.wtex.needsUpdate = true;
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
