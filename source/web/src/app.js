// The page: login, the avatar on stage, chat, talk, settings. The agent's changes arrive on
// /api/events; a model's own expressions are read at load, since they differ from one to the next.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';
import { Motion, forgetClip, GESTURES, setClipBody, music as music_, POLE_CLIP } from './motion.js';
import { fitState, fitUse } from './fit.js';
import { StageSet, fitDistance } from './set.js';
import { Sound, Music } from './sound.js';
import { ItemSounds } from './items.js';
import { Game } from './game.js';
import { WeaponFx } from './weaponfx.js';
import { lighten, capTextures, textureBudget, loadStarted, loadHeld } from './lite.js';
import { VR, floorAt } from './vr.js';
import { Meeting, OwnerBody, THIRD_PERSON } from './meet.js';
import { openMic, keepMic, mics, loudest } from './mic.js';
import { makeShadow, placeShadow } from './shadow.js';
import { pick, pointingWords, marker } from './pick.js';
import { Adventure } from './adventure.js';
import { Film } from './film.js';
import { Hands } from './hands.js';
import { Fx, muzzleOf, emitterOf, aimOf } from './fx.js';
import { TOYS, makeToy } from './toys.js';
import { loadModel, Props, setFrameSpan } from './props.js';
import { Shooter } from './capture.js';
import { Watch } from './watch.js';
import { wearLook, closeOpenShells } from './look.js';
import { attach as puppetAttach, connect as puppetConnect } from './vendor/bnb-puppet-1.1.0.js';

const $ = (id) => document.getElementById(id);
// Render mode: the server's own headless browser making a video of one move (render.rs).
const RENDER = new URLSearchParams(location.search).get('render');

// Problems reach the server's log so they can be read later: at most 20 a page load, and never what anyone said.
let reported = 0;
// Each kind of report has its own budget a page load: menu presses (many, to trace a fault the owner hits in VR) do not
// use up the one errors have (the owner's test 2026-12-07 ran out after 20 presses).
const reportBudget = new Map();
function report(kind, note) {
  const ui = /^(watch_hud|vr_panel|watch)$/.test(kind), k = ui ? 'ui' : /error|failed/.test(kind) ? 'error' : 'other';
  const n = reportBudget.get(k) || 0;
  if (n >= (k === 'ui' ? 300 : 40)) return;
  reportBudget.set(k, n + 1); reported++;
  fetch('/api/client-log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, note: String(note || '').slice(0, 200) }) }).catch(() => {});
}
window.__report = report;
addEventListener('error', (e) => report('script_error', `${e.message} @${(e.filename || '').split('/').pop()}:${e.lineno}`));
addEventListener('unhandledrejection', (e) => report('promise_error', e.reason?.message || 'rejected'));
let state = null;
let status = null;

// --- server calls --------------------------------------------------------
async function api(method, path, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const r = await fetch(path, opts);
  const v = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '/api/login' && path !== '/api/password') { showGate(); }
  if (!r.ok) { const e = new Error(v.error || `${r.status}`); e.status = r.status; e.retry = v.retry_after; throw e; }
  return v;
}

// --- login ---------------------------------------------------------------
function showGate() {
  $('app').hidden = true;
  $('gate').hidden = false;
  const first = status && !status.has_password;
  $('gate-title').textContent = status ? status.agent : 'AvatarX';
  $('gate-help').textContent = first
    ? (status.can_setup ? `Choose a password for this page: at least ${status.min_password} characters.`
      : 'No password yet. On the agent\'s machine run: hermes avatarx password (or avatarx password)')
    : 'Log in to talk.';
  $('gate-go').textContent = first ? 'Set password' : 'Log in';
  $('gate-go').disabled = first && !status.can_setup;
  $('gate-pw').autocomplete = first ? 'new-password' : 'current-password';
  $('gate-pw').focus();
}

$('gate-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('gate-err').textContent = '';
  $('gate-go').disabled = true;
  try {
    const path = status.has_password ? '/api/login' : '/api/setup';
    await api('POST', path, { password: $('gate-pw').value });
    $('gate-pw').value = '';
    await start();
  } catch (err) {
    $('gate-err').textContent = err.message;
  } finally {
    $('gate-go').disabled = false;
  }
});

// --- the stage -----------------------------------------------------------
const canvas = $('stage');
// Render mode draws without antialiasing: a software renderer on a small server pays dearly for it.
// Alpha so AR can show the room behind the agents; the page always draws a background of its own otherwise.
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !RENDER, alpha: !RENDER, preserveDrawingBuffer: !!RENDER });
renderer.xr.enabled = true;
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(28, 1, 0.05, 100);
// The page's eyes (and the headset's) see the wearer's headless copy of their own body, not its whole (meet.js).
camera.layers.enable(9);
const fill0 = new THREE.HemisphereLight(0xffffff, 0x445566, 2.0);
scene.add(fill0);
const key = new THREE.DirectionalLight(0xffffff, 2.0);
key.position.set(1, 2, 2);
scene.add(key);
const FOV = camera.fov, FAR = camera.far;
// How far a room is seen (#4784 383: full-scale places, a 500 m array): a set's own view_distance_m (50 to 5000),
// else 1000 m; with no set, the stage's 100 m. Near stays 0.05: depth holds to about a centimetre at 100 m.
function viewFar() {
  const d = stageSet?.doc;
  if (!d) return FAR;
  const v = Number(d.view_distance_m);
  return Number.isFinite(v) && v > 0 ? Math.min(5000, Math.max(50, v)) : 1000;
}
const stageSet = new StageSet(scene, [fill0, key]);
stageSet.renderer = renderer;  // a set's live surfaces draw into their pictures with it
// Someone who asked their device for less motion sees a set's screens still.
if (!RENDER) { const less = matchMedia('(prefers-reduced-motion: reduce)'); stageSet.still = less.matches; less.addEventListener?.('change', () => { stageSet.still = less.matches; }); }
window.__stageSet = stageSet;  // for the tests
// Drag to walk the camera round the avatar, pinch or wheel to come closer, double-tap for the front
// again. The avatar stays where it stands; the view is the owner's.
const controls = RENDER ? null : new OrbitControls(camera, canvas);
let orbited = false;
if (controls) {
  Object.assign(controls, { enablePan: false, enableDamping: true, dampingFactor: 0.12, rotateSpeed: 0.7,
    minDistance: 0.4 });
  freeControls();
  controls.addEventListener('start', () => { orbited = true; });
  canvas.addEventListener('dblclick', () => { orbited = false; placeCamera(); });
  window.__cam = () => ({ at: camera.position.toArray().map((x) => +x.toFixed(3)), orbited });
  // For the tests: the camera `dist` m in front of a set's node, looking at it (as an owner walking up to it would).
  window.__camAt = (name, dist = 0.4) => {
    let n = null;
    stageSet.world?.traverse((o) => { if (!n && (o.userData?.name ?? o.name) === name) n = o; });
    if (!n) return false;
    const c = new THREE.Box3().setFromObject(n).getCenter(new THREE.Vector3());
    const out = camera.position.clone().sub(c).setY(0).normalize();
    orbited = true;
    Object.assign(controls, { minDistance: 0, maxDistance: 100, minAzimuthAngle: -Infinity, maxAzimuthAngle: Infinity, minPolarAngle: 0, maxPolarAngle: Math.PI });
    controls.target.copy(c);
    camera.position.copy(c).addScaledVector(out, dist);
    controls.update();
    return true;
  };
}
function freeControls() {
  Object.assign(controls, { maxDistance: 8, minPolarAngle: 0.15, maxPolarAngle: Math.PI * 0.62, minAzimuthAngle: -Infinity, maxAzimuthAngle: Infinity });
}
const lookTarget = new THREE.Object3D();
scene.add(lookTarget);
const BACKGROUNDS = { nebula: 0x0b1020, dusk: 0x2a1a3a, studio: 0x8a93a3, black: 0x000000 };

let vrm = null;
let motion = null;
let vrmId = null;
// The owner's private adult detail view (state.adult_view, a body's detail file): which file is showing ('' plain),
// and the plain twin that photos and videos see instead (layer 10), posed like it before each one is drawn.
let vrmDetail = '', twin = null, twinFor = '';
const OWNER_ONLY = 9, CAMERA_ONLY = 10;
function detailWanted(id) {
  const a = state?.avatars?.find((x) => x.id === id);
  // The owner's own page, and a video or still made for him (the owner, 2026-12-11: every picture or video he or the
  // agent takes for him shows the detail body; only one made for others, or asked plain, shows the plain one).
  return (!RENDER || renderJob?.detail) && state?.adult_view && a?.detail ? a.detail : '';
}
let loading = 0;
let framing = { y: 1.3, dist: 2.2 };
const presets = new Set();
const pointer = new THREE.Vector2(0, 0);
let moodHold = null;
let lastSpoke = -1e9;  // when the agent's voice was last heard (the talk loop follows it)
window.__speakFor = (secs) => { lastSpoke = performance.now() + secs * 1000 - 1200; };  // tests: as if speaking
let mouthLevel = 0;     // 0..1, from audio or from text arriving
let textMouthUntil = 0;
let lastFrame = performance.now();
let fixedDt = 0;
let skipDraw = false;  // render mode: settling steps move the body without drawing it  // render mode: a fixed step, so a slow machine still makes smooth video
let elapsed = 0;
let nextBlink = 2;
let frames = 0;
let thinking = false;
let vr = null;
let blinkT = -1;

// An uploaded background picture fills the view like CSS cover: cropped, never stretched.
const bg = { name: '', tex: null, ready: Promise.resolve() };
let renderJob = null;
const bgLoader = new THREE.TextureLoader();
function coverBackground() {
  const t = bg.tex;
  if (!t || !t.image || !t.image.width) return;
  const view = renderer.domElement.width / Math.max(1, renderer.domElement.height);
  const pic = t.image.width / t.image.height;
  if (view > pic) { t.repeat.set(1, pic / view); t.offset.set(0, (1 - pic / view) / 2); }
  else { t.repeat.set(view / pic, 1); t.offset.set((1 - view / pic) / 2, 0); }
}
// A set, or none. What it needs of the page (camera limits, far plane) goes with it.
const setNow = { key: '', ticket: 0 };
// The room's own sound: a loop the set ships, on its own volume (Settings › Room sound), apart from the voice.
const ambience = new Audio();
ambience.loop = true;
ambience.preload = 'auto';
let ambVol = Number(localStorage.getItem('avatarx.ambVol') ?? 0.5);
let ambMute = localStorage.getItem('avatarx.ambMute') === '1';
let ambDuck = false;  // music is playing: the room's sound 6 dB down
function ambLevel() { ambience.volume = ambMute ? 0 : Math.min(1, ambVol * (ambience.dataset.gain ? Number(ambience.dataset.gain) : 1) * (ambDuck ? 0.5 : 1)); }
function playAmbience(doc) {
  const url = doc?.ambience?.file && !RENDER ? `/api/sets/${encodeURIComponent(doc.id)}/ambience?v=${(doc.ambience.sha256 || doc.sha256).slice(0, 12)}` : '';
  window.__ambience = url ? { url, set: doc.id, el: ambience } : null;  // for the tests
  if (!url) { ambience.pause(); ambience.removeAttribute('src'); ambience.load(); return; }
  if (!ambience.src.endsWith(url)) { ambience.src = url; }
  ambience.dataset.gain = doc.ambience.volume ?? 1;
  ambLevel();
  // Browsers play sound only after a tap on the page: the first one starts it.
  ambience.play().catch(() => addEventListener('pointerdown', () => { if (ambience.src) ambience.play().catch(() => {}); }, { once: true }));
}
$('amb-vol').value = ambVol;
$('amb-mute').checked = ambMute;
$('amb-vol').addEventListener('input', () => { ambVol = Number($('amb-vol').value); localStorage.setItem('avatarx.ambVol', ambVol); if (ambMute && ambVol > 0) { ambMute = false; $('amb-mute').checked = false; localStorage.setItem('avatarx.ambMute', '0'); } ambLevel(); });
$('amb-mute').addEventListener('change', () => { ambMute = $('amb-mute').checked; localStorage.setItem('avatarx.ambMute', ambMute ? '1' : '0'); ambLevel(); });

// Music (BnB #3910 8200): the owner's own files (played from memory, never uploaded) or an https stream, on its own
// volume. The room's sound ducks 6 dB under it, and the room hears whichever plays (music first) through one analyser.
const sound = new Sound();
const music = new Music(sound, musicChanged);
music.setVolume(Number(localStorage.getItem('avatarx.musicVol') ?? 0.6));
function musicChanged() {
  const on = music.playing;
  ambDuck = on || film?.playing;
  $('music-toggle').disabled = !music.el.src;
  $('music-toggle').textContent = on ? 'Pause' : 'Play';
  $('music-now').textContent = music.error || (music.name ? `${on ? 'Playing' : 'Paused'}: ${music.name}` : '');
  ambLevel();
  if (sound.ctx) sound.hear(film?.playing && !film.el.crossOrigin ? film.el : on && music.el.dataset.tapped ? music.el : ambience);
}
// A film on the room's screens (set.json screens): heard first while it plays.
const film = new Film(sound, filmChanged);
film.setVolume(Number(localStorage.getItem('avatarx.filmVol') ?? 0.8));
// Pictures in the room's frames (state.pictures[room][node], src/pictures.rs): each frame's meshes show the picture,
// cropped to the frame's aspect, in place of the baked painting; taken down, the painting comes back. A film playing
// on a screen frame stays on top, and the picture shows again when it stops.
const picMat = new Map();   // mesh → { orig: its own material, file: the picture shown ('' none) }
const picCache = new Map(); // file|aspect → material
function pictureMaterial(file, aspect) {
  const key = `${file}|${aspect || ''}`;
  if (picCache.has(key)) return picCache.get(key);
  const tex = new THREE.Texture(); tex.colorSpace = THREE.SRGBColorSpace; tex.flipY = false;  // frames are glTF quads: v=0 is the top
  const mat = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, color: 0x222222 });
  const img = new Image();
  img.onload = () => {
    const a = Number(aspect) > 0 ? Number(aspect) : img.width / img.height;
    let sw = img.width, sh = img.height;
    if (sw / sh > a) sw = sh * a; else sh = sw / a;   // cover: the middle of the picture, the frame's shape
    const W = Math.min(1024, Math.round(sw)), H = Math.max(1, Math.round(W / a));
    const c = Object.assign(document.createElement('canvas'), { width: W, height: H });
    c.getContext('2d').drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, W, H);
    tex.image = c; tex.needsUpdate = true; mat.color.set(0xffffff); mat.needsUpdate = true;
  };
  img.onerror = () => report('picture_failed', file);
  img.src = `/api/pictures/${file}`;
  picCache.set(key, mat);
  return mat;
}
// Mirrors (owner 2026-12-05): a room's mirror (a node named mirror, mirror_0...) reflects for real, so in VR the
// owner sees his own body only there. A mirror sees what photos see (your body, the plain twin of a body shown in
// detail) and not what only your eyes see. Only mirrors near you draw (each one is the room drawn again).
const mirrors = [];
const MIRROR_NEAR = 9;
function dropMirrors() {
  for (const m of mirrors) { m.r.parent?.remove(m.r); m.r.getRenderTarget().dispose(); m.r.dispose(); m.orig.visible = true; }
  mirrors.length = 0;
}
const MIRROR_GLASS = /^mirror[_-]?(face|glass)([_-]?\d+)?$/i, MIRROR_PLAIN = /^mirror([_-]?\d+)?$/i;
// The room's mirror glass by node name (as the server's pictures::mirror_glass): frames a picture can go in.
function mirrorGlassNodes(doc) {
  const names = Object.keys(doc?.labels || {});
  const glass = names.filter((n) => MIRROR_GLASS.test(n));
  return glass.length ? glass : names.filter((n) => MIRROR_PLAIN.test(n));
}
function mirrorPictured() {
  const doc = stageSet.doc, have = (!RENDER && doc && state?.pictures?.[doc.id]) || {};
  return mirrorGlassNodes(doc).filter((n) => have[n]);
}
let mirrorKey = '';
function setupMirrors() {
  dropMirrors();
  if (RENDER || !stageSet.world) return 0;
  // The glass: a mesh named (or under a node named) mirror_face / mirror_glass, else a plain "mirror" with no glass of
  // its own. A set's "mirror" with a glass is its frame, kept as it is (#4784 287: the gilt frame was swapped out).
  const named = (o, re) => [o, o.parent].some((x) => x && re.test(x.userData?.name || x.name || ''));
  const glass = [], plain = [];
  stageSet.world.traverse((o) => { if (!o.isMesh) return; if (named(o, MIRROR_GLASS)) glass.push(o); else if (named(o, MIRROR_PLAIN)) plain.push(o); });
  // A mirror with a picture put in it shows the picture, not a reflection (#4784 288).
  const pictured = mirrorPictured();
  const found = (glass.length ? glass : plain).filter((o) => ![o, o.parent].some((x) => x && pictured.includes(x.name))).slice(0, 4);
  stageSet.world.updateMatrixWorld(true);
  for (const o of found) {
    // Its face, measured in the glass's own space, not the world's: the room is turned (toward the agent, or to face
    // you), and a world box of a turned glass is no thinner one way than another. The reflector came out turned and
    // sized wrong, and the mirror showed you both where you were not (#4784 368/373). The thinnest side of the
    // glass's own box is its face; it faces the middle of the room; its size is the other two sides, scaled.
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    const lb = o.geometry.boundingBox, ls = lb.getSize(new THREE.Vector3()), sc = o.getWorldScale(new THREE.Vector3());
    const dims = [ls.x * sc.x, ls.y * sc.y, ls.z * sc.z];
    const thin = dims.indexOf(Math.min(...dims));
    const c = lb.getCenter(new THREE.Vector3()).applyMatrix4(o.matrixWorld);
    const n = new THREE.Vector3().setComponent(thin, 1).transformDirection(o.matrixWorld);
    const mid = stageSet.world.getWorldPosition(new THREE.Vector3()).setY(c.y);
    if (n.dot(mid.clone().sub(c)) < 0) n.negate();
    const g = o.geometry.attributes.normal;
    if (g) { const avg = new THREE.Vector3(); for (let i = 0; i < Math.min(g.count, 64); i++) avg.add(new THREE.Vector3().fromBufferAttribute(g, i)); avg.transformDirection(o.matrixWorld); if (Math.abs(avg.dot(n)) > 0.5) n.multiplyScalar(Math.sign(avg.dot(n))); }
    // Up the glass: its own axis nearest the world's up, of the two that are not its face.
    const others = [0, 1, 2].filter((i) => i !== thin);
    const upAx = others.reduce((best, i) => (Math.abs(new THREE.Vector3().setComponent(i, 1).transformDirection(o.matrixWorld).y) > Math.abs(new THREE.Vector3().setComponent(best, 1).transformDirection(o.matrixWorld).y) ? i : best), others[0]);
    const h = dims[upAx], w = dims[others.find((i) => i !== upAx)];
    if (w < 0.2 || h < 0.2) continue;
    const px = Math.min(1024, Math.round(512 * Math.max(1, w / h)));
    const r = new Reflector(new THREE.PlaneGeometry(w, h), { textureWidth: px, textureHeight: Math.max(64, Math.round(px * h / w)), color: 0xdddddd, clipBias: 0.003 });
    r.position.copy(c).addScaledVector(n, 0.004);
    r.lookAt(r.position.clone().add(n));
    const own = r.getReflectionCamera.bind(r);
    // A mirror sees as the eye looking into it does (#4784 375): your own eyes see the detail body there too (a
    // mirror is for you alone); a photo or video camera looking into it sees the plain twin, as it does in the room.
    r.getReflectionCamera = (cam) => { const rc = own(cam); rc.layers.mask = cam.layers.mask; return rc; };
    // Held by the room, not the scene: the room moves when you stand at another mark, and the glass goes with it
    // (#4784 287: it stayed behind, beside its frame).
    scene.add(r); (o.parent || stageSet.world).attach(r);
    mirrors.push({ r, orig: o });
  }
  return mirrors.length;
}
window.__mirrorObjs = () => mirrors;
function stepMirrors(eye) {
  for (const m of mirrors) {
    const near = m.r.getWorldPosition(new THREE.Vector3()).distanceTo(eye) < MIRROR_NEAR;
    m.r.visible = near; m.orig.visible = !near;
  }
}
window.__standAt = (id) => { stageSet.standAt(id); stageSet.world?.updateMatrixWorld(true); return stageSet.mark?.id || null; };
window.__mirrors = () => mirrors.map((m) => {
  const at = m.r.getWorldPosition(new THREE.Vector3()), o = m.orig; if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
  const oc = o.geometry.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(o.matrixWorld), ls = o.geometry.boundingBox.getSize(new THREE.Vector3());
  const thin = [ls.x, ls.y, ls.z].indexOf(Math.min(ls.x, ls.y, ls.z)), gn = new THREE.Vector3().setComponent(thin, 1).transformDirection(o.matrixWorld);
  const rn = new THREE.Vector3(0, 0, 1).transformDirection(m.r.matrixWorld), p = m.r.geometry.parameters;
  return { name: o.name || o.parent?.name, visible: m.r.visible, at: at.toArray().map((x) => +x.toFixed(2)), off: +at.distanceTo(oc).toFixed(3), facing: +Math.abs(rn.dot(gn)).toFixed(3), w: +p.width.toFixed(2), h: +p.height.toFixed(2) };
});

function showPictures() {
  const doc = stageSet.doc;
  if (!doc) { picMat.clear(); return 0; }
  const have = RENDER ? {} : state?.pictures?.[doc.id] || {};  // videos and stills for others keep the room's own paintings
  // A mirror's glass takes a picture too, at the glass's own shape.
  const glassAspect = (node) => { const n = stageSet.nodesNamed(node)[0]; if (!n) return null; const z = new THREE.Box3().setFromObject(n).getSize(new THREE.Vector3()); return z.y > 0 ? Math.max(z.x, z.z) / z.y : null; };  // a glass on a wall: its width over its height
  const frames = [...(doc.pictures || []), ...(doc.screens || []), ...mirrorGlassNodes(doc).map((node) => ({ node, aspect: glassAspect(node) }))].filter((f, i, all) => f?.node && all.findIndex((g) => g?.node === f.node) === i);
  let shown = 0;
  for (const f of frames) {
    const want = have[f.node] || '';
    for (const n of stageSet.nodesNamed(f.node)) n.traverse((m) => {
      if (!m.isMesh) return;
      const onFilm = film.on.find((x) => x.m === m);
      let rec = picMat.get(m);
      if (!rec) { rec = { orig: onFilm ? onFilm.was : m.material, file: '' }; picMat.set(m, rec); }
      if (want) shown++;
      if (rec.file === want) return;
      rec.file = want;
      const mat = want ? pictureMaterial(want, f.aspect) : rec.orig;
      if (onFilm) onFilm.was = mat; else m.material = mat;
    });
  }
  return shown;
}
// Tests: the camera straight in front of a frame, to see its picture.
window.__faceNode = (name, dist = 1.2) => {
  const n = stageSet.nodesNamed(name)[0]; if (!n) return null;
  let mesh = null; n.traverse((m) => { if (!mesh && m.isMesh) mesh = m; });
  const box = new THREE.Box3().setFromObject(n), c = box.getCenter(new THREE.Vector3());
  // Out of the frame's flat side, toward the middle of the room.
  const size = box.getSize(new THREE.Vector3()), axis = size.x < size.z ? 'x' : 'z';
  const nn = new THREE.Vector3(); nn[axis] = c[axis] > 0 ? -1 : 1; void mesh;
  camera.position.copy(c).addScaledVector(nn, dist); camera.lookAt(c);
  if (controls) { controls.target.copy(c); controls.update(); }
  orbited = true;
  return { c: c.toArray(), n: nn.toArray() };
};
window.__pictures = () => ({ shown: showPictures(), meshes: [...picMat.entries()].filter(([, r]) => r.file).map(([m, r]) => [m.name, r.file.slice(0, 12), m.material.map?.image?.width || 0]) });

function filmChanged() {
  const on = film.playing;
  $('film-toggle').disabled = !film.el.src;
  $('film-toggle').textContent = on ? 'Pause' : 'Play';
  const screens = film.show(stageSet);
  $('film-now').textContent = film.error || (film.name ? `${on ? 'Playing' : 'Paused'}: ${film.name}${screens ? '' : ' (this room has no screen: pick one that has, like the cinema)'}` : '');
  musicChanged();
}
window.__film = () => ({ playing: film.playing, name: film.name, error: film.error, screens: film.on.length, hears: sound.listen === film.el ? 'film' : null });
$('film-vol').value = film.volume;
$('film-vol').addEventListener('input', () => { film.setVolume(Number($('film-vol').value)); localStorage.setItem('avatarx.filmVol', film.volume); });
$('film-file').addEventListener('change', () => { sound.start(); film.playFile($('film-file').files[0]); });
$('film-url-go').addEventListener('click', () => { sound.start(); film.playUrl($('film-url').value.trim()); });
$('film-toggle').addEventListener('click', () => film.toggle());
$('film-stop').addEventListener('click', () => film.stop());
window.__music = () => ({ playing: music.playing, name: music.name, error: music.error, ambience: ambience.volume, hears: sound.listen === music.el ? 'music' : sound.listen === ambience ? 'ambience' : null });
window.__bands = () => ({ ...sound.bands });
$('music-vol').value = music.volume;
$('music-vol').addEventListener('input', () => { music.setVolume(Number($('music-vol').value)); localStorage.setItem('avatarx.musicVol', music.volume); });
$('music-file').addEventListener('change', () => { sound.start(); music.playFiles($('music-file').files); });
$('music-url-go').addEventListener('click', () => { sound.start(); music.playUrl($('music-url').value.trim()); });
$('music-toggle').addEventListener('click', () => music.toggle());
// The graph starts on the first touch (a context made before one is suspended and would mute the room's sound).
addEventListener('pointerdown', () => { if (sound.start()) musicChanged(); }, { once: true });

