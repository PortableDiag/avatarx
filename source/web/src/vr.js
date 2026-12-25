// VR, through the browser's standard WebXR: the avatar stands on your floor at full size and looks
// at you. Talk is the way in, since a headset has no keyboard; a panel beside it shows the chat
// and has the buttons. Left stick walks, right stick turns, trigger presses.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { wrap, hexA, chamfer, hudFrame, rule, clip, hudKey, icon, drawWatch, liftCards, clearSockets } from './hud.js';

const PANEL_W = 0.9, PANEL_H = 0.75, PX = 720, PY = 600, PANEL_REACH = 1.6;
const WPANEL_W = 0.24, WPX = 560, WPY = 720;  // the watch's HUD: a bar, 4 rows of 2, and a pager
const PPANEL_W = 0.34, PPX = 900, PPY = 1000;
// Panels the watch opens (#4784 575: "additional panels that open up as needed ... We do have three dimensions"):
// each page from the watch's home is a panel of its own, placed round him at arm's length, beside the others.
const SIDE_FOLLOW = [[1, 0], [-1, 0], [0, 1], [2, 0], [-2, 0], [1, 1], [-1, 1]];  // beside the watch's menu: across, up
const SIDE_W = 0.27, SIDE_SLOTS = [[0.3, -0.08], [-0.3, -0.08], [0, 0.26], [0.58, 0.04], [-0.58, 0.04], [0.3, 0.3], [-0.3, 0.3]];  // what the watch projects over itself: the notifications

// The floor a pointing ray finds within 15 m, or null: a surface facing up (a ramp or a rounded tread up to 60°), or
// the tread behind a stair's riser where the ray meets the riser. Within 4 m of the height you stand at (`feet`), with
// room above it for a person when it is not the floor you are on.
// The way a camera looks, read from its world matrix as it stands. Never getWorldDirection on the headset's camera:
// that rebuilds its world matrix from its own pose alone (it has no parent), which drops the rig's place and turn
// until the next frame is drawn. Everything read after it then put him where he came into the room, not where he had
// moved to (#4784 756), and a turned rig gave the wrong way.
export function lookOf(cam, out = new THREE.Vector3()) {
  const e = cam.matrixWorld.elements;
  return out.set(-e[8], -e[9], -e[10]).normalize();
}

// reach: how far a jump may go. 15 m in a room; in a big outdoor room, as far as it is drawn (#3910 9290: "it looks
// like we're confined just to this couple houses": the ground 16 m and 107 m off that he pointed at was refused by
// the 15 m reach and the 4 m rise or drop). There, what he points through that is no surface (leaves, grass, glass)
// is looked through, and the ground may be any height: a hillside, the valley below.
// A room's own stop (#3910 9305: a window that is a real opening, with a street below it). Indoors a node named
// pane or panes ends the jump there, whatever it is made of: before, the stair rule took the sill just behind the
// glass for a tread. A node named blocker ends it anywhere, outdoors too (there glass is still looked through, so
// he can point out of a house's window at the yard).
const named = (o, re) => { for (let q = o; q; q = q.parent) if (re.test(q.name || '')) return true; return false; };
const BLOCKER = /(^|[_ -])blocker([_ -]|\d|$)/i, PANES = /(^|[_ -])(panes?|blocker)([_ -]|\d|$)/i;
// Rooms with such nodes: only there are the extra rays cast (forgetStops: a test has just added one).
const stopRooms = new WeakMap();
export const forgetStops = (room) => stopRooms.delete(room);
const hasStops = (room, re) => {
  let m = stopRooms.get(room);
  const now = performance.now();
  if (!m || now - m.at > 2000) {  // the room's group outlives a change of room: look again now and then (its nodes, not its triangles)
    m = { at: now, panes: false, blocker: false };
    room.traverse((o) => { const n = o.name || ''; if (PANES.test(n)) m.panes = true; if (BLOCKER.test(n)) m.blocker = true; });
    stopRooms.set(room, m);
  }
  return re === BLOCKER ? m.blocker : m.panes;
};
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
export function floorAt(room, ray, feet = 0, reach = 15) {
  const wide = reach > 15;
  if (wide) ray.far = reach;
  const first = wide ? ray.intersectObject(room, true).find((h) => named(h.object, BLOCKER) || standable(h)) : ray.intersectObject(room, true)[0];
  const re = wide ? BLOCKER : PANES;
  if (!first || first.distance >= reach || !first.face || named(first.object, re)) return null;
  const up = (h, dir) => { const n = h.face.normal.clone().transformDirection(h.object.matrixWorld); return dir && n.dot(dir) > 0 ? -n.y : n.y; };
  let hit = up(first, ray.ray.direction) > 0.5 ? first : null;
  if (!hit && Math.abs(up(first)) < 0.35) {
    // A riser: the tread is just past it and a little higher.
    const flat = ray.ray.direction.clone().setY(0);
    if (flat.lengthSq() > 1e-6) {
      const over = first.point.clone().addScaledVector(flat.normalize(), 0.06);
      const t = new THREE.Raycaster(over.clone().setY(first.point.y + 0.6), new THREE.Vector3(0, -1, 0), 0, 0.7).intersectObject(room, true)[0];
      if (t?.face && up(t, DOWN) > 0.5 && !named(t.object, re)) hit = t;
    }
  }
  if (!hit || (!wide && Math.abs(hit.point.y - feet) > 4)) return null;
  // No standing against the glass: a sill reached by its side edge is not a place, with the pane at his chest.
  if (hasStops(room, re)) {
    const chest = hit.point.clone().setY(hit.point.y + 1.0);
    for (const [x, z] of SIDES) { const n = new THREE.Raycaster(chest, new THREE.Vector3(x, 0, z), 0, 0.3).intersectObject(room, true)[0]; if (n && named(n.object, re)) return null; }
  }
  if (Math.abs(hit.point.y - feet) < 0.3) return hit;  // the floor you are on: as before
  const head = new THREE.Raycaster(hit.point.clone().setY(hit.point.y + 0.05), new THREE.Vector3(0, 1, 0), 0, 1.6).intersectObject(room, true)[0];
  return head ? null : hit;
}