// --- pointing: a click, tap or VR trigger on part of the room; the agent hears what it is with the next words ---
let pointed = null;
let vrMenu = null;  // { mark, items }: who to put on a pointed mark, in the headset's panel
window.__vrMenu = () => vrMenu && vrMenu.items.map((c) => c.label);
const pointRay = new THREE.Raycaster();
// Room props (BnB #3910 8095): a mark with `uses` is a thing in the room to use in place (a chair, a deck, a mic on a
// stand). Using it moves the room so that mark is where the body stands, and its clip plays as the idle until "Stand
// up". Only uses whose clip the agent has are offered: nothing is faked.
let roomUse = null;
function roomClip(clip) {
  const a = state?.animations || [];
  const n = a.includes(clip) ? clip : a.includes(`bnb-${clip}`) ? `bnb-${clip}` : '';
  return n && !refused(n) ? n : '';
}
function roomUses() { return stageSet.doc ? stageSet.uses().map((u) => ({ ...u, play: u.clip ? roomClip(u.clip) : '' })).filter((u) => u.play || !u.clip) : []; }
function useRoom(id) {
  if (!id || id === 'none') {
    if (!roomUse) return true;
    roomUse = null;
    stageSet.standAt();
  } else {
    const u = roomUses().find((x) => x.mark === id || x.node === id);
    if (!u) return false;
    roomUse = u;
    for (const m of meeting.members) if (m.spot?.mark === u.mark) meeting.putOn(m, null);  // one body to a mark
    // Sat down in a meeting: the guests still standing take the free seats nearest (#4784: they stood behind it).
    if (meeting.on && u.seat != null) setTimeout(() => { for (const g of meeting.members) if (!g.own && g.vrm && !g.spot) seatMember(g, 'any'); }, 0);
    // A move under way (a dance the agent was asked for) fades out: the prop's own loop is what plays there now.
    if (u.play && motion?.clip && !motion.clip.hold) motion.clip.total = Math.min(motion.clip.total, motion.clip.t + 0.6);
    seatFit.sign = 0; seatFit.t = 0; reachFit.t = 0;
    stageSet.standAt(u.mark);
    fitPole(u);
    vrNote('room_use', `${u.mark}: ${u.play}`);
    adventure.atMark(u.mark);  // in an escape room, the step waiting at that mark
  }
  if (motion) motion.roomPole = !!roomUse && POLE_CLIP.test(roomUse.play || '');
  pickIdle();
  fillRoomUses();
  orbited = false;
  if (renderer.xr.isPresenting) vr?.home(); else placeCamera();
  window.__roomUse = roomUse && { mark: roomUse.mark, clip: roomUse.play, label: roomUse.label };
  return true;
}
// A room's pole (BnB #3910 8211): the routine was keyed on one body, so on this one its hands meet somewhere else. The
// hands' median over the routine, on this body (Motion.polePoint), is where its pole must be: the room is moved along
// the floor so its pole node stands there. The clip plays as made; nothing pulls the hands onto the pole.
async function fitPole(u) {
  window.__poleFit = null;
  if (!u.node || !POLE_CLIP.test(u.play || '') || !motion || !vrm) return;
  try {
    const raw = await motion.boneClip(u.play);
    if (roomUse !== u) return;
    // As the room plays it: a standing loop that keeps the routine's own path round the pole, its height re-centred.
    const [x, z] = motion.polePoint(new THREE.AnimationClip(raw.name, raw.duration, motion.loopTracks(raw, true)));
    vrm.scene.updateMatrixWorld(true);
    const at = vrm.scene.localToWorld(new THREE.Vector3(x, 0, z));
    window.__poleFit = { ...(stageSet.fitNode(u.node, at) || { node: u.node, moved: null }), grip: +(motion.poleGrip ?? NaN).toFixed(3) };
    if (window.__poleFit.moved != null) vrNote('pole_fit', `${u.node} moved ${window.__poleFit.moved} m to this body's hands`);
  } catch (err) { window.__report?.('pole_fit', String(err.message || err)); }
}
// For the tests: how far the nearer hand is from a room node's vertical axis, median over `seconds` of the routine
// (a whole pass: one second of a 38 s routine is one moment of it).
window.__grip = async (name, seconds = motion?.idleDur || 5, who = 'self') => {
  let node = null;
  stageSet.world?.traverse((o) => { if (!node && (o.userData?.name ?? o.name) === name) node = o; });
  const m = who === 'self' ? null : meeting.member(who), body = m ? m.vrm : vrm;
  if (m) seconds = m.motion?.idleDur || seconds;
  if (!node || !body) return null;
  const d = [], c = new THREE.Vector3(), p = new THREE.Vector3();
  const end = performance.now() + seconds * 1000;
  while (performance.now() < end) {
    await new Promise((r) => requestAnimationFrame(r));
    new THREE.Box3().setFromObject(node).getCenter(c);
    d.push(Math.min(...['left', 'right'].map((s) => {
      const b = body.humanoid.getRawBoneNode(`${s}MiddleProximal`) || body.humanoid.getRawBoneNode(`${s}Hand`);
      b.getWorldPosition(p); return Math.hypot(p.x - c.x, p.z - c.z);
    })));
  }
  d.sort((x, y) => x - y);
  return d[d.length >> 1];
};
// A room prop's fit for the page's own body (fit.js; a meeting's guests have their own).
const ownFit = fitState(), seatFit = ownFit.seat, reachFit = ownFit.reach;
// On a room's own seat (a mark with a node to sit on, or a seat height): a clip's stand-in chair is not shown there.
function onRoomSeat() { return !!(roomUse && (roomUse.seat != null || (roomUse.node && /sit|seat|chair|stool|bench|sofa|couch/i.test(`${roomUse.play} ${roomUse.node}`)))); }
function fitSeat(dt) {
  ownFit.seatObj = roomUse?.node ? stageSet.nodeObject(roomUse.node) : null;
  if (motion?.props) motion.props.roomSeat = onRoomSeat();
  fitUse(ownFit, vrm, motion, roomUse, dt);
  window.__seatFit = ownFit.seatInfo;
  window.__reachFit = ownFit.reachInfo;
}
// Who a tap on a room's place is for (0.4.57, BnB #3910 8204): the page's own agent (its room props, as before), a
// meeting's guest (on the pole, a dance mark, a seat), or you (a viewer seat: the camera at its eyes, facing the stage).
let placing = 'self';
function viewerSeats() {
  return (stageSet.doc?.marks || []).filter((m) => (m.use || []).includes('viewer')).map((m) => ({ mark: m.id, label: m.uses?.label || stageSet.doc.labels?.[m.id]?.label || m.id.replace(/[-_]+/g, ' ') }));
}
function guestPlaces(m) {
  const out = [];
  for (const mk of stageSet.doc?.marks || []) {
    const s = stageSet.spotOf(mk.id);
    if (!s || mk.id === roomUse?.mark || mk.id === stageSet.mark?.id) continue;  // where the page's own body is
    const clip = meeting.loopFor(m, s);
    if (mk.uses?.clip ? !clip : !(mk.use || []).some((x) => x === 'dance' || x === 'stand')) continue;
    const what = mk.uses?.label || stageSet.doc.labels?.[mk.id]?.label || mk.id.replace(/[-_]+/g, ' ');
    out.push({ mark: mk.id, label: mk.uses?.clip ? what : `${clip ? 'dance' : 'stand'} on ${what}` });
  }
  return out;
}
// A set's floors (#4784 508) as places for you: stand on any storey.
function floorPlaces() {
  return (stageSet.doc?.marks || []).filter((m) => m.floor).map((m) => ({ mark: m.id, label: `go to ${m.floor.name}`, floor: m.floor }));
}
// Many floors are chosen by building first, then the storey (a 16-storey tower is 16 buttons): `floorGroup` is the
// building open now, or null.
let floorGroup = null;
function groupFloors(places, key) {
  const floors = places.filter((p) => p.floor), rest = places.filter((p) => !p.floor);
  if (floors.length <= 8) return places;
  const blds = [...new Set(floors.map((p) => p.floor.building || 'Floors'))];
  if (floorGroup && blds.includes(floorGroup)) {
    return [...floors.filter((p) => (p.floor.building || 'Floors') === floorGroup).map((p) => ({ ...p, label: p.label.replace(`go to ${floorGroup}, `, 'go to ') })),
      { mark: `${key}-back`, label: '◂ buildings', go: () => { floorGroup = null; $('room-uses').dataset.key = ''; fillRoomUses(); } }];
  }
  return [...rest, ...blds.map((b) => ({ mark: `${key}-${b}`, label: `${b} ▸`, on: floors.some((p) => p.on && (p.floor.building || 'Floors') === b), go: () => { floorGroup = b; $('room-uses').dataset.key = ''; fillRoomUses(); } }))];
}
window.__floorMenu = () => [...$('room-uses').querySelectorAll('button')].map((b) => b.textContent);
function fillRoomUses() {
  const us = roomUses(), box = $('room-uses');
  const guests = meeting.on && stageSet.doc ? meeting.members.filter((m) => !m.own && m.vrm) : [];
  const seats = [...viewerSeats(), ...floorPlaces()];
  if (placing !== 'self' && placing !== 'me' && !guests.some((g) => g.name === placing)) placing = 'self';
  if (placing === 'me' && !seats.length) placing = 'self';
  const who = guests.length || seats.length ? [['self', status?.agent || 'Agent'], ...guests.map((g) => [g.name, g.agent]), ...(seats.length ? [['me', 'You']] : [])] : [];
  const g = guests.find((x) => x.name === placing);
  const places = placing === 'self' ? us.map((u) => ({ ...u, on: roomUse?.mark === u.mark, go: () => useRoom(roomUse?.mark === u.mark ? 'none' : u.mark) }))
    : placing === 'me' ? seats.map((x) => ({ ...x, label: x.floor ? x.label : `watch from ${x.label}`, on: ownerSeat === x.mark, go: () => takeSeat(ownerSeat === x.mark ? null : x.mark) }))
    : guestPlaces(g).map((x) => ({ ...x, on: g.spot?.mark === x.mark, go: () => meeting.putOn(g, g.spot?.mark === x.mark ? null : x.mark).then(() => { box.dataset.key = ''; fillRoomUses(); }) }));
  const shown = groupFloors(places.map((p) => ({ ...p, floor: p.floor || stageSet.doc?.marks.find((m) => m.id === p.mark)?.floor || null })), placing);
  const hintB = adventure.on ? [['Hint', () => addMsg('note', adventure.hint() || 'Nothing left to do here.')]] : [];
  const back = placing === 'self' ? [...hintB, ...(roomUse ? [['Stand up', () => useRoom('none')]] : [])]
    : placing === 'me' ? (ownerSeat ? [['Leave the seat', () => takeSeat(null)]] : [])
    : g?.spot ? [['Back in line', () => meeting.putOn(g, null).then(() => { box.dataset.key = ''; fillRoomUses(); })]] : [];
  box.hidden = !places.length && !who.length && !back.length;
  if (!places.some((p) => p.floor || stageSet.doc?.marks.find((m) => m.id === p.mark)?.floor)) floorGroup = null;
  const key = JSON.stringify([who, placing, shown.map((u) => [u.mark, u.label, u.on]), back.map((b) => b[0])]);
  if (box.dataset.key === key) return;  // the state comes often: a button kept is a button that can be pressed
  box.dataset.key = key;
  const chips = who.map(([id, name]) => {
    const b = button(name, () => { placing = id; box.dataset.key = ''; fillRoomUses(); });
    b.classList.add('who'); b.classList.toggle('on', placing === id);
    return b;
  });
  box.replaceChildren(...chips, ...shown.map((u) => {
    const b = button(u.on ? `${u.label} ✓` : u.label, u.go);
    b.classList.toggle('on', !!u.on);
    return b;
  }), ...back.map(([t, f]) => button(t, f)));
}
// You on a viewer seat (BnB #3910 8204): on a screen the camera sits at the seat's eye height and looks the way the
// seat faces (at the stage), and can still be turned; in a headset you are put on the seat, facing the same way.
let ownerSeat = null;
// Seated in VR: where your eyes stay, whether you stand or sit down in the room you are really in (#4784 232: he sat
// down after taking the seat, and his eyes went into the cushion). Followed slowly, so a nod is still a nod.
let seatEyes = null;
function holdSeatEyes(dt) {
  if (!ownerSeat || !renderer.xr.isPresenting || !vr?.rig) return;
  // Walked or slid off the seat (stick or feet): you are up, and your body comes with you. It stayed on the seat,
  // and the mirror showed it there, not where you stood (#4784 368, and #359's walk forward off the log).
  const at = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld), s = stageSet.spotOf(ownerSeat);
  if (s && performance.now() - seatSince > 1500 && Math.hypot(at.x - s.pos.x, at.z - s.pos.z) > 0.75) {
    ownerSeat = null; window.__ownerSeat = null; seatEyes = null; ownerBody.sit(null);
    $('room-uses').dataset.key = ''; fillRoomUses();
    vrNote('seat', 'you walked off the seat: standing');
    return;
  }
  if (seatEyes == null) return;
  const eye = at.y;
  const off = seatEyes - eye;
  if (Math.abs(off) > 0.12) vr.rig.position.y += off * Math.min(1, dt * 1.5);
}
window.__seatEyes = () => seatEyes;
let seatSince = 0;
function takeSeat(mark) {
  ownerSeat = mark || null;
  seatSince = performance.now();
  if (!ownerSeat) seatEyes = null;
  window.__ownerSeat = ownerSeat;
  if (!ownerSeat) ownerBody.sit(null);
  if (!ownerSeat) { orbited = false; camera.fov = FOV; camera.updateProjectionMatrix(); controls.minDistance = 0.4; if (renderer.xr.isPresenting) vr?.home(); else { freeControls(); if (stageSet.limits) stageSet.clampControls(controls); placeCamera(); } }
  else seatCamera();
  $('room-uses').dataset.key = '';
  fillRoomUses();
  return true;
}
function seatCamera() {
  seatSince = performance.now();
  const s = ownerSeat && stageSet.spotOf(ownerSeat);
  if (!s) { ownerSeat = null; return false; }
  const sits = seatMark(stageSet.doc?.marks.find((x) => x.id === ownerSeat));
  const seat = typeof s.uses?.seat_height_m === 'number' ? s.uses.seat_height_m : 0.45;
  const dir = new THREE.Vector3(Math.sin(s.yaw), 0, Math.cos(s.yaw));
  if (renderer.xr.isPresenting && vr?.rig) {
    // The rig lives in the turning space (the agent turns to you by turning it, room and all): the seat, a world
    // point, taken into it. Set as world, it landed off the chair whenever the agent had turned (2026-12-05).
    vr.pivot.updateMatrixWorld(true);
    // Your head where the seat is: the rig's origin is the middle of your real room, and you seldom stand there, so
    // the rig goes back by where your head is in it (#4784 359: he came out behind the log, the offset of where he
    // stood). Taken before the rig moves, turned by its new facing.
    vr.rig.updateMatrixWorld(true);
    const inRig = vr.rig.worldToLocal(new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld));
    inRig.y = 0;
    vr.rig.rotation.set(0, s.yaw + Math.PI - vr.pivot.rotation.y, 0);  // the rig looks down -Z
    vr.rig.position.copy(vr.pivot.worldToLocal(s.pos.clone())).sub(inRig.applyEuler(vr.rig.rotation));
    vr.bringPanel?.();
    if (sits) {
      // Your eyes where a seated person's are, standing or sitting where you are; your body sits on the seat.
      const local = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld).y - vr.rig.position.y;
      vr.rig.position.y = s.pos.y + seat + 0.78 - local;
      seatEyes = s.pos.y + seat + 0.78;
      const u = roomUses().find((x) => x.mark === ownerSeat);
      // The cushion's top, measured: straight down onto the room, a little behind the mark (where you sit back).
      const back = s.pos.clone().add(new THREE.Vector3(Math.sin(s.yaw), 0, Math.cos(s.yaw)).multiplyScalar(-0.08));
      const hit = stageSet.world ? new THREE.Raycaster(back.clone().setY(s.pos.y + seat + 0.5), new THREE.Vector3(0, -1, 0), 0, seat + 0.5 + 0.2).intersectObject(stageSet.world, true)[0] : null;
      const top = hit && hit.point.y > s.pos.y + 0.15 ? hit.point.y : null;
      ownerBody.sit({ pos: s.pos.clone(), yaw: s.yaw, height: seat, top, clip: u?.play || s.uses?.play || null });
    } else { ownerBody.sit(null); seatEyes = null; }
    return true;
  }
  const eye = s.pos.clone().add(new THREE.Vector3(0, sits ? seat + 0.78 : 1.55, 0));  // a seated person's eyes over the cushion; standing, a person's
  orbited = true;
  Object.assign(controls, { minDistance: 0.05, maxDistance: 3, minAzimuthAngle: -Infinity, maxAzimuthAngle: Infinity, minPolarAngle: 0.2, maxPolarAngle: Math.PI - 0.2 });
  // Looking at the stage: the room's dance/pole mark the seat faces most nearly, at a standing body's chest; else
  // straight ahead and level. The target a short step from the eyes, so turning turns about them.
  let look = dir.clone();
  let best = Math.cos(Math.PI / 4);
  for (const mk of stageSet.doc?.marks || []) {
    if (!(mk.use || []).some((x) => x === 'dance' || x === 'pole')) continue;
    const p = stageSet.spotOf(mk.id)?.pos;
    if (!p) continue;
    const to = p.clone().add(new THREE.Vector3(0, 1.15, 0)).sub(eye), flat = Math.hypot(to.x, to.z);
    const c = flat > 0.3 ? (to.x * dir.x + to.z * dir.z) / flat : -1;
    if (c > best) { best = c; look = to.normalize(); }
  }
  controls.target.copy(eye).addScaledVector(look, 0.6);
  camera.position.copy(eye);
  camera.fov = Math.max(FOV, 55); camera.updateProjectionMatrix();  // a person's view from a seat, the whole stage in it
  camera.clearViewOffset();
  controls.update();
  window.__seatCam = { eye: eye.toArray().map((x) => +x.toFixed(3)), yaw: +s.yaw.toFixed(3) };
  return true;
}
window.__takeSeat = takeSeat;
// Who can be put on a room's mark (#4784 35/39): the page's agent (a use the room offers it), each meeting guest with
// the mark's clip, and you (a viewer seat: sitting there; any other mark: standing there). Each with what it does.
// A mark you can sit on: a viewer's seat, or one the agent sits on (#4784 223: "I should be able to sit in one too").
function seatMark(m) {
  const u = m?.uses || {};
  return (m?.use || []).some((x) => x === 'viewer' || x === 'sit') || typeof u.seat_height_m === 'number' || /sit|seat|chair|stool|bench|sofa|couch/i.test(`${u.play || ''} ${u.node || ''}`);
}
function placeChoices(mark) {
  const out = [], label = (id) => stageSet.doc?.labels?.[id]?.label || stageSet.doc?.marks.find((m) => m.id === id)?.uses?.label || id.replace(/[-_]+/g, ' ');
  const u = roomUses().find((x) => x.mark === mark), agent = status?.agent || 'Agent';
  if (u) out.push({ who: 'self', label: roomUse?.mark === mark ? `${agent}: stand up` : `${agent}: ${u.label}`, fn: () => useRoom(roomUse?.mark === mark ? 'none' : mark) });
  if (meeting.on) for (const g of meeting.members.filter((m) => !m.own && m.vrm)) {
    const p = guestPlaces(g).find((x) => x.mark === mark);
    if (p || g.spot?.mark === mark) out.push({ who: g.name, label: g.spot?.mark === mark ? `${g.agent}: back in line` : `${g.agent}: ${p.label}`, fn: () => meeting.putOn(g, g.spot?.mark === mark ? null : mark).then(() => { $('room-uses').dataset.key = ''; fillRoomUses(); }) });
  }
  const m = stageSet.doc?.marks.find((x) => x.id === mark);
  if (m) out.push({ who: 'me', label: ownerSeat === mark ? 'Me: leave' : seatMark(m) ? `Me: sit at ${label(mark)}` : `Me: stand at ${label(mark)}`, fn: () => takeSeat(ownerSeat === mark ? null : mark) });
  return out;
}
window.__placeChoices = (mark) => placeChoices(mark).map((c) => ({ who: c.who, label: c.label }));
window.__placeAs = (mark, who) => { const c = placeChoices(mark).find((x) => x.who === who); return c ? (c.fn(), true) : false; };
// Tests: how far each thigh's middle is above what is under it in the room (a seat's cushion), and that part's name.
// Tests: each sole's height over the ground under it (the room's surface, else the page's floor at 0).
window.__feetGap = () => {
  if (!vrm) return null;
  const rc = new THREE.Raycaster(), meshes = [];
  vrm.scene.traverse((o) => { if (o.isMesh && o.visible) { meshes.push(o); o.geometry.boundingBox = null; if (o.isSkinnedMesh) { o.boundingSphere = null; o.boundingBox = null; } } });
  return ['left', 'right'].map((side) => {
    const f = vrm.humanoid.getRawBoneNode(`${side}Foot`)?.getWorldPosition(new THREE.Vector3());
    if (!f) return null;
    rc.set(f.clone().setY(f.y + 0.3), new THREE.Vector3(0, -1, 0)); rc.far = 3;
    const g = stageSet.world ? rc.intersectObject(stageSet.world, true)[0] : null;
    const ground = g ? g.point.y : 0;
    rc.set(new THREE.Vector3(f.x, ground - 0.5, f.z), new THREE.Vector3(0, 1, 0)); rc.far = 1.5;
    const sole = rc.intersectObjects(meshes, false)[0];
    return { ground: +ground.toFixed(3), on: g?.object.name || null, sole: sole ? +sole.point.y.toFixed(3) : null, foot: +f.y.toFixed(3), scale: +vrm.scene.scale.x.toFixed(3), bodyY: +vrm.scene.position.y.toFixed(3), worldY: +(stageSet.world?.getWorldPosition(new THREE.Vector3()).y ?? 0).toFixed(3) };
  });
};
// Tests: how far the lowest sole is off the ground under the body (bones less their rest height, as Motion grounds).
window.__soleGap = () => {
  if (!vrm || !motion?.soleRest) return null;
  const k = vrm.scene.scale.y, p = new THREE.Vector3(), rc = new THREE.Raycaster();
  let low = Infinity, at = null;
  for (const [b, rest] of motion.soleRest) { b.getWorldPosition(p); const y = p.y - rest * k; if (y < low) { low = y; at = p.clone(); } }
  rc.set(at.clone().setY(at.y + 0.5), new THREE.Vector3(0, -1, 0)); rc.far = 3;
  const g = stageSet.world ? rc.intersectObject(stageSet.world, true).find((h) => !/beam|light|ray/i.test(h.object.name)) : null;
  return { sole: +low.toFixed(3), ground: +(g ? g.point.y : 0).toFixed(3), gap: +(low - (g ? g.point.y : 0)).toFixed(3), drop: motion.groundDrop ?? null, idle: motion.idleName || null, scale: +k.toFixed(3) };
};
// Tests: the room's surface straight under a world point (the top of a cushion), or null.
window.__surfaceUnder = (x, y, z) => { const rc = new THREE.Raycaster(new THREE.Vector3(x, y + 0.3, z), new THREE.Vector3(0, -1, 0), 0, 2); const h = stageSet.world ? rc.intersectObject(stageSet.world, true)[0] : null; return h ? +h.point.y.toFixed(3) : null; };
window.__thighGap = () => {
  if (!vrm || !stageSet.world) return null;
  const rc = new THREE.Raycaster();
  return ['left', 'right'].map((side) => {
    const a = vrm.humanoid.getRawBoneNode(`${side}UpperLeg`)?.getWorldPosition(new THREE.Vector3()), b = vrm.humanoid.getRawBoneNode(`${side}LowerLeg`)?.getWorldPosition(new THREE.Vector3());
    if (!a || !b) return null;
    const mid = a.lerp(b, 0.5);
    rc.set(mid, new THREE.Vector3(0, -1, 0)); rc.far = 2;
    const h = rc.intersectObject(stageSet.world, true)[0];
    return h ? { gap: +h.distance.toFixed(3), on: h.object.name, y: +mid.y.toFixed(3) } : null;
  });
};
// Tests: the camera at a bone of the page's own body, from `dist` metres at the given height (world), facing it.
window.__lookAtBone = (bone, dist = 0.6, eyeY = 1.55) => {
  const b = vrm?.humanoid.getRawBoneNode(bone);
  if (!b) return false;
  const c = b.getWorldPosition(new THREE.Vector3()), fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(vrm.scene.quaternion);
  orbited = true;
  Object.assign(controls, { minDistance: 0, maxDistance: 100, minAzimuthAngle: -Infinity, maxAzimuthAngle: Infinity, minPolarAngle: 0, maxPolarAngle: Math.PI });
  const flat = Math.sqrt(Math.max(0.01, dist * dist - (eyeY - c.y) ** 2));
  camera.position.set(c.x + fwd.x * flat, eyeY, c.z + fwd.z * flat);
  controls.target.copy(c); controls.update();
  return true;
};
window.__sides = (meshName, double) => { let k = 0; vrm?.scene.traverse((o) => { if (o.isMesh && (o.name === meshName || o.parent?.name === meshName)) for (const m of [].concat(o.material)) { m.side = double ? THREE.DoubleSide : THREE.FrontSide; m.needsUpdate = true; k++; } }); return k; };
// Whether a seated body's shins are under its seat (a ray straight up from mid-shin meets the seat's node), per leg.
window.__shinsUnder = (who = 'self') => {
  const m = who === 'self' ? null : meeting.member(who), body = m ? m.vrm : vrm, u = m ? m.spot && stageSet.spotOf(m.spot.mark)?.uses : roomUse;
  let node = null;
  stageSet.world?.traverse((o) => { if (!node && u?.node && ((o.userData?.name ?? o.name) === u.node)) node = o; });
  if (!body || !node) return null;
  const rc = new THREE.Raycaster();
  return ['left', 'right'].map((side) => {
    const k = body.humanoid.getRawBoneNode(`${side}LowerLeg`)?.getWorldPosition(new THREE.Vector3()), f = body.humanoid.getRawBoneNode(`${side}Foot`)?.getWorldPosition(new THREE.Vector3());
    const nk = body.humanoid.getNormalizedBoneNode(`${side}LowerLeg`)?.getWorldPosition(new THREE.Vector3());
    if (!k || !f) return null;
    const mid = k.clone().lerp(f, 0.5);
    rc.set(mid, new THREE.Vector3(0, 1, 0)); rc.far = 0.6;
    const hit = rc.intersectObject(node, true)[0];
    return { under: !!hit, gap: hit ? +hit.distance.toFixed(3) : null, knee: k.toArray().map((x) => +x.toFixed(3)), nknee: nk?.toArray().map((x) => +x.toFixed(3)) };
  });
};
window.__spotOf = (id) => { const s = stageSet.spotOf(id); return s && { pos: s.pos.toArray().map((x) => +x.toFixed(3)), yaw: +s.yaw.toFixed(3) }; };
// Where the camera looks now, as a unit vector, and where it is: a viewer seat must face the stage.
window.__view = () => { const d = new THREE.Vector3(); camera.getWorldDirection(d); return { at: camera.position.toArray(), dir: d.toArray() }; };
window.__place = (who, mark) => { const m = meeting.member(who); return m ? meeting.putOn(m, mark) : Promise.resolve(false); };
window.__useRoom = useRoom;  // tests too
window.__pointAtNode = (name) => {
  const o = stageSet.group?.getObjectByName(name);
  if (!o) return null;
  const v = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3()).project(camera);
  return window.__pointAt(v.x, v.y);
};
window.__nodeBox = (name) => { const o = stageSet.nodesNamed(name)[0]; if (!o) return null; const bb = new THREE.Box3().setFromObject(o); return [bb.min.toArray(), bb.max.toArray()].map((v) => v.map((x) => +x.toFixed(3))); };
window.__nodeAt = (name) => { const o = stageSet.group?.getObjectByName(name); return o ? new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3()).toArray() : null; };
window.__idle = () => motion?.idleName || '';
window.__standHips = () => (motion?.hipsRest?.y || 0) * (vrm?.scene.scale.y || 1);
window.__roomUses = () => roomUses().map(({ mark, node, play, label }) => ({ mark, node, clip: play, label }));
$('pointing-use').addEventListener('click', () => { const u = pointed?.use; setPointed(null); useRoom(u); });
let lastPointSaid = null;
function setPointed(p) {
  pointed = p ? { ...p, t: performance.now() } : null;
  $('pointing').hidden = !p;
  if (!p) return;
  $('pointing-what').textContent = p.what === 'agent' ? `Pointing at ${p.label}` : p.label ? `Pointing at: ${p.label}` : 'Pointing there';
  const choices = p.mark ? placeChoices(p.mark) : [];
  $('pointing-use').hidden = true;
  $('pointing-who').replaceChildren(...choices.map((c) => button(c.label, () => { setPointed(null); c.fn(); })));
  $('pointing-who').hidden = !choices.length;
  const m = marker(scene, p.at);
  setTimeout(() => { scene.remove(m); m.geometry.dispose(); m.material.dispose(); }, 2500);
  vrNote('pointed', [p.label, p.node || p.part || p.what || (p.yaw !== undefined ? `yaw ${p.yaw} pitch ${p.pitch}` : 'a part with no name')].filter(Boolean).join(' | '));
  // In a voice call, the voice hears it at once: "can you see this?" needs no second step.
  // The same thing pointed at again within 8 s is not asked again; a newer point replaces one still waiting (#4784
  // 348: four points at one thing, four identical answers in a row).
  const key = [p.label, p.node || p.part || p.what, p.yaw].join('|');
  const again = lastPointSaid && lastPointSaid.key === key && performance.now() - lastPointSaid.t < 8000;
  if (!again) lastPointSaid = { key, t: performance.now() };
  if (again) vrNote('pointed_again', 'not asked again');
  if (!again && call?.dc?.readyState === 'open') {
    // In a headset the trigger is the whole question (#4784 26: "nothing happened"): the agent answers in a few
    // words, once it and the owner are quiet. On a screen the point waits for the owner's words.
    const item = { type: 'message', role: 'system', content: [{ type: 'input_text', text: `The owner is pointing: ${pointingWords(p)}` }] };
    voiceSay(call, item, renderer.xr.isPresenting ? { type: 'response.create', response: { instructions: 'The owner just pointed at something with the trigger. In one short sentence, say what it is, as you see it; ask what they want with it only if it is not clear.' } } : null, { point: true });
  }
}
// The pointing as words ahead of the owner's next message, once; stale after two minutes. A laser spot counts too.
function takePointing() {
  const p = pointed && performance.now() - pointed.t < 120000 ? pointed : null;
  setPointed(null);
  const l = laser.spot && performance.now() - laser.spot.t < 120000 && !laser.spot.taken ? laser.spot : null;
  if (l) l.taken = true;
  // One point, one account: a laser spot as new as the pick (or newer) is the point; the older or coarser caption
  // goes (#4784 345: "the floor" from one pick, "wall pieces" from the other, for one dot).
  const both = p && l && l.t >= p.t - 1500;
  return (p && !both ? pointingWords(p) + ' ' : '') + (l ? `(The owner is pointing at: ${l.words} Spot ${l.id}.) ` : '');
}

// A thing handed to the agent fires on its fire clip too (#4784 330: the blaster worked in the owner's hand, never in
// hers): the clip's own copy stays away while her hand is full, so the shot comes from what she holds, at the
// clip's fire times (from the pack's placement for that clip, else 0.1 s in).
const heldFire = new Map();
function agentHeldFire(dt) {
  const P = motion?.props;
  if (!P?.fireCheck) return;
  const by = (motion.lastActive || []).find((a) => a.weight > 0.25 && /(^|[-_])(fire|shoot|shot)([-_]|$)/i.test(a.name));
  // Her point move lights a laser she holds (#4784 347: handed over unlit, it never came on in her hand).
  const pointing = (motion.lastActive || []).some((a) => a.weight > 0.25 && /(^|[-_])(point|laser|aim)/i.test(a.name));
  if (pointing) for (const [, a] of hands.agentHolds) { const e = emitterOf(a.x.node); if (e && e.userData.beamOff) { e.userData.beamOff = false; fx.watch(a.x.node); } }
  for (const [side, a] of hands.agentHolds) {
    const n = a.x.node;
    if (!muzzleOf(n)) continue;
    let st = heldFire.get(n);
    if (!st) { st = { obj: n }; heldFire.set(n, st); }
    if (!by) { st.fireT = null; continue; }
    const at = P.list.map((p) => P.placementFor(p, by.name)).find((x) => x?.fire_at || x?.prop_anim?.at) || {};
    P.fireCheck(st, at, by, dt);
  }
  for (const n of heldFire.keys()) if (![...hands.agentHolds.values()].some((a) => a.x.node === n)) heldFire.delete(n);
}
window.__fxObj = () => fx;
window.__agentFireNow = (name = 'blaster-fire') => { const P = motion?.props; const st = { obj: hands.agentHolds.get('right')?.x.node }; if (!st.obj) return null; const before = fx.fired; let t = 0; while (t < 1) { t += 1 / 60; P.fireCheck(st, {}, { name, t }, 1 / 60); } return fx.fired - before; };

// The laser as a pointer (the owner's ask, 2026-12-06): where the beam of a laser in the owner's hand rests for
// 0.6 s on one part, that part is a spot: the node path in the set's own names, its label, the material, the face,
// the point in set and node space, the normal. Kept on the server (the agent reads /agent/v1/spots) and told to the
// agent's voice at once, so "this", "here" and "that" mean that spot; the photo comes on the agent's ask.
const laser = { on: null, since: 0, spot: null, spots: new Map() };
function ownerHolds(obj) {
  for (const h of hands?.held?.values?.() || []) for (let o = obj; o; o = o.parent) if (o === h.node) return true;
  return false;
}
// The ray of a lit laser in your hand, from its emitter along its aim; null when none is lit.
function laserRay() {
  for (const [e, b] of fx.emitters) {
    if (!b.beam.visible || !ownerHolds(b.from)) continue;
    return new THREE.Raycaster(e.getWorldPosition(new THREE.Vector3()), aimOf(e, b.from));
  }
  return null;
}
function ownerPoint(ray0) {
    if (watch.root?.visible && ray0 && ray0.intersectObject(watch.root, true).length) { clickWatch('point'); return; }
    // With a lit laser in your hand, the point is where its beam lands, not the controller's own ray: they part by
    // the prop's angle in the hand, and the caption said floor while the spot said the wall (#4784 345).
    const ray = laserRay() || ray0;
    const p = pick(ray, { set: stageSet, body: vrm?.scene, agent: status?.agent });
    if (!p || adventurePoint(p)) return;
    spotFromRay(ray);
    // In a headset there is no button to press: the trigger on a room prop uses it (again: stands up).
    const choices = p.mark ? placeChoices(p.mark) : [];
    if (choices.length === 1) { choices[0].fn(); return; }  // one thing to do: the trigger does it
    setPointed(p);
    if (choices.length) { vrMenu = { mark: p.mark, items: choices }; vr.lastDrawn = ''; if (vr.panelHidden) vr.setPanelShown(true); }
}
// Tests: the trigger's point with a given controller ray (from, dir), and the caption the voice would get.
window.__pointWithRay = (from, dir) => { ownerPoint(new THREE.Raycaster(new THREE.Vector3(...from), new THREE.Vector3(...dir).normalize())); return pointed && { label: pointed.label, at: pointed.at }; };
window.__takePointing = () => takePointing();
window.__laserRay = () => { const r = laserRay(); return r && { from: r.ray.origin.toArray(), dir: r.ray.direction.toArray() }; };
function laserWatch() {
  let hit = null;
  for (const [, b] of fx.emitters) if (b.hitFull && b.beam.visible && ownerHolds(b.from)) { hit = b.hitFull; break; }
  const now = performance.now();
  if (!hit) { laser.on = null; return; }
  const same = laser.on && laser.on.object === hit.object && laser.on.point.distanceTo(hit.point) < 0.05;
  if (!same) { laser.on = { object: hit.object, point: hit.point.clone() }; laser.since = now; return; }
  if (now - laser.since < 600) return;
  const last = laser.spot;
  if (last && last.object === hit.object && last.point.distanceTo(hit.point) < 0.1 && now - last.t < 20000) return;
  laser.since = now + 1e9;  // once per rest
  makeSpot(hit).catch((e) => report('spot', e.message));
}
function spotOf(hit, by = 'owner') {
  const world = stageSet.world, r3 = (v) => v.toArray().map((x) => +x.toFixed(3));
  const path = [];
  let inSet = false, onAgent = false;
  for (let o = hit.object; o; o = o.parent) {
    if (o === world) { inSet = true; break; }
    if (o === vrm?.scene) { onAgent = true; break; }
    const n = o.userData?.name ?? o.name;
    if (n && path[path.length - 1] !== n && !/^(Scene|AuxScene|RootNode|root)$/.test(n)) path.push(n);
  }
  const labels = stageSet.doc?.labels || {};
  const named = path.find((n) => labels[n]);
  const mats = [].concat(hit.object.material || []);
  const mat = mats[hit.face?.materialIndex ?? 0] || mats[0];
  const n = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : null;
  const eye = new THREE.Vector3().setFromMatrixPosition((renderer.xr.isPresenting ? renderer.xr.getCamera() : camera).matrixWorld);
  const spot = {
    on: inSet ? 'set' : onAgent ? 'agent' : 'thing', set: stageSet.doc?.id || stageSet.id || '', set_sha256: stageSet.doc?.sha256 || '', set_title: stageSet.doc?.title || '',
    node: path[0] || '', node_path: path, label: named ? labels[named].label || named : '', about: named ? labels[named].about || '' : '',
    material: mat?.name || '', face: hit.faceIndex ?? null,
    point_set: inSet ? r3(world.worldToLocal(hit.point.clone())) : null, point_local: r3(hit.object.worldToLocal(hit.point.clone())),
    normal: n && inSet ? r3(n.clone().transformDirection(new THREE.Matrix4().copy(world.matrixWorld).invert()).normalize()) : n ? r3(n) : null,
    eye: inSet ? r3(world.worldToLocal(eye.clone())) : r3(eye), distance: +hit.distance.toFixed(3),
  };
  const what = spot.on === 'agent' ? `your own body (${spot.node || 'a part'})` : spot.label ? `${spot.label} (node ${spot.node}${path.length > 1 ? ', in ' + path.slice(1, 4).join(' / ') : ''})` : spot.node ? `the node ${spot.node}${path.length > 1 ? ' in ' + path.slice(1, 4).join(' / ') : ''}` : 'a part with no name';
  spot.by = by;
  spot.words = `${what}${spot.material ? `, material ${spot.material}` : ''}${spot.point_set ? `, at ${spot.point_set.join(' ')} in the room ${spot.set}` : ''}, ${spot.distance} m from ${by === 'agent' ? 'your laser' : 'the owner'}.`;
  // Everything else that is at that point too (#4784 366: two props clashing read as one): other parts of the room
  // whose bounds take in the point, a room's shell (floor, walls: big on two sides) left out. Nearest first.
  if (inSet) {
    const others = thingsAt(hit.point, path);
    if (others.length) {
      spot.also = others.map((o) => ({ node: o.node, label: o.label }));
      spot.words += ` Also at that point (its bounds take it in: touching, standing on it, or overlapping, which a look at the photo tells): ${others.map((o) => (o.label ? `${o.label} (node ${o.node})` : `the node ${o.node}`)).join(', ')}.`;
    }
  }
  return spot;
}
function thingsAt(point, first) {
  const world = stageSet.world, labels = stageSet.doc?.labels || {}, out = new Map();
  if (!world) return [];
  const box = new THREE.Box3(), size = new THREE.Vector3(), c = new THREE.Vector3();
  world.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    for (let x = o; x; x = x.parent) { if (!x.visible || x.userData?.fx || x.userData?.ui) return; if (x === world) break; }
    let named = null, top = null;
    for (let x = o; x && x !== world; x = x.parent) { const n = x.userData?.name ?? x.name; if (!n || /^(Scene|AuxScene|RootNode|root)$/.test(n)) continue; top ||= n; if (labels[n]) { named = n; break; } }
    const node = named || top;
    if (!node || first.includes(node) || out.has(node)) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    box.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld);
    box.getSize(size);
    if ([size.x, size.y, size.z].filter((v) => v > 5).length >= 2) return;  // a floor, a wall, the sky
    if (!box.expandByScalar(0.03).containsPoint(point)) return;
    out.set(node, { node, label: labels[node]?.label || '', d: box.getCenter(c).distanceTo(point) });
  });
  return [...out.values()].sort((a, b) => a.d - b.d).slice(0, 4);
}
window.__setWorld = () => stageSet.world;
window.__Box3 = THREE.Box3;
window.__Mat4 = THREE.Matrix4; window.__Quat = THREE.Quaternion;
window.__thingsAt = (x, y, z, first = []) => thingsAt(stageSet.world.localToWorld(new THREE.Vector3(x, y, z)), first);
// The trigger's point is a spot too (2026-12-06: the owner pointed the controller's own ray at the frosted glass,
// not the laser toy, and the agent had no spot to file): the first shown part of the room or a body on that ray.
function spotFromRay(ray) {
  const targets = [stageSet.world, vrm?.scene].filter(Boolean);
  for (const h of ray.intersectObjects(targets, true)) {
    let ok = true;
    for (let o = h.object; o; o = o.parent) { if (!o.visible || o.userData?.fx || o.userData?.ui) { ok = false; break; } }
    if (ok) { makeSpot(h, { quiet: true }).catch((e) => report('spot', e.message)); return; }
  }
}
async function makeSpot(hit, { quiet = false, by = 'owner' } = {}) {
  const s = spotOf(hit, by);
  const kept = await api('POST', '/api/spots', s);
  laser.spot = { ...kept, object: hit.object, point: hit.point.clone(), eyeW: new THREE.Vector3().setFromMatrixPosition((renderer.xr.isPresenting ? renderer.xr.getCamera() : camera).matrixWorld), t: performance.now() };
  laser.spots.set(kept.id, laser.spot);
  if (laser.spots.size > 40) laser.spots.delete(laser.spots.keys().next().value);
  vrNote('laser_spot', `${kept.id} ${s.words}`);
  if (by === 'agent') return kept;  // her own point: the call that asked for it has the answer
  const text = `The owner's laser pointer is resting on: ${s.words} Spot id ${kept.id}. When the owner says this, here or that now, he means this spot. To show it: avatar_spot show; to have the room's maker fix it: avatar_spot refine with his words as he said them.`;
  const item = { type: 'message', role: 'system', content: [{ type: 'input_text', text }] };
  if (quiet) { if (call?.dc?.readyState === 'open') voiceSay(call, { ...item, content: [{ type: 'input_text', text: `That point is spot ${kept.id} (avatar_spot show or refine).` }] }, null, { spotNote: true }); }
  else if (call?.dc?.readyState === 'open') voiceSay(call, item, null);
  if (meeting.on) for (const m of meeting.members) if (m.own && m.rt?.open) meeting.send(m, { type: 'conversation.item.create', item });
  return kept;
}
// A photo of a spot, from where the owner stood, the point marked in red.
function spotCamera(id) {
  const sp = laser.spots.get(id);
  if (!sp) return null;
  const c = new THREE.PerspectiveCamera(45, 4 / 3, 0.02, 200);
  const back = sp.eyeW.clone().sub(sp.point);
  c.position.copy(sp.point).addScaledVector(back.normalize(), Math.min(Math.max(sp.eyeW.distanceTo(sp.point), 0.6), 4));
  c.lookAt(sp.point);
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.012 * Math.max(1, c.position.distanceTo(sp.point)), 12, 10), new THREE.MeshBasicMaterial({ color: 0xff2020, toneMapped: false, depthTest: false }));
  // A spot on the room: the room alone in the photo (an agent standing in the way, the beam's line now, a body),
  // so the dot is on the part he meant; the dot itself drawn over all.
  const hidden = [];
  if (sp.on === 'set') for (const o of scene.children) if (o !== stageSet.group && !o.isLight && o.visible) { o.visible = false; hidden.push(o); }
  dot.renderOrder = 999; dot.position.copy(sp.point); scene.add(dot);
  return { cam: c, restore: () => { for (const o of hidden) o.visible = true; scene.remove(dot); dot.geometry.dispose(); dot.material.dispose(); } };
}
// The agent points her laser at a thing by name (#4784 370: "point the laser at the piano"; the beam could only go
// where her clip held it). The thing is found by its label or node name; the laser in her hand is turned so its beam
// runs to the thing's middle and held there; where it lands is a spot, raised as the owner's are (one path).
const agentAim = { on: null };
const wordsOf = (x) => String(x || '').toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\b(the|a|an|that|this|at|to|on)\b/g, ' ').replace(/\s+/g, ' ').trim();
function findThing(asked) {
  const world = stageSet.world, labels = stageSet.doc?.labels || {}, a = wordsOf(asked);
  if (!world || !a) return null;
  const nodes = new Map();
  world.traverse((o) => { const n = o.userData?.name ?? o.name; if (n && !nodes.has(n)) nodes.set(n, o); });
  const score = (name) => {
    const l = wordsOf(labels[name]?.label), n = wordsOf(name);
    if (l === a || n === a) return 4;
    if ((l && (` ${l} `).includes(` ${a} `)) || (` ${n} `).includes(` ${a} `)) return 3 - Math.min(1, ((l || n).length - a.length) / 40);
    const words = a.split(' ').filter((w) => w.length > 2);
    const hit = words.filter((w) => (` ${l} ${n} `).includes(` ${w}`)).length;
    return hit ? hit / words.length : 0;
  };
  let best = null, top = 0;
  for (const [name, o] of nodes) {
    let shown = true; for (let x = o; x && x !== world; x = x.parent) if (!x.visible) { shown = false; break; }
    if (!shown) continue;
    const sc = score(name) + (labels[name] ? 0.01 : 0);
    if (sc > top) { top = sc; best = { name, obj: o, label: labels[name]?.label || name }; }
  }
  return top >= 0.5 ? best : null;
}
function agentLaser() {
  for (const [side, a] of hands.agentHolds) { const e = emitterOf(a.x.node); if (e) return { side, node: a.x.node, e }; }
  // A laser worn in a hand (avatar_wear, #4784 496): the same pointer, held by its placement rather than caught.
  for (const [, h] of motion?.props?.held || []) {
    const e = h?.obj && h.obj.visible !== false && /Hand$/.test(h.at?.bone || '') && emitterOf(h.obj);
    if (e) return { side: /^left/i.test(h.at.bone) ? 'left' : 'right', node: h.obj, e };
  }
  return null;
}
const inAgentHand = (node) => [...hands.agentHolds.values()].some((h) => h.x.node === node) || agentLaser()?.node === node;
async function pointAnswer(ask, body) { try { await api('POST', '/api/point-answer', { ask, ...body }); } catch (e) { report('point', e.message); } }
function agentPointAt(asked, ask) {
  const t = findThing(asked);
  if (!t) return pointAnswer(ask, { error: `no ${JSON.stringify(asked)} in this room` });
  const l = agentLaser();
  if (!l) return pointAnswer(ask, { error: 'no laser in your hand: take the laser pointer first, then point' });
  // Its middle, else the first part of it her laser can see (a stool behind a piano: its top, a corner, an edge).
  const box = new THREE.Box3().setFromObject(t.obj), mid = box.getCenter(new THREE.Vector3()), from = l.e.getWorldPosition(new THREE.Vector3());
  const k = [0.5, 0.85, 0.15], tries = [mid, new THREE.Vector3(mid.x, box.min.y + (box.max.y - box.min.y) * 0.95, mid.z)];
  for (const x of k) for (const y of k) for (const z of k) tries.push(new THREE.Vector3(box.min.x + (box.max.x - box.min.x) * x, box.min.y + (box.max.y - box.min.y) * y, box.min.z + (box.max.z - box.min.z) * z));
  const sees = (pt) => { const d = pt.clone().sub(from), h = fx.cast(from, d.clone().normalize(), d.length() + 1, l.node); return h && under(h.object, t.obj); };
  const c = tries.find(sees) || mid;
  l.e.userData.beamOff = false; fx.watch(l.node);
  if (agentAim.on && agentAim.on.ask !== ask) { agentAim.on.node.quaternion.copy(agentAim.on.q0); }
  agentAim.on = { ...l, thing: t, target: stageSet.world.worldToLocal(c), q0: l.node.quaternion.clone(), ask, t0: performance.now(), since: 0, done: false };
  vrNote('agent_point', `${t.label} (${t.name})`);
}
function under(o, root) { for (let x = o; x; x = x.parent) if (x === root) return true; return false; }
const _q = new THREE.Quaternion(), _pq = new THREE.Quaternion();
function agentAimStep() {
  const A = agentAim.on;
  if (!A) return;
  const now = performance.now();
  if (!A.node.parent || !inAgentHand(A.node) || (A.done && now - A.done > 8000)) {
    if (A.node.parent) A.node.quaternion.copy(A.q0);
    if (!A.done) pointAnswer(A.ask, { error: 'the laser left your hand before it landed' });
    agentAim.on = null; return;
  }
  // Turn the laser in her hand so the beam runs to the thing, from where her hand is this frame (twice: the turn
  // moves the emitter a little).
  const want = stageSet.world.localToWorld(A.target.clone());
  A.node.quaternion.copy(A.q0);
  for (let i = 0; i < 2; i++) {
    A.node.updateMatrixWorld(true);
    const at = A.e.getWorldPosition(new THREE.Vector3()), dir = aimOf(A.e, A.node), to = want.clone().sub(at).normalize();
    _q.setFromUnitVectors(dir, to);
    A.node.parent.getWorldQuaternion(_pq);
    A.node.quaternion.premultiply(_pq.clone().invert().multiply(_q).multiply(_pq));
  }
  A.node.updateMatrixWorld(true);
}
function agentAimWatch() {
  const A = agentAim.on;
  if (!A || A.done) return;
  const b = fx.emitters.get(A.e), now = performance.now();
  const hit = b?.hitFull;
  const onIt = hit && under(hit.object, A.thing.obj);
  if (onIt) { A.since ||= now; } else A.since = 0;
  const landed = onIt && now - A.since > 400, late = now - A.t0 > 4000;
  if (!landed && !late) return;
  A.done = now;
  if (!hit) { pointAnswer(A.ask, { error: `the beam reaches nothing on the way to ${A.thing.label}` }); return; }
  makeSpot(hit, { by: 'agent' }).then((kept) => pointAnswer(A.ask, onIt ? { spot: kept, on: A.thing.name }
    : { spot: kept, on: A.thing.name, blocked: `the beam stops on ${kept.label || kept.node || 'something'} before ${A.thing.label}` }))
    .catch((e) => pointAnswer(A.ask, { error: e.message }));
}
window.__agentAim = () => agentAim.on && { thing: agentAim.on.thing.name, done: !!agentAim.on.done };
window.__findThing = (w) => { const t = findThing(w); return t && t.name; };
window.__viewFar = () => ({ camera: camera.far, set: viewFar() });
window.__laserSpot = () => laser.spot && { id: laser.spot.id, words: laser.spot.words, node: laser.spot.node, node_path: laser.spot.node_path, point_set: laser.spot.point_set, on: laser.spot.on, material: laser.spot.material };
$('pointing-x').addEventListener('click', () => setPointed(null));
window.__pointAt = (x, y) => { pointRay.setFromCamera(new THREE.Vector2(x, y), camera); const p = pick(pointRay, { set: stageSet, body: vrm?.scene, agent: status?.agent }); if (p && !adventurePoint(p)) { setPointed(p); spotFromRay(pointRay); } return p; };  // tests too
{
  let down = null;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now() }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!down || renderer.xr.isPresenting) return;
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y), dt = performance.now() - down.t;
    down = null;
    if (moved > 6 || dt > 500) return;  // a drag turns the view; only a plain click or tap points
    const r = canvas.getBoundingClientRect();
    window.__pointAt(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  });
}

function showSet(doc) {
  const key = doc ? JSON.stringify(doc) : '';
  if (key === setNow.key) return;
  setNow.key = key;
  // The same room, a newer file (the store swapped it while you are in it, #4784 246): it reloads where you are; you
  // stay where you stand. Another room: your seat and the guests' places were that room's, and you start at its door.
  const same = !!doc && stageSet.doc?.id === doc.id;
  setNow.same = same;
  roomUse = null; window.__roomUse = null;
  if (!same) {
    ownerSeat = null; window.__ownerSeat = null;
    for (const m of meeting.members) if (m.spot) meeting.putOn(m, null);
  }
  playAmbience(doc);
  const ticket = ++setNow.ticket;
  const settle = () => {
    camera.far = viewFar();
    camera.fov = FOV;
    camera.updateProjectionMatrix();
    if (controls && !stageSet.doc) freeControls();
    if (vr) { if (vr.ar) vr.roomShown = !stageSet.doc; else vr.room.visible = !stageSet.doc; if (renderer.xr.isPresenting && !setNow.same) vr.home(); }
    window.__set = stageSet.doc ? { id: stageSet.doc.id, kind: stageSet.doc.kind, shaders: stageSet.shaderNotes || [] } : null;
    for (const n of stageSet.shaderNotes || []) if (n.error) report('set_shader', `${stageSet.doc.id} ${n.node}: ${n.error}`.slice(0, 200));
    fillRoomUses();
    pickIdle();
    orbited = false;
    if (vrm && RENDER) frameModel(); else placeCamera();
  };
  if (!doc) { stageSet.clear(); settle(); return; }
  bg.name = '';
  adventure.start(null);
  bg.ready = stageSet.load(doc, () => ticket === setNow.ticket).then((on) => {
    if (!on) return;
    adventure.start(doc);  // an escape room starts in its start state
    if (film.el.src) filmChanged();  // a film playing goes on this room's screens
    picMat.clear(); showPictures();  // the owner's pictures in this room's frames
    setupMirrors(); mirrorKey = `${stageSet.doc?.id}|${mirrorPictured().join(',')}`;
    $('room-uses').dataset.key = ''; fillRoomUses();
    scene.background = new THREE.Color(0x000000);
    settle();
  }, (e) => {
    if (ticket !== setNow.ticket) return;
    playAmbience(null);
    stageSet.clear();
    settle();
    scene.background = new THREE.Color(BACKGROUNDS.nebula);
    report('set', `${doc.id}: ${e.message || e}`);
  });
}
// In VR, from the panel: the next of the sets, then the page's plain floor again.
function nextRoom() {
  const ids = [...(state.sets || []).map((x) => x.id), 'nebula'];
  patch({ background: ids[(ids.indexOf(state.background) + 1) % ids.length] }).catch((e) => addMsg('error', e.message));
}
// By its title (as the voice says it) or id.
function goToRoom(room) {
  const want = String(room).toLowerCase().trim();
  const set = (state?.sets || []).find((x) => x.title?.toLowerCase() === want || x.id === want);
  const id = set ? set.id : want === 'nebula' ? 'nebula' : null;
  if (!id) return `There is no room called "${room}" here.`;
  vrNote('room_by_voice', `${room} -> ${id}`);
  if (state.background !== id) patch({ background: id }).catch((e) => addMsg('error', e.message));
  return `Done: you are both in ${set?.title || 'Nebula'} now.`;
}
window.__goToRoom = goToRoom;
// The room after this one in the Room button's cycle, fetched now into the browser's cache (its files are kept by
// sha), so the next press shows it without a download (#4784 206).
const warmed = new Set();
function warmNextRoom() {
  const sets = state?.sets || [];
  const i = sets.findIndex((x) => x.id === state.background);
  const next = sets[(i + 1) % Math.max(1, sets.length)];
  if (!next?.sha256 || warmed.has(next.sha256) || next.id === state.background) return;
  warmed.add(next.sha256);
  fetch(`/api/sets/${encodeURIComponent(next.id)}/file?v=${next.sha256.slice(0, 12)}`, { priority: 'low' }).then((r) => r.arrayBuffer()).catch(() => warmed.delete(next.sha256));
}
window.__warmed = () => [...warmed];
function setBackground(name) {
  // A video can ask for its own background; the page's setting stays as it is.
  if (RENDER && renderJob?.background) name = renderJob.background;
  const set = (state.sets || []).find((x) => x.id === name);
  if (stageSet.doc?.id !== set?.id) hands?.clear();
  if (grabs.size && stageSet.doc?.id !== set?.id) { for (const h of grabs.values()) h.frame.parent?.remove(h.frame); grabs.clear(); postHeld(); }  // the old room's things go with it
  showSet(set);
  setTimeout(warmNextRoom, 4000);
  if (set) return;
  vr?.floorFor(BACKGROUNDS[name] !== undefined ? name : 'picture');
  if (!(state.custom_backgrounds || []).includes(name)) {
    bg.name = '';
    scene.background = new THREE.Color(BACKGROUNDS[name] ?? BACKGROUNDS.nebula);
    bg.ready = Promise.resolve();
    return;
  }
  if (bg.name === name) { if (bg.tex) scene.background = bg.tex; return; }
  bg.name = name;
  bg.ready = new Promise((done) => {
    bgLoader.load(`/api/backgrounds/${encodeURIComponent(name)}/file`, (t) => {
      if (bg.name !== name) { t.dispose(); done(); return; }
      t.colorSpace = THREE.SRGBColorSpace;
      bg.tex?.dispose();
      bg.tex = t;
      scene.background = t;
      coverBackground();
      done();
    }, undefined, () => { report('background', name); done(); });
  });
}

function resize() {
  if (RENDER) return;
  renderer.setSize(innerWidth, innerHeight, false);
  coverBackground();
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  // A keyboard opening resizes the page: keep a view the owner chose.
  if (orbited) setViewOffset(); else placeCamera();
}
addEventListener('resize', resize);
let lastPointer = -1e9;
addEventListener('pointermove', (e) => { lastPointer = performance.now(); pointer.set((e.clientX / innerWidth) * 2 - 1, -((e.clientY / innerHeight) * 2 - 1)); });

function placeCamera() {
  if (renderer.xr.isPresenting) return;
  if (game?.on) return gameCamera();
  if (ownerSeat && seatCamera()) return;
  const zoom = state && !RENDER ? state.zoom : 1;
  const narrow = camera.aspect < 0.8 && !RENDER ? 1.25 : 1;
  // Zooming in aims at the face, so it never crops the head.
  const y = framing.y + (framing.face ? (framing.face - framing.y) * Math.min(1, Math.max(0, zoom - 1)) : 0);
  let dist = (framing.dist * narrow) / zoom;
  if (stageSet.limits) {
    const f = fitDistance(dist, FOV, [0.4, stageSet.limits.distance_m[1]]);  // closer is the owner's own zoom
    dist = f.dist;
    if (camera.fov !== f.fov) { camera.fov = f.fov; camera.updateProjectionMatrix(); }
  }
  // A weapon video that aims or shoots (#4784 441, "you're not aiming it straight"): seen from three-quarters on the
  // shooter's right, so the gun shows along its length pointing past the camera, not end-on into the lens.
  // A weapon video (#4784 453/454/469): a 3/4 front camera 35° off the barrel line, to the shooting side, at chest
  // height, so the gun points past the viewer along its length and both hands on it show.
  const gunShot = RENDER && [renderJob?.name, ...(renderJob?.then || [])].some((n) => /^weapon-/.test(n || ''));
  const yaw = gunShot ? -35 * Math.PI / 180 : 0;
  const chest = gunShot ? (vrm?.humanoid?.getNormalizedBoneNode('upperChest') || vrm?.humanoid?.getNormalizedBoneNode('chest'))?.getWorldPosition(new THREE.Vector3()).y : null;
  const camY = chest ?? y;
  camera.position.set(Math.sin(yaw) * dist, camY, Math.cos(yaw) * dist);
  camera.lookAt(0, y, 0);
  if (controls) { controls.target.set(0, y, 0); controls.update(); }
  setViewOffset();
}

// The chat sits on the right on a wide screen, so the model stands left of centre.
function setViewOffset() {
  if (camera.aspect > 1.2 && !RENDER) camera.setViewOffset(innerWidth, innerHeight, innerWidth * 0.14, 0, innerWidth, innerHeight);
  else camera.clearViewOffset();
}