// A place an enemy can stand, anywhere the ray reaches (the owner, 2026-12-13: "point across the map and spawn one,
// or spawn one in a building from down below"): the first up-facing surface along the ray, at any distance or
// height; a wall or a ceiling it meets first is looked past, however many there are.
// Only what can be stood on (#4784 757: "whatever I'm pointing at, however far away that is, not at some point
// between there and the air"): leaves, grass cards, glass and wire (cut-out or see-through materials) are no floor,
// nor is the sky's shell or anything hidden, so a treetop on the way no longer takes the enemy; and a line of trees
// used up the 12 surfaces it looked through, which left no ring at all past them.
// A room's photo backdrop (a node named dome, backdrop or panorama: Big Rock Lake's far shore is a picture 2.5 km off)
// is no place either: an enemy or he himself was put on the picture.
const skyish = (o) => { for (let q = o; q; q = q.parent) if (q.userData?.sky || /^(sky(box|dome)?|dome|backdrop|panorama)(_|\d|$)/i.test(q.name || '')) return true; return false; };
// Nor a wood drawn as solid shapes (the cartoon Big Rock Lake's `forest`: its trees are opaque blobs, so the cut-out
// rule does not see them): an enemy or he himself was put on the treetops.
const treetop = (o) => { for (let q = o; q; q = q.parent) if (/(^|[_ -])(forest|trees?|treeline|canopy|foliage|firs?|cedars?|hemlocks?|pines?|spruces?|oaks?|birch(es)?|maples?|snags?|saplings?)([_ -]|\d|$)/i.test(q.name || '')) return true; return false; };
export function standable(h) {
  if (!h.face || h.object.userData.ui) return false;
  for (let q = h.object; q; q = q.parent) if (!q.visible) return false;
  const m = Array.isArray(h.object.material) ? h.object.material[h.face.materialIndex ?? 0] : h.object.material;
  if (m && (m.transparent || m.alphaTest > 0 || m.depthWrite === false)) return false;
  return !skyish(h.object) && !treetop(h.object);
}
// Water drawn as a solid sheet (the cartoon Big Rock Lake's `water` and `lake_far`: opaque, flat, 200 m under the
// ledge) is no place to stand: aimed at the island's steep side the ray went on through it to the lake, and the
// enemy came in on the water "somewhere between here and the island" (#4784 810, the owner, three times).
const DOWN = new THREE.Vector3(0, -1, 0);
const WATER = /^(water|lake|sea|ocean|river|pond|lagoon)([_ -]|\d|$)/i;
const watery = (o) => { for (let q = o; q; q = q.parent) if (WATER.test(q.name || '')) return true; return false; };
// How far up the face met looks, as seen from the ray's side: a two-sided sheet wound the other way round (the
// cartoon island's top, read as a ceiling at -0.98 and so "not level", #4784 810) is the floor it looks like.
const upOf = (h, dir = DOWN) => { const n = h.face.normal.clone().transformDirection(h.object.matrixWorld); return n.dot(dir) > 0 ? -n.y : n.y; };
// The level ground nearest a point, within r of it: looked for straight down from above, on rings around the point.
// What is found is the top of whatever is there (a rock's top, not the lake bed under it), never water.
export function levelNear(room, at, r) {
  let best = null;
  const probe = (x, z) => {
    const h = new THREE.Raycaster(new THREE.Vector3(x, at.y + 2 * r + 10, z), DOWN, 0, 4 * r + 20).intersectObject(room, true).find(standable);
    if (!h || watery(h.object) || upOf(h) <= 0.5) return;
    const off = h.point.distanceTo(at);
    if (off > r || (best && off >= best.off)) return;
    // Room to stand, not a level chip on a cliff's face: level and about as high a pace away on every side.
    for (const [dx, dz] of [[0.7, 0], [-0.7, 0], [0, 0.7], [0, -0.7]]) {
      const n = new THREE.Raycaster(new THREE.Vector3(x + dx, h.point.y + 3, z + dz), DOWN, 0, 6).intersectObject(room, true).find(standable);
      if (!n || watery(n.object) || upOf(n) <= 0.5 || Math.abs(n.point.y - h.point.y) > 0.6) return;
    }
    best = { hit: h, off };
  };
  probe(at.x, at.z);
  for (let ring = 1.5; ring <= r; ring *= 1.6) {
    if (best && best.off < ring * 0.7) break;
    const n = ring < 10 ? 12 : 20;
    for (let i = 0; i < n; i++) probe(at.x + Math.cos(i / n * 2 * Math.PI) * ring, at.z + Math.sin(i / n * 2 * Math.PI) * ring);
  }
  return best;
}
// why (optional): { note } says what was done when the place is not the very point the ray met.
export function standAt(room, ray, why) {
  ray.far = 6000;
  const hits = ray.intersectObject(room, true);
  const i = hits.findIndex(standable);
  if (i < 0) { if (why) why.note = 'nothing solid that way'; return null; }
  const first = hits[i], nm = first.object.name || first.object.parent?.name || first.object.type;
  if (why) { why.at = first.point.clone(); why.far = first.distance; }
  if (watery(first.object)) { if (why) why.note = `water there (${nm} at ${first.distance.toFixed(0)} m): no place to stand`; return null; }
  const dir = ray.ray.direction;
  if (upOf(first, dir) > 0.5) return first;
  // A wall or a ceiling met first is looked past (a floor inside a building, from below): as far as 15 m past it.
  const past = hits.slice(i + 1).find((h) => standable(h) && (h.distance - first.distance > 15 || watery(h.object) || upOf(h, dir) > 0.5));
  if (past && past.distance - first.distance <= 15 && !watery(past.object)) return past;
  // A steep side (a cliff, the island's flank): the level ground nearest where he pointed, its top as a rule.
  const r = Math.min(120, Math.max(10, first.distance * 0.3)), near = levelNear(room, first.point, r);
  if (!near) { if (why) why.note = `too steep there (${nm} at ${first.distance.toFixed(0)} m) and no level ground within ${r.toFixed(0)} m of it`; return null; }
  const h = near.hit;
  if (why) why.note = `too steep where pointed (${nm} at ${first.distance.toFixed(0)} m): the level ground ${near.off.toFixed(1)} m from it`;
  return { ...h, distance: h.point.distanceTo(ray.ray.origin), moved: near.off };
}