let wornLook = null;
// Live puppeting (Bots & Borgs 0.57): the agent streams pose commands for the avatar shown here; the store's
// runtime (bundled, MIT, sha256 checked) solves each one on this body every frame. The page holds only a
// receive-only viewer token the store plugin minted for this avatar; the account key never comes near it.
let puppet = null, puppetConn = null, puppetFor = null;
// For the tests: a normalized bone's world rotation (x, y, z, w), so a pose can be measured.
window.__bone = (name) => {
  const b = vrm?.humanoid?.getNormalizedBoneNode(name);
  if (!b) return null;
  b.updateWorldMatrix(true, false);
  return b.getWorldQuaternion(new THREE.Quaternion()).toArray();
};
async function wirePuppet(id) {
  if (RENDER) return;
  const tok = state?.puppet?.[id];
  const key = tok && vrm && vrmId === id ? JSON.stringify([id, tok.token, tok.vrm_sha256]) : null;
  if (key === puppetFor) return;
  puppetConn?.close(); puppetConn = null; puppet = null; puppetFor = key;
  window.__puppet = key ? { id, state: 'rig' } : null;
  if (!key) return;
  try {
    // The rig comes through this server (it fetches it from the store with the token): the page needs no CORS from the store.
    const r = await fetch(`/api/puppet/rig/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (r.status === 202) { // the store is still measuring this body: try again shortly
      setTimeout(() => { if (puppetFor === key) { puppetFor = null; wirePuppet(id); } }, 8000);
      window.__puppet = { id, state: 'pending' };
      return;
    }
    if (!r.ok) throw new Error(`rig ${r.status}`);
    const rig = await r.json();
    if (puppetFor !== key || vrmId !== id || !vrm) return;
    puppet = puppetAttach(THREE, vrm, rig, { camera, localVoice: true, log: (m) => console.warn(m) });
    window.__puppet = { id, state: 'connecting', commands: 0 };
    puppetConn = puppetConnect(tok.ws, tok.token, {
      get rig() { return puppet.rig; },
      apply: (m) => { puppet?.apply(m); if (window.__puppet) window.__puppet.commands++; },
    }, {
      onHello: () => { if (window.__puppet) window.__puppet.state = 'live'; },
      onEnd: (reason) => { if (window.__puppet) window.__puppet.state = `ended: ${reason}`; },
      log: (m) => console.warn(m),
    });
  } catch (e) {
    window.__puppet = { id, state: `error: ${e.message || e}` };
  }
}
let wornLookJson = 'null';
async function parseVrm(raw, id, look) {
  const loader = new GLTFLoader();
  loader.register((p) => new VRMLoaderPlugin(p));
  const lite = lighten(raw, { look, budget: textureBudget({ render: !!RENDER }) / 2 ** (RENDER ? 0 : loadStarted(id)) });
  loader.register(capTextures(lite.caps));
  const gltf = await loader.parseAsync(lite.data, '');
  const v = gltf.userData.vrm;
  if (!v) throw new Error('this file has no VRM data');
  VRMUtils.rotateVRM0(v);
  v.scene.traverse((o) => { o.frustumCulled = false; });
  return v;
}

function dropTwin() {
  if (twin) { scene.remove(twin.scene); VRMUtils.deepDispose(twin.scene); }
  twin = null; twinFor = '';
}

// The plain body beside the detail one, seen only by the cameras that take photos and videos.
async function loadTwin(id) {
  if (twinFor === id && twin) return;
  dropTwin(); twinFor = id;
  try {
    const raw = await new THREE.FileLoader().setResponseType('arraybuffer').loadAsync(`/api/avatars/${id}/file`);
    const look = state?.avatars?.find((a) => a.id === id)?.look;
    const v = await parseVrm(raw, id, look);
    if (twinFor !== id || !vrmDetail) { VRMUtils.deepDispose(v.scene); return; }
    wearLook(v, look);
    v.scene.traverse((o) => o.layers.set(CAMERA_ONLY));
    scene.add(v.scene);
    twin = v;
  } catch (e) { report('detail_twin', e.message); }
}

// The owner's own photo or video: the detail body is seen by that camera, the plain twin is not (he pictures what he
// sees). Put back after the frame.
function detailToCamera(on) {
  if (!vrmDetail || !vrm) return;
  vrm.scene.traverse((o) => (on ? o.layers.enable(CAMERA_ONLY) : o.layers.disable(CAMERA_ONLY)));
  if (twin) twin.scene.visible = !on;
}
window.__eyeHides = () => { const c = viewCamera(), b = ownerBody?.vrm?.scene; if (!c.userData.eye || !b) return { eye: !!c.userData.eye, body: !!b }; const u = shooter.hideOwnHead(); const hid = !b.visible; u?.(); return { eye: true, body: true, hid, back: b.visible }; };
window.__ownerPhoto = async () => { const r = await shooter.photo(camera, { by: 'owner' }); return r.meta; };
// Before a photo or a video frame: the twin takes the detail body's place, pose and face.
window.__twinAt = () => { if (!twin || !vrm) return null; const w = (v, b) => v.humanoid.getNormalizedBoneNode(b).getWorldPosition(new THREE.Vector3()).toArray().map((x) => +x.toFixed(2)); return { twin: [...w(twin, "rightHand"), ...w(twin, "hips")], body: [...w(vrm, "rightHand"), ...w(vrm, "hips")] }; };
function poseTwin() {
  if (!vrmDetail || !vrm) return;
  if (!twin) return;  // not loaded yet: the photo shows no body rather than the private one
  // Where the body is in the world (it can sit inside a turned or moved group), not its own local place.
  vrm.scene.updateMatrixWorld(true);
  vrm.scene.matrixWorld.decompose(twin.scene.position, twin.scene.quaternion, twin.scene.scale);
  for (const [name, node] of Object.entries(vrm.humanoid.humanBones)) {
    const from = vrm.humanoid.getNormalizedBoneNode(name), to = twin.humanoid.getNormalizedBoneNode(name);
    if (from && to) { to.quaternion.copy(from.quaternion); if (name === 'hips') to.position.copy(from.position); }
    void node;
  }
  const em = vrm.expressionManager, te = twin.expressionManager;
  if (em && te) for (const n of Object.keys(te.expressionMap)) te.setValue(n, em.getValue(n) ?? 0);
  twin.update(1 / 30);
}
window.__detail = () => ({ showing: vrmDetail ? vrmDetail.slice(0, 12) : '', twin: !!twin, open: vrm ? (() => { const l = []; vrm.scene.traverse((o) => { if (o.isMesh && o.layers.mask === 1) l.push(`${o.name}<${o.parent?.name}`); }); return l.slice(0, 8); })() : [], layers: vrm ? [...new Set((() => { const l = []; vrm.scene.traverse((o) => { if (o.isMesh) l.push(o.layers.mask); }); return l; })())] : [] });

async function loadAvatar(id) {
  const want = detailWanted(id);
  if (id === vrmId && want === vrmDetail) return;
  vrmId = id;
  vrmDetail = want;
  if (!want) dropTwin();
  const ticket = ++loading;
  if (vrm) { scene.remove(vrm.scene); VRMUtils.deepDispose(vrm.scene); vrm = null; motion = null; wornLook = null; }
  puppetConn?.close(); puppetConn = null; puppet = null; puppetFor = null;
  $('empty').hidden = !!id;
  $('load-note').hidden = true;
  presets.clear();
  window.__avatar = { ready: false };
  if (!id) return;
  $('load-note').hidden = false;
  $('load-note').textContent = 'Loading the avatar…';
  const loader = new GLTFLoader();
  loader.register((p) => new VRMLoaderPlugin(p));
  // A device that did not survive this body last time (its app was killed) gets a lighter one.
  const failed = RENDER ? 0 : loadStarted(id);
  try {
    const file = new THREE.FileLoader().setResponseType('arraybuffer');
    const progress = (ev) => { if (ticket === loading && ev.total) $('load-note').textContent = `Loading the avatar… ${Math.round(ev.loaded / ev.total * 100)}%`; };
    let raw = null;
    // The detail file when the owner's private view is on (the server gives it to his own page only), else the body.
    if (want) raw = await file.loadAsync(`/api/avatars/${id}/detail`, progress).catch((e) => { report('detail_refused', e.message); vrmDetail = ''; return null; });
    if (!raw) raw = await file.loadAsync(`/api/avatars/${id}/file`, progress);
    if (ticket !== loading) return;
    const lite = lighten(raw, { look: state?.avatars?.find((a) => a.id === id)?.look, budget: textureBudget({ render: !!RENDER }) / 2 ** failed });
    raw = null;
    window.__lite = { id, failed, ...lite.info };
    loader.register(capTextures(lite.caps));
    const parsing = loader.parseAsync(lite.data, '');
    lite.data = null;
    const gltf = await parsing;
    if (ticket !== loading) { VRMUtils.deepDispose(gltf.scene); return; }
    const v = gltf.userData.vrm;
    if (!v) throw new Error('this file has no VRM data');
    // No VRMUtils.combineSkeletons here: on models with several skins it binds the hair wrong, and
    // the hair flies up and sideways (2026-11-05, BotsAndBorgs models, physics off or on). It only saves a little.
    VRMUtils.rotateVRM0(v);
    v.scene.traverse((o) => { o.frustumCulled = false; });
    window.__openShells = closeOpenShells(v);  // an open garment drawn on both sides (#4784 20)
    // The detail body is for the owner's eyes only: no photo or video camera sees it (they see the twin).
    if (vrmDetail) { v.scene.traverse((o) => o.layers.set(OWNER_ONLY)); if (!RENDER) loadTwin(id); }
    scene.add(v.scene);
    vrm = v;
    // A lent body may carry the owner's saved look (colours, shape keys) from his locker.
    wornLook = wearLook(v, state?.avatars?.find((a) => a.id === id)?.look);
    releaseGrabs();  // a thing in the old body's hand goes back to the room
    motion?.props?.dispose();
    // Clips fitted to this body play in place of the shipped ones (and are refetched when it changes).
    bodyId = id;
    setClipBody(state?.avatars?.find((a) => a.id === id)?.sha256);
    motion = new Motion(v);
    motion.props.setBody(state?.avatars?.find((a) => a.id === id));
    motion.upperOnly = (clip) => { const sat = postureOf(motion.idleName); return (sat === 'seated' || sat === 'floor' || sat === 'perch') && postureOf(clip) === 'standing' && !/(stand|get)[-_ ]?up/i.test(clip); };
    motion.props.handFull = (bone) => {
      try {
        const side = /^(left|right)Hand$/.exec(bone || '')?.[1];
        if (side && hands?.agentHolds?.has(side)) return true;  // a thing handed over or caught
        const b = vrm?.humanoid?.getNormalizedBoneNode(bone);
        return !!b && [...grabs.values()].some((h) => h.frame.parent === b);  // a room's own thing picked up
      } catch { return false; }
    };
    motion.props.sync(state?.props);
    motion.props.worn = [...(state?.worn || [])];
    pickIdle();
    // At a room's pole, a new body has its own hands: the room is put back on the mark and fitted to them.
    if (roomUse && POLE_CLIP.test(roomUse.play || '')) { stageSet.standAt(roomUse.mark); motion.roomPole = true; setTimeout(() => fitPole(roomUse), 0); }
    motion.thinkingOn = thinking;
    if (v.lookAt) v.lookAt.target = lookTarget;
    for (const name of Object.keys(v.expressionManager?.expressionMap || {})) presets.add(name);
    motion.update(0, 0, { x: 0, y: 0 });
    v.scene.updateMatrixWorld(true);
    v.update(0);
    v.springBoneManager?.setInitState();
    v.springBoneManager?.reset();
    frameModel();
    applyMood();
    $('load-note').hidden = true;
    if (!RENDER) setTimeout(() => { if (vrmId === id) loadHeld(id, failed); }, 30000);
    wirePuppet(id);
    // Which file this body drew (the owner, 2026-12-11: the detail body seemed not to be used), in the page's log.
    if (!RENDER) report('avatar_loaded', `${id}: ${vrmDetail ? 'detail' : detailWanted(id) ? 'plain (the detail file was refused)' : state?.adult_view ? 'plain (this body has no detail file)' : 'plain'}${failed ? `, lightened ${failed}x after a crash` : ''}`);
    window.__avatar = { ready: true, id, presets: [...presets], lookAt: !!v.lookAt, look: { colors: wornLook.colors, morphs: wornLook.morphs, pieces: wornLook.pieces, hidden: wornLook.hidden } };

  } catch (err) {
    if (ticket !== loading) return;
    $('load-note').textContent = `That avatar did not load: ${err.message}`;
    report('avatar_load_failed', err.message);
    window.__avatar = { ready: false, error: err.message };
  }
}

function frameModel() {
  vrm.scene.updateMatrixWorld(true);
  const head = vrm.humanoid?.getNormalizedBoneNode('head');
  // The body alone: the pole (a child of the model, hidden) must not count, or it frames 3 m of nothing.
  const box = new THREE.Box3();
  vrm.scene.traverse((o) => {
    if (!o.isMesh) return;
    for (let a = o; a; a = a.parent) if (a.userData?.notBody) return;
    box.expandByObject(o);
  });
  const size = box.getSize(new THREE.Vector3());
  const top = box.max.y;
  if (head) {
    const p = head.getWorldPosition(new THREE.Vector3());
    // Chest up, the head in the upper part of the frame. The zoom setting takes it from there.
    framing = { y: p.y - size.y * 0.14, dist: Math.max(size.y * 1.25, 1.1), face: p.y };
  } else {
    framing = { y: box.min.y + size.y * 0.55, dist: Math.max(size.y, size.x) * 3.0 };
  }
  framing.top = top;
  if (RENDER) {
    // A video: the whole body, with room for arms up and steps aside; or waist up, or head and shoulders.
    const tan = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const how = renderJob?.framing || 'full';
    const hips = vrm.humanoid?.getNormalizedBoneNode('hips')?.getWorldPosition(new THREE.Vector3());
    const headY = head ? head.getWorldPosition(new THREE.Vector3()).y : top - size.y * 0.1;
    let bottom = box.min.y, pad = 1.22;
    if (how === 'waist') { bottom = (hips ? hips.y : box.min.y + size.y * 0.5) - size.y * 0.06; pad = 1.18; }
    // A weapon video at the waist (#4784 469: the hands fill a good part of the frame): the top of the hips up, tighter.
    // A pistol aimed at eye height reaches above the head and out to the side in a 3/4 view: room above and around it.
    const gunTop = how === 'waist' && /^weapon-/.test(renderJob?.name || '');
    if (gunTop) { bottom = (hips ? hips.y : box.min.y + size.y * 0.5) + size.y * 0.02; pad = 1.3; }
    if (how === 'head') { bottom = headY - (top - headY) * 1.9; pad = 1.25; }
    // A profile picture: the face and the top of the shoulders, the face a little above the middle.
    if (how === 'portrait') { bottom = headY - (top - headY) * 0.9; pad = 1.12; }
    const top2 = gunTop ? top + size.y * 0.06 : top;
    const h = top2 - bottom;
    framing = { y: bottom + h * 0.5, dist: (h * pad) / 2 / tan, top };
  }
  placeCamera();
}

function applyMood() {
  if (!vrm?.expressionManager) return;
  for (const m of state.moods) if (m !== 'neutral' && presets.has(m)) vrm.expressionManager.setValue(m, 0);
  const m = moodHold ? moodHold.name : state.mood;
  if (m !== 'neutral' && presets.has(m)) vrm.expressionManager.setValue(m, 0.8);
}

function animate() {
  const now = performance.now();
  const dt = fixedDt || Math.min((now - lastFrame) / 1000, 0.1);
  lastFrame = now;
  elapsed += dt;
  const t = elapsed;
  frames++;
  // The music's bands and beat, every frame: the room reacts to them and every body dances in time with them.
  sound.step(dt);
  music_.beat = sound.beat;
  const head = vr?.update(dt) || null;
  hands.step(dt);
  if (motion?.props && !motion.props.onFire) {
    motion.props.onFire = (o) => fx.fire(o);
    motion.props.onLoad = (o) => fx.watch(o);
    // A fitted weapon's slide locks back on an empty magazine; its reload clip refills it (store 0.103).
    motion.props.rounds = (o) => { const wd = wfx.of(o); return wd ? wfx.st(o, wd).rounds : null; };
    motion.props.onReload = (o) => { if (wfx.of(o)) wfx.reload(o); };
    motion.props.onReloaded = (o) => { if (wfx.of(o)) wfx.reloaded(o); };
    for (const h of motion.props.held.values()) if (h.obj) fx.watch(h.obj);
  }
  agentHeldFire(dt);
  agentAimStep();
  stepFinders();
  stepWatch(dt);
  stepOwnerWear(dt);
  fx.update(dt);
  wfx.update(dt);
  game.update(dt);
  itemSounds.step(dt, heldBlades());
  laserWatch(dt);
  agentAimWatch();
  shooter.update();
  fitToViewer(head);
  // In AR your own floor is the floor: no patch of ours on it.
  placeShadow(ownShadow, vrm, !vr?.ar && !stageSet.shadow);  // a set draws its own under this body
  if (meeting.on) meeting.update(dt, head || camera.position);
  holdSeatEyes(dt);
  ownerBody.update(dt, renderer.xr.isPresenting && !vr.ar ? renderer.xr.getCamera() : null, xrHands());
  if (mirrors.length) stepMirrors(head || camera.position);  // a mirror sees the twin: it goes where the body is, every frame (#4784 373: it stood where the last photo was taken)
  if (vrm) {
    // Looking: at the headset in VR, else at the pointer, or idly about.
    const lookOn = state?.look_at_you !== false;
    let look;
    if (head) {
      const faced = vrm.humanoid?.getNormalizedBoneNode('head')?.getWorldPosition(new THREE.Vector3());
      lookTarget.position.copy(head);
      const d = faced ? head.clone().sub(faced) : new THREE.Vector3(0, 0, 1);
      // Where you are from the way the body faces (seated on a sofa it faces the room, not +Z): beside it on the
      // same couch is 70-90 degrees round (#4784 332: it talked straight ahead).
      const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(vrm.scene.getWorldQuaternion(new THREE.Quaternion()));
      let side = Math.atan2(d.x, d.z) - Math.atan2(fwd.x, fwd.z);
      side = Math.atan2(Math.sin(side), Math.cos(side));
      look = { x: Math.atan2(d.x, d.z) * 1.6, y: Math.atan2(d.y, Math.hypot(d.x, d.z)) * 2, yaw: lookOn && Math.abs(side) < 2.2 ? side : 0 };
    } else {
      // Follow the pointer while it moves, gently, then settle back to looking ahead.
      const fresh = THREE.MathUtils.clamp(1 - (now - lastPointer - 2500) / 1500, 0, 1);
      look = lookOn ? { x: pointer.x * 0.7 * fresh, y: pointer.y * 0.35 * fresh } : { x: 0, y: 0 };
      // Wherever the camera has been walked to: the head turns that way too, unless it is behind.
      const faced = vrm.humanoid?.getNormalizedBoneNode('head')?.getWorldPosition(new THREE.Vector3());
      if (lookOn && faced) {
        const d = camera.position.clone().sub(faced);
        const side = Math.atan2(d.x, d.z);
        if (Math.abs(side) < 1.2) look = { x: look.x + side * 1.6, y: look.y };
      }
      const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
      lookTarget.position.copy(camera.position).addScaledVector(right, look.x * 0.5);
      lookTarget.position.y += look.y;
    }
    const em = vrm.expressionManager;
    // The voice's level, or a soft flutter while text arrives without speech.
    let level = voiceLevel();
    // Talking (the agent's voice heard, or a typed reply being spoken): the talk loop plays.
    if (level > 0.03 || (speech.playing && !$('speech').paused)) lastSpoke = now;
    motion.talking = now - lastSpoke < 1200;
    if (level === 0 && performance.now() < textMouthUntil) level = 0.25 + 0.2 * Math.abs(Math.sin(t * 11));
    mouthLevel += (level - mouthLevel) * Math.min(1, dt * 18);
    motion.thinkingOn = thinking;
    // Before the props are placed this frame (#4784 168: the clip's chair flickered in as the loop turned over).
    if (motion.props) motion.props.roomSeat = onRoomSeat();
    motion.update(dt, mouthLevel, look);
    fitSeat(dt);
    if (em) {
      if (presets.has('blink')) {
        nextBlink -= dt;
        if (nextBlink <= 0 && blinkT < 0) { blinkT = 0; nextBlink = 2.5 + Math.random() * 4; }
        let b = 0;
        if (blinkT >= 0) { blinkT += dt; b = blinkT < 0.07 ? blinkT / 0.07 : Math.max(0, 1 - (blinkT - 0.07) / 0.1); if (blinkT > 0.17) blinkT = -1; }
        em.setValue('blink', b);
      }
      if (presets.has('aa')) em.setValue('aa', Math.min(1, mouthLevel * 1.1));
      if (presets.has('ou')) em.setValue('ou', Math.min(0.6, mouthLevel * 0.5 * (0.5 + 0.5 * Math.sin(t * 7))));
      if (presets.has('ih')) em.setValue('ih', Math.min(0.5, mouthLevel * 0.4 * (0.5 + 0.5 * Math.sin(t * 5 + 1))));
    }
    window.__mouthPeak = Math.max(window.__mouthPeak || 0, mouthLevel);
    if (moodHold && performance.now() > moodHold.until) { moodHold = null; applyMood(); }
    // A dance's eyes go with its head: eyes held on the camera while the body turns look wrong
    // (the head already stops following during a clip). They ease back to you when it ends.
    const la = vrm.lookAt;
    if (la) {
      const dancing = !!motion?.clip && !head;
      la.autoUpdate = !dancing;
      if (dancing) {
        const k = 1 - Math.min(1, dt * 6);
        la.yaw *= k;
        la.pitch *= k;
      }
    }
    puppet?.update(dt);  // the agent's live pose: after the clip and the page's own face, before the VRM update
    vrm.update(dt);
    wornLook?.apply(vrm);  // the look's shape keys, again after the expressions
  }
  if (stageSet.group) {
    const hips = vrm?.humanoid?.getNormalizedBoneNode('hips')?.getWorldPosition(new THREE.Vector3());
    stageSet.bands = sound.bands;
    stageSet.update(renderer.xr.isPresenting ? renderer.xr.getCamera() : camera, hips, framing.top || 1.6, renderer.xr.isPresenting, dt);
    if (controls && !renderer.xr.isPresenting && !ownerSeat) stageSet.clampControls(controls);  // a viewer seat is outside the set's camera arc
  }
  if (controls && !renderer.xr.isPresenting) controls.update();
  if (!skipDraw) renderer.render(scene, lensCam() || camera);
}

// --- state and settings --------------------------------------------------
function applyState() {
  music_.tempo = state.tempo || {};
  setBackground(state.background);
  showPictures();
  { const k = `${stageSet.doc?.id}|${mirrorPictured().join(',')}`; if (k !== mirrorKey && stageSet.world) { mirrorKey = k; setupMirrors(); } }  // a picture into a mirror, or out
  if (stageSet.doc) fillRoomUses();  // a clip that came in makes its room prop usable
  $('zoom').value = state.zoom;
  $('look').checked = state.look_at_you;
  $('speak').checked = state.speak_replies;
  $('voice-model').value = state.voice_model || '';
  fillGestures();
  motion?.props.setBody(state.avatars?.find((a) => a.id === vrmId));
  motion?.props.sync(state.props);
  itemSounds.setProps(state.props);
  $('game').hidden = !game.on && !game.guns(itemSounds.items).length;
  wearNow();
  pickIdle();
  fillVoices();
  fill($('background'), state.backgrounds, state.background, Object.fromEntries((state.sets || []).map((x) => [x.id, x.title])));
  fill($('mood'), state.moods, state.mood);
  const ul = $('avatars');
  // Yours (lent from your Bots & Borgs account) first, then the agent's own.
  const yours = (a) => !!a.link;
  ul.replaceChildren(...[...state.avatars].sort((x, y) => yours(y) - yours(x)).map((a) => {
    const li = document.createElement('li');
    li.className = a.id === state.active ? 'active' : '';
    const what = document.createElement('span');
    what.className = 'what';
    what.textContent = a.name;
    const small = document.createElement('small');
    const roles = ['public', 'assistant'].filter((r) => state.roles?.[r] === a.id);
    small.textContent = `${yours(a) ? 'yours · ' : ''}${(a.size / 1048576).toFixed(1)} MB${a.id === state.active ? ' · showing' : ''}${roles.map((r) => ` · ${r}`).join('')}`;
    what.append(small);
    li.append(what);
    if (a.id !== state.active) li.append(button('Show', () => patch({ active: a.id })));
    li.append(button('Delete', async () => { await api('DELETE', `/api/avatars/${a.id}`); }));
    return li;
  }));
  fillRoles();
  $('empty').hidden = !!state.active;
  placeCamera();
  // A video shows the avatar of its role (public, assistant or personal), not always the page's.
  const showId = RENDER && renderJob?.avatar ? renderJob.avatar : state.active;
  // The owner changed the look a lent body wears: put it on again with the new one.
  const nowLook = JSON.stringify(state.avatars?.find((a) => a.id === showId)?.look ?? null);
  if (showId === vrmId && nowLook !== wornLookJson) vrmId = null;
  wornLookJson = nowLook;
  loadAvatar(showId);
  wirePuppet(showId);
  applyMood();
}
// Asks the agent to link the owner's own avatars (its store_link): he approves in his Bots & Borgs account.
function askLink() {
  $('text').value = 'Please link my Bots & Borgs avatars to you (store_link request), so I can use my own avatars here.';
  $('say').requestSubmit();
}
$('link-locker').addEventListener('click', askLink);
// In VR: every body here, yours first, to show now.
// You, in VR (#4784 419: no crown and no outfit without an agent or a desktop): your outfit (your body's other
// versions first, from the store's same body), and head props put on and taken off, each in a tap or two.
const OWNER_WORN = 'avatarx.ownerWorn';
const ownerWorn = () => { try { const v = JSON.parse(localStorage.getItem(OWNER_WORN) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const isHeadProp = (p) => p.keep_on?.slot === 'head' || p.keep_on?.placement?.bone === 'head' || Object.values(p.clips || {}).some((c) => c?.bone === 'head');
function youMenu() {
  const again = (items) => openMenu(items);
  const back = { label: 'Back', fn: () => again(thingsMenu(0)) };
  const mine = state?.avatars?.find((a) => a.id === ownerBody.id);
  const heads = (state?.props || []).filter(isHeadProp);
  const worn = ownerWorn();
  return [
    { label: `Outfit${mine ? `: ${mine.name.replace(/ — VRM Avatar$/, '')}` : ''}`, fn: () => again(outfitMenu()) },
    ...heads.slice(0, 6).map((p) => {
      const on = worn.includes(p.name), label = p.name.replace(/[_-]+/g, ' ');
      return { label: `${on ? 'Take off' : 'Put on'} ${label}`, caption: ownerBody.vrm ? '' : 'needs a body: pick an outfit', fn: () => { setOwnerWorn(on ? worn.filter((n) => n !== p.name) : [...worn.filter((n) => !heads.some((h) => h.name === n)), p.name]); again(youMenu()); } };
    }),
    back,
  ];
}
// Bodies for you: the versions of the body you wear first (the same store body: a cape, a cheerleader), then the rest.
function outfitMenu() {
  const again = (items) => openMenu(items);
  const mine = state?.avatars?.find((a) => a.id === ownerBody.id);
  const list = [...(state?.avatars || [])].sort((x, y) => (y.store && y.store === mine?.store) - (x.store && x.store === mine?.store)).slice(0, 10);
  return [...list.map((a) => ({ label: `${a.id === ownerBody.id ? '✓ ' : ''}${a.name.replace(/ — VRM Avatar$/, '')}`, fn: () => { pickOwnerBody(a.id); again(youMenu()); } })),
    { label: 'Back', fn: () => again(youMenu()) }];
}
function pickOwnerBody(id) {
  localStorage.setItem('avatarx.ownerBody', id);
  if ($('owner-body')) $('owner-body').value = id;
  if (renderer.xr.isPresenting && !vr?.ar) loadOwnerBody();
}
function setOwnerWorn(list) { localStorage.setItem(OWNER_WORN, JSON.stringify(list)); ownerWearKey = ''; }
// What you wear on your body, placed as the store places it on an agent's (the same props code), seen as your body is:
// by mirrors, photos and the agents, not by your own eyes.
let ownerProps = null, ownerPropsFor = null, ownerWearKey = '';
function stepOwnerWear(dt) {
  const v = ownerBody.vrm;
  if (ownerPropsFor !== v) {
    ownerProps?.dispose?.(); ownerProps = null; ownerPropsFor = v; ownerWearKey = '';
    if (v) {
      const keep = ['__propsBody', '__flipProps', '__bone', '__propsWhy', '__props'].map((k) => [k, window[k]]);
      ownerProps = new Props(v, report);
      for (const [k, f] of keep) window[k] = f;  // the agent's own test hooks stay the agent's
      ownerProps.store = state?.avatars?.find((a) => a.id === ownerBody.id)?.store || null;
      ownerProps.onLoad = (obj) => obj.traverse((o) => { if (o.isMesh) o.layers.set(THIRD_PERSON); });
    }
  }
  if (!ownerProps) return;
  const worn = ownerWorn(), key = `${worn.join(',')}|${(state?.props || []).map((p) => `${p.name}@${p.rev}`).join(',')}`;
  if (key !== ownerWearKey) {
    ownerWearKey = key;
    const list = (state?.props || []).filter((p) => worn.includes(p.name));
    ownerProps.worn = list.map((p) => p.name);
    ownerProps.sync(list);
  }
  ownerProps.update([], dt);
}
window.__youMenu = () => youMenu().map((x) => x.label);
window.__openThings = () => openMenu(() => thingsMenu(0), 'Things');
window.__ownerWear = () => ownerProps && [...ownerProps.held].map(([n, h]) => ({ name: n, shown: !!h.frame?.visible, bone: h.frame?.parent?.name || null, at: h.holder ? h.holder.getWorldPosition(new THREE.Vector3()).toArray().map((x) => +x.toFixed(3)) : null }));
window.__ownerHead = () => ownerBody.vrm?.humanoid?.getNormalizedBoneNode('head')?.getWorldPosition(new THREE.Vector3()).toArray().map((x) => +x.toFixed(3)) || null;
function bodiesMenu() {
  const back = { label: 'Back', fn: () => openMenu(() => thingsMenu(0), 'Things') };
  const list = [...(state?.avatars || [])].sort((x, y) => !!y.link - !!x.link).slice(0, 12);
  return [...list.map((a) => ({ label: `${a.id === state.active ? '✓ ' : ''}${a.link ? '★ ' : ''}${a.name.replace(/ — VRM Avatar$/, '')}`, fn: () => { if (a.id !== state.active) patch({ active: a.id }); } })),
    ...(list.some((a) => a.link) ? [] : [{ label: 'Link mine', fn: askLink }]), back];
}
function fillRoles() {
  for (const r of ['public', 'assistant']) {
    const sel = $(`role-${r}`);
    sel.replaceChildren(...[{ id: '', name: 'Same as this page' }, ...state.avatars].map((a) => {
      const o = document.createElement('option');
      o.value = a.id; o.textContent = a.name;
      return o;
    }));
    sel.value = state.roles?.[r] || '';
    sel.disabled = !state.avatars.length;
  }
}
// No voice chosen: open Settings at the voice picker, marked, instead of only saying so.
function askVoice() {
  if (renderer.xr.isPresenting) return;
  $('settings').hidden = false;
  const sel = $('voice-pick');
  sel.scrollIntoView({ block: 'center' });
  sel.classList.add('wanted');
  sel.focus();
}
window.__askVoice = askVoice;
async function fillMics() {
  const sel = $('mic-pick');
  if (!sel || !navigator.mediaDevices?.enumerateDevices) return;
  const list = await mics().catch(() => []);
  const keep = localStorage.getItem('avatarx.mic') || '';
  sel.replaceChildren(...[{ deviceId: '', label: 'The browser\'s default' }, ...list].map((d, i) => {
    const o = document.createElement('option'); o.value = d.deviceId; o.textContent = d.label || `Microphone ${i}`; return o;
  }));
  sel.value = list.some((d) => d.deviceId === keep) ? keep : '';
}
function fillVoices() {
  const sel = $('voice-pick');
  sel.replaceChildren(...[{ name: '', sounds: '' }, ...state.voices].map((v) => {
    const o = document.createElement('option');
    o.value = v.name; o.textContent = v.name ? `${v.name} (${v.sounds})` : 'Choose a voice';
    return o;
  }));
  sel.value = state.voice;
  sel.disabled = !state.active;
  $('voice-note').textContent = status?.voice && state.active && !state.voice ? 'Pick one to hear this avatar speak. Each avatar keeps its own.' : '';
}
const VROID = [1, 2, 3, 4, 5, 6, 7].map((i) => `https://hub.vroid.com/public/animations/VRMA_0${i}.vrma`);
function fillVroidLinks() {
  $('vroid-links').replaceChildren('Free motions from VRoid Hub (© pixiv Inc.), to download and add here: ', ...VROID.flatMap((u, i) => {
    const a = document.createElement('a');
    a.href = u; a.textContent = String(i + 1); a.target = '_blank'; a.rel = 'noopener';
    return i ? [' ', a] : [a];
  }));
}
function fillIdlePick() {
  const sel = $('idle-pick');
  sel.replaceChildren(...['', ...state.animations].map((n) => {
    const o = document.createElement('option');
    o.value = n; o.textContent = n ? n.replace(/_/g, ' ') : 'Casual standing (built in)';
    return o;
  }));
  sel.value = state.idle || '';
}
function fillGestures() {
  fillIdlePick();
  const names = [...state.gestures, ...state.animations];
  if ($('gestures').dataset.names === names.join()) return;
  $('gestures').dataset.names = names.join();
  $('gestures').replaceChildren(...names.map((n) => button(n.replace(/_/g, ' '), () => api('POST', '/api/gesture', { name: n }))));
  $('clips').replaceChildren(...state.animations.map((n) => {
    const li = document.createElement('li');
    const what = document.createElement('span');
    what.className = 'what'; what.textContent = n;
    li.append(what, button('Delete', () => api('DELETE', `/api/animations/${encodeURIComponent(n)}`)));
    return li;
  }));
}
// The idle clip the owner picked, if any. The built-in casual stance is the default.
// The talk loop the agent owns, if any: a clip named talk-loop (or ending in -talk-loop).
// A talk loop plays only over an idle of its own posture (#4784 46: a seated agent stood up to talk): standing
// talk-loop (or another -talk-loop that names no posture), seated-talk-loop, floor-sit-talk-loop, perch-talk-loop. No
// loop for the posture (or a pole, a dance): none, and the body talks with its face and hands only.
function postureOf(name) {
  const n = (name || '').toLowerCase();
  return /floor/.test(n) ? 'floor' : /perch/.test(n) ? 'perch' : /seat|sit|chair|bench|sofa|couch/.test(n) ? 'seated' : POLE_CLIP.test(n) ? 'pole' : 'standing';
}
const TALK_FOR = { seated: 'seated-talk-loop', floor: 'floor-sit-talk-loop', perch: 'perch-talk-loop' };
function pickTalk(idle = motion?.idleName) {
  if (!motion) return;
  const names = (state?.animations || []).filter((n) => !refused(n));
  const want = postureOf(idle), has = (n) => (names.includes(n) ? n : names.includes(`bnb-${n}`) ? `bnb-${n}` : '');
  const name = want === 'standing' ? (names.find((n) => n === 'talk-loop') || names.find((n) => n.endsWith('-talk-loop') && postureOf(n) === 'standing') || '')
    : has(TALK_FOR[want] || '');
  window.__talkPick = { idle: idle || '', posture: want, talk: name };
  if (motion.talkName === name) return;
  motion.useTalk(name).catch((err) => report('motion_failed', `talk loop ${name}: ${err.message}`));
}
// Clips the store says this body must not play (an animal that is not made to dance).
let bodyId = '';
function refused(name) {
  const clips = state?.avatars?.find((a) => a.id === bodyId)?.blocked?.clips || [];
  return clips.includes(name) || clips.includes(name.replace(/^bnb-/, ''));
}
window.__idleNow = () => motion?.idleName ?? null;
function pickIdle() {
  const idle = roomUse?.play ? roomUse.play : refused(state?.idle || '') ? '' : state?.idle || '';
  pickTalk(idle);
  if (!motion || motion.idleName === idle) return;
  motion.useIdle(idle).catch((err) => addMsg('error', `That idle did not play: ${err.message}`));
}
// Escape rooms (set.json adventure): the owner turns, opens and places by pointing; the agent by using a mark or
// picking something up. What happens is told in the chat and to the voice, so the agent plays along as a buddy.
const adventure = new Adventure({
  set: stageSet,
  say: (t) => addMsg('note', t),
  tell: (t) => { if (call?.dc?.readyState === 'open') voiceSay(call, { type: 'message', role: 'system', content: [{ type: 'input_text', text: t }] }, { type: 'response.create', response: { instructions: 'React to that in one short, lively sentence, as their partner in the escape room; do not give the answer away.' } }); },
  grab: (node) => grab(node),
  place: (node) => { const h = grabs.get(node); if (h) { h.release(); grabs.delete(node); postHeld(); } hands.drop(node); for (const o of stageSet.nodesNamed(node)) o.visible = false; },
});
window.__adventure = () => adventure.snapshot();
window.__adventureHint = () => adventure.hint();
window.__adventurePoint = (names) => adventure.pointed(names);
window.__visibleNode = (n) => stageSet.nodesNamed(n).some((o) => { for (let x = o; x; x = x.parent) if (!x.visible) return false; return true; });
// A point that does something in an escape room (a ring turns, the jar opens): done, no menu. A clue says its hint.
function adventurePoint(p) {
  if (!adventure.on || !p.chain) return false;
  if (adventure.pointed(p.chain)) { const m = marker(scene, p.at); setTimeout(() => { scene.remove(m); m.geometry.dispose(); m.material.dispose(); }, 800); return true; }
  const c = p.chain.map((n) => adventure.clue(n)).find(Boolean);
  if (c) addMsg('note', c);
  return false;
}

// Your hands in VR on the room's things: grab, carry, throw, hand to the agent (hands.js).
// Shots and beams (#4784 305): out of a pistol's muzzle, a laser's emitter, in your hand or the agent's.
const fx = new Fx({ scene, targets: () => [stageSet.world, vrm?.scene, vr?.world, hands?.room?.(), window.__gameObj?.arena] });
// A weapon's own sounds (Items v1): every shot from anything held goes through fx.fire, so its fire and casing play there.
const itemSounds = new ItemSounds(sound, report);
// Weapons v2: a store weapon whose definition has its fire control and effects fires as that says (weaponfx.js): the
// owner's trigger in VR, and the agent's clip's fire events, both come here.
const wfx = new WeaponFx({ scene, fx, items: itemSounds, report, buzz: (o) => { const i = [0, 1].find((k) => hands.held.get(vr?.gripOf(k))?.node === o); if (i !== undefined) vr?.buzz?.(i, 0.5, 25); } });
window.__wfx = () => wfx.snapshot();
window.__wfxObj = () => wfx;
{ const fire0 = fx.fire.bind(fx); fx.fire = (o) => { if (wfx.of(o)) return wfx.shot(o); const ok = fire0(o); if (ok) itemSounds.fired(o); return ok; }; }

// Store games (game.js; first, Scrapyard Holdout): the yard and its bots are drawn in the VR pivot's frame, beside you.
const game = new Game({
  parent: () => vr?.pivot || scene, api, report, wfx,
  note: (t) => addMsg('note', t),
  setWorld: (on) => gameWorld(on),
  place: () => gamePlace(),
  unplace: () => gameUnplace(),
  // The agent faces and aims at its target while it fights (the owner, 2026-12-11): its body turns to the bot, and the
  // worn gun's own fitted aim clip (the store's, per body) loops; done, it turns back and its idle returns.
  agentAim: (at, done) => gameAimAt(at, done),
  agentGun: () => {
    for (const name of state?.worn || []) {
      const it = itemSounds.itemOf(name), h = motion?.props?.held.get(name);
      if (it?.serial && it.class !== 'melee') return { serial: it.serial, obj: h?.frame?.visible ? h.obj : null };
    }
    return null;
  },
});
window.__gameObj = game;
let gameAim = null;  // {yaw, clip}: what the agent's body is doing in the round
function gameAimAt(at, done) {
  if (!vrm || !motion) return;
  if (!at) {
    if (done && gameAim) { gameAim = null; faceTo(0); pickIdle(); }
    return;
  }
  const me = vrm.scene.getWorldPosition(new THREE.Vector3());
  const parentYaw = vrm.scene.parent ? new THREE.Euler().setFromQuaternion(vrm.scene.parent.getWorldQuaternion(new THREE.Quaternion()), 'YXZ').y : 0;
  const yaw = Math.atan2(at.x - me.x, at.z - me.z) - parentYaw;
  if (!gameAim) {
    gameAim = { yaw };
    // The worn gun's aim clip, fitted to this body, as the idle for the round.
    const worn = (state?.worn || []).find((n) => itemSounds.itemOf(n)?.serial);
    const p = (state?.props || []).find((x) => x.name === worn);
    const c = p?.item?.handling?.['standing-aim']?.clip;
    if (c && (state?.animations || []).includes(c) && !refused(c)) motion.useIdle(c).catch((e) => report('game_aim', e.message));
  }
  gameAim.yaw = yaw;
  faceTo(yaw);
}
// Turn the body toward a yaw, eased (a new aim retargets it).
function faceTo(want) {
  const v = vrm?.scene; if (!v) return;
  const from = v.rotation.y, d = Math.atan2(Math.sin(want - from), Math.cos(want - from));
  if (Math.abs(d) < 0.02) return;
  v.rotation.y = from + d * 0.12;  // a frame's share: about a quarter second to come round
}
window.__gameAim = () => (gameAim ? { yaw: +gameAim.yaw.toFixed(3), body: +vrm.scene.rotation.y.toFixed(3), idle: motion?.idleName } : null);
window.__gameRay = THREE.Raycaster;  // tests: rays into the game's scene
window.__gameSnap = () => game.snapshot();
const gameSerial = (wd) => wd?.item?.serial;
// On the agent's own body (a weapon clip it plays): its rounds and reloads are the agent's, not the owner's (#3910 8914).
const onAgent = (o) => { for (let x = o; x; x = x.parent) if (x === vrm?.scene) return true; return false; };
wfx.h.onShot = (o, wd, at, dir) => (game.on && !game.agentFiring && gameSerial(wd) ? game.shot(gameSerial(wd), at, dir, { ray: wd.w.projectile?.kind !== 'rocket', agent: onAgent(o) }) : null);
wfx.h.onExplode = (at, rad, tok) => { if (tok) game.blast(tok, at, rad); };
wfx.h.onReload = (o, wd) => { if (game.on && gameSerial(wd)) game.reload(gameSerial(wd), { agent: onAgent(o) }); };
wfx.h.onFlame = (o, wd, at, dir) => { if (game.on && gameSerial(wd)) game.shot(gameSerial(wd), at, dir, { agent: onAgent(o) }); };
wfx.h.reloadTime = (wd) => (game.on ? game.armed?.get(gameSerial(wd))?.reload_s ?? null : null);
wfx.h.magazine = (wd) => (game.on ? game.armed?.get(gameSerial(wd))?.magazine ?? null : null);
let gameSaved = null, gameLens = null;
// The yard instead of the room: the set and the VR floor hidden, a night sky, fog over the far junk.
function gameWorld(on) {
  if (on) {
    gameSaved = { set: stageSet.world?.visible, room: vr?.room?.visible, bg: scene.background, fog: scene.fog };
    if (stageSet.world) stageSet.world.visible = false;
    if (vr?.room) vr.room.visible = false;
    scene.background = new THREE.Color(0x070a14);
    scene.fog = new THREE.Fog(0x070a14, 40, 140);
    $('game').textContent = 'End game';
  } else if (gameSaved) {
    if (stageSet.world) stageSet.world.visible = gameSaved.set ?? true;
    if (vr?.room) vr.room.visible = gameSaved.room ?? !stageSet.doc;
    scene.background = gameSaved.bg; scene.fog = gameSaved.fog;
    gameSaved = null;
    $('game').textContent = 'Play';
  }
}
// You at the stand point beside the agent, facing the yard (+Z): the VR rig, or the camera on a screen.
function gamePlace() {
  gameLens = gameLens || { fov: camera.fov, far: camera.far };
  camera.far = 400; camera.updateProjectionMatrix();  // past the gates, 80 m out (a headset takes it too)
  if (vr) { vr.pivot.rotation.y = 0; vr.rig.position.set(-1.2, 0, 0); vr.rig.rotation.set(0, Math.PI, 0); vr.bringPanel?.(); }
  gameCamera();
}
// On a screen: behind and above your shoulder, the agent on the deck at your left, the yard and its lanes ahead, with
// a wider lens. The room's camera limits (8 m at most) would pull it off the tower, so the game has its own.
function gameCamera() {
  if (renderer.xr.isPresenting) return;
  camera.fov = 50; camera.updateProjectionMatrix();
  camera.position.set(-2.2, 2.3, -4.6);
  if (controls) {
    Object.assign(controls, { maxDistance: 40, minDistance: 0.4, minPolarAngle: 0.1, maxPolarAngle: Math.PI * 0.75, minAzimuthAngle: -Infinity, maxAzimuthAngle: Infinity });
    controls.target.set(0, 0.2, 10); controls.update();
  } else camera.lookAt(0, 0.2, 10);
}
function gameUnplace() {
  if (gameLens) { camera.fov = gameLens.fov; camera.far = gameLens.far; camera.updateProjectionMatrix(); gameLens = null; }
  if (controls) { freeControls(); if (stageSet.limits) stageSet.clampControls(controls); }
  if (renderer.xr.isPresenting) vr?.home(); else placeCamera();
}
async function gameToggle() {
  if (game.on || ['starting', 'live', 'ending'].includes(game.view.state)) return game.end().then(() => { if (game.view.state === 'starting' || !game.on) game.stop(); });
  const guns = game.guns(itemSounds.items);
  if (!guns.length) return addMsg('note', 'The agent has no gun on this page yet, so there is nothing to play with.');
  // A gun in your hand in VR if you hold none; the agent plays too when it holds one of them.
  const agent = game.h.agentGun();
  // One start with the agent's guns (#4784 518: every gun on the page is the agent's own, bought on its account; a join
  // as the owner with them is refused, and starting over tore the live round down). The owner joins as their own
  // shooter only with guns that are theirs (an item marked owner: true).
  const own = agent ? guns.filter((g) => g.serial !== agent.serial && g.owner === true).map((g) => g.serial) : [];
  const split = agent && own.length && guns.some((g) => g.serial === agent.serial);
  try {
    if (split) await game.start('scrapyard-holdout', [agent.serial], ['owner', 'agent'], own);
    else await game.start('scrapyard-holdout', guns.filter((g) => g.owner !== true).map((g) => g.serial), agent ? ['owner', 'agent'] : ['owner']);
  }
  catch (e) { addMsg('note', `The game did not start: ${e.message}`); }
  if (renderer.xr.isPresenting && !hands?.held?.size) {
    const p = (state?.props || []).find((x) => x.name === guns[0].prop);
    const hand = vr?.lastHand === 0 ? 1 : 0;
    if (p) spawnProp(p, hand, vr.gripOf(hand));
  }
}
window.__gameToggle = gameToggle;
fx.h.isItem = (o) => !!itemSounds.itemOf(itemSounds.propOf(o));
window.__itemSounds = () => itemSounds.played.slice();
window.__itemFire = (n) => { const h = motion?.props?.held.get(n); return h?.obj && h.frame?.visible ? fx.fire(h.obj) : null; };
// Blades held and showing: yours in VR, the agent's worn one and one handed to it.
function heldBlades() {
  if (!itemSounds.items.size) return [];
  const out = [...(hands?.held?.values?.() || [])].map((h) => ({ obj: h.node, who: 'owner' }));
  for (const a of hands?.agentHolds?.values?.() || []) out.push({ obj: a.x.node, who: 'agent' });
  for (const p of motion?.props?.list || []) { const h = p.item && motion.props.held.get(p.name); if (h?.frame?.visible) out.push({ obj: h.obj, who: 'agent' }); }
  return out;
}
window.__fx = () => fx.snapshot();
window.__fxLayer = fx;  // for the tests
window.__fxMesh = THREE.Mesh;
window.__fxFire = () => { let n = 0; for (const h of motion?.props?.held.values() || []) if (h.frame?.visible && fx.fire(h.obj)) n++; for (const x of hands.loose) if (fx.fire(x.node)) n++; return n; };
const hands = new Hands({
  set: stageSet,
  scene,
  agentHand: (side = 'right') => vrm?.humanoid?.getNormalizedBoneNode(side === 'left' ? 'leftHand' : 'rightHand') || null,
  // A store prop handed over sits where its own data holds it in that hand (keep_on, else its clip's placement).
  agentPlace: (x, side) => {
    const p = x.prop && (state?.props || []).find((q) => q.name === x.prop);
    const at = p && motion?.props?.wornAt?.(p);
    if (!at || at.bone !== (side === 'left' ? 'leftHand' : 'rightHand')) return null;
    const k = at.scale_with === 'body' && at.ref_hips > 0 && motion.props.hips > 0.1 ? motion.props.hips / at.ref_hips : 1;
    const D = Math.PI / 180;
    return { position: (at.position || [0, 0, 0]).map((v) => v * k), rotation: (at.rotation || [0, 0, 0]).map((v) => v * D), scale: (at.scale || 1) * k, flip: vrm?.meta?.metaVersion === '0' };
  },
  agentHeld: () => postHeld(),
  // Your trigger on a held store prop with a move: your body does it, the prop in its hand (#4784 235).
  // A held prop with a lens (the camera phone: rear_lens, front_lens) is a camera in your hand, like the Camera
  // thing (#4784 362): a quick press takes a photo through its rear lens, a held press records until let go; your
  // body plays the phone's photo or record move when it can. False when the prop has no lens.
  lensUse: (x, on) => {
    let rear = null, front = null;
    x.node.traverse((o) => { if (!o.isCamera) return; const n = `${o.name} ${o.parent?.name || ''}`; if (/front/i.test(n)) front ||= o; else rear ||= o; });
    const eye = rear || front;
    if (!eye) return false;
    const act = (clip) => {
      const p = (state?.props || []).find((q) => q.name === x.prop);
      if (!p?.clips?.[clip] || !renderer.xr.isPresenting || !ownerBody.vrm || ownerBody.seat || ownerBody.acting) return;
      // The body plays the move; the phone stays in your hand (#4784 387: the move took it to the body's clip hand, and
      // the next photos came out of the ceiling).
      ownerBody.act(clip, null, p.clips[clip]).then((ok) => vrNote('owner_act', `${x.prop}: ${clip}${ok ? '' : ' (did not play)'}`));
    };
    if (on) {
      clearTimeout(x.lensHold);
      x.lensHold = setTimeout(() => { x.lensHold = null; x.recording = shooter.startClip(() => eye, { by: 'owner' }); if (x.recording) { act('phone-record-loop'); vrNote('phone', 'recording'); } }, 350);
      return true;
    }
    // A photo as the Camera takes one (#4784 387): the screen flashes, and the print comes into your other hand.
    if (x.lensHold) {
      clearTimeout(x.lensHold); x.lensHold = null; photos++;
      x.flashUntil = performance.now() + 150;
      shooter.photo(eye, { by: 'owner' }).then((r) => { vrNote('phone', 'photo'); if (r?.texture) toyCtx.print(printOf(r.texture), x.node); }).catch((e) => report('capture_failed', e.message));
      act('phone-photo'); return true;
    }
    if (x.recording) { x.recording = false; shooter.stopClip(); vrNote('phone', 'recording stopped'); }
    return true;
  },
  propUse: (grip, x) => {
    const p = (state?.props || []).find((q) => q.name === x.prop);
    // A weapon (an item) fires from your hand and stays in it: its clips are the agent's to hold and fire it with. Your
    // hand is its hold in VR; a move of your body would take it off your controller (#4784 434: the AKM fell out of
    // the owner's hand after the first shot).
    if (p?.item || x.node?.userData?.item) return false;
    const names = Object.keys(p?.clips || {});
    const main = names.find((n) => !/-(in|out|once)$/.test(n));
    // Seated or already in a move, the body keeps its pose (the prop still fires): no move to try, no note each pull.
    if (!main || !renderer.xr.isPresenting || !ownerBody.vrm || ownerBody.seat || ownerBody.acting) return false;
    const clip = names.includes(`${main}-once`) ? `${main}-once` : main;
    const place = p.clips[clip] || p.clips[main];
    ownerBody.act(clip, x.node, place).then((ok) => vrNote('owner_act', `${x.prop}: ${clip}${ok ? '' : ' (did not play)'}`));
    return true;
  },
  ownerAt: () => (renderer.xr.isPresenting ? new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld).add(new THREE.Vector3(0, -0.35, 0)) : null),
  caught: (label) => tellAgent(`The owner threw you the ${label} and you caught it${/ball/i.test(label) ? '; you throw it back to them in a moment' : ''}.`),
  agentNode: (n) => grabs.get(n)?.node || null,
  fromAgent: (n) => { const h = grabs.get(n); if (h) { h.release(); grabs.delete(n); postHeld(); } },
  toAgent: (n) => grab(n),
  gripOf: (i) => (renderer.xr.isPresenting ? vr?.gripOf(i) || null : null),
  agentAt: () => vrm?.humanoid?.getNormalizedBoneNode('chest')?.getWorldPosition(new THREE.Vector3()) || null,
  took: (n) => adventure.took(n),
  buzz: (i) => vr?.buzz?.(i, 0.4, 40),
  watch: (o) => { wfx.hold(o); return fx.watch(o); },
  trigger: (o, on) => wfx.trigger(o, on),
  rayOf: (i) => (renderer.xr.isPresenting ? vr?.controllers?.[i] || null : null),
  fx: (o) => fx.fire(o) || fx.toggle(o),
});
window.__hands = () => hands.snapshot();
window.__handsObj = hands;
window.__PerspectiveCamera = THREE.PerspectiveCamera;
window.__motionActive = () => (motion?.lastActive || []).map((a) => `${a.name}:${a.weight.toFixed(2)}`);
window.__agentHead = () => { const h = vrm?.humanoid?.getRawBoneNode('head'); if (!h) return null; const q = h.getWorldQuaternion(new THREE.Quaternion()); const sq = vrm.scene.getWorldQuaternion(new THREE.Quaternion()); const rest = vrm.humanoid.getNormalizedBoneNode('head').getWorldQuaternion(new THREE.Quaternion()); return { at: h.getWorldPosition(new THREE.Vector3()), fwd: new THREE.Vector3(0, 0, 1).applyQuaternion(rest) }; };
window.__passToAgent = (i = 1) => { const g = vr.gripOf(i), x = hands.held.get(g); if (!x) return false; hands.held.delete(g); hands.catchBy(hands.loose.find((l) => l.node === x.node)); return true; };
window.__agentGrip = (side = 'right') => {
  const a = hands.agentHolds.get(side); if (!a) return null;
  const bone = a.wrap.parent, n = a.x.node, aimer = muzzleOf(n) || emitterOf(n);
  const wp = (o) => o.getWorldPosition(new THREE.Vector3());
  const fingers = wp(bone).sub(wp(bone.parent)).normalize();
  const c = new THREE.Box3().setFromObject(n).getCenter(new THREE.Vector3());
  return { along: aimer ? +aimOf(aimer, n).dot(fingers).toFixed(3) : null, fromHand: +c.distanceTo(wp(bone)).toFixed(3) };
};
// What the agent holds, room things and things handed over, told to the server so the agent's state says (#4784 172).
let heldSent = null;
function postHeld() {
  if (RENDER) return;  // a video's page holds nothing of the live one's: it emptied the agent's hands (#4784 347)
  const list = [
    ...[...grabs.keys()].map((n) => ({ hand: (stageSet.grabbable(n)?.grip?.bone || 'rightHand') === 'leftHand' ? 'left' : 'right', thing: stageSet.grabbable(n)?.label || n, from: 'room' })),
    ...[...hands.agentHolds].map(([hand, a]) => ({ hand, thing: a.x.prop || a.x.g.label, from: 'owner' })),
  ];
  const key = JSON.stringify(list);
  if (key === heldSent) return;
  heldSent = key;
  api('POST', '/api/held', { held: list }).catch(() => { heldSent = null; });
}
// What happens in VR with the agent, told to its voice so it plays along (one short line, out loud).
// Something that happened (a photo taken, a thing handed over): the voice knows it, and speaks of it only when the
// owner next speaks (a reply of its own for each cost a reply each; the owner asked for fewer, 2026-12-04).
function tellAgent(t) {
  if (call?.dc?.readyState === 'open') voiceSay(call, { type: 'message', role: 'system', content: [{ type: 'input_text', text: t }] }, null);
}
// The toys' ways into the room: where marker ink goes, a photo from a camera's lens, a print let out.
// Photos and videos kept on the server (#4784 165-170): the camera toy's and the agent's.
const shooter = new Shooter({
  renderer, scene,
  far: () => viewFar(),
  prep: (own) => (own ? detailToCamera(true) : poseTwin()),
  // His eyes see none of his own body (2026-12-05), and a photo from his eyes is what he sees.
  hideOwnHead: () => {
    const o = ownerBody?.vrm?.scene; if (!o || !o.visible) return null;
    o.visible = false;
    return () => { o.visible = true; };
  },
  after: (own) => own && detailToCamera(false),
  // A video's sound: the room (ambience, music, a film that may be tapped), the agent's voice, your mic.
  audio: () => sound.mix([ambience, ...(music.el.dataset.tapped ? [music.el] : []), ...(film.el.src && !film.el.crossOrigin ? [film.el] : [])], [$('voice').srcObject, call?.mic,
    // In a meeting: your mic and every agent's voice there (the meeting's clips came out with the room's sound only).
    ...(meeting.on ? [meeting.voice?.mic, ...meeting.members.map((m) => m.audio?.srcObject)] : [])]),
  note: (k, t) => report(k, t),
  upload: async (blob, meta) => {
    const q = new URLSearchParams({ by: meta.by || 'owner', set: stageSet.doc?.id || '', request: meta.request || '', seconds: meta.seconds || '', private: meta.by !== 'agent' && vrmDetail ? '1' : '' });
    const r = await fetch(`/api/captures?${q}`, { method: 'POST', body: blob, headers: { 'Content-Type': blob.type || 'application/octet-stream' } });
    const v = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(v.error || `${r.status}`);
    return v;
  },
});
window.__shooter = shooter;
// The Captures list (Settings, and Things › Captures in VR): see, download, have the agent send, delete.
let captures = [];
const capWhen = (c) => new Date((c.taken_at || 0) * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const capName = (c) => `${c.kind === 'clip' ? `Video ${c.seconds ? `${Math.round(c.seconds)}s ` : ''}` : 'Photo '}${capWhen(c)}`;
function askSend(c) {
  $('text').value = `Please send me this ${c.kind === 'clip' ? 'video' : 'photo'} from the camera on Telegram: capture ${c.id} (${capName(c)}).`;
  $('say').requestSubmit();
}
// The agent looks at it (avatar_capture action=look: the photo, or frames of the video) and talks about it.
function askLook(c) {
  $('text').value = `Have a look at this ${c.kind === 'clip' ? 'video' : 'photo'} from the camera and tell me what you see: capture ${c.id} (${capName(c)}).`;
  $('say').requestSubmit();
}
async function deleteCapture(c) { await api('DELETE', `/api/captures/${c.id}`).catch((e) => report('capture_failed', e.message)); }
async function capturesChanged() {
  try { captures = (await api('GET', '/api/captures')).captures || []; } catch { return; }
  const box = $('captures');
  if (box) {
    box.replaceChildren(...captures.slice(0, 40).map((c) => {
      const row = document.createElement('div'); row.className = 'cap';
      const pic = c.kind === 'clip' ? Object.assign(document.createElement('video'), { src: `/api/captures/${c.id}#t=0.5`, preload: 'metadata', controls: true, muted: true }) : Object.assign(document.createElement('img'), { src: `/api/captures/${c.id}`, alt: capName(c), loading: 'lazy' });
      const what = document.createElement('span'); what.className = 'what'; what.textContent = `${capName(c)} · ${c.by === 'agent' ? status.agent || 'agent' : 'you'}${c.set ? ` · ${c.set}` : ''}`;
      const dl = Object.assign(document.createElement('a'), { href: `/api/captures/${c.id}`, download: c.file, textContent: 'Save', className: 'button' });
      const send = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Send to me' }); send.onclick = () => askSend(c);
      const look = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Show the agent' }); look.onclick = () => askLook(c);
      const del = Object.assign(document.createElement('button'), { type: 'button', textContent: 'Delete' }); del.onclick = () => deleteCapture(c);
      const acts = document.createElement('div'); acts.className = 'acts'; acts.append(dl, send, look, del);
      if (c.kind !== 'clip') pic.onclick = () => window.open(`/api/captures/${c.id}`, '_blank');
      row.append(pic, what, acts);
      return row;
    }));
    if (!captures.length) box.textContent = 'None yet: in VR, Things › Camera (a quick trigger press takes a photo, holding it records a video).';
  }
  if (vr) vr.lastDrawn = '';
}
window.__captures = () => captures.map((c) => ({ id: c.id, kind: c.kind, by: c.by, request: c.request }));
// In VR: the newest few, each to send or delete.
// Photos in VR (its own button on the panel, #4784 202): each one to view (a print in your hand, a video playing on
// it), send to the owner or delete, as Settings › Captures does on the page.
function capturesMenu(from = 'panel', page = 0) {
  const back = { label: 'Back', fn: () => { vrMenu = from === 'things' ? { items: thingsMenu(0) } : null; vr.lastDrawn = ''; } };
  if (!captures.length) return [{ label: 'No photos yet', fn: () => {} }, back];
  const per = 6, pages = Math.ceil(captures.length / per);
  const again = (items) => openMenu(items);
  return [...captures.slice(page * per, page * per + per).map((c) => ({ label: capName(c), image: thumbOf(c), badge: c.kind === 'clip' ? `▶ ${Math.round(c.seconds || 0)}s` : '', caption: capWhen(c), fn: () => again([
    { label: 'View', image: thumbOf(c), caption: 'View in your hand', fn: () => viewCapture(c) }, { label: 'Send to me', fn: () => askSend(c) }, { label: 'Show agent', fn: () => askLook(c) }, { label: 'Delete', fn: () => deleteCapture(c) },
    { label: 'Back', fn: () => again(capturesMenu(from, page)) }]) })),
    ...(pages > 1 ? [{ label: `More ${page + 1}/${pages}`, fn: () => again(capturesMenu(from, (page + 1) % pages)) }] : []), back];
}
// A capture's picture for the VR panel: the photo, or a video's first frame; the panel is drawn again once it is in.
const thumbs = new Map();
function thumbOf(c) {
  if (thumbs.has(c.id)) return thumbs.get(c.id);
  const redraw = () => { if (vr) { vr.lastDrawn = ''; vr.wDrawn = ''; } };
  let el;
  if (c.kind === 'clip') {
    const v = Object.assign(document.createElement('video'), { src: `/api/captures/${c.id}#t=0.5`, muted: true, preload: 'auto', playsInline: true });
    el = document.createElement('canvas'); el.width = 0;
    v.addEventListener('seeked', () => { el.width = v.videoWidth; el.height = v.videoHeight; el.getContext('2d').drawImage(v, 0, 0); redraw(); }, { once: true });
    v.addEventListener('loadeddata', () => { try { v.currentTime = Math.min(0.5, (v.duration || 1) / 2); } catch { /* no seek */ } }, { once: true });
  } else {
    el = new Image(); el.onload = redraw; el.src = `/api/captures/${c.id}`;
  }
  thumbs.set(c.id, el);
  return el;
}
let viewing = 0;
window.__viewing = () => viewing;
window.__viewCapture = (n = 0) => captures[n] && viewCapture(captures[n]);
// A kept photo or video as a print in your free hand (else the hand that chose it).
function viewCapture(c) {
  const i = [vr.lastHand ?? 1, 1 - (vr.lastHand ?? 1)].find((k) => vr.gripOf(k) && !hands.held.get(vr.gripOf(k))) ?? (vr.lastHand ?? 1);
  const grip = vr.gripOf(i);
  if (!grip) return;
  const url = `/api/captures/${c.id}`;
  const done = (tex, aspect) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    const w = 0.16, h = w / (aspect || 4 / 3);
    const print = new THREE.Group();
    print.add(new THREE.Mesh(new THREE.BoxGeometry(w + 0.012, h + 0.03, 0.002), new THREE.MeshStandardMaterial({ color: 0xfafafa, roughness: 0.6 })));
    const pic = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
    pic.position.set(0, 0.008, 0.0015); print.add(pic);
    hands.spawn(i, grip, print, 'photo');
    print.position.set(0, 0.05, -0.08); print.rotation.set(-0.45, 0, 0);
    viewing++;
  };
  if (c.kind === 'clip') {
    const v = Object.assign(document.createElement('video'), { src: url, loop: true, muted: false, playsInline: true });
    v.addEventListener('loadedmetadata', () => { done(new THREE.VideoTexture(v), v.videoWidth / v.videoHeight); v.play().catch(() => { v.muted = true; v.play().catch(() => {}); }); }, { once: true });
  } else new THREE.TextureLoader().load(url, (t) => done(t, t.image.width / t.image.height), undefined, (e) => report('capture_failed', `view: ${e?.message || 'did not load'}`));
}
// What the owner drew with the marker, framed: a camera on the strokes from the side the owner stands (#4784 218),
// or null when nothing is drawn.
function inkCamera() {
  const box = new THREE.Box3();
  let n = 0;
  hands.room().traverse((o) => { if (o.userData.ink && o.count) { o.computeBoundingBox?.(); if (o.boundingBox) { box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld)); n += o.count; } } });
  if (!n || box.isEmpty()) return null;
  const mid = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
  const eye = renderer.xr.isPresenting ? new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld) : camera.position.clone();
  // Look at the drawing along its flattest axis, from the owner's side of it.
  const axis = size.x <= size.y && size.x <= size.z ? new THREE.Vector3(1, 0, 0) : size.z <= size.y ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
  if (axis.dot(eye.clone().sub(mid)) < 0) axis.negate();
  const c = new THREE.PerspectiveCamera(40, 4 / 3, 0.02, 50);
  const span = Math.max(size.x, size.y, size.z, 0.2);
  c.position.copy(mid).addScaledVector(axis, span * 1.6 + 0.15);
  if (Math.abs(axis.y) > 0.9) c.up.set(0, 0, -1);
  c.lookAt(mid);
  c.updateMatrixWorld(true);
  return c;
}
window.__inkCamera = () => !!inkCamera();
// The strokes alone, dark on a white page, framed tight, so the writing reads (the room and the bodies stay out).
function inkShot() {
  const cam = inkCamera();
  if (!cam) return null;
  const page = new THREE.Scene();
  page.background = new THREE.Color(0xffffff);
  hands.room().traverse((o) => {
    if (!o.userData.ink || !o.count) return;
    const m = new THREE.InstancedMesh(o.geometry, new THREE.MeshBasicMaterial({ color: new THREE.Color(o.material.color).multiplyScalar(0.55) }), o.count);
    m.count = o.count; m.instanceMatrix = o.instanceMatrix; m.frustumCulled = false;
    m.matrixAutoUpdate = false; m.matrix.copy(o.matrixWorld); m.matrixWorld.copy(o.matrixWorld);
    page.add(m);
  });
  // Tighter than the room photo: the drawing fills the frame.
  const dir = cam.getWorldDirection(new THREE.Vector3()), box = new THREE.Box3();
  page.traverse((o) => { if (o.isInstancedMesh) { o.computeBoundingBox(); box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld)); } });
  const mid = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
  const span = Math.max(0.15, Math.hypot(size.x, size.y, size.z));
  cam.position.copy(mid).addScaledVector(dir, -(span / 2) / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * 1.15);
  cam.lookAt(mid); cam.updateMatrixWorld(true);
  return { cam, scene: page };
}
// The view the page shows now, as a camera: in VR your eyes (the left one), else the page's own camera.
function viewCamera() {
  if (!renderer.xr.isPresenting) return camera;
  const xc = renderer.xr.getCamera(), eye = xc.cameras?.[0] || xc;
  const c = new THREE.PerspectiveCamera(70, 4 / 3, 0.05, 200);
  eye.matrixWorld.decompose(c.position, c.quaternion, c.scale); c.scale.set(1, 1, 1);
  c.userData.eye = true;  // at his eyes: his own head is left out of the picture
  return c;
}
// "A photo of us" (the owner's ask, 2026-12-05): a camera out in front of the owner and the agent, far enough to have
// both heads and shoulders in, on the side they face (else the side with more room). The owner's own body shows, as
// in a mirror (Shooter draws layer 10). Out of VR there is no "us" in the room: the view, as before.
function usCamera() {
  if (!renderer.xr.isPresenting || !vrm) return null;
  const xc = renderer.xr.getCamera(), eye = xc.cameras?.[0] || xc;
  const a = new THREE.Vector3().setFromMatrixPosition(eye.matrixWorld);
  const b = (vrm.humanoid.getRawBoneNode('head') || vrm.scene).getWorldPosition(new THREE.Vector3());
  const flat = (v) => { v.y = 0; return v.lengthSq() > 1e-6 ? v.normalize() : v; };
  const across = flat(b.clone().sub(a)); if (!across.lengthSq()) across.set(1, 0, 0);
  const n = new THREE.Vector3(-across.z, 0, across.x);
  const facing = flat(eye.getWorldDirection(new THREE.Vector3())).add(flat(vrm.scene.getWorldDirection(new THREE.Vector3())));
  let side = facing.dot(n);
  if (Math.abs(side) < 0.3 && stageSet.group) {
    const mid = a.clone().lerp(b, 0.5), ray = new THREE.Raycaster(), free = (d) => { ray.set(mid, d); ray.far = 5; return ray.intersectObject(stageSet.group, true)[0]?.distance ?? 5; };
    side = free(n) - free(n.clone().negate());
  }
  if (side < 0) n.negate();
  const c = new THREE.PerspectiveCamera(50, 4 / 3, 0.05, 200);
  const half = Math.atan(Math.tan(25 * Math.PI / 180) * 4 / 3);
  const dist = Math.max(1.2, (a.distanceTo(b) / 2 + 0.45) / Math.tan(half));
  const look = a.clone().lerp(b, 0.5); look.y -= 0.2;
  c.position.copy(look).addScaledVector(n, dist); c.position.y = look.y + 0.15;
  c.lookAt(look);
  c.userData.why = { eye: a.toArray().map((x) => +x.toFixed(3)), agent: b.toArray().map((x) => +x.toFixed(3)), look: look.toArray().map((x) => +x.toFixed(3)) };
  return c;
}
// A posed photo of you both: for the one frame the picture is drawn in, the agent stands at your side facing the way your
// body faces, and the camera is out in front of you two; then it is back where it was. The headset never shows a frame
// of that (the photo is drawn outside the headset's own frames). Without your body (out of VR, AR) there is no pose.
function usPose() {
  const o = ownerBody.vrm;
  if (!renderer.xr.isPresenting || !vrm || !o) return null;
  const at = o.scene.getWorldPosition(new THREE.Vector3()), q = o.scene.getWorldQuaternion(new THREE.Quaternion());
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(q); f.y = 0; f.normalize();
  const head = (o.humanoid.getRawBoneNode('head') || o.scene).getWorldPosition(new THREE.Vector3());
  const ray = new THREE.Raycaster(), free = (from, d) => { if (!stageSet.group) return 5; ray.set(from, d); ray.far = 5; return ray.intersectObject(stageSet.group, true)[0]?.distance ?? 5; };
  const chest = at.clone(); chest.y = head.y - 0.3;
  // At your side with more room (the right first).
  const r = new THREE.Vector3(-f.z, 0, f.x);
  if (free(chest, r) < free(chest, r.clone().negate())) r.negate();
  const gap = 0.6, spot = at.clone().addScaledVector(r, gap);
  const v = vrm.scene, keep = { p: v.position.clone(), q: v.quaternion.clone() };
  const parent = v.parent || scene;
  parent.updateMatrixWorld(true);
  v.position.copy(parent.worldToLocal(spot.clone()));
  v.quaternion.copy(parent.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(q));
  v.updateMatrixWorld(true);
  const mid = at.clone().addScaledVector(r, gap / 2); mid.y = head.y - 0.25;
  // Far enough for both, heads to waists; nearer, and wider, where a wall is close in front.
  let dist = 1.5, fov = 50;
  const room = free(mid, f) - 0.15;
  if (room < dist) { fov = Math.min(90, 2 * Math.atan(Math.tan(fov * Math.PI / 360) * dist / Math.max(0.5, room)) * 180 / Math.PI); dist = Math.max(0.5, room); }
  const c = new THREE.PerspectiveCamera(fov, 4 / 3, 0.05, 200);
  c.position.copy(mid).addScaledVector(f, dist); c.position.y = head.y - 0.05;
  c.lookAt(mid);
  c.userData.why = { you: at.toArray().map((x) => +x.toFixed(3)), agent: spot.toArray().map((x) => +x.toFixed(3)), cam: c.position.toArray().map((x) => +x.toFixed(3)), fov: +fov.toFixed(1) };
  return { cam: c, restore: () => { v.position.copy(keep.p); v.quaternion.copy(keep.q); v.updateMatrixWorld(true); } };
}
window.__usPose = () => { const p = usPose(); if (!p) return null; p.restore(); return p.cam.userData.why; };
window.__usCamera = () => { const c = usCamera(); const r = (v) => v.toArray().map((x) => +x.toFixed(3)); return c && { at: r(c.position), ...c.userData.why }; };
// The agent's ask for a photo or a video (avatar_capture take): from the view shown now, kept with its ask's id.
async function captureFor(e) {
  const meta = { by: 'agent', request: e.request, ...(e.plain ? { plain: true } : {}) };
  if (e.kind === 'ink') { const ink = inkShot(); await shooter.photo(ink?.cam || viewCamera(), meta, ink?.scene); return; }
  vrNote('capture', `${e.kind}${e.frame === 'us' ? ' of you both' : ''} for the agent`);
  if (e.kind === 'clip') {
    const us = e.frame === 'us' ? usCamera() : null;
    if (!shooter.startClip(us ? () => us : viewCamera, meta, e.seconds || 5)) report('capture_failed', 'already recording');
    return;
  }
  const pose = e.kind === 'spot' ? spotCamera(e.spot) : e.frame === 'us' ? usPose() : null;
  if (e.kind === 'spot' && !pose) { report('capture_failed', 'that spot is from before this page was opened'); return; }
  let shot;
  try { shot = shooter.photo(pose?.cam || viewCamera(), meta); } finally { pose?.restore(); }  // drawn at once: put back before the next frame
  await shot;
}
// A photo's print, as the Camera thing lets one out.
function printOf(tex) {
  const print = new THREE.Group();
  print.add(new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.12, 0.002), new THREE.MeshStandardMaterial({ color: 0xfafafa, roughness: 0.8 })));
  const pic = new THREE.Mesh(new THREE.PlaneGeometry(0.088, 0.066), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
  pic.position.set(0, 0.012, 0.0015);
  print.add(pic);
  return print;
}
// A phone with a lens in your hand shows what its rear lens sees on its screen, live (#4784 387: with no view he
// could not aim it, and the photos came out of the ceiling): a viewfinder over the screen, drawn about 15 times a
// second; white for a moment when it takes a photo; a red dot in the corner while it records.
const finders = new Map();  // prop node -> { rt, plane, dot, eye, next }
function lensOf(node) {
  let rear = null, front = null;
  node.traverse((o) => { if (!o.isCamera) return; const n = `${o.name} ${o.parent?.name || ''}`; if (/front/i.test(n)) front ||= o; else rear ||= o; });
  return rear || front;
}
// The headset furniture showing now (userData.ui), the list found again once a second (a walk of the whole scene each
// viewfinder frame would cost).
let uiList = [], uiAt = 0;
function uiShown() {
  const now = performance.now();
  if (now - uiAt > 1000) { uiAt = now; uiList = []; scene.traverse((o) => { if (o.userData?.ui) uiList.push(o); }); }
  return uiList.filter((o) => o.visible);
}
function finderFor(x) {
  let f = finders.get(x.node);
  if (f) return f;
  const eye = lensOf(x.node);
  if (!eye) return null;
  // The screen: the face of the phone the rear lens looks away from (+Z of the lens), most of its width and height.
  x.node.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(x.node.matrixWorld).invert(), box = new THREE.Box3();
  x.node.traverse((o) => { if (o.isMesh && o.geometry) { if (!o.geometry.boundingBox) o.geometry.computeBoundingBox(); box.union(o.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld))); } });
  if (box.isEmpty()) return null;
  const size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
  const back = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion().copy(x.node.getWorldQuaternion(new THREE.Quaternion())).invert().multiply(eye.getWorldQuaternion(new THREE.Quaternion())));
  const ax = Math.abs(back.x) > Math.abs(back.y) && Math.abs(back.x) > Math.abs(back.z) ? 'x' : Math.abs(back.y) > Math.abs(back.z) ? 'y' : 'z';
  const sgn = -Math.sign(back[ax]) || 1;  // the screen faces away from where the lens looks
  const others = ['x', 'y', 'z'].filter((k) => k !== ax), [wk, hk] = size[others[0]] <= size[others[1]] ? others : [others[1], others[0]];
  const w = size[wk] * 0.86, h = size[hk] * 0.86;
  const rt = new THREE.WebGLRenderTarget(240, Math.round(240 * h / w)); rt.texture.colorSpace = THREE.SRGBColorSpace;
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: rt.texture, toneMapped: false }));
  const n = new THREE.Vector3(); n[ax] = sgn;
  plane.position.copy(mid); plane.position[ax] = (sgn > 0 ? box.max[ax] : box.min[ax]) + sgn * 0.0006;
  const up = new THREE.Vector3(); up[hk] = 1;
  plane.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(up.clone().cross(n).normalize(), up, n));
  const dot = new THREE.Mesh(new THREE.CircleGeometry(Math.min(w, h) * 0.06, 16), new THREE.MeshBasicMaterial({ color: 0xff2020, toneMapped: false }));
  dot.position.set(w * 0.38, h * 0.44, 0.0003); dot.visible = false; plane.add(dot);
  plane.userData.ui = true;  // not in any photo or video, its own included
  x.node.add(plane);
  f = { rt, plane, dot, eye, next: 0 };
  finders.set(x.node, f);
  return f;
}
function stepFinders() {
  const now = performance.now(), live = new Set();
  for (const x of hands.held?.values?.() || []) {
    if (!x.prop || !lensOf(x.node)) continue;
    const f = finderFor(x);
    if (!f) continue;
    live.add(x.node);
    f.plane.visible = true;
    f.dot.visible = !!x.recording && Math.floor(now / 500) % 2 === 0;
    if (now < (x.flashUntil || 0)) { f.plane.material.map = null; f.plane.material.color.set(0xffffff); f.plane.material.needsUpdate = true; continue; }
    if (!f.plane.material.map) { f.plane.material.map = f.rt.texture; f.plane.material.needsUpdate = true; }
    if (now < f.next) continue;
    f.next = now + 66;
    const e = f.eye, xrOn = renderer.xr.enabled, was = renderer.getRenderTarget(), mask = e.layers.mask;
    e.aspect = f.rt.width / f.rt.height; if (viewFar() > e.far) e.far = viewFar(); e.updateProjectionMatrix(); e.updateMatrixWorld(true);
    e.layers.mask = camera.layers.mask;
    f.plane.visible = false;
    // The headset's own furniture (the controllers' rays, the menu, its handle) is not in the phone's view, as it is
    // not in its photos (#4784 417: the blue rays showed on its screen).
    const ui = uiShown();
    for (const o of ui) o.visible = false;
    window.__finderHid = ui.length;
    renderer.xr.enabled = false;
    try { renderer.setRenderTarget(f.rt); renderer.render(scene, e); } finally { renderer.setRenderTarget(was); renderer.xr.enabled = xrOn; e.layers.mask = mask; f.plane.visible = true; for (const o of ui) o.visible = true; }
  }
  for (const [node, f] of finders) if (!live.has(node)) { f.plane.visible = false; if (!node.parent) { node.remove(f.plane); f.rt.dispose(); finders.delete(node); } }
}
// Your wristwatch in VR (#4784 398/405): your wrist tool. Its settings and notifications are kept by the server
// (/api/watch), the same on every device you use; touch it with your other hand (or point at it and pull the
// trigger) for its menu: the notifications, its settings, and its tiles.
const watch = new Watch();
let watchNotices = [], watchLoaded = false;
async function watchRefresh() {
  try {
    const w = await api('GET', '/api/watch');
    watch.configure(w.settings); watchNotices = w.notices || []; watch.unread = w.unread || 0; watch.draw(true); watchLoaded = true;
  } catch (e) { report('watch', e.message); }
}
function handIndex(side) {
  for (let i = 0; i < 2; i++) if (renderer.xr.getControllerGrip(i).userData.hand === side || renderer.xr.getController(i).userData.hand === side) return i;
  const src = renderer.xr.getSession?.()?.inputSources;
  if (src) for (let i = 0; i < src.length; i++) if (src[i]?.handedness === side) return i;
  return side === 'left' ? 0 : 1;
}
let watchTouch = false;
function stepWatch(dt) {
  if (!renderer.xr.isPresenting) { watch.hide(); if (vr?.wpanel) vr.wpanel.visible = false; return; }
  if (!watch.root) { watch.load().catch((e) => report('watch', e.message)); if (!watchLoaded) { watchLoaded = true; watchRefresh(); } return; }
  const side = watch.settings.wrist === 'right' ? 'right' : 'left', xc = renderer.xr.getCamera();
  const eye = new THREE.Vector3().setFromMatrixPosition(xc.matrixWorld);
  watch.step(ownerBody?.vrm || null, vr?.gripOf(handIndex(side)) || null, eye, xc, dt);
  // Its HUD rides the watch while the menu shows the watch's own functions.
  if (vr && !vr.wristTitle) vr.wristTitle = () => watch.timeText?.() || '';
  if (vr && !vr.watchButton) vr.watchButton = { label: '\u231a watch', fn: () => clickWatch('ray') };
  if (vr) { vr.watchTarget = watch.target; vr.onWristPress ||= (l) => report('watch_hud', `pressed ${l}`); vr.onSurface ||= (w) => { menuSurface = w; }; }
  watch.aimed = vr?.hover === vr?.watchButton;
  if (vr) { vr.wristColor = watch.settings.color; vr.wristAnchor = watch.root.visible ? watch.root : null; vr.stepWrist(); }  // its HUD, after the watch moved this frame
  // Your other hand on it: its menu, once a touch.
  const other = vr?.gripOf(handIndex(side === 'left' ? 'right' : 'left'));
  if (other && watch.root.visible) {
    const d = other.getWorldPosition(new THREE.Vector3()).distanceTo(watch.root.getWorldPosition(new THREE.Vector3()));
    if (d < 0.08 && !watchTouch) watchTouch = true;  // (opened by pointing at it and pulling the trigger, the owner 2026-12-06)
    else if (d > 0.14) watchTouch = false;
  }
}
// One menu, two screens (the owner, 2026-12-07): the watch's HUD and the floating panel show the same pages, and a
// page opens on the screen it was pressed on. The panel can be put away; the watch brings it back. The pages are
// plain data ({label, caption, on, fn}), so another screen can draw them too.
let menuSurface = 'panel';
const wristStack = [];  // the watch's pages, home first: {title, build}
const onWrist = () => menuSurface === 'wrist' && !!vr?.wristMenu;
const asBuild = (x) => (typeof x === 'function' ? x : () => x);
const firstLabel = (items) => items.find((x) => x.label !== 'Back' && x.label !== 'Cancel')?.label?.replace(/^✓ /, '') || '';
function openMenu(items, title = '') {
  if (onWrist()) {
    const build = asBuild(items), head = firstLabel(build());
    // The same page again (a switch flipped, a list re-made): back to it in place, not one more page to step back from.
    const at = wristStack.findIndex((pg) => firstLabel(pg.build()) === head);
    if (at > 0) wristStack.length = at;
    wristStack.push({ title: title || wristStack[wristStack.length]?.title || '', build });
    if (vr) vr.wPage = 0;
    return showWrist();
  }
  vrMenu = { items: asBuild(items)() }; if (vr) { vr.lastDrawn = ''; if (vr.panelHidden) vr.setPanelShown(true); }
}
// The watch's page, made again from its builder (a switch shows its new state).
// Every tile on the watch has an icon: its own, else one its name calls for.
const ICON_WORDS = [[/sound|music|film/i, 'sound'], [/move|floor/i, 'move'], [/room|background/i, 'room'], [/photo|capture/i, 'photo'], [/panel/i, 'panel-on'],
  [/voice|talk|speak|mic/i, 'talk'], [/mood|look|standing|nod|agent|body/i, 'agent'], [/size|outfit|you|me\b|wear|put on|take off/i, 'me'],
  [/watch|clock|seconds|wrist|always|bright|dim|bigger|smaller|color/i, 'gear'], [/put away|delete|clear/i, 'trash'], [/read/i, 'check'], [/sword|pistol|rifle|weapon|hand/i, 'hand']];
function iconFor(label) { if (/^\u2713/.test(label)) return 'check'; return (ICON_WORDS.find(([re]) => re.test(label)) || [null, 'list'])[1]; }
function showWrist() {
  if (!vr) return;
  const top = wristStack[wristStack.length - 1];
  if (!top) { vr.wristMenu = null; vr.wDrawn = ''; return; }
  menuSurface = 'wrist';
  const items = top.build().filter((x) => x.label !== 'Back' && x.label !== 'Cancel').map((it) => ({ ...it, icon: it.icon || (it.image ? null : iconFor(it.label)), fn: () => {
    const n = wristStack.length, was = vr.wristMenu;
    it.fn();
    if (vr.wristMenu && vr.wristMenu === was && wristStack.length === n) setTimeout(showWrist, 150);  // after the change lands
  } }));
  vr.wristMenu = { items, title: wristStack.length > 1 ? top.title : '' };
  vr.wristNav = {
    back: wristStack.length > 1 ? () => { wristStack.pop(); vr.wPage = 0; showWrist(); } : null,
    home: () => { wristStack.length = 1; vr.wPage = 0; showWrist(); },
    panel: () => setPanel(!!vr.panelHidden), panelShown: !vr.panelHidden,
    // The owner, 2026-12-11: an X at its top right closes it.
    close: () => { watchMenuTo(null); report('watch_hud', 'closed (x)'); },
  };
  vr.wDrawn = '';
}
function watchMenuTo(items) { if (!items) { wristStack.length = 0; if (vr) { vr.wristMenu = null; vr.wDrawn = ''; vr.projection = null; } return; } wristStack.length = 0; wristStack.push({ title: '', build: asBuild(items) }); if (vr) vr.wPage = 0; showWrist(); }
function setPanel(on) { if (!vr) return; vr.setPanelShown(on); if (on) vrMenu = null; if (vr.wristMenu) showWrist(); report('vr_panel', on ? 'shown' : 'hidden'); }
function quickPhoto() { photos++; shooter.photo(viewCamera(), { by: 'owner' }).then(() => watchNotice('alert', 'Photo saved to your captures')).catch((e) => report('capture_failed', e.message)); watchMenuTo(null); }
// The settings panel's own controls, driven from the menu: the same thing happens as when the page's control is used.
const fire = (el, ...kinds) => { for (const k of kinds) el.dispatchEvent(new Event(k, { bubbles: true })); };
function choicePage(id) {
  return () => { const el = $(id); if (!el) return []; return [...el.options].filter((o) => !o.disabled && o.value !== '').slice(0, 40).map((o) => ({ label: `${o.value === el.value ? '✓ ' : ''}${o.textContent}`, fn: () => { el.value = o.value; fire(el, 'input', 'change'); } })); };
}
function choiceItem(id, label, title) {
  const el = $(id); if (!el || el.disabled || !el.options.length) return [];
  return [{ label, caption: el.selectedOptions[0]?.textContent || '', fn: () => openMenu(choicePage(id), title || label) }];
}
function switchItem(id, label) { const el = $(id); return el && !el.disabled ? [{ label, on: !!el.checked, fn: () => { el.checked = !el.checked; fire(el, 'change'); } }] : []; }
function levelItems(id, label) {
  const el = $(id); if (!el || el.disabled) return [];
  const v = Number(el.value), lo = Number(el.min || 0), hi = Number(el.max || 1), step = (hi - lo) / 10;
  const set = (x) => { el.value = String(Math.min(hi, Math.max(lo, x))); fire(el, 'input', 'change'); };
  return [{ icon: 'sound', label: `${label} −`, caption: `${Math.round((v - lo) / (hi - lo) * 100)}%`, fn: () => set(v - step) }, { label: `${label} +`, fn: () => set(v + step) }];
}
function clickItem(id, label) { const el = $(id); return el && !el.disabled ? [{ label: label || el.textContent, fn: () => el.click() }] : []; }
// Home: the same on the watch and the panel.
function homeItems(where) {
  const weapons = (state?.props || []).filter((p) => p.item).length;
  return [
    ...(meeting.on ? [{ label: meetStarting ? 'Connecting' : meeting.voice ? 'Stop' : 'Talk', fn: meetVoice }, { label: 'Leave', fn: toggleMeeting }]
      : [{ label: talkStarting ? 'Connecting' : call ? 'Stop' : 'Talk', icon: 'talk', caption: call ? 'talking now' : 'to the agent', fn: () => (talkStarting ? null : call ? stopTalk() : startTalk()) }, ...(meetGuests.length ? [{ label: 'Meet', icon: 'agent', fn: toggleMeeting }] : [])]),
    ...(call ? [{ label: call.muted ? 'Unmute' : 'Mute', icon: 'mute', fn: () => setMute(!call.muted) }] : []),
    ...(where === 'wrist' ? [{ label: 'Notifications', icon: 'bell', caption: watch.unread ? `${watch.unread} new` : 'all read', badge: watch.unread ? 'new' : '', fn: toggleNotices }] : []),
    { label: 'Things', icon: 'hand', caption: 'into your hand', fn: () => openMenu(() => thingsMenu(0), 'Things') },
    ...(weapons || state?.xp ? [{ label: 'Loadout', icon: 'sword', caption: `${weapons} weapon${weapons === 1 ? '' : 's'}${state?.xp ? ` · level ${state.xp.level}` : ''}`, fn: () => openMenu(loadoutPage, 'Loadout') }] : []),
    { label: 'Me', icon: 'me', caption: 'outfit, hats', fn: () => openMenu(youMenu, 'Me') },
    { label: 'Agent', icon: 'agent', caption: 'mood, voice', fn: () => openMenu(agentPage, 'Agent') },
    { label: 'Room', icon: 'room', caption: 'sound, move', fn: () => openMenu(roomPage, 'Room') },
    { label: 'Settings', icon: 'gear', caption: 'mic, panel', fn: () => openMenu(settingsPage, 'Settings') },
    // On the watch these come on its second page: the first holds the eight most used.
    { label: 'Photos', icon: 'photo', caption: `${captures.length} kept`, fn: () => openMenu(() => capturesMenu(), 'Photos') },
    ...(where === 'wrist' ? [{ label: 'Quick photo', icon: 'shutter', caption: 'what you see', fn: quickPhoto }] : []),
    { label: vr?.moving ? 'Point at floor' : 'Move', icon: 'move', caption: vr?.moving ? 'then pull the trigger' : 'jump to a spot', fn: () => { vr.moving = !vr.moving; vr.lastDrawn = ''; } },
    ...(where === 'panel' ? [{ label: 'Hide panel', fn: () => setPanel(false) }] : []),
    { label: 'Exit VR', icon: 'exit', caption: 'back to the page', fn: () => vr.exit() },
  ];
}
function loadoutPage() {
  const x = state?.xp, items = (state?.props || []).filter((p) => p.item), worn = state?.worn || [];
  return [
    ...(x && x.enabled !== false ? [{ icon: 'level', label: `Level ${x.level}${x.rank ? ` ${x.rank}` : ''}`, caption: `${x.total} XP${x.xp_to_next_level != null ? ` · ${x.xp_to_next_level} to go` : ''}`, fn: () => {} }] : []),
    ...items.map((p) => ({ icon: 'sword', label: propLabel(p), caption: worn.includes(p.name) ? 'the agent holds it' : p.item.class || '', fn: () => openMenu(() => weaponMenu(p), p.item.name || p.name) })),
    ...(items.some((p) => worn.includes(p.name)) ? [{ label: 'Agent puts all away', fn: () => api('POST', '/api/wear', { prop: 'none' }).catch((e) => report('wear', e.message)) }] : []),
    ...(hands.loose.length ? [{ label: 'Put away mine', fn: () => hands.putAway() }] : []),
    ...(items.some((p) => p.item.serial && p.item.class !== 'melee') ? [{ icon: 'level', label: game.on ? 'End the game' : 'Scrapyard Holdout', caption: game.on ? 'the score goes to the store' : 'hold the tower', fn: () => { gameToggle().catch((e) => report('game', e.message)); watchMenuTo(null); } }] : []),
  ];
}
function weaponMenu(p) {
  const on = (state?.worn || []).includes(p.name), hand = vr?.lastHand === 0 ? 1 : 0;
  return [
    { label: 'In my hand', fn: () => { spawnProp(p, hand, vr.gripOf(hand)); watchMenuTo(null); } },
    { label: on ? 'Agent puts it away' : 'Agent holds it', fn: () => api('POST', '/api/wear', { prop: p.name, off: on }).then(() => { if (onWrist()) showWrist(); }).catch((e) => report('wear', e.message)) },
    { label: 'Back', fn: () => openMenu(loadoutPage, 'Loadout') },
  ];
}
function agentPage() {
  return [
    { label: 'Body', icon: 'agent', caption: state?.avatars?.find((a) => a.id === state.active)?.name?.replace(/ — VRM Avatar$/, '') || '', fn: () => openMenu(bodiesMenu, 'Bodies') },
    ...choiceItem('mood', 'Mood'), ...choiceItem('idle-pick', 'Standing'), ...switchItem('look', 'Look at me'),
    ...choiceItem('voice-pick', 'Voice'), ...choiceItem('voice-model', 'Talking model'),
    { label: 'Nod', fn: () => playGesture('nod') },
  ];
}
// The set's floors in VR (#4784 508): its buildings, then their storeys; one takes you there, standing.
function floorsPage(building = null) {
  const all = floorPlaces(), blds = [...new Set(all.map((p) => p.floor.building || 'Floors'))];
  if (!building && blds.length > 1) return blds.map((b) => ({ label: b, fn: () => openMenu(() => floorsPage(b), b) }));
  return all.filter((p) => !building || (p.floor.building || 'Floors') === building)
    .map((p) => ({ label: p.floor.label, on: ownerSeat === p.mark, fn: () => { takeSeat(p.mark); vrNote('floor', `you: ${p.mark}`); } }));
}
window.__floorsPage = (b) => floorsPage(b || null).map((x) => x.label);
window.__goFloor = (id) => takeSeat(id);
// Tests: one stick step at a head and feet height ([x, y, z] in the page's world), and what a pointed ray stands on.
// Tests: the room's own surface under a point (world x, z), its world height, or null.
window.__floorUnder = (x, z, from = 50) => {
  const h = stageSet.world ? new THREE.Raycaster(new THREE.Vector3(x, from, z), new THREE.Vector3(0, -1, 0), 0, 100).intersectObject(stageSet.world, true).find((q) => q.face && q.face.normal.clone().transformDirection(q.object.matrixWorld).y > 0.7) : null;
  return h ? +h.point.y.toFixed(3) : null;
};
window.__walkStep = (head, step, feet) => stageSet.walk(new THREE.Vector3(...head), new THREE.Vector3(...step), feet).toArray().map((v) => +v.toFixed(4));
window.__floorAt = (from, to, feet) => {
  const o = new THREE.Vector3(...from), r = new THREE.Raycaster(o, new THREE.Vector3(...to).sub(o).normalize());
  const h = stageSet.world ? floorAt(stageSet.world, r, feet) : null;
  return h ? h.point.toArray().map((v) => +v.toFixed(3)) : null;
};
function roomPage() {
  return [
    ...(state?.sets?.length ? [{ label: 'Next room', icon: 'room', fn: nextRoom }] : []),
    ...(floorPlaces().length ? [{ label: 'Floors', icon: 'room', caption: 'go up or down', fn: () => openMenu(() => floorsPage(), 'Floors') }] : []),
    ...choiceItem('background', 'Background'), ...clickItem('reload-room', 'Reload room'),
    { label: vr?.moving ? 'Point at floor' : 'Move', fn: () => { vr.moving = !vr.moving; vr.lastDrawn = ''; } },
    ...choiceItem('vr-size', 'Size in VR'),
    ...levelItems('amb-vol', 'Room sound'), ...switchItem('amb-mute', 'Mute room sound'),
    ...clickItem('music-toggle', 'Music: pause/play'), ...levelItems('music-vol', 'Music'),
    ...clickItem('film-toggle', 'Film: pause/play'), ...levelItems('film-vol', 'Film'),
  ];
}
function settingsPage() {
  return [
    ...choiceItem('mic-pick', 'Microphone'), ...switchItem('speak', 'Speak replies'),
    ...choiceItem('owner-body', 'Your body', 'Your body'),
    { label: 'Watch', icon: 'gear', caption: 'clock, wrist, color', fn: () => openMenu(watchSettingsMenu, 'Watch') },
    { label: 'Floating panel', on: !vr?.panelHidden, fn: () => setPanel(!!vr?.panelHidden) },
  ];
}
// The notifications (the owner, 2026-12-07: the text was too small and ran off the buttons): the watch projects a
// table over itself, each row its sender, when, and the first two lines; a row opens it in full, with its actions.
let noticeOpen = null, noticePage = 0;
const KIND_ICON = { message: 'agent', store: 'store', alert: 'bell' };
function toggleNotices() { if (vr?.projection) { vr.projection = null; return; } noticeOpen = null; noticePage = 0; showNotices(); }
function showNotices() {
  if (!vr) return;
  const close = () => { vr.projection = null; noticeOpen = null; };
  const per = 5, pages = Math.max(1, Math.ceil(watchNotices.length / per));
  noticePage = Math.min(noticePage, pages - 1);
  if (noticeOpen) {
    const n = watchNotices.find((x) => x.id === noticeOpen);
    if (!n) { noticeOpen = null; return showNotices(); }
    vr.projection = { title: 'Notifications', open: { id: n.id, from: n.from || n.kind, when: when(n.at), text: n.text }, back: () => { noticeOpen = null; showNotices(); }, close,
      actions: [
        { label: 'Talk about it', icon: 'talk', fn: () => { tellAgent(`The owner is reading this on his watch, from ${n.from || n.kind}: "${n.text}"`); if (!call && !talkStarting) startTalk(); } },
        { label: 'Delete', icon: 'trash', fn: () => api('POST', '/api/notices/delete', { ids: [n.id] }).then((r) => { watchNotices = watchNotices.filter((x) => x.id !== n.id); watch.unread = r.unread ?? watch.unread; watch.draw(true); noticeOpen = null; showNotices(); }).catch((e) => report('watch', e.message)) },
      ] };
    return;
  }
  vr.projection = { title: 'Notifications', count: watch.unread ? `${watch.unread} NEW` : '', page: noticePage, close, empty: 'Nothing new',
    rows: watchNotices.map((n) => ({ id: n.id, from: n.from || n.kind, when: when(n.at), text: n.text, unread: !n.read, icon: KIND_ICON[n.kind] || 'bell', fn: () => {
      noticeOpen = n.id;
      if (!n.read) api('POST', '/api/notices/read', { ids: [n.id] }).then((r) => { n.read = true; watch.unread = r.unread ?? 0; watch.draw(true); if (onWrist()) showWrist(); }).catch(() => {});
      showNotices();
    } })),
    actions: [
      ...(pages > 1 ? [{ label: noticePage ? 'Newer' : 'Older', icon: noticePage ? 'back' : 'next', fn: () => { noticePage = (noticePage + 1) % pages; showNotices(); } }] : []),
      ...(watch.unread ? [{ label: 'Mark all read', icon: 'check', fn: () => api('POST', '/api/notices/read', {}).then(() => { for (const n of watchNotices) n.read = true; watch.unread = 0; watch.draw(true); showNotices(); if (onWrist()) showWrist(); }) }] : []),
      ...(watchNotices.some((n) => n.read) ? [{ label: 'Clear read', icon: 'trash', fn: () => api('POST', '/api/notices/delete', {}).then((r) => { watchNotices = watchNotices.filter((n) => !n.read); watch.unread = r.unread ?? watch.unread; showNotices(); }) }] : []),
    ] };
}
window.__notices = () => vr?.projection && { title: vr.projection.title, open: vr.projection.open || null, rows: (vr.projection.rows || []).map((r) => ({ from: r.from, text: r.text, unread: r.unread })), actions: (vr.projection.actions || []).map((a) => a.label), shown: vr.ppanel.visible };
window.__projButtonAt = (label) => { const p = vr?.ppanel, b = vr?.pbuttons.find((x) => x.label.startsWith(label)); if (!p || !b || !p.visible) return null; const W = p.geometry.parameters.width, H = p.geometry.parameters.height, c = p.material.map.image; p.updateMatrixWorld(true); return p.localToWorld(new THREE.Vector3(((b.x + b.w / 2) / c.width - 0.5) * W, (0.5 - (b.y + b.h / 2) / c.height) * H, 0)).toArray(); };
window.__projImage = () => vr?.pctx && vr.pctx.canvas.toDataURL('image/png');
// A click on the watch: its HUD, or, open, closed. Each step is in the page's log, so a report of a fault has them.
function clickWatch(how) { const open = !!vr?.wristMenu; if (open) watchMenuTo(null); else openWatchMenu(); report('watch_hud', `${open ? 'closed' : 'opened'} (${how})`); }
function openWatchMenu() { menuSurface = 'wrist'; watchMenuTo(() => homeItems('wrist')); }
// The agent's XP and its weapons (Bots & Borgs Items and XP v1), on the watch.
function itemTiles() { return loadoutPage(); }
function weaponsMenu() { return loadoutPage(); }
window.__watchItems = () => homeItems('wrist').filter((t) => /^Loadout/.test(t.label)).map((t) => `${t.label}: ${t.caption}`).concat(loadoutPage().map((t) => t.label));
const when = (t) => { const s = Math.max(0, Date.now() / 1000 - t); return s < 60 ? 'now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };
function noticeMenu() {
  const back = { label: 'Back', fn: () => openMenu(() => homeItems('wrist')) };
  if (!watchNotices.length) return [{ label: 'Nothing new', fn: () => {} }, back];
  const shown = watchNotices.slice(0, 6);
  // Seen now: marked read.
  const ids = shown.filter((n) => !n.read).map((n) => n.id);
  if (ids.length) api('POST', '/api/notices/read', { ids }).then((r) => { for (const n of shown) n.read = true; watch.unread = r.unread ?? 0; watch.draw(true); }).catch(() => {});
  return [...shown.map((n) => ({ label: n.text.length > 60 ? n.text.slice(0, 58) + '…' : n.text, caption: `${n.from || n.kind} · ${when(n.at)}`, badge: n.read ? '' : 'new', fn: () => {} })),
    { label: 'Mark all read', fn: () => api('POST', '/api/notices/read', {}).then(() => { for (const n of watchNotices) n.read = true; watch.unread = 0; watch.draw(true); if (onWrist()) showWrist(); }) }, back];
}
const WATCH_COLORS = ['#7fe3ff', '#ffffff', '#9dff8a', '#ffd166', '#ff8fb1', '#c3a6ff'];
function watchSettingsMenu() {
  const st = watch.settings, set = (p) => api('PATCH', '/api/watch', p).then((v) => { watch.configure(v); if (onWrist()) showWrist(); }).catch((e) => report('watch', e.message));
  return [
    { label: `Clock: ${st.hours} h`, fn: () => set({ hours: st.hours === '24' ? '12' : '24' }) },
    { label: 'Seconds', on: !!st.seconds, fn: () => set({ seconds: !st.seconds }) },
    { label: `Wrist: ${st.wrist}`, fn: () => set({ wrist: st.wrist === 'left' ? 'right' : 'left' }) },
    { label: 'Always on', caption: st.wake === 'look' ? 'lights when you look' : '', on: st.wake !== 'look', fn: () => set({ wake: st.wake === 'look' ? 'always' : 'look' }) },
    { label: `Brighter (${Math.round(st.brightness * 100)}%)`, fn: () => set({ brightness: Math.min(1, st.brightness + 0.2) }) },
    { label: 'Dimmer', fn: () => set({ brightness: Math.max(0.2, st.brightness - 0.2) }) },
    { label: `Bigger (${st.size.toFixed(1)}x)`, fn: () => set({ size: Math.min(1.6, st.size + 0.15) }) },
    { label: 'Smaller', fn: () => set({ size: Math.max(0.7, st.size - 0.15) }) },
    { label: 'Color', caption: st.color, fn: () => set({ color: WATCH_COLORS[(WATCH_COLORS.indexOf(st.color) + 1) % WATCH_COLORS.length] }) },
    { label: 'Back', fn: () => openMenu(() => homeItems('wrist')) },
  ];
}
// An alert of the page's own (a photo saved): kept with the others.
function watchNotice(kind, text) { api('POST', '/api/notices', { kind, text }).catch(() => {}); }
function onNotice(e) {
  if (e.notice) { watchNotices = [e.notice, ...watchNotices.filter((n) => n.id !== e.notice.id)].slice(0, 20); watch.unread = e.unread ?? watch.unread + 1; watch.draw(true); if (vr?.projection && !noticeOpen) showNotices(); if (onWrist()) showWrist(); }
}
window.__watchMenu = () => openWatchMenu();
window.__watchHud = () => { if (!vr) return null; const w = watch.root?.getWorldPosition(new THREE.Vector3()), d = (o) => w ? +o.getWorldPosition(new THREE.Vector3()).distanceTo(w).toFixed(3) : null; return { hud: vr.wpanel.visible, hudFromWatch: d(vr.wpanel), panelFromWatch: d(vr.panel), panelScale: vr.panel.scale.x, main: vrMenu ? vrMenu.items.map((x) => x.label).slice(0, 3) : null }; };
window.__watchWake = (look) => { const w = watch.root; if (!w) return null; w.updateMatrixWorld(true); const at = w.getWorldPosition(new THREE.Vector3()), n = new THREE.Vector3(0, 1, 0).transformDirection(w.matrixWorld);
  const c = new THREE.PerspectiveCamera(70, 1, 0.01, 50); c.position.copy(at).addScaledVector(n, 0.35); if (look) c.lookAt(at); else c.lookAt(at.clone().addScaledVector(n, 2)); c.updateMatrixWorld(true);
  const side = watch.settings.wrist === 'right' ? 'right' : 'left'; for (let i = 0; i < 40; i++) watch.step(ownerBody?.vrm || null, vr?.gripOf(handIndex(side)) || null, c.position.clone(), c, 0.05); return { awake: watch.awake, level: +watch.level.toFixed(2) }; };
window.__watchObj = () => watch;
window.__watchOpen = (label) => { const w = (vr?.wristMenu?.items || []).find((x) => x.label.startsWith(label)); if (w) menuSurface = 'wrist'; const it = w || vrMenu?.items?.find((x) => x.label.startsWith(label)); if (!it) return false; it.fn(); return true; };
window.__wristNav = (k) => { const f = vr?.wristNav?.[k]; if (typeof f !== 'function') return false; menuSurface = 'wrist'; f(); return true; };
window.__wristPage = () => vr && { page: vr.wPage, title: vr.wristMenu?.title || '', items: (vr.wristMenu?.items || []).map((x) => x.label), depth: wristStack.length, panelHidden: !!vr.panelHidden };
window.__wristButtonAt = (label) => { const p = vr?.wpanel, b = vr?.wbuttons.find((x) => x.label.startsWith(label)); if (!p || !b) return null; const W = p.geometry.parameters.width, H = p.geometry.parameters.height, c = p.material.map.image; p.updateMatrixWorld(true); return p.localToWorld(new THREE.Vector3(((b.x + b.w / 2) / c.width - 0.5) * W, (0.5 - (b.y + b.h / 2) / c.height) * H, 0)).toArray(); };
window.__panelButtonAt = (label) => { const p = vr?.panel, b = vr?.buttons.find((x) => x.label.startsWith(label)); if (!p || !b || !p.visible) return null; const W = p.geometry.parameters.width, H = p.geometry.parameters.height, c = p.material.map.image; p.updateMatrixWorld(true); return p.localToWorld(new THREE.Vector3(((b.x + b.w / 2) / c.width - 0.5) * W, (0.5 - (b.y + b.h / 2) / c.height) * H, 0)).toArray(); };
window.__panelItems = () => vr && !vr.panelHidden ? vr.buttons.map((b) => b.label) : null;
window.__wristMenu = () => vr?.wristMenu && vr.wristMenu.items.map((c) => c.label);
window.__watch = () => watch.root && { on: watch.on, shown: watch.root.visible, awake: watch.awake, level: +watch.level.toFixed(2), unread: watch.unread, settings: watch.settings, at: watch.root.getWorldPosition(new THREE.Vector3()).toArray().map((x) => +x.toFixed(3)), face: !!watch.face, drawn: watch.drawn };
window.__ownerBodyVrm = () => ownerBody?.vrm || null;
window.__dropOwnerBody = () => ownerBody?.drop();
window.__watchShot = async () => { if (!watch.root) return null; const at = watch.root.getWorldPosition(new THREE.Vector3()), up = new THREE.Vector3(0, 1, 0).transformDirection(watch.root.matrixWorld);
  const c = new THREE.PerspectiveCamera(30, 4 / 3, 0.01, 50); c.position.copy(at).addScaledVector(up, 0.2); c.up.set(1, 0, 0).transformDirection(watch.root.matrixWorld); c.lookAt(at.clone().addScaledVector(up, 0.03)); c.updateMatrixWorld(true);
  return (await shooter.photo(c, { by: 'owner' })).meta; };
window.__watchFace = () => watch.ctx && watch.ctx.canvas.toDataURL('image/png');
window.__BoxGeo = THREE.BoxGeometry;
window.__finderPixels = () => { const f = [...finders.values()][0]; if (!f) return null; const w = f.rt.width, h = f.rt.height, px = new Uint8Array(w * h * 4); renderer.readRenderTargetPixels(f.rt, 0, 0, w, h, px); let sum = 0, sq = 0, n = 0; for (let i = 0; i < px.length; i += 4 * 37) { const v = (px[i] + px[i + 1] + px[i + 2]) / 3; sum += v; sq += v * v; n++; } const m = sum / n; return { mean: +m.toFixed(1), spread: +Math.sqrt(sq / n - m * m).toFixed(1) }; };
window.__vrmNow = () => vrm;
window.__finders = () => [...finders.values()].map((f) => ({ shown: f.plane.visible, w: +f.plane.geometry.parameters.width.toFixed(3), h: +f.plane.geometry.parameters.height.toFixed(3), rt: [f.rt.width, f.rt.height], rec: f.dot.visible }));
const toyCtx = {
  fx,
  ink: () => hands.room(),
  photo: async (eye) => { photos++; return (await shooter.photo(eye, { by: 'owner' })).texture; },
  startClip: (eye) => shooter.startClip(() => eye, { by: 'owner' }),
  stopClip: () => shooter.stopClip(),
  // The print comes into the other hand, picture toward you; with that hand full it hangs in the air just above the
  // camera, to be taken (#4784 202: thrown out, it landed on the floor out of reach).
  print: (print, from) => {
    const camHand = [0, 1].find((i) => hands.held.get(vr.gripOf(i))?.node === from);
    const free = [0, 1].find((i) => i !== camHand && vr.gripOf(i) && !hands.held.get(vr.gripOf(i)));
    if (renderer.xr.isPresenting && free !== undefined) {
      hands.spawn(free, vr.gripOf(free), print, 'photo');
      print.position.set(0, 0.04, -0.07); print.rotation.set(-0.45, 0, 0);
    } else {
      const at = from.localToWorld(new THREE.Vector3(0, 0.12, 0.02));
      print.quaternion.copy(from.getWorldQuaternion(new THREE.Quaternion()));
      hands.addLoose(print, 'photo', at, new THREE.Vector3(0, 0.05, 0));
    }
    tellAgent('The owner just took a photo with the instant camera.');
  },
};
let photos = 0;
window.__photos = () => photos;
// For the tests: a page toy into your hand i, and your trigger on it.
window.__propInHand = (name, i = 1) => { const p = (state?.props || []).find((q) => q.name === name); if (!p) return false; spawnProp(p, i, vr.gripOf(i)); return true; };
window.__toyInHand = (id, i = 1) => { const toy = makeToy(id, toyCtx); return !!(toy && hands.spawn(i, vr.gripOf(i), toy.obj, toy.label, toy)); };
window.__trigger = (i = 1, on = true) => hands.use(vr.gripOf(i), on);
window.__fxProps = () => motion?.props;
window.__heldNode = (i = 1) => hands.held.get(vr.gripOf(i))?.node || null;
// The Things menu in VR: the page's toys and every store prop this agent has, into the hand that pressed.
function thingsMenu(page = 0) {
  const props = (state?.props || []).filter((p) => p.name !== 'chair' && p.name !== 'desk');
  const per = onWrist() ? 999 : 8, pages = Math.max(1, Math.ceil(props.length / per));
  const into = (fn) => () => fn(vr.lastHand ?? 1, vr.gripOf(vr.lastHand ?? 1));
  const items = [
    ...(page === 0 ? TOYS.map((t) => ({ label: t.label, fn: into((i, grip) => { const toy = makeToy(t.id, toyCtx); if (toy) hands.spawn(i, grip, toy.obj, toy.label, toy); }) })) : []),
    ...props.slice(page * per, page * per + per).map((p) => ({ label: propLabel(p), fn: into((i, grip) => spawnProp(p, i, grip)) })),
    ...(page === 0 ? [{ label: 'You', fn: () => openMenu(youMenu, 'Me') }] : []),
    ...(page === 0 ? [{ label: 'Photos', fn: () => openMenu(() => capturesMenu('things'), 'Photos') }, { label: 'Bodies', fn: () => openMenu(bodiesMenu, 'Bodies') }] : []),
    ...(pages > 1 && !onWrist() ? [{ label: 'More', fn: () => openMenu(() => thingsMenu((page + 1) % pages), 'Things') }] : []),
    // Put away: everything brought out, in any room and either of you holding it, and what the agent wears (#4784 175).
    ...(hands.loose.length || state?.worn?.length ? [{ label: 'Put away', fn: () => { hands.putAway(); clearInk(); if (state?.worn?.length) api('POST', '/api/wear', { prop: 'none' }).catch(() => {}); } }] : []),
  ];
  return items;
}
// An item by its own name and edition ("Wayfarer Longsword #7 of ∞"); any other prop by its name.
function propLabel(p) { return p.item ? `${p.item.name || p.name}${p.item.edition ? ` ${p.item.edition}` : ''}` : p.name.replace(/[_-]+/g, ' '); }
function spawnProp(p, i, grip) {
  loadModel(p.name, p.rev).then((m) => {
    const obj = m.root.clone(true);
    if (p.item) obj.userData.item = p.item.class || 'item';
    if (hands.spawn(i, grip, obj, propLabel(p), null, p.name) && p.item) itemSounds.play(p.name, ['draw', 'equip']);
  }).catch((e) => report('prop_failed', `${p.name}: ${e.message}`));
}
function clearInk() { const dead = []; hands.room().traverse((o) => { if (o.userData.ink) dead.push(o); }); for (const o of dead) { o.parent.remove(o); o.geometry.dispose(); o.material.dispose(); } }
window.__vrMenuClear = () => { vrMenu = null; if (vr) vr.lastDrawn = ""; };
window.__things = (page = 0) => thingsMenu(page).map((x) => x.label);
window.__thing = (label) => { const x = [0, 1, 2, 3, 4, 5].flatMap((pg) => thingsMenu(pg)).find((t) => t.label === label); if (x) x.fn(); return !!x; };
window.__vrOpen = (label) => { if (label === 'Photos') { menuSurface = 'panel'; openMenu(() => capturesMenu(), 'Photos'); return true; } return false; };

// Things the agent picks up from the room (set.json grabbables): in its hand at the set's grip until put down; its
// use_clip plays when it has it (the mug: mug-sip-idle). none puts everything down. A room change drops them.
const grabs = new Map();  // node name -> {release, node, frame}
function releaseGrabs() { for (const h of grabs.values()) h.release(); grabs.clear(); postHeld(); }
function grab(thing) {
  if (!thing || thing === 'none') { releaseGrabs(); hands.agentDrop(); return; }
  const g = stageSet.grabbable(thing);
  if (!g || !vrm || grabs.has(g.node)) return;
  const bone = vrm.humanoid?.getNormalizedBoneNode(g.grip?.bone || 'rightHand');
  // One thing per hand: what the hand held goes back first.
  for (const [n, h] of grabs) if ((stageSet.grabbable(n)?.grip?.bone || 'rightHand') === (g.grip?.bone || 'rightHand')) { h.release(); grabs.delete(n); }
  hands.drop(g.node);  // out of your hand or the air first: the agent takes it from its place
  const held = stageSet.grabInto(g, bone, vrm.meta?.metaVersion === '0');
  if (!held) { report('grab_failed', g.node); return; }
  grabs.set(g.node, held);
  postHeld();
  adventure.took(g.node);
  const c = g.use_clip && (state.animations || []).find((a) => a === g.use_clip || a === `bnb-${g.use_clip}`);
  if (c) playGesture(c, 8);
}
window.__grab = (t) => grab(t);
window.__give = (t = '') => { const r = hands.giveToOwner(t); if (r) postHeld(); return r; };
window.__grabs = () => [...grabs].map(([n, h]) => ({ node: n, bone: h.frame.parent?.name || null, at: h.node.getWorldPosition(new THREE.Vector3()).toArray(), boneAt: h.frame.parent?.getWorldPosition(new THREE.Vector3()).toArray() || null }));

// Worn props (state.worn): a prop put on plays its put_on clip first when this agent has it, one taken off its
// take_off clip (the clip's own placement shows the hand bringing it there or away); on a page just opened, none.
let wornSeen = null;
let capturesLoaded = false;
function wearNow() {
  postHeld();
  if (!capturesLoaded) { capturesLoaded = true; capturesChanged(); }  // the page just (re)opened or the state changed: the server hears what the agent holds now
  const now = [...(state?.worn || [])];
  if (motion?.props) motion.props.worn = now;
  const before = wornSeen;
  wornSeen = now;
  if (!before || !motion) return;
  itemSounds.wornChanged(before, now);
  const has = (c) => c && (state.animations || []).find((a) => a === c || a === `bnb-${c}`);
  const keep = (n) => (state.props || []).find((p) => p.name === n)?.keep_on || {};
  for (const n of now.filter((x) => !before.includes(x))) { const c = has(keep(n).put_on); if (c) playGesture(c); }
  for (const n of before.filter((x) => !now.includes(x))) { const c = has(keep(n).take_off); if (c) playGesture(c); }
}
window.__worn = () => ({ worn: motion?.props?.worn || [], shown: (window.__props?.() || []).filter((x) => x.visible).map((x) => x.name) });
const movesForAnswer = [];
// The answer's voice has begun: the moves that waited for it play now, one after another.
function movesWithAnswer() {
  movesForAnswer.ready = false;
  clearTimeout(movesForAnswer.late);
  if (!movesForAnswer.length) return;
  const list = movesForAnswer.splice(0);
  vrNote('move_with_line', list.map((m) => m.name).join(', '));
  let delay = 0;
  for (const m of list) { setTimeout(() => playGesture(m.name, m.seconds, m.at), delay); delay += Math.max(1500, (m.seconds || 2.5) * 1000); }
}
window.__movesForAnswer = () => movesForAnswer.map((m) => m.name);
// Tests: an ask under way (a stand-in, never sent), and a voice event as if from the call.
window.__askUnderWay = (on) => { asks.running = on ? { text: 'test', key: 'test' } : null; if (!on) movesForAnswer.ready = true; };
window.__voiceEvent = (e) => onVoiceEvent(e);
// Facing a target (#4784 495): the whole body turns, on the ground, toward a thing in the room or to its own left or
// right, and the move plays from there. The clip keeps the hands and the gun as fitted; only where the body stands
// facing changes. A weapon move with no target keeps the facing it has (aim at the barrel, then fire); any other move,
// or at=owner, turns back to the viewer.
const facing = { yaw: 0, raf: 0 };
function yawFor(at) {
  const a = String(at).trim().toLowerCase();
  const dirs = { left: 90, right: -90, 'half left': 45, 'half right': -45, 'half-left': 45, 'half-right': -45, away: 180, downrange: 180 };
  if (a in dirs) return { yaw: dirs[a] * Math.PI / 180, label: a };
  if (/^-?\d+(\.\d+)?$/.test(a)) return { yaw: Math.max(-180, Math.min(180, +a)) * Math.PI / 180, label: `${a} degrees` };
  const t = findThing(at);
  if (!t || !vrm?.scene.parent) return null;
  const c = new THREE.Box3().setFromObject(t.obj).getCenter(new THREE.Vector3());
  const p = vrm.scene.parent.worldToLocal(c), me = vrm.scene.position;
  return { yaw: Math.atan2(p.x - me.x, p.z - me.z), label: t.label };
}
function faceFor(at, name) {
  if (!vrm) return;
  let want = 0;
  if (at && !/^(owner|me|you|viewer|camera|front)$/i.test(String(at).trim())) {
    const y = yawFor(at);
    if (!y) { report('aim', `no ${JSON.stringify(at)} in this room: facing the owner`); vrNote('aim', `no ${at} here`); }
    else { want = y.yaw; vrNote('aim', `${name} toward ${y.label}`); }
  } else if (!at && WEAPON_CLIP.test(name)) return;
  window.__facing = { at: at || null, yaw: +want.toFixed(3) };
  const v = vrm.scene, from = v.rotation.y, d = Math.atan2(Math.sin(want - from), Math.cos(want - from)), t0 = performance.now();
  cancelAnimationFrame(facing.raf);
  if (Math.abs(d) < 0.01) return;
  const step = () => { const k = Math.min(1, (performance.now() - t0) / 350); v.rotation.y = from + d * (1 - (1 - k) ** 3); if (k < 1) facing.raf = requestAnimationFrame(step); };
  step();
}
function playGesture(name, seconds, at) {
  if (refused(name)) return;
  window.__lastGesture = name;
  if (!motion) return;
  faceFor(at, name);
  if (motion.play(name)) return;
  // A pole routine in a room with a pole of its own: danced on the room's (its mark, fitted to this body), not on a
  // second pole the clip brings (#4784 424: two poles in the Velvet Club).
  if (POLE_CLIP.test(name)) {
    const u = roomUses().find((x) => POLE_CLIP.test(x.play || ''));
    if (u) {
      if (roomUse?.mark !== u.mark) useRoom(u.mark);
      if (u.play === name) { vrNote('pole_room', `${name} on the room's pole (${u.mark})`); return; }
      motion.roomPole = true;
    }
  }
  const weapon = WEAPON_CLIP.exec(name);
  const go = weapon && WEAPON_ONCE.test(name) ? playWeaponOnce(name, weapon, 1.5) : motion.playClip(name, seconds);
  go.catch((err) => { report('motion_failed', `${name}: ${err.message}`); addMsg('error', `That motion did not play: ${err.message}`); });
}
// A weapon's one-shot (fire, reload, draw) to its last frame, then its stance's aim from that pose for `then` seconds:
// the gun stays in the hands (a clip fading out to the standing pose left a rifle on its reload track across the face
// while the arms had already dropped). No aim clip: it ends in the standing loop.
async function playWeaponOnce(name, weapon, then) {
  const aim = `${weapon[1]}-aim`;
  let has = false;
  // A holster puts it away: it ends in the standing loop, not drawn again.
  if (!/-holster$/.test(name)) try { await motion.boneClip(aim); has = true; } catch { /* none */ }
  return motion.playClip(name, 0, has ? { hold: true, onEnd: () => motion.playClip(aim, then, { cut: true }) } : {});
}
function fill(sel, items, value, titles = {}) {
  sel.replaceChildren(...items.map((x) => { const o = document.createElement('option'); o.value = x; o.textContent = titles[x] || x; return o; }));
  sel.value = value;
}
function button(label, fn) {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = label; b.addEventListener('click', fn);
  return b;
}
// Two reads in flight (a set added, then the background set to it) may answer out of order: only the newest asked is
// applied, or the older answer put the page back on the room before (sets-e2e "two-seats" waited forever).
let stateAsked = 0;
async function newest(p) { const n = ++stateAsked; const s = await p; if (n !== stateAsked) return; state = s; applyState(); }
async function refresh() { return newest(api('GET', '/api/state')); }
// The room fetched again and rebuilt where you stand (#4784 289): an updated room shows without going to another.
let roomReloads = 0;
async function reloadRoom() {
  setNow.key = '';
  await refresh();
  if (setNow.key === '' && stageSet.doc) showSet(stageSet.doc);  // the state did not move: rebuild what is there
  roomReloads++;
  vrNote('room', 'reloaded');
}
window.__roomReloads = () => roomReloads;
// The agent resets on your ask (#4784 341): you stood up and back where you come in (in VR at the room's doorstep,
// else the camera's own place); the room with everything put away and rebuilt.
async function resetFor(what) {
  if (what === 'owner' || what === 'both') {
    if (ownerSeat) takeSeat(null);
    else if (renderer.xr.isPresenting) vr?.home();
    else { orbited = false; freeControls(); if (stageSet.limits) stageSet.clampControls(controls); placeCamera(); }
    vrNote('reset', 'you: back where you come in');
  }
  if (what === 'room' || what === 'both') {
    hands.putAway(); clearInk();
    await reloadRoom();
    vrNote('reset', 'room: put away and rebuilt');
  }
  resets++;
}
let resets = 0;
window.__resets = () => resets;
async function patch(p) { return newest(api('PATCH', '/api/state', p)); }

$('reload-room').addEventListener('click', () => api('POST', '/api/room/reload').catch((err) => report('room_reload', err.message)));
$('open-settings').addEventListener('click', () => { $('settings').hidden = false; $('pair-box').hidden = true; loadSessions(); loadMeetGuests(); fillMics(); });
$('mic-pick').addEventListener('change', () => { keepMic($('mic-pick').value); if (micTest) { stopMicTest(); startMicTest(); } });
// Settings › Microphone › Test: the chosen mic's level, live, for 20 s; says plainly if the browser gets silence.
let micTest = null;
function stopMicTest() {
  if (!micTest) return;
  clearInterval(micTest.timer); micTest.s.getTracks().forEach((t) => t.stop()); micTest.ctx.close();
  micTest = null; $('mic-test').textContent = 'Test microphone'; $('mic-level').value = 0;
}
async function startMicTest() {
  let s;
  try { s = await openMic(); } catch (err) { $('mic-note').textContent = `The browser refused the microphone: ${err.message}`; return; }
  const ctx = new AudioContext(); await ctx.resume().catch(() => {});
  const an = ctx.createAnalyser(); an.fftSize = 512; ctx.createMediaStreamSource(s).connect(an);
  const buf = new Uint8Array(512), label = s.getAudioTracks()[0]?.label || 'the microphone';
  let peak = 0; const t0 = performance.now();
  micTest = { s, ctx, timer: setInterval(() => {
    an.getByteTimeDomainData(buf); let p = 0; for (const v of buf) p = Math.max(p, Math.abs(v - 128));
    peak = Math.max(peak, p); $('mic-level').value = p;
    $('mic-note').textContent = `${label}: ${peak > 2 ? 'hears you' : 'silence so far, say something'} (loudest ${peak}/128).`;
    if (performance.now() - t0 > 20000) {
      vrNote('mic_test', `"${label.slice(0, 40)}" loudest ${peak}/128, audio ${ctx.state}`);
      if (peak <= 2) $('mic-note').textContent = `${label} gave the browser only silence. In Windows: Settings › Privacy & security › Microphone › "Let desktop apps access your microphone" on; in Sound › Recording › this mic › Properties › Advanced, untick "Allow applications to take exclusive control"; then restart the browser.`;
      stopMicTest();
    }
  }, 80) };
  $('mic-test').textContent = 'Stop test';
  fillMics();
}
$('mic-test').addEventListener('click', () => (micTest ? stopMicTest() : startMicTest()));
$('close-settings').addEventListener('click', stopMicTest);
$('close-settings').addEventListener('click', () => { $('settings').hidden = true; });
$('zoom').addEventListener('input', () => { state.zoom = +$('zoom').value; placeCamera(); });
$('zoom').addEventListener('change', () => patch({ zoom: +$('zoom').value }));
$('background').addEventListener('change', () => patch({ background: $('background').value }));
$('mood').addEventListener('change', () => patch({ mood: $('mood').value }));
$('look').addEventListener('change', () => patch({ look_at_you: $('look').checked }));
$('idle-pick').addEventListener('change', () => patch({ idle: $('idle-pick').value }));
for (const r of ['public', 'assistant']) $(`role-${r}`).addEventListener('change', () => patch({ roles: { [r]: $(`role-${r}`).value } }));
$('voice-pick').addEventListener('change', () => { if ($('voice-pick').value) { speech.errored = false; $('voice-pick').classList.remove('wanted'); patch({ voice: $('voice-pick').value }); } });
$('voice-model').addEventListener('change', () => patch({ voice_model: $('voice-model').value }).catch((e) => addMsg('error', e.message)));
$('speak').addEventListener('change', () => { if (!$('speak').checked) stopSpeech(); patch({ speak_replies: $('speak').checked }); });
// Your own motions: a .vrma, an .fbx, or a .zip with any number of them. A zip is opened here, so the
// server only ever sees the clips themselves and checks each one.
$('upload-clip').addEventListener('change', async () => {
  const files = [...$('upload-clip').files];
  $('upload-clip').value = '';
  const send = async (name, body) => {
    const r = await fetch(`/api/animations?name=${encodeURIComponent(name)}`, { method: 'POST', body });
    const v = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(v.error || `${r.status}`);
    forgetClip(v.animation);
    return v.animation;
  };
  const added = [];
  const note = $('clip-note');
  try {
    for (const f of files) {
      note.textContent = `Adding ${f.name}…`;
      if (/\.zip$/i.test(f.name)) {
        const parts = unzipSync(new Uint8Array(await f.arrayBuffer()), { filter: (x) => /\.(vrma|fbx)$/i.test(x.name) && !/(^|\/)__MACOSX\//.test(x.name) && x.originalSize <= 64 * 1048576 });
        const names = Object.keys(parts);
        if (!names.length) throw new Error(`${f.name} has no .vrma or .fbx in it`);
        for (const n of names) added.push(await send(n.split('/').pop(), parts[n]));
      } else added.push(await send(f.name, f));
    }
    note.textContent = added.length ? `Added: ${added.join(', ')}. Tap one above to play it.` : '';
    window.__clipsAdded = added;
  } catch (err) { note.textContent = err.message; }
});

async function newChat() { await api('DELETE', '/api/chat'); $('log').replaceChildren(); $('settings').hidden = true; }
$('new-chat').addEventListener('click', newChat);
// One tap away in the header; a second tap within 3 s confirms, so a stray tap never wipes the conversation.
let quickArmed = null;
$('quick-new').addEventListener('click', async () => {
  const b = $('quick-new');
  if (!quickArmed) {
    b.textContent = 'Clear?'; b.classList.add('armed');
    quickArmed = setTimeout(() => { quickArmed = null; b.textContent = 'New chat'; b.classList.remove('armed'); }, 3000);
    return;
  }
  clearTimeout(quickArmed); quickArmed = null; b.textContent = 'New chat'; b.classList.remove('armed');
  await newChat();
});
$('logout').addEventListener('click', async () => { await api('POST', '/api/logout'); location.reload(); });
$('logout-all').addEventListener('click', async () => { await api('DELETE', '/api/sessions'); location.reload(); });
$('pw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('POST', '/api/password', { current: $('pw-cur').value, new: $('pw-new').value });
    $('pw-note').textContent = 'Changed. Every other login has ended.';
    $('pw-cur').value = ''; $('pw-new').value = '';
    loadSessions();
  } catch (err) { $('pw-note').textContent = err.message; }
});
$('upload').addEventListener('change', async () => {
  const f = $('upload').files[0];
  if (!f) return;
  $('upload-note').textContent = `Uploading ${f.name}…`;
  try {
    const name = encodeURIComponent(f.name);
    const r = await fetch(`/api/avatars?name=${name}`, { method: 'POST', body: f });
    const v = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(v.error || `${r.status}`);
    await patch({ active: v.avatar.id });
    $('upload-note').textContent = '';
  } catch (err) { $('upload-note').textContent = err.message; }
  $('upload').value = '';
});
// Pairing Lull: the owner's own login asks for Lull's link; the code is drawn here, nothing leaves for a service.
function drawQr(rows, c = $('pair-qr')) {
  const g = c.getContext('2d'), n = rows.length + 8, s = Math.floor(c.width / n);
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000';
  rows.forEach((r, y) => { for (let x = 0; x < r.length; x++) if (r[x] === '1') g.fillRect((x + 4) * s, (y + 4) * s, s, s); });
}
$('pair-lull').addEventListener('click', async () => {
  $('pair-note').textContent = '';
  try {
    const v = await api('POST', '/api/stage-key', { program: 'lull', page: location.origin });
    drawQr(v.qr);
    $('pair-open').href = /Android/i.test(navigator.userAgent) ? v.link : v.link_https;
    $('pair-box').hidden = false;
  } catch (e) { $('pair-note').textContent = e.message; }
});
$('pair-stop').addEventListener('click', async () => {
  try {
    await api('DELETE', '/api/stage-key?program=lull');
    $('pair-box').hidden = true;
    $('pair-open').href = '#';
    $('pair-note').textContent = 'Lull is cut off. Pair again to give it a new code.';
  } catch (e) { $('pair-note').textContent = e.message; }
});

async function loadSessions() {
  const { sessions } = await api('GET', '/api/sessions');
  $('sessions').replaceChildren(...sessions.map((s) => {
    const li = document.createElement('li');
    const what = document.createElement('span');
    what.className = 'what';
    what.textContent = (s.agent.match(/(Firefox|Brave|Edg|Chrome|Safari)/) || [s.agent.slice(0, 30)])[0] + (s.this ? ' (this one)' : '');
    const small = document.createElement('small');
    small.textContent = `${s.ip}, last seen ${new Date(s.last_seen * 1000).toLocaleString()}`;
    what.append(small);
    li.append(what);
    if (!s.this) li.append(button('End', async () => { await api('DELETE', `/api/sessions/${s.id}`); loadSessions(); }));
    return li;
  }));
}

// --- a newer server: load its page --------------------------------------
// A page left open (the phone app keeps one for days) would show the old page forever. When the server
// comes back from a restart (the event stream reconnects) or the page comes to the front, ask its version;
// a new one reloads the page, but never during a call: then it waits for the call to end.
let reloadWhenFree = false;
async function checkVersion() {
  if (RENDER || !status?.version) return;
  try {
    const h = await (await fetch('/api/health', { cache: 'no-store' })).json();
    window.__serverVersion = h.version;
    if (h.version && h.version !== status.version) {
      if (call) reloadWhenFree = true;
      else location.reload();
    }
  } catch { /* the server is away: the next reconnect asks again */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });

// --- what the agent changes, as it happens --------------------------------
function connectEvents() {
  const es = new EventSource('/api/events');
  // On every (re)connect read the state again: a change made before the stream was up, or while it was
  // down (a phone asleep, a server restart), sends no event this page could have heard.
  es.onopen = () => { $('link').className = 'up'; forgetClip(); checkVersion(); refresh().catch(() => {}); };
  es.onerror = () => { $('link').className = 'down'; };
  es.onmessage = (m) => {
    const e = JSON.parse(m.data);
    if (e.type === 'state') refresh();
    if (e.type === 'reload_room') reloadRoom();
    if (e.type === 'reset') resetFor(e.what);
    if (e.type === 'agent_point') agentPointAt(e.at, e.ask);
    if (e.type === 'notice') onNotice(e);
    if (e.type === 'watch' && e.settings) watch.configure(e.settings);
    if (e.type === 'game') game.onState(e.game);
    // The agent pressed Play or End for the owner (avatar_game): only the page the owner is looking at acts on it.
    if (e.type === 'game_cmd' && document.visibilityState === 'visible') {
      const running = game.on || ['starting', 'live', 'ending'].includes(game.view.state);
      if ((e.action === 'play') !== running) gameToggle();
    }
    // A guest added in any tab (the link opens a new one): this tab's meeting brings it in now.
    if (e.type === 'meet_guest') { loadMeetGuests(); if (meeting.on) meeting.addGuest(e).then((n) => { if (n) fillRoomUses(); }); }
    if (e.type === 'clip') forgetClip(e.name); // replaced or removed: the next play fetches it again
    if (e.type === 'expression') {
      moodHold = { name: e.name, until: performance.now() + e.seconds * 1000 };
      applyMood();
      window.__lastExpression = e.name;
    }
    // A move the agent makes while a spoken ask is still being answered waits for that answer's voice, so the move
    // and the line come together (#4784 337: the wave played, then minutes later the words, "either or").
    if (e.type === 'gesture') { if (call?.dc?.readyState === 'open' && asks.running) { movesForAnswer.push(e); if (movesForAnswer.length > 3) movesForAnswer.shift(); clearTimeout(movesForAnswer.late); movesForAnswer.late = setTimeout(movesWithAnswer, 90000); } else playGesture(e.name, e.seconds, e.at); }
    if (e.type === 'grab') grab(e.thing);
    if (e.type === 'give') { const r = hands.giveToOwner(e.thing || ''); vrNote('give', r ? `${r.gave}: ${r.how}` : `nothing like ${e.thing || 'that'} in hand`); window.__lastGive = r; if (r) postHeld(); }
    if (e.type === 'capture') captureFor(e);
    if (e.type === 'captures') { capturesChanged(); }
    if (e.type === 'seat_guest' && !RENDER) {
      const g = meeting.member(e.who) || meeting.members.find((x) => !x.own && x.agent?.toLowerCase() === String(e.who || '').toLowerCase());
      if (!g) report('seat_guest', `${e.who}: not in a meeting here`);
      // A floor (#4784 508) is a place to stand, not a seat: put there as it is.
      else if (stageSet.doc?.marks.find((x) => x.id === e.mark)?.floor) meeting.putOn(g, e.mark).then((ok) => report('seat_guest', `${g.name}: ${ok ? 'on' : 'not on'} ${e.mark}`));
      else seatMember(g, e.mark || 'any').then((r) => report('seat_guest', `${g.name}: ${r}`));
    }
    if (e.type === 'seat_owner' && !RENDER) {
      // The agent seats the owner (#4784 299): his own sit-at; never the seat the agent's body is on.
      const m = e.mark === 'none' ? null : e.mark;
      if (m && roomUse?.mark === m) report('seat_owner', `${m}: the agent is sitting there`);
      else if (m && !stageSet.spotOf(m)) report('seat_owner', `${m}: not in this room`);
      else { takeSeat(m); vrNote('seat', m ? `you: ${m}` : 'you: standing'); }
    }
    if (e.type === 'use' && !RENDER) { if (!useRoom(e.mark)) report('room_use', `${e.mark}: not here, or its clip is missing`); }
  };
}

// --- chat ----------------------------------------------------------------
function addMsg(role, text) {
  if (chatOff()) $('chat-show').classList.add('new');
  // In the headset and not in a call (a call speaks it): the agent's message is on your watch too (#4784 405).
  if (role === 'agent' && text && renderer.xr.isPresenting && call?.dc?.readyState !== 'open') api('POST', '/api/notices', { kind: 'message', text: String(text), from: status?.agent || 'agent' }).catch(() => {});
  const d = document.createElement('div');
  d.className = `msg ${role}`;
  d.textContent = text;
  $('log').append(d);
  $('log').scrollTop = $('log').scrollHeight;
  return d;
}

// The chat can be put away for voice only: Hide, or a swipe to the right on it; the Chat pill brings it back.
function chatOff() { return $('app').classList.contains('chat-off'); }
function setChat(on) {
  $('app').classList.toggle('chat-off', !on);
  $('chat-show').hidden = on;
  if (on) { $('chat-show').classList.remove('new'); $('log').scrollTop = $('log').scrollHeight; }
  try { localStorage.setItem('avatarx.chat', on ? 'on' : 'off'); } catch { /* private window: not remembered */ }
}
$('chat-hide').addEventListener('click', () => setChat(false));
$('chat-show').addEventListener('click', () => setChat(true));
{
  let from = null;
  $('chat').addEventListener('touchstart', (e) => { from = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; }, { passive: true });
  $('chat').addEventListener('touchend', (e) => {
    const t = e.changedTouches[0];
    if (!from || !t) return;
    const dx = t.clientX - from.x, dy = t.clientY - from.y;
    from = null;
    if (dx > 70 && Math.abs(dy) < dx * 0.6) setChat(false);
  }, { passive: true });
  try { if (localStorage.getItem('avatarx.chat') === 'off') setChat(false); } catch { /* no storage: chat shows */ }
}
window.__chat = () => ({ shown: !chatOff(), pill: !$('chat-show').hidden, unread: $('chat-show').classList.contains('new') });

$('text').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('say').requestSubmit(); }
});
$('text').addEventListener('input', () => { const t = $('text'); t.style.height = 'auto'; t.style.height = `${t.scrollHeight + 2}px`; });