export class VR {
  constructor({ renderer, scene, camera, onEnter, onExit, actions, lines, walk, doorstep, body, onPat, onWave, around, reach, mayTurn, onPoint, onGrab, onRelease, onUse, onNote, onButton, onMoved, pace, noWatchRay, face }) {
    Object.assign(this, { renderer, scene, camera, onEnter, onExit, actions, lines, walk, doorstep, body, onPat, onWave, around, reach, mayTurn, onPoint, onGrab, onRelease, onUse, onNote, onButton, onMoved, pace, noWatchRay, face });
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
    const look = { nebula: ['#0e1328', 0.9, true], dusk: ['#3b2650', 0.9, false], studio: ['#b4bccb', 1, false], black: ['#16181d', 0.95, false] }[name] || ['#141a2a', 0.85, false];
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
    // A tack of its own at this menu's top right corner (#4784 779: "the pin icon and functionality that is on the
    // watch should also be on the main UI, the one that floats around with the handlebar ... that way I can pin it as
    // well, separately"): on, this menu stays where it is in the room, whatever the watch's menu and its tack do.
    const ptack = document.createElement('canvas'); ptack.width = ptack.height = 128;
    this.panelPinTex = new THREE.CanvasTexture(ptack); this.panelPinTex.colorSpace = THREE.SRGBColorSpace;
    this.panelPinBtn = new THREE.Mesh(new THREE.PlaneGeometry(0.06, 0.06), new THREE.MeshBasicMaterial({ map: this.panelPinTex, transparent: true, side: THREE.DoubleSide, depthTest: false }));
    this.panelPinBtn.position.set(PANEL_W / 2 - 0.03, PANEL_H / 2 + 0.038, 0.005);
    this.panelPinBtn.renderOrder = 7; this.panelPinBtn.userData.ui = true;
    this.panel.add(this.panelPinBtn);
    this.panelPin = null; this.panelPinKey = { label: 'pin', fn: () => this.togglePanelPin() };
    this.drawTack(this.panelPinTex, false, false);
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
    // The menu in depth (#4784 576): the plate shows the picture with the items' places cleared; each item is a card
    // of its own, a part of the full picture (wctx), standing off the plate.
    const bc = document.createElement('canvas'); bc.width = WPX; bc.height = WPY;
    this.wbase = bc.getContext('2d');
    this.wbaseTex = new THREE.CanvasTexture(bc); this.wbaseTex.colorSpace = THREE.SRGBColorSpace;
    this.wcards = new THREE.Group(); this.wpanel.add(this.wcards); this.wcardList = [];
    // A tack at the menu's top right corner (#4784 766: "a pin button and icon, like a tack icon, on the top right of
    // the floating main UI to be able to stick it in various places in the world"): on, the menu stays where it is in
    // the room while he goes elsewhere; off, it is back over the watch.
    const tack = document.createElement('canvas'); tack.width = tack.height = 128;
    this.pinTex = new THREE.CanvasTexture(tack); this.pinTex.colorSpace = THREE.SRGBColorSpace;
    this.pinBtn = new THREE.Mesh(new THREE.PlaneGeometry(0.04, 0.04), new THREE.MeshBasicMaterial({ map: this.pinTex, transparent: true, side: THREE.DoubleSide, depthTest: false }));
    this.pinBtn.position.set(WPANEL_W / 2 - 0.02, WPANEL_W * WPY / WPX / 2 + 0.026, 0.004);
    this.pinBtn.renderOrder = 7; this.pinBtn.userData.ui = true;
    this.wpanel.add(this.pinBtn);
    this.pinned = null; this.pinKey = { label: 'pin', fn: () => this.togglePin() };
    this.drawPin();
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
    this.sides = [];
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
      con.addEventListener('selectstart', () => { this.lastHand = i; if (!this.picking && !this.hit(con) && this.onUse?.(i, this.gripOf(i), true)) { con.userData.using = true; return; } this.press(con); });
      con.addEventListener('selectend', () => { if (this.resizing?.con === con) { this.resizing = null; this.onUiScale?.(this.uiScale); return; } if (con.userData.using) { con.userData.using = false; this.onUse?.(i, this.gripOf(i), false); } });
      // The grip button: take a thing (onGrab), let go of it (onRelease).
      // On the menu, the grip takes the menu itself: it moves with your hand until you let go (#4784 313).
      con.addEventListener('squeezestart', () => {
        // A panel the watch opened: the grip takes it, where the ray or the hand is on it.
        const side = this.sideAt(con, i);
        if (side && !side.held) { side.held = con; con.attach(side.mesh); this.buzz(i, 0.3, 30); return; }
        if (!this.panelHeld && this.onPanel(con, i)) { this.panelHeld = { con, home: this.panel.parent }; this.panelGo = null; con.attach(this.panel); this.buzz(i, 0.3, 30); return; }
        this.onGrab?.(i, this.gripOf(i), this.rayFrom(con));
      });
      con.addEventListener('squeezeend', () => this.letGo(con, i));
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
    // The menu's bottom-right corner: held, the trigger resizes the menu and its panels (the ratio kept).
    if (this.wpanel.visible && !this.resizing) {
      const m = new THREE.Matrix4().extractRotation(con.matrixWorld);
      this.raycaster.ray.origin.setFromMatrixPosition(con.matrixWorld);
      this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(m);
      const h = this.raycaster.intersectObject(this.wpanel, false)[0];
      if (h?.uv && h.uv.x > 0.92 && h.uv.y < 0.125) {
        const mid = this.wpanel.getWorldPosition(new THREE.Vector3());
        this.resizing = { con, d0: Math.max(0.02, h.point.distanceTo(mid)), s0: this.uiScale || 1 };
        return;
      }
    }
    const b = this.hit(con);
    // The key lit the moment it is pressed, and what it does run only after that frame is shown: a press that showed
    // nothing until a slow action ended read as not taken, and he pressed again ten times (the owner, 2026-12-25).
    if (b) {
      const wrist = this.wbuttons.includes(b) || this.pbuttons.includes(b) || this.sides.some((sd) => sd.buttons.includes(b));
      if (wrist) this.onWristPress?.(b.label); this.onSurface?.(wrist ? 'wrist' : 'panel');
      this.pressed = { label: b.label, until: now + 350 }; this.wDrawn = ''; this.lastDrawn = '';
      const run = () => { b.fn(); this.lastDrawn = ''; this.wDrawn = ''; };
      if (!this.renderer.xr.isPresenting) run(); else (this.afterFrame ||= []).push({ run, at: this.vframe || 0 });
      return;
    }
    // Move armed (the panel's Move): the trigger on a floor takes you there (#4784 233).
    // A place being picked (where enemies come from): the floor the ray meets, to whoever asked.
    if (this.picking) {
      const why = {}, cb = this.picking, room = this.around?.(), hit = room && (this.pickFar ? standAt(room, this.raycaster, why) : floorAt(room, this.raycaster, this.rig.getWorldPosition(new THREE.Vector3()).y));
      this.picking = null; this.lastDrawn = '';
      const xyz = (v) => v.toArray().map((n) => n.toFixed(1)).join(', ');
      this.onNote?.('pick_ring', hit ? `picked ${hit.distance.toFixed(1)} m off on ${hit.object.name || hit.object.parent?.name || hit.object.type} at ${xyz(hit.point)}${why.note ? ` (${why.note})` : ''}` : `picked: no place${why.note ? ` (${why.note})` : ''}`);
      cb(hit ? hit.point.clone() : null, why.note || '', why);
      return;
    }
    // Move stays on until he turns it off on the watch: point and go, as often as he likes.
    if (this.moving) { if (this.goTo(this.raycaster)) return; }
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
    const hit = floorAt(room, ray, feet, this.reach?.() || 15);
    if (!hit) { this.onNote?.('vr_move', 'no floor where pointed'); return false; }
    const head = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
    const want = new THREE.Vector3(hit.point.x - head.x, hit.point.y - feet, hit.point.z - head.z);
    // The first thing the ray meets must be that floor (a wall in the way stops it), so no clamp: the stick's walk
    // limit would stop a jump at the table in between.
    const step = want;
    this.rig.position.add(step.applyAxisAngle(new THREE.Vector3(0, 1, 0), -(this.pivot?.rotation.y || 0)));
    this.onNote?.('vr_move', `to ${hit.point.toArray().map((v) => v.toFixed(2)).join(' ')}`);
    this.onMoved?.(hit.point);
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
    if (this.panelOff) return false;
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

  // The list a controller points at: one of the watch's panels, or the watch's own menu ('wrist'); else null.
  listUnder(con) {
    const m = new THREE.Matrix4().extractRotation(con.matrixWorld);
    const r = new THREE.Raycaster();
    r.ray.origin.setFromMatrixPosition(con.matrixWorld);
    r.ray.direction.set(0, 0, -1).applyMatrix4(m);
    for (const sd of this.sides) if (sd.mesh?.visible !== false && r.intersectObject(sd.mesh, false).length) return sd;
    if (this.wpanel?.visible && r.intersectObject(this.wpanel).length) return 'wrist';
    return null;
  }

  hit(con) {
    const m = new THREE.Matrix4().extractRotation(con.matrixWorld);
    this.raycaster.ray.origin.setFromMatrixPosition(con.matrixWorld);
    this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(m);
    if (this.ppanel.visible) {
      const pj = this.raycaster.intersectObject(this.ppanel)[0];
      if (pj?.uv) { const x = pj.uv.x * PPX, y = (1 - pj.uv.y) * PPY; return this.pbuttons.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || { label: '', fn: () => {} }; }
    }
    for (const sd of this.sides) {
      const h = this.raycaster.intersectObject(sd.mesh, false)[0];
      if (h?.uv) { const x = h.uv.x * WPX, y = (1 - h.uv.y) * WPY; return sd.buttons.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || { label: '', fn: () => {} }; }
    }
    if (this.wpanel.visible) {
      if (this.raycaster.intersectObject(this.pinBtn, false).length) return this.pinKey;
      // A card standing off the plate first: it is nearer.
      const c = this.raycaster.intersectObjects(this.wcards.children, true)[0];
      if (c) { const b = this.wbuttons.find((x) => x.label === c.object.userData.label); if (b) return b; }
      const w = this.raycaster.intersectObject(this.wpanel)[0];
      if (w?.uv) { const x = w.uv.x * WPX, y = (1 - w.uv.y) * WPY; return this.wbuttons.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || { label: '', fn: () => {} }; }
    }
    // The watch itself, from the other hand: a button like any other (it wins over a prop in that hand, and lights up
    // when the ray is on it), #4784 423.
    // Generously: the ray on any part of the watch, or passing within 9 cm of its middle from within arm's reach.
    // With Move on, a pull that just missed the 7 cm target went to the floor behind it, and he could not get to the
    // watch to turn Move off (#4784 774: "the click goes through the watch and just moves me").
    const onWatch = () => {
      if (this.raycaster.intersectObject(this.watchTarget, false).length) return true;
      // Its whole model by its bounds (a box round it, in its own space), not triangle by triangle: that was 8% of the
      // page's time with the watch on (both hands, every frame: the owner, 2026-12-25, "using it another 5 fps").
      if (this.watchRoot?.visible) {
        const W = this.watchRoot;
        if (!W.userData.box) { W.updateWorldMatrix(true, true); const inv = W.matrixWorld.clone().invert(), bx = new THREE.Box3(); W.traverse((o) => { if (o.isMesh && o.geometry) { o.geometry.boundingBox || o.geometry.computeBoundingBox(); bx.union(o.geometry.boundingBox.clone().applyMatrix4(inv.clone().multiply(o.matrixWorld))); } }); W.userData.box = bx; }
        const lr = this.raycaster.ray.clone().applyMatrix4(W.matrixWorld.clone().invert());
        if (!W.userData.box.isEmpty() && lr.intersectsBox(W.userData.box)) return true;
      }
      const c = this.watchTarget.getWorldPosition(new THREE.Vector3()), r = this.raycaster.ray, along = c.clone().sub(r.origin).dot(r.direction);
      return along > 0 && along < 1.2 && r.distanceToPoint(c) < 0.09;
    };
    // On the screen in first person the watch is Tab's: a shot or a swing low past the left wrist opened its menu
    // over the fight.
    if (this.watchTarget?.parent && this.wristAnchor && !this.noWatchRay?.() && onWatch()) {
      // Not from the hand that wears it. By which hand it is, where that is known: the old test, "the ray starts within
      // 20 cm of the watch", also threw out the other hand brought up close to press it, and with Move on that pull
      // went to the floor behind the watch, time after time (#4784 795: "every time I try to open the watch it just
      // moves me to whatever I'm pointing at behind the watch").
      const hand = con.userData?.hand, side = this.watchSide;
      const own = hand && side ? hand === side : this.wristAnchor.getWorldPosition(new THREE.Vector3()).distanceTo(this.raycaster.ray.origin) < 0.2;
      if (!own) return this.watchButton;
    }
    if (this.panelOff) return null;
    if (this.raycaster.intersectObject(this.panelPinBtn, false).length) return this.panelPinKey;
    const h = this.raycaster.intersectObject(this.panel)[0];
    if (!h?.uv) return null;
    const x = h.uv.x * PX, y = (1 - h.uv.y) * PY;
    return this.buttons.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) || null;
  }