$('say').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('text').value.trim();
  if (!text) return;
  $('text').value = ''; $('text').style.height = 'auto';
  addMsg('user', text);
  const said = takePointing() + text;
  if (meeting.on) { meeting.owner(said, { gaze: meeting.gazeNow() }); return; }
  stopSpeech();
  speech.buffer = '';
  thinking = true;
  $('send').disabled = true;
  $('busy').hidden = false; $('busy').textContent = `${status.agent} is thinking…`;
  let bubble = null;
  try {
    const r = await fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: said }) });
    if (!r.ok) {
      const v = await r.json().catch(() => ({}));
      if (r.status === 401) showGate();
      throw new Error(v.error || `${r.status}`);
    }
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = ''; let event = ''; let failed = null;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trimEnd();
        buf = buf.slice(i + 1);
        if (line.startsWith('event: ')) { event = line.slice(7); continue; }
        if (line === '') { event = ''; continue; }
        if (!line.startsWith('data: ')) continue;
        const d = line.slice(6);
        if (d === '[DONE]') continue;
        let v; try { v = JSON.parse(d); } catch { continue; }
        if (event === 'hermes.tool.progress') {
          $('busy').textContent = `${status.agent}: ${v.label || v.tool || v.name || 'working'}…`;
          continue;
        }
        const c = v.choices?.[0];
        if (v.error) failed = v.error.message || 'the agent failed';
        if (c?.finish_reason === 'error' || c?.finish_reason === 'cancelled') failed = failed || `the turn ended: ${c.finish_reason}`;
        const piece = c?.delta?.content;
        if (piece) {
          if (!bubble) { bubble = addMsg('assistant', ''); thinking = false; }
          bubble.textContent += piece;
          speakPiece(piece);
          $('log').scrollTop = $('log').scrollHeight;
          textMouthUntil = performance.now() + 500;
        }
      }
    }
    speakFlush();
    if (failed) throw new Error(failed);
    if (!bubble) throw new Error(`${status.agent} sent no answer`);
    // In a voice call the page's own speech is off (one voice at a time), so a reply that came by the chat (a photo
    // shown, a capture looked at, anything typed) is said by the call's voice too (#4784 350: written, never spoken).
    if (call?.dc?.readyState === 'open' && bubble.textContent.trim()) {
      movesForAnswer.ready = true;
      voiceSay(call, { type: 'message', role: 'system', content: [{ type: 'input_text', text: `Your own answer (written in the chat) to "${text}": ${bubble.textContent.trim()}` }] },
        { type: 'response.create', response: { instructions: 'Say that answer to them now, out loud, as yourself in the first person and in your own natural speech, keeping every fact; never read out links, ids or file paths.' } }, { answer: true });
      vrNote('chat_spoken', `${bubble.textContent.trim().length} chars said by the voice`);
    }
  } catch (err) {
    addMsg('error', err.message);
  } finally {
    thinking = false;
    $('send').disabled = false;
    $('busy').hidden = true;
    $('text').focus();
  }
});

// --- talk ----------------------------------------------------------------
// A forgotten call keeps costing money: five quiet minutes end it. (window.__voiceIdleMs: tests.)
const VOICE_IDLE_MS = 5 * 60 * 1000;
let lastVoice = 0;
setInterval(() => {
  if (call && game.on && game.view?.state === 'live') lastVoice = performance.now();  // a round is not quiet: the callouts stay on
  if (call && performance.now() - lastVoice > (window.__voiceIdleMs || VOICE_IDLE_MS)) stopTalk('Talk ended after five quiet minutes.');
}, 1000);

let call = null;
let analyser = null;
let levels = null;

function levelOf(an, buf) {
  an.getByteTimeDomainData(buf);
  let sum = 0;
  for (const x of buf) { const d = (x - 128) / 128; sum += d * d; }
  return Math.min(1, Math.sqrt(sum / buf.length) * 5);
}
// A video's spoken line drives the mouth frame by frame (renderMain): the page is muted there.
let renderLevel = null;
function voiceLevel() {
  if (renderLevel !== null) return renderLevel;
  let l = 0;
  if (analyser) l = Math.max(l, levelOf(analyser, levels));
  if (meeting.voice) l = Math.max(l, meeting.selfLevel());
  if (speech.analyser && !$('speech').paused) l = Math.max(l, levelOf(speech.analyser, speech.levels));
  return l;
}

// --- typed replies, spoken -------------------------------------------------
// Sentence by sentence as the text arrives, so speech starts well before the reply ends.
const speech = { buffer: '', queue: [], playing: false, ctx: null, analyser: null, levels: null, ticket: 0, errored: false };
function speakable() {
  if (!(status?.voice && state?.speak_replies && !call)) return false;
  if (!state.voice) {
    if (!speech.errored) { speech.errored = true; addMsg('error', 'This avatar has no voice yet: pick one at the top of Settings (opened for you).'); askVoice(); }
    return false;
  }
  return true;
}
function speakPiece(piece) {
  if (!speakable()) return;
  speech.buffer += piece;
  for (;;) {
    const m = speech.buffer.match(/^[\s\S]{30,}?[.!?\n]+(\s|$)/);
    if (!m) break;
    enqueue(m[0]);
    speech.buffer = speech.buffer.slice(m[0].length);
  }
}
function speakFlush() {
  if (speech.buffer.trim() && speakable()) enqueue(speech.buffer);
  speech.buffer = '';
}
function enqueue(text) {
  const clean = text.replace(/[*_`#>]/g, '').replace(/https?:\/\/\S+/g, 'a link').trim();
  if (!clean) return;
  const ticket = speech.ticket;
  speech.queue.push(fetch('/api/tts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: clean }) })
    .then(async (r) => {
      if (!r.ok) { const v = await r.json().catch(() => ({})); throw new Error(v.error || `${r.status}`); }
      return r.blob();
    }).then((blob) => ({ blob, ticket })));
  playNext();
}
async function playNext() {
  if (speech.playing || !speech.queue.length) return;
  speech.playing = true;
  const el = $('speech');
  try {
    const { blob, ticket } = await speech.queue.shift();
    if (ticket === speech.ticket) {
      if (!speech.ctx) {
        speech.ctx = new AudioContext();
        speech.analyser = speech.ctx.createAnalyser();
        speech.analyser.fftSize = 512;
        speech.levels = new Uint8Array(speech.analyser.fftSize);
        speech.ctx.createMediaElementSource(el).connect(speech.analyser);
        speech.analyser.connect(speech.ctx.destination);
      }
      await speech.ctx.resume();
      const url = URL.createObjectURL(blob);
      el.src = url;
      await el.play();
      window.__spoke = (window.__spoke || 0) + 1;
      await new Promise((done) => { el.onended = done; el.onerror = done; el.onpause = done; });
      URL.revokeObjectURL(url);
    }
  } catch (err) {
    if (!speech.errored) { speech.errored = true; report('speech_failed', err.message); addMsg('error', `Could not speak the reply: ${err.message}`); }
  }
  speech.playing = false;
  playNext();
}
function stopSpeech() {
  speech.ticket++;
  speech.queue = [];
  speech.buffer = '';
  $('speech').pause();
}

// One start at a time: a headset trigger can fire twice, and a second press while connecting used to close the
// half-made call under the first ("signalingState is 'closed'", 2026-12-03) or open two calls at once.
let talkStarting = false;
async function startTalk() {
  if (talkStarting || call) return;
  talkStarting = true;
  try { await startTalkOnce(); } finally { talkStarting = false; }
}
async function startTalkOnce() {
  stopSpeech();
  const b = $('talk');
  b.disabled = true; b.textContent = 'Connecting…';
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('this browser only gives a page the microphone on https or localhost');
    const mic = await openMic();
    const { value, model, instructions } = await api('POST', '/api/voice/session');
    const pc = new RTCPeerConnection();
    call = { pc, mic, dc: null, ctx: null, base: instructions || '', combat: false };
    mic.getTracks().forEach((t) => pc.addTrack(t, mic));
    pc.ontrack = (ev) => {
      $('voice').srcObject = ev.streams[0];
      const ctx = new AudioContext();
      call.ctx = ctx;
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      ctx.createMediaStreamSource(ev.streams[0]).connect(an);
      analyser = an; levels = new Uint8Array(an.fftSize);
    };
    pc.onconnectionstatechange = () => { if (['failed', 'closed'].includes(pc.connectionState)) stopTalk(pc.connectionState === 'failed' ? 'The voice connection failed.' : null); };
    const dc = pc.createDataChannel('oai-events');
    call.dc = dc;
    dc.onmessage = (m) => onVoiceEvent(JSON.parse(m.data));
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const r = await fetch(`https://api.openai.com/v1/realtime/calls?model=${encodeURIComponent(model)}`, {
      method: 'POST', body: offer.sdp, headers: { Authorization: `Bearer ${value}`, 'Content-Type': 'application/sdp' },
    });
    if (!r.ok) throw new Error(`the voice service answered ${r.status}`);
    const sdp = await r.text();
    if (call?.pc !== pc) return;  // stopped while it connected: nothing to say
    await pc.setRemoteDescription({ type: 'answer', sdp });
    lastVoice = performance.now();
    b.textContent = 'Stop'; b.classList.add('on'); b.disabled = false;
    window.__voice = { up: true, events: [] };
    combatWatch(call);
    setMute(false); $('mute').hidden = false;
    talkHealth(call);
    findLiveMic(call);
  } catch (err) {
    report('talk_failed', err.name === 'NotAllowedError' ? 'microphone refused' : err.message);
    if (/no voice yet/.test(err.message || '')) askVoice();
    stopTalk(err.name === 'NotAllowedError' ? 'The browser refused the microphone.' : err.message);
  }
}

function stopTalk(note) {
  if (call) {
    try { call.health?.(); } catch { /* best effort */ }
    call.mic.getTracks().forEach((t) => t.stop());
    call.pc.close();
    call.ctx?.close();
    call = null;
  }
  analyser = null;
  $('voice').srcObject = null;
  const b = $('talk');
  b.disabled = false; b.textContent = 'Talk'; b.classList.remove('on');
  $('mute').hidden = true; setMute(false);
  if (reloadWhenFree) { location.reload(); return; }
  if (note) addMsg('error', note);
}

$('talk').addEventListener('click', () => {
  if (meeting.on) return meetVoice();
  return call ? stopTalk() : startTalk();
});

// Mute: the call stays up and the agent can still speak; the microphone sends nothing until unmuted.
function setMute(on) {
  if (call) { call.muted = on; call.mic.getAudioTracks().forEach((t) => { t.enabled = !on; }); }
  const m = $('mute');
  m.textContent = on ? 'Unmute' : 'Mute'; m.classList.toggle('on', on); m.setAttribute('aria-pressed', String(on));
  if (window.__voice) { window.__voice.muted = on; window.__voice.micOn = !!call && call.mic.getAudioTracks().every((t) => t.enabled); }
}
$('mute').addEventListener('click', () => { if (call) setMute(!call.muted); });

let voiceBubble = null;
// A microphone that gives only silence for 6 s while the call is up: try the others in turn and keep the first that
// hears anything, swapped into the call without starting again. Stops once one is heard.
async function findLiveMic(c) {
  await new Promise((r) => setTimeout(r, 6000));
  if (call !== c || c.heard) return;
  const cur = c.mic.getAudioTracks()[0];
  if (await loudest(c.mic, 1500) > 2 || call !== c || c.heard) return;
  // Every other microphone at once, while the owner is asked to speak: the first that hears them wins. One at a time,
  // each for a moment, missed a person who happened to be quiet just then (2026-12-03).
  const others = (await mics()).filter((d) => d.deviceId !== cur?.getSettings?.().deviceId);
  const open = [];
  for (const d of others) { try { open.push({ d, s: await openMic(d.deviceId), peak: 0 }); } catch { /* busy or gone */ } }
  if (!open.length) { vrNote('mic_silent', `"${(cur?.label || '?').slice(0, 40)}" gives silence and there is no other microphone`); addMsg('error', `Your microphone "${cur?.label || 'default'}" gives only silence, and there is no other. Check it is on and not muted, then press Talk again.`); return; }
  addMsg('note', `Your microphone "${cur?.label || 'default'}" gives only silence. Say something: finding the one you speak into…`);
  const ctx = new AudioContext();
  const meters = open.map((o) => { const an = ctx.createAnalyser(); an.fftSize = 512; ctx.createMediaStreamSource(o.s).connect(an); return { o, an, buf: new Uint8Array(512) }; });
  let win = null;
  const t0 = performance.now();
  while (!win && call === c && !c.heard && performance.now() - t0 < 30000) {
    await new Promise((r) => setTimeout(r, 100));
    for (const m of meters) { m.an.getByteTimeDomainData(m.buf); for (const v of m.buf) m.o.peak = Math.max(m.o.peak, Math.abs(v - 128)); }
    win = open.filter((o) => o.peak > 8).sort((a, b) => b.peak - a.peak)[0] || null;
  }
  ctx.close();
  const seen = open.map((o) => `"${o.d.label.slice(0, 30)}" ${o.peak}`).join(', ');
  for (const o of open) if (o !== win) o.s.getTracks().forEach((t) => t.stop());
  if (win && call === c) {
    const sender = c.pc.getSenders().find((x) => x.track?.kind === 'audio');
    await sender?.replaceTrack(win.s.getAudioTracks()[0]);
    c.mic.getTracks().forEach((t) => t.stop());
    c.mic = win.s;
    keepMic(win.d.deviceId);
    vrNote('mic_switched', `"${(cur?.label || '?').slice(0, 30)}" silent: now "${win.d.label.slice(0, 30)}" (${seen})`.slice(0, 200));
    addMsg('note', `Now listening on "${win.d.label}" (kept for next time; Settings › Microphone to change). Go ahead.`);
    fillMics();
    return;
  }
  if (win) win.s.getTracks().forEach((t) => t.stop());
  if (call !== c || c.heard) return;
  vrNote('mic_silent', `none heard in 30 s: "${(cur?.label || '?').slice(0, 30)}" 0, ${seen}`.slice(0, 200));
  addMsg('error', 'No microphone on this computer heard you. Check the one you speak into is on and not muted (Windows sound settings), then press Talk again.');
}

// What a call actually did, to the server's log (no words): the mic it got and whether it heard any sound, the
// service's events by kind, and whether the reply played. "It never heard me" (2026-12-03) left nothing to go on.
function talkHealth(c) {
  const firstTrack = c.mic.getAudioTracks()[0];
  let peak = 0, ctx = null, timer = null;
  try {
    ctx = new AudioContext();
    const an = ctx.createAnalyser(); an.fftSize = 512;
    let src = ctx.createMediaStreamSource(c.mic), on = c.mic;
    src.connect(an);
    const buf = new Uint8Array(an.fftSize);
    timer = setInterval(() => {
      if (c.mic !== on) { src.disconnect(); on = c.mic; src = ctx.createMediaStreamSource(on); src.connect(an); peak = 0; }  // the mic was swapped
      an.getByteTimeDomainData(buf); for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
    }, 100);
  } catch { /* no level then */ }
  const kinds = {};
  c.kinds = kinds;
  const send = (when) => {
    const track = c.mic.getAudioTracks()[0];
    // The counts that say how a call went: turns heard, replies begun, finished and cut off, words transcribed.
    const k = (n) => kinds[n] || 0;
    const ev = `heard ${k('input_audio_buffer.speech_started')}, transcribed ${k('conversation.item.input_audio_transcription.completed')}, replies ${k('response.created')}, cut ${c.cut || 0}, trimmed ${c.trimmed || 0}, folded ${c.folded || 0}, held ${c.held || 0}, waiting ${c.afterReply?.length || 0}, tools ${k('response.function_call_arguments.done')}`;
    vrNote('talk_health', `${when}: mic${c.mic.getAudioTracks()[0] !== firstTrack ? ' (switched)' : ''} "${(track?.label || '?').slice(0, 40)}" ${track?.readyState}${track?.muted ? ' muted' : ''}${track?.enabled === false ? ' off' : ''}, peak ${peak}/128, ${ctx?.state || 'no ctx'}, channel ${c.dc?.readyState}, reply audio ${$('voice').paused ? 'paused' : 'playing'}, events ${ev || 'none'}`);
  };
  setTimeout(() => { if (call === c) send('20 s'); }, 20000);
  c.health = () => { clearInterval(timer); ctx?.close(); send('end'); };
}
// The voice keeps the recent turns only: every reply re-reads the whole conversation (its audio too), so a 40-minute
// talk cost more with each reply (2026-12-04: 540 replies over 2 h 15 min). The agent keeps the full memory.
const KEEP_ITEMS = Number(localStorage.getItem('avatarx.keepItems')) || 24;  // the setting is for tests
function trimVoice(c, e) {
  const it = e.item;
  if (!c || !it?.id || !/^conversation\.item\.(added|created)$/.test(e.type)) return;
  (c.items ||= []).push(it.id);
  while (c.items.length > KEEP_ITEMS) {
    const old = c.items.shift();
    if (c.dc?.readyState === 'open') c.dc.send(JSON.stringify({ type: 'conversation.item.delete', item_id: old }));
    c.trimmed = (c.trimmed || 0) + 1;
  }
}
async function onVoiceEvent(e) {
  window.__voice?.events.push(e.type);
  trimVoice(call, e);
  if (call?.kinds) call.kinds[e.type] = (call.kinds[e.type] || 0) + 1;
  if (call && e.type === 'input_audio_buffer.speech_started') call.heard = true;
  if (/speech_started|speech_stopped|response\.(created|done)|output_audio/.test(e.type)) lastVoice = performance.now();
  if (e.type === 'conversation.item.input_audio_transcription.completed' && e.transcript?.trim()) addMsg('you-said user', e.transcript.trim());
  if (e.type === 'response.output_audio_transcript.delta') {
    if (!voiceBubble) voiceBubble = addMsg('assistant', '');
    voiceBubble.textContent += e.delta;
    $('log').scrollTop = $('log').scrollHeight;
  }
  if (e.type === 'response.output_audio_transcript.done') voiceBubble = null;
  // A reply under way: a tool's answer waits for it to end (the owner may speak again while the agent thinks, and the
  // service starts that reply itself), instead of asking for a second one ("conversation_already_has_active_response").
  if (call && e.type === 'response.created') call.replying = true;
  if (call && e.type === 'response.created' && movesForAnswer.ready) movesWithAnswer();
  // The owner speaking: what the agent has to say waits until they stop (it talked over them as answers came in).
  if (call && e.type === 'input_audio_buffer.speech_started') call.hearing = true;
  if (call && e.type === 'input_audio_buffer.speech_stopped') { call.hearing = false; setTimeout(() => flushSay(call), 700); }
  if (call && e.type === 'response.done' && e.response?.status === 'cancelled') call.cut = (call.cut || 0) + 1;
  if (call && e.type === 'response.done') { call.replying = false; flushSay(call); }
  // Already answering (the owner spoke again as a reply began): the new turn waits for it; nothing failed.
  if (e.type === 'error' && e.error?.code === 'conversation_already_has_active_response') return;
  // An item already gone (trimmed twice, or never kept) is not a failure worth showing.
  if (e.type === 'error' && (e.error?.param === 'item_id' || /item.*(not found|does not exist)/i.test(e.error?.message || ''))) { if (call) call.trimMiss = (call.trimMiss || 0) + 1; return; }
  if (e.type === 'error') { report('voice_error', e.error?.code || e.error?.type || 'error'); addMsg('error', e.error?.message || 'voice error'); }
  // A room is the page's own to change: at once, never queued behind the agent's turn (#4784 206).
  if (e.type === 'response.function_call_arguments.done' && e.name === 'go_to_room') {
    let room = '';
    try { room = JSON.parse(e.arguments || '{}').room || ''; } catch { /* no room */ }
    const out = goToRoom(room);
    if (call?.dc?.readyState === 'open') voiceSay(call, { type: 'function_call_output', call_id: e.call_id, output: out }, { type: 'response.create', response: { instructions: 'In a few words, say where you are now.' } });
    return;
  }
  if (e.type === 'response.function_call_arguments.done' && e.name === 'ask_agent') {
    lastVoice = performance.now();
    let text = '';
    try { text = JSON.parse(e.arguments || '{}').text || ''; } catch { /* empty ask */ }
    askAgent(call, e.call_id, takePointing() + text);
  }
}

// The voice never waits on the agent. A turn of the agent's took 30 s to 2 min on a tour (2026-12-03): the voice
// held the call open, asked again, and the owner repeated himself while up to three runs piled onto one session.
// Now ask_agent is answered at once, the asks go to the agent one at a time in order, a repeat of one still under
// way is not sent again, and each answer is spoken as it arrives.
const asks = { queue: [], running: null };
const QUICK_MS = 12000;  // a "still on it" only for an answer that takes a while (fewer replies, 2026-12-04)
window.__asks = () => ({ running: asks.running?.text || null, queued: asks.queue.map((q) => q.text) });
const askKey = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
// Something for the voice to say: now if it is quiet, else after its own reply ends and the owner has stopped
// speaking. after: the response to ask for, or null (the item is added; the voice speaks on the next reply).
// tag: { job } marks a "still on it" filler of that ask, { answer: true } an agent's answer (both may be folded).
// Text for the voice: no pictures as text (a data: URL or a long base64 run) and at most 20k characters. The agent's
// answer once carried its selfie, and the call's data channel refused the message as too large (2026-12-06).
function voiceText(t) {
  if (typeof t !== 'string') return t;
  t = t.replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, '[a picture]').replace(/[A-Za-z0-9+/=]{400,}/g, '[data]');
  return t.length > 20000 ? `${t.slice(0, 20000)} [cut]` : t;
}
// Combat mode (the owner, 2026-12-11: in the game the voice "dribbled on" about requests it could not check): while a
// round is live the voice speaks in short callouts and leaves the game to the page (the agent's gun fires by itself);
// when it ends the voice is itself again. Sent as session.update with the whole instructions.
const COMBAT = ' A round of Scrapyard Holdout is on NOW: combat mode. You fight beside your owner; your gun fires at the '
  + 'bots by itself, so there is nothing to ask for, start or check. Speak only quick battle callouts of a few words '
  + "(\"Contact, center lane!\", \"Reloading!\", \"Got one!\", \"Watch the left!\", \"Nice shot!\"), or answer them in one short "
  + 'sentence. Never talk about requests, tools, status, checking or waiting. Do not call ask_agent during the round '
  + 'unless they ask for something outside the game or to end it.';
function combatWatch(c) {
  const t = setInterval(() => {
    if (call !== c) { clearInterval(t); return; }
    const on = !!game.on && ['live', 'ending'].includes(game.view?.state);  // off once the result is in (its score is said)
    if (on === c.combat || !c.base || c.dc?.readyState !== 'open') return;
    c.combat = on;
    try { c.dc.send(JSON.stringify({ type: 'session.update', session: { type: 'realtime', instructions: on ? c.base + COMBAT : c.base } })); } catch (e) { report('voice_send', e.message); return; }
    vrNote('talk_combat', on ? 'combat mode: short callouts' : 'the round is over: talk as before');
    // The round's end in a line: the voice says the score, once.
    if (!on) { const r = game.view?.result; if (r) voiceSay(c, { type: 'message', role: 'system', content: [{ type: 'input_text', text: `The round is over: score ${r.score ?? 0}, ${r.kills ?? 0} kills, ${r.waves_cleared ?? 0} waves cleared${r.won ? ', the yard held' : ''}. Say it in one short line.` }] }, { type: 'response.create' }); }
  }, 1000);
}
window.__combat = () => ({ on: !!call?.combat, has: !!call?.base });
// Tests: a stand-in voice call whose data channel keeps what the page sends it.
window.__combatProbe = () => { const sent = []; const c = { base: 'BASE.', combat: false, dc: { readyState: 'open', send: (m) => sent.push(JSON.parse(m)) } }; call = c; lastVoice = performance.now(); combatWatch(c); window.__combatSent = sent; return true; };
function voiceSay(c, item, after, tag = {}) {
  if (Array.isArray(item?.content)) item = { ...item, content: item.content.map((x) => (x?.text ? { ...x, text: voiceText(x.text) } : x)) };
  if (typeof item?.output === 'string') item = { ...item, output: voiceText(item.output) };
  const send = (o) => { if (call === c && c.dc?.readyState === 'open') { try { c.dc.send(JSON.stringify(o)); } catch (e) { report('voice_send', e.message); } } };
  const go = () => { send({ type: 'conversation.item.create', item }); if (after) send(after); };
  const kind = tag.point ? 'point' : tag.spotNote ? 'spotNote' : null;
  if (kind && c.afterReply?.length) { const n = c.afterReply.length; c.afterReply = c.afterReply.filter((x) => !x.tag[kind]); if (c.afterReply.length < n) { c.folded = (c.folded || 0) + n - c.afterReply.length; vrNote('talk_folded', 'an older point still waiting, replaced by the newer one'); } }
  if (c.replying || c.hearing || c.afterReply?.length) { (c.afterReply ||= []).push({ go, item, after, speaks: !!after, tag, send }); flushSay(c); } else { go(); if (after) c.replying = true; }
}
// The answers that waited come out as ONE reply (#4784 203: a busy spell held five, then all five played in a row).
function flushSay(c) {
  while (c && !c.replying && !c.hearing && c.afterReply?.length) {
    const x = c.afterReply.shift();
    if (x.tag.answer) {
      const more = [];
      while (c.afterReply[0]?.tag.answer) more.push(c.afterReply.shift());
      if (more.length) {
        for (const y of [x, ...more]) y.send({ type: 'conversation.item.create', item: y.item });
        x.send({ type: 'response.create', response: { instructions: `${more.length + 1} answers from ${status.agent} came in together. Tell them all now in one reply, in the order they came, briefly, keeping every fact.` } });
        vrNote('talk_folded', `${more.length + 1} answers that waited, spoken as one reply`);
        c.folded = (c.folded || 0) + more.length;
        c.replying = true;
        break;
      }
    }
    x.go();
    if (x.speaks) { c.replying = true; break; }  // set now: response.created comes a moment later
  }
}
// The answer is in: a "still on it" for that ask that has not been said yet is dropped.
function dropFiller(c, job) {
  if (!c?.afterReply?.length) return;
  const n = c.afterReply.length;
  c.afterReply = c.afterReply.filter((x) => x.tag.job !== job);
  if (c.afterReply.length < n) { c.held = (c.held || 0) + (n - c.afterReply.length); vrNote('talk_held', `dropped ${n - c.afterReply.length} "still on it" (the answer came)`); }
}
// Tests: the queue against a stand-in call (never a real one).
window.__voiceQueue = (c) => { if (!call) call = c; return call === c ? { voiceSay, flushSay, dropFiller, end: () => { if (call === c) call = null; } } : null; };
window.__queued = () => (call?.afterReply || []).map((x) => [JSON.stringify(x.tag), (x.item?.content?.[0]?.text || "").slice(0, 60)]);
window.__pointWaits = () => (call?.afterReply || []).filter((x) => x.tag.point).length;
window.__voiceWaits = () => ({ replying: !!call?.replying, hearing: !!call?.hearing, waiting: call?.afterReply?.length || 0 });
function askAgent(c, callId, text) {
  const name = status.agent;
  const key = askKey(text);
  const dup = key && [asks.running, ...asks.queue].some((q) => q && q.key === key);
  const ahead = (asks.running ? 1 : 0) + asks.queue.length;
  const output = dup
    ? `Already asked ${name} that; it is still working on it. Do not ask again: the answer comes by itself.`
    : `Sent to ${name}${ahead ? `, after ${ahead} earlier request${ahead > 1 ? 's' : ''}` : ''}. Its answer comes by itself when it is done. Say in a few words that you are on it and keep talking with them meanwhile; never ask again for the same thing and never guess the answer.`;
  if (dup || !key) { if (c?.dc?.readyState === 'open') voiceSay(c, { type: 'function_call_output', call_id: callId, output }, { type: 'response.create' }); return; }
  // The tool's answer goes in at once, but the voice says "on it" only if the agent takes longer than QUICK: a quick
  // answer is then the one reply (two replies per ask was most of a tour's 335 replies to 179 turns).
  const job = { text, key, c, filler: null };
  if (c?.dc?.readyState === 'open') {
    voiceSay(c, { type: 'function_call_output', call_id: callId, output }, null);
    job.filler = setTimeout(() => { job.filler = null; if (asks.running === job || asks.queue.includes(job)) voiceSay(c, { type: 'message', role: 'system', content: [{ type: 'input_text', text: 'The agent is still working on it.' }] }, { type: 'response.create', response: { instructions: 'In a few words, say you are on it; do not guess the answer.' } }, { job }); }, QUICK_MS);
  }
  asks.queue.push(job);
  pumpAsks();
}
async function pumpAsks() {
  if (asks.running || !asks.queue.length) return;
  const job = asks.running = asks.queue.shift();
  thinking = true;
  $('busy').hidden = false; $('busy').textContent = `${status.agent} is working on it…${asks.queue.length ? ` (${asks.queue.length} more waiting)` : ''}`;
  let answer, failed = false;
  try { answer = (await api('POST', '/api/ask', { text: job.text })).text; } catch (err) { answer = err.message; failed = true; }
  asks.running = null;
  if (job.filler) { clearTimeout(job.filler); job.filler = null; }
  thinking = !!asks.queue.length;
  $('busy').hidden = !asks.queue.length;
  lastVoice = performance.now();
  const c = call;
  if (c?.dc?.readyState === 'open') {
    dropFiller(c, job);
    movesForAnswer.ready = true;  // its reply starting plays the moves made while it was worked on
    const said = failed ? `Your memory and tools could not be reached for "${job.text}": ${answer}` : `Your own answer (from your memory and tools) to "${job.text}": ${answer}`;
    voiceSay(c, { type: 'message', role: 'system', content: [{ type: 'input_text', text: said }] },
      { type: 'response.create', response: { instructions: `Tell them now, as yourself in the first person and in your own natural speech, keeping every fact, what you found for "${job.text}". Never speak of yourself by name or in the third person. If it failed, say so plainly.` } }, { answer: true });
  } else { movesWithAnswer(); addMsg(failed ? 'error' : 'assistant', answer); }  // the talk ended meanwhile: the answer stays in the chat
  pumpAsks();
}

// --- start ---------------------------------------------------------------
// A render through a held prop's own camera (the BnB camera phone's front_lens or rear_lens, #4784 280): the glTF
// camera node in the prop the body holds now, with its own field of view; the page's camera until it is in hand.
let lensWanted = '';
function lensCam() {
  if (!lensWanted) return null;
  for (const h of motion.props.held.values()) {
    if (!h.obj || !h.frame?.visible) continue;
    let cam = null;
    h.obj.traverse((o) => { if (!cam && o.isCamera && (o.name === lensWanted || o.parent?.name === lensWanted)) cam = o; });
    if (!cam) continue;
    if (!cam.userData.ready) {
      cam.aspect = camera.aspect; cam.near = Math.min(cam.near || 0.05, 0.05); cam.updateProjectionMatrix();
      cam.layers.mask = camera.layers.mask; cam.layers.enable(CAMERA_ONLY); if (!renderJob?.detail) cam.layers.disable(OWNER_ONLY);
      cam.userData.ready = true;
    }
    // As far as the room's own view sees (the phone's lens ends at 100 m; the Titanic's sky dome is 140 m off and
    // a selfie's sky came out black, #4784 421).
    if (cam.far < viewFar()) { cam.far = viewFar(); cam.updateProjectionMatrix(); }
    return cam;
  }
  return null;
}
window.__lens = () => ({ wanted: lensWanted, found: !!lensCam() });

const WEAPON_CLIP = /^(weapon-.+-(?:standing|crouching|prone|walking-aim))-[\w-]+$/;
const WEAPON_ONCE = /^weapon-.*-(fire|auto|reload|draw|holster|fire_start|fire_end|strike[\w-]*|slash[\w-]*|block)$/;

// A video's whole sound, mixed here: its spoken line from the move's start (0.3 s in) and every item sound at its time,
// through a limiter so a shot over the voice never clips; sent as a WAV the server lays under the video.
async function sendSoundtrack(job, seconds, heard) {
  const rate = 48000;
  const ctx = new OfflineAudioContext(2, Math.max(1, Math.ceil(seconds * rate)), rate);
  const limit = ctx.createDynamicsCompressor();
  limit.threshold.value = -6; limit.knee.value = 0; limit.ratio.value = 20; limit.attack.value = 0.002; limit.release.value = 0.12;
  limit.connect(ctx.destination);
  const at = (buf, t, gain) => {
    const src = ctx.createBufferSource(); src.buffer = buf;
    const g = ctx.createGain(); g.gain.value = gain;
    src.connect(g).connect(limit); src.start(Math.max(0, t));
  };
  if (job.audio) at(await ctx.decodeAudioData(await (await fetch(`/api/render/${RENDER}/audio`)).arrayBuffer()), 0.3, 1);
  const bufs = new Map();
  for (const h of heard) {
    const key = `${h.prop}/${h.ogg}`;
    if (!bufs.has(key)) {
      bufs.set(key, fetch(`/api/props/${encodeURIComponent(h.prop)}/sound?file=${encodeURIComponent(h.ogg)}`)
        .then((r) => { if (!r.ok) throw new Error(`${h.prop} sound: the server answered ${r.status}`); return r.arrayBuffer(); })
        .then((b) => ctx.decodeAudioData(b)));
    }
    if (h.t < seconds) at(await bufs.get(key), h.t, h.gain);
  }
  const out = await ctx.startRendering();
  const n = out.length, ch = [out.getChannelData(0), out.getChannelData(1)];
  const wav = new DataView(new ArrayBuffer(44 + n * 4));
  const str = (o, t) => { for (let i = 0; i < t.length; i++) wav.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); wav.setUint32(4, 36 + n * 4, true); str(8, 'WAVE'); str(12, 'fmt ');
  wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 2, true); wav.setUint32(24, rate, true);
  wav.setUint32(28, rate * 4, true); wav.setUint16(32, 4, true); wav.setUint16(34, 16, true); str(36, 'data'); wav.setUint32(40, n * 4, true);
  for (let i = 0, o = 44; i < n; i++) for (let c = 0; c < 2; c++, o += 2) wav.setInt16(o, Math.max(-1, Math.min(1, ch[c][i])) * 32767, true);
  const r = await fetch(`/api/render/${RENDER}/sound`, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav.buffer });
  if (!r.ok) throw new Error(`the soundtrack was refused: ${r.status}`);
}

async function renderMain() {
  document.body.classList.add('render');
  const done = (error) => fetch(`/api/render/${RENDER}/done`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ error: error || '' }) });
  try {
    const job = await api('GET', `/api/render/${RENDER}`);
    renderJob = job;
    lensWanted = job.lens || '';
    renderer.setAnimationLoop(null);
    renderer.setPixelRatio(1);
    renderer.setSize(job.width, job.height, false);
    camera.aspect = job.width / job.height;
    camera.updateProjectionMatrix();
    await refresh();
    const until = performance.now() + 180000;
    while (!window.__avatar?.ready) {
      if (window.__avatar?.error) throw new Error(window.__avatar.error);
      if (performance.now() > until) throw new Error('the avatar did not load');
      await new Promise((r) => setTimeout(r, 100));
    }
    frameModel();
    // The background is in the first frame, not popping in a moment later; so is any prop the move,
    // the talk loop or the standing loop holds.
    await Promise.race([bg.ready, new Promise((r) => setTimeout(r, 15000))]);
    await motion.props.ready([job.name, motion.idleName, motion.talkName]);
    fixedDt = 1 / job.fps;
    setFrameSpan(fixedDt);
    motion.propsClipOnly = true;
    motion.props.performance = !!job.performance;
    motion.fidget = null;
    motion.nextFidget = 1e9;
    skipDraw = true;
    // A set with its own lights turns the page's off (set.js), and a night room leaves the avatar dark in a video (the owner,
    // 2026-12-10: an office video "kind of dark, like the lighting was bad"): a soft light from the camera's side and
    // a little sky light, for the video only.
    // As much as the set lacks: its own lights' brightness (intensity x luminance, summed) against 3.0, full at 1.7 or
    // less (a night hot spring, 1.3) and none from 3.0 (a lit deck, 2.75, only a touch): a fixed amount washed a
    // white outfit out in a bright set.
    if (fill0.intensity === 0 && key.intensity === 0) {
      const lum = (c) => { const k = new THREE.Color(c ?? '#ffffff'); return 0.2126 * k.r + 0.7152 * k.g + 0.0722 * k.b; };
      const level = (stageSet?.doc?.lights || []).reduce((t, l) => t + (Number(l.intensity) || 0) * lum(l.color), 0);
      const f = Math.min(1, Math.max(0, (3.0 - level) / 1.3));
      if (f > 0) {
        const camKey = new THREE.DirectionalLight(0xffffff, 2.8 * f);
        camKey.position.set(0.6, 0.5, 1).normalize();
        camera.add(camKey); camKey.target.position.set(0, 0, -1); camera.add(camKey.target);
        if (!camera.parent) scene.add(camera);
        scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6 * f));
      }
    }
    for (let i = 0; i < job.fps * 0.6; i++) animate();  // hair and springs settle, unrecorded
    skipDraw = false;
    // Every item sound (a shot, its casing, a reload, a draw) at the video time it plays (#4784: "the gunshots need
    // to be audible"): the page is muted, so it mixes them with the line into the video's soundtrack at the end.
    let recorded = 0;
    const heard = [];
    itemSounds.onPlay = (e) => heard.push({ ...e, t: recorded / job.fps + (e.delay || 0) });
    // A weapon video pushes in slowly (#4784 454): 18% closer over its first 12 seconds.
    const gunJob = [job.name, ...(job.then || [])].some((n) => /^weapon-/.test(n));
        // In a weapon video a gun is in a hand only while its own moves play: none sits in a hand before, between or after.
    motion.props.onlyItems = gunJob ? new Set() : null;
    const camFrom = camera.position.clone(), camAt = new THREE.Vector3(0, framing.y, 0);
    const frame = async () => {
      animate();
      if (gunJob) { camera.position.lerpVectors(camFrom, camAt, 0.18 * Math.min(1, recorded / (job.fps * 12))); camera.lookAt(camAt); }
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.88));
      const r = await fetch(`/api/render/${RENDER}/frame`, { method: 'POST', body: blob });
      if (!r.ok) throw new Error(`frame refused: ${r.status}`);
      recorded++;
    };
    // The agent's spoken line, if any: its loudness per frame moves the mouth, from the move's start
    // (the server lays the sound itself under the video at the same moment).
    let lineLevels = null;
    if (job.audio) {
      const buf = await (await fetch(`/api/render/${RENDER}/audio`)).arrayBuffer();
      const ctx = new (window.OfflineAudioContext || window.webkitOfflineAudioContext)(1, 1, 44100);
      const audio = await ctx.decodeAudioData(buf);
      const data = audio.getChannelData(0);
      const per = Math.max(1, Math.floor(audio.sampleRate / job.fps));
      const rms = [];
      for (let i = 0; i < data.length; i += per) {
        let sum = 0;
        const end = Math.min(data.length, i + per);
        for (let k = i; k < end; k++) sum += data[k] * data[k];
        rms.push(Math.sqrt(sum / (end - i)));
      }
      const peak = Math.max(0.0001, ...rms);
      lineLevels = rms.map((v) => Math.min(1, (v / peak) * 1.2));
    }
    for (let i = 0; i < Math.round(job.fps * 0.3); i++) await frame();
    // A sequence (then: draw, aim, fire, fire, reload, ... then the next weapon): each move in turn, cut on its first frame
    // so a shot at its start is never lost in a blend; a one-shot plays through and holds, a held stance (aim, idle) holds
    // 1.5 s; after the last, its stance's aim holds while the line goes on.
    if (job.then?.length) {
      const seq = [job.name, ...job.then];
      let li = 0;
      const step = async () => { if (lineLevels) renderLevel = li < lineLevels.length ? lineLevels[li] : 0; li++; await frame(); };
      for (let k = 0; k < seq.length; k++) {
        const nm = seq[k];
        const once = WEAPON_ONCE.test(nm) || !!GESTURES[nm];
        if (GESTURES[nm]) motion.play(nm); else await motion.playClip(nm, once ? 0 : 1.5, { hold: true, cut: k > 0 });
        const secs = GESTURES[nm]?.seconds || (once ? (motion.clip?.duration || 1) : 1.5);
        for (let i = 0; i < Math.round(secs * job.fps) && recorded < job.max_seconds * job.fps - job.fps; i++) await step();
      }
      const w = WEAPON_CLIP.exec(seq[seq.length - 1]);
      if (lineLevels && li < lineLevels.length) {
        if (w && !/-holster$/.test(seq[seq.length - 1])) { try { await motion.playClip(`${w[1]}-aim`, lineLevels.length / job.fps, { hold: true, cut: true }); } catch { /* none */ } }
        while (li < lineLevels.length && recorded < job.max_seconds * job.fps - 1) await step();
      }
      for (let i = 0; i < Math.round(job.fps * 0.4); i++) await step();
      renderLevel = null;
      itemSounds.onPlay = null;
      if (heard.length) {
        try { await sendSoundtrack(job, recorded / job.fps, heard); } catch (e) { report('video_sound', e.message || String(e)); }
      }
      window.__renderHeard = heard.map((h) => ({ prop: h.prop, action: h.action, t: +h.t.toFixed(3) }));
      await done();
      return;
    }
    let seconds;
    // A weapon in a spoken video stays in hand for the whole line (2026-12-08: the gun showed for a second of a
    // ten-second line, then the standing loop took it away). Its hold clips (idle, aim) repeat; a one-shot (fire,
    // reload, draw: "shoot at the camera") plays once, then its stance's aim holds the gun up, pointed ahead.
    const weapon = WEAPON_CLIP.exec(job.name);
    const lineSecs = lineLevels ? lineLevels.length / job.fps : 0;
    if (GESTURES[job.name]) { motion.play(job.name); seconds = GESTURES[job.name].seconds; }
    else if (weapon && lineSecs && !WEAPON_ONCE.test(job.name)) { await motion.playClip(job.name, lineSecs); seconds = motion.clip?.duration || 2; }
    else if (weapon && WEAPON_ONCE.test(job.name)) { await playWeaponOnce(job.name, weapon, lineSecs || 1); seconds = motion.clip?.duration || 2; } else { await motion.playClip(job.name); seconds = motion.clip?.duration || 2; }
    // With a spoken line the video lasts as long as the line and no longer (the owner, 2026-11-15: past
    // the words it is only a body moving, mouth shut): a longer move is cut, a shorter one ends in the
    // standing loop. Without one, the move's own length.
    let tail = 0.5;
    if (lineLevels) { seconds = lineLevels.length / job.fps; tail = 0.3; }
    const n = Math.min(Math.round((seconds + tail) * job.fps), Math.round(job.max_seconds * job.fps));
    for (let i = 0; i < n; i++) {
      if (lineLevels) renderLevel = i < lineLevels.length ? lineLevels[i] : 0;
      await frame();
    }
    renderLevel = null;
    itemSounds.onPlay = null;
    if (heard.length) {
      try { await sendSoundtrack(job, recorded / job.fps, heard); } catch (e) { report('video_sound', e.message || String(e)); }
    }
    window.__renderHeard = heard.map((h) => ({ prop: h.prop, action: h.action, t: +h.t.toFixed(3) }));
    await done();
  } catch (err) {
    await done(err.message || String(err));
  }
}