  // The grip let go: a panel or the menu held in that hand is put down; else a thing held is let go (onRelease).
  letGo(con, i) {
    const held = this.sides.find((x) => x.held === con);
    // Put down where he moved it, as a place beside the menu (the owner, 2026-12-12: Room and Me "detach ... I can
    // walk away and they float in place"): it goes with the watch from there.
    if (held) {
      this.world.attach(held.mesh); held.held = null;
      const f = this.sideFrame(), at = held.mesh.getWorldPosition(new THREE.Vector3());
      if (f) { const d = at.sub(f.base); held.offset = [d.dot(f.right), d.y, d.dot(f.flat)]; }
      return;
    }
    if (this.panelHeld?.con === con) { this.panelHeld.home.attach(this.panel); this.panelHeld = null; this.panelMoved = true; if (this.panelPin) this.setPanelPin(); else this.keepPanelDist(); return; }
    this.onRelease?.(i, this.gripOf(i));
  }

  move(dt) {
    const session = this.renderer.xr.getSession();
    if (!session) return;
    // A hold whose grip is no longer down is put down (#4784 611: the menu "keeps moving with my hand": the grip's
    // release event did not come, and it stayed in his hand).
    const holders = [this.panelHeld?.con, ...this.sides.map((x) => x.held)].filter(Boolean);
    for (const con of holders) {
      const i = this.controllers.indexOf(con), src = [...session.inputSources].find((x) => x.handedness === con.userData.hand);
      const down = src?.gamepad?.buttons?.[1]?.pressed;
      if (down === false) { con.userData.gripUp = (con.userData.gripUp || 0) + dt; if (con.userData.gripUp > 0.15) { con.userData.gripUp = 0; this.letGo(con, i); } }
      else con.userData.gripUp = 0;
    }
    for (const src of session.inputSources) {
      // The face buttons (xr-standard 4: A/X, 5: B/Y) and the thumbstick pressed (3), on press (onButton): A parks what
      // the hand holds, B reloads a weapon, the stick turns its fire selector.
      const bs = src.gamepad?.buttons;
      if (bs && this.onButton) {
        const i = this.controllers.findIndex((c) => c.userData.hand === src.handedness);
        for (const [k, name] of [[4, 'a'], [5, 'b'], [3, 'stick']]) {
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
      // A touchpad beside a thumbstick (the Index's pressure pad, #4784 607: a thumb resting on it walked him off)
      // moves him only while it is pressed down; a controller with a touchpad alone, as before.
      const padOnly = axes.length < 4, padPressed = !!src.gamepad?.buttons?.[2]?.pressed;
      const pad = !stick && (padOnly || padPressed);
      const x = stick ? axes[2] : pad ? axes[0] : 0, y = stick ? axes[3] : pad ? axes[1] : 0;
      // Pointing at a list on the watch or one of its panels: the stick turns its pages, one a push, down for the next
      // (#4784 686: "I should be able to use the joystick to scroll up and down on a scrollable list"); it does not
      // walk or turn you meanwhile.
      const con = this.controllers.find((c) => c.userData.hand === src.handedness);
      const list = con && !this.panelHeld ? this.listUnder(con) : null;
      if (list) {
        if (Math.abs(y) > 0.6 && !con.userData.stickPaged) {
          con.userData.stickPaged = true;
          const d = y > 0 ? 1 : -1;
          if (list === 'wrist') { this.wPage = Math.max(0, (this.wPage || 0) + d); this.wDrawn = ''; }
          else { list.page = Math.max(0, (list.page || 0) + d); list.drawn = ''; }
          this.pagedByStick = (this.pagedByStick || 0) + 1;
        } else if (Math.abs(y) < 0.3) con.userData.stickPaged = false;
        // The right stick pushed sideways still turns him (#4784 790, the owner: "the right hand joystick should let
        // me turn when I push it left and right"): with panels open by the watch his aiming hand's ray crossed one
        // most of the time, and every push went to the list. Up and down page the list; sideways is the turn.
        if (!(src.handedness === 'right' && Math.abs(x) > Math.abs(y))) continue;
      } else if (con) con.userData.stickPaged = false;
      // Holding the menu: a stick pushes it out or pulls it in along your hand (#4784 411: it went only as far
      // as an arm reaches), 0.25 to 3 m; it does not walk or turn you meanwhile.
      if (this.panelHeld) {
        if (Math.abs(y) > 0.2) {
          const d = THREE.MathUtils.clamp(-this.panel.position.z - y * dt * 1.2, 0.25, 3);
          this.panel.position.z = -d;
        }
        continue;
      }
      // In a vehicle the sticks drive it (vehicle.js): no walk, no snap turn.
      if (this.drive?.(src.handedness, x, y)) continue;
      if (src.handedness === 'left' && Math.hypot(x, y) > 0.2) {
        // From the matrix itself: getWorldDirection works it out again without the rig's and the room's turn.
        const e = this.renderer.xr.getCamera().matrixWorld.elements;
        const dir = new THREE.Vector3(-e[8], 0, -e[10]);
        dir.y = 0; dir.normalize();
        const side = new THREE.Vector3(-dir.z, 0, dir.x);
        // Its pace: 1.4 m/s, times what the screen's first person asks (a sprint, a crouch: fps.js).
        const v = 1.4 * (this.pace?.() || 1);
        const step = new THREE.Vector3().addScaledVector(dir, -y * dt * v).addScaledVector(side, x * dt * v);
        const head = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
        const feet = this.rig.getWorldPosition(new THREE.Vector3()).y;
        const to = this.walk ? this.walk(head, step, feet) : step;
        this.rig.position.add(to.applyAxisAngle(new THREE.Vector3(0, 1, 0), -this.pivot.rotation.y));
      }
      if (src.handedness === 'right') {
        if (Math.abs(x) > 0.6 && !this.turned) {
          // About his own head, not the middle of his real room (#4784 793, the owner: "when I try to turn, it moves
          // me to a different location instead"): the rig turns about its origin, and he seldom stands on it, so a
          // turn swung him a step or more aside. His head stays where it is; only the way he faces changes.
          const par = this.rig.parent, cam = this.renderer.xr.getCamera();
          par?.updateMatrixWorld(true); this.rig.updateMatrixWorld(true);
          const inRig = this.rig.worldToLocal(new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld)).multiply(this.rig.scale); inRig.y = 0;
          const before = inRig.clone().applyEuler(this.rig.rotation);
          { const r = this.around?.(); this.rig.updateMatrixWorld(true); r?.updateMatrixWorld(true); const d = new THREE.Vector3(0, 0, -1).applyQuaternion(this.rig.getWorldQuaternion(new THREE.Quaternion())); if (r) d.transformDirection(new THREE.Matrix4().copy(r.matrixWorld).invert()); this.lastFacing = Math.round(Math.atan2(-d.x, -d.z) * 180 / Math.PI); }
          this.rig.rotation.y -= Math.sign(x) * Math.PI / 6;
          const after = inRig.clone().applyEuler(this.rig.rotation);
          this.rig.position.add(before.sub(after));
          this.turned = true; this.turns = (this.turns || 0) + 1; this.onTurn?.();
          // Which way it went, in the room (#4784 890/891, the owner: in move mode "I press left and I turn right ... not
          // constant"): the stick, his facing in the room before and after, and what else was on. Not seen in the
          // emulator; this says it the next time.
          { const r = this.around?.(), yawIn = (q) => { const d = new THREE.Vector3(0, 0, -1).applyQuaternion(q); if (r) d.transformDirection(new THREE.Matrix4().copy(r.matrixWorld).invert()); return Math.round(Math.atan2(-d.x, -d.z) * 180 / Math.PI); };
            const was = this.lastFacing ?? null; this.rig.updateMatrixWorld(true); r?.updateMatrixWorld(true);
            const now = yawIn(this.rig.getWorldQuaternion(new THREE.Quaternion()));
            this.onNote?.('vr_turn', `stick ${x > 0 ? 'right' : 'left'} ${x.toFixed(2)}: facing ${now} deg in the room (was ${was ?? '?'}), pivot ${Math.round(this.pivot.rotation.y * 180 / Math.PI)}${this.moving ? ', move on' : ''}${this.drive ? '' : ''}`);
            this.lastFacing = now; }
        }
        if (Math.abs(x) < 0.3) this.turned = false;
      }
    }
  }

  // Hidden by him (Hide panel), or on the screen in first person with Tab's menu shut (the owner, 2026-12-19: "its
  // hard to operate the floating ui": the panel floated before him in FPS; Tab brings it with the watch's menu).
  get panelOff() { return this.panelHidden || !!this.noWatchRay?.(); }
  draw() {
    this.panel.visible = !this.panelOff;
    if (this.panelOff) return;
    const all = this.actions();
    // Buttons with a picture (a photo, a video's frame) are tiles in a grid at the top, 3 to a row (#4784 216: names
    // told him nothing); the rest are the usual buttons below.
    const allTiles = all.filter((a) => a.image), acts = all.filter((a) => !a.image);
    // Six tiles a page, with page keys among the buttons (the owner, 2026-12-18: the Enemies page has to list all of
    // them; it drew the first six and no way to the rest). A new list starts at its first page.
    const tkey = allTiles.map((a) => a.label).join('\n');
    if (tkey !== this.tileKey) { this.tileKey = tkey; this.tilePage = 0; }
    const tpages = Math.max(1, Math.ceil(allTiles.length / 6));
    this.tilePage = Math.min(Math.max(0, this.tilePage || 0), tpages - 1);
    const tiles = allTiles.slice(this.tilePage * 6, this.tilePage * 6 + 6);
    if (tpages > 1) {
      const turn = (d) => () => { this.tilePage = (this.tilePage + d + tpages) % tpages; this.lastDrawn = ''; };
      acts.unshift({ label: '◀ page', fn: turn(-1) }, { label: `page ${this.tilePage + 1} / ${tpages} ▶`, fn: turn(1) });
    }
    const lines = tiles.length ? [] : this.lines();
    const stamp = JSON.stringify([this.tilePage, all.map((a) => [a.label, !!a.image?.complete || !!a.image?.width]), lines, this.hover?.label, this.face?.()?.dataset?.id ?? null, this.face?.()?.dataset?.n ?? null]);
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
    // The agent's words with its face beside them (#4784 738), a small round picture at the start of each.
    const face = this.face?.();
    for (const l of lines.slice().reverse()) {
      const pic = face && l.role.includes('assistant'), tx = pic ? 96 : 30;
      const wrapped = wrap(g, l.text, PX - tx - 30).slice(-5);
      y -= Math.max(wrapped.length * 32, pic ? 58 : 0) + 12;
      if (y < 16) break;
      if (pic) {
        g.save(); g.beginPath(); g.arc(24 + 28, y + 28, 28, 0, Math.PI * 2); g.clip();
        // Its middle square (an own picture may be any shape).
        try { const fw = face.naturalWidth || face.width, fh = face.naturalHeight || face.height, q = Math.min(fw, fh); g.drawImage(face, (fw - q) / 2, (fh - q) / 2, q, q, 24, y, 56, 56); } catch { /* not drawable */ }
        g.restore();
        g.strokeStyle = '#22D3EE'; g.lineWidth = 2; g.beginPath(); g.arc(24 + 28, y + 28, 28, 0, Math.PI * 2); g.stroke();
      }
      g.fillStyle = l.role.includes('user') ? '#22D3EE' : '#E6EDF7';
      wrapped.forEach((t, i) => g.fillText(t, tx, y + i * 32 + (pic && wrapped.length === 1 ? 12 : 0)));
    }
    this.buttons = [];
    const TW = (PX - 48 - 2 * 12) / 3, TH = Math.round(TW * 0.75);
    for (const [k, a] of tiles.entries()) {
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
      // The name under every picture; a caption (boss, target) is a tag on its corner, never in place of the name
      // (#4784 851/861: the Shrimp Drone read "Target", Calibur and the Destroyer read "Boss").
      g.fillText(a.label, b.x + TW / 2, b.y + TH + 6);
      if (a.caption) {
        g.font = '600 16px system-ui, sans-serif';
        const t = String(a.caption).slice(0, 14), w = g.measureText(t).width + 16;
        g.fillStyle = 'rgba(120,20,30,0.85)'; g.beginPath(); g.roundRect(b.x + TW - w - 6, b.y + 6, w, 26, 8); g.fill();
        g.fillStyle = '#fff'; g.fillText(t, b.x + TW - w / 2 - 6, b.y + 10);
      }
      this.tileText = (this.tileText || []).slice(-40).concat([a.label]);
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

  // A panel the watch opens: its own canvas and plane, put in the first free place round him (beside the watch's
  // menu, to the right, the left, above, further out), turned to his eyes; where he moves it, it stays.
  addSide() {
    const c = document.createElement('canvas'); c.width = WPX; c.height = WPY;
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(SIDE_W, SIDE_W * WPY / WPX), new THREE.MeshBasicMaterial({ map: tex, transparent: true, side: THREE.DoubleSide }));
    mesh.userData.ui = true; mesh.renderOrder = 5;
    const used = new Set(this.sides.map((x) => x.slot)), slot = SIDE_SLOTS.findIndex((_, k) => !used.has(k));
    const sd = { mesh, ctx: c.getContext('2d'), tex, slot: slot < 0 ? this.sides.length : slot, stack: [], page: 0, buttons: [], drawn: '', menu: null, nav: null, held: null };
    // Its place: from the eyes, 55 cm ahead, by its slot across and up.
    const cam = this.renderer.xr.getCamera(), eye = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    const f = lookOf(cam); f.y = 0; if (f.lengthSq() < 1e-6) f.set(0, 0, -1); f.normalize();
    const right = new THREE.Vector3(-f.z, 0, f.x), [dx, dy] = SIDE_SLOTS[sd.slot % SIDE_SLOTS.length], ring = Math.floor(sd.slot / SIDE_SLOTS.length);
    const at = eye.clone().addScaledVector(f, 0.55 + ring * 0.15).addScaledVector(right, dx).add(new THREE.Vector3(0, dy - 0.18, 0));
    this.world.add(mesh); this.world.updateMatrixWorld(true);
    mesh.position.copy(this.world.worldToLocal(at));
    this.sides.push(sd);
    return sd;
  }
  removeSide(sd) {
    const k = this.sides.indexOf(sd);
    if (k < 0) return;
    this.sides.splice(k, 1);
    sd.mesh.removeFromParent(); sd.mesh.geometry.dispose(); sd.mesh.material.dispose(); sd.tex.dispose();
  }
  sideAt(con, i) {
    if (!this.sides.length) return null;
    const m = new THREE.Matrix4().extractRotation(con.matrixWorld);
    this.raycaster.ray.origin.setFromMatrixPosition(con.matrixWorld);
    this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(m);
    const hitOne = this.sides.find((sd) => this.raycaster.intersectObject(sd.mesh, false).length);
    if (hitOne) return hitOne;
    const g = this.gripOf(i), at = g && new THREE.Vector3().setFromMatrixPosition(g.matrixWorld);
    return at ? this.sides.find((sd) => { const l = sd.mesh.worldToLocal(at.clone()); return Math.abs(l.z) < 0.12 && Math.abs(l.x) < SIDE_W / 2 + 0.05 && Math.abs(l.y) < SIDE_W * WPY / WPX / 2 + 0.05; }) : null;
  }
  drawSide(sd) {
    // A panel that draws itself (the chat and its keyboard, #4784 687).
    if (sd.custom) {
      const hover = this.hover?.label || '';
      const stamp = sd.custom.stamp(hover);
      if (stamp === sd.drawn) return;
      sd.drawn = stamp;
      sd.buttons = sd.custom.draw(sd.ctx, WPX, WPY, { color: this.wristColor || '#7fe3ff', hover, close: () => this.removeSide(sd) });
      sd.tex.needsUpdate = true;
      return;
    }
    const m = sd.menu; if (!m) return;
    const style = ['fan', 'ring'].includes(this.wristStyle) ? 'tiles' : this.wristStyle;   // a page to read: rows or tiles
    const stamp = JSON.stringify([m.items.map((a) => [a.label, a.caption, a.badge, a.on, a.icon, !!(a.image && (a.image.tagName === 'CANVAS' ? a.image.width : a.image.complete && a.image.naturalWidth))]), m.title, sd.page, !!sd.nav?.back, this.hover?.label, this.wristColor, style]);
    if (stamp === sd.drawn) return;
    sd.drawn = stamp;
    const out = drawWatch(sd.ctx, WPX, WPY, { noGrip: true, style, items: m.items, nav: sd.nav || {}, title: m.title, time: this.wristTitle?.() || '', page: sd.page, color: this.wristColor || '#7fe3ff', hover: this.hover?.label, pressed: this.pressed && performance.now() < this.pressed.until ? this.pressed.label : null, turn: (p) => { sd.page = p; sd.drawn = ''; this.drawSide(sd); } });
    sd.buttons = out.buttons; sd.page = out.page;
    sd.tex.needsUpdate = true;
  }
  stepSides() {
    if (!this.sides.length) return;
    const eye = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
    // Each goes with the watch (the owner, 2026-12-12: the Enemies panel "doesn't move with the rest of the watch"):
    // beside its menu by its slot (right, left, above, then further out), unless he has put it somewhere himself.
    const ui = this.uiScale || 1, sw = SIDE_W * ui + 0.02, sh = SIDE_W * WPY / WPX * ui + 0.02;
    const f = this.sideFrame(), base = f?.base, right = f?.right, flat = f?.flat, menuOn = this.wpanel.visible;
    const menuW = menuOn ? WPANEL_W * ui : 0.06;
    for (const sd of this.sides) {
      sd.mesh.scale.setScalar(ui);
      if (base && !sd.held && sd.offset) {
        const at = base.clone().addScaledVector(right, sd.offset[0]).add(new THREE.Vector3(0, sd.offset[1], 0)).addScaledVector(flat, sd.offset[2]);
        this.world.updateMatrixWorld(true);
        sd.mesh.position.copy(sd.mesh.parent.worldToLocal(at));
      } else if (base && !sd.held) {
        const [cx, cy] = SIDE_FOLLOW[sd.slot % SIDE_FOLLOW.length];
        const dx = cx === 0 ? 0 : Math.sign(cx) * (menuW / 2 + 0.02 + SIDE_W * ui / 2 + (Math.abs(cx) - 1) * sw);
        const at = base.clone().addScaledVector(right, dx).add(new THREE.Vector3(0, cy * sh, 0));
        this.world.updateMatrixWorld(true);
        sd.mesh.position.copy(sd.mesh.parent.worldToLocal(at));
      }
      if (!sd.held) sd.mesh.lookAt(eye);
      this.drawSide(sd);
    }
  }

  // Picking a place on the floor: a red ring where the pointing hand's ray meets it, and what to do written over the
  // ring, so he sees it is waiting for the trigger.
  stepPick() {
    // Move on: the same ring (blue) where the trigger would take him, so he sees what can be reached before he pulls.
    const move = !this.picking && this.moving && !this.hover;
    if (!this.picking && !move) { if (this.pickRing) this.pickRing.visible = false; return; }
    if (!this.pickRing) {
      this.pickRing = new THREE.Group();
      // Drawn over the ground it lies on: far off, a ring 2 cm above a hillside lost to the depth buffer (it "only
      // appears at a certain distance", #4784 757).
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.42, 40), new THREE.MeshBasicMaterial({ color: 0xff3b4d, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false, depthTest: false, fog: false, toneMapped: false }));
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.02; ring.renderOrder = 9;
      const c = document.createElement('canvas'); c.width = 1024; c.height = 128;
      const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, toneMapped: false }));
      tag.scale.set(1.6, 0.2, 1); tag.position.y = 0.9; tag.userData.canvas = c;
      this.pickRing.add(ring, tag);
      this.pickRing.traverse((o) => { o.userData.ui = true; o.raycast = () => {}; });
      this.scene.add(this.pickRing);
    }
    this.pickRing.children[0].material.color.setHex(move ? 0x22d3ee : 0xff3b4d);
    const tag = this.pickRing.children[1], text = move ? 'Pull the trigger to go here' : this.pickHint || 'Point at the floor and pull the trigger';
    if (tag.userData.text !== text) {
      const c = tag.userData.canvas, g = c.getContext('2d');
      g.clearRect(0, 0, c.width, c.height); g.fillStyle = 'rgba(8,10,16,0.85)'; g.beginPath(); g.roundRect(4, 4, c.width - 8, c.height - 8, 30); g.fill();
      g.fillStyle = '#ffffff'; g.font = '600 52px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, c.width / 2, c.height / 2 + 2);
      tag.material.map.needsUpdate = true; tag.userData.text = text;
    }
    const room = this.around?.(), con = this.controllers[this.lastHand ?? 1];
    const feet = this.rig.getWorldPosition(new THREE.Vector3()).y;
    const hit = room && con && (move ? floorAt(room, this.rayFrom(con), feet, this.reach?.() || 15)
      : this.pickFar ? standAt(room, this.rayFrom(con)) : floorAt(room, this.rayFrom(con), feet));
    this.pickRing.visible = !!hit; this.pickRing.userData.mode = move ? 'move' : 'pick';
    // What the ring is doing while he points, every 2 s, for a report of "it stops 20 feet off" (#4784 771) that the
    // emulator does not show: how far it lies and on what, or what the ray met where there is no ring.
    if (!move && room && con && performance.now() - (this.pickTold || 0) > 2000) {
      this.pickTold = performance.now();
      const ray = this.rayFrom(con), down = (-Math.asin(Math.max(-1, Math.min(1, ray.ray.direction.y))) * 180 / Math.PI).toFixed(1);
      const nm = (o) => o.name || o.parent?.name || o.type;
      if (hit) this.onNote?.('pick_ring', `ring ${hit.distance.toFixed(1)} m off on ${nm(hit.object)}, hand aimed ${down} deg down`);
      else {
        ray.far = 6000;
        const met = ray.intersectObject(room, true).slice(0, 4).map((h) => `${nm(h.object)} at ${h.distance.toFixed(1)} m (${!standable(h) ? 'no floor' : watery(h.object) ? 'water' : upOf(h, ray.ray.direction) > 0.5 ? 'level' : 'not level'})`);
        this.onNote?.('pick_ring', `no ring, hand aimed ${down} deg down: ${met.join(', ') || 'nothing that way'}`);
      }
    }
    if (hit) {
      this.pickRing.position.copy(hit.point);
      // Far off, the ring and its words grow so they can still be seen (a 0.4 m ring 80 m away is a dot).
      const eye = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
      this.pickRing.scale.setScalar(Math.max(1, hit.point.distanceTo(eye) / 8));
      this.pickRing.userData.at = hit.point.toArray();
    }
  }
  // Where the panels beside the menu are reckoned from: the menu's middle (with it closed, clear over the watch's
  // face), his right and the way to his eyes, on the level.
  sideFrame() {
    const eye = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
    const ui = this.uiScale || 1, sh = SIDE_W * WPY / WPX * ui + 0.02, menuOn = this.wpanel.visible;
    const base = menuOn ? this.wpanel.getWorldPosition(new THREE.Vector3()) : this.wristAnchor?.getWorldPosition(new THREE.Vector3());
    if (!base) return null;
    if (!menuOn) base.y += 0.16 + sh / 2;   // a ray at the watch must still reach it
    const flat = eye.clone().sub(base); flat.y = 0; if (flat.lengthSq() < 1e-6) flat.set(0, 0, 1); flat.normalize();
    return { base, flat, right: new THREE.Vector3(flat.z, 0, -flat.x) };
  }
  // Dragging the menu's corner: the ray's distance from the menu's middle, on the menu's plane, against where it began.
  stepResize() {
    const r = this.resizing;
    if (!r) return;
    const m = new THREE.Matrix4().extractRotation(r.con.matrixWorld);
    const o = new THREE.Vector3().setFromMatrixPosition(r.con.matrixWorld), d = new THREE.Vector3(0, 0, -1).applyMatrix4(m);
    const n = new THREE.Vector3(0, 0, 1).applyQuaternion(this.wpanel.getWorldQuaternion(new THREE.Quaternion()));
    const mid = this.wpanel.getWorldPosition(new THREE.Vector3());
    const hit = new THREE.Ray(o, d).intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, mid), new THREE.Vector3());
    if (hit) this.uiScale = THREE.MathUtils.clamp(r.s0 * hit.distanceTo(mid) / r.d0, 0.5, 1.7);
  }
  // The tack: grey with the menu over the watch, lit and upright with it pinned in the room.
  drawPin(hover = false) {
    this.drawTack(this.pinTex, !!this.pinned, hover);
    this.pinDrawn = `${!!this.pinned}${hover}${this.wristColor || '#7fe3ff'}`;
  }
  drawTack(tex, on, hover) {
    const c = tex.image, g = c.getContext('2d'), col = this.wristColor || '#7fe3ff';
    g.clearRect(0, 0, 128, 128);
    g.fillStyle = on ? col : 'rgba(8,10,16,0.85)'; g.strokeStyle = hover ? '#ffffff' : col; g.lineWidth = hover ? 8 : 5;
    g.beginPath(); g.arc(64, 64, 56, 0, Math.PI * 2); g.fill(); g.stroke();
    g.save(); g.translate(64, 64); g.rotate(on ? 0 : Math.PI / 5);
    g.fillStyle = g.strokeStyle = on ? '#0a0f18' : '#ffffff'; g.lineWidth = 6; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.roundRect(-20, -38, 40, 11, 5); g.fill();                                    // the head
    g.beginPath(); g.moveTo(-11, -27); g.lineTo(11, -27); g.lineTo(15, -2); g.lineTo(-15, -2); g.closePath(); g.fill();   // the body
    g.beginPath(); g.roundRect(-26, -2, 52, 9, 4); g.fill();                                      // the collar
    g.beginPath(); g.moveTo(0, 7); g.lineTo(0, 40); g.stroke();                                   // the needle
    g.restore();
    tex.needsUpdate = true;
  }
  // The floating menu's own tack. Pinned: where the menu is now, in the room's own frame, until he pulls the tack
  // again or changes room; he can still take it by its handle and set it down somewhere else, where it stays.
  togglePanelPin() {
    if (this.panelPin) { this.panelPin = null; this.panelForce = true; this.panelGo = null; } else this.setPanelPin();   // unpinned: it comes to him at once
    this.onNote?.('menu', this.panelPin ? 'menu pinned where it is' : 'menu unpinned: it follows you again');
  }
  setPanelPin() {
    const room = this.around?.() || this.scene; room.updateMatrixWorld(true); this.panel.updateMatrixWorld(true);
    this.panelGo = null;
    this.panelPin = { room, at: room.worldToLocal(this.panel.getWorldPosition(new THREE.Vector3())),
      turn: room.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(this.panel.getWorldQuaternion(new THREE.Quaternion())) };
  }
  // Pinned: where the menu is now, kept in the room's own frame (the room moves round the agent as it walks: the menu
  // stays on its wall). Unpinned: over the watch again on the next frame.
  togglePin() {
    if (this.pinned) this.pinned = null;
    else {
      const room = this.around?.() || this.scene; room.updateMatrixWorld(true); this.wpanel.updateMatrixWorld(true);
      this.pinned = { room, at: room.worldToLocal(this.wpanel.getWorldPosition(new THREE.Vector3())),
        turn: room.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(this.wpanel.getWorldQuaternion(new THREE.Quaternion())) };
    }
    this.drawPin(); this.lastDrawn = '';
    this.onNote?.('watch_hud', this.pinned ? 'menu pinned where it is' : 'menu unpinned: back over the watch');
  }

  // The watch's HUD: shown while it has a menu and the watch shows; just over the watch, turned to your eyes.
  stepWrist() {
    this.stepSides();
    this.stepCards();
    this.stepPick();
    // Hidden while the FPS view's flat menu shows the same thing.
    const on = !!(this.wristMenu && this.wristAnchor) && !this.wristHide;
    this.wpanel.visible = on;
    // Closed, or another room: the pin is let go (opened again, the menu is over the watch, never left behind).
    if (this.pinned && (!on || (this.around?.() || this.scene) !== this.pinned.room)) { this.pinned = null; this.drawPin(); }
    if (!on) { this.ppanel.visible = false; return; }
    const pinHover = this.hover === this.pinKey, pinKey = `${!!this.pinned}${pinHover}${this.wristColor || '#7fe3ff'}`;
    if (this.pinDrawn !== pinKey) this.drawPin(pinHover);
    const eye = new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
    const a = this.wristAnchor.getWorldPosition(new THREE.Vector3());
    const to = eye.clone().sub(a); to.y = 0; if (to.lengthSq() < 1e-6) to.set(0, 0, 1);
    const ui = this.uiScale || 1;
    this.wpanel.scale.setScalar(ui);
    const go = a.addScaledVector(to.normalize(), -0.02); go.y += 0.05 + ui * WPANEL_W * WPY / WPX / 2;
    this.wpanel.parent.updateMatrixWorld(true);
    if (this.pinned) {
      const pr = this.pinned.room; pr.updateMatrixWorld(true);
      this.wpanel.position.copy(this.wpanel.parent.worldToLocal(pr.localToWorld(this.pinned.at.clone())));
      this.wpanel.quaternion.copy(this.wpanel.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(pr.getWorldQuaternion(new THREE.Quaternion())).multiply(this.pinned.turn));
      this.wpanel.updateMatrixWorld(true);
    } else {
      this.wpanel.position.copy(this.wpanel.parent.worldToLocal(go));
      this.wpanel.updateMatrixWorld(true);
      this.wpanel.lookAt(eye);
    }
    this.drawWrist();
    // The projection: over the HUD, a little further off, turned to your eyes.
    const pon = !!this.projection;
    this.ppanel.visible = pon;
    if (pon) {
      this.ppanel.scale.setScalar(ui);
      const hudTop = ui * WPANEL_W * WPY / WPX / 2, ph = ui * PPANEL_W * PPY / PPX;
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
    const time = this.wristTitle?.() || '';
    const stamp = JSON.stringify([all.map((a) => [a.label, a.caption, a.badge, a.on, a.icon, !!(a.image && (a.image.tagName === 'CANVAS' ? a.image.width : a.image.complete && a.image.naturalWidth))]), title, time, this.wPage, !!nav.back, nav.panelShown, this.hover?.label, this.wristColor, this.wristStyle, this.wristAgent]);
    if (stamp === this.wDrawn) return;
    this.wDrawn = stamp;
    const out = drawWatch(this.wctx, WPX, WPY, { style: this.wristStyle, items: all, nav, title, time, page: this.wPage, color: this.wristColor || '#7fe3ff', hover: this.hover?.label, pressed: this.pressed && performance.now() < this.pressed.until ? this.pressed.label : null,
      agent: this.wristAgent, turn: (p) => { this.wPage = p; this.wDrawn = ''; } });
    this.wbuttons = out.buttons; this.wPage = out.page;
    this.wtex.needsUpdate = true;
    this.liftWrist(all);
  }

  // The items as cards in depth, for the styles that have them; else the plate shows the whole picture.
  liftWrist(items) {
    const cards = liftCards(this.wristStyle, this.wbuttons, items, WPX, WPY, WPANEL_W);
    const key = JSON.stringify(cards.map((c) => [c.uv, c.pos, c.rot]));
    if (cards.length) {
      const g = this.wbase; g.clearRect(0, 0, WPX, WPY); g.drawImage(this.wctx.canvas, 0, 0);
      clearSockets(g, cards, this.wristColor || '#7fe3ff');
      // Nothing behind the keys: the plate keeps only its bar and pager, the keys float free in front of the eyes.
      const items = new Set(cards.map((c) => c.b.label)), rest = this.wbuttons.filter((b) => !items.has(b.label));
      const top = Math.max(0, ...rest.filter((b) => b.y < WPY * 0.25).map((b) => b.y + b.h)) + 8;
      const bot = Math.min(WPY, ...rest.filter((b) => b.y > WPY * 0.7).map((b) => b.y)) - 8;
      if (bot > top) {
        g.clearRect(0, top, WPX, bot - top);
        for (const b of rest.filter((x) => x.y >= top && x.y + x.h <= bot)) g.drawImage(this.wctx.canvas, b.x, b.y, b.w, b.h, b.x, b.y, b.w, b.h);
      }
      this.wbaseTex.needsUpdate = true;
    }
    this.wpanel.material.map = cards.length ? this.wbaseTex : this.wtex;
    this.wcardList = cards;
    if (key === this.wcardKey) return;
    this.wcardKey = key;
    for (const m of [...this.wcards.children]) { m.traverse((o) => o.geometry?.dispose()); m.removeFromParent(); }
    // Each key a solid thing of its own (the owner, 2026-12-12: "a detached floating 3D control, not a popup
    // storybook"): a rounded glass block 8 mm deep, its face the key as drawn, a glow of his colour behind its edge;
    // pointed at, it comes forward to meet the ray.
    const color = new THREE.Color(this.wristColor || '#7fe3ff'), D = 0.008;
    this.wcardBody ||= new THREE.MeshStandardMaterial({ color: 0x0b1220, metalness: 0.3, roughness: 0.25, transparent: true, opacity: 0.92 });
    this.wcardGlow ||= new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.35, depthWrite: false, toneMapped: false });
    this.wcardGlow.color.copy(color);
    for (const c of cards) {
      const [w, h] = c.size, grp = new THREE.Group();
      const body = new THREE.Mesh(new RoundedBoxGeometry(w, h, D, 3, Math.min(w, h) * 0.12), this.wcardBody);
      const geo = new THREE.PlaneGeometry(w * 0.96, h * 0.96), uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) ? c.uv[2] : c.uv[0], uv.getY(i) ? 1 - c.uv[1] : 1 - c.uv[3]);
      const face = new THREE.Mesh(geo, this.wcardMat ||= new THREE.MeshBasicMaterial({ map: this.wtex, transparent: true, toneMapped: false }));
      face.position.z = D / 2 + 0.0004;
      const glow = new THREE.Mesh(new THREE.PlaneGeometry(w + 0.006, h + 0.006), this.wcardGlow);
      glow.position.z = -D / 2 - 0.0008;
      grp.add(glow, body, face);
      grp.position.set(...c.pos); grp.rotation.set(c.rot[0], c.rot[1], 0, 'YXZ');
      grp.userData = { ui: true, label: c.b.label, base: new THREE.Vector3(...c.pos), lift: 0 };
      for (const o of [body, face, glow]) { o.userData.ui = true; o.userData.label = c.b.label; o.renderOrder = 6; }
      this.wcards.add(grp);
    }
  }
  // The keys' motion: the one pointed at comes 1.2 cm forward and grows a little, the others settle back.
  stepCards(dt = 0.016) {
    const on = this.hover?.label;
    for (const g of this.wcards.children) {
      const want = g.userData.label === on ? 1 : 0;
      g.userData.lift += (want - g.userData.lift) * Math.min(1, dt * 14);
      const l = g.userData.lift;
      g.position.copy(g.userData.base); g.position.z += 0.012 * l;
      g.scale.setScalar(1 + 0.08 * l);
    }
    if (this.wcardGlow) this.wcardGlow.opacity = 0.3 + 0.25 * Math.max(0, ...this.wcards.children.map((g) => g.userData.lift));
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

  // The room was moved under him (the agent walked: the room slides, he is carried with it). What he has put up
  // around him goes with HIM (#4784 758): the menu and the side panels kept their place by the agent, so they
  // slid off as it walked. m: the move, in the world.
  carry(m) {
    const a = new THREE.Matrix4(), inv = new THREE.Matrix4(), s = new THREE.Vector3();
    const put = (o) => {
      if (!o?.parent || o.parent !== this.world) return;   // in his hand: it is on the rig already
      o.parent.updateWorldMatrix(true, false); o.updateMatrix();
      inv.copy(o.parent.matrixWorld).invert();
      a.multiplyMatrices(o.parent.matrixWorld, o.matrix).premultiply(m).premultiply(inv);
      const keep = o.scale.clone(); a.decompose(o.position, o.quaternion, s); o.scale.copy(keep); o.updateMatrixWorld(true);
    };
    put(this.panel);
    for (const sd of this.sides) put(sd.mesh);
    if (this.panelGo && this.panel?.parent) {
      const p = this.panel.parent;
      this.panelGo.copy(p.worldToLocal(p.localToWorld(this.panelGo.clone()).applyMatrix4(m)));
    }
  }

  followPanel(dt) {
    const pk = `${!!this.panelPin}${this.hover === this.panelPinKey}${this.wristColor || '#7fe3ff'}`;
    if (this.panelPinDrawn !== pk) { this.drawTack(this.panelPinTex, !!this.panelPin, this.hover === this.panelPinKey); this.panelPinDrawn = pk; }
    if (this.panelHeld) return;  // in your hand
    if (this.panelPin) {
      // Another room: the pin is let go. Else where it was pinned in the room (which moves round the agent as it walks).
      const pr = this.panelPin.room;
      if ((this.around?.() || this.scene) !== pr) { this.panelPin = null; return; }
      pr.updateMatrixWorld(true); this.panel.parent.updateMatrixWorld(true);
      this.panel.position.copy(this.panel.parent.worldToLocal(pr.localToWorld(this.panelPin.at.clone())));
      this.panel.quaternion.copy(this.panel.parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(pr.getWorldQuaternion(new THREE.Quaternion())).multiply(this.panelPin.turn));
      this.panel.updateMatrixWorld(true);
      return;
    }
    const cam = this.renderer.xr.getCamera();
    const eye = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
    const at = this.panel.getWorldPosition(new THREE.Vector3());
    if (!this.panelGo) {
      // Where you put it stays (#4784 411): it comes back only when you are a metre further off than you set it.
      if (!this.panelForce && (this.hover || Math.hypot(at.x - eye.x, at.z - eye.z) < Math.max(PANEL_REACH, this.panelDist() + 1))) return;
      this.panelForce = false;
      const f = lookOf(cam); f.y = 0;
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
    // A press's action, once the frame showing its key lit has been drawn (two updates on).
    this.vframe = (this.vframe || 0) + 1;
    if (this.afterFrame?.length) {
      const due = this.afterFrame.filter((x) => !this.renderer.xr.isPresenting || this.vframe >= x.at + 2);
      if (due.length) { this.afterFrame = this.afterFrame.filter((x) => !due.includes(x)); for (const x of due) { try { x.run(); } catch (e) { console.error(e); } } }
    }
    if (this.pressed && performance.now() > this.pressed.until) { this.pressed = null; this.wDrawn = ''; this.lastDrawn = ''; }
    if (!this.renderer.xr.isPresenting) return null;
    this.frames++;
    this.move(dt);
    this.hover = null;
    for (const c of this.controllers) { const h = this.hit(c); if (h) this.hover = h; }
    const lit = this.panelHeld || this.controllers.some((c, i) => this.onPanel(c, i));
    this.handle.material.color.setHex(this.panelHeld ? 0x22d3ee : lit ? 0xe2e8f0 : 0x64748b);
    this.handle.scale.setScalar(lit ? 1.25 : 1);
    this.followPanel(dt);
    this.stepResize();
    this.draw();
    this.stepWrist();
    this.turn(dt);
    this.touch(performance.now());
    return new THREE.Vector3().setFromMatrixPosition(this.renderer.xr.getCamera().matrixWorld);
  }
}