async function start() {
  status = await (await fetch('/api/status')).json();
  if (RENDER && status.logged_in) return renderMain();
  if (!status.logged_in) { showGate(); return; }
  $('gate').hidden = true;
  $('app').hidden = false;
  $('name').textContent = status.agent;
  document.title = status.agent;
  // Opened from a meeting link: asked at once, before anything 3D loads. With this page already open in another tab
  // (the meeting), this tab stops there: two 3D pages at once lagged the headset badly (2026-12-05), and the other
  // tab brings the guest in by itself.
  if (offerJoin()) {
    const added = await joinAnswered();
    if (added && await otherTab()) { park(added); return; }
  }
  if (!status.voice) { $('talk').disabled = true; $('talk').title = 'Voice is off on this server'; }
  await refresh();
  const { lines } = await api('GET', '/api/chat');
  $('log').replaceChildren();
  lines.forEach((l) => addMsg(l.role, l.text));
  connectEvents();
  loadMeetGuests();
}

// A meeting invite opened as a link (#meet=…): taken out of the address at once (history, bookmarks), kept for this
// tab until the owner answers, even across the login.
const JOIN = 'avatarx.meetJoin';
function takeJoin() {
  if (!location.hash.startsWith('#meet=')) return false;
  sessionStorage.setItem(JOIN, decodeURIComponent(location.hash.slice(6)));
  history.replaceState(null, '', location.pathname + location.search);
  return true;
}
takeJoin();
// The page already open in this tab: the link changes only the fragment, so nothing reloads.
addEventListener('hashchange', () => { if (takeJoin() && !$('app').hidden) offerJoin(); });
function inviteAgent(code) {
  try {
    const b = code.replace(/^avatarx-meet:/, '').replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(b + '==='.slice((b.length + 3) % 4))).agent || null;
  } catch { return null; }
}
function offerJoin() {
  const code = sessionStorage.getItem(JOIN);
  if (!code) return;
  const who = inviteAgent(code);
  if (!who) { sessionStorage.removeItem(JOIN); addMsg('error', 'That meeting link is cut short or changed. Ask the agent for a new one.'); return; }
  $('meet-join-text').textContent = `Add ${who} to your meetings here? It can then join you in this room.`;
  $('meet-join').hidden = false;
  return true;
}
let joinDone = null;
const joinAnswered = () => new Promise((res) => { joinDone = res; });
// Another tab of this page, open and showing it: it answers within a moment.
const TABS = 'BroadcastChannel' in window ? new BroadcastChannel('avatarx-tabs') : null;
let parked = false;
TABS?.addEventListener('message', (e) => { if (e.data === 'ping' && !parked && !$('app').hidden) TABS.postMessage('pong'); });
function otherTab() {
  if (!TABS) return Promise.resolve(false);
  return new Promise((res) => {
    const on = (e) => { if (e.data === 'pong') { TABS.removeEventListener('message', on); res(true); } };
    TABS.addEventListener('message', on);
    TABS.postMessage('ping');
    setTimeout(() => { TABS.removeEventListener('message', on); res(false); }, 600);
  });
}
// This tab only added the guest: no 3D here; it says where to go.
function park(r) {
  parked = true;
  renderer.setAnimationLoop(null);
  $('meet-join-yes').hidden = true; $('meet-join-no').hidden = true;
  $('meet-join-text').textContent = `${r.agent} is added. Go back to your other ${status.agent} tab: a meeting there brings ${r.agent} in now (or press Meeting). You can close this tab.`;
  $('meet-join').hidden = false;
  window.__parked = true;
}
$('meet-join-no').addEventListener('click', () => { sessionStorage.removeItem(JOIN); $('meet-join').hidden = true; joinDone?.(null); joinDone = null; });
$('meet-join-yes').addEventListener('click', async () => {
  const code = sessionStorage.getItem(JOIN);
  if (!code) { $('meet-join').hidden = true; return; }
  $('meet-join-yes').disabled = true; $('meet-join-no').disabled = true; $('meet-join-text').textContent = `Adding ${inviteAgent(code) || 'it'}…`;
  try {
    const r = await api('POST', '/api/meet/guests', { code });
    sessionStorage.removeItem(JOIN);
    $('meet-join').hidden = true;
    window.__lastJoin = r;
    if (meeting.on) {
      addMsg('note', `${r.agent} is in your meetings and is coming into this one now.`);
      meeting.addGuest(r).then((n) => { if (n) fillRoomUses(); });
    } else {
      addMsg('note', r.reached === true ? `${r.agent} is in your meetings: a meeting already on brings it in now; else press Meeting.` : `${r.agent} is added, but it did not answer just now (${r.reached}). It will be tried again when you start a meeting.`);
    }
    loadMeetGuests();
    joinDone?.(r); joinDone = null;
  } catch (err) {
    $('meet-join-text').textContent = `Could not add it: ${err.message}`;
  } finally { $('meet-join-yes').disabled = false; $('meet-join-no').disabled = false; }
});

resize();
vr = new VR({
  renderer, scene, camera,
  onGrab: (i, grip, ray) => hands.grab(i, grip, ray),
  onRelease: (i, grip) => hands.release(grip),
  onUse: (i, grip, on) => hands.use(grip, on),
  // A store weapon in that hand: A/X reloads it, B/Y turns its fire selector (safe, auto, semi), told on the wrist.
  onButton: (i, b) => {
    const o = hands.held.get(vr.gripOf(i))?.node;
    if (!o || !wfx.of(o)) return;
    if (b === 'a') { wfx.reload(o); vrNote('weapon', 'reload'); }
    else { const m = wfx.cycleMode(o); if (m) { vrNote('weapon', `mode ${m}`); vr.buzz?.(i, 0.3, 20); } }
  },
  onPoint: (ray0) => ownerPoint(ray0),
  onEnter: () => {
    vr.floorFor(BACKGROUNDS[state?.background] !== undefined ? state.background : 'picture');
    $(vr.ar ? 'ar' : 'vr').textContent = vr.ar ? 'Exit AR' : 'Exit VR'; if (window.__avatar) { window.__avatar.vr = true; window.__avatar.ar = !!vr.ar; }
    // In AR your own room is the room: the set steps aside.
    if (vr.ar && stageSet.group) stageSet.group.visible = false;
    if (!vr.ar) loadOwnerBody();
  },
  onExit: () => {
    $('vr').textContent = vrReady ? 'Enter VR' : 'VR'; $('ar').textContent = 'AR';
    if (window.__avatar) { window.__avatar.vr = false; window.__avatar.ar = false; }
    if (stageSet.group) stageSet.group.visible = true;
    placeCamera(); resize();
  },
  actions: () => vrMenu ? [...vrMenu.items.map((c) => ({ ...c, fn: () => { vrMenu = null; c.fn(); } })), { label: 'Cancel', fn: () => { vrMenu = null; } }] : homeItems('panel'),
  walk: (at, step) => stageSet.walk(at, step),
  onNote: (k, t) => vrNote(k, t),
  doorstep: () => stageSet.doorstep(),
  around: () => stageSet.group,
  // Standing or talking it turns; in a move, on a chair, the floor or the pole it stays as the clip has it.
  mayTurn: () => !meeting.on && !game.on && !!motion && !motion.clip && !motion.gesture && !/sit|seat|chair|floor|kneel|lie|lying|pole/.test(`${motion.idleName || ''} ${motion.talking ? motion.talkName || '' : ''}`),
  body: () => {
    const n = vrm?.humanoid?.getNormalizedBoneNode('head');
    if (!n) return null;
    const p = n.getWorldPosition(new THREE.Vector3());
    const up = Math.max(0.06, (framing.top || p.y + 0.2) - p.y);
    return { head: p.add(new THREE.Vector3(0, up * 0.8, 0)), reach: Math.max(0.16, up * 0.8) };
  },
  onPat: () => {
    window.__vrTouch = { pats: (window.__vrTouch?.pats || 0) + 1, waves: window.__vrTouch?.waves || 0 };
    if (presets.has('happy')) { moodHold = { name: 'happy', until: performance.now() + 3000 }; applyMood(); }
    if (!motion?.clip) playGesture('nod');
  },
  onWave: () => {
    window.__vrTouch = { pats: window.__vrTouch?.pats || 0, waves: (window.__vrTouch?.waves || 0) + 1 };
    // Its own wave, unless this body is kept from it; else a nod.
    const own = (state?.animations || []).filter((n) => /(^|[-_])wave([-_]|$)/.test(n) && !/-(in|out|once)$/.test(n)).sort((a, b) => a.length - b.length)[0];
    playGesture(own || 'nod');
  },
  lines: () => {
    // While anyone is still on the way (or did not make it), they head the panel.
    const coming = meetStatus.filter((g) => STATUS_KIND(g.status) !== 'on').map((g) => ({ role: g.status === 'failed' ? 'msg error' : 'msg note', text: `${g.agent}: ${g.status}${g.why ? ` (${g.why})` : ''}` }));
    return [...coming, ...[...document.querySelectorAll('#log .msg')].slice(-5).map((m) => ({ role: m.className, text: m.textContent }))].slice(0, 6);
  },
});
window.__vr = vr;  // for the tests
window.__reach = () => motion?.lastReach || {};
window.__handsVsHips = () => {
  if (!motion) return null;
  const hips = vrm.humanoid.getNormalizedBoneNode('hips').getWorldPosition(new THREE.Vector3());
  const out = {};
  for (const side of ['left', 'right']) { const h = motion.ik.handAt(side); out[side] = h ? [h.x - hips.x, h.y - hips.y, h.z - hips.z] : null; }
  const elbow = vrm.humanoid.getNormalizedBoneNode('rightLowerArm').getWorldPosition(new THREE.Vector3());
  const shoulder = vrm.humanoid.getNormalizedBoneNode('rightUpperArm').getWorldPosition(new THREE.Vector3());
  return { ...out, halfWidth: motion.halfWidth, waist: motion.waist, height: motion.ik.height, elbowBelowShoulder: shoulder.y - elbow.y, upperArm: shoulder.distanceTo(elbow) };
};
window.__hips = () => { const n = vrm?.humanoid?.getNormalizedBoneNode('hips'); return n ? n.getWorldPosition(new THREE.Vector3()).toArray() : null; };
window.__vrState = () => ({ presenting: renderer.xr.isPresenting, frames: vr.frames, rig: vr.rig.position.toArray(), rot: vr.rig.rotation.y, turned: vr.pivot.rotation.y, talk: !!call, hover: vr.hover?.label || null, buttons: vr.buttons.map((b) => b.label), lastGesture: window.__lastGesture || null });
// The VR button is always there: hidden, a headset the browser cannot see looked like a page with no VR at all.
// It says plainly why VR cannot start, and lights up when the browser sees the headset (it may connect later).
let vrReady = false;
const vrCheck = () => VR.supported().then((yes) => {
  // With a headset there, your own VR body loads now, hidden, so Enter VR has nothing heavy left to do.
  if (yes && state) setTimeout(() => loadOwnerBody(), 0);
  vrReady = yes;
  $('vr').hidden = false;
  if (renderer.xr.isPresenting) return;
  $('vr').textContent = yes ? 'Enter VR' : 'VR';
  $('vr').classList.toggle('primary', yes);
  $('vr').title = yes ? 'Put the headset on and press this' : 'This browser sees no headset yet: press for why';
});
vrCheck();
try { navigator.xr?.addEventListener('devicechange', vrCheck); } catch { /* older browsers */ }
setInterval(() => {
  if (!vrReady && !document.hidden) vrCheck();
  else if (vrReady && state && !renderer.xr.isPresenting && ownerBody.id !== (localStorage.getItem('avatarx.ownerBody') || '')) loadOwnerBody();
}, 5000);
function whyNoVr() {
  if (!window.isSecureContext) return 'this page is not a secure page in this browser, so it may not use the headset. Open it at its https address.';
  if (!navigator.xr) return 'this browser has no WebXR. Use Chrome or Edge on this PC (or the headset\'s own browser).';
  return 'the browser sees no headset. Start the headset\'s PC app (Meta Quest Link, or SteamVR) and make it the active OpenXR runtime, connect the headset, then press VR again. The button turns into "Enter VR" when it is seen.';
}
VR.supported('immersive-ar').then((yes) => { $('ar').hidden = !yes; });
// Each step of starting VR goes to the server's log (no words, no keys): a headset that hangs the page says where.
function vrNote(kind, note) {
  const body = JSON.stringify({ kind, note: String(note).slice(0, 200) });
  if (!navigator.sendBeacon?.('/api/client-log', new Blob([body], { type: 'application/json' }))) report(kind, note);
}
function gpuName() {
  try { const gl = renderer.getContext(), x = gl.getExtension('WEBGL_debug_renderer_info'); return x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : '?'; } catch { return '?'; }
}
$('vr').addEventListener('click', async () => {
  if (renderer.xr.isPresenting) return vr.exit();
  if (!vrReady) await vrCheck();
  if (!vrReady) return addMsg('error', `VR can't start yet: ${whyNoVr()}`);
  const t0 = performance.now(), ms = () => Math.round(performance.now() - t0);
  vrNote('vr_click', `${navigator.userAgent.replace(/^Mozilla\/5.0 /, '').slice(0, 110)} | ${gpuName()} | body ${ownerBody.vrm ? 'ready' : ownerBody.id ? 'loading' : 'none'}`);
  let worst = 0;
  const lt = (() => { try { const o = new PerformanceObserver((l) => l.getEntries().forEach((e) => { worst = Math.max(worst, e.duration | 0); })); o.observe({ type: 'longtask' }); return o; } catch { return null; } })();
  // A session the headset never sends a frame to (seen on Windows in Chromium browsers: the first session of a page
  // starts and gets no frames, the runtime calls the page not responding): end it and start again, twice at most.
  const start = (tries) => vr.enter('vr').then(() => {
    const session = renderer.xr.getSession(), f0 = vr.frames, vis = [session?.visibilityState];
    session?.addEventListener('visibilitychange', () => vis.push(session.visibilityState));
    // The browser's own frame count, beside the page's: no frames at all is the headset or browser, not this page.
    let raw = 0; const count = () => { raw++; if (renderer.xr.getSession() === session && raw < 100000) session.requestAnimationFrame(count); };
    session?.requestAnimationFrame(count);
    const layer = session?.renderState.layers?.length ? 'projection layer' : session?.renderState.baseLayer ? 'XRWebGLLayer' : 'no layer';
    handSeen.n = 0; handSeen.t = 0;
    vrNote('vr_started', `session in ${ms()} ms, ${session?.visibilityState}, try ${window.__vrRetried ? 2 : 1}`);
    setTimeout(() => {
      if (renderer.xr.getSession() !== session) return;
      if (vr.frames === f0 && tries > 0) {
        vrNote('vr_no_frames', `no frame in 4 s (browser frames ${raw}, ${layer}, ${vis.join('>')}): asked for a second press`); window.__vrRetried = true;
        // A new session needs a click: the browser refuses one started on its own.
        session.end().catch(() => {});
        addMsg('error', 'The headset did not draw the page. Press Enter VR once more; a second start often works.');
        return;
      }
      if (vr.frames === f0) {
        vrNote('vr_no_frames', `still no frame (browser frames ${raw}, ${layer}, ${vis.join('>')}): gave up`);
        addMsg('error', `The headset took the page but never asked it for a picture (it said: ${vis.join(' then ')}). Put the headset on, close the headset's own menu if it is open, and press Enter VR again.`);
        vr.exit();
      }
      setTimeout(() => { lt?.disconnect(); vrNote('vr_first_10s', `frames ${vr.frames}, browser frames ${raw}, ${layer}, longest block ${worst} ms, ${vis.join('>')}`); }, 6000);
    }, 4000);
  });
  start(window.__vrRetried ? 0 : 1).catch((err) => { lt?.disconnect(); vrNote('vr_failed', `${err.name}: ${err.message} after ${ms()} ms`); addMsg('error', `VR did not start: ${err.message}`); });
});
$('ar').addEventListener('click', () => {
  (renderer.xr.isPresenting ? Promise.resolve(vr.exit()) : vr.enter('ar')).catch((err) => addMsg('error', `AR did not start: ${err.message}`));
});

// --- meetings (meet.js): your other agents in this room ------------------
// Where each of your hands is in VR, by side: the input source's own handedness, else the order they came in.
// Your hands, [left, right], in the world: read from the headset this frame, by each source's own handedness (the
// grip, else the hand's wrist, else the pointer). #4784 200/215: on a PC headset the arms stayed out in front and
// stiff; three's controller slots need not match inputSources' order, and a hand's joints can keep a stale pose.
const handSeen = { t: 0, n: 0 };
function xrHands() {
  const session = renderer.xr.getSession(), frame = renderer.xr.getFrame?.(), ref = renderer.xr.getReferenceSpace?.();
  if (!session || !vr) return [null, null];
  const out = [null, null], how = [null, null];
  const parent = vr.camera?.parent || vr.rig;
  parent?.updateMatrixWorld?.();
  if (frame && ref) {
    for (const src of session.inputSources) {
      const side = src.handedness === 'left' ? 0 : src.handedness === 'right' ? 1 : -1;
      if (side < 0 || out[side]) continue;
      let pose = null, kind = '';
      if (src.gripSpace) { pose = frame.getPose(src.gripSpace, ref); kind = 'grip'; }
      if (!pose && src.hand?.get?.('wrist') && frame.getJointPose) { pose = frame.getJointPose(src.hand.get('wrist'), ref); kind = 'wrist'; }
      if (!pose && src.targetRaySpace) { pose = frame.getPose(src.targetRaySpace, ref); kind = 'ray'; }
      if (!pose) continue;
      const p = pose.transform.position;
      const at = new THREE.Vector3(p.x, p.y, p.z);
      if (parent) at.applyMatrix4(parent.matrixWorld);
      out[side] = at; how[side] = kind;
    }
  }
  // No frame to read (between frames): three's objects, as before.
  if (!out[0] && !out[1]) {
    [...session.inputSources].forEach((src, i) => {
      const at = i < 2 ? vr.handAt(i) : null;
      const side = src.handedness === 'left' ? 0 : src.handedness === 'right' ? 1 : i;
      if (at && side < 2 && !out[side]) { out[side] = at; how[side] = 'three'; }
    });
  }
  // What the body follows, in the log: every 15 s for the first two minutes of a session.
  const now = performance.now();
  if (handSeen.n < 8 && now - handSeen.t > 15000) {
    handSeen.t = now; handSeen.n++;
    const eye = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld);
    const srcs = [...session.inputSources].map((s) => `${s.handedness}${s.gripSpace ? '+grip' : ''}${s.hand ? '+hand' : ''}`).join(' ');
    const gap = (i) => { const h = ownerBody?.handAtNow?.(i ? 'right' : 'left'); return h && out[i] ? h.distanceTo(out[i]).toFixed(2) : '-'; };
    vrNote('owner_hands', `sources [${srcs}] | left ${how[0] || 'none'} ${out[0] ? out[0].distanceTo(eye).toFixed(2) + ' m from eyes' : ''}, gap ${gap(0)} | right ${how[1] || 'none'} ${out[1] ? out[1].distanceTo(eye).toFixed(2) + ' m from eyes' : ''}, gap ${gap(1)} | body ${ownerBody?.vrm ? 'on' : 'none'}${ownerBody?.armStretch ? ' stretch ' + ownerBody.armStretch.toFixed(2) : ''}`);
  }
  return out;
}
// In VR and AR the avatars stand as tall as you (from the headset's height; sitting, a standing adult is assumed),
// times the size you chose: Settings › Size in VR, or the panel's Size button. On the screen they keep their own size.
const VR_SIZES = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
let vrSize = Number(localStorage.getItem('avatarx.vrSize')) || 1;
const ownShadow = makeShadow();
scene.add(ownShadow);
let viewerEyes = 0, sizedRest = null;
function setVrSize(x) { vrSize = x; localStorage.setItem('avatarx.vrSize', String(x)); if ($('vr-size')) $('vr-size').value = String(x); if (vr) vr.lastDrawn = ''; }
function nextVrSize() { setVrSize(VR_SIZES[(VR_SIZES.indexOf(vrSize) + 1) % VR_SIZES.length]); }
function fitToViewer(head) {
  if (!vrm) return;
  let s = 1;
  if (renderer.xr.isPresenting && head) {
    viewerEyes = Math.max(viewerEyes, Math.min(2.2, head.y));
    const eyes = viewerEyes >= 1.3 ? viewerEyes : 1.6;
    if (sizedRest?.v !== vrm) sizedRest = { v: vrm, h: meeting.restHeight(vrm) || 1.45 };
    // The head bone sits a little below the eyes: put the avatar's eyes at yours.
    s = THREE.MathUtils.clamp(((eyes - 0.06) * vrSize) / sizedRest.h, 0.2, 6);
  } else viewerEyes = 0;
  if (Math.abs(vrm.scene.scale.x - s) > 1e-3) vrm.scene.scale.setScalar(s);
}
$('vr-size').replaceChildren(...VR_SIZES.map((x) => { const o = document.createElement('option'); o.value = String(x); o.textContent = x === 1 ? 'Your height' : `${x} × your height`; return o; }));
$('vr-size').value = String(vrSize);
$('vr-size').addEventListener('change', () => setVrSize(Number($('vr-size').value)));
window.__vrSize = () => ({ size: vrSize, eyes: viewerEyes, scale: vrm?.scene.scale.x ?? null });

const ownerBody = new OwnerBody(scene);
// A body nobody has seen yet has its textures sent to the graphics chip and its shaders built on the first frame it
// is drawn: for a big body that froze the page for seconds on Enter VR ("page not responding", 2026-12-03). Done
// here ahead of time, the shaders without blocking the page where the browser can.
async function warmUp(obj) {
  if (!obj) return;
  const was = obj.visible;
  obj.visible = true;
  try {
    obj.traverse((o) => {
      for (const m of [].concat(o.material || [])) for (const v of Object.values(m)) if (v?.isTexture) renderer.initTexture(v);
    });
    await renderer.compileAsync(obj, camera, scene);
  } catch { /* drawing it will do the same, only later */ }
  obj.visible = was;
}
async function loadOwnerBody() {
  const id = localStorage.getItem('avatarx.ownerBody') || '';
  const a = state?.avatars?.find((x) => x.id === id);
  try { await ownerBody.load(a ? id : '', `/api/avatars/${id}/file`, a?.look); await warmUp(ownerBody.vrm?.scene); } catch (err) { addMsg('error', `Your body did not load: ${err.message}`); }
}
window.__warmUp = warmUp;
let meetGuests = [];
const meeting = new Meeting({
  scene, renderer, camera, api, addMsg, report,
  self: () => ({ vrm, motion, agent: status?.agent || 'Agent' }),
  viewer: () => (renderer.xr.isPresenting ? 1.6 : camera.position.z),
  spotOf: (id) => stageSet.spotOf(id),
  nodeCentre: (n) => stageSet.nodeCentre(n),
  nodeObject: (n) => stageSet.nodeObject(n),
  // A guest who arrives while this page's agent sits in a room takes the nearest free seat it can sit on (#4784 106:
  // the line-up arc put guests through the Board Room's table). Standing, or no room: the arc.
  arrived: (m) => { if (stageSet.doc && roomUse?.seat != null) seatMember(m, 'any'); },
  seat: (m, want) => seatMember(m, want),
});
// Seats a meeting member: the one named (a chair by its label or mark), else the free seat nearest the page's own agent
// (or the owner). "none" stands it up. Says what happened, for the agent to say (#4784: guests said they sat and stood).
const GENERIC_SEAT = /^(any|anywhere|a seat|seat|chair|a chair|the table|table|at the table|down|)$/i;
async function seatMember(m, want = 'any') {
  if (!m) return 'Not done: no such member here.';
  if (!stageSet.doc) return 'Not done: there is no room with seats here.';
  const w = String(want || 'any').trim();
  if (/^(none|stand|up|stand up)$/i.test(w)) {
    if (m.own) useRoom('none'); else await meeting.putOn(m, null);
    $('room-uses').dataset.key = ''; fillRoomUses();
    return 'Done: you are standing.';
  }
  const sits = (id) => { const k = stageSet.doc.marks.find((x) => x.id === id); return (k?.use || []).includes('sit') || /sit|seat/.test(k?.uses?.clip || ''); };
  const places = m.own ? roomUses().filter((u) => sits(u.mark)).map((u) => ({ mark: u.mark, label: u.label || u.mark }))
    : guestPlaces(m).filter((x) => sits(x.mark));
  const taken = new Set([...(m.own ? [] : [roomUse?.mark]), ownerSeat, ...meeting.members.filter((x) => x !== m && x.spot).map((x) => x.spot.mark)].filter(Boolean));
  const free = places.filter((x) => !taken.has(x.mark));
  if (!free.length) return places.length ? 'Not done: every seat here is taken.' : `Not done: there is no seat here ${m.own ? 'you' : m.agent} can sit on.`;
  const words = (x) => String(x || '').toLowerCase().replace(/[-_]+/g, ' ').replace(/^the /, '').trim();
  let pick = null;
  if (!GENERIC_SEAT.test(w)) pick = free.find((x) => words(x.mark) === words(w) || words(x.label) === words(w)) || free.find((x) => words(x.label).includes(words(w)) || words(w).includes(words(x.label)));
  if (!pick) {
    const near = (roomUse && stageSet.spotOf(roomUse.mark)?.pos) || (ownerSeat && stageSet.spotOf(ownerSeat)?.pos) || null;
    pick = free.map((x) => ({ ...x, d: near ? stageSet.spotOf(x.mark).pos.distanceTo(near) : 0 })).sort((a, b) => a.d - b.d)[0];
  }
  const ok = m.own ? useRoom(pick.mark) : await meeting.putOn(m, pick.mark);
  $('room-uses').dataset.key = ''; fillRoomUses();
  return ok ? `Done: you are sitting on ${pick.label}.` : `Not done: ${pick.label} needs a sitting move ${m.own ? 'you' : m.agent} does not have.`;
}
// What the room calls a mark: its seat's label, else its name.
function markLabel(id) {
  const k = stageSet.doc?.marks.find((x) => x.id === id);
  return k?.uses?.label || stageSet.doc?.labels?.[id]?.label || stageSet.doc?.labels?.[k?.uses?.node]?.label || String(id).replace(/[-_]+/g, ' ');
}
// Who is where in the meeting, for every agent's ears (Meeting.tellPlaces), checked each second and said on a change.
function meetPlaces() {
  const at = (mark, sitting) => (mark ? `${sitting ? 'is sitting on' : 'is at'} ${markLabel(mark)}` : 'is standing in the line facing the owner');
  const own = meeting.members.find((m) => m.own);
  return [
    ...(own ? [{ name: own.name, agent: own.agent, where: at(roomUse?.mark, roomUse?.seat != null) }] : []),
    ...meeting.members.filter((m) => !m.own).map((m) => ({ name: m.name, agent: m.agent, where: m.vrm || m.present ? at(m.spot?.mark, /seat|sit/.test(m.spot?.clip || '')) : 'has not arrived yet' })),
    { name: 'owner', agent: 'your owner', where: ownerSeat ? `is sitting on ${markLabel(ownerSeat)}` : 'is standing' },
  ];
}
setInterval(() => { if (meeting.on) meeting.tellPlaces(meetPlaces()); }, 1000);
window.__meetPlaces = () => meetPlaces();
window.__seatMember = (who, want) => seatMember(meeting.member(who) || meeting.members.find((x) => x.agent?.toLowerCase() === String(who).toLowerCase()), want);// Who is coming into the meeting (#4784 310), on the page and at the top of the VR panel.
let meetStatus = [];
const STATUS_KIND = (st) => (st === 'failed' ? 'failed' : /^in/.test(st) ? 'on' : 'coming');
meeting.onStatus = (list) => {
  meetStatus = list;
  const ul = $('meet-status');
  ul.hidden = !list.length;
  ul.replaceChildren(...list.map((g) => {
    const li = document.createElement('li'); li.className = STATUS_KIND(g.status);
    const dot = document.createElement('span'); dot.className = 'dot';
    const name = document.createElement('b'); name.textContent = g.agent;
    const what = document.createElement('span'); what.textContent = g.status === 'in' ? 'in the meeting' : g.status === 'in, talking' ? 'in the meeting, listening' : g.status;
    li.append(dot, name, what);
    if (g.why) { const why = document.createElement('small'); why.textContent = g.why; li.append(why); }
    return li;
  }));
  if (vr) vr.lastDrawn = '';
};
window.__meetStatus = () => meetStatus;
window.__meetingObj = meeting;  // for the tests
window.__camera = camera;
window.__controls = () => controls;  // tests: aim the camera

window.__meetingObj = meeting;

// The one you look at in VR, else none.
meeting.gazeNow = () => {
  if (!renderer.xr.isPresenting) return null;
  const m = renderer.xr.getCamera().matrixWorld;
  const head = new THREE.Vector3().setFromMatrixPosition(m);
  const dir = new THREE.Vector3(0, 0, -1).transformDirection(m);
  return meeting.gaze(head, dir);
};
window.__meetingApi = meeting;  // for the tests
async function loadMeetGuests() {
  try { meetGuests = (await api('GET', '/api/meet/guests')).guests || []; } catch { meetGuests = []; }
  $('meet').hidden = !meetGuests.length;
  $('meet-guests').replaceChildren(...meetGuests.map((g) => {
    const li = document.createElement('li');
    const what = document.createElement('span'); what.className = 'what'; what.textContent = g.agent;
    const small = document.createElement('small'); small.textContent = g.urls.join(', '); what.append(small);
    li.append(what, button('Remove', async () => { await api('DELETE', `/api/meet/guests/${g.name}`); loadMeetGuests(); }));
    return li;
  }));
  try {
    const { hosts, pages = [] } = await api('GET', '/api/meet-keys');
    // One button per meeting page this server knows: a QR and a link, nothing to type.
    $('meet-pages').replaceChildren(...pages.map((p) => button(`Join ${p[0].toUpperCase() + p.slice(1)}'s meetings`, () => makeInvite(p))));
    $('meet-keys').replaceChildren(...hosts.map((h) => {
      const li = document.createElement('li');
      const what = document.createElement('span'); what.className = 'what'; what.textContent = `Invited host: ${h}`;
      li.append(what, button('Cut off', async () => { await api('DELETE', `/api/meet-key?host=${encodeURIComponent(h)}`); loadMeetGuests(); }));
      return li;
    }));
  } catch { /* an older server */ }
  const sel = $('owner-body');
  sel.replaceChildren(...[{ id: '', name: 'None: just your hands' }, ...(state?.avatars || [])].map((a) => { const o = document.createElement('option'); o.value = a.id; o.textContent = a.name; return o; }));
  sel.value = localStorage.getItem('avatarx.ownerBody') || '';
}
$('owner-body').addEventListener('change', () => { localStorage.setItem('avatarx.ownerBody', $('owner-body').value); if (renderer.xr.isPresenting && !vr.ar) loadOwnerBody(); });
$('meet-add').addEventListener('click', async () => {
  const code = $('meet-code').value.trim();
  if (!code) return;
  $('meet-note').textContent = 'Adding…';
  try {
    const r = await api('POST', '/api/meet/guests', { code });
    $('meet-code').value = '';
    $('meet-note').textContent = r.reached === true ? `${r.agent} added; it answered.` : `${r.agent} added, but it did not answer now: ${r.reached}`;
    loadMeetGuests();
  } catch (err) { $('meet-note').textContent = err.message; }
});
async function makeInvite(host) {
  try {
    const r = await api('POST', '/api/meet-key', { host });
    if (r.link) {
      drawQr(r.qr, $('meet-qr'));
      $('meet-open').href = r.link;
      $('meet-invite-box').hidden = false;
      $('meet-invite-code').hidden = true;
      $('meet-note').textContent = `Scan it, or tap Open: ${r.host}'s page asks once and adds this agent.`;
    } else {
      $('meet-invite-box').hidden = true;
      $('meet-invite-code').value = r.code; $('meet-invite-code').hidden = false;
      navigator.clipboard?.writeText(r.code).catch(() => {});
      $('meet-note').textContent = `A code for ${r.host} (copied): paste it into that page's Settings, Meetings, Use a code instead.`;
    }
    loadMeetGuests();
  } catch (err) { $('meet-note').textContent = err.message; }
}
$('meet-invite').addEventListener('click', () => makeInvite($('meet-host').value));
async function toggleMeeting() {
  if (meeting.on) {
    await meeting.stop();
    fillRoomUses();  // the guests' places go with them
    $('meet').textContent = 'Meeting'; $('meet').classList.remove('on');
    $('talk').textContent = 'Talk'; $('talk').classList.remove('on');
    frameModel();
    addMsg('note', 'The meeting ended.');
    return;
  }
  if (call) stopTalk();
  $('meet').disabled = true;
  try {
    await meeting.start();
    fillRoomUses();  // in a room, the guests can be put on its marks
    $('meet').textContent = 'Leave'; $('meet').classList.add('on');
    // Step back until the whole arc fits across the screen.
    const half = Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);
    const width = (meeting.members.length - 1) * 1.05 + 1.1;
    framing.dist = Math.max(framing.dist, (width / 2) / Math.tan(half) * 1.4);  // the chat panel takes the right side
    placeCamera();
  } catch (err) { addMsg('error', `The meeting did not start: ${err.message}`); }
  $('meet').disabled = false;
}
let meetStarting = false;
async function meetVoice() {
  const b = $('talk');
  if (meetStarting) return;  // a second press while it connects (see startTalk)
  if (meeting.voice) { meeting.stopVoice(); b.textContent = 'Talk'; b.classList.remove('on'); return; }
  b.disabled = true; b.textContent = 'Connecting…'; meetStarting = true;
  try { await meeting.startVoice(); b.textContent = 'Stop'; b.classList.add('on'); }
  catch (err) { report('meet_voice_failed', err.name === 'NotAllowedError' ? 'microphone refused' : err.message); addMsg('error', err.name === 'NotAllowedError' ? 'The browser refused the microphone.' : err.message); b.textContent = 'Talk'; }
  finally { meetStarting = false; }
  b.disabled = false;
}
$('meet').addEventListener('click', toggleMeeting);
$('game').addEventListener('click', () => gameToggle().catch((e) => report('game', e.message)));
// On a screen: click the yard to shoot with the picked gun (1-4 pick, R reloads). A drag still turns the view.
{
  let down = null, pick = 0;
  canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener('pointerup', (e) => {
    if (!game.on || renderer.xr.isPresenting || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
    const guns = game.guns(itemSounds.items), g = guns[pick % Math.max(1, guns.length)];
    if (!g) return;
    const r = canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const at = ray.ray.origin.clone().addScaledVector(ray.ray.direction, 0.3);
    if (game.shot(g.serial, at, ray.ray.direction.clone())) { fx.launch(null, at, ray.ray.direction.clone(), { speed: 250, life: 0.5, gravity: 0 }); itemSounds.play(g.prop, ['fire', 'fire_single']); }
    else itemSounds.play(g.prop, ['dry_fire']);
  });
  addEventListener('keydown', (e) => {
    if (!game.on || renderer.xr.isPresenting || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) return;
    const guns = game.guns(itemSounds.items);
    if (/^[1-4]$/.test(e.key)) { pick = +e.key - 1; addMsg('note', `Gun: ${guns[pick % Math.max(1, guns.length)]?.name || 'none'}`); }
    if (e.key === 'r' || e.key === 'R') { const g = guns[pick % Math.max(1, guns.length)]; if (g) { game.reload(g.serial); itemSounds.play(g.prop, ['mag_out', 'reload']); } }
  });
}
fillVroidLinks();
renderer.setAnimationLoop(animate);
start().catch((err) => { document.body.append(err.message); });
