// The page: login, the avatar on stage, chat, talk, settings. The agent's changes arrive on
// /api/events; a model's own expressions are read at load, since they differ from one to the next.
import { useRenderer, ktx2Stats } from './gltf.js';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { unzipSync } from 'three/examples/jsm/libs/fflate.module.js';
import { Motion, forgetClip, GESTURES, setClipBody, music as music_, POLE_CLIP } from './motion.js';
import { fitState, fitUse } from './fit.js';
import { StageSet, fitDistance, staleMatrices, steadyFrame, worldMoved } from './set.js';
import { Sound, Music } from './sound.js';
import { ItemSounds } from './items.js';
import { Game } from './game.js';
import { WeaponFx } from './weaponfx.js';
import { lighten, capTextures, textureBudget, loadStarted, loadHeld, loadLeft } from './lite.js';
if (typeof addEventListener === 'function') addEventListener('pagehide', () => loadLeft());
import { VR, floorAt, standAt, levelNear, lookOf, forgetStops } from './vr.js';
import { routeOn } from './paths.js';
import { Planner } from './nav.js';
import { Autopilot } from './autopilot.js';
import { Radar } from './radar.js';
import { NpcAudio } from './npcaudio.js';
import { PlacedSounds } from './placesound.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { faceShot } from './face.js';
import { nebulaSky } from './nebula.js';
import { drawWatch, hexA, liftCards, clearSockets } from './hud.js';
import { Meeting, OwnerBody, THIRD_PERSON } from './meet.js';
import { openMic, keepMic, mics, loudest } from './mic.js';
import { makeShadow, placeShadow } from './shadow.js';
import { pick, pointingWords, marker } from './pick.js';
import { Adventure } from './adventure.js';
import { Film } from './film.js';
import { Hands } from './hands.js';
import { Bowling } from './bowling.js';
import { Grenades } from './grenade.js';
import { Optics } from './optics.js';
import { Turrets, isTurret } from './turrets.js';
import { Mods, modsOf, modOn, modKey, modLabel, modOptic, modReflex } from './mods.js';
import { VehAudio } from './vehaudio.js';
import { Vehicle, buildStore, buildCraft, CLASSES as VEHICLES, MODES as VEHICLE_MODES, CRAFT_GUN } from './vehicle.js';
import { Patches } from './patch.js';
import { Fx, muzzleOf, emitterOf, aimOf } from './fx.js';
import { TOYS, makeToy } from './toys.js';
import { torch, torchTick } from './torch.js';
import { popSound } from './propphys.js';
import { Destructibles } from './destruct.js';
import { ChatPad } from './chatpad.js';
import { stowed as stowedOf, HairGuard } from './backpack.js';
import { coverFor, freeModel, loadModel, setModelWarm, modelForPicture, mountOn, partEffects, partNode, partSocket, Props, setFrameSpan, weaponTalk as propWeaponTalk } from './props.js';
import { setPicks, partsOf, switchable, partOn, partClip, showParts } from './parts.js';
import { Shooter } from './capture.js';
import { Watch } from './watch.js';
import { Npcs, OWNER_HEALTH } from './npcs.js';
import { Blood, bloodColor } from './blood.js';
import { cast as dungeonCast, doc as dungeonDoc } from './dungeon.js';
import { doc as forestDoc } from './forest.js';
import { doc as safariDoc, ride as safariRide } from './safari.js';
// The rooms made new from a seed each time they are put up (dungeon.js, forest.js).
const GENERATED = ['dungeon', 'starship', 'haunted-house', 'forest', 'safari'];
import { wearLook, closeOpenShells } from './look.js';
import { Fps, fpsWanted, installFps, setFps } from './fps.js';
import { isTouchOnly, TouchPlay } from './touch.js';
import { Play } from './mp.js';
import { Course, fmt as courseFmt } from './course.js';
import { Weather, KINDS as WEATHERS, LABEL as WEATHER_LABEL } from './weather.js';
// First person on the screen (fps.js): the headset emulator goes in before anything asks the browser for VR.
const fpsDevice = fpsWanted() ? await installFps().catch((e) => { console.error(`first person: ${e.message}`); return null; }) : null;
let fps = null, touchPlay = null;
import { attach as puppetAttach, connect as puppetConnect } from './vendor/bnb-puppet-1.1.0.js';

const $ = (id) => document.getElementById(id);
// Render mode: the server's own headless browser making a video of one move (render.rs).
const RENDER = new URLSearchParams(location.search).get('render');
// Hologram mode (the VR watch app, avatarx-watch, 2026-12-11): this page in a hidden browser on the VR PC, the agent
// alone on a clear background; each frame goes to the watch app on this machine (127.0.0.1:HOLO), which shows it
// life-size beside the owner in any SteamVR game. It talks as the page does.
const HOLO = (() => { const p = Number(new URLSearchParams(location.search).get('holo')); return p > 1023 && p < 65536 ? p : 0; })();
const HOLO_W = 512, HOLO_H = 1024;
// Both eyes (?eyes=2): the hologram drawn twice side by side, 64 mm apart, so the watch app shows it in true 3D.
const HOLO_3D = !!HOLO && new URLSearchParams(location.search).get('eyes') === '2';

// Problems reach the server's log so they can be read later: at most 20 a page load, and never what anyone said.
let reported = 0;
// Each kind of report has its own budget a page load: menu presses (many, to trace a fault the owner hits in VR) do not
// use up the one errors have (the owner's test 2026-12-07 ran out after 20 presses).
const reportBudget = new Map();
// What this page runs on, as the store names devices (its fault collection groups by it).
function deviceKind() {
  try { if (HOLO || renderer.xr.isPresenting) return 'vr'; } catch { /* asked before the renderer is made */ }
  return /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || isTouchOnly() ? 'mobile' : 'desktop';
}
function report(kind, note) {
  const ui = /^(watch_hud|vr_panel|watch)$/.test(kind), k = ui ? 'ui' : /error|failed/.test(kind) ? 'error' : 'other';
  const n = reportBudget.get(k) || 0;
  if (n >= (k === 'ui' ? 300 : 40)) return;
  reportBudget.set(k, n + 1); reported++;
  fetch('/api/client-log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, note: String(note || '').slice(0, 200), device: deviceKind() }) }).catch(() => {});
  if (kind === 'script_error' || kind === 'promise_error') offerReport('An error on the page');
}
window.__report = report;
// Report a problem (the store's fault collection, #3910 9278): one line, a few facts the page knows and a picture of
// the view go to this server, the agent passes them to Bots & Borgs, and the page says when it is sent. One press.
const PROBLEMS = ['It looked wrong', 'It did not respond', 'It was slow'];
let problemBusy = false, noCarrier = false;
async function reportProblem(summary) {
  const text = String(summary || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (text.length < 5) { addMsg('note', 'Say what went wrong in a few words, then Send.'); return null; }
  if (problemBusy) return null;
  problemBusy = true;
  const say = (t) => { addMsg('note', t); try { if (renderer.xr.isPresenting || HOLO) watchNotice('alert', t); } catch { /* no renderer yet */ } };
  try {
    let image = null;
    // The view as a picture: the plain body (it leaves the house), none of the headset's own furniture.
    try { image = shooter.draw(viewCamera(), [960, 540]).canvas.toDataURL('image/jpeg', 0.8).split(',')[1] || null; } catch { image = null; }
    const wave = game.on ? (game.waves || []).findIndex((w) => w.cleared == null) : -1;
    const av = state?.avatars?.find((a) => a.id === state?.active);
    const context = {
      ...(game.on ? { game: 'scrapyard-holdout', session: game.sid || '', rules_version: game.view?.session?.game?.version ?? game.rules?.version ?? '', wave: wave < 0 ? (game.waves || []).length : wave + 1,
        rejected: game.rejected || 0, shots: game.stats?.shots || 0 } : {}),
      set: stageSet?.doc?.id || '', avatar: av?.store || av?.name || '', item: (state?.worn || []).join(', '),
      ...(perf.at && perf.n ? { fps: Math.round(perf.n / Math.max(1, (performance.now() - perf.at) / 1000)) } : {}),
      vr: deviceKind() === 'vr', screen: `${innerWidth}x${innerHeight}`,
    };
    const r = await api('POST', '/api/report', { summary: text, device: deviceKind(), context, ...(image ? { image } : {}) });
    say('Problem report made: your agent is sending it to Bots & Borgs.');
    return r;
  } catch (e) {
    // An agent with no store plugin has nobody to carry a report: said once, and never offered again by itself.
    noCarrier = /no_carrier/.test(e.message);
    say(noCarrier ? 'This agent cannot send reports: it has no Bots & Borgs store plugin running.' : `The report was not made: ${e.message}`);
    return null;
  } finally { problemBusy = false; }
}
window.__reportProblem = reportProblem;
// Offered by itself after a script error or an event the store refused in a round: one button, at most three a page
// load and one a minute.
let offered = 0, offeredAt = -1e9;
function offerReport(why) {
  const now = performance.now();
  if (noCarrier || offered >= 3 || now - offeredAt < 60000 || !$('log')) return;
  offered++; offeredAt = now;
  try {
    const d = addMsg('note', `${why}. `);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'problem-offer'; b.textContent = 'Report this problem';
    b.addEventListener('click', () => { b.disabled = true; reportProblem(why); });
    d.append(b);
    if (renderer.xr.isPresenting || HOLO) watchNotice('alert', `${why}. Report a problem is on your watch.`);
  } catch { /* the page is not up yet: the line is in the log all the same */ }
}
window.__offered = () => offered;
// Line and column (the bundle is a few very long lines: a line alone does not find the code) and the stack's top.
addEventListener('error', (e) => report('script_error', `${e.message} @${(e.filename || '').split('/').pop()}:${e.lineno}:${e.colno} ${String(e.error?.stack || '').split('\n').slice(1, 4).map((l) => l.trim().replace(/https?:\/\/[^/]+\//, '')).join(' < ')}`.slice(0, 600)));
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
// Logarithmic depth (BnB #4784 563): rooms reach out 4 km, and the headset's 24-bit depth from a 5 cm near plane
// cannot keep a far city's layers apart (they flickered, as Big Rock Lake's bridge did). Read once, at the start.
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !RENDER, alpha: !RENDER, preserveDrawingBuffer: !!RENDER, logarithmicDepthBuffer: !/[?&]depth=std/.test(location.search) && localStorage.getItem('avatarx.depth') !== 'std' });
useRenderer(renderer);
renderer.xr.enabled = true;
window.__depthMode = () => (renderer.capabilities.logarithmicDepthBuffer ? 'log' : 'plain');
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
// (On a phone a room's textures are 1024 at most: lightTextures, gltf.js.)
// A phone: by its user agent, or a touch screen with no mouse (the owner's phone browser says neither Android nor
// Mobile, 2026-12-23: its textures went uncapped and it went on crashing).
const onPhone = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || isTouchOnly();
const stageSet = new StageSet(scene, [fill0, key], onPhone() ? 1024 : 0);
// Every page loads a prop when it is used, not the whole library (props.js): a phone since 0.4.358, and a PC and a
// headset too since the library reached 1.5 GB (62 vehicles, 923 MB of them): his PC's tab died going to the Open
// Water Test Range on top of it (the owner, 2026-12-24).
Props.lazyDefault = !RENDER;
stageSet.renderer = renderer;  // a set's live surfaces draw into their pictures with it
// Someone who asked their device for less motion sees a set's screens still.
if (!RENDER) { const less = matchMedia('(prefers-reduced-motion: reduce)'); stageSet.still = less.matches; less.addEventListener?.('change', () => { stageSet.still = less.matches; }); }
window.__stageSet = stageSet;  // for the tests
window.__worldMoved = worldMoved;
stageSet.kitOf = (id) => (state?.kits || []).find((k) => k.id === id) || null;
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
const AMBIENCE_OFF = new Set(['0e1981950694d1a5d6fd27933f6c9b1fcb8ac1d3ac9b7163b55bffe9a7f82176']);   // the Inner City Block's dogs, crowd and traffic
const ambience = new Audio();
ambience.loop = true;
ambience.preload = 'auto';
let ambVol = Number(localStorage.getItem('avatarx.ambVol') ?? 0.5);
let ambMute = localStorage.getItem('avatarx.ambMute') === '1';
let ambDuck = false;  // music is playing: the room's sound 6 dB down
function ambLevel() { ambience.volume = ambMute ? 0 : Math.min(1, ambVol * (ambience.dataset.gain ? Number(ambience.dataset.gain) : 1) * (ambDuck ? 0.5 : 1)); }
function playAmbience(doc) {
  // A room's bed of sound left out when it holds what is not there (the owner, 2026-12-24, the Inner City Block: "remove
  // the dog barking, people sounds, cars driving ... either put actual props there that have those sounds which can
  // move or be destroyed, or don't include them"): by its sha256, so the store's next take of it plays.
  if (AMBIENCE_OFF.has(doc?.ambience?.sha256 || '')) doc = null;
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
// The agent riding in the vehicle beside him (#4784 834): seat 1 (front right). Its body stays where it always is (the
// room moves round it): the room, the vehicle and his rig move together each frame so the seat comes to it.
let riding = null;
function roomClip(clip) {
  const a = state?.animations || [];
  const n = a.includes(clip) ? clip : a.includes(`bnb-${clip}`) ? `bnb-${clip}` : '';
  return n && !refused(n) ? n : '';
}
function roomUses() { return stageSet.doc ? stageSet.uses().map((u) => ({ ...u, play: u.clip ? roomClip(u.clip) : '' })).filter((u) => u.play || !u.clip) : []; }
// Walking (#4784 558): the agent's body crosses the room to where it is going, in a walk clip, instead of jumping
// there. The page keeps the body at its own origin and moves the room (set.js standAt), so a walk glides the room
// under the body, turned to the way it goes; in VR his rig is carried with the room, so the room stays still round
// him and the agent is seen to walk. Feet follow the floor and walls are slid along (set.js walk, as his own steps);
// held up for over a second, or over 15 m, it goes across at once as before.
const WALKS = ['walk', 'walk-loop', 'walking', 'strut-walk', 'catwalk', 'sultry-walk'];
const WALK_SPEED = 1.25, WALK_TURN = 4.5, WALK_RAD = Math.PI / 180;
let walking = null;  // { to: Vector2 (room x, z), face: radians (the room's turn at the end), arrive, clip, stuck, label }
// With a gun out (worn), the agent walks with it up: the gun's own walking clip, its fire loop while it shoots (the
// owner, 2026-12-24: "missing or not using the gun in hand + walk animation, or aiming + walk"; the store fits guns
// walking-aim clips only). Its body's own (store-unsupported) ones skipped. His own body walks plain (gun = false).
function walkClip(gun = true) {
  const have = new Set(state?.animations || []);
  const g = gun && (state?.worn || []).find((n) => { const it = itemSounds.itemOf(n); return it?.weapon && it.class !== 'shield' && it.class !== 'melee'; });
  if (g) {
    const p = (state?.props || []).find((x) => x.name === g), off = (n) => !!(p && motion?.props?.unsupported?.(p, n));
    const firing = !!npcFight?.holding;
    for (const k of [...(firing ? ['walking-aim-fire_loop', 'walking-aim-auto'] : []), 'walking-aim-idle', 'walking-aim-aim', 'walking-idle']) {
      const n = `weapon-${g}-${k}`;
      if (have.has(n) && !refused(n) && !off(n)) return n;
    }
  }
  return WALKS.find((n) => have.has(n) && !refused(n)) || '';
}
// A change to the room's place, with his VR rig carried along (so the room does not move round him).
// When the room last moved (the agent walking turns and slides it): the headset's head pose is a frame behind it
// until the next render, so a check of where he stands against the room waits it out (#4784 610).
let roomMovedAt = 0;
// The enemies' vehicles out now (spawnFoeRide, below).
const foes = [];
function moveRoom(fn) {
  roomMovedAt = performance.now();
  const w = stageSet.world;
  if (!w) { fn(); return; }
  w.updateWorldMatrix(true, false);   // from the top: the room's turn is a parent of it
  const before = w.matrixWorld.clone();
  fn();
  w.updateWorldMatrix(true, true);
  // The enemies' vehicles go with the room (they are not in it: their physics are in his space, the pivot): left
  // where they were, the ground went out from under them each time the room was put right round the agent's seat,
  // and one fell through the floor (#4784, enemies in vehicles).
  if (foes.length) {
    const move = w.matrixWorld.clone().multiply(before.clone().invert()), mq = new THREE.Quaternion().setFromRotationMatrix(move);
    for (const f of foes) {
      const sim = f.v.sim, g = f.v.g, sp = g?.parent; if (!sim || !sp) continue;
      sp.updateWorldMatrix(true, false);
      const gw = g.getWorldPosition(new THREE.Vector3()), dl = sp.worldToLocal(gw.clone().applyMatrix4(move)).sub(sp.worldToLocal(gw.clone()));
      sim.p.add(dl); sim.prev.p.add(dl);
      if (Math.abs(mq.w) < 0.999999) {
        const spq = sp.getWorldQuaternion(new THREE.Quaternion()), lq = spq.clone().invert().multiply(mq).multiply(spq);
        sim.q.premultiply(lq); sim.prev.q.premultiply(lq); sim.v.applyQuaternion(lq); sim.av.applyQuaternion(mq);
      }
      f.v.sync?.();
    }
  }
  const rig = vr?.rig;
  if (!renderer.xr.isPresenting || !rig?.parent) return;
  rig.updateMatrixWorld(true);
  const move = w.matrixWorld.clone().multiply(before.invert());
  const m = move.clone().multiply(rig.matrixWorld);
  rig.parent.matrixWorld.clone().invert().multiply(m).decompose(rig.position, rig.quaternion, rig.scale);
  rig.updateMatrixWorld(true);
  vr.carry(move);
  carryVehicle?.(move);
}
let carryVehicle = null, vehicleGrips = null;   // set once the vehicle is made (it comes later in this file)
// Its own way there (nav.js, #4784 764/765): the room's step test is asked, a few milliseconds a frame, while it
// stands; the way found is walked as a path's points are. The room must not move meanwhile (it is planned in the
// world as it stands).
function planWalk(k) {
  const w = stageSet.world;
  if (!w || !vrm) return;
  w.updateMatrixWorld(true);
  // Worked out in the room's own frame, so the room may turn under it meanwhile (the agent turns to the way as it thinks).
  const from = w.worldToLocal(vrm.scene.getWorldPosition(new THREE.Vector3()));
  k.plan = { t: 0, p: new Planner({ from: { x: from.x, y: from.y, z: from.z }, to: { x: k.to.x, y: from.y, z: k.to.y }, step: stageSet.stepper(), partial: !!k.partial, ...(k.partial ? { cell: 0.75, maxNodes: 16000 } : {}) }) };
  k.plans = (k.plans || 0) + 1;
}
// One frame of it: true while it is still being worked out (the agent stands).
function planTick(k, dt, w) {
  const pl = k.plan;
  pl.t += dt;
  const r = pl.t > (k.partial ? 14 : 8) ? (k.partial ? pl.p.stop() : null) : pl.p.run(renderer.xr.isPresenting ? 4 : 8);
  if (r === 'busy') return true;
  k.plan = null;
  if (!r) { walking = null; vrNote('walk', `${k.label}: no way there on foot (${pl.p.calls} steps tried), went across`); k.arrive(false); return true; }
  if (!r.length) return false;   // the straight line is clear
  let len = 0, last = new THREE.Vector2(-w.position.x, -w.position.z);
  k.via = r.map((q) => { const v = new THREE.Vector2(q.x, q.z); len += v.distanceTo(last); last = v; return v; });
  if (len > 120) { walking = null; vrNote('walk', `${k.label}: ${len.toFixed(0)} m round, too far to walk, went across`); k.arrive(false); return true; }
  while (k.via.length && k.via[k.via.length - 1].distanceTo(k.to) < 0.35) k.via.pop();
  k.passed = 0; k.skips = 0; k.stuck = 0; k.prev = null; k.found = (k.found || 0) + 1;
  vrNote('walk', `${k.label}: round what stands between, ${len.toFixed(1)} m by ${k.via.length} points (${pl.p.calls} steps tried in ${pl.t.toFixed(1)} s): ${k.via.map((v) => `${v.x.toFixed(1)},${v.y.toFixed(1)}`).join(' ')}`);
  return false;
}
function walkTo(x, z, faceRad, arrive, label) {
  if (riding) unride('sent to walk');
  const w = stageSet.world, clip = walkClip();
  if (!clip || RENDER || !w || !vrm || stageSet.doc?.kind === 'equirect' || window.__walkOff) return false;  // __walkOff: tests, stood there at once
  const d = Math.hypot(x + w.position.x, z + w.position.z);
  // By the room's own paths where it has them (#3910 9313): onto the nearest way, along it, off at the place. A way
  // that is no shorter a detour than three times the straight line and 20 m is not taken; nor one for a step or two.
  const route = d >= 3 ? routeOn(stageSet.doc?.paths, [-w.position.x, -w.position.z], [x, z]) : null;
  const by = route && route.length <= d * 3 + 20 ? route : null;
  const far = by ? by.length : d;
  if (far > (by ? 120 : huntWalkLong ? 200 : 80)) return false;   // further than a walk: stood there at once (#4784 597: across the street it never came)
  const via = by ? by.points.map((q) => new THREE.Vector2(q[0], q[1])) : [];
  // The step onto the way and the step off it are not places to stop at when they are where it stands or is going.
  while (via.length && Math.hypot(via[0].x + w.position.x, via[0].y + w.position.z) < 0.35) via.shift();
  while (via.length && via[via.length - 1].distanceTo(new THREE.Vector2(x, z)) < 0.35) via.pop();
  // A short walk is brisk (#4784 817, the owner: "it takes way too long for that sit down operation": 4 s for 2.9 m
  // at a stroll, turning on the spot first and again at the seat): paced to take about a second and a half, at
  // most twice a stroll, turning faster and setting off while still turning.
  const pace = far < 10 ? Math.min(2.5, Math.max(1.6, far / 1.2)) : WALK_SPEED;
  walking = { to: new THREE.Vector2(x, z), face: faceRad, arrive, clip, stuck: 0, label, doc: stageSet.doc, via, passed: 0, pace, t0: performance.now(), partial: huntWalkLong };
  if (!by) planWalk(walking);   // no path of the room's serves: its own way, the straight line first
  vrNote('walk', by ? `to ${label}, ${far.toFixed(1)} m by the path (${via.length} points; ${d.toFixed(1)} m straight)` : `to ${label}, ${d.toFixed(1)} m`);
  pickIdle();
  return true;
}
// NPC enemies (#4784 566): in the room, coming for him (his head in VR, the camera on a screen).
const npcHome = new THREE.Group(); scene.add(npcHome);
// The fight show (the owner, 2026-12-24: "turning on attack mode then exiting the vr and just watching the avatar fend
// off advancing targets while i work nearby ... like a screensaver"): on the page, out of the headset, the enemies come
// for the agent and from round it, he cannot go down, the waves never end, and the view slowly circles the fight.
let fightShow = false, showStopping = false;
const agentHeadAt = () => vrm.scene.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 1.5, 0));
const npcHead = () => (renderer.xr.isPresenting ? new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld) : fightShow && vrm ? agentHeadAt() : camera.getWorldPosition(new THREE.Vector3()));
let npcDoc = null, npcHurt = null;
// The gun a hit's weapon label names (the worn props, then the item's name; or the prop, id, name and class): the
// first of its words that is a prop with a store weapon part that shoots.
// Special rounds (the store's Incendiary, Cryo, Shock, Toxic and Corrosive rounds, and the energy cores of the same
// kinds): loaded in a gun from its menu, their status on each landed hit. The store's own on_hit when the item has one
// (effects.on_hit or weapon.on_hit); else these (dps in the store's HP, a gun's hit about 25). Bullets for a gun that
// fires rounds, a core for an energy gun.
const AMMO_HITS = {
  incendiary: [{ status: 'burn', chance: 1, ignite_hits: 3, heat_s: 4, duration_s: 6, stacks_max: 3, dps: 8, spread_m: 1.5, extinguished_by_water: true }],
  cryo: [{ status: 'freeze', chance: 1, duration_s: 4, stacks_max: 3, slow: 0.45, freeze_at_stacks: 3, frozen_s: 2 }],
  shock: [{ status: 'shock', chance: 0.6, duration_s: 1.5, stacks_max: 1, chain_count: 2, chain_range_m: 5, stun_s: 0.6 }],
  toxic: [{ status: 'poison', chance: 1, duration_s: 6, stacks_max: 3, dps: 4 }],
  corrosive: [{ status: 'corrode', chance: 1, duration_s: 5, stacks_max: 3, dps: 5 }],
};
const ammoKind = (p) => { const m = /^(ammo|core)-([a-z]+)/.exec(p?.item?.def || p?.name || ''); return m && AMMO_HITS[m[2]] ? { family: m[1], kind: m[2] } : null; };
const energyGun = (g) => /plasma|rail|energy|pulse|laser|ion\b|tesla|arc/i.test(`${g?.item?.def || g?.name || ''} ${g?.item?.weapon?.projectile?.kind || ''}`);
const ammoFor = (g) => (g?.item?.weapon && g.item.class === 'ranged' && !/flame|water|grenade|rocket|launcher/i.test(g.item.def || g.name || '')
  ? (state?.props || []).filter((q) => {
    const k = ammoKind(q); if (!k) return false;
    // The store's fits by the gun's family (cores: class energy), else bullets for guns, cores for energy guns.
    const own = Array.isArray(q.item?.attachment?.fits) ? q.item.attachment.fits.filter((f) => f?.class) : [];
    return own.length ? own.some((f) => String(f.class).toLowerCase() === String(g.item.weapon.family || '').toLowerCase()) : (k.family === 'core') === energyGun(g);
  }) : []);
const ammoPicks = (() => { try { return JSON.parse(localStorage.getItem('ammo-picks') || '{}'); } catch { return {}; } })();
const loadedAmmo = (gun) => { const n = ammoPicks[gun]; return n ? (state?.props || []).find((q) => q.name === n) || null : null; };
function loadAmmo(gun, part) {
  if (part) ammoPicks[gun] = part; else delete ammoPicks[gun];
  try { localStorage.setItem('ammo-picks', JSON.stringify(ammoPicks)); } catch { /* kept for this visit */ }
}
function ammoHits(gun) {
  const q = loadedAmmo(gun), k = ammoKind(q);
  if (!k) return [];
  const own = q.item?.attachment?.ammo?.on_hit || q.item?.effects?.on_hit || q.item?.weapon?.on_hit;
  // The store's numbers, with the page's ignite rule on its burn (its schema has none, #3910 10434).
  return Array.isArray(own) && own.length ? own.map((e) => (e?.status === 'burn' && e.ignite_hits == null ? { ...e, ignite_hits: 3, heat_s: 4, extinguished_by_water: e.extinguished_by_water ?? true } : e)) : AMMO_HITS[k.kind];
}
window.__loadAmmo = (gun, part) => { loadAmmo(gun, part || null); return loadedAmmo(gun)?.name || null; };
window.__ammoFor = (gun) => ammoFor((state?.props || []).find((x) => x.name === gun)).map((q) => q.name);
function gunOfLabel(w) {
  for (const t of String(w || '').split(/\s+/)) {
    const item = t && itemSounds.itemOf(t);
    if (item?.weapon && item.class !== 'shield' && item.class !== 'melee') return { prop: t, item };
  }
  return null;
}
const blood = new Blood(() => stageSet.world || scene, { cast: (from, dir, far) => (stageSet.world ? stageSet.cast(from, dir, far) : null) });
// An enemy attack's fx by name (bnb-npc/1 attack fx, #3910 10582): "spores", a drifting cloud of pale cyan and violet
// motes from where it struck, rising and fanning out over about 1.5 s. One pool of points made here and drawn from
// the first frame (an empty draw), so its shader is never built in the middle of a fight.
const npcFxPool = (() => {
  const N = 160, pos = new Float32Array(N * 3), col = new Float32Array(N * 3), geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.PointsMaterial({ size: 0.07, vertexColors: true, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
  const pts = new THREE.Points(geo, mat); pts.frustumCulled = false; pts.userData.ui = true; pts.raycast = () => {};
  geo.setDrawRange(0, 0); scene.add(pts);
  const ps = [];   // {i, v, t, life} in world space (the cloud is the scene's: it drifts where it was let go)
  return {
    pts, ps,
    spores(at) {
      const n = 40;
      for (let k = 0; k < n; k++) {
        if (ps.length >= N) ps.shift();
        const v = new THREE.Vector3((Math.random() - 0.5) * 1.6, 0.4 + Math.random() * 0.9, (Math.random() - 0.5) * 1.6);
        const c = Math.random() < 0.5 ? [0.55, 0.95, 1.0] : [0.8, 0.6, 1.0];
        ps.push({ p: at.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.4, Math.random() * 0.3, (Math.random() - 0.5) * 0.4)), v, t: 0, life: 1.1 + Math.random() * 0.6, c });
      }
    },
    step(dt) {
      if (!ps.length && geo.drawRange.count === 0) return;
      for (let k = ps.length - 1; k >= 0; k--) { const q = ps[k]; q.t += dt; if (q.t > q.life) { ps.splice(k, 1); continue; } q.v.multiplyScalar(1 - 1.2 * dt); q.v.y += 0.15 * dt; q.p.addScaledVector(q.v, dt); }
      ps.forEach((q, k) => { pos.set([q.p.x, q.p.y, q.p.z], k * 3); const f = 1 - q.t / q.life; col.set([q.c[0] * f, q.c[1] * f, q.c[2] * f], k * 3); });
      geo.setDrawRange(0, ps.length); geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
    },
  };
})();
window.__npcFx = () => ({ motes: npcFxPool.ps.length });
window.__blood = () => blood.info();
window.__bloodColor = (id) => { const d = npcs.defs.get(id); return d ? bloodColor(d) : undefined; };
const npcs = new Npcs({
  bleed: (n, at, dir, k) => blood.spray(at, dir, bloodColor(n.def), k),
  // One that goes off on its attack (self_destruct, the drift mine): the blast seen and heard; its damage is npcs' own.
  npcFx: (name, at) => { if (name === 'spores') npcFxPool.spores(at); },
  selfDestruct: (at, rad) => { try { wfx.explode({ w: { explosive: { blast_radius_m: rad } }, prop: '', item: {}, root: null }, at, null, true); } catch { /* the damage stands */ } madeSound('boom'); },
  world: () => stageSet.world || npcHome,
  seaLevel: () => seaLevel(),
  // On-hit statuses (store 0.117.0): the weapon's on_hit and base damage, its sounds, and water that puts out a fire.
  onHit: (w) => { const g = gunOfLabel(w); if (!g) return null; const own = g.item.weapon?.on_hit || [], add = ammoHits(g.prop); return add.length ? [...add, ...own] : own.length ? own : null; },
  medium: (w) => gunOfLabel(w)?.item.weapon?.projectile?.medium || null,
  baseDamage: (w) => gunOfLabel(w)?.item.weapon?.damage?.base,
  sound: (w, a) => { const g = gunOfLabel(w); if (g) itemSounds.play(g.prop, [a]); },
  inWater: (at) => { const t = waterTop(at, at.y); return t != null && t > at.y + 0.1; },
  waterAt: (at) => waterTop(at, at.y + 40),
  owner: npcHead,
  ownerLook: () => (renderer.xr.isPresenting ? lookOf(renderer.xr.getCamera()) : camera.getWorldDirection(new THREE.Vector3())),
  walk: (at, step, feet, body) => (stageSet.world ? stageSet.walk(at, step, feet, false, body) : step),
  stepper: (body) => (stageSet.world ? stageSet.stepper(body) : null),
  clearAir: (at, step, heights, half) => (stageSet.world ? stageSet.clearAir(at, step, heights, half) : true),
  aside: (at, dir, y, half) => (stageSet.world ? stageSet.aside(at, dir, y, half) : null),
  cast: (from, dir, far) => (stageSet.world ? stageSet.cast(from, dir, far) : null),
  warm: (o) => warmUp(o),
  report: (k, t) => vrNote(k, t),
  kill: (k) => { api('POST', '/api/npcs/kill', { ...k, room: stageSet.doc?.id || '', at: Math.floor(Date.now() / 1000) }).then((r) => { if (r?.longest) farKill = r.longest; }).catch(() => {}); fightTally[k.by]?.kills !== undefined && fightTally[k.by].kills++; fightNote('kill', k); if (onWrist()) showWrist(); },
  hit: (k) => { if (fightTally[k.by]) fightTally[k.by].hits++; fightNote('hit', k); },
  spawned: (n) => fightNote('spawn', { by: 'npc', npc: n.def.id }),
  // Between waves: the next one's number and when, on his wrist; the last one done, said so.
  wave: (k, inS, of) => {
    // Survival: the waves he came through, his best kept for this room (BnB #3910 10501, survival v1: no win, best wave).
    if (k && gameMode() === 'survival') { const won = k - 1, best = survivalBest(); if (won > best) { try { localStorage.setItem(survivalKey(), String(won)); } catch { /* */ } if (best) watchNotice('alert', `New best: ${won} waves`); } }
    if (k) watchNotice('alert', `Wave ${k}${of ? ` of ${of}` : ''} in ${Math.round(inS)} s`); else watchNotice('info', `All ${of} waves cleared`);
    if (k) setTimeout(() => waveVehicles(k), (inS + 2) * 1000);
  },
  // Hit: a red flash round his eyes, stronger the harder.
  hurt: (d) => { npcHurt ??= (() => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.25, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff1020, transparent: true, opacity: 0, side: THREE.BackSide, depthTest: false, depthWrite: false })); m.renderOrder = 9999; m.userData.fx = true; scene.add(m); return m; })(); npcHurt.material.opacity = Math.min(0.6, 0.15 + d / 40); if (onWrist()) showWrist(); },
  // Down: the wave starts again in 5 s, and he is back where he came in.
  // Down ends the attack (#4784 601: "you can't stop the things from spawning": it came back by itself each time he
  // went down): the enemies gone, attack mode off and not kept for this room; Start attack begins it again.
  // Down: "You Died", bloody and dripping (the owner, 2026-12-21), for DEATH_MS, then home and the attack over.
  down: () => { if (play.on) play.send({ type: 'down' }); fightNote('down', { by: 'npc' }); if (npcHurt) npcHurt.material.opacity = 0.8; showDeath(); setTimeout(() => { vr?.home?.(); npcAttack(false, true); vrNote('npc', 'you went down: attack over, enemies cleared (Start attack on the watch to go again)'); if (onWrist()) showWrist(); }, DEATH_MS); },
  tracer: (from, to) => wfx.h.fx.flash(from, 0.06, 0xffc060),
  free: (from, dir, far) => npcFree(from, dir, far),
  // A shield in your hand stops what strikes it (the owner, 2026-12-13): the part of the hit that gets through.
  // In a vehicle the hit lands on it (through its armor, attack damage on) and his share is its crew exposure.
  block: (n, dmg) => vehicleShield(n, dmg) * ownerBlock(n),
});
// The fight, for the agent (#4784 590): each spawn, hit, kill and going down, with the tally on each side (shots,
// hits, kills) and the enemies alive, to the page's fight log (GET /agent/v1/npcs/fight). Hits go at most 4 a second.
// The farthest kill on record (#4784 830): on the watch's Enemies page; from the page's kill log.
let farKill = null;
api('GET', '/api/npcs/longest').then((r) => { farKill = r?.longest || null; }).catch(() => {});
const farText = (k) => (k ? `${Math.round(k.distance_m)} m${elevText(k) ? ` (${elevText(k)})` : ''}, ${npcTitle(k.npc)}${k.weapon ? `, ${k.weapon}` : ''}${k.by === 'agent' ? ' (the agent)' : ''}` : 'none yet');
const fightTally = { owner: { shots: 0, hits: 0, kills: 0 }, agent: { shots: 0, hits: 0, kills: 0 } };
let fightHitAt = 0;
// What just happened in the fight, by name and time, for the agent's next turn (the owner, 2026-12-13: "it was
// unable to tell me what it was shooting at, if it hit it, what it just killed, all that is basic combat info").
const fightRecent = [];
function npcTitle(id) { const d = npcs.defs.get(id); return d?.title || id || 'an enemy'; }
function fightWords() {
  const now = performance.now(), live = npcs.live.filter((n) => !n.dead);
  const recent = fightRecent.filter((e) => now - e.t < 120000);
  if (!live.length && !recent.length) return '';
  const ago = (t) => `${Math.max(1, Math.round((now - t) / 1000))} s ago`;
  const head = npcHead(), c = new THREE.Vector3();
  const near = live.map((n) => ({ n, d: n.holder.getWorldPosition(c).distanceTo(head) })).sort((a, b) => a.d - b.d);
  const parts = [];
  if (npcFight?.target && !npcFight.target.dead) {
    const t = npcFight.target, d = t.holder.getWorldPosition(c).distanceTo(head);
    parts.push(`you are shooting at ${npcTitle(t.def.id)} (${Math.round(d)} m from the owner, ${Math.round(Math.max(0, t.hp) * 100)}% health left)`);
  }
  for (const who of ['agent', 'owner']) {
    const mine = recent.filter((e) => e.by === who), hits = mine.filter((e) => e.kind === 'hit'), kills = mine.filter((e) => e.kind === 'kill');
    const name = who === 'agent' ? 'you' : 'the owner';
    const bits = [];
    if (hits.length) bits.push(`hit ${[...new Set(hits.map((e) => npcTitle(e.npc)))].join(', ')} ${hits.length}×, last ${ago(hits[hits.length - 1].t)}`);
    if (kills.length) bits.push(`killed ${kills.map((e) => `${npcTitle(e.npc)}${e.headshot ? ' (headshot)' : ''} ${ago(e.t)}`).join(', ')}`);
    const tl = fightTally[who];
    parts.push(`${name}: ${bits.length ? bits.join('; ') : 'no hits in the last 2 minutes'} (all fight: ${tl.shots} shots, ${tl.hits} hits, ${tl.kills} kills)`);
  }
  if (near.length) {
    const byName = new Map(); for (const x of near) byName.set(npcTitle(x.n.def.id), [...(byName.get(npcTitle(x.n.def.id)) || []), Math.round(x.d)]);
    parts.push(`enemies up: ${[...byName].map(([n, ds]) => `${n}${ds.length > 1 ? ` ×${ds.length}` : ''} (${ds.join(', ')} m)`).join(', ')}`);
  } else parts.push('no enemies up now');
  if (npcs.attack) parts.push(`attack mode wave ${npcs.attack.wave}`);
  const cs = course.state();
  if (cs) parts.push(cs.type === 'race' ? `the owner is racing: ${cs.phase === 'go' ? `checkpoint ${cs.checkpoint} of ${cs.of}, ${courseFmt(cs.t)}` : 'on his way to the start'}` : `the owner is exploring: ${cs.found} of ${cs.of} found, ${courseFmt(cs.t)}`);
  if (npcs.health != null && npcs.health < OWNER_HEALTH) parts.push(`the owner's health ${Math.round(npcs.health)} of ${OWNER_HEALTH}`);
  return `(The fight now: ${parts.join('; ')}.) `;
}
window.__fightWords = () => fightWords();
// The torch's beam put where a test says, as the flashlight would put it (torch.js): on for 2 s.
window.__torchState = () => ({ on: torch.on.value, lit: torch.lit, ahead: Math.round(torch.seen - performance.now()), pos: torch.pos.value.toArray(), progs: (renderer.info.programs || []).filter((p) => /torch/.test(p.cacheKey || '')).map((p) => { const gl = renderer.getContext(), sh = gl.getAttachedShaders(p.program) || []; return sh.map((x) => { const src = gl.getShaderSource(x) || ''; return [src.includes('torchOn'), src.includes('outgoingLight += alb'), src.includes('vTorchW = ')]; }); }) });
window.__torchAt = (pos, dir, on = true, cos) => { if (cos != null) torch.cos.value = cos; torch.pos.value.set(...pos); torch.dir.value.set(...dir).normalize(); torch.lit = on; torch.seen = performance.now() + 2000; };
// The map's sea level, in its own metres: the set's sea_level_y, else the lowest ground under its marks and spawn
// points, where the fight is (not its lowest mesh: Rock Hill's skirt is 372 m down). Worked out once a room.
let seaAt = null;
function seaLevel() {
  const doc = stageSet.doc, w = stageSet.world;
  if (!doc || !w) return null;
  if (Number.isFinite(+doc.sea_level_y) && doc.sea_level_y !== null) return +doc.sea_level_y;
  if (seaAt?.id === doc.id && seaAt.w === w) return seaAt.y;
  w.updateMatrixWorld(true);
  let lo = Infinity;
  for (const p of [...(doc.marks || []), ...(doc.spawns || [])].map((m) => m.position).filter((p) => Array.isArray(p) && p.length === 3)) {
    const top = w.localToWorld(new THREE.Vector3(+p[0], +p[1] + 60, +p[2])), hit = stageSet.cast?.(top, new THREE.Vector3(0, -1, 0), 400);
    const y = hit ? w.worldToLocal(hit.point.clone()).y : +p[1];
    if (Number.isFinite(y) && y < lo) lo = y;
  }
  seaAt = { id: doc.id, w, y: Number.isFinite(lo) ? +lo.toFixed(2) : 0 };
  return seaAt.y;
}
window.__seaLevel = () => seaLevel();
const elevText = (k) => (k?.elev_m != null || k?.rel_elev_m != null ? `${k.elev_m != null ? `${Math.round(k.elev_m)} m up` : ''}${k.elev_m != null && k.rel_elev_m != null ? ', ' : ''}${k.rel_elev_m != null ? `${k.rel_elev_m >= 0 ? '+' : ''}${Math.round(k.rel_elev_m)} m to the shooter` : ''}` : '');
function fightNote(kind, k = {}) {
  const now = performance.now();
  if (['hit', 'kill', 'down'].includes(kind)) { fightRecent.push({ kind, by: k.by, npc: k.npc, headshot: !!k.headshot, t: now }); if (fightRecent.length > 200) fightRecent.splice(0, fightRecent.length - 200); }
  // A talk going on: the voice hears each kill as it happens (no reply asked), so "what did you just kill?" has an answer.
  if (kind === 'kill' && call?.dc?.readyState === 'open') voiceSay(call, { type: 'message', role: 'system', content: [{ type: 'input_text', text: `Fight: ${k.by === 'agent' ? 'you' : 'the owner'} just killed ${npcTitle(k.npc)}${k.headshot ? ' with a headshot' : ''}${k.distance_m != null ? ` at ${Math.round(k.distance_m)} m` : ''}.` }] });
  if (kind === 'hit') { if (now - fightHitAt < 250) return; fightHitAt = now; }
  const live = npcs.live.filter((n) => !n.dead).map((n) => ({ id: n.def.id, title: n.def.title || n.def.id, hp: +Math.max(0, n.hp).toFixed(2), at: n.holder.position.toArray().map((x) => +x.toFixed(1)) }));
  api('POST', '/api/npcs/event', { kind, by: k.by, time_s: k.time_s, npc: k.npc, weapon: k.weapon, hp: k.hp, headshot: k.headshot, distance_m: k.distance_m, elev_m: k.elev_m, shooter_elev_m: k.shooter_elev_m, rel_elev_m: k.rel_elev_m, tally: fightTally, live, health: npcs.health, attack: npcs.attack ? { wave: npcs.attack.wave, made: npcs.attack.made } : null }).catch(() => {});
}
window.__fightTally = () => fightTally;
// How far the room is open from here this way (walls, the tank's glass), at waist height; NPCs and the agent left out.
function npcFree(from, dir, far) {
  const at = from.clone(); at.y -= 0.7;
  const hit = wfx.h.fx.cast(at, dir.clone().normalize(), far, vrm?.scene || null);
  if (!hit) return far;
  for (let x = hit.object; x; x = x.parent) if (x.userData?.npc) return far;
  return hit.distance;
}
// The enemies' own sounds (npcaudio.js): heard where they are, from his head (in VR, first or third person alike).
// (The headset's camera is read as the XR manager set it: its matrixWorld holds the rig; recomputing it loses that.)
const earOf = () => { const xr = renderer.xr.isPresenting, c = xr ? renderer.xr.getCamera() : camera; if (!xr) c.updateMatrixWorld?.(); const e = c.matrixWorld.elements; return { p: new THREE.Vector3(e[12], e[13], e[14]), fwd: new THREE.Vector3(-e[8], -e[9], -e[10]).normalize(), up: new THREE.Vector3(e[4], e[5], e[6]).normalize() }; };
sound.setEar(earOf);   // his ears, for every sound heard from where it is (sound.spot)
// Tests: where his ears are and face; and how loud each ear hears the effects over ms (sfx through a splitter).
window.__earView = () => { const L = sound.ctx?.listener; return L?.positionX ? { p: [L.positionX.value, L.positionY.value, L.positionZ.value], fwd: [L.forwardX.value, L.forwardY.value, L.forwardZ.value], follows: sound.follow?.size || 0 } : null; };
window.__earProbe = (ms = 400) => new Promise((done) => {
  const bus = sound.sfx(); if (!bus) { done(null); return; }
  const ctx = sound.ctx, sp = ctx.createChannelSplitter(2), an = [ctx.createAnalyser(), ctx.createAnalyser()], buf = new Float32Array(2048), sum = [0, 0];
  bus.connect(sp); an.forEach((a, i) => { a.fftSize = 2048; sp.connect(a, i); });
  const t0 = performance.now(), tick = () => { an.forEach((a, i) => { a.getFloatTimeDomainData(buf); for (const v of buf) sum[i] += v * v; });
    if (performance.now() - t0 < ms) setTimeout(tick, 20); else { bus.disconnect(sp); done({ left: +Math.sqrt(sum[0]).toFixed(3), right: +Math.sqrt(sum[1]).toFixed(3) }); } };
  tick();
});
window.__playAt = (prop, action, x, y, z) => itemSounds.play(prop, [action], 0, null, { at: new THREE.Vector3(x, y, z) });
window.__npcVoices = () => npcs.live.map((n) => ({ id: n.def.id, at: n.holder.getWorldPosition(new THREE.Vector3()).toArray(), voices: [...(n.sndV || []), ...Object.values(n.sndLoops || {})].map((v) => [v.pan.positionX.value, v.pan.positionY.value, v.pan.positionZ.value]) }));
const npcAudio = new NpcAudio(sound, {
  world: () => stageSet.world || npcHome,
  ear: earOf,
  surface: () => null,
  report: (k, t) => report(k, t),
});
window.__npcAudio = () => npcAudio.snapshot();
window.__npcs = () => npcs.view();
window.__npcObj = () => npcs;
// Tests: each live one's lowest drawn point against the ground (or water) under it, world metres.
window.__npcSink = () => npcs.live.filter((n) => !n.dead).map((n) => {
  n.body.updateMatrixWorld(true); const b = new THREE.Box3().setFromObject(n.body, true), c = b.getCenter(new THREE.Vector3());
  const npcOf = (o) => { for (let x = o; x; x = x.parent) if (x.userData?.npc || x.userData?.vehicle || x.userData?.ui) return true; return false; };
  waterRay.set(new THREE.Vector3(c.x, b.max.y + 50, c.z), new THREE.Vector3(0, -1, 0)); waterRay.far = 1300;
  const gh = waterRay.intersectObject(stageSet.world, true).find((q) => q.object.visible && !q.object.isSkinnedMesh && !npcOf(q.object) && !watery(q.object));
  const g = gh ? gh.point.y : null, w = waterTop(c, b.max.y);
  const under = Math.max(g ?? -1e9, w ?? -1e9);
  return { id: n.def.id, low: +b.min.y.toFixed(2), top: +b.max.y.toFixed(2), holder: +n.holder.getWorldPosition(new THREE.Vector3()).y.toFixed(2), ground: g == null ? null : +g.toFixed(2), water: w == null ? null : +w.toFixed(2), clear: under < -1e8 ? null : +(b.min.y - under).toFixed(2) };
});
window.__npcFeet = () => npcs.live.map((n) => { const b = new THREE.Box3().setFromObject(n.holder, true), p = n.holder.getWorldPosition(new THREE.Vector3()); return { id: n.def.id, feet: +(b.min.y - p.y).toFixed(2), top: +(b.max.y - p.y).toFixed(2) }; });
window.__setObj = stageSet;
window.__npcsObj = npcs;
// Tests: the on-hit statuses (status.js) on each live NPC, and the running counts.
window.__npcStatus = () => ({ ...npcs.status.snapshot(), live: npcs.live.map((n) => ({ n: n.id, id: n.def.id, dead: !!n.dead, hp: +n.hp.toFixed(3), k: n.stK ?? 1, frozen: +(n.frozen || 0).toFixed(2), stun: +(n.stun || 0).toFixed(2),
  st: Object.fromEntries(Object.entries(n.st || {}).map(([k, s]) => [k, s.stacks])), fx: [...(n.fxs?.keys() || [])], tint: n.tintKey || '1.000,1.000,1.000',
  at: n.holder.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(2)), chest: n.holder.localToWorld(new THREE.Vector3(0, (+n.def.height_m || 1.8) * 0.55, 0)).toArray() })) });
window.__npcClear = () => npcs.clear();
window.__npcHurtOwner = (d) => npcs.hurt(d, null);
window.__npcSpawn = (id, ahead = 6) => npcSpawnAhead(id, ahead).then((n) => !!n);
window.__npcSpawnPoints = () => npcSpawnPoints();
window.__npcPicking = () => !!vr?.picking;
// Attack mode on: its spawn points again, as they are now.
// New spawn points go to the running attack as they are (restarting it reset the waves and his health: a lag and a
// jump, #4784 2026-12-13).
function npcAttackReapply() { if (npcs.attack) npcs.attack.spawns = npcSpawnPoints(); }
window.__npcShoot = (from, dir, weapon = 'pistol') => npcs.shot(new THREE.Vector3(...from), new THREE.Vector3(...dir), 200, weapon);
window.__npcAttack = (on) => npcAttack(on);
window.__npcHead = () => npcHead().toArray();
// The fight's state to the server every 3 s while one is on, and once when it ends (#4784 652): an agent asking
// mid-fight reads the enemies where they are now, not where the last hit or kill left them.
let fightNowAt = 0, fightWasOn = false;
function fightNow() {
  if (RENDER) return;
  const on = npcs.live.length > 0 || !!npcs.attack, t = performance.now();
  if ((on && t - fightNowAt > 3000) || (!on && fightWasOn)) { fightNowAt = t; fightNote('now'); }
  fightWasOn = on;
}
function npcTick(dt) {
  fightNow();
  if (npcDoc !== (stageSet.doc?.id || null)) {
    npcDoc = stageSet.doc?.id || null;
    npcs.clear();
    blood.clear();
    if (npcs.attack) npcAttack(true, true);   // the new room's spawn points
    else if (npcAttackKept()) npcAttack(true, true);
  }
  pm('npc-fight-note');
  npcs.update(dt);
  blood.step(dt); npcFxPool.step(dt);
  shieldMarksTick();
  pm('npcs');
  try { npcAudio.update(dt, npcs.live); } catch (e) { if (!npcAudio.fault) { npcAudio.fault = true; report('npc_sound', `failed: ${e.message}`); } }
  npcAgentFight(dt);
  if (npcHurt) { npcHurt.position.copy(npcHead()); npcHurt.material.opacity = Math.max(0, npcHurt.material.opacity - dt * 1.6); npcHurt.visible = npcHurt.material.opacity > 0.01; }
}
// The agent fights beside him (the owner: "the agent can help shoot too"): holding one of its guns, with enemies
// about and no game on, it turns to the one nearest him, in its gun's aim clip, and fires at its pace; its rounds hit
// as his do, a little less sure. The enemies gone, it turns back to its idle.
let npcFight = null, npcAgentShooting = false;
// Putting things away: no sound of them goes on (#4784 672). Held triggers let go, clip-held flames out, every
// thing's sound still playing stopped.
function hushThings() {
  try { wfx.releaseAll?.(); } catch { /* none */ }
  for (const o of [...clipFlames.keys()]) { try { wfx.trigger(o, false); } catch { /* gone */ } }
  clipFlames.clear();
  if (npcFight?.flaming) { try { wfx.trigger(npcFight.flaming, false); } catch { /* gone */ } npcFight.flaming = null; }
  const n = itemSounds.hush?.() || 0;
  vrNote('put_away', `sounds stopped: ${n}`);
}
window.__hushThings = hushThings;
window.__staleMatrices = () => (stageSet.world ? staleMatrices(stageSet.world) : null);
window.__liveSounds = () => itemSounds.live?.size || 0;
// The hands on a worn gun (tests): each palm from the gun's own grip sockets (grip_main, grip_off), and how far each
// elbow and wrist bends (0: straight).
window.__gripCheck = (n) => {
  const o = motion?.props?.held.get(n)?.obj, hum = vrm?.humanoid;
  if (!o || !hum) return null;
  const P = (b) => hum.getRawBoneNode(b)?.getWorldPosition(new THREE.Vector3());
  const bend = (a, b, c) => (a && b && c ? Math.round(b.clone().sub(a).angleTo(c.clone().sub(b)) * 180 / Math.PI) : null);
  const sock = (k) => o.getObjectByName(k)?.getWorldPosition(new THREE.Vector3());
  const side = (s, k) => {
    const ua = P(`${s}UpperArm`), la = P(`${s}LowerArm`), ha = P(`${s}Hand`), mf = P(`${s}MiddleProximal`), g = sock(k);
    const palm = ha && mf ? ha.clone().lerp(mf, 0.5) : ha;
    return { elbow: bend(ua, la, ha), wrist: bend(la, ha, mf), to_grip_cm: g && palm ? Math.round(palm.distanceTo(g) * 100) : null };
  };
  return { clip: motion.clip?.name || (motion.talkW > 0.5 ? motion.talkName : motion.idleName), right: side('right', 'grip_main'), left: side('left', 'grip_off') };
};
// Tests: the camera beside the body, looking at its chest from the side it faces right of (a gun seen side on).
window.__camSide = (m = 1.6) => { const v = vrm?.scene; if (!v) return false; const c = v.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 1.3, 0)); const right = new THREE.Vector3(-1, 0, 0).applyQuaternion(v.getWorldQuaternion(new THREE.Quaternion())); camera.position.copy(c).addScaledVector(right, m); camera.lookAt(c); if (typeof controls !== 'undefined' && controls?.target) { controls.target.copy(c); controls.update?.(); } return true; };
window.__gunShown = (n) => !!motion?.props?.held.get(n)?.frame?.visible;
window.__agentProps = () => motion?.props || null;   // tests: the agent's held props
window.__itemsPlayed = () => itemSounds.played.map((p) => `${p.prop}:${p.action}`);
// The agent's gun run dry is reloaded, in a fight or after it (#4784 676: "you often leave your gun in the discharged
// and empty position"): the slide locks back on the last round as the real one does, and the reload (its sound, its
// time) brings it forward with a full magazine. BnB #4784 678.
let topUpAt = 0;
function agentGunTopUp() {
  if (performance.now() - topUpAt < 400) return;
  topUpAt = performance.now();
  for (const name of state?.worn || []) {
    const o = motion?.props?.held.get(name)?.obj;
    const wd = o && wfx.of?.(o);
    if (!wd || wd.w.projectile?.kind === 'flame_stream') continue;
    const st = wfx.st(o, wd);
    if (st.rounds <= 0 && !(st.reloading > 0)) { wfx.reload(o); vrNote('reload', `${name}: empty, reloading`); }
  }
}
window.__agentGunTopUp = () => { topUpAt = 0; agentGunTopUp(); };
// Tests: the agent's first gun's rounds (null without one), and emptying it.
const agentGunObj = () => { for (const n of state?.worn || []) { const o = motion?.props?.held.get(n)?.obj, wd = o && wfx.of?.(o); if (wd && wd.w.projectile?.kind !== 'flame_stream') return [o, wd]; } return [null, null]; };
window.__agentGunObj = () => agentGunObj()[0] || null;
window.__agentGunRounds = () => { const [o, wd] = agentGunObj(); return o ? wfx.st(o, wd).rounds : null; };
window.__emptyAgentGun = () => { const [o, wd] = agentGunObj(); if (!o) return false; wfx.st(o, wd).rounds = 0; return true; };
// Only one it can see (#4784 892, the owner: "you're apparently targeting things that don't have a line of sight"):
// nothing of the room between its eyes and the enemy's middle. Looked again at most every 0.4 s an enemy.
function agentSees(n) {
  const now = performance.now();
  if (n.losAt && now - n.losAt < 400) return n.los;
  const w = stageSet.world || npcHome, k = w.getWorldScale(new THREE.Vector3()).y || 1;
  const eye = vrm ? vrm.scene.getWorldPosition(new THREE.Vector3()) : npcHead(); eye.y += 1.45 * k;
  const mid = n.holder.getWorldPosition(new THREE.Vector3()); mid.y += num0(n.def.height_m, 1.8) * 0.5 * k;
  const to = mid.clone().sub(eye), d = to.length(), hit = d > 0.5 ? stageSet.cast?.(eye, to.normalize(), d) : null;
  n.losAt = now; n.los = !hit || hit.distance > d - 0.6;
  return n.los;
}
window.__BoxGeometry = THREE.BoxGeometry;
window.__agentSeesWhy = (i = -1) => { const n = npcs.live.at(i); if (!n) return null; const w = stageSet.world || npcHome, k = w.getWorldScale(new THREE.Vector3()).y || 1; const eye = vrm ? vrm.scene.getWorldPosition(new THREE.Vector3()) : npcHead(); eye.y += 1.45 * k; const mid = n.holder.getWorldPosition(new THREE.Vector3()); mid.y += num0(n.def.height_m, 1.8) * 0.5 * k; const to = mid.clone().sub(eye), d = to.length(), hit = stageSet.cast?.(eye, to.normalize(), d); return { d: +d.toFixed(2), eye: eye.toArray().map((v) => +v.toFixed(2)), mid: mid.toArray().map((v) => +v.toFixed(2)), hit: hit && { at: +hit.distance.toFixed(2), name: hit.object?.name, parent: hit.object?.parent?.name, npc: !!hit.object?.userData?.npc } }; };
window.__agentSees = (i) => { const n = npcs.live.filter((x) => !x.dead)[i]; if (!n) return null; n.losAt = 0; return agentSees(n); };
// Sent after a target (#4784 994, the owner: "to be able to, when ordered, walk your way towards targets and engage,
// such as this one which is off in the building there somewhere"): the agent walks its own way (walkTo, planned round
// what stands between) toward that enemy, the way worked out again as it moves; once it sees it within its gun's
// reach (at most 35 m) it stops there and fights (npcAgentFight takes it first). Down, gone or out of reach on foot:
// it says so and stands. Hold: it stops where it is. Which: the one he points at (his hand's ray in VR, else where he
// looks, within 12 degrees), else one by name, else the nearest to the agent.
let hunt = null;
function huntPick(want) {
  const live = npcs.live.filter((n) => !n.dead && !n.ride);
  if (!live.length) return null;
  if (want && want !== 'nearest' && want !== 'pointed') {
    const k = String(want).toLowerCase().replace(/[^a-z0-9]/g, '');
    const by = live.filter((n) => `${n.def.id}${n.def.title || ''}`.toLowerCase().replace(/[^a-z0-9]/g, '').includes(k));
    if (by.length) return by.sort((a, b) => agentDist(a) - agentDist(b))[0];
  }
  if (want !== 'nearest') {
    const ray = renderer.xr.isPresenting && vr?.aimRay ? vr.aimRay() : null;
    const from = ray?.from || npcHead(), dir = ray?.dir || (renderer.xr.isPresenting ? new THREE.Vector3(0, 0, -1).transformDirection(renderer.xr.getCamera().matrixWorld) : camera.getWorldDirection(new THREE.Vector3()));
    let best = null;
    for (const n of live) { const c = n.holder.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 1, 0)), a = c.clone().sub(from).normalize().angleTo(dir); if (a < 0.21 && (!best || a < best.a)) best = { n, a }; }
    if (best) return best.n;
  }
  return live.sort((a, b) => agentDist(a) - agentDist(b))[0];
}
const agentDist = (n) => (vrm ? n.holder.getWorldPosition(new THREE.Vector3()).distanceTo(vrm.scene.getWorldPosition(new THREE.Vector3())) : 0);
function huntStart(want, by = 'owner') {
  if (!vrm || !stageSet.world) return { ok: false, why: 'no room' };
  const n = huntPick(want);
  if (!n) return { ok: false, why: 'no enemy up to go after' };
  if (riding) unride('sent after an enemy');
  hunt = { n, t: 0, goalAt: null, by, plans: 0 };
  agentGun(true);
  const name = n.def.title || n.def.id;
  vrNote('hunt', `the agent goes after the ${name}, ${agentDist(n).toFixed(0)} m off`);
  fightNote('hunt', { npc: n.def.id, by });
  huntTick(0, true);
  return { ok: true, npc: n.def.id, title: name, distance_m: +agentDist(n).toFixed(1) };
}
function huntStop(why = 'hold') {
  if (!hunt) return { ok: true, was: null };
  const was = hunt.n?.def?.id; hunt = null;
  if (walking?.label?.startsWith('after ')) { walking = null; pickIdle(); }
  vrNote('hunt', `the agent stops (${why})`);
  return { ok: true, was };
}
function huntTick(dt, now = false) {
  if (!hunt) return;
  const n = hunt.n, w = stageSet.world;
  if (!w || !vrm || n.dead || !npcs.live.includes(n)) { huntStop(n.dead ? `the ${n.def.title || n.def.id} is down` : 'it is gone'); return; }
  hunt.t += dt;
  const at = n.holder.getWorldPosition(new THREE.Vector3()), d = agentDist(n);
  const wd = (() => { const g = game.h.agentGun?.(); return g?.obj ? wfx.of?.(g.obj) : null; })(), reach = Math.min(35, gunReach(wd, 35));
  if (d < reach && agentSees(n)) { hunt.seenAt = hunt.t; if (walking?.label?.startsWith('after ')) { walking = null; pickIdle(); vrNote('hunt', `in sight of the ${n.def.title || n.def.id} at ${d.toFixed(0)} m: engaging`); } return; }
  // Engaged, it holds its ground through a moment out of sight (its line flickers past a post or a car): it walks on
  // only when it has not seen it for 2.5 s (it stood walking beside it, never firing, 16 s in the test).
  if (hunt.seenAt != null && hunt.t - hunt.seenAt < 2.5 && d < reach) return;
  // Again where it is now: every 3 s while it walks, and at once when it has stopped.
  const local = w.worldToLocal(at.clone());
  if (!now && walking && hunt.t - (hunt.at || 0) < 3) return;
  if (!now && walking && hunt.goalAt && hunt.goalAt.distanceTo(local) < 2) return;
  hunt.at = hunt.t; hunt.goalAt = local.clone(); hunt.plans++;
  // To it, by its own way (a spot short of it on the straight line was the far side of a wall, where it stood 3 s
  // and never saw it): it stops the moment it has it in sight within reach (above), so it fights from range.
  const me = w.worldToLocal(vrm.scene.getWorldPosition(new THREE.Vector3())), goal = new THREE.Vector2(local.x, local.z).addScaledVector(new THREE.Vector2(me.x - local.x, me.z - local.z).normalize(), 1.2);
  huntWalkLong = true;
  if (hunt.lastStop && hunt.lastStop.distanceTo(new THREE.Vector2(me.x, me.z)) < 1.5 && (hunt.stalls = (hunt.stalls || 0) + 1) >= 2) {
    // Twice to the same spot and still no sight of it: as near as it gets on foot; it waits there, gun up, and goes
    // on once it comes into sight (the engage test above) or is ordered elsewhere.
    if (!hunt.near) { hunt.near = true; vrNote('hunt', `as near the ${n.def.title || n.def.id} as it gets on foot (${d.toFixed(0)} m): waiting for it in sight`); }
    hunt.at = hunt.t + 5; return;
  }
  hunt.lastStop = new THREE.Vector2(me.x, me.z);
  const ok = walkTo(goal.x, goal.y, Math.atan2(local.x - goal.x, local.z - goal.y), (reached) => { if (hunt && reached === false) { vrNote('hunt', `no way to the ${n.def.title || n.def.id} on foot from here`); hunt.failed = (hunt.failed || 0) + 1; if (hunt.failed >= 3) huntStop('no way there'); } }, `after ${n.def.id}`);
  huntWalkLong = false;
  if (!ok && !walking) { vrNote('hunt', `the ${n.def.title || n.def.id} is too far to walk to (${d.toFixed(0)} m)`); huntStop('too far'); }
}
let huntWalkLong = false;
window.__hunt = (want) => huntStart(want);
window.__agentSees = (i = -1) => { const n = npcs.live.at(i); if (!n) return null; n.losAt = 0; return agentSees(n); };
window.__huntStop = () => huntStop();
window.__huntState = () => hunt && { sees: agentSees(hunt.n), tgt: npcFight?.target?.def?.id || null, gun: (() => { const g = game.h.agentGun?.(); return g ? (g.obj ? 'obj' : 'noobj') : null; })(), next: npcFight ? +npcFight.next.toFixed(2) : null, npc: hunt.n.def.id, dead: !!hunt.n.dead, d: +agentDist(hunt.n).toFixed(1), plans: hunt.plans, walking: !!walking, label: walking?.label || null, failed: hunt.failed || 0 };
function npcAgentFight(dt) {
  huntTick(dt);
  agentGunTopUp();
  const live = npcs.live.filter((n) => !n.dead);
  const gun = !game.on && live.length ? game.h.agentGun() : null;
  // The fight over (no enemy up, or the gun put away): every trigger up, and a spun gun's firing body ends too (#4784
  // 714/716: the fire_loop clip stayed the idle, so the minigun came back in the hand and its clip kept shooting).
  if (!gun) { if (npcFight) { if (npcFight.flaming) wfx.trigger(npcFight.flaming, false); if (npcFight.holding) wfx.trigger(npcFight.holding, false); npcFight = null; spinBody(null, false); gameAimAt(null, true); } else if (spinWas) spinBody(null, false); return; }
  npcFight ||= { next: 0 };
  const head = npcHead(), w = stageSet.world || npcHome, c = new THREE.Vector3();
  // As far as its gun reaches (#4784 797, the owner: "you can't shoot at long-range targets with the sniper rifle"):
  // it took on nothing past 40 m and its rounds ended at 60 m, whatever it held, so a Barrett (1800 m in its own
  // definition) never fired at a Destroyer 623 m out. The nearest enemy to him still comes first.
  const wd0 = gun.obj ? wfx.of?.(gun.obj) : null, reach = gunReach(wd0, 40);
  const mine = vrm ? vrm.scene.getWorldPosition(new THREE.Vector3()) : head;
  let best = null;
  // Only one it can see (#4784 892, the owner: "you're apparently targeting things that don't have a line of sight"):
  // nothing of the room between its eyes and the enemy's middle. Looked again at most every 0.4 s an enemy.
  for (const n of live) { n.holder.getWorldPosition(c); const d = c.distanceTo(head); if ((d < 40 || c.distanceTo(mine) < reach) && (!best || d < best.d) && agentSees(n)) best = { n, d, at: c.clone() }; }
  // The one it was sent after comes first once it sees it (#4784 994).
  if (hunt?.n && !hunt.n.dead && live.includes(hunt.n)) { hunt.n.holder.getWorldPosition(c); if (c.distanceTo(mine) < reach && agentSees(hunt.n)) best = { n: hunt.n, d: 0, at: c.clone() }; }
  if (!best && npcFight.target) { npcFight.target = null; if (npcFight.holding) { wfx.trigger(npcFight.holding, false); npcFight.holding = null; } if (npcFight.flaming) { wfx.trigger(npcFight.flaming, false); npcFight.flaming = null; } }
  if (!best) return;
  npcFight.target = best.n;
  // At its body: the biggest of its own hit spheres, where that is now. The point was its feet's place plus 60% of
  // its height, which for a flyer (the Patrol Bot, one small sphere well above its place) is empty air: 21 rounds
  // in a row with no hit (#4784 812, the owner: "you can't seem to hit anything").
  const chest = best.at.clone(); chest.y += num0(best.n.def.height_m, 1.8) * 0.6 * (w.getWorldScale(new THREE.Vector3()).x || 1);
  const box = (best.n.hit || []).reduce((a, b) => (!a || b.r > a.r ? b : a), null);
  if (box) { box.o.getWorldPosition(chest); if (box.up) chest.y += box.up; }
  npcFight.aim = chest;
  gameAimAt(chest);
  if (gun.obj) wfx.aimAt?.(gun.obj, chest);
  npcFight.next -= dt;
  // A grenade is thrown, not fired (#4784 849: she stood with it while the enemies fell to rounds no one saw): its throw
  // clip every few seconds, the grenade leaving her hand at the clip's release, the blast where it lands. With no
  // throw clip, the throw from where she stands.
  if (gun.obj && !wd0 && (itemSounds.itemOf(gun.name)?.weapon?.explosive || itemSounds.itemOf(gun.name)?.explosive)) {
    if (npcFight.next > 0) return;
    const it = itemSounds.itemOf(gun.name) || {};
    const clip = it.handling?.['standing-throw']?.clip || `weapon-${gun.name}-standing-throw`;
    npcFight.next = Math.max(4, num0(it.handling?.['standing-throw']?.duration_s, 3.5) + 1.5);
    fightTally.agent.shots++;
    if ((state?.animations || []).includes(clip) && !refused(clip)) { vrNote('npc', `the agent throws its ${gun.name}`); playGesture(clip, num0(it.handling?.['standing-throw']?.duration_s, 3.5)); }
    else grenades.throwFrom(gun.obj, gun.name, gun.obj.getWorldPosition(new THREE.Vector3()), chest.clone());
    return;
  }
  // A flamethrower is held on, not fired round by round (the owner, 2026-12-12: no flames, only its sound, and too
  // loud): the trigger down while the nearest enemy is in the flame's reach, the stream from its nozzle, up when not.
  const wd = wd0;
  if (wd?.w?.projectile?.kind === 'flame_stream') {
    const from = vrm ? vrm.scene.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 1.4, 0)) : head;
    const reach = num0(wd.w.range_m ?? wd.w.projectile?.range_m, 8);
    const want = chest.distanceTo(from) < reach + 0.5;
    npcFight.from = from; npcFight.chest = chest; npcFight.reach = reach;
    // Pressed again once it is not firing (its fuel ran out and was topped up: a let-go trigger stayed 'flaming').
    if (want && (npcFight.flaming !== gun.obj || !wfx.firing?.has(gun.obj))) { if (npcFight.flaming !== gun.obj) vrNote('npc', 'the agent holds its flame on'); wfx.trigger(gun.obj, false); wfx.trigger(gun.obj, true); npcFight.flaming = gun.obj; }
    else if (!want && npcFight.flaming) { wfx.trigger(npcFight.flaming, false); npcFight.flaming = null; }
    return;
  }
  // A gun that spins up (the minigun, #4784 690: "it's supposed to have the right audio for spooling and then the
  // rapid-fire"): its trigger held down as he holds his, so it spools up, fires at its own rate and spools down; a
  // round at a time it never spun and sounded wrong. Down while an enemy is up, up when none is.
  if (wd?.w?.fire_control?.spin && gun.obj) {
    if (npcFight.holding === gun.obj && !wfx.firing?.has(gun.obj) && wfx.st(gun.obj, wd).rounds > 0) { wfx.trigger(gun.obj, false); wfx.trigger(gun.obj, true); }
    if (npcFight.holding !== gun.obj) {
      if (npcFight.holding) wfx.trigger(npcFight.holding, false);
      wfx.trigger(gun.obj, true); npcFight.holding = gun.obj;
      vrNote('npc', 'the agent holds the trigger down: spooling up');
      spinBody(gun.name, true);
    }
    return;
  }
  if (npcFight.holding) { wfx.trigger(npcFight.holding, false); npcFight.holding = null; spinBody(null, false); }
  if (npcFight.next > 0 || !gun.obj) return;   // the gun shows once its aim clip plays (gameAimAt)
  const it = itemSounds.itemOf(gun.name) || {};
  // At its gun's own pace (#3910 9384, the owner: "you're not able to use full auto on the MAC-10": every gun fired
  // 2.5 rounds a second, whatever it was). The mode the gun is in, else its default: a held trigger (auto) fires the
  // mode's own rounds a second; a pressed one (semi) as fast as a hand presses, three a second at most.
  const fc = wd?.w?.fire_control || {}, mode = fc.modes?.[wfx.st(gun.obj, wd)?.mode] || fc.modes?.[fc.default_mode] || null;
  const rps = mode?.trigger === 'hold' ? Math.min(25, num0(mode.rounds_per_second, 8)) : mode ? Math.min(3, num0(mode.rounds_per_second, 2.5)) : Math.max(0.5, Math.min(8, +(it.stats?.rate || it.stats?.fire_rate || 2.5)));
  npcFight.rps = rps;
  const from = vrm ? vrm.scene.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 1.4, 0)) : head;
  // Every round due since the last frame, a few at most (a slow frame still fires the gun's rate).
  if (npcFight.next < -0.25) npcFight.next = 0;
  for (let k = 0; k < 6 && npcFight.next <= 0; k++) {
    npcFight.next += 1 / rps;
    if (wd && wfx.st(gun.obj, wd).rounds <= 0) { npcFight.next = Math.max(npcFight.next, 0.2); break; }   // empty: the top-up reloads it
    // Its round: the muzzle flash and the sound from its gun, and the hit along its aim at the enemy's chest.
    npcAgentShooting = true;
    try { wfx.shot?.(gun.obj); } finally { npcAgentShooting = false; }
    // Its aim is off by a hand at close range and by no more than a couple of metres far out (a long gun, built for
    // the distance, by less): the same 3 degrees at 600 m was 18 m wide of the mark.
    const dist = chest.distanceTo(from), off = Math.min(0.06, (reach >= 1000 ? 0.7 : 2.4) / Math.max(1, dist));
    const dir = chest.clone().sub(from).normalize().add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(off)).normalize();
    fightTally.agent.shots++;
    npcs.by = 'agent';
    const far = Math.max(60, reach);
    try { npcs.shot(from, dir, far, `${(state?.worn || []).join(' ')} ${it.name || ''}`); } finally { npcs.by = 'owner'; }
    propShot(from, dir, far);
  }
}
const num0 = (v, d) => (Number.isFinite(+v) && +v > 0 ? +v : d);
// How far a gun's round goes: its own definition's range (the store's range_m), never less than d.
function gunReach(wd, d) { return Math.max(d, num0(wd?.w?.range_m ?? wd?.w?.projectile?.range_m, d)); }
window.__npcSpawnAt = (id, x, y, z) => npcSpawnAtWorld(id, new THREE.Vector3(x, y, z)).then((n) => !!n);
window.__npcFight = () => ({ on: !!npcFight, aim: window.__gameAim?.(), holding: !!npcFight?.holding, rps: npcFight?.rps || 0, shots: fightTally.agent.shots });
// Spawned 6 m in front of him, facing him.
// Where enemies come from (the owner, 2026-12-12: "spawning them 5 feet away sucks"): a place he points at with the
// trigger, his own spawn points kept per room, the map's own spawn points (on unless he turns them off); else far
// in front of him, short of a wall.
const npcSpawnKey = () => `avatarx.npcSpawns.${stageSet.doc?.id || 'none'}`, npcMapKey = () => `avatarx.npcMapSpawns.${stageSet.doc?.id || 'none'}`;
function npcOwnSpawns() { try { return JSON.parse(localStorage.getItem(npcSpawnKey()) || '[]').filter((p) => Array.isArray(p) && p.length === 3); } catch { return []; } }
function npcSetOwnSpawns(a) { try { localStorage.setItem(npcSpawnKey(), JSON.stringify(a.slice(-8))); } catch { /* private mode */ } }
function npcMapSpawnsOn() { try { return localStorage.getItem(npcMapKey()) !== '0'; } catch { return true; } }
function npcMapSpawns() { return (stageSet.doc?.spawns || []).filter((s) => !s.tags || s.tags.includes('enemy')); }
// Every spawn point in use, as the room's own {position} (his first, then the map's when on).
function npcSpawnPoints() { return [...npcOwnSpawns().map((p) => ({ position: p, own: true })), ...(npcMapSpawnsOn() ? npcMapSpawns() : [])]; }
function npcSpawnNear(p, said, why) {
  if (!said || !why?.at || !stageSet.world) return [p, said];
  const w = stageSet.world; w.updateMatrixWorld(true);
  const r = Math.min(150, Math.max(15, (why.far || 0) * 0.35));
  let best = null;
  for (const sp of npcMapSpawns()) {
    if (!Array.isArray(sp.position)) continue;
    const at = w.localToWorld(new THREE.Vector3(...sp.position)), d = at.distanceTo(why.at);
    if (d <= r && (!best || d < best.d)) best = { at, d, id: sp.id || '' };
  }
  if (!best) return [p, said];
  vrNote('npc', `${said}: the room's spawn point ${best.id} ${best.d.toFixed(1)} m from it, at ${best.at.toArray().map((n) => n.toFixed(1)).join(', ')}`);
  return [best.at, ''];
}
window.__setSpawns = (a) => { if (stageSet.doc) stageSet.doc.spawns = a; return npcMapSpawns().length; };
window.__npcSpawnNear = (at, far, said) => { const [p, s2] = npcSpawnNear(null, said, { at: new THREE.Vector3(...at), far }); return { at: p ? p.toArray().map((n) => +n.toFixed(2)) : null, said: s2 }; };
function npcSpawnAtWorld(id, atW) {
  const w = stageSet.world || npcHome; w.updateMatrixWorld(true);
  const at = w.worldToLocal(atW.clone()), me = w.worldToLocal(npcHead());
  // Where it came in, beside where he is (#4784 810: the log held the ring's point, never the enemy's).
  vrNote('npc', `spawn ${id} at ${atW.toArray().map((n) => n.toFixed(1)).join(', ')}, ${atW.distanceTo(npcHead()).toFixed(1)} m from him`);
  return npcs.spawn(id, at, Math.atan2(me.x - at.x, me.z - at.z)).catch((e) => { vrNote('npc', e.message); return null; });
}
// Picked with the ray: the trigger on a floor. Off VR (no ray): far in front of him.
// While pointing: a red ring where the ray meets the floor and a line of text over the watch saying what to do;
// after, the Enemies page back open with what changed (the owner, 2026-12-12: "you click a location and nothing
// happened ... confusing").
function npcPick(why, then) {
  if (!vr || !renderer.xr.isPresenting) { then(null); return; }
  vr.pickFar = true;   // anywhere on the map you can point at, any floor of a building
  vr.picking = (p0, said0, why) => {
    vr.pickHint = null; vr.pickFar = false;
    // Where he pointed is no place itself (a steep side, water): the room's own spawn point nearest it, when one
    // is near (#3910 9431: "pointing at the island picks an island spawn"), before any ground found by looking.
    const [p, said] = npcSpawnNear(p0, said0, why);
    // Refused with its reason (#4784 810): water, or a steep side with no level ground near it.
    if (!p && said) { vrNote('npc', `${said}: nothing spawned`); watchNotice('alert', `${said[0].toUpperCase()}${said.slice(1)}. Nothing spawned, try again`); openMenu(npcMenu, 'Enemies'); return; }
    // No floor where he pointed: nothing comes (it came anyway, in front of him at his own height: off a ledge, in
    // the air). The menu is back for another try.
    if (!p) { vrNote('npc', 'no floor where pointed: nothing spawned'); watchNotice('alert', 'No floor where you pointed: nothing spawned, try again'); openMenu(npcMenu, 'Enemies'); return; }
    // Said at once, with how far (#4784 1010: "cant even spawn a single enemy on the arena maps": the bear came 95 m
    // off where he pointed, 24 s later, and nothing said it was on its way).
    const far = p.distanceTo(npcHead());
    watchNotice('info', `${why.replace(/ comes from$/, '')} coming, ${far.toFixed(0)} m away…`); vr?.flashText?.(`${why.replace(/ comes from$/, '')}: ${far.toFixed(0)} m`);
    Promise.resolve(then(p)).then((n) => { if (n) watchNotice('alert', `${n.def?.title || n.def?.id || 'It'} is here, ${far.toFixed(0)} m away`); }).catch(() => {});
    openMenu(npcMenu, 'Enemies');
  };
  vr.pickHint = `${why}: point anywhere, pull the trigger`;
  watchMenuTo(null); vrMenu = null;
  vrNote('npc', `${why}: pointing`);
}
// His spawn points, shown in the room while the Enemies page is open or he is picking: a red ring on the floor and a
// beam up from it, numbered.
const npcMarks = new THREE.Group(); scene.add(npcMarks);
let npcMarksKey = '';
// The radar over the watch (#4784 769): up while enemies are about or attack mode is on, unless he turned it off on the
// Enemies page. With the menu open over the watch it moves to the menu's left, up the arm, as does the small agent
// (#4784 786, 787, the owner: "the radar is gone", "the holo and radar should move to the left when I open up the watch
// instead of disappearing"): both were hidden whenever the menu was open there, and in a fight his menu is open.
const radar = new Radar(scene);
// Where a thing over the watch stands while the watch's menu is open there: to the menu's left (his left as he looks
// at it), past a side page standing there, level with the watch; slot 0 nearest the menu, slot 1 beyond it.
function asideOfMenu(at, slot) {
  if (!vr?.wpanel.visible || vr.pinned) return false;
  vr.wpanel.updateMatrixWorld(true);
  const sc = vr.wpanel.getWorldScale(new THREE.Vector3()).x || 1, w = vr.wpanel.geometry.parameters.width * sc;
  const left = new THREE.Vector3(-1, 0, 0).transformDirection(vr.wpanel.matrixWorld).setY(0);
  if (left.lengthSq() < 1e-6) return false;
  left.normalize();
  const p = vr.wpanel.getWorldPosition(new THREE.Vector3());
  const gap = w / 2 + 0.09 + (vr.sides.length >= 2 ? 0.3 * sc : 0) + slot * 0.12;
  at.set(p.x + left.x * gap, at.y, p.z + left.z * gap);
  return true;
}
const radarOn = () => { try { return localStorage.getItem('avatarx.radar') !== '0'; } catch { return true; } };
function radarTick(dt) {
  const foes = npcs.live.filter((n) => !n.dead);
  // In FPS: the watch's radar flat, top left of the screen (the owner, 2026-12-20), always up while the radar is on.
  flatRadar(dt, fps && renderer.xr.isPresenting && radarOn() ? foes : null);
  const on = !!vr && renderer.xr.isPresenting && radarOn() && !!vr.wristAnchor && (foes.length > 0 || !!npcs.attack) && !fps;
  if (!on) { radar.update(dt, { on: false }); return; }
  const cam = renderer.xr.getCamera(), head = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
  const at = vr.wristAnchor.getWorldPosition(new THREE.Vector3()); at.y += 0.095;
  asideOfMenu(at, 0);
  const targets = foes.map((n) => { const p = n.holder.getWorldPosition(new THREE.Vector3()); if (n.def.flies) p.y += n.flyY || 0; return { p, kind: n.def.boss ? 'boss' : 'enemy' }; });
  if (vrm?.scene.visible) targets.push({ p: vrm.scene.getWorldPosition(new THREE.Vector3()), kind: 'agent' });
  radar.update(dt, { on, at, head, feet: vr.rig.getWorldPosition(new THREE.Vector3()).y, look: lookOf(cam), targets, scale: (stageSet.world || npcHome).getWorldScale(new THREE.Vector3()).x || 1, color: watch.settings?.color });
}
window.__radar = () => radar.view();
// The FPS radar: his look up the screen, he at the middle, rings at thirds of its reach (15 m, growing by steps to
// hold the farthest, as the watch's), a red pip per live enemy (bigger for a boss, a ring when it is above or below
// him by more than 3 m), the agent's in the watch colour, the sweep going round.
const FLAT_STEPS = [15, 30, 60, 120, 250, 500, 1000];
const flatR = { el: null, range: 15, t: 0, shown: [] };
function flatRadar(dt, foes) {
  const hud = document.getElementById('fps-hud');
  if (!foes || !hud) { if (flatR.el) flatR.el.hidden = true; flatR.shown = []; return; }
  if (!flatR.el || !flatR.el.isConnected) { const c = document.createElement('canvas'); c.className = 'fps-radar'; c.width = c.height = 300; hud.appendChild(c); flatR.el = c; }
  const c = flatR.el; c.hidden = false; flatR.t += dt;
  const cam = renderer.xr.getCamera(), head = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
  // In third person the screen shows the chase view: at the wheel that looks along the vehicle, so the radar turns with
  // it, not with his head (the owner, 2026-12-21: "moving my mouse while driving left or right makes my radar spin").
  const look = fps?.chase() && chaseLook && performance.now() - chaseLook.at < 500 ? chaseLook.dir : lookOf(cam);
  const sc = (stageSet.world || npcHome).getWorldScale(new THREE.Vector3()).x || 1;
  const yaw = Math.atan2(look.x, look.z);
  const pts = foes.map((n) => { const p = n.holder.getWorldPosition(new THREE.Vector3()); if (n.def.flies) p.y += n.flyY || 0; return { p, kind: n.def.boss ? 'boss' : 'enemy' }; });
  if (vrm?.scene.visible && !riding) pts.push({ p: vrm.scene.getWorldPosition(new THREE.Vector3()), kind: 'agent' });
  const far = Math.max(0, ...pts.map((t) => Math.hypot(t.p.x - head.x, t.p.z - head.z) / sc));
  const want = FLAT_STEPS.find((s) => far <= s) || FLAT_STEPS[FLAT_STEPS.length - 1];
  flatR.range = want > flatR.range || far < flatR.range * 0.45 ? want : flatR.range;
  const g = c.getContext('2d'), W = c.width, M = W / 2, R = M - 16, col = watch.settings?.color || '#7fe3ff';
  g.clearRect(0, 0, W, W);
  g.fillStyle = 'rgba(16,23,38,0.72)'; g.beginPath(); g.arc(M, M, R + 10, 0, 7); g.fill();
  g.strokeStyle = col; g.globalAlpha = 0.9; g.lineWidth = 2.5; g.beginPath(); g.arc(M, M, R, 0, 7); g.stroke();
  g.globalAlpha = 0.4; g.lineWidth = 1.5;
  for (const k of [1 / 3, 2 / 3]) { g.beginPath(); g.arc(M, M, R * k, 0, 7); g.stroke(); }
  g.beginPath(); g.moveTo(M - R, M); g.lineTo(M + R, M); g.moveTo(M, M - R); g.lineTo(M, M + R); g.stroke();
  const sw = flatR.t * 2.2; g.globalAlpha = 0.22; g.fillStyle = col; g.beginPath(); g.moveTo(M, M); g.arc(M, M, R, sw, sw + 0.7); g.fill();
  g.globalAlpha = 1;
  flatR.shown = [];
  for (const t of pts) {
    // Room bearings turned so his look is up: a thing ahead of him is above the middle.
    const dx = (t.p.x - head.x) / sc, dz = (t.p.z - head.z) / sc, dist = Math.hypot(dx, dz);
    const a = Math.atan2(dx, dz) - yaw, r = Math.min(1, dist / flatR.range) * R;
    const x = M - Math.sin(a) * r, y = M - Math.cos(a) * r, dy = (t.p.y - head.y) / sc;
    g.fillStyle = t.kind === 'agent' ? col : '#ff3b4d'; g.beginPath(); g.arc(x, y, t.kind === 'boss' ? 11 : 7, 0, 7); g.fill();
    if (Math.abs(dy) > 3) { g.strokeStyle = g.fillStyle; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 12, 0, 7); g.stroke(); }
    flatR.shown.push({ kind: t.kind, x: +((x - M) / R).toFixed(2), y: +((M - y) / R).toFixed(2), m: +dist.toFixed(1) });
  }
  // He: an arrow up the middle.
  g.fillStyle = '#fff'; g.beginPath(); g.moveTo(M, M - 13); g.lineTo(M - 8, M + 9); g.lineTo(M + 8, M + 9); g.closePath(); g.fill();
  g.fillStyle = '#eee'; g.font = '600 22px system-ui, sans-serif'; g.textAlign = 'center'; g.fillText(`${flatR.range} m`, M, W - 4);
}
window.__fpsRadar = () => ({ shown: !!flatR.el && !flatR.el.hidden, range_m: flatR.range, pips: flatR.shown });
// Holo on the page's own watch (#4784 770: "the 3D spinning model that's in the VR watch - have it also be able to do
// that in this one too, so that I get the full-size model and then if I turn that on I get the one that's on my
// wrist"): a small copy of the agent over the watch, turning, in the pose and face the full-size one has now. A copy
// of the scene's nodes that shares its meshes and materials; every node's place and every mesh's face are read from
// the real one each frame (so its clips, its hair's sway and what it holds show too). Off until turned on.
// Weather round the agent (#4784 984): snow, rain, a storm or embers, his choice from the watch, kept between visits.
// The full-size body has its column, the small copy over the watch its own.
const weather = new Weather((at, life) => wfx.flashAt(at, life)), miniWeather = new Weather();
const weatherKind = () => { try { const k = localStorage.getItem('avatarx.weather'); return WEATHERS.includes(k) ? k : 'off'; } catch { return 'off'; } };
function setWeather(k) {
  try { localStorage.setItem('avatarx.weather', k); } catch { /* private mode: for this visit only */ }
  report('watch_hud', `weather ${k}`);
}
function nextWeather() { setWeather(WEATHERS[(WEATHERS.indexOf(weatherKind()) + 1) % WEATHERS.length]); }
const weatherItem = () => ({ label: 'Weather', icon: 'gear', caption: WEATHER_LABEL[weatherKind()], on: weatherKind() !== 'off', fn: nextWeather });
function weatherTick(dt) {
  const k = weatherKind();
  if (!weather.group.parent) scene.add(weather.group);
  weather.set(k); miniWeather.set(k);
  const body = vrm?.scene, shown = !!body && body.visible && body.parent != null;
  const at = shown ? body.getWorldPosition(new THREE.Vector3()) : null, sc = shown ? body.getWorldScale(new THREE.Vector3()).y : 1;
  weather.step(dt, at, sc * ((sizedRest?.v === vrm && sizedRest.h) || 1.6) / 1.6, shown);
  if (mini && miniWeather.group.parent !== mini.root) mini.root.add(miniWeather.group);
  miniWeather.step(dt, null, ((sizedRest?.v === vrm && sizedRest.h) || 1.6) / 1.6, !!mini?.root.visible);
}
window.__homeWeather = () => homeItems('wrist').find((x) => x.label === 'Weather');
window.__weatherGroup = () => weather.group;
window.__agentFeet = () => (vrm?.scene ? vrm.scene.getWorldPosition(new THREE.Vector3()).toArray() : null);
window.__weather = (k) => { if (k) setWeather(k); weatherTick(0); return { kind: weatherKind(), main: weather.snapshot(), mini: miniWeather.snapshot() }; };
let mini = null;
const miniOn = () => { try { return localStorage.getItem('avatarx.holo') === '1'; } catch { return false; } };
function miniTick(dt) {
  const on = !!vr && renderer.xr.isPresenting && !HOLO && miniOn() && !!vrm?.scene && !!vr.wristAnchor;
  if (!on) { if (mini) mini.root.visible = false; return; }
  // Not the look-at proxy a clip puts in the scene (three-vrm-animation's VRMLookAtQuaternionProxy): a copy of it has
  // no body to turn the eyes of and throws when its turn is set, on every frame (the owner, 2026-12-17: "I hit the
  // Holo button on the watch and everything crashed", black after a reload too, Holo being kept on). It is taken out
  // of the scene while the copy is made, and never counted.
  const proxy = (o) => o.type === 'VRMLookAtQuaternionProxy' || 'vrmLookAt' in o;
  let n = 0; vrm.scene.traverse((o) => { if (!proxy(o)) n++; });
  if (!mini || mini.src !== vrm.scene || mini.n !== n) {
    mini?.root.traverse((o) => { for (const m of [].concat(o.material || [])) if (m.userData?.miniCopy) m.dispose(); });
    mini?.root.removeFromParent();
    const out = []; vrm.scene.traverse((o) => { if (proxy(o) && o.parent) out.push([o, o.parent]); });
    for (const [o] of out) o.removeFromParent();
    let copy; const root = new THREE.Group(), a = [], b = [];
    try { copy = cloneSkinned(vrm.scene); vrm.scene.traverse((o) => a.push(o)); } finally { for (const [o, par] of out) par.add(o); }
    copy.traverse((o) => b.push(o));
    copy.position.set(0, 0, 0); copy.quaternion.identity(); copy.scale.setScalar(1);
    for (let i = 0; i < b.length; i++) {
      const o = b[i]; o.userData = { ...o.userData, ui: true }; o.raycast = () => {}; o.frustumCulled = false; o.castShadow = false;
      if (o.isMesh && a[i]?.morphTargetInfluences) o.morphTargetInfluences = a[i].morphTargetInfluences;
      // Cut-out cloth (alpha tested at 0.5) at a tenth of its size reads its texture's small, blurred levels, where the
      // cloth's edge pixels average under the cut and go: the skin under it showed through (#4784 1013, the owner:
      // "skin's showing through outfit so it looks weird"). Its own copy, cut at 0.2.
      if (o.isMesh) {
        const fix = (m) => { if (!m || !(m.alphaTest > 0.2)) return m; const c = m.clone(); c.alphaTest = 0.2; c.userData.miniCopy = true; return c; };
        o.material = Array.isArray(o.material) ? o.material.map(fix) : fix(o.material);
      }
    }
    root.add(copy); scene.add(root);
    mini = { src: vrm.scene, n, root, pairs: a.map((x, i) => [x, b[i]]).slice(1).filter(([x, y]) => x && y), turn: mini?.turn || 0 };
  }
  for (const [x, y] of mini.pairs) { y.position.copy(x.position); y.quaternion.copy(x.quaternion); y.scale.copy(x.scale); y.visible = x.visible; }
  const tall = (sizedRest?.v === vrm && sizedRest.h) || 1.5, at = vr.wristAnchor.getWorldPosition(new THREE.Vector3());
  // Beside the radar when that is up too (to his right of it), else over the watch.
  if (asideOfMenu(at, radar.group.visible ? 1 : 0)) { /* to the menu's left, beyond the radar when that is up */ }
  else if (radar.group.visible) { const f = lookOf(renderer.xr.getCamera()); at.add(new THREE.Vector3(-f.z, 0, f.x).normalize().multiplyScalar(0.1)); }
  at.y += 0.045;
  mini.turn += dt * 0.7;
  mini.root.visible = true; mini.root.position.copy(at); mini.root.rotation.y = mini.turn; mini.root.scale.setScalar(0.13 / tall);
}
// Tests: a clip made for this body (a VRM animation puts its look-at proxy in the scene), and how many proxies it has.
window.__boneClip = (n) => motion.boneClip(n).then(() => { let k = 0; vrm.scene.traverse((o) => { if (o.type === 'VRMLookAtQuaternionProxy') k++; }); return k; });
window.__mini = () => (mini ? { shown: mini.root.visible, at: mini.root.position.toArray().map((v) => +v.toFixed(3)), scale: +mini.root.scale.x.toFixed(4), turn: +mini.turn.toFixed(2), nodes: mini.pairs.length,
  tall_m: +(mini.root.scale.x * ((sizedRest?.v === vrm && sizedRest.h) || 1.5)).toFixed(3), head_up_m: +((mini.pairs.find(([x]) => /head/i.test(x.name))?.[1].getWorldPosition(new THREE.Vector3()).y ?? 0) - mini.root.position.y).toFixed(3) } : { shown: false });
function npcMarksTick() {
  const show = !!vr && renderer.xr.isPresenting && (!!vr.picking || vr.sides?.some((sd) => sd.stack?.[0]?.title?.match?.(/^(Enemies|Spawn points)$/) || false) || vr.wristMenu?.title?.match?.(/^(Enemies|Spawn points)$/) || false || wristStack?.[wristStack.length - 1]?.title?.match?.(/^(Enemies|Spawn points)$/) || false);
  // His own (red, numbered) and, while they are in use, the map's (orange, lettered).
  const pts = show ? [...npcOwnSpawns().map((p) => ({ p, own: true })), ...(npcMapSpawnsOn() ? npcMapSpawns().map((m) => ({ p: m.position, own: false })) : [])] : [];
  const key = JSON.stringify([pts, stageSet.doc?.id]);
  npcMarks.visible = show;
  if (key !== npcMarksKey) {
    npcMarksKey = key;
    for (const m of [...npcMarks.children]) { m.traverse((o) => o.geometry?.dispose()); m.removeFromParent(); }
    const w = stageSet.world || npcHome; w.updateMatrixWorld(true);
    let mine = 0, map = 0;
    pts.forEach(({ p, own }) => {
      const col = own ? 0xff3b4d : 0xff9a1f, css = own ? '#ff3b4d' : '#ff9a1f', i = own ? mine++ : map++;
      const g = new THREE.Group();
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.35, 0.45, 40), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }));
      ring.rotation.x = -Math.PI / 2; ring.position.y = 0.02;
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.2, 10, 1, true), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.35, depthWrite: false, toneMapped: false }));
      beam.position.y = 1.1;
      const c = document.createElement('canvas'); c.width = c.height = 128; const x = c.getContext('2d');
      x.fillStyle = css; x.beginPath(); x.arc(64, 64, 60, 0, Math.PI * 2); x.fill(); x.fillStyle = '#fff'; x.font = 'bold 80px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(own ? String(i + 1) : String.fromCharCode(65 + (i % 26)), 64, 68);
      const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, toneMapped: false })); tag.scale.setScalar(0.3); tag.position.y = 2.35;
      g.add(ring, beam, tag);
      g.position.copy(w.localToWorld(new THREE.Vector3(...p.map((v) => +v || 0))));
      g.userData.ui = true; g.traverse((o) => { o.userData.ui = true; o.raycast = () => {}; });
      npcMarks.add(g);
    });
  }
}
window.__npcMarks = () => ({ shown: npcMarks.visible, n: npcMarks.children.length });
// The agent's spawn, or one with no place picked: a spawn point at least 4 m off (one at random), else far ahead.
function npcSpawnSomewhere(id, i = 0) {
  const w = stageSet.world || npcHome; w.updateMatrixWorld(true);
  const me = w.worldToLocal(npcHead()); me.y = 0;
  const pts = npcSpawnPoints().map((s) => new THREE.Vector3(...s.position.map((v) => +v || 0))).filter((p) => p.distanceTo(me) >= 4);
  if (pts.length) return npcSpawnAtWorld(id, w.localToWorld(pts[(Math.floor(Math.random() * pts.length) + i) % pts.length].clone()));
  return npcSpawnAhead(id, 12 + i * 1.5);
}
function npcSpawnAhead(id, ahead = 12) {
  const w = stageSet.world || npcHome, head = npcHead(), f = renderer.xr.isPresenting ? lookOf(renderer.xr.getCamera()) : camera.getWorldDirection(new THREE.Vector3()); f.y = 0;
  if (f.lengthSq() < 1e-6) f.set(0, 0, -1);
  ahead = Math.max(1.5, Math.min(ahead, npcFree(head, f.normalize(), ahead + 0.6) - 0.6));   // short of a wall
  const floor = vrm ? vrm.scene.getWorldPosition(new THREE.Vector3()).y : 0;
  let atW = head.clone().addScaledVector(f, ahead); atW.y = floor;   // on the agent's floor; the walk keeps it on the room's
  // On ground, never in the air (#3910 9416, the owner on a ledge 118 m over a lake: "it just spawns in the air above
  // the water"): the floor under that point, within 3 m of his own; none there, nearer to him until there is.
  if (stageSet.world && stageSet.doc) {
    for (const d of [ahead, ahead * 0.75, ahead * 0.5, 4, 2.5, 1.5].filter((x, i) => i === 0 || x < ahead)) {
      const p = head.clone().addScaledVector(f, d), hit = groundHit(p.clone().setY(floor + 1.2), floor);
      if (hit && hit.point.y > floor - 3) { atW = p.setY(hit.point.y); if (d !== ahead) vrNote('npc', `no ground ${ahead.toFixed(0)} m ahead: put ${d.toFixed(1)} m ahead`); break; }
    }
  }
  w.updateMatrixWorld(true);
  const at = w.worldToLocal(atW.clone()), me = w.worldToLocal(head.clone());
  return npcs.spawn(id, at, Math.atan2(me.x - at.x, me.z - at.z)).catch((e) => { vrNote('npc', e.message); return null; });
}
// Attack from NPCs, kept on or off per room (the owner: turned on from the watch, on maps like Pripyat).
const npcKey = () => `avatarx.npcAttack.${stageSet.doc?.id || 'none'}`;
function npcAttackKept() { try { return localStorage.getItem(npcKey()) === '1'; } catch { return false; } }
// Which enemies attack, kept per room (#4784 882): this map's list, and any wave's own; a wave with none of its own
// takes the map's, the map with none the room's attack_mode list.
const waveKey = () => `avatarx.npcWaves.${stageSet.doc?.id || 'none'}`;
function wavePlan() { try { const p = JSON.parse(localStorage.getItem(waveKey()) || '{}'); return p && typeof p === 'object' ? p : {}; } catch { return {}; } }
function setWavePlan(p) { try { localStorage.setItem(waveKey(), JSON.stringify(p)); } catch { /* private mode */ } }
const waveMap = () => (wavePlan().map?.length ? wavePlan().map : null);
// Every enemy a fight here may send: the map's list (or the room's), and each wave's own, as the attack resolves them
// (a pack or a tag is its enemies; none chosen is all of them). All of them are made ready before they come: the room's
// list alone was, and the ones only a wave named loaded mid-fight (#4784 905: 30 s frames in the Forest Arena).
function fightIds() {
  const am = stageSet.doc?.attack_mode || {}, out = new Set();
  for (const l of [waveMap() || am.npcs || [], ...Object.values(wavePlan().waves || {})]) for (const d of npcs.pickDefs(l)) out.add(d.id);
  return [...out];
}
window.__fightIds = () => fightIds();
function waveIds(k) { const p = wavePlan(); return k ? p.waves?.[k] || null : p.map || null; }
function setWaveIds(k, ids) {
  const p = wavePlan();
  if (k) { p.waves = p.waves || {}; if (ids?.length) p.waves[k] = ids; else delete p.waves[k]; } else if (ids?.length) p.map = ids; else delete p.map;
  setWavePlan(p);
  // A running attack: the map's list counts from the next one in (a wave's own is read as each comes).
  if (npcs.attack && !k) npcs.attack.npcs = npcs.pickDefs(ids?.length ? ids : stageSet.doc?.attack_mode?.npcs || []);
}
const defName = (id) => { const d = npcs.defs.get(id); return d?.title || d?.pack?.title || id; };
const idsText = (ids) => (ids?.length ? (ids.length > 3 ? `${ids.slice(0, 2).map(defName).join(', ')} +${ids.length - 2}` : ids.map(defName).join(', ')) : '');
// The pages: the map's list, then wave by wave (as many as the attack has, or the first three and one more).
function wavesPage() {
  const am = stageSet.doc?.attack_mode || {}, p = wavePlan(), set = Object.keys(p.waves || {}).map(Number);
  const n = +am.waves || Math.max(3, ...set, 0) + 1;
  return [
    { label: 'This map', icon: 'room', on: !!p.map?.length, caption: p.map?.length ? idsText(p.map) : am.npcs?.length ? `the map's own: ${idsText(am.npcs)}` : 'every enemy you have', fn: () => openMenu(() => wavePick(0), 'This map: enemies') },
    ...Array.from({ length: Math.min(n, 12) }, (_, i) => i + 1).map((k) => ({ label: `Wave ${k}`, icon: 'sword', on: !!p.waves?.[k]?.length,
      caption: p.waves?.[k]?.length ? idsText(p.waves[k]) : 'as the map', fn: () => openMenu(() => wavePick(k), `Wave ${k}: enemies`) })),
    ...(p.map || set.length ? [{ label: 'Clear choices', icon: 'trash', caption: 'back to the map\'s own', fn: () => { setWavePlan({}); if (npcs.attack) npcs.attack.npcs = npcs.pickDefs(am.npcs || []); watchNotice('alert', 'Enemy choices cleared for this map'); if (onWrist()) showWrist(); } }] : []),
    { label: 'Back', fn: () => openMenu(npcMenu, 'Enemies') },
  ];
}
// One list (k 0: the map's): each enemy, and each pack whole, in or out with a tap.
function wavePick(k, pack) {
  const ids = waveIds(k) || [], list = [...npcs.defs.values()].filter((d) => d.kind !== 'target');
  const flip = (id) => { const on = ids.includes(id); setWaveIds(k, on ? ids.filter((x) => x !== id) : [...ids, id]); openMenu(() => wavePick(k, pack), k ? `Wave ${k}: enemies` : 'This map: enemies'); };
  const row = (d) => ({ icon: 'sword', image: npcThumb(d), label: d.title || d.id, on: ids.includes(d.id), badge: ids.includes(d.id) ? 'in' : '', caption: ids.includes(d.id) ? 'in: tap to take out' : d.boss ? 'boss' : '', fn: () => flip(d.id) });
  if (pack) return [{ label: `All ${pack.title || pack.id}`, icon: 'sword', on: ids.includes(pack.id), caption: ids.includes(pack.id) ? 'the whole pack is in' : 'the whole pack', fn: () => flip(pack.id) },
    ...list.filter((d) => d.pack?.id === pack.id).map(row), { label: 'Back', fn: () => openMenu(() => wavePick(k), k ? `Wave ${k}: enemies` : 'This map: enemies') }];
  const packs = [...new Map(list.filter((d) => d.pack?.id).map((d) => [d.pack.id, d.pack])).values()];
  return [
    { label: ids.length ? `${ids.length} chosen` : 'None chosen', icon: 'list', caption: ids.length ? 'only these come' : k ? 'this wave is as the map' : 'the map\'s own come', fn: () => {} },
    ...packs.map((pk) => { const n = list.filter((d) => d.pack?.id === pk.id && ids.includes(d.id)).length + (ids.includes(pk.id) ? 1 : 0);
      return { icon: 'sword', label: pk.title || pk.id, on: n > 0, caption: ids.includes(pk.id) ? 'whole pack in' : n ? `${n} in` : 'pack', fn: () => openMenu(() => wavePick(k, pk), pk.title || pk.id) }; }),
    ...list.filter((d) => !d.pack?.id).map(row),
    ...(ids.length ? [{ label: 'Clear', icon: 'trash', caption: k ? 'as the map again' : 'the map\'s own again', fn: () => { setWaveIds(k, []); openMenu(() => wavePick(k), k ? `Wave ${k}: enemies` : 'This map: enemies'); } }] : []),
    { label: 'Back', fn: () => openMenu(wavesPage, 'Which enemies') },
  ];
}
window.__wavePlan = () => wavePlan();
window.__setWave = (k, ids) => setWaveIds(k, ids);
window.__wavesPage = () => wavesPage().map((x) => `${x.label} | ${x.caption || ''}`);
function setFightShow(on) {
  if (on && !npcs.defs.size) { vrNote('npc', 'fight show: no enemies on this page yet'); return false; }
  fightShow = !!on;
  if (fightShow) { if (!npcs.attack && !npcAttack(true, false, 'owner')) { fightShow = false; return false; } npcs.health = 1e9; }
  else { npcAttack(false); npcs.health = OWNER_HEALTH; }
  if (controls) { controls.autoRotate = fightShow; controls.autoRotateSpeed = 0.6; }
  if ($('show')) { $('show').textContent = fightShow ? 'Stop show' : 'Fight show'; $('show').setAttribute('aria-pressed', String(fightShow)); }
  vrNote('npc', `fight show ${fightShow ? 'on: the agent holds them off, you watch' : 'off: enemies cleared'}`);
  return fightShow;
}
window.__controlsObj = controls;
window.__fightShow = (on) => (on === undefined ? fightShow : setFightShow(on));
$('show')?.addEventListener('click', () => setFightShow(!fightShow));
// Play modes ("experiences", BnB #3910 10501: every mode on every map). The page's own: attack (waves that end) and
// survival (no end, each wave harder, an intermission between, the best wave kept). The store's catalogue (synced by
// its plugin to /api/experiences) adds names, rules and the modes a room's experiences block supports; a type the page
// cannot run yet shows as coming, never as a broken button.
const PAGE_MODES = ['attack', 'survival', 'race', 'explore'];
const COURSE_MODES = ['race', 'explore'];
const MODE_NAMES = { attack: 'Attack', survival: 'Survival', tower_defense: 'Tower defense', escape: 'Escape', capture: 'Capture', race: 'Race', explore: 'Explore', media: 'Media' };
let expCatalog = { types: [] };
function loadExperiences() { fetch('/api/experiences').then((r) => (r.ok ? r.json() : null)).then((v) => { if (v && Array.isArray(v.types)) expCatalog = v; }).catch(() => {}); }
loadExperiences();
const bestKey = (t) => `avatarx.${t}.best.${stageSet.doc?.id || 'room'}`;
const course = new Course({
  scene,
  world: () => stageSet.world || null,
  // (His head from the headset camera's matrix as drawn: getWorldPosition would rebuild it without the headset's pose.)
  me: () => (vehicle?.driving && vehicle.g ? vehicle.g.getWorldPosition(new THREE.Vector3()) : renderer.xr.isPresenting ? new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld) : null),
  note: (k, t) => vrNote(k, t),
  toast: (t, ms) => { fps?.toast(t, ms); vr?.flashText?.(t); watchNotice('alert', t); },
  best: (t) => { try { return +localStorage.getItem(bestKey(t)) || 0; } catch { return 0; } },
  setBest: (t, v) => { try { localStorage.setItem(bestKey(t), String(v)); } catch { /* private mode */ } },
  warm: (o) => warmUp(o),
  done: (t, how, s) => fightNote(`${t}_${how}`, { by: 'owner', time_s: s }),
});
window.__course = () => course.state();
window.__coursePlan = (t) => Course.plan(stageSet.doc, t);
const modeKey = () => `avatarx.mode.${stageSet.doc?.id || 'room'}`;
function gameMode() { let m = null; try { m = localStorage.getItem(modeKey()); } catch { /* */ } return PAGE_MODES.includes(m) ? m : 'attack'; }
const modeRules = (t) => ({ ...(expCatalog.types.find((x) => x.type === t)?.rules || {}), ...((stageSet.doc?.experiences?.supports || []).find((x) => x.type === t)?.overrides || {}) });
const survivalKey = () => `avatarx.survival.best.${stageSet.doc?.id || 'room'}`;
function survivalBest() { try { return +localStorage.getItem(survivalKey()) || 0; } catch { return 0; } }
// The modes this room offers: the page's own wherever enemies can come (attack mode's spawns), and the ones the room's
// experiences block names that the page cannot run yet, marked so.
function modesHere() {
  const can = npcSpawnPoints().length > 0 || !!stageSet.doc?.attack_mode || npcs.defs.size > 0;
  const named = (stageSet.doc?.experiences?.supports || []).map((x) => x.type).filter((t) => !PAGE_MODES.includes(t));
  const fights = PAGE_MODES.filter((t) => !COURSE_MODES.includes(t)), courses = COURSE_MODES.filter((t) => Course.plan(stageSet.doc, t));
  return [...(can ? fights : []).map((t) => ({ type: t, ready: true })), ...courses.map((t) => ({ type: t, ready: true })), ...[...new Set(named)].map((t) => ({ type: t, ready: false }))];
}
function setPlayMode(t, start = false, by = 'owner') {
  if (!PAGE_MODES.includes(t)) return { ok: false, why: `${MODE_NAMES[t] || t} is not on this page yet` };
  // A race or explore: its course from the map (none: not on this map), begun now; the fight stops for it.
  if (COURSE_MODES.includes(t)) {
    const plan = Course.plan(stageSet.doc, t);
    if (!plan) return { ok: false, why: `this map has no ${MODE_NAMES[t]} course` };
    try { localStorage.setItem(modeKey(), t); } catch { /* */ }
    if (npcs.attack) npcAttack(false, true, by);
    course.begin({ ...plan, room: stageSet.doc?.id }, modeRules(t));
    vrNote('npc', `mode ${t}${by === 'agent' ? ' (the agent)' : ''}`);
    return { ok: true };
  }
  if (course.on) course.end(null);
  const was = gameMode(), running = !!npcs.attack;
  try { localStorage.setItem(modeKey(), t); } catch { /* */ }
  vrNote('npc', `mode ${t}${by === 'agent' ? ' (the agent)' : ''}`);
  if ((running && was !== t) || start) { if (running) npcAttack(false, true, by); npcAttack(true, false, by); }
  watchNotice('alert', `Mode: ${MODE_NAMES[t]}${t === 'survival' && survivalBest() ? ` (best ${survivalBest()} waves)` : ''}`);
  return { ok: true };
}
function modeMenu() {
  const again = () => { if (onWrist()) showWrist(); }, cur = gameMode();
  const cb = (t) => { const b = course.h.best(t); return b ? ` · best ${courseFmt(b)}` : ''; };
  const about = { race: `its checkpoints in order, timed${cb('race')}`, explore: `find every place on the map, timed${cb('explore')}`, attack: 'waves come for you, then it ends', survival: `no end: each wave harder, a pause between${survivalBest() ? ` · best ${survivalBest()} waves` : ''}` };
  return modesHere().map((m) => ({ label: MODE_NAMES[m.type] || m.type, icon: 'sword', on: m.ready && m.type === cur, caption: m.ready ? (m.type === cur ? `on: ${about[m.type]}` : about[m.type]) : 'this map has it; coming to the page',
    fn: () => { if (!m.ready) { watchNotice('alert', `${MODE_NAMES[m.type] || m.type} is coming`); return; } setPlayMode(m.type); again(); } }))
    .concat(course.on ? [{ label: `Stop ${MODE_NAMES[course.on.type]}`, icon: 'close', on: true, caption: 'ends it here, no time kept', fn: () => { course.end(null); again(); } }] : []);
}
window.__modes = () => modesHere();
window.__gameMode = () => gameMode();
window.__setPlayMode = (t, start) => setPlayMode(t, start);
window.__survivalBest = () => survivalBest();
function npcAttack(on, quiet, by = 'owner') {
  try { localStorage.setItem(npcKey(), on ? '1' : '0'); } catch { /* private mode */ }
  if (!on && fightShow && !showStopping) { showStopping = true; try { setFightShow(false); } finally { showStopping = false; } return false; }
  if (!on) { npcs.attackOff(); if (!quiet) { vrNote('npc', 'attack stopped: enemies cleared'); fightNote('attack_off', { by }); } return false; }
  const am = stageSet.doc?.attack_mode || {};
  npcs.warmUp(fightIds()).then((w) => w.length && vrNote('npc', `ready: ${w.join(', ')}`));
  const surv = gameMode() === 'survival', rules = modeRules('survival');
  const ok = npcs.attackOn(waveMap() || am.npcs || [], { max: +am.max_alive || 4, waves: surv ? 0 : +am.waves || 0, gap: surv ? +rules.intermission_s || 10 : 6, spawns: npcSpawnPoints(), forWave: (k) => wavePlan().waves?.[k] });
  if (!ok) { if (!quiet) vrNote('npc', 'no enemies on this page yet'); return false; }
  if (!quiet) { vrNote('npc', 'attack mode on'); fightNote('attack_on', { by }); }
  return true;
}
const npcRow = (d) => ({ icon: 'sword', image: npcThumb(d), label: d.title || d.id, caption: d.boss ? 'boss' : '', fn: () => npcPick(`${d.title || d.id} comes from`, (p) => (p ? npcSpawnAtWorld(d.id, p) : npcSpawnSomewhere(d.id))) });
window.__npcMenu = () => npcMenu().map((x) => ({ label: x.label, caption: x.caption }));
function npcMenu() {
  const list = [...npcs.defs.values()];
  return [
    { label: 'Farthest kill', icon: 'sword', caption: farText(farKill), fn: () => { watchNotice('alert', `Farthest kill: ${farText(farKill)}`); } },
    // Actions named for what they do (#4784 601: "Attack: on" read as a state, not a stop).
    npcs.attack
      ? { label: 'Stop attack', icon: 'close', on: true, caption: `no more come, all cleared · wave ${npcs.attack.wave}`, fn: () => { npcAttack(false); if (onWrist()) showWrist(); } }
      : { label: gameMode() === 'survival' ? 'Start survival' : 'Start attack', icon: 'sword', caption: gameMode() === 'survival' ? `waves with no end${survivalBest() ? ` · best ${survivalBest()}` : ''}` : 'waves come for you', fn: () => { npcAttack(true); if (onWrist()) showWrist(); } },
    { label: 'Mode', icon: 'list', caption: `${MODE_NAMES[gameMode()]}: tap to choose`, fn: () => openMenu(modeMenu, 'Mode') },
    { label: fightShow ? 'Stop fight show' : 'Fight show', icon: 'sword', on: fightShow, caption: fightShow ? 'the agent holds off the waves: tap to stop' : 'waves for the agent alone, no end: watch it from the page', fn: () => { setFightShow(!fightShow); if (onWrist()) showWrist(); } },
    ...(!npcs.attack && npcs.live.some((n) => !n.dead) ? [{ label: 'Clear enemies', icon: 'trash', caption: `${npcs.live.filter((n) => !n.dead).length} about`, fn: () => { npcs.clear(); vrNote('npc', 'enemies cleared'); fightNote('clear', { by: 'owner' }); if (onWrist()) showWrist(); } }] : []),
    // A pack (BnB #3910 9038: 49 monsters) is one key that opens its own page, not 49 on this one.
    ...[...new Map(list.filter((d) => d.pack?.id).map((d) => [d.pack.id, d.pack])).values()].map((pk) => ({ icon: 'sword', label: pk.title || pk.id, caption: `${list.filter((d) => d.pack?.id === pk.id).length} in the pack`, fn: () => openMenu(() => list.filter((d) => d.pack?.id === pk.id).map(npcRow), pk.title || pk.id) })),
    ...list.filter((d) => !d.pack?.id).map(npcRow),
    // Where they come from, on a page of its own (the owner, 2026-12-13: "the map spawns button doesn't do anything
    // ... idk what its purpose is"): the points show in the room while it is open.
    { label: radarOn() ? 'Radar: on' : 'Radar', icon: 'holo', on: radarOn(), caption: radarOn() ? 'enemies show as pips over your watch; tap to hide' : 'enemies as pips over your watch',
      fn: () => { try { localStorage.setItem('avatarx.radar', radarOn() ? '0' : '1'); } catch { /* private mode: on */ } vrNote('watch_hud', `radar ${radarOn() ? 'on' : 'off'}`); if (onWrist()) showWrist(); } },
    { label: 'Which enemies', icon: 'list', caption: wavePlan().map || Object.keys(wavePlan().waves || {}).length ? `chosen: ${[wavePlan().map ? 'map' : '', ...Object.keys(wavePlan().waves || {}).map((k) => `w${k}`)].filter(Boolean).join(', ')}` : 'per map and per wave', fn: () => openMenu(wavesPage, 'Which enemies') },
    ...(npcs.live.some((n) => !n.dead) ? [hunt ? { label: 'Agent: hold', icon: 'stop', caption: `after the ${hunt.n.def.title || hunt.n.def.id}`, fn: () => { huntStop('told to hold'); if (onWrist()) showWrist(); } } : { label: 'Agent: go after it', icon: 'sword', caption: 'the one you look at, else the nearest', fn: () => { const r = huntStart('pointed'); watchNotice(r.ok ? 'alert' : 'info', r.ok ? `Agent after the ${r.title}, ${Math.round(r.distance_m)} m` : r.why); if (onWrist()) showWrist(); } }] : []),
    ...((foeRides().length || foeAirRides().length) ? [{ label: 'Enemy vehicles', icon: 'sword', caption: foes.length ? `${foes.filter((f) => !f.out).length} out` : 'a crew in one of yours', fn: () => openMenu(foeMenu, 'Enemy vehicles') }] : []),
    { label: 'Spawn points', icon: 'move', caption: `${npcOwnSpawns().length} yours · ${npcMapSpawnsOn() ? npcMapSpawns().length : 0} the map's`, fn: () => openMenu(spawnPage, 'Spawn points') },
  ];
}
// Where attack mode's enemies come from: his own points (red, numbered) and the map's (orange, lettered).
function spawnPage() {
  const mine = npcOwnSpawns().length, map = npcMapSpawns().length, on = npcMapSpawnsOn();
  const again = () => { if (onWrist()) showWrist(); };
  return [
    { label: 'Add a spawn point', icon: 'move', caption: 'point anywhere on the map', fn: () => npcPick('A spawn point', (p) => {
      if (!p) return;
      const w = stageSet.world || npcHome; w.updateMatrixWorld(true);
      const l = w.worldToLocal(p.clone());
      npcSetOwnSpawns([...npcOwnSpawns(), [+l.x.toFixed(2), +l.y.toFixed(2), +l.z.toFixed(2)]]);
      vrNote('npc', `spawn point set (${npcOwnSpawns().length} in this room)`); npcAttackReapply();
      vr?.buzz?.(vr.lastHand ?? 1, 0.6, 80);
      openMenu(spawnPage, 'Spawn points');
    }) },
    ...(mine ? [{ label: 'Clear my points', icon: 'trash', caption: `${mine} set (red)`, fn: () => { npcSetOwnSpawns([]); npcAttackReapply(); watchNotice('alert', 'Your spawn points are cleared'); again(); } }] : []),
    ...(map ? [{ label: on ? "Map's points: on" : "Map's points: off", icon: 'room', on, caption: on ? `${map} on this map (orange) send enemies` : `${map} on this map, not used`,
      fn: () => {
        try { localStorage.setItem(npcMapKey(), on ? '0' : '1'); } catch { /* private */ }
        if (npcs.attack) npcs.attack.spawns = npcSpawnPoints();   // the running attack takes them from now on, no restart
        watchNotice('alert', on ? `Attack mode no longer uses this map's ${map} spawn points` : `Attack mode now sends enemies from this map's ${map} spawn points (orange)`);
        again();
      } }] : [{ label: "Map's points", caption: 'this map has none', fn: () => {} }]),
    { label: 'Back', fn: () => openMenu(npcMenu, 'Enemies') },
  ];
}
window.__spawnPage = () => spawnPage().map((x) => `${x.label} | ${x.caption || ''}`);
window.__spawnDo = (label) => { const x = spawnPage().find((y) => y.label.startsWith(label)); if (x) x.fn(); return !!x; };
// Its picture for the watch: the same drawing as a weapon's, from the front.
const npcThumbs = new Map();
let npcThumbQueue = Promise.resolve();
function npcThumb(d) {
  if (npcThumbs.has(d.id)) return npcThumbs.get(d.id);
  const cv = document.createElement('canvas'); cv.width = 0; cv.height = 0; npcThumbs.set(d.id, cv);
  // One enemy's model loaded and drawn at a time, a beat apart (the owner, 2026-12-12: the menu was "all laggy": it
  // loaded every enemy at once).
  npcThumbQueue = npcThumbQueue.then(() => new Promise((r) => setTimeout(r, 120))).then(() => npcs.model(d)).then((g) => {
    const W = 320, H = 200, obj = g.scene.clone(true), sc = new THREE.Scene();
    sc.add(obj); obj.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(obj), size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
    const span = Math.max(size.x, size.y * W / H) * 1.1;
    const cam = new THREE.OrthographicCamera(-span / 2, span / 2, span / 2 * H / W, -span / 2 * H / W, 0.01, 100);
    cam.position.copy(mid).add(new THREE.Vector3(0, 0, 6)); cam.lookAt(mid); cam.updateMatrixWorld(true);
    sc.add(new THREE.AmbientLight(0xffffff, 2.5)); const key = new THREE.DirectionalLight(0xffffff, 3.5); key.position.copy(cam.position).add(new THREE.Vector3(0, 2, 0)); sc.add(key);
    const rt = new THREE.WebGLRenderTarget(W, H), was = renderer.getRenderTarget(), bg = renderer.getClearAlpha();
    const xrOn = renderer.xr.enabled; renderer.xr.enabled = false;   // in VR it would draw through the headset's eyes: a blank picture
    renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(sc, cam); renderer.xr.enabled = xrOn;
    const px = new Uint8Array(W * H * 4); renderer.readRenderTargetPixels(rt, 0, 0, W, H, px);
    renderer.setRenderTarget(was); renderer.setClearAlpha(bg); rt.dispose();
    cv.width = W; cv.height = H; const c2 = cv.getContext('2d'), img = c2.createImageData(W, H);
    for (let y = 0; y < H; y++) img.data.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
    c2.putImageData(img, 0, 0);
    if (onWrist()) showWrist();
  }).catch(() => {});
  return cv;
}

function walkTick(dt) {
  const k = walking, w = stageSet.world, turn = w?.parent;
  if (!k) return;
  if (!w || !turn || !vrm) { walking = null; k.arrive(false); return; }
  if (stageSet.doc !== k.doc) { walking = null; pickIdle(); return; }   // another room came up meanwhile
  // Along the way first: each of its points is passed, not stopped at.
  // A point is passed when it is reached, or when the agent is abreast of it or beyond on the way to the next (it
  // slid round something that stands by the way: the point itself need not be touched).
  const px = -w.position.x, pz = -w.position.z;
  // (beyond it the way it was coming, from the point before: a short step back to get clear of something is a point
  // like any other, and was skipped when "beyond" was judged by the way on from it.)
  if (!k.prev) k.prev = new THREE.Vector2(px, pz);
  const passedIt = (v) => Math.hypot(v.x - px, v.y - pz) < 0.3 || (v.distanceTo(k.prev) > 0.3 && (px - v.x) * (v.x - k.prev.x) + (pz - v.y) * (v.y - k.prev.y) >= 0);
  while (k.via?.length && passedIt(k.via[0])) { k.prev = k.via.shift(); k.passed++; }
  const aim = k.via?.length ? k.via[0] : k.to, last = aim === k.to;
  const dx = aim.x + w.position.x, dz = aim.y + w.position.z, dist = Math.hypot(dx, dz), there = last && dist < 0.06;
  const want = there ? k.face : -Math.atan2(dx, dz);
  const dr = Math.atan2(Math.sin(want - turn.rotation.y), Math.cos(want - turn.rotation.y));
  const brisk = (k.pace || WALK_SPEED) > WALK_SPEED;
  const rot = Math.sign(dr) * Math.min(Math.abs(dr), (brisk ? 8 : WALK_TURN) * dt);
  if (Math.abs(rot) > 1e-5) moveRoom(() => { turn.rotation.y += rot; });
  if (k.plan) { if (planTick(k, dt, w) || walking !== k) return; return; }   // it turns to the place while the way is worked out; the way is taken up next frame
  if (there) { if (Math.abs(dr) < 0.03) { walking = null; if (k.t0) vrNote('walk', `arrived at ${k.label || 'the place'} in ${((performance.now() - k.t0) / 1000).toFixed(1)} s`); k.arrive(true); } return; }
  if (Math.abs(dr) > ((k.passed && !last) || brisk ? 0.9 : 0.25)) return;   // turned to the way first (#4784 589: it set off still turned); a bend of a path is taken in its stride
  const len = Math.min((k.pace || WALK_SPEED) * dt, dist);
  w.updateMatrixWorld(true);
  const at = vrm.scene.getWorldPosition(new THREE.Vector3());
  const step = new THREE.Vector3(dx, 0, dz).normalize().transformDirection(w.matrixWorld).multiplyScalar(len);
  const out = stageSet.walk(at, step, at.y);
  k.stuck = Math.hypot(out.x, out.z) < len * 0.3 ? k.stuck + dt : 0;
  // Held up on the way to a point of a path: the next point is aimed at instead (three times at most), so a thing
  // standing on the line between two points is slid round as on a straight walk.
  // Held up on a way it found itself (it drifted a hand's width off the line and met what the line cleared): another
  // way from where it now stands, up to four times. On a path of the room's: the next point is aimed at instead
  // (three times at most), so a thing standing on the line between two points is slid round; then its own way, once.
  const where = `held up at ${px.toFixed(2)}, ${pz.toFixed(2)} going to ${aim.x.toFixed(2)}, ${aim.y.toFixed(2)}`;
  if (k.stuck > 0.6 && k.found && (k.plans || 0) < 5) { vrNote('walk', `${k.label}: ${where}; another way`); k.stuck = 0; k.via = []; k.prev = null; planWalk(k); return; }
  if (k.stuck > 0.6 && !k.found && k.via?.length && (k.skips || 0) < 3) { vrNote('walk', `${k.label}: ${where}; the next point instead`); k.via.shift(); k.prev = new THREE.Vector2(px, pz); k.skips = (k.skips || 0) + 1; k.stuck = 0; return; }
  if (k.stuck > 1.2 && !k.found && !k.again) { vrNote('walk', `${k.label}: ${where}; its own way`); k.again = true; k.stuck = 0; k.via = []; k.prev = null; planWalk(k); return; }
  if (k.stuck > 1.2) { walking = null; vrNote('walk', `${k.label}: the way is blocked, went across`); k.arrive(false); return; }
  const local = out.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(turn.matrixWorld.clone().invert()));
  moveRoom(() => { w.position.sub(local); });
}
// "Come here": to a metre in front of him, facing him (VR: where his head is).
// Beside him (side: left, right, or the nearer one): 0.8 m to his side, facing the way he faces (#4784 588).
// Returns what happened, for the agent's answer: { ok, note }.
function walkToOwner(side, atOnce = false, ahead = false) {
  const w = stageSet.world;
  if (!renderer.xr.isPresenting || !w) return { ok: false, note: 'he is not in VR on this page, so it does not know where he stands' };
  w.updateMatrixWorld(true);
  const cam = renderer.xr.getCamera(), head = w.worldToLocal(new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld));
  const p = new THREE.Vector2(-w.position.x, -w.position.z), h = new THREE.Vector2(head.x, head.z);
  let to, face;
  if (side) {
    const look = lookOf(cam).transformDirection(new THREE.Matrix4().copy(w.matrixWorld).invert());
    const f = new THREE.Vector2(look.x, look.z); if (f.lengthSq() < 1e-6) f.set(0, -1); f.normalize();
    const right = new THREE.Vector2(-f.y, f.x);   // his right, on the floor
    const k = side === 'right' ? 1 : side === 'left' ? -1 : (p.clone().sub(h).dot(right) >= 0 ? 1 : -1);
    // A side with room for her (#4784 894, the owner: "you're clipping through the wall in dungeon crawler": in a
    // corridor his side was in the wall, or past it): the side asked for, else the other, else behind him, else
    // ahead; each clear of the room for 0.8 m and a body's half-width more, at waist height.
    const feetY = head.y - Math.min(2.5, Math.max(0.5, cam.position.y)) / (w.getWorldScale(new THREE.Vector3()).y || 1);
    const clear = (d2) => { const from = w.localToWorld(new THREE.Vector3(h.x, feetY + 0.9, h.y)), dir = new THREE.Vector3(d2.x, 0, d2.y).transformDirection(w.matrixWorld); const hit = stageSet.cast?.(from, dir, 1.3); return !hit; };
    const tries = [right.clone().multiplyScalar(k), right.clone().multiplyScalar(-k), f.clone().multiplyScalar(-1), f.clone()];
    const pickDir = tries.find(clear) || tries[0];
    to = h.clone().add(pickDir.clone().multiplyScalar(0.8));
    face = -Math.atan2(f.x, f.y);
  } else {
    // In front of him, the way he looks, when asked so (he took a place for himself) or when it stands on his spot
    // (#4784 792, the owner: "I can't stand at a location facing you": sent to the mark the agent stood on, "toward
    // the agent" had no direction, and it stepped off any way, often behind him); else the near side of him.
    const away = p.clone().sub(h);
    if (ahead || away.length() < 0.6) {
      const look = lookOf(cam).transformDirection(new THREE.Matrix4().copy(w.matrixWorld).invert());
      away.set(look.x, look.z); if (away.lengthSq() < 1e-6) away.set(0, -1);
    }
    to = h.clone().add(away.normalize().multiplyScalar(ahead ? 1.4 : 1.0));
    face = -Math.atan2(h.x - to.x, h.y - to.y);
  }
  if (roomUse) { roomUse = null; fillRoomUses(); window.__roomUse = null; }
  const label = side ? `his ${side === 'side' ? 'side' : side}` : 'him', far = to.distanceTo(p);
  if (!atOnce && walkTo(to.x, to.y, face, () => { pickIdle(); }, label)) return { ok: true, note: `walking to ${label}, ${far.toFixed(1)} m` };
  // No walk (no walk clip, or very far): stood there at once, his place in the room kept.
  const doc = stageSet.doc, id = '@by-owner';
  doc.marks = doc.marks.filter((m) => m.id !== id);
  // On the ground there (#3910 9687/9688: "standing waist deep in the floor"): the spot took the height of the mark
  // stood on before (the main mark's 0) and the room was moved to put that under her, so ground 0.8 m higher there
  // came up round her waist. The ground under the spot, cast from over his head; none found, his own feet's height.
  // From his own head height (2 m over it met a dungeon's ceiling), and only ground within 1.5 m of his feet.
  const feetAt = head.y - Math.min(2.5, Math.max(0.5, cam.position.y)) / (w.getWorldScale(new THREE.Vector3()).y || 1);
  const overW = w.localToWorld(new THREE.Vector3(to.x, feetAt + 1.5, to.y)), down = stageSet.cast?.(overW, new THREE.Vector3(0, -1, 0), 3.5);
  const gyHit = down ? w.worldToLocal(down.point.clone()).y : null;
  const gy = gyHit != null && Math.abs(gyHit - feetAt) < 1.5 ? gyHit : feetAt;
  doc.marks.push({ id, position: [to.x, +gy.toFixed(3), to.y], facing_deg: -face / WALK_RAD, use: ['stand'], uses: { label } });
  moveRoom(() => stageSet.standAt(id)); pickIdle();
  return { ok: true, note: `stood at ${label} (${far.toFixed(1)} m, no walk)` };
}
// The voice's come_to_me: walk to him now (front, or his side), and keep to his side or stop when he asked for that.
function comeToMe(where, stay) {
  const side = where === 'left' || where === 'right' || where === 'side' ? where : (stay === true ? 'side' : null);
  if (typeof stay === 'boolean' && !!state?.stay_by_side !== stay) patch({ stay_by_side: stay }).catch((e) => report('stay', e.message));
  if (stay === false && !where) return 'You stopped following them and stay where you are.';
  const r = walkToOwner(side);
  report('come_to_me', `${where || 'front'}${typeof stay === 'boolean' ? ` stay=${stay}` : ''}: ${r.note}`);
  if (!r.ok) return `You could not come: ${r.note}.`;
  return `Done: ${r.note}.${stay === true ? ' You keep to their side as they move from now on.' : stay === false ? ' You no longer follow them.' : ''}`;
}
window.__comeToMe = (w, s) => comeToMe(w, s);
// Where he stands now, for the agent (#4784 756: after he moved, it still thought him where he came in): in VR, his
// feet in the room's own metres, the way he faces, the nearest named place and how far the agent is. Told to the
// server when he has moved, and every ten seconds while he is in VR.
const placeSpots = { id: null, list: [] };
function ownerAt() {
  const w = stageSet.world, doc = stageSet.doc;
  if (!renderer.xr.isPresenting) return { in_vr: false };
  const cam = renderer.xr.getCamera(), headW = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
  if (!w || !doc) return { in_vr: true, ...(fps ? { screen: true } : {}), set: state?.background || 'nebula', position: [headW.x, 0, headW.z].map((v) => +v.toFixed(2)), eye_height_m: +headW.y.toFixed(2) };
  w.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(w.matrixWorld).invert();
  const head = headW.clone().applyMatrix4(inv), k = w.getWorldScale(new THREE.Vector3()).y || 1;
  const eye = Math.min(2.5, Math.max(0, cam.position.y)) / k;   // his eyes above the floor he stands on (the headset's own height), in room metres
  const look = lookOf(cam).transformDirection(inv);
  const you = new THREE.Vector3(-w.position.x, -w.position.y, -w.position.z);
  if (placeSpots.id !== doc.id + '|' + doc.sha256) {
    // The room's marks and named things, once a room: where each is.
    placeSpots.id = doc.id + '|' + doc.sha256;
    placeSpots.list = [...doc.marks.filter((m) => m.uses?.label || (m.id && !m.id.startsWith('@') && m.id !== 'main')).map((m) => ({ label: m.uses?.label || m.id, at: new THREE.Vector3(...m.position) })),
      ...Object.keys(doc.labels || {}).slice(0, 200).map((n) => { const c = stageSet.nodeCentre(n); return c && { label: doc.labels[n]?.label || n, at: c.applyMatrix4(inv) }; }).filter(Boolean)];
  }
  let near = null, nd = Infinity;
  for (const s of placeSpots.list) { const d = Math.hypot(s.at.x - head.x, s.at.z - head.z); if (d < nd) { nd = d; near = s; } }
  const toYou = Math.atan2(you.x - head.x, you.z - head.z) - Math.atan2(look.x, look.z);
  return { in_vr: true, ...(fps ? { screen: true } : {}), set: doc.id, position: [head.x, head.y - eye, head.z].map((v) => +v.toFixed(2)), eye_height_m: +eye.toFixed(2),
    facing_deg: Math.round(((Math.atan2(look.x, look.z) / WALK_RAD) % 360 + 360) % 360),
    ...(near && nd < 60 ? { near: near.label, near_m: +nd.toFixed(1) } : {}), ...(ownerSeat ? { seated: ownerSeat } : {}),
    from_you_m: +Math.hypot(you.x - head.x, you.z - head.z).toFixed(1), you_at: [you.x, you.y, you.z].map((v) => +v.toFixed(2)),
    you_are_at_deg: Math.round((((toYou / WALK_RAD) + 540) % 360) - 180) };   // 0 ahead of him, 90 to one side, 180 behind
}
window.__ownerAt = ownerAt;
window.__pickRing = () => { const r = vr?.pickRing; return r ? { mode: r.userData.mode, shown: !!r.visible, at: r.position.toArray().map((v) => +v.toFixed(2)), scale: +r.scale.x.toFixed(2), picking: !!vr.picking } : { shown: false, picking: !!vr?.picking }; };
// What a ray from his head meets in the room, for a place to stand (the spawn pick): yaw and pitch in degrees.
window.__standProbe = (yaw, pitch, from) => {
  const g = stageSet.group; if (!g) return null;
  const o = from ? new THREE.Vector3(...from) : npcHead(), y = yaw * Math.PI / 180, p = pitch * Math.PI / 180;
  const ray = new THREE.Raycaster(o, new THREE.Vector3(Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p)));
  const st = standAt(g, ray), seen = (ob) => { for (let q = ob; q; q = q.parent) if (!q.visible) return false; return true; };
  ray.far = 3000;
  const all = ray.intersectObject(g, true).slice(0, 6).map((h) => ({ d: +h.distance.toFixed(1), name: h.object.name || h.object.parent?.name || '', up: h.face ? +h.face.normal.clone().transformDirection(h.object.matrixWorld).y.toFixed(2) : null, seen: seen(h.object), ui: !!h.object.userData.ui, y: +h.point.y.toFixed(1) }));
  return { stand: st && { d: +st.distance.toFixed(1), name: st.object.name || st.object.parent?.name || '', at: st.point.toArray().map((v) => +v.toFixed(1)), seen: seen(st.object) }, all };
};
// Where the menu and the side panels are, in the room's own metres (he stands still in the room while the agent walks).
window.__panelsInRoom = () => { const w = stageSet.world; if (!w || !vr?.panel) return null; w.updateMatrixWorld(true); const f = (o) => w.worldToLocal(o.getWorldPosition(new THREE.Vector3())).toArray().map((x) => +x.toFixed(3)); return { panel: f(vr.panel), shown: !vr.panelHidden, sides: vr.sides.map((sd) => f(sd.mesh)) }; };
window.__walkToOwner = (side, atOnce, ahead) => walkToOwner(side, atOnce, ahead);
window.__goPlace = (m) => goPlace(m);
window.__agentPage = () => agentPage().map((x) => ({ label: x.label, on: x.on, caption: x.caption }));
let ownerTold = null, ownerToldAt = 0, followAt = 0, followFrom = null;
function ownerTick() {
  const now = performance.now(), at = ownerAt();
  const moved = !ownerTold || at.in_vr !== ownerTold.in_vr || at.set !== ownerTold.set || at.seated !== ownerTold.seated
    || (at.in_vr && (Math.hypot(at.position[0] - ownerTold.position[0], at.position[2] - ownerTold.position[2]) > 0.25 || Math.abs((((at.facing_deg ?? 0) - (ownerTold.facing_deg ?? 0) + 540) % 360) - 180) > 20
      || Math.abs((at.from_you_m ?? 0) - (ownerTold.from_you_m ?? 0)) > 0.3));
  if (moved || (at.in_vr && now - ownerToldAt > 10000)) {
    if (at.in_vr || ownerTold?.in_vr) api('POST', '/api/owner-at', at).catch(() => {});
    ownerTold = at; ownerToldAt = now;
  }
  // Stay by my side (#4784 755): on until turned off. When he has got more than a step and a half from it (a walk, a
  // teleport, a new room), or it stands on him, it comes to his side again. Not in a round of a game, where it fights.
  // Not while he drives: it would run after the vehicle, and each of its steps slides the room under him (it rides
  // along with Bring agent, or comes to him when he gets out).
  if (staying() && !hunt && at.in_vr && stageSet.world && !walking && !game.on && !vehicle.driving && now - followAt > 900 && (at.from_you_m > 1.5 || at.from_you_m < 0.35)) {
    followAt = now;
    // A walk that got it no nearer (a wall between, a floor it cannot cross): it is stood at his side at once.
    const stuck = followFrom != null && at.from_you_m > followFrom - 0.5;
    followFrom = at.from_you_m;
    const r = walkToOwner('side', stuck);
    vrNote('follow', r.note);
  } else if (!walking && at.in_vr && at.from_you_m <= 1.5) followFrom = null;
  if (false) {
  }
}
if (!RENDER) setInterval(ownerTick, 500);
window.__walking = () => walking && { to: [walking.to.x, walking.to.y], clip: walking.clip, label: walking.label, via: walking.via?.length || 0, passed: walking.passed || 0, planning: !!walking.plan, found: walking.found || 0 };
window.__routeOn = (from, to) => routeOn(stageSet.doc?.paths, from, to);
window.__walkTo = (x, z, deg = 0) => walkTo(x, z, -deg * WALK_RAD, () => pickIdle(), 'a test spot');
window.__agentAt = () => { const w = stageSet.world; return w ? [-w.position.x, -w.position.y, -w.position.z, w.parent.rotation.y] : null; };
// A place the room names but has no mark for (#4784 596): a mark made for it, in front of it on the floor and facing
// it, 1.2 m off the side of it nearest the room's middle; a flat area (a yard, a field) is stood in, at its middle
// when that is floor. Null when there is no floor there, or it is out of reach (the clouds, far hills).
function placeMark(node) {
  const doc = stageSet.doc, w = stageSet.world;
  if (!doc || !w) return null;
  const id = `@place:${node}`;
  // The set names the mark for it (BnB #3910 9027: labels[node].mark): that mark, its floor and facing.
  const named = doc.marks.find((m) => m.id === doc.labels?.[node]?.mark);
  if (named) return named;
  const had = doc.marks.find((m) => m.id === id);
  if (had) return had;
  const obj = stageSet.nodeObject(node);
  if (!obj) return null;
  w.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(w.matrixWorld).invert();
  const box = new THREE.Box3().setFromObject(obj).applyMatrix4(inv);
  if (box.isEmpty()) return null;
  // A mark of the room's own at it (within 2 m of its bounds) is where a person stands there (#4784 609: the
  // made-up point fell under the porch, the room's porch mark right beside it).
  const near = box.clone().expandByScalar(2);
  // One named for it first (#4784 631: "the complex" stood him at the silos, inside its bounds; complex-entry is the
  // complex's own way in), then the nearest.
  const words = (t) => String(t || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !['the', 'and', 'room', 'area'].includes(w));
  const mine = words(node).concat(words(doc.labels?.[node]?.label));
  const named2 = (m) => words(m.id).concat(words(m.uses?.label)).some((w) => mine.includes(w));
  const own = doc.marks.filter((m) => !m.place && !String(m.id).startsWith('@') && near.containsPoint(new THREE.Vector3(...m.position)))
    .sort((a, b) => (named2(b) - named2(a)) || (box.distanceToPoint(new THREE.Vector3(...a.position)) - box.distanceToPoint(new THREE.Vector3(...b.position))))[0];
  if (own) return own;
  const size = box.getSize(new THREE.Vector3()), c = box.getCenter(new THREE.Vector3());
  const main = mainMarkOf(doc), M = new THREE.Vector3(main.position[0], main.position[1] || 0, main.position[2]);
  if (Math.max(size.x, size.z) > 400 || new THREE.Vector2(c.x - M.x, c.z - M.z).length() > 150) return null;
  let P;
  const flat = size.y < 0.6;
  if (flat) P = new THREE.Vector3(c.x, M.y, c.z);
  else {
    P = new THREE.Vector3(THREE.MathUtils.clamp(M.x, box.min.x, box.max.x), M.y, THREE.MathUtils.clamp(M.z, box.min.z, box.max.z));
    const out = new THREE.Vector3(M.x - P.x, 0, M.z - P.z);
    if (out.lengthSq() < 1e-4) out.set(M.x - c.x, 0, M.z - c.z);
    if (out.lengthSq() < 1e-4) out.set(0, 0, 1);
    P.addScaledVector(out.normalize(), 1.2);
  }
  // The floor there: straight down from a little above the main mark's height (not onto a roof).
  const from = w.localToWorld(new THREE.Vector3(P.x, Math.max(M.y, box.min.y) + 2.5, P.z));
  const hit = new THREE.Raycaster(from, new THREE.Vector3(0, -1, 0), 0, 40).intersectObject(w, true)
    .find((q) => q.face && q.face.normal.clone().transformDirection(q.object.matrixWorld).y > 0.7 && !q.object.userData?.fx);
  if (!hit) return null;
  const at = hit.point.clone().applyMatrix4(inv);
  const label = doc.labels?.[node]?.label || node.replace(/[-_]+/g, ' ');
  const m = { id, position: [+at.x.toFixed(3), +at.y.toFixed(3), +at.z.toFixed(3)], facing_deg: +(Math.atan2(c.x - at.x, c.z - at.z) / WALK_RAD).toFixed(1), use: ['stand'], uses: { label }, place: true };
  doc.marks.push(m);
  return m;
}
const mainMarkOf = (doc) => doc.marks.find((m) => m.id === 'main') || doc.marks[0];
// The room's named places with no mark of their own, as far as a body can stand by them: told to the server, so the
// agent's list has them and "take me to the silos" finds them.
function sendPlaces() {
  const doc = stageSet.doc;
  if (!doc?.labels || RENDER) return;
  const marked = new Set(doc.marks.map((m) => m.id));
  const places = [];
  for (const node of Object.keys(doc.labels)) {
    if (marked.has(node)) continue;
    const m = placeMark(node);
    if (m) places.push({ node, label: doc.labels[node]?.label || m.uses?.label || node, ...(m.place ? {} : { mark: m.id }) });
  }
  api('POST', '/api/places', { set: doc.id, places }).catch(() => {});
  vrNote('places', `${places.length} named places to go: ${places.map((p) => p.label).join(', ')}`);
  // A room with a fight in it: its enemies made ready once the room is up, before any attack (#4784 684).
  const fightIn = stageSet.doc?.attack_mode ? fightIds() : [];
  if (fightIn.length) setTimeout(() => npcs.warmUp(fightIn).then((w) => w.length && vrNote('npc', `ready: ${w.join(', ')}`)), 4000);
}
window.__placeMark = (n) => { const m = placeMark(n); return m && { id: m.id, place: !!m.place, at: m.position }; };
window.__places = () => (stageSet.doc?.marks || []).filter((m) => m.place).map((m) => ({ id: m.id, label: m.uses.label, at: m.position }));
function useRoom(id) {
  if (id === '@owner') return walkToOwner().ok;
  // A named place: its mark made, then walked to and stood at as any mark.
  if (String(id).startsWith('@place:')) {
    const m = placeMark(id.slice(7));
    if (!m) { report('room_use', `${id.slice(7)}: no floor to stand on by it`); return false; }
    if (!m.place) return useRoom(m.id);   // the room's own mark at it
    if (roomUse) { roomUse = null; pickIdle(); }
    if (!walkTo(m.position[0], m.position[2], -(m.facing_deg || 0) * WALK_RAD, (walked) => { moveRoom(() => stageSet.standAt(m.id)); afterUse(walked); }, m.uses.label)) { moveRoom(() => stageSet.standAt(m.id)); afterUse(false); }
    return true;
  }
  if (/^@owner-(left|right|side)$/.test(id)) return walkToOwner(id.slice(7)).ok;
  // Walked there when it can (#4784 558): the move below runs on arrival.
  const go = (m, done) => {
    if (!m) { done(false); return; }
    if (!walkTo(m.position[0], m.position[2], -(m.facing_deg || 0) * WALK_RAD, done, m.uses?.label || m.id)) done(false);
  };
  if (!id || id === 'none') {
    if (!roomUse && !walking) return true;
    roomUse = null;
    go(stageSet.doc?.marks?.find((x) => x.id === 'main') || stageSet.doc?.marks?.[0], (walked) => { moveRoom(() => stageSet.standAt()); afterUse(walked); });
    return true;
  }
  const u = roomUses().find((x) => x.mark === id || x.node === id);
  if (!u) return false;
  if (roomUse) { roomUse = null; pickIdle(); }  // up from the seat it is in first
  go(stageSet.doc?.marks?.find((x) => x.id === u.mark), (walked) => { useArrive(u, walked); afterUse(walked); });
  return true;
}
function useArrive(u, walked) {
  {
    roomUse = u;
    for (const m of meeting.members) if (m.spot?.mark === u.mark) meeting.putOn(m, null);  // one body to a mark
    // Sat down in a meeting: the guests still standing take the free seats nearest (#4784: they stood behind it).
    if (meeting.on && u.seat != null) setTimeout(() => { for (const g of meeting.members) if (!g.own && g.vrm && !g.spot) seatMember(g, 'any'); }, 0);
    // A move under way (a dance the agent was asked for) fades out: the prop's own loop is what plays there now.
    if (u.play && motion?.clip && !motion.clip.hold) motion.clip.total = Math.min(motion.clip.total, motion.clip.t + 0.6);
    seatFit.sign = 0; seatFit.t = 0; reachFit.t = 0;
    // Walked or stood there at once, the room moves round him and he stays where he is (#4784 628: a burst of the
    // agent's moves threw him between the house and the street, facing the wrong way).
    moveRoom(() => stageSet.standAt(u.mark));
    fitPole(u);
    vrNote('room_use', `${u.mark}: ${u.play}`);
    adventure.atMark(u.mark);  // in an escape room, the step waiting at that mark
  }
}
// The agent and he on one spot (#4784 608: sent to the same place, it arrived "right on top of me"): it steps to his
// side, 0.8 m off, facing his way. In VR only (where the page knows where he stands).
function besideIfOnHim() {
  const w = stageSet.world;
  if (!renderer.xr.isPresenting || !w || walking) return false;
  w.updateMatrixWorld(true);
  const head = w.worldToLocal(new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld));
  if (Math.hypot(head.x + w.position.x, head.z + w.position.z) > 0.6) return false;
  if (roomUse) { roomUse = null; window.__roomUse = null; }
  const r = walkToOwner('side');
  vrNote('walk', `on his spot: ${r.note}`);
  return r.ok;
}
window.__besideIfOnHim = besideIfOnHim;
function afterUse(walked) {
  if (motion) motion.roomPole = !!roomUse && POLE_CLIP.test(roomUse.play || '');
  pickIdle();
  fillRoomUses();
  orbited = false;
  // In VR he stays where he is, walked or not (#4784 628: its moves at once brought him round to it each time, and a
  // burst of them threw him between the house and the street, facing the wrong way). "Come here" brings it to him.
  if (!renderer.xr.isPresenting) placeCamera();
  window.__roomUse = roomUse && { mark: roomUse.mark, clip: roomUse.play, label: roomUse.label };
  if (walked && ownerSeat) setTimeout(besideIfOnHim, 300);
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
// A vehicle's seat is one too (the owner, 2026-12-21: "a red seat appears that clips over the existing seat" with her
// beside him in the jeep).
function onRoomSeat() { return !!riding || !!(roomUse && (roomUse.seat != null || (roomUse.node && /sit|seat|chair|stool|bench|sofa|couch/i.test(`${roomUse.play} ${roomUse.node}`)))); }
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
// The places panel folds to its button; kept folded or open across visits.
if (localStorage.getItem('places-closed') === '1') $('places').classList.add('closed');
$('places-toggle').addEventListener('click', () => {
  const closed = $('places').classList.toggle('closed');
  localStorage.setItem('places-closed', closed ? '1' : '0');
  $('places-toggle').setAttribute('aria-expanded', String(!closed));
  $('room-uses').dataset.key = ''; fillRoomUses();
});
window.__placesPanel = () => { const r = (id) => { const e = $(id); if (!e || e.offsetParent === null) return null; const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(Math.round); }; return { places: r('places'), list: r('room-uses'), chat: r('chat'), input: r('text'), send: r('send'), buttons: $('room-uses').querySelectorAll('button').length, closed: $('places').classList.contains('closed') }; };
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
  $('places').hidden = box.hidden;
  $('places-toggle').textContent = `Places${places.length ? ` (${places.length})` : ''} ${$('places').classList.contains('closed') ? '▸' : '▾'}`;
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
window.__seatDebug = () => { if (!ownerSeat) return null; const at = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld), s = stageSet.spotOf(ownerSeat); return s ? { head: at.toArray().map((v) => +v.toFixed(2)), seat: s.pos.toArray().map((v) => +v.toFixed(2)), rig: vr.rig.position.toArray().map((v) => +v.toFixed(2)), turn: +(stageSet.world.parent.rotation.y).toFixed(2) } : null; };
// Standing in VR, he stays on the floor under him (#4784 "I'm still floating above the map", The Towers: put on a mark
// or a deck and left there when the room moved under him; and sunk into the floor after leaving a seat, where the
// agent looked much taller than him). A floor up to 0.5 m above his feet (sunk; a stair) or any way below them
// (floating), never a seat he is on, never while the room is moving.
let groundAt = 0;
// The floor height of the place he was last put on purpose (a Move), until the room changes; null when none.
let groundTrust = null;
window.__groundTrust = (y) => { groundTrust = y; };
const groundRay = new THREE.Raycaster();
// The vehicle's meshes, for walking into and standing on (set.js movers), while it is out.
let moverCache = { g: null, list: [] };
function walkMovers() {
  if (!vehicle?.shown || !vehicle.g) return [];
  if (moverCache.g !== vehicle.g) {
    const list = [];
    vehicle.g.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && !o.userData.fx && o.geometry?.attributes?.position) { o.userData.mover = true; list.push(o); } });
    moverCache = { g: vehicle.g, list };
  }
  return moverCache.list.filter((o) => { for (let a = o; a; a = a.parent) if (!a.visible) return false; return true; });
}
stageSet.movers = () => walkMovers();
window.__walkMovers = () => walkMovers().length;
window.__vehicleMesh = () => vehicle?.g || null;
window.__meshCast = (o, ray, out) => THREE.Mesh.prototype.raycast.call(o, ray, out);
window.__mantled = () => stageSet.mantled || null;
function groundHit(head, feet, solid = false, below = 1200) {
  // No room up yet (still loading, or between rooms): no ground (getting out then threw, and he stayed in).
  if (!stageSet.world) return null;
  const from = Math.max(head.y, feet + 1.2);
  groundRay.set(new THREE.Vector3(head.x, from, head.z), new THREE.Vector3(0, -1, 0)); groundRay.far = Math.min(1200, from - feet + below);
  // The first solid thing under him (not leaves, grass or a mask cut-out: stageSet.leafy), and only if it faces up
  // enough to stand on. A steep face first (the side of a boulder he stands on or against) is no floor, and nothing
  // under it is either: looking past it found the hill's ground under the boulder and put him down there, inside the
  // rock (the owner on Rock Hill, 2026-12-21: "down 1.35 m onto the floor under you", twice).
  // (A vehicle out is floor for him (its roof, its hood), not for the vehicle's own wheels: solid is theirs.)
  // A room with colliders: only they are ground (the filter below), so only they are cast, by their bounds trees.
  const cols = stageSet.world.userData.colliders ? (stageSet.index(), stageSet.solid?.filter((o) => o.userData.collider && !o.isSkinnedMesh)) : null;
  const all = cols?.length ? groundRay.intersectObjects(cols, false) : groundRay.intersectObject(stageSet.world, true), mv = solid ? [] : walkMovers();
  const hits = mv.length ? all.concat(stageSet.moverHits(groundRay, mv)).sort((a, b) => a.distance - b.distance) : all;
  const first = hits.find((q) => q.face && !q.object.isSkinnedMesh && (q.object.userData.mover || (stageSet.world.userData.colliders ? q.object.userData.collider : q.object.visible))
    && q.point.y <= feet + 0.5 && !(solid && watery(q.object)) && !stageSet.leafy?.(q) && !q.object.userData?.ui && !q.object.userData?.fx && (q.object.userData.mover || !q.object.userData?.vehicle));
  // The face's normal toward the ray (a collider met from its back: the Proving Ground's terrain faces down).
  return first && Math.abs(first.face.normal.clone().transformDirection(first.object.matrixWorld).y) > 0.6 ? first : null;
}
// Water in a room: a mesh named for it (water, lake, sea, ocean, river, pond, lagoon), or under one so named.
const WATER_NAME = /^(water|lake|sea|ocean|river|pond|lagoon)([_ -]|\d|$)/i;
// And a room's water colliders (collision_water_lake, _river, the fords) and the nodes its drive.water names: the
// Proving Ground's were ground to the wheels, and trucks drove over its lake and river as on asphalt (the owner,
// 2026-12-22: "the water ... lets you drive trucks on it like its asphalt").
const WATER_COL = /^(collision|collider|col)[_ -]water/i;
function watery(o) {
  const named = new Set((stageSet.doc?.drive?.water || []).map((w) => w?.node).filter(Boolean));
  for (let q = o; q; q = q.parent) { const n = q.name || ''; if (WATER_NAME.test(n) || WATER_COL.test(n) || named.has(n)) return true; }
  return false;
}
// The top of the water at a world point, looked for from 60 m over y down (so from under it too), or null. Only water
// that is the first thing seen from above: a sheet under the ground (the lake room keeps one 200 m down) is no water.
const waterRay = new THREE.Raycaster();
// The room's water sheets, found once a room (a cast at every mesh of a big set, a vehicle's every wheel, every frame,
// was a seventh of a frame on the Proving Ground: the owner, 2026-12-21, "this map is too laggy").
let waterList = null, waterOf = null;
function waterSheets() {
  if (waterOf !== stageSet.world) {
    waterOf = stageSet.world; waterList = [];
    // Drawn water, and a water collider (unseen, but the water's true top where a room has them).
    stageSet.world?.traverse((o) => { if (o.isMesh && !o.isSkinnedMesh && watery(o)) waterList.push(o); });
  }
  return waterList.filter((o) => { if (o.userData?.collider) return true; for (let q = o; q; q = q.parent) if (!q.visible) return false; return true; });
}
function waterTop(at, y) {
  if (!stageSet.world) return null;
  const sheets = waterSheets();
  if (!sheets.length) return null;
  waterRay.set(new THREE.Vector3(at.x, y + 60, at.z), new THREE.Vector3(0, -1, 0)); waterRay.far = 1300;
  const h = waterRay.intersectObjects(sheets, false)[0];
  if (!h) return null;
  // Only water that is the first solid thing seen from above (a sheet kept under the ground is no water).
  const over = stageSet.cast(waterRay.ray.origin, waterRay.ray.direction, Math.max(0.1, h.distance - 0.05));
  return over && !watery(over.object) && !over.object.userData?.vehicle ? null : h.point.y;
}
// Under the water (a sub's view, a dive; the store's sea map #3910 10366, drive.water[].underwater.fog: its stops by
// depth): the room's fog becomes the sea's, its colour and how far one sees there by the depth of his eye; the sky
// gives way to it. Checked five times a second (two casts), eased between. None given: a sea's blue-green, 40 m at the
// top closing to 8 m deep down. Back out of it, the room's own fog and sky again.
const uw = { t: 0, depth: null, fog: null, saved: null, k: 0 };
function uwStops(f) {
  const raw = Array.isArray(f) ? f : Array.isArray(f?.stops) ? f.stops : [];
  const col = (c) => (Array.isArray(c) ? new THREE.Color(...c.slice(0, 3).map((x) => (x > 1 ? x / 255 : x))) : /^#?[0-9a-f]{6}$/i.test(String(c || '')) ? new THREE.Color(String(c).replace(/^#?/, '#')) : null);
  // The store's: {depth_m, color #rrggbb, near_m, far_m} (#3910 10369), a linear fog from near to far.
  return raw.map((x) => ({ d: +(x.depth_m ?? x.depth ?? x.at_m ?? 0), c: col(x.color ?? x.colour ?? x.rgb), n: Math.max(0, +(x.near_m ?? 0) || 0), v: +(x.far_m ?? x.visibility_m ?? x.range_m ?? (x.density ? 3 / x.density : NaN)) }))
    .filter((x) => Number.isFinite(x.d) && x.c && x.v > 0).sort((a, b) => a.d - b.d);
}
function uwAt(depth) {
  const w = (stageSet.doc?.drive?.water || []).find((x) => x?.underwater) || null;
  const st = uwStops(w?.underwater?.fog);
  if (!st.length) return { c: new THREE.Color(0x1d5566).lerp(new THREE.Color(0x041018), Math.min(1, depth / 200)), n: 0, v: Math.max(8, 40 - depth * 0.16) };
  if (depth <= st[0].d) return st[0];
  for (let i = 1; i < st.length; i++) if (depth <= st[i].d) { const a = st[i - 1], b = st[i], f = (depth - a.d) / Math.max(1e-3, b.d - a.d); return { c: a.c.clone().lerp(b.c, f), n: a.n + (b.n - a.n) * f, v: a.v + (b.v - a.v) * f }; }
  return st.at(-1);
}
function underwaterView(dt) {
  uw.t -= dt;
  if (uw.t <= 0) {
    uw.t = 0.2;
    const cam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera, e = cam.matrixWorld.elements, eye = new THREE.Vector3(e[12], e[13], e[14]);
    const top = stageSet.world && (stageSet.doc?.drive?.water || []).length ? waterTop(eye, eye.y) : null;
    const sc = stageSet.world?.getWorldScale(new THREE.Vector3()).x || 1;
    uw.depth = top != null && eye.y < top - 0.05 ? (top - eye.y) / sc : null;
  }
  if (uw.depth == null) {
    if (uw.saved) { if (scene.fog === uw.fog) scene.fog = uw.saved.fog; if (scene.background === uw.bg) scene.background = uw.saved.bg; uw.saved = null; }
    return;
  }
  const sc = stageSet.world?.getWorldScale(new THREE.Vector3()).x || 1, at = uwAt(uw.depth);
  if (!uw.saved) { uw.saved = { fog: scene.fog, bg: scene.background }; uw.fog = new THREE.Fog(at.c.clone(), 0, at.v * sc); uw.bg = at.c.clone(); }
  const k = Math.min(1, dt * 4);
  uw.fog.color.lerp(at.c, k); uw.fog.far += (at.v * sc - uw.fog.far) * k; uw.fog.near += ((at.n || 0) * sc - uw.fog.near) * k; uw.bg.copy(uw.fog.color);
  scene.fog = uw.fog; scene.background = uw.bg;
}
window.__underwater = () => ({ depth: uw.depth == null ? null : +uw.depth.toFixed(2), far: uw.saved ? +uw.fog.far.toFixed(1) : null, near: uw.saved ? +uw.fog.near.toFixed(2) : null, color: uw.saved ? '#' + uw.fog.color.getHexString() : null });
// A boat's dry volumes (vehicle.js): the room's water is drawn after them (their depth hides it inside the hull), and
// when the eye is inside one, that volume's box clips the water away (BnB #3910 10213: "water never inside a boat hull").
const dryClip = Array.from({ length: 6 }, () => new THREE.Plane());
let dryOn = false;
function dryWater() {
  const dry = vehicle.shown && vehicle.parts?.dry;
  const sheets = dry?.length || dryOn ? waterSheets() : [];
  if (!dry?.length) {
    if (dryOn) { for (const o of sheets) for (const m of [].concat(o.material)) { m.clippingPlanes = null; m.needsUpdate = true; } dryOn = false; }
    return;
  }
  renderer.localClippingEnabled = true;
  const cam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera, eye = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
  vehicle.g.updateMatrixWorld(true);
  const toBoat = new THREE.Matrix4().copy(vehicle.g.matrixWorld).invert(), at = eye.clone().applyMatrix4(toBoat);
  const inside = dry.find((x) => x.box.containsPoint(at));
  let planes = null;
  if (inside) {
    // The box's six faces, each facing in (clipIntersection: only what is inside all six is cut).
    const b = inside.box, M = vehicle.g.matrixWorld, N = new THREE.Matrix3().getNormalMatrix(M);
    const faces = [[1, 0, 0, b.min.x], [-1, 0, 0, -b.max.x], [0, 1, 0, b.min.y], [0, -1, 0, -b.max.y], [0, 0, 1, b.min.z], [0, 0, -1, -b.max.z]];
    faces.forEach(([x, y, z, d], i) => { const n = new THREE.Vector3(x, y, z); const p = n.clone().multiplyScalar(d); dryClip[i].setFromNormalAndCoplanarPoint(n.applyMatrix3(N).normalize().negate(), p.applyMatrix4(M)); });
    planes = dryClip;
  }
  for (const o of sheets) {
    if (o.renderOrder < 10) o.renderOrder = 10;
    for (const m of [].concat(o.material)) {
      if (m.clippingPlanes !== planes) { m.clippingPlanes = planes; m.clipIntersection = true; m.needsUpdate = true; }
    }
  }
  dryOn = true;
  window.__dryState = { volumes: dry.length, inside: !!inside, sheets: sheets.length, eye: at.toArray().map((x) => +x.toFixed(2)), box: [dry[0].box.min.toArray(), dry[0].box.max.toArray()].map((v) => v.map((x) => +x.toFixed(2))) };
}
function groundOwner(dt) {
  if (!renderer.xr.isPresenting || !vr?.rig || !stageSet.world || !stageSet.doc || (ownerSeat && seatEyes != null) || vehicle.driving) return;
  if (performance.now() - roomMovedAt < 600 || performance.now() - groundAt < 200) return;
  groundAt = performance.now();
  const head = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld);
  const feet = vr.rig.getWorldPosition(new THREE.Vector3()).y;
  const hit = groundHit(head, feet);
  if (!hit) return;
  const off = hit.point.y - feet;
  if (Math.abs(off) < 0.08) return;
  // Where he was put on purpose (a Move to a floor he pointed at, a mark he took) he stays: a straight-down look from
  // his head missed that floor (a ledge's edge, a thin deck) and dropped him 115 m, then 200 m, into the Burj's lobby
  // and 11.9 m off the top of the falls (#3910 9251, 9254). Only a small step down there.
  const trust = ownerSeat ? stageSet.spotOf(ownerSeat)?.pos?.y : groundTrust;
  if (trust != null && Math.abs(feet - trust) < 0.3 && off < -0.5) return;
  // A drop he walked off (a ledge, the rock over the lake): he falls to it, by gravity, not put there in one frame.
  if (off < -0.6 && performance.now() - ownerFall.armed < 1500) { ownerFall.to = hit.point.y; ownerFall.v ||= 0; return; }
  if (ownerFall.to != null) return;
  vr.rig.position.y += off;
  if (Math.abs(off) > 0.5) vrNote('ground', `${off > 0 ? 'up' : 'down'} ${Math.abs(off).toFixed(2)} m onto the floor under you`);
}
window.__groundOwner = () => { groundAt = 0; groundOwner(1); };
// His fall off an edge: down at gravity's pace (9.8 m/s/s, at most 50 m/s) to what is under him, then on his feet.
const ownerFall = { armed: 0, to: null, v: 0 };
function fallOwner(dt) {
  if (ownerFall.to == null || !vr?.rig) return;
  if (!renderer.xr.isPresenting || vehicle.driving || ownerSeat) { ownerFall.to = null; ownerFall.v = 0; return; }
  const h = Math.min(dt, 0.1);
  ownerFall.v = Math.min(50, ownerFall.v + 9.8 * h);
  // What is under him now, not what was under the edge he left: walking on through a fall toward rising ground (a
  // hill's flank) he lands on it, not on the lower ground he stepped off toward and inside the hill.
  const head0 = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld), now = groundHit(head0, vr.rig.getWorldPosition(new THREE.Vector3()).y);
  if (now && now.point.y > ownerFall.to) ownerFall.to = now.point.y;
  const feet = vr.rig.getWorldPosition(new THREE.Vector3()).y, d = Math.min(ownerFall.v * h, feet - ownerFall.to);
  vr.rig.position.y -= Math.max(0, d);
  if (feet - d <= ownerFall.to + 1e-3) {
    vrNote('ground', `fell ${(ownerFall.from ?? feet) - ownerFall.to > 0 ? ((ownerFall.from ?? feet) - ownerFall.to).toFixed(1) : '?'} m off an edge, landed at ${ownerFall.v.toFixed(1)} m/s`);
    groundTrust = ownerFall.to; ownerFall.to = null; ownerFall.v = 0; ownerFall.from = null; ownerFall.armed = 0;
  } else if (ownerFall.from == null) ownerFall.from = feet;
}
window.__ownerFall = () => ({ ...ownerFall });
// A test's probe: the floor groundOwner would put feet at y (world) on, from a head at hx, hy, hz: its height minus feet.
window.__floorDown = (hx, hy, hz, feet) => { const h = groundHit(new THREE.Vector3(hx, hy, hz), feet); return h ? +(h.point.y - feet).toFixed(2) : null; };
function holdSeatEyes(dt) {
  if (!ownerSeat || !renderer.xr.isPresenting || !vr?.rig) return;
  // Walked or slid off the seat (stick or feet): you are up, and your body comes with you. It stayed on the seat,
  // and the mirror showed it there, not where you stood (#4784 368, and #359's walk forward off the log).
  const at = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld), s = stageSet.spotOf(ownerSeat);
  // (Not while the room moves: the agent turning 60 m off swung his spot metres a frame against a stale head, and
  // let him go 2 s after he was put there, #4784 610.)
  if (s && performance.now() - seatSince > 1500 && performance.now() - roomMovedAt > 250 && Math.hypot(at.x - s.pos.x, at.z - s.pos.z) > 0.75) {
    groundTrust = s.pos.y;   // still on the mark's floor (a ledge): no drop through it
    ownerSeat = null; window.__ownerSeat = null; seatEyes = null; ownerBody.sit(null);
    $('room-uses').dataset.key = ''; fillRoomUses();
    vrNote('seat', 'you walked off the seat: standing');
    return;
  }
  if (seatEyes == null) return;
  // His eyes from the camera's place in the rig, not its world matrix: that is a frame behind a move, and right after
  // a seat change it read the old place, threw him tens of metres and let him sink back (#4784 845).
  vr.rig.updateMatrixWorld(true);
  const eye = vr.rig.localToWorld((vr.camera || camera).position.clone()).y;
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
    // His head in the rig is the camera's own place in it (the camera is the rig's child): world matrices are a frame
    // behind any move.
    const inRig = (vr.camera || camera).position.clone();
    const headUp = inRig.y;
    inRig.y = 0;
    vr.rig.rotation.set(0, s.yaw + Math.PI - vr.pivot.rotation.y, 0);  // the rig looks down -Z
    vr.rig.position.copy(vr.pivot.worldToLocal(s.pos.clone())).sub(inRig.applyEuler(vr.rig.rotation));
    vr.bringPanel?.();
    if (sits) {
      // Your eyes where a seated person's are, standing or sitting where you are; your body sits on the seat.
      // Put there at once (#4784 845, the owner: "every time I change location it wants to drop me out of the skybox"):
      // his head's height came from the camera before it had moved with the rig, so the rig went as far off as the
      // move was long (38 m over a tower-top bench) and sank onto the seat from there.
      vr.rig.position.y = vr.pivot.worldToLocal(s.pos.clone().setY(s.pos.y + seat + 0.78)).y - headUp;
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
  return (p && !both ? pointingWords(p) + ' ' : '') + (l ? `(The owner is pointing at: ${l.words} Spot ${l.id}.) ` : '') + fightWords();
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
    // The trigger on the vehicle from outside it: he gets in (out: the watch's Vehicle, or stepping out of it).
    if (ray0 && !vehicle.driving && vehicle.hitBy(ray0)) { vehicle.board(); return; }
    if (watch.root?.visible && ray0 && !(fps && !fps.menu) && ray0.intersectObject(watch.root, true).length) { clickWatch('point'); return; }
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
window.__setGroup = () => stageSet.group;
// Tests: a flat wall put in the room under a name (a window's glass, a blocker), to prove what a node of that name does.
window.__roomWall = (name, min, max) => {
  const w = stageSet.world; if (!w) return false;
  const m = new THREE.Mesh(new THREE.BoxGeometry(Math.max(0.002, max[0] - min[0]), max[1] - min[1], Math.max(0.002, max[2] - min[2])), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.15, side: THREE.DoubleSide }));
  m.name = name; m.position.set((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
  w.add(m); m.updateMatrixWorld(true); forgetStops(w);
  // A wall to walkers too (the room's own surfaces were listed when it loaded).
  stageSet.index();
  if (stageSet.solid) { stageSet.solid.push(m); stageSet.solidBox.push(new THREE.Box3().setFromObject(m).applyMatrix4(w.matrixWorld.clone().invert()).expandByScalar(0.5)); }
  return true;
};
window.__Raycaster = THREE.Raycaster;
window.__setDoc = () => stageSet.doc;
window.__setFloor = () => stageSet.floor;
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
async function pointAnswer(ask, body) { const t = pendingVehicle?.get(ask); if (t) { pendingVehicle.delete(ask); t(body); return; } try { await api('POST', '/api/point-answer', { ask, ...body }); } catch (e) { report('point', e.message); } }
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
  bowling.clear(); grenades.clear(); optics.clear(); vehicle.clear(); mods.clear(); turrets.clear();
  if (!doc) { destruct.clear(); stageSet.clear(); settle(); return; }
  bg.name = '';
  adventure.start(null);
  bg.ready = stageSet.load(doc, () => ticket === setNow.ticket).then((on) => {
    if (!on) return;
    // Every shader the room needs, built now in the background (the browser's parallel compile), not on the frame he
    // first looks at a new kind of surface: a Windows browser builds each slowly, and a look round stalled for seconds.
    renderer.compileAsync?.(scene, camera).catch(() => {});
    destruct.load(doc, stageSet.group);
    stageSet.downOf = (id) => destruct.list.some((e) => e.id === id && e.dead);
    // A lamp is out when its destructible (named, else the one on its node) is broken.
    stageSet.lampDown = (id, node) => destruct.list.some((e) => e.dead && ((id && e.id === id) || (node && (e.def.node === node || [].concat(e.def.hit_nodes || []).includes(node)))));
    adventure.start(doc);  // an escape room starts in its start state
    if (doc.kind === 'dungeon') setTimeout(() => { if (stageSet.doc === doc) fillDungeon(doc).catch((e) => report('dungeon', e.message)); }, 1500);
    if (doc.theme === 'safari') setTimeout(() => { if (stageSet.doc === doc) startSafari(doc).catch((e) => report('safari', e.message)); }, 1500);
    setSndLoad(doc);
    bowling.load();
    if (bowling.on) addMsg('note', 'Bowling: in VR pick a ball up and roll it down the lane. On a screen, double-click the lane where you aim.');
    if (film.el.src) filmChanged();  // a film playing goes on this room's screens
    picMat.clear(); showPictures();  // the owner's pictures in this room's frames
    setupMirrors(); mirrorKey = `${stageSet.doc?.id}|${mirrorPictured().join(',')}`;
    $('room-uses').dataset.key = ''; fillRoomUses();
    setTimeout(() => sendPlaces(), 1500);   // the room's named places a body can stand by (#4784 596)
    scene.background = new THREE.Color(0x000000);
    settle();
  }, (e) => {
    if (ticket !== setNow.ticket) return;
    playAmbience(null);
    stageSet.clear();
    settle();
    scene.background = nebulaBg();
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
// The Nebula: the drawn sky (nebula.js), its plain colour if the device cannot make it.
function nebulaBg() { try { return nebulaSky(renderer, navigator.hardwareConcurrency > 2 ? 1024 : 512); } catch (e) { report('background', `nebula: ${e.message}`); return new THREE.Color(BACKGROUNDS.nebula); } }
window.__nebulaBg = () => nebulaBg();
window.__scene = () => scene;
// A test's look round from where the camera is, yaw degrees about it (the drawn sky at each heading).
window.__lookYaw = (deg) => { if (!controls) return; const t = controls.target, c = camera.position, r = Math.max(0.5, Math.hypot(c.x - t.x, c.z - t.z)), a = deg * Math.PI / 180;
  controls.target.set(c.x + Math.sin(a) * r, c.y + 0.6, c.z - Math.cos(a) * r); controls.update(); };
function setBackground(name) {
  groundTrust = null;
  if (HOLO) { showSet(null); scene.background = null; scene.fog = null; return; }  // the game behind is the room
  // A video can ask for its own background; the page's setting stays as it is.
  if (RENDER && renderJob?.background) name = renderJob.background;
  const set = GENERATED.includes(name) ? dungeonSet(name) : (state.sets || []).find((x) => x.id === name);
  if (stageSet.doc?.id !== set?.id) hands?.clear();
  if (grabs.size && stageSet.doc?.id !== set?.id) { for (const h of grabs.values()) h.frame.parent?.remove(h.frame); grabs.clear(); postHeld(); }  // the old room's things go with it
  showSet(set);
  setTimeout(warmNextRoom, 4000);
  if (set) return;
  vr?.floorFor(BACKGROUNDS[name] !== undefined ? name : 'picture');
  if (!(state.custom_backgrounds || []).includes(name)) {
    bg.name = '';
    scene.background = (BACKGROUNDS[name] === undefined || name === 'nebula') ? nebulaBg() : new THREE.Color(BACKGROUNDS[name]);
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
  // First person on the screen is an (emulated) headset session, and three keeps the canvas's size while one is
  // presenting: a phone turned to landscape drew its portrait picture stretched across (the owner, 2026-12-24:
  // "landscape seemed stretched, portrait was fine"). Its drawing size set here, its own way.
  if (renderer.xr.isPresenting && fps) {
    const c = renderer.domElement, pr = renderer.getPixelRatio();
    c.width = Math.floor(innerWidth * pr); c.height = Math.floor(innerHeight * pr);
  } else renderer.setSize(innerWidth, innerHeight, false);
  coverBackground();
  camera.aspect = (HOLO_3D ? innerWidth / 2 : innerWidth) / innerHeight;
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
  if (!twin) { if (vrmDetail && !twinFor) loadTwin(vrmDetail); return; }  // not loaded yet: the photo shows no body rather than the private one (a phone's first: it loads now)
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
  // On a phone the room goes up first, then the agent: both at once (the Proving Ground's 46 MB and 103 textures, the
  // agent's 25 MB with five 4096 px ones) stalled the room's parse and the page died at a minute in, every time; the
  // room first, then the agent, it came up (the owner's phone, 2026-12-23). At most 45 s held.
  if (onPhone() && !RENDER) {
    const t0 = performance.now(), roomDue = () => (state?.sets || []).some((x) => x.id === state.background) && stageSet.doc?.id !== state.background;
    while (performance.now() - t0 < 45000 && (roomDue() || (stageSet.phase && !/^(up|shown)/.test(stageSet.phase)))) await new Promise((r) => setTimeout(r, 300));
    vrNote('phone', `agent after the room: held ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    if (ticket !== loading) return;
  }
  const loader = new GLTFLoader();
  loader.register((p) => new VRMLoaderPlugin(p));
  // A device that did not survive this body last time (its app was killed) gets a lighter one.
  // The hologram's page (the SteamVR watch's, headless) is stopped mid-load whenever the watch app restarts: that is not
  // a crash, and counting it lightened the body (#4784 551: "lightened 2x after a crash" at each restart).
  const failed = RENDER || HOLO ? 0 : loadStarted(id);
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
    // (On a phone the twin waits for its first photo or video: two whole bodies at once, the second parsed as the first
    // went to the graphics chip, was where the owner's phone died, 55 s in, each time, 2026-12-23.)
    if (vrmDetail) { v.scene.traverse((o) => o.layers.set(OWNER_ONLY)); if (!RENDER && !onPhone()) loadTwin(id); }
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
    // A part that is on plays its own hold's clip (parts.js), when this body's fit has it.
    motion.alias = (name) => {
      for (const p of motion.props.list) {
        const fits = p.item?.weapon?.attachments && motion.props.hash && p.fits?.[motion.props.hash]?.clips;
        const to = fits ? partClip(p.name, p.item, name, (c) => !!fits[c]) : name;
        if (to !== name) return to;
      }
      return name;
    };
    motion.upperOnly = (clip) => { const sat = postureOf(motion.idleName); return (sat === 'seated' || sat === 'floor' || sat === 'perch') && postureOf(clip) === 'standing' && !/(stand|get)[-_ ]?up/i.test(clip); };
    motion.props.handFull = (bone) => {
      try {
        const side = /^(left|right)Hand$/.exec(bone || '')?.[1];
        if (side && hands?.agentHolds?.has(side)) return true;  // a thing handed over or caught
        const b = vrm?.humanoid?.getNormalizedBoneNode(bone);
        return !!b && [...grabs.values()].some((h) => h.frame.parent === b);  // a room's own thing picked up
      } catch { return false; }
    };
    motion.props.worn = [...(state?.worn || [])];
    motion.props.sync(state?.props);
    packNow();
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
    // Its face for the panel beside its words (#4784 738), taken once it stands in its own pose.
    agentFace = null; faceDue = { id, at: performance.now() + 1500 }; faceAgain = [8000, 25000].map((ms) => performance.now() + ms); faceSig = null;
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
  if (RENDER || HOLO) {
    // A video: the whole body, with room for arms up and steps aside; or waist up, or head and shoulders.
    const tan = Math.tan(THREE.MathUtils.degToRad(FOV / 2));
    const how = (HOLO ? 'full' : renderJob?.framing) || 'full';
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

// Frame times all through a VR session (#4784 591: only its first 10 s were logged): each minute, the rate, the
// longest frame, how many ran long, and what was in the room, so a slow fight leaves numbers.
// A long gap is the page busy (its longest task, the browser's own count) or the headset holding frames back (taken
// off, the dashboard up: the session not visible), and the note says which (#4784 905: 29 s frames, cause unknown).
const perf = { n: 0, worst: 0, slow: 0, at: 0, task: 0, hidden: 0, hidAt: 0 };
try { new PerformanceObserver((l) => { for (const e of l.getEntries()) perf.task = Math.max(perf.task, e.duration); }).observe({ type: 'longtask' }); } catch { /* not in this browser */ }
// What held the page (the owner's page busy 2-3 s at a time with nothing out, 2026-12-25, cause unknown): the
// browser's own account of each long frame over 300 ms, its scripts by what started them and where; the longest of
// each minute go in its report.
try {
  new PerformanceObserver((l) => {
    for (const e of l.getEntries()) {
      if (e.duration < 300) continue;
      const sc = [...(e.scripts || [])].sort((a, b) => b.duration - a.duration).slice(0, 2)
        .map((x) => `${x.invoker || x.invokerType || '?'} ${(x.sourceFunctionName || '').slice(0, 40)}@${String(x.sourceURL || '').split('/').pop()}:${x.sourceCharPosition ?? ''} ${x.duration | 0}ms`).join(' + ');
      (perf.held ||= []).push([e.duration | 0, sc || `no script (render ${Math.max(0, (e.renderStart ? e.startTime + e.duration - e.renderStart : 0)) | 0} ms, style ${(e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0) | 0} ms)`]);
    }
  }).observe({ type: 'long-animation-frame', buffered: false });
} catch { /* not in this browser */ }
renderer.xr.addEventListener('sessionstart', () => {
  const se = renderer.xr.getSession();
  se?.addEventListener('visibilitychange', () => {
    const now = performance.now();
    if (se.visibilityState !== 'visible') perf.hidAt ||= now;
    else if (perf.hidAt) { perf.hidden += now - perf.hidAt; perf.hidAt = 0; }
  });
});
// And where each frame's time goes (the owner, 2026-12-23: the Proving Ground at under 10 fps on his VR PC): the page's
// own parts between marks, summed over the minute, the draw last; with the draw calls and triangles of the last frame.
const perfParts = {};
let perfLast = 0;
const pm = (name) => { const t = performance.now(), d = t - perfLast; perfParts[name] = (perfParts[name] || 0) + d; if (d > 200) { const w = window.__bigParts ||= []; w.push([name, Math.round(d), Math.round(t / 1000)]); if (w.length > 40) w.shift(); } perfLast = t; };
// (Tests: the long frames' gaps between frames: what ran outside the frame, a GLB's parse or a pause.)
{ let lastF = performance.now(); const tick = () => { const t = performance.now(); if (t - lastF > 800) { const w = window.__bigGaps ||= []; w.push([Math.round(t - lastF), Math.round(t / 1000)]); if (w.length > 40) w.shift(); } lastF = t; requestAnimationFrame(tick); }; requestAnimationFrame(tick); }
// The shader programs built (tests): each one's material type and its key's first part, to find what built new ones.
window.__transmissive = () => { const out = []; scene.traverse((o) => { for (const m of [].concat(o.material || [])) if (m?.transmission > 0 && o.visible) { let top = o; while (top.parent && top.parent !== scene && !top.userData?.npc) top = top.parent; out.push(`${m.name}@${o.name}<${top.name || top.type}`); } }); return [...new Set(out)]; };
// (Tests: who draws into a target of its own, by caller, while __rtLog is on.)
{ const set0 = renderer.setRenderTarget.bind(renderer); window.__rtCalls = {}; renderer.setRenderTarget = (t, ...r) => { if (window.__rtLog && t && !t.isXRRenderTarget) { const k = (new Error().stack || '').split('\n').slice(2, 4).map((x) => x.trim().replace(/\(.*\/app\.js/, '(app.js')).join(' < '); window.__rtCalls[k] = (window.__rtCalls[k] || 0) + 1; } return set0(t, ...r); }; }
window.__programKeys = () => (renderer.info.programs || []).map((p) => `${p.name}|${String(p.cacheKey || '')}`);
window.__perfParts = () => ({ ...Object.fromEntries(Object.entries(perfParts).map(([k, v]) => [k, Math.round(v)])), calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, programs: (renderer.info.programs || []).length });
function perfTick(ms) {
  if (!renderer.xr.isPresenting) { perf.at = 0; return; }
  const now = performance.now();
  if (!perf.at) { Object.assign(perf, { n: 0, worst: 0, slow: 0, at: now }); return; }
  perf.n++; perf.worst = Math.max(perf.worst, ms); if (ms > 50) perf.slow++;
  if (now - perf.at < 60000) return;
  const secs = (now - perf.at) / 1000, live = npcs.live.filter((n) => !n.dead).length;
  const parts = Object.entries(perfParts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} ${(v / Math.max(1, perf.n)).toFixed(1)}`).join(', ');
  vrNote('vr_parts', `ms a frame: ${parts}; ${renderer.info.render.calls} draws, ${Math.round(renderer.info.render.triangles / 1000)}k triangles`);
  for (const k in perfParts) delete perfParts[k];
  vrNote('vr_frames', `${(perf.n / secs).toFixed(0)} fps over ${secs.toFixed(0)} s, longest ${perf.worst.toFixed(0)} ms, ${perf.slow} over 50 ms; enemies ${live}, room ${stageSet.doc?.id || stageSet.id || 'none'}${game.on ? ', game on' : ''}; page busy at most ${perf.task.toFixed(0)} ms at once, headset paused ${((perf.hidden + (perf.hidAt ? now - perf.hidAt : 0)) / 1000).toFixed(1)} s`);
  if (perf.held?.length) { vrNote('vr_held', perf.held.sort((a, b) => b[0] - a[0]).slice(0, 4).map(([d, w]) => `${d} ms: ${w}`).join(' | ')); perf.held = []; }
  Object.assign(perf, { n: 0, worst: 0, slow: 0, at: now, task: 0, hidden: 0, hidAt: perf.hidAt ? now : 0 });
}
let lastFrameDt = 0;
function animate() {
  const now = performance.now();
  perfTick(now - lastFrame);
  const dt = fixedDt || Math.min((now - lastFrame) / 1000, 0.1);
  lastFrameDt = (now - lastFrame) / 1000;
  perfLast = performance.now();
  touchPlay?.step();
  pm('start');
  steadyFrame();
  if (fps) { try { fps.step(dt); } catch (e) { if (!fps.fault) { fps.fault = true; report('fps', `first person step failed: ${e.message}`); } } }
  pm('fps');
  lastFrame = now;
  elapsed += dt;
  const t = elapsed;
  frames++;
  torchTick(now);
  // The music's bands and beat, every frame: the room reacts to them and every body dances in time with them.
  sound.step(dt);
  music_.beat = sound.beat;
  pm('sound');
  const head = vr?.update(dt) || null;
  pm('vr-update');
  hands.step(dt);
  grenades.step(dt);
  optics.step(dt);
  mods.step(heldGuns());
  bowling.update(dt);
  if (motion?.props && !motion.props.onFire) {
    // A flamethrower's fire clip holds its stream on (the owner, 2026-12-12: its sound only, never the flames), kept
    // lit while the clip's fire events keep coming; any other weapon a round each event.
    motion.props.onFire = (o, clip = '') => {
      lastClipFire = clip;
      const wd = wfx.of?.(o);
      // A spun gun (the minigun) is never fired a round an event: that sounded its single-shot report once a loop,
      // "shooting like the handgun every second" (#4784 714/716). Its clip holds the trigger like a flamethrower's, so
      // it spools, fires at its rate with its looping sound and spools down; in a fight the agent's own hold has it.
      const held = wd?.w?.projectile?.kind === 'flame_stream' || !!wd?.w?.fire_control?.spin;
      if (!held) return fx.fire(o);
      if (wd?.w?.fire_control?.spin && (npcFight || spinWas)) return true;   // the fight's own hold fires it
      if (!clipFlames.has(o)) wfx.trigger(o, true);
      clipFlames.set(o, performance.now() + 1600);
      return true;
    };
    motion.props.onLoad = (o) => fx.watch(o);
    // A fitted weapon's slide locks back on an empty magazine; its reload clip refills it (store 0.103).
    motion.props.rounds = (o) => { const wd = wfx.of(o); return wd ? wfx.st(o, wd).rounds : null; };
    motion.props.onReload = (o) => { if (wfx.of(o)) wfx.reload(o); };
    motion.props.onReloaded = (o) => { if (wfx.of(o)) wfx.reloaded(o); };
    motion.props.onShell = (o) => { if (wfx.of(o)) wfx.shell(o); };
    for (const h of motion.props.held.values()) if (h.obj) fx.watch(h.obj);
  }
  agentHeldFire(dt);
  agentAimStep();
  stepFinders();
  stepWatch(dt);
  stepOwnerWear(dt);
  pm('hands-guns');
  fx.update(dt); pm('fx');
  wfx.update(dt); pm('wfx');
  turrets.update(dt); pm('turrets');
  gamePunches(dt);
  game.update(dt);
  itemSounds.step(dt, heldBlades());
  ownerMelee(dt);
  fpsZero();
  ownerAmmo(dt);
  laserWatch(dt);
  agentAimWatch();
  shooter.update();
  fitToViewer(head);
  // In AR your own floor is the floor: no patch of ours on it.
  placeShadow(ownShadow, vrm, !vr?.ar && !stageSet.shadow);  // a set draws its own under this body
  if (meeting.on) meeting.update(dt, head || camera.position);
  holdSeatEyes(dt);
  stepPatches();
  // A fault in the vehicle never takes his view (#4784 844, the owner: "as soon as I entered the saucer, the screen
  // went black": a call to a function 0.4.285 took out threw every frame, before anything was drawn). Reported once a
  // fault, and the rest of the frame goes on.
  pm('fx-game');
  try { play.step(dt); } catch (e) { if (!play.fault) { play.fault = true; report('play', `the shared game's step failed: ${e.message}`); } }
  try { dryWater(); } catch (e) { if (!dryWater.fault) { dryWater.fault = true; report('vehicle', `dry volumes: ${e.message}`); } }
  // (Each its own mark: together they were 40-60 ms of a 6 fps frame on rock-hill, 2026-12-23, and named as one.)
  try { destruct.step(dt); pm('destruct'); vehicleCrush(); pm('vehicle-crush'); driveHands(); liveGuns(); pm('vehicle-guns'); foesTick(dt); pm('foes'); safariTick(dt); pm('safari'); if (course.on) { if (course.on.room !== stageSet.doc?.id) course.end(null); else course.tick(dt); } vehicle.step(dt); pm('vehicle-sim'); if (vehicle.sim && vehicle.c?.store) vehAudio.update(dt, vehicle.sim); } catch (e) {
    const m = String(e?.message || e);
    if (vehicleFault !== m) { vehicleFault = m; report('vehicle', `vehicle step failed: ${m}`); }
  }
  pm('vehicle-rest');
  carryAgent(); pm('carry-agent');
  comfortRing(dt);
  vrGauge(); pm('gauge');
  underwaterView(dt); pm('underwater');
  groundOwner(dt); pm('ground-owner');
  fallOwner(dt); pm('fall-owner');
  // Driving, his body's hands are on the wheel (the screen's hands are wherever the view keeps them).
  ownerBody.update(dt, renderer.xr.isPresenting && !vr.ar ? renderer.xr.getCamera() : null, ownerHands());
  pm('owner-body');
  vehicleFx(dt); vehicleWaterFx(dt);
  vehicleRam(dt);
  driveLog(dt);
  deathTick();
  pm('veh-fx');
  npcTick(dt);  // the enemies, with or without the agent's body
  pm('veh-fx-npcs');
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
      // On its sights: the body is turned to the target, and the head stays with the gun, not wrung round after him
      // on top of that turn (#4784 815, the owner: "your sniper head is twisted too far").
      if (gameAim) look = { x: 0, y: 0, yaw: 0 };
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
    if (gameAim) { look.aim = gameAim.pitch || 0; look.aimYaw = gameAim.twist || 0; }
    const em = vrm.expressionManager;
    // The voice's level, or a soft flutter while text arrives without speech.
    let level = voiceLevel();
    // Talking (the agent's voice heard, or a typed reply being spoken): the talk loop plays.
    if (level > 0.03 || (speech.playing && !$('speech').paused)) lastSpoke = now;
    motion.talking = !walking && now - lastSpoke < 1200;
    if (level === 0 && performance.now() < textMouthUntil) level = 0.25 + 0.2 * Math.abs(Math.sin(t * 11));
    mouthLevel += (level - mouthLevel) * Math.min(1, dt * 18);
    motion.thinkingOn = thinking;
    // Before the props are placed this frame (#4784 168: the clip's chair flickered in as the loop turned over).
    if (motion.props) motion.props.roomSeat = onRoomSeat();
    pm('agent-look');
    walkTick(dt);
    pm('agent-walk');
    motion.update(dt, mouthLevel, look);
    pm('agent-clip');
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
    applyAgentKick(dt);
    pm('agent-motion');
    puppet?.update(dt);  // the agent's live pose: after the clip and the page's own face, before the VRM update
    hairGuard.step();  // the backpack's hair collider where the chest is now, before the springs move
    // Its hair and cloth springs (239 joints, 88 colliders: a fifth of the page's own frame) every frame only while it
    // is seen near: out of view or over 10 m off, at 12 a second, the time between given to them at once.
    const sb = vrm.springBoneManager, seen = springSeen();
    springDt += dt;
    if (sb && !seen && springDt < 1 / 12) { vrm.springBoneManager = undefined; try { vrm.update(dt); } finally { vrm.springBoneManager = sb; } }
    else if (sb && !seen) { vrm.springBoneManager = undefined; try { vrm.update(dt); } finally { vrm.springBoneManager = sb; } sb.update(Math.min(springDt, 0.1)); springDt = 0; }
    else { vrm.update(dt); springDt = 0; }
    window.__onFrame?.(dt);   // tests: the agent's pose as it is drawn this frame
    wornLook?.apply(vrm);  // the look's shape keys, again after the expressions
  }
  if (stageSet.group) {
    const hips = vrm?.humanoid?.getNormalizedBoneNode('hips')?.getWorldPosition(new THREE.Vector3());
    stageSet.bands = sound.bands;
    pm('agent-vrm');
    stageSet.update(renderer.xr.isPresenting ? renderer.xr.getCamera() : camera, hips, framing.top || 1.6, renderer.xr.isPresenting, dt);
    // A dungeon's torches: the lights go to those nearest him (or the camera).
    if (stageSet.dungeonStep && stageSet.world) { const c = (renderer.xr.isPresenting && headCam()) || camera; stageSet.dungeonStep(dt, stageSet.world.worldToLocal(new THREE.Vector3().setFromMatrixPosition(c.matrixWorld)), (npcs?.live || []).filter((n) => !n.dead && n.holder).map((n) => n.holder.position)); }
    if (controls && !renderer.xr.isPresenting && !ownerSeat) stageSet.clampControls(controls);  // a viewer seat is outside the set's camera arc
  }
  // The fight show: the view's middle follows the agent, the orbit turning slowly round it.
  if (fightShow && controls && vrm && !renderer.xr.isPresenting) controls.target.lerp(vrm.scene.getWorldPosition(new THREE.Vector3()).setY(vrm.scene.getWorldPosition(new THREE.Vector3()).y + 1), 0.04);
  if (controls && !renderer.xr.isPresenting) controls.update();
  // In the frame, before it is drawn, with the camera's layers (in the headset a picture taken between frames was black).
  // Taken again when what it wears changes, and twice more after a load (the owner, 2026-12-17: the picture was the
  // body as it first stood, a default look, not as it is dressed: clothes and worn things arrive after the first one).
  if (vrm && !faceDue && !RENDER) {
    const now = performance.now();
    if (faceAgain.length && now > faceAgain[0]) { faceAgain.shift(); faceDue = { id: vrmId, at: now }; }
    else if (now - faceSigAt > 2000) {
      faceSigAt = now;
      const sig = JSON.stringify([state?.worn || [], state?.avatars?.find((a) => a.id === vrmId)?.look || null, state?.adult_view || false]);
      if (faceSig != null && sig !== faceSig) faceDue = { id: vrmId, at: now + 1500 };
      faceSig = sig;
    }
  }
  // (Never in a fight or at the wheel: it waits for a quiet moment.)
  if (faceDue && performance.now() > faceDue.at && vrm && (npcs.attack || vehicle.driving || npcs.live.some((n) => !n.dead))) faceDue.at = performance.now() + 3000;
  if (faceDue && performance.now() > faceDue.at && vrm) {
    const id = faceDue.id; faceDue = null;
    if (vrmId === id) try { agentFace = faceShot(renderer, scene, vrm, 128, camera.layers.mask); if (agentFace) { agentFace.dataset.id = id; agentFace.dataset.n = String(++faceN); } } catch (e) { report('face_failed', e.message); }
  }
  pm('room-rest');
  if (HOLO_3D) holoEyes();
  else if (!skipDraw) { if (fps?.chase() && renderer.xr.isPresenting && !lensCam()) drawChase(); else renderer.render(scene, lensCam() || camera); }
  pm('draw');
  if (HOLO) { holoFrame(); holoWatch(); }
}

// --- state and settings --------------------------------------------------
// A gun's switched parts (parts.js): taken from the state; when one changed, every copy of the gun shows or hides the
// part, and the hold the agent is standing in is loaded again (the stock out is another clip and another gun file).
let partsWas = '{}';
function applyParts() {
  const now = JSON.stringify(state.parts || {});
  setPicks(state.parts);
  if (now === partsWas) return;
  partsWas = now;
  scene.traverse((o) => { const n = o.userData?.prop; const it = n && itemSounds.itemOf(n); if (it?.weapon?.attachments) showParts(n, it, o); });
  if (motion?.idleName?.startsWith('weapon-')) motion.useIdle(motion.idleName).catch(() => {});
  if (motion?.talkName?.startsWith('weapon-')) motion.useTalk(motion.talkName).catch(() => {});
}
function applyState() {
  applyParts();
  music_.tempo = state.tempo || {};
  npcs.setDefs(state.npcs);
  setBackground(state.background);
  showPictures();
  { const k = `${stageSet.doc?.id}|${mirrorPictured().join(',')}`; if (k !== mirrorKey && stageSet.world) { mirrorKey = k; setupMirrors(); } }  // a picture into a mirror, or out
  if (stageSet.doc) fillRoomUses();  // a clip that came in makes its room prop usable
  $('zoom').value = state.zoom;
  $('look').checked = state.look_at_you;
  if ($('stay')) $('stay').checked = !!state.stay_by_side;
  if ($('veh-crash')) $('veh-crash').checked = state.vehicle_crash_damage !== false;
  if ($('veh-attack')) $('veh-attack').checked = state.vehicle_attack_damage !== false;
  $('speak').checked = state.speak_replies;
  $('voice-model').value = state.voice_model || '';
  fillGestures();
  motion?.props.setBody(state.avatars?.find((a) => a.id === vrmId));
  motion?.props.sync(state.props);
  itemSounds.setProps(state.props);
  // His fitted parts again on each gun's new item (its shots through his suppressor, its flash hidden).
  for (const g of state.props || []) if (g.item?.weapon && g.item.sockets) ownerParts(g);
  $('game').hidden = !game.on && !game.guns(itemSounds.items).length;
  wearNow();
  pickIdle();
  fillVoices();
  fill($('background'), state.backgrounds, state.background, { ...Object.fromEntries(GENERATED.map((id) => [id, roomTitle(id)])), ...Object.fromEntries((state.sets || []).map((x) => [x.id, x.title])) });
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
      return { label: `${on ? 'Take off' : 'Put on'} ${label}`, image: propThumb(p), caption: ownerBody.vrm ? '' : 'needs a body: pick an outfit', fn: () => { setOwnerWorn(on ? worn.filter((n) => n !== p.name) : [...worn.filter((n) => !heads.some((h) => h.name === n)), p.name]); again(youMenu()); } };
    }),
    back,
  ];
}
// Bodies for you: the versions of the body you wear first (the same store body: a cape, a cheerleader), then the rest.
function outfitMenu() {
  const again = (items) => openMenu(items);
  const mine = state?.avatars?.find((a) => a.id === ownerBody.id);
  const list = [...(state?.avatars || [])].sort((x, y) => (y.store && y.store === mine?.store) - (x.store && x.store === mine?.store)).slice(0, 10);
  return [...list.map((a) => ({ label: `${a.id === ownerBody.id ? '✓ ' : ''}${a.name.replace(/ — VRM Avatar$/, '')}`, image: avatarThumb(a), fn: () => { pickOwnerBody(a.id); again(youMenu()); } })),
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
window.__problemMenu = () => problemMenu().map((x) => x.label);
window.__homeLabels = (where) => homeItems(where).map((x) => x.label);
window.__openThings = () => openMenu(() => thingsMenu(0), 'Things');
window.__watchMenuClose = () => { watchMenuTo(null); showSides(); };
window.__sideLabels = (title) => vr?.sides.find((x) => x.stack[0]?.title === title)?.menu?.items.map((x) => x.label) || null;
window.__ownerWear = () => ownerProps && [...ownerProps.held].map(([n, h]) => ({ name: n, shown: !!h.frame?.visible, bone: h.frame?.parent?.name || null, at: h.holder ? h.holder.getWorldPosition(new THREE.Vector3()).toArray().map((x) => +x.toFixed(3)) : null }));
window.__ownerHead = () => ownerBody.vrm?.humanoid?.getNormalizedBoneNode('head')?.getWorldPosition(new THREE.Vector3()).toArray().map((x) => +x.toFixed(3)) || null;
function bodiesMenu() {
  const back = { label: 'Back', fn: () => openMenu(() => thingsMenu(0), 'Things') };
  const list = [...(state?.avatars || [])].sort((x, y) => (!!y.link - !!x.link) || byName((a) => a.name)(x, y)).slice(0, onWatchList() ? 999 : 12);
  return [...list.map((a) => ({ label: `${a.id === state.active ? '✓ ' : ''}${a.link ? '★ ' : ''}${a.name.replace(/ — VRM Avatar$/, '')}`, image: avatarThumb(a), fn: () => { if (a.id !== state.active) patch({ active: a.id }); } })),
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
  // Prone (the Barrett's, #3910 9234): no talk loop of its own, so the face talks and it stays down.
  return /prone/.test(n) ? 'prone' : /floor/.test(n) ? 'floor' : /perch/.test(n) ? 'perch' : /seat|sit|chair|bench|sofa|couch/.test(n) ? 'seated' : POLE_CLIP.test(n) ? 'pole' : 'standing';
}
const TALK_FOR = { seated: 'seated-talk-loop', floor: 'floor-sit-talk-loop', perch: 'perch-talk-loop' };
function pickTalk(idle = motion?.idleName) {
  if (!motion) return;
  const names = (state?.animations || []).filter((n) => !refused(n));
  const want = postureOf(idle), has = (n) => (names.includes(n) ? n : names.includes(`bnb-${n}`) ? `bnb-${n}` : '');
  // A gun worn and held at the carry: its own talk loop (#4784 602, 603), one of its variants, kept while it is worn.
  const carrying = !!idle && idle === carryIdle(), gun = carrying ? weaponTalk(idle) : '';
  // Aiming or firing in a fight: the fight clip stays on the body and the face talks (#4784 675: "when you start
  // talking while you're shooting, there's no animation for that"; the plain talk loop took the gun's pose away).
  // BnB #4784 677.
  // Also while any firing or aiming clip is on the body (a spun gun's fire_start/fire_loop/fire_end, a fire move asked
  // for, a fight under way): the store's talk loops are carry clips and always lowered the gun (#4784 719/720).
  const FIRING = /^(bnb-)?weapon-.+-(aim|fire|auto|fire_start|fire_loop|fire_end)$/;
  let aiming = false;
  try { aiming = !!gameAim || !!spinWas || !!npcFight || FIRING.test(idle || '') || FIRING.test(motion.clip?.name || ''); } catch { /* before the fight code loads */ }
  // With its own aim-talk or fire-talk loop for the stance (#4784 728), that loop: the gun stays up and the body talks.
  const upTalk = aiming ? gunUpTalk(motion.clip?.name && FIRING.test(motion.clip.name) ? motion.clip.name : idle) : '';
  // A gun held with no standing talk loop of its own (the newer guns serve a seated one only, #4784 974, the owner:
  // "they disappear when you start talking"): its carry stays on the body and the face and hands talk; the plain
  // talk loop holds no gun and put it away for the line.
  if (carrying && !gun && want === 'standing' && !aiming) {
    window.__talkPick = { idle, posture: want, talk: '' };
    if (motion.talkName) { vrNote('talk_loop', `none (${idle} kept)`); motion.useTalk('').catch((err) => report('motion_failed', `talk loop: ${err.message}`)); }
    return;
  }
  // Seated with a gun in hand (riding in a vehicle): the gun's own seated talk loop, one of its variants (the owner,
  // 2026-12-21, #4784 920: "you're not using the sitting with a pistol in hand and talking animation because the grip's
  // all wrong"); never a standing one over a seated body.
  // Aiming from the seat (its seated aim or fire on the body): that clip stays and the face talks, or its own
  // aim-talk loop when the store fits one; the seated talk loop is the low ready, the gun down in the footwell.
  if (want === 'seated' && aiming && /-seated-(aim|fire)$/.test(idle || '')) {
    window.__talkPick = { idle: idle || '', posture: want, talk: upTalk };
    if (motion.talkName !== upTalk) { vrNote('talk_loop', upTalk || 'none (face and hands only)'); motion.useTalk(upTalk).catch((err) => report('motion_failed', `talk loop ${upTalk}: ${err.message}`)); }
    return;
  }
  if (want === 'seated') {
    const sat = [];
    for (const w of state?.worn || []) for (const n of names) if (new RegExp(`^(bnb-)?weapon-${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-seated-talk-loop(-\\d+)?$`).test(n)) sat.push(n);
    if (sat.length) {
      const pick = sat.includes(motion.talkName) ? motion.talkName : sat[Math.floor(Math.random() * sat.length)];
      window.__talkPick = { idle: idle || '', posture: want, talk: pick };
      if (motion.talkName !== pick) { vrNote('talk_loop', pick); motion.useTalk(pick).catch((err) => report('motion_failed', `talk loop ${pick}: ${err.message}`)); }
      return;
    }
  }
  const name = aiming && want !== 'seated' ? upTalk : aiming ? has(TALK_FOR[want] || '') : gun || (want === 'standing' ? (names.find((n) => n === 'talk-loop') || names.find((n) => n.endsWith('-talk-loop') && !n.startsWith('weapon-') && postureOf(n) === 'standing') || '')
    : has(TALK_FOR[want] || ''));
  window.__talkPick = { idle: idle || '', posture: want, talk: name };
  if (motion.talkName === name) return;
  vrNote('talk_loop', name || 'none (face and hands only)');
  motion.useTalk(name).catch((err) => report('motion_failed', `talk loop ${name}: ${err.message}`));
}
// weapon-<id>-<stance>-aim (or -fire, -auto, -fire_loop...) → weapon-<id>-<stance>-aim-talk-loop / -fire-talk-loop,
// when this body has it fitted.
function gunUpTalk(clip) {
  const m = /^(?:bnb-)?(weapon-.+)-(aim|fire|auto|fire_start|fire_loop|fire_end)$/.exec(clip || '');
  if (!m) return '';
  // Full auto has its own on some guns (the MAC-10's auto-talk-loop), else the fire one.
  const ok = (c) => (state?.weapon_talk_clips || []).includes(c) && !refused(c);
  const want = [m[2] === 'aim' ? 'aim' : m[2] === 'auto' ? 'auto' : 'fire', 'fire'].map((k) => `${m[1]}-${k}-talk-loop`);
  return want.find(ok) || '';
}
window.__gunUpTalk = (c) => gunUpTalk(c);
window.__pickTalkFor = (idle) => { pickTalk(idle); return window.__talkPick; };
// The ground under a spent casing, in the world: the room's first surface below it within 30 m (the floor under the
// owner when there is no room), or null.
const casingRay = new THREE.Raycaster();
function casingGround(p) {
  const room = stageSet.world;
  if (!room) return 0;
  casingRay.set(p.clone().setY(p.y + 0.05), new THREE.Vector3(0, -1, 0)); casingRay.far = 30;
  const h = casingRay.intersectObject(room, true).find((x) => !x.object.userData?.ui);
  return h ? h.point.y : null;
}
const weaponTalkPick = new Map();
function weaponTalk(carry) {
  const base = carry.replace(/-standing-(carry|idle)$/, '-standing-talk-loop');
  const all = (state?.weapon_talk_clips || []).filter((n) => (n === base || n.startsWith(`${base}-`)) && !refused(n));
  if (!all.length) return '';
  if (!all.includes(weaponTalkPick.get(base))) weaponTalkPick.set(base, all[Math.floor(Math.random() * all.length)]);
  return weaponTalkPick.get(base);
}
// Clips the store says this body must not play (an animal that is not made to dance).
let bodyId = '';
function refused(name) {
  const clips = state?.avatars?.find((a) => a.id === bodyId)?.blocked?.clips || [];
  return clips.includes(name) || clips.includes(name.replace(/^bnb-/, ''));
}
window.__idleNow = () => motion?.idleName ?? null;
// A gun worn and not in use: its one-handed carry (the store's weapon-<item>-standing-carry, BnB #3910 8945: the gun
// hangs in the right hand at the side, a backpack tank stays on the back) is the standing idle, fitted to this body.
// A weapon worn with a shield: the pair's own carry first (weapon-<item>-with-<shield>-standing-carry, BnB #3910
// 9088: the sword or pistol in the right hand, the shield on the left), else the weapon's alone.
function carryIdle() {
  const worn = state?.worn || [], ok = (c) => (state?.carry_clips || []).includes(c) && !refused(c);
  const shields = worn.filter((n) => /shield/.test(n) || state?.props?.find((p) => p.name === n)?.item?.class === 'shield');
  // With a shield: the pair's idle (shield relaxed at the side, #4784 661), else the pair's carry.
  for (const name of worn) for (const s of shields) for (const k of ['idle', 'carry']) { const c = `weapon-${name}-with-${s}-standing-${k}`; if (s !== name && ok(c)) return c; }
  for (const name of worn) { const c = `weapon-${name}-standing-carry`; if (ok(c)) return c; }
  for (const name of worn) { const c = `weapon-${name}-standing-idle`; if (ok(c)) return c; }   // no carry clip: its idle
  return '';
}
window.__carryIdle = carryIdle;
function pickIdle() {
  // A spun gun's trigger down: its firing loop holds over the carry (spinBody).
  // In a fight, its gun's aim (or firing) clip stays over the carry: a worn shield's pair carry had taken it back.
  // Riding with a gun worn: its own seated idle (the store's low ready, #4784 925) over the plain seated one.
  // A gun with no seated idle: its seated talk loop, the store's seated hold for it (the owner, 2026-12-22: "its just
  // the idle sitting animation and the gun hovers a few feet from its hand": the AKM has only weapon-akm-rifle-seated-
  // talk-loop, and the SPR4's seated hold is one too, #4784 945).
  const gunSit = riding && (state?.worn || []).flatMap((w) => [`weapon-${w}-seated-idle`, `weapon-${w}-seated-talk-loop`]).find((n) => (state?.animations || []).includes(n) && !refused(n));
  const sitClip = riding && (/-seated-(aim|fire)$/.test(gameAim?.clip || '') ? gameAim.clip : gunSit || ['seated-idle-loop', 'sitting-idle'].find((n) => (state?.animations || []).includes(n)));
  const idle = sitClip ? sitClip : spinWas?.looping ? `${spinWas.base}fire_loop` : gameAim?.clip && !(walking && /^weapon-.+-walking/.test(walking.clip)) ? gameAim.clip : walking ? walking.clip : roomUse?.play ? roomUse.play : carryIdle() || (refused(state?.idle || '') ? '' : state?.idle || '');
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
// The room's destructibles (destruct.js): worn by rounds and blasts, crushed by a vehicle, fallen at nothing.
const destruct = new Destructibles({
  set: stageSet, scene,
  play: (k, at, g) => setSndPlay(k, at, g),
  effect: (kind, at, size) => { fx.flash(at, 1.5 * size, kind === 'splinters' ? 0xc8a070 : 0xd9d2c4); fx.flash(at.clone().add(new THREE.Vector3(0, 1, 0)), 2.5 * size, 0x8a8580); },
  note: (t) => vrNote('destruct', t),
});
window.__destruct = () => destruct.snapshot();
window.__destructObj = destruct;
window.__lamps = () => ({ lamps: stageSet.lamps?.length || 0, lit: stageSet.lampsLit || 0, on: (stageSet.lampPool || []).filter((l) => l.intensity > 0).map((l) => l.position.toArray().map((v) => +v.toFixed(1))) });
window.__Box3 = THREE.Box3;
// A weapon's own sounds (Items v1): every shot from anything held goes through fx.fire, so its fire and casing play there.
const itemSounds = new ItemSounds(sound, report);
// A store vehicle's own sound (vehaudio.js): its engine, shifts, tyres, bumps; on while he is in it.
const vehAudio = new VehAudio(sound, itemSounds, report);
window.__vehAudio = () => vehAudio.state();
window.__vehAudioObj = () => ({ played: vehAudio.played.slice(-20), siren: !!vehAudio.sirenH });
window.__vehLights = () => vehicle.lights();
window.__vehSiren = (on) => vehicle.setSiren(on);
window.__vehLightsOn = (on) => vehicle.setLights(on);
// Weapons v2: a store weapon whose definition has its fire control and effects fires as that says (weaponfx.js): the
// owner's trigger in VR, and the agent's clip's fire events, both come here.
const wfx = new WeaponFx({ noise: (at, k) => npcs.noise(at, k), scene, fx, items: itemSounds, report, groundBelow: casingGround, buzz: (o) => { const i = [0, 1].find((k) => hands.held.get(vr?.gripOf(k))?.node === o); if (i !== undefined) vr?.buzz?.(i, 0.5, 25); } });
window.__wfx = () => wfx.snapshot();
window.__wfxSplashes = () => wfx.splashes || 0;
// His turrets (turrets.js): put down from Things (or Y on the screen), auto ones on the enemies, a manned one by its
// grips in the headset or E on the screen.
const turrets = new Turrets({
  scene, fx, npcs,
  load: (p) => loadModel(p.name, p.rev).then((m) => m.root.clone(true)),
  sound: (n, a, at) => { try { itemSounds.play(n, a, 0, null, at ? { at } : {}); } catch { /* no such sound */ } },   // from the turret
  buzz: (i, s, ms) => vr?.buzz(i, s, ms),
  handAt: (i) => vr?.gripOf(i)?.getWorldPosition(new THREE.Vector3()) || null,
  ownerAt: () => (headCam() || camera).getWorldPosition(new THREE.Vector3()),
  note: (k, t) => report(k, t),
  // Its rockets and shells' blasts drawn as a hand launcher's (weaponfx): the store's rocket model, its motor, trail
  // and the blast; a rocket's damage is the turret's own (blastKey).
  rocket: (u, at, dir, key) => wfx.rocket({ w: u.w, prop: u.p.name, item: u.p.item || {}, root: u.root, blastKey: key }, null, at, dir),
  foeRound: (u, from, dir, far, w) => foeRound(u, from, dir, far, w),
  foeBlast: (u, at, rad, w) => foeBlast(u, at, rad, w),
  // A gun's round (his, the agent's, an auto turret's) at the enemies' vehicles: where it struck, or null.
  strike: (u, from, dir, far, w) => foeShot({ w, prop: u.p.name }, from, dir, far, 1),
  boom: (u, at, rad) => wfx.explode({ w: { ...u.w, explosive: { ...(u.w.explosive || {}), blast_radius_m: rad } }, prop: u.p.name, item: u.p.item || {}, root: u.root }, at, null, true),
});
window.__turrets = () => turrets.snapshot();
// A gun's lights and lasers (mods.js), on the guns in his hands and the agent's.
// Laser colours he picks, by gun and laser (kept on this page): red, green, orange, pink, blue.
const LASER_COLORS = [['Red', 0xff1a0d], ['Green', 0x1aff2a], ['Orange', 0xff8a10], ['Pink', 0xff3fb4], ['Blue', 0x2a6bff]];
const laserPicks = (() => { try { return JSON.parse(localStorage.getItem('laser-colors') || '{}'); } catch { return {}; } })();
const laserKey = (gun, a) => `${gun}:${modKey(a, 'laser')}`;
const laserColorName = (gun, a) => laserPicks[laserKey(gun, a)] || 'Red';
function nextLaserColor(gun, a) {
  const i = LASER_COLORS.findIndex(([n]) => n === laserColorName(gun, a));
  laserPicks[laserKey(gun, a)] = LASER_COLORS[(i + 1) % LASER_COLORS.length][0];
  try { localStorage.setItem('laser-colors', JSON.stringify(laserPicks)); } catch { /* kept for this visit */ }
}
const mods = new Mods({ wfx, scene, room: () => stageSet.group || null, picks: () => state?.parts || {},
  eye: () => { if (!renderer.xr.isPresenting) return null; const cx = renderer.xr.getCamera(); const cs = cx.cameras?.length ? cx.cameras : [cx]; return cs.map((c) => new THREE.Vector3().setFromMatrixPosition(c.matrixWorld)); },
  // His pick, else the part's own colour (null: its own).
  laserColor: (gun, a) => (laserPicks[laserKey(gun, a)] ? LASER_COLORS.find(([n]) => n === laserPicks[laserKey(gun, a)])?.[1] ?? null : null) });
window.__laserColor = (gun, set) => { const g = (state?.props || []).find((x) => x.name === gun); const a = g && modsOf(g.item).find((x) => x.effects.laser); if (!a) return null; if (set) { laserPicks[laserKey(gun, a)] = set; } return laserColorName(gun, a); };
window.__mods = () => mods.snapshot();
// Tests: the agent's held gun's mods at work: its muzzle (in a part or the gun's own), flash, sounds and sight.
window.__modsOf = (name) => {
  const o = motion?.props?.held.get(name)?.obj, wd = o && wfx.of(o);
  if (!wd) return null;
  const m = wfx.socket(wd, 'muzzle'), g = optics.h.gun({ node: o, prop: name });
  let inPart = false; for (let x = m; x && x !== wd.root; x = x.parent) if (x.userData?.part) inPart = true;
  const parts = []; wd.root.traverse((x) => { if (x.userData?.part) parts.push({ socket: x.userData.part, under: x.parent?.name || '' }); });
  return { muzzle: m?.name || null, muzzleInPart: inPart, parts, sounds: itemSounds.worn(name, wd.item, ['fire']), sight: g ? { eye: g.eye?.name, zoom: g.zoom, mod: g.mod || null } : null };
};
function heldGuns() {
  const out = [];
  try { for (const x of hands.held.values()) if (x?.node) out.push(x.node); } catch { /* before the hands are made */ }
  for (const h of motion?.props?.held?.values?.() || []) if (h?.obj && h.frame?.visible !== false) out.push(h.obj);
  return out;
}
window.__wfxObj = () => wfx;
window.__parts = { partOn, partClip, picks: () => state?.parts || {} };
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
  offer: (why) => offerReport(why),
  agentGun: () => {
    for (const name of state?.worn || []) {
      const it = itemSounds.itemOf(name), h = motion?.props?.held.get(name);
      if (it?.serial && it.class !== 'melee' && it.class !== 'shield') return { serial: it.serial, name, obj: h?.frame?.visible ? h.obj : null };
    }
    return null;
  },
});
window.__gameObj = game;
// Hologram mode: the frame just drawn, read back and handed to the watch app (one in flight at a time, about 30 a
// second). GL rows come bottom first: the watch app shows the texture flipped, so nothing is turned here.
const holo = { busy: false, last: 0, px: null, sent: 0, dropped: 0, gone: false };
// The two eyes, parallel, for the agent shown about 25 cm tall a forearm away: eyes 64 mm apart looking at a body
// a seventh of its size see what cameras 0.45 m apart see of the full-size body.
let HOLO_EYES_APART = 0.45;
// His eyes' real distance from the figure on the watch (the app says): the cameras' spacing to the camera's distance as
// 64 mm to that, so the figure's depth reads true, a small solid body, not a flat picture.
let holoView = 0;
function holoSeeFrom(d) {
  if (!(d > 0.1 && d < 3)) return;
  holoView = d;
  const at = vrm?.scene?.getWorldPosition(new THREE.Vector3()) || new THREE.Vector3();
  HOLO_EYES_APART = THREE.MathUtils.clamp(0.064 * camera.position.distanceTo(at) / d, 0.05, 1.5);
}
window.__holoEyesApart = () => ({ apart: HOLO_EYES_APART, view: holoView });
function holoEyes() {
  const w = renderer.domElement.width / renderer.getPixelRatio(), h = renderer.domElement.height / renderer.getPixelRatio();
  const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0), home = camera.position.clone();
  renderer.setScissorTest(true);
  // Both eyes meet on the agent's middle (the owner, 2026-12-12: "a weird effect on the eyes"): parallel cameras put
  // the whole figure off the watch's plane, so the eyes had to cross for it and focus on the plane. Each eye's view is
  // shifted (off-axis) so the agent's middle sits on the plane and only its depth round that shows.
  const mid = vrm?.scene ? new THREE.Box3().setFromObject(vrm.scene).getCenter(new THREE.Vector3()) : null;
  for (const [i, side] of [[0, -1], [1, 1]]) {
    camera.position.copy(home).addScaledVector(right, side * HOLO_EYES_APART / 2); camera.updateMatrixWorld(true);
    if (mid) {
      camera.clearViewOffset(); camera.updateMatrixWorld(true);
      const nx = mid.clone().project(camera).x;
      camera.setViewOffset(w / 2, h, nx * w / 4, 0, w / 2, h);
    }
    renderer.setViewport(i * w / 2, 0, w / 2, h); renderer.setScissor(i * w / 2, 0, w / 2, h);
    renderer.render(scene, camera);
  }
  camera.clearViewOffset();
  camera.position.copy(home); camera.updateMatrixWorld(true);
  renderer.setScissorTest(false); renderer.setViewport(0, 0, w, h);
}
// Each frame sent is a copy of its 2 MB the browser frees only at a late collection: the watch page on his VR PC
// went from 1.3 to 4 GB and back every two minutes with the hologram on, beside his game (2026-12-24). The watch
// app starts Edge with gc exposed, and the page collects after every 60 MB sent (flat at 1.3 GB, measured).
let holoBytes = 0;
function holoSent(n) {
  holoBytes += n;
  if (holoBytes > 60e6) { holoBytes = 0; try { window.gc?.(); } catch { /* not exposed: the browser's own pace */ } }
}
function holoFrame() {
  const now = performance.now();
  if (!holoShown || holo.gone || holo.busy || now - holo.last < 33) return;
  const gl = renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  if (!holo.px || holo.px.length !== w * h * 4) holo.px = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, holo.px);
  holo.busy = true; holo.last = now;
  // Life size in the game: metres per pixel where the agent stands (the camera's view height at its distance), and
  // the floor's row from the bottom, so the watch app sizes the hologram and stands it on the floor.
  const at = vrm?.scene?.getWorldPosition(new THREE.Vector3()) || new THREE.Vector3();
  const depth = camera.position.distanceTo(at);
  const mpp = 2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) / h;
  const floor = (at.clone().project(camera).y + 1) / 2 * h;
  holoSent(holo.px.length);
  fetch(`http://127.0.0.1:${HOLO}/frame?w=${w}&h=${h}&mpp=${mpp.toFixed(6)}&floor=${floor.toFixed(1)}${HOLO_3D ? '&eyes=2' : ''}`, { method: 'POST', body: holo.px, targetAddressSpace: 'loopback' })
    .then((r) => { holo.sent++; if (r.status === 410) holo.gone = true; })
    .catch(() => { holo.dropped++; })
    .finally(() => { holo.busy = false; });
}
// The agent on the watch's card: its name and what it is doing.
function wristAgent() { return { name: state?.agent_name || 'Agent', status: talkStarting ? 'connecting' : call ? (call.muted ? 'muted' : 'listening') : 'tap to talk' }; }
// The SteamVR watch: its face (closed) or its menu (open), drawn here in the owner's style and sent to the watch app
// when it changes (and each second for the clock); the app sends back where the finger is (hover) and taps.
const HWX = 560, HWY = 720, HFX = 256, HOLO_MENU_W = 0.24, HOLO_SIDE_W = 0.27;
const holoW = { cv: null, g: null, stamp: '', at: 0, busy: false, sent: 0, buttons: [], open: false };
let holoShown = false;  // hologram mode: off until turned on from the watch
let holoGame = { key: '', name: '' };  // the SteamVR game running (the watch app says)
// The watch's style: the one kept for this game, else the owner's own.
function watchStyle() { const st = watch.settings; return (HOLO && holoGame.key && st.games?.[holoGame.key]) || st.style; }
function nextStyle() {
  const st = watch.settings, k = Object.keys(WATCH_STYLES), next = k[(k.indexOf(watchStyle()) + 1) % k.length];
  return api('PATCH', '/api/watch', HOLO && holoGame.key ? { games: { ...(st.games || {}), [holoGame.key]: next } } : { style: next })
    .then((v) => { watch.configure(v); if (onWrist()) showWrist(); }).catch((e) => report('watch', e.message));
}
function holoDo(what) { fetch(`http://127.0.0.1:${HOLO}/do?what=${what}`, { method: 'POST', targetAddressSpace: 'loopback' }).catch(() => {}); report('holo', what); }
// The pages popped out of the menu: each the page's own side panel, drawn here and sent to the app as panel 1-4.
// The menu's size (and its panels'), both watches: dragged by its corner, kept in the watch's settings.
const uiScale = () => Math.min(1.7, Math.max(0.5, +watch.settings.ui || 1));
function setUiScale(s) {
  s = Math.min(1.7, Math.max(0.5, s));
  watch.settings.ui = s; if (vr) vr.uiScale = s;
  api('PATCH', '/api/watch', { ui: +s.toFixed(3) }).then((v) => watch.configure(v)).catch((e) => report('watch', e.message));
  report('watch_hud', `menu resized to ${Math.round(s * 100)}%`);
}
window.__uiScale = () => uiScale();
function holoSides() {
  holoW.sides ||= new Map();
  const live = new Set();
  vr.wristColor = watch.settings.color; vr.wristStyle = watchStyle();
  for (const sd of vr.sides) {
    const id = Math.min(sd.slot, 3) + 1;
    if (live.has(id)) continue;
    live.add(id); sd.holoId = id;
    vr.drawSide(sd);
    const cur = holoW.sCursor?.id === id ? holoW.sCursor : null, stamp = `${uiScale()}|${sd.drawn}|${cur ? `${cur.u.toFixed(3)},${cur.v.toFixed(3)}` : ''}`;
    const was = holoW.sides.get(id);
    if (was && was.stamp === stamp && performance.now() - was.at < 5000) continue;
    if (was?.busy) continue;
    const src = sd.ctx.canvas, cv = (was?.cv) || document.createElement('canvas'), g = cv.getContext('2d', { willReadFrequently: true });
    cv.width = src.width; cv.height = src.height; g.clearRect(0, 0, cv.width, cv.height); g.drawImage(src, 0, 0);
    if (cur) { g.save(); g.shadowColor = watch.settings.color || '#7fe3ff'; g.shadowBlur = 12; g.fillStyle = '#ffffff'; g.beginPath(); g.arc(cur.u * cv.width, cur.v * cv.height, 10, 0, Math.PI * 2); g.fill(); g.restore(); }
    const ent = { stamp, at: performance.now(), busy: true, cv };
    holoW.sides.set(id, ent);
    holoSent(4e6); fetch(`http://127.0.0.1:${HOLO}/panel?id=${id}&w=${cv.width}&h=${cv.height}&wm=${(HOLO_SIDE_W * uiScale()).toFixed(4)}`, { method: 'POST', body: g.getImageData(0, 0, cv.width, cv.height).data, targetAddressSpace: 'loopback' })
      .then(() => { holoW.sSent = (holoW.sSent || 0) + 1; }).catch(() => {}).finally(() => { ent.busy = false; });
  }
  for (const id of [...holoW.sides.keys()]) {
    if (live.has(id)) continue;
    holoW.sides.delete(id);
    fetch(`http://127.0.0.1:${HOLO}/panel?id=${id}&close=1`, { method: 'POST', targetAddressSpace: 'loopback' }).catch(() => {});
  }
}
function holoPanel() {
  const pj = vr?.projection;
  if (!pj) {
    if (holoW.panel) { holoW.panel = false; holoW.pStamp = ''; fetch(`http://127.0.0.1:${HOLO}/panel?close=1`, { method: 'POST', targetAddressSpace: 'loopback' }).catch(() => {}); }
    return;
  }
  vr.wristColor = watch.settings.color; vr.drawProjection();
  const stamp = JSON.stringify([vr.pDrawn, holoW.pCursor, uiScale()]), now = performance.now();
  if (holoW.panel && stamp === holoW.pStamp && now - (holoW.pAt || 0) < 5000) return;
  if (holoW.pBusy) return;
  holoW.pStamp = stamp; holoW.pAt = now; holoW.panel = true;
  holoW.pcv ||= document.createElement('canvas');
  const src = vr.pctx.canvas, cv = holoW.pcv, g = cv.getContext('2d', { willReadFrequently: true }), color = watch.settings.color || '#7fe3ff';
  cv.width = src.width; cv.height = src.height; g.clearRect(0, 0, cv.width, cv.height); g.drawImage(src, 0, 0);
  const c = holoW.pCursor;
  if (c) { g.save(); g.shadowColor = color; g.shadowBlur = 12; g.fillStyle = '#ffffff'; g.beginPath(); g.arc(c.u * cv.width, c.v * cv.height, 12, 0, Math.PI * 2); g.fill(); g.restore(); }
  holoW.pBusy = true;
  holoSent(4e6); fetch(`http://127.0.0.1:${HOLO}/panel?w=${cv.width}&h=${cv.height}&wm=${(0.3 * uiScale()).toFixed(4)}`, { method: 'POST', body: g.getImageData(0, 0, cv.width, cv.height).data, targetAddressSpace: 'loopback' })
    .then(() => { holoW.pSent = (holoW.pSent || 0) + 1; }).catch(() => {}).finally(() => { holoW.pBusy = false; });
}
// The armband for the SteamVR watch: the page's own watch model in a little scene of its own, drawn straight down
// on it (orthographic) into a picture whose x runs along the forearm toward the hand and whose top is the far side
// of the wrist, as the app lays its overlay on the wrist. HOLO_BAND_W metres across, the band's middle in the middle.
const HOLO_BAND_W = 0.078, HOLO_BAND_H = 0.084, HOLO_BAND_PX = 520;
// The wrist device the same way: 13 cm along the arm, 8.5 cm across its cuff.
const HOLO_DEV_W = 0.135, HOLO_DEV_H = 0.088, HOLO_DEV_PX = 760;
const holoBandSize = () => (holoBand.dev ? [HOLO_DEV_W, HOLO_DEV_H, HOLO_DEV_PX] : [HOLO_BAND_W, HOLO_BAND_H, HOLO_BAND_PX]);
const holoBand = { ok: false, watch: null, scene: null, cam: null, rt: null, px: null };
function holoBandPic(cv) {
  const b = holoBand;
  if (!b.watch) {
    b.watch = new Watch(); b.watch.configure(watch.settings);
    b.watch.load().then((root) => {
      b.scene = new THREE.Scene();
      b.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x20242c, 1.4));
      const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(-0.3, 1, -0.4); b.scene.add(key);
      const env = b.env = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
      root.traverse((o) => { if (o.isMesh && o.material?.isMeshStandardMaterial) { o.material.envMap = env; o.material.envMapIntensity = 1; } });
      if (b.watch.target) b.watch.target.visible = false;
      root.updateMatrixWorld(true);
      b.scene.add(root);
      b.cam = new THREE.OrthographicCamera(-HOLO_BAND_W / 2, HOLO_BAND_W / 2, HOLO_BAND_H / 2, -HOLO_BAND_H / 2, 0.01, 1);
      b.cam.position.set(0, 0.3, 0); b.cam.up.set(0, 0, -1); b.cam.lookAt(0, 0, 0); b.cam.updateMatrixWorld(true);
      const H = Math.round(HOLO_BAND_PX * HOLO_BAND_H / HOLO_BAND_W);
      b.rt = new THREE.WebGLRenderTarget(HOLO_BAND_PX, H, { samples: 4 }); b.rt.texture.colorSpace = THREE.SRGBColorSpace;
      b.px = new Uint8Array(HOLO_BAND_PX * H * 4);
      b.ok = true; holoW.stamp = '';
    }).catch(() => { b.ok = false; });
    return false;
  }
  if (!b.ok) return false;
  const w = b.watch; w.settings = { ...watch.settings, wake: 'always', size: 1 }; if (w.gauntlet) w.gauntlet.visible = false;
  // The device when it is his watch (and loaded), else the band: shown as step() would show it on the wrist.
  const dev = w.settings.body !== 'band' && !!w.device;
  for (const x of w.band || []) x.visible = !dev;
  w.face.visible = !dev; if (w.device) { w.device.visible = dev; w.device.scale.setScalar(1); }
  if (dev && !w.device.userData.env) { w.device.traverse((o) => { if (o.isMesh && o.material?.isMeshStandardMaterial) { o.material.envMap = b.env; o.material.envMapIntensity = 1; } }); w.device.userData.env = true; }
  w.tintAccents(1); if (w.screen) w.screen.material.color.setScalar(1);
  if (dev !== b.dev || !b.rt) {
    b.dev = dev; const [mw, mh, px] = holoBandSize(), H = Math.round(px * mh / mw);
    b.cam.left = -mw / 2; b.cam.right = mw / 2; b.cam.top = mh / 2; b.cam.bottom = -mh / 2; b.cam.updateProjectionMatrix();
    b.rt?.dispose(); b.rt = new THREE.WebGLRenderTarget(px, H, { samples: 4 }); b.rt.texture.colorSpace = THREE.SRGBColorSpace; b.px = new Uint8Array(px * H * 4);
  } w.unread = watch.unread; w.draw(true);
  w.level = 1; w.face.material.color.setScalar(1); w.face.material.opacity = 1;
  if (w.edgeMat) w.edgeMat.color.set(call ? '#3ddc97' : watch.settings.color || '#7fe3ff');
  const W = b.rt.width, H = b.rt.height, keepRt = renderer.getRenderTarget(), keepXr = renderer.xr.enabled, keepClear = renderer.getClearAlpha(), keepColor = renderer.getClearColor(new THREE.Color());
  renderer.xr.enabled = false; renderer.setRenderTarget(b.rt); renderer.setClearColor(0x000000, 0); renderer.clear();
  renderer.render(b.scene, b.cam);
  renderer.readRenderTargetPixels(b.rt, 0, 0, W, H, b.px);
  renderer.setRenderTarget(keepRt); renderer.xr.enabled = keepXr; renderer.setClearColor(keepColor, keepClear);
  cv.width = W; cv.height = H;
  const g = cv.getContext('2d', { willReadFrequently: true }), img = g.createImageData(W, H);
  for (let y = 0; y < H; y++) img.data.set(b.px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);   // GL rows run bottom up
  g.putImageData(img, 0, 0);
  return true;
}
window.__holoBand = () => ({ ok: holoBand.ok, dev: !!holoBand.dev, w: holoBandSize()[0], sent: holoW.sent, size: holoW.cv ? [holoW.cv.width, holoW.cv.height] : null });
function holoWatch() {
  if (holo.gone || holoW.busy) return;
  const h = holoWrist, menu = h.wristMenu, time = watch.timeText?.() || new Date().toTimeString().slice(0, 5), st = watch.settings;
  // An alert, or Alerts opened: the notifications panel, a picture of its own over the watch (#4784 562/581: "it
  // takes over the whole screen ... it should just open another panel above this watch, so I can keep it open"); the
  // watch goes on showing its face or menu under it.
  holoPanel();
  holoSides();
  const stamp = JSON.stringify([uiScale(), menu ? [menu.title, menu.items.map((a) => [a.label, a.caption, a.on, a.badge, a.image?.width || 0])] : null, time, h.wPage, h.hover, h.cursor, watchStyle(), st.color, !!call, talkStarting, watch.unread]);
  const now = performance.now();
  if (stamp === holoW.stamp && now - holoW.at < 5000) return;
  holoW.stamp = stamp; holoW.at = now;
  if (!holoW.cv) { holoW.cv = document.createElement('canvas'); holoW.g = holoW.cv.getContext('2d', { willReadFrequently: true }); }
  const cv = holoW.cv, g = holoW.g, color = st.color || '#7fe3ff';
  holoW.open = !!menu;
  if (menu) {
    cv.width = HWX; cv.height = HWY;
    const out = drawWatch(g, HWX, HWY, { style: watchStyle(), items: menu.items, nav: h.wristNav, title: menu.title, time, page: h.wPage, color, hover: h.hover, agent: wristAgent(), turn: (p) => { h.wPage = p; } });
    holoW.buttons = out.buttons; h.wPage = out.page;
    // Where the controller points: a dot, so the ray's end is seen.
    if (h.cursor) { g.save(); g.shadowColor = color; g.shadowBlur = 12; g.fillStyle = '#ffffff'; g.beginPath(); g.arc(h.cursor.u * HWX, h.cursor.v * HWY, 9, 0, Math.PI * 2); g.fill(); g.strokeStyle = color; g.lineWidth = 3; g.stroke(); g.restore(); }
  } else if (holoBandPic(cv)) {
    // The face: the armband itself (the owner, 2026-12-12: the new look "is not on both watches"), drawn from above
    // as the page's watch is built, its rims green while talking; a tap opens the menu.
    holoW.buttons = [];
  } else {
    // The face: the time, a ring lit while talking, a dot for anything new; a tap opens the menu.
    cv.width = HFX; cv.height = HFX; const c = HFX / 2;
    g.clearRect(0, 0, HFX, HFX);
    g.beginPath(); g.arc(c, c, c - 4, 0, Math.PI * 2); g.fillStyle = 'rgba(6,12,22,0.94)'; g.fill();
    g.lineWidth = 12; g.strokeStyle = call ? '#3ddc97' : hexA(color, 0.8); g.stroke();
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = color; g.font = '700 58px ui-monospace, Menlo, monospace'; g.fillText(time, c, c - 14);
    g.font = '600 22px system-ui, sans-serif'; g.fillStyle = '#E6F6FF'; g.fillText(call ? 'listening' : 'tap for menu', c, c + 40);
    if (watch.unread) { g.fillStyle = '#ff3b4d'; g.beginPath(); g.arc(c + 70, c - 70, 14, 0, Math.PI * 2); g.fill(); }
    holoW.buttons = [];
  }
  // The menu in depth (#4784 576): for the fan, ring and tiles, the plate (the items' places cleared) over the whole
  // menu, and where each card stands off the plate; the app shows each card as an overlay of its own.
  const cards = menu ? liftCards(watchStyle(), holoW.buttons, menu.items, HWX, HWY, HOLO_MENU_W * uiScale()) : [];
  let send = cv, extra = '';
  if (cards.length) {
    holoW.two ||= document.createElement('canvas');
    const two = holoW.two, g2 = two.getContext('2d', { willReadFrequently: true });
    two.width = HWX; two.height = HWY * 2; g2.clearRect(0, 0, HWX, HWY * 2);
    g2.drawImage(cv, 0, 0); clearSockets(g2, cards, color); g2.drawImage(cv, 0, HWY);
    send = two;
    const f = (x) => (+x).toFixed(4);
    extra = `&split=1&cards=${cards.map((c) => [...c.uv, ...c.pos, ...c.rot, c.size[0]].map(f).join(',')).join(';')}`;
  }
  holoW.cards = cards.length;
  const px = send.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, send.width, send.height).data;
  holoW.busy = true;
  // Its width on the wrist: the face 6 cm, the open menu as wide as the page's watch menu (its height follows).
  holoSent(4e6); fetch(`http://127.0.0.1:${HOLO}/watch?w=${send.width}&h=${send.height}&wm=${menu ? (HOLO_MENU_W * uiScale()).toFixed(4) : holoBand.ok ? holoBandSize()[0].toFixed(4) : 0.06}${extra}`, { method: 'POST', body: px, targetAddressSpace: 'loopback' })
    .then(() => { holoW.sent++; }).catch(() => {}).finally(() => { holoW.busy = false; });
}
// A finger on the SteamVR watch: u, v across and down its picture. Closed, a tap opens the menu.
function holoTouch(kind, u, v, on, id = 0) {
  if (!Number.isFinite(u) || !Number.isFinite(v)) return;
  const h = holoWrist;
  // The alerts panel: its own keys (✕ close, ◀ list, a row, the actions along its foot).
  if (on === 'panel' && id === 5) {
    const pv = holoW.viewer, x = u * (pv?.W || 0), y = v * (pv?.H || 0), b = pv?.buttons.find((k) => x >= k.x && x <= k.x + k.w && y >= k.y && y <= k.y + k.h);
    if (kind === 'tap' && b) b.fn();
    return;
  }
  // A page popped out beside the menu: its keys, as the page's side panels take them.
  if (on === 'panel' && id > 0) {
    const sd = vr.sides.find((x) => x.holoId === id);
    if (!sd) return;
    const x = u * sd.ctx.canvas.width, y = v * sd.ctx.canvas.height, b = sd.buttons.find((k) => x >= k.x && x <= k.x + k.w && y >= k.y && y <= k.y + k.h);
    if (kind === 'hover') { vr.hover = b ? { label: b.label } : null; holoW.sCursor = { id, u, v }; return; }
    if (!b) return;
    report('watch_hud', `panel ${sd.menu?.title || id}: ${b.label} (SteamVR watch)`);
    try { b.fn?.(); } catch (e) { report('watch', `${b.label}: ${e.message}`); }
    vr.hover = null;
    return;
  }
  if (on === 'panel' && vr?.projection) {
    const c = vr.pctx.canvas, x = u * c.width, y = v * c.height, b = vr.pbuttons.find((k) => x >= k.x && x <= k.x + k.w && y >= k.y && y <= k.y + k.h);
    if (kind === 'hover') { vr.hover = !b ? null : { label: b.label }; holoW.pCursor = { u, v }; return; }
    if (!b) return;
    report('watch_hud', `alerts: ${b.label} (SteamVR watch)`);
    try { b.fn?.(); } catch (e) { report('watch', `${b.label}: ${e.message}`); }
    vr.hover = null;
    return;
  }
  if (on !== 'panel') { holoW.pCursor = null; holoW.sCursor = null; }
  if (!holoW.open) { if (kind === 'tap') { openWatchMenu(); report('watch_hud', 'opened (SteamVR watch)'); } return; }
  const x = u * HWX, y = v * HWY, b = holoW.buttons.find((k) => x >= k.x && x <= k.x + k.w && y >= k.y && y <= k.y + k.h);
  if (kind === 'hover') { h.hover = u < 0 ? null : b?.label || null; h.cursor = u < 0 ? null : { u, v }; return; }
  if (!b) return;
  report('watch_hud', `tap ${b.label} (SteamVR watch)`);
  try { b.fn(); } catch (e) { report('watch', `${b.label}: ${e.message}`); }
  if (h.wristMenu) setTimeout(showWrist, 150);
}
window.__holoWatch = () => ({ open: holoW.open, sent: holoW.sent, items: (holoWrist?.wristMenu?.items || []).map((x) => x.label), buttons: holoW.buttons.map((b) => ({ label: b.label, x: b.x, y: b.y, w: b.w, h: b.h })), style: watchStyle(), game: holoGame, W: HWX, H: HWY, cards: holoW.cards || 0 });
window.__holoTouch = holoTouch;
window.__holoSides = () => ({ open: vr.sides.map((sd) => ({ id: sd.holoId, title: sd.menu?.title, keys: sd.buttons.map((b) => ({ label: b.label, x: b.x, y: b.y, w: b.w, h: b.h })) })), sent: holoW.sSent || 0 });
window.__holoPanel = () => ({ panel: !!holoW.panel, sent: holoW.pSent || 0, watchOpen: holoW.open, open: vr?.projection ? (vr.projection.open ? 'one' : 'list') : null, keys: (vr?.pbuttons || []).map((b) => ({ label: b.label, x: b.x, y: b.y, w: b.w, h: b.h })), W: vr?.pctx?.canvas.width, H: vr?.pctx?.canvas.height, unread: watch.unread });
window.__headsetShot = () => headsetShot({ by: 'owner' }).then((v) => v.id);
window.__menuThumbs = () => [...menuThumbs.entries()].map(([k, c]) => [k, c.width]);
window.__menuThumbCanvas = (k) => menuThumbs.get(k);
// For the tests: every menu's pictures asked for (props, toys, bodies), and all drawn so far on one sheet.
window.__thumbAll = () => { craftThumb(); for (const p of state?.props || []) propThumb(p); for (const t of TOYS) toyThumb(t); for (const a of state?.avatars || []) avatarThumb(a); return menuThumbs.size; };
window.__thumbSheet = () => {
  const all = [...menuThumbs.entries()], cols = 4, sh = document.createElement('canvas'); sh.width = cols * 330; sh.height = Math.ceil(all.length / cols) * 230;
  const g = sh.getContext('2d'); g.fillStyle = '#1b2230'; g.fillRect(0, 0, sh.width, sh.height); g.fillStyle = '#fff'; g.font = '14px sans-serif';
  all.forEach(([k, c], i) => { const x = (i % cols) * 330, y = Math.floor(i / cols) * 230; if (c.width) g.drawImage(c, x + 5, y + 5); g.fillText(k.slice(0, 40), x + 5, y + 222); });
  return sh.toDataURL('image/jpeg', 0.8);
};
window.__weaponThumb = (name) => { const p = (state?.props || []).find((x) => x.name === name); if (!p) return 'no prop'; const c = weaponThumb(p); return c.width ? c.toDataURL() : null; };
window.__loadoutLabels = () => loadoutPage().map((x) => x.label);
window.__holoMode = (on) => { holoShown = !!on; holoDo(on ? 'show' : 'hide'); return holoShown; };
window.__holoWatchPng = () => holoW.cv?.toDataURL() || null;
window.__holo = () => ({ on: !!HOLO, sent: holo.sent, dropped: holo.dropped, gone: holo.gone, eyes: HOLO_3D ? 2 : 1 });
if (HOLO) {
  document.body.classList.add('render', 'holo');
  // The watch app's buttons (talk, come here): it answers this long poll with the next one.
  (async () => {
    for (;;) {
      try {
        const r = await fetch(`http://127.0.0.1:${HOLO}/next`, { targetAddressSpace: 'loopback' });
        if (r.status === 410) return;
        const c = await r.json().catch(() => null);
        if (c?.do === 'talk') { if (call) stopTalk(); else startTalk(); report('holo', `talk ${call ? 'off' : 'on'}`); }
        else if (c?.do === 'tap' || c?.do === 'hover') holoTouch(c.do, +c.u, +c.v, c.on, +c.id || 0);
        else if (c?.do === 'size' && +c.w > 0) setUiScale(+c.w / HOLO_MENU_W);
        else if (c?.do === 'view') holoSeeFrom(+c.d);
        else if (c?.do === 'game') { holoGame = { key: String(c.key || ''), name: String(c.name || '') }; report('holo', `game: ${holoGame.name || 'none'}`); if (onWrist()) showWrist(); }
      } catch { await new Promise((res) => setTimeout(res, 2000)); }
    }
  })();
}
let gameAim = null;  // {yaw, clip}: what the agent's body is doing in the round
// The body through a spun gun's cycle, from its own fitted clips (#3910 9184: spin-up, fire-loop, spin-down): fire_start
// once, then fire_loop as the idle while the trigger is down; on release fire_end once, then back to its aim.
let spinWas = null;
function spinBody(prop, on) {
  if (!motion) return;
  const have = (c) => (state?.animations || []).includes(c) && !refused(c);
  if (on) {
    const base = `weapon-${prop}-standing-`;
    if (!have(`${base}fire_loop`)) return;
    spinWas = { base, idle: motion.idleName };
    const loop = () => { if (spinWas?.base !== base) return; spinWas.looping = true; motion.useIdle(`${base}fire_loop`).catch((e) => report('game_aim', e.message)); pickTalk(`${base}fire_loop`); };
    if (have(`${base}fire_start`)) motion.playClip(`${base}fire_start`, 0, { cut: true, onEnd: loop }).catch(loop); else loop();
    return;
  }
  const w = spinWas; spinWas = null;
  if (!w) return;
  // Back to what fits now (pickIdle: the round's aim while it lasts, else the carry), never the idle kept at spin-up:
  // for a gun with no aim clip that was its standing-fire, which then looped on, firing, after the fight (#4784 714).
  const back = () => pickIdle();
  if (have(`${w.base}fire_end`)) motion.playClip(`${w.base}fire_end`, 0, { cut: true, onEnd: back }).catch(back); else back();
}
window.__spinBody = () => (spinWas ? { base: spinWas.base, idle: motion?.idleName || '' } : null);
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
    // Its own stance: aim, else (a flamethrower has none) its firing loop (the owner: "make sure it's using the right
    // attack animation for that weapon").
    const h = p?.item?.handling || {}, flame = p?.item?.weapon?.projectile?.kind === 'flame_stream';
    // A gun whose definition names no clips of its own (the Barrett: its clips come fitted, by name) has no handling
    // table: its clips by their names then. Without that it fired from its idle hold (#4784 804, the owner: "you're
    // not actually lifting your rifle to shoot, it's just like an idle position").
    // In a seat (riding in a vehicle): the gun's seated aim and fire (#4784 923), never a standing one over a seated
    // body; a gun with none keeps the seated idle and the face and upper body turn to it.
    const seated = !!riding || postureOf(motion.idleName) === 'seated';
    const stance = seated ? 'seated' : 'standing';
    // Not one the store marks unsupported on this body for the gun (a clip needing what the page does not do, #4784 946).
    const wornP = state?.props?.find((x) => x.name === worn), offBody = (n) => !!(wornP && motion?.props?.unsupported?.(wornP, n));
    const named = (k) => { const n = `weapon-${worn}-${stance}-${k}`; return worn && (state?.animations || []).includes(n) && !offBody(n) ? n : null; };
    // With a shield worn too: the pair's own aim (gun one-handed, the shield kept up, BnB #3910 9517), first.
    const shield = (state?.worn || []).find((n) => n !== worn && (/shield/.test(n) || state?.props?.find((x) => x.name === n)?.item?.class === 'shield'));
    const paired = shield && !flame && !seated ? ['aim', 'fire'].map((k) => `weapon-${worn}-with-${shield}-standing-${k}`).find((n) => (state?.animations || []).includes(n) && !refused(n)) : null;
    const c = paired || (flame ? h[`${stance}-fire`] || h[`${stance}-sweep`] : h[`${stance}-aim`] || h[`${stance}-fire`])?.clip
      || (flame ? named('fire') || named('sweep') : named('aim') || named('fire'));
    if (c && (state?.animations || []).includes(c) && !refused(c) && !offBody(c)) { gameAim.clip = c; motion.useIdle(c).catch((e) => report('game_aim', e.message)); }
    pickTalk(c || motion.idleName);   // talking as the round starts: the face only, the gun stays up
  }
  gameAim.yaw = yaw;
  // Up or down at it too (#4784 813, the owner: "shows you shooting at different elevations"): the angle from its
  // chest to the target, for the upper body to lean by (motion.js: no more than 40 degrees).
  const chestAt = vrm.humanoid?.getNormalizedBoneNode('chest')?.getWorldPosition(new THREE.Vector3()) || me.clone().setY(me.y + 1.3);
  gameAim.pitch = Math.atan2(at.y - chestAt.y, Math.hypot(at.x - chestAt.x, at.z - chestAt.z));
  // Seated, its body cannot turn (faceTo leaves a rider be): its upper body turns to the target instead, as the lean
  // up and down (the owner, 2026-12-24: "it should aim and face towards what it's shooting; right now it appears to
  // shoot straight no matter what it's shooting at"). The angle from the way its body faces to the target.
  if (riding || postureOf(motion.idleName) === 'seated') {
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(vrm.scene.getWorldQuaternion(new THREE.Quaternion()));
    const d = Math.atan2(at.x - chestAt.x, at.z - chestAt.z) - Math.atan2(f.x, f.z);
    gameAim.twist = Math.atan2(Math.sin(d), Math.cos(d));
  } else gameAim.twist = 0;
  const deg = Math.round(gameAim.pitch * 180 / Math.PI), now = performance.now();
  if (gameAim.told === undefined || (Math.abs(deg - gameAim.told) >= 8 && now - gameAim.toldAt > 2000)) {
    gameAim.told = deg; gameAim.toldAt = now;
    vrNote('game_aim', `aim at ${at.toArray().map((n) => n.toFixed(1)).join(', ')}: ${deg} deg ${deg < 0 ? 'down' : 'up'}, body leans ${Math.round(Math.max(-40, Math.min(40, deg)))}`);
  }
  faceTo(yaw);
}
window.__gameAimAt = (x, y, z, done = false) => { gameAimAt(done ? null : new THREE.Vector3(x, y, z), done); return { clip: gameAim?.clip || null, idle: motion?.idleName || null }; };
window.__gameAimLean = () => gameAim && { yaw: gameAim.yaw, pitch: gameAim.pitch, twist: gameAim.twist || 0, turned: motion?.aimYaw || 0, clip: gameAim.clip || null, lean: motion?.aimPitch || 0, headYaw: motion?.headYaw || 0, at: npcFight?.aim?.toArray() || null };
// Turn the body toward a yaw, eased (a new aim retargets it).
function faceTo(want) {
  const v = vrm?.scene; if (!v || riding) return;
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
itemSounds.agentHolds = onAgent;
// NPCs take the same rounds (#4784 566): a ray at once (the round is fast), stopped by the room in between.
const npcWeapon = (wd) => [wd?.prop, wd?.item?.id, wd?.item?.name, wd?.w?.class].filter(Boolean).join(' ').toLowerCase();
// A round meets a prop that breaks (a balloon, BnB #4784 659: "balloon doesn't pop when shot"): it pops.
const propRay = new THREE.Raycaster();
function propShot(at, dir, far = 200) {
  if (!motion?.props) return null;
  propRay.set(at, dir.clone().normalize()); propRay.far = far;
  const r = motion.props.shotAt(propRay, 1, scene);
  if (r?.broke) {
    wfx.h.fx.flash(r.point, 0.12, 0xffffff);
    if (r.effect === 'pop') popSound();
    vrNote('prop_break', `${r.name} at ${r.distance.toFixed(1)} m`);
  }
  return r;
}
window.__propSpring = (n) => motion?.props?.springView(n) || null;
window.__propShot = (from, dir) => propShot(new THREE.Vector3(...from), new THREE.Vector3(...dir));
// A round at the room's destructibles: the gun's damage (base, its pellets' share), through their armour by its type
// and penetration (rha_mm where the store gives it).
function destructShot(wd, at, dir, far, scale = 1) {
  if (!destruct.list.length) return;
  const D = wd?.w?.damage || {}, pel = Math.max(1, +D.pellets || 1);
  destruct.shot(at, dir, far, (+D.base || 30) * scale / pel, { type: D.type || 'ballistic', pen: +D.penetration?.rha_mm || +D.penetration_mm || 8 });
}
// A round into the vehicle out in the room (the owner, 2026-12-23: "when vehicle attack damage is on you should be
// able to shoot it ... When attack damage for a vehicle is off, shooting at it does nothing"): its body stops the round
// (a spark where it struck); with attack damage on, the hit goes through its armour on that face to its hp, and its
// smoke, fire and wreck follow from that (vehicle.damage). A round fired from inside it (he or the agent riding) is not
// a shot at it. The distance to where it struck, or null.
const vehRay = new THREE.Raycaster();
function vehicleShot(wd, at, dir, far, scale = 1, inside = false) {
  if (!vehicle.shown || vehicle.wrecked || !vehicle.g || inside) return null;
  // The saucer's force field on: a round from outside stops on it, no damage, a flare and a spark where it met.
  const fd = vehicle.fieldRay(at, dir, far);
  if (fd != null) {
    vehicle.fieldHit();
    try { if (wd) wfx.h.fx.flash(at.clone().addScaledVector(dir.clone().normalize(), fd), 0.08, 0x88ddff); } catch { /* no spark then */ }
    vehShots.push({ at: Date.now(), took: 0, hp: vehicle.hpInfo()?.hp ?? null, on: state?.vehicle_attack_damage !== false, field: true });
    if (vehShots.length > 20) vehShots.shift();
    return fd;
  }
  vehRay.set(at, dir.clone().normalize()); vehRay.far = far;
  const out = [];
  vehicle.g.updateMatrixWorld(true);
  vehicle.g.traverse((m) => {
    if (!m.isMesh || m.userData?.dry) return;
    for (let x = m; x && x !== vehicle.g.parent; x = x.parent) if (!x.visible) return;
    THREE.Mesh.prototype.raycast.call(m, vehRay, out);
  });
  if (!out.length) return null;
  out.sort((a, b) => a.distance - b.distance);
  const h = out[0], D = wd?.w?.damage || {}, pel = Math.max(1, +D.pellets || 1);
  const took = vehicle.hit((+D.base || 30) * scale / pel, { dir: dir.clone(), pen: +D.penetration?.armor || 0.3, type: D.type || 'ballistic' });
  try { if (wd) wfx.impact(wd, { point: h.point, face: h.face, object: h.object, normal: h.face?.normal?.clone().transformDirection(h.object.matrixWorld) }, dir); } catch { /* no spark then */ }
  vehShots.push({ at: Date.now(), took: +(+took || 0).toFixed(1), hp: vehicle.hpInfo()?.hp ?? null, on: state?.vehicle_attack_damage !== false });
  if (vehShots.length > 20) vehShots.shift();
  return h.distance;
}
const vehShots = [];
window.__vehShots = () => vehShots;
window.__vehicleShot = (at, dir, base = 30, pen = 0.3) => vehicleShot({ w: { damage: { base, penetration: { armor: pen } } } }, new THREE.Vector3(...at), new THREE.Vector3(...dir), 300);
// A vehicle driven into a fence, a post or a barrier (crush_kph): it breaks.
function vehicleCrush() {
  if (!destruct.list.length || !vehicle.shown || !vehicle.sim) return;
  const kph = (vehicle.sim.v?.length?.() || 0) * 3.6;
  if (kph < 5) return;
  destruct.crush(new THREE.Box3().setFromObject(vehicle.g), kph);
}
function npcShot(o, wd, at, dir, { scale = 1, pellet = false } = {}) {
  // The agent's held trigger (a minigun's spun-up stream): its rounds are the agent's, along its aim at the enemy.
  if (npcFight?.holding && npcFight.holding === o) {
    let far = gunReach(wd, 60);
    far = vehicleShot(wd, at, dir, far, 1, riding && vehicle.driving) ?? far;
    far = foeShot(wd, at, dir, far, 1) ?? far;
    propShot(at, dir, far);
    destructShot(wd, at, dir, far, 1);
    if (!npcs.live.some((n) => !n.dead)) return;
    fightTally.agent.shots++;
    npcs.by = 'agent';
    try { npcs.shot(at, dir, far, `${(state?.worn || []).join(' ')} ${itemSounds.itemOf(wd.prop)?.name || ''}`); } finally { npcs.by = 'owner'; }
    return;
  }
  let reach = gunReach(wd, 200);   // his own rounds too: 200 m at least, as far as the gun's definition says
  reach = vehicleShot(wd, at, dir, reach, scale, npcAgentShooting ? !!(riding && vehicle.driving) : vehicle.driving) ?? reach;
  reach = foeShot(wd, at, dir, reach, scale) ?? reach;
  if (!npcAgentShooting) propShot(at, dir, reach);
  if (!npcAgentShooting) destructShot(wd, at, dir, reach, scale);
  if (!npcs.live.length || npcAgentShooting) return;   // the agent's own round hits along its aim (npcAgentFight)
  if (npcs.live.some((n) => !n.dead) && !(pellet && npcShot.shell === wfx.shots)) fightTally.owner.shots++;
  npcShot.shell = wfx.shots;
  const hit = wfx.h.fx.cast(at, dir.clone().normalize(), reach, o);
  let far = reach;
  if (hit) { let x = hit.object, isNpc = false; for (; x; x = x.parent) if (x.userData?.npc) { isNpc = true; break; } if (!isNpc) far = hit.distance; }
  // From his grip, not the muzzle: an enemy at arm's length is past a long barrel's end, and a round from there
  // missed it (an AKM fired into a zombie at 0.9 m hit nothing).
  const dn = dir.clone().normalize(), g = o?.getObjectByName?.('grip_main');
  const back = g ? THREE.MathUtils.clamp(at.clone().sub(g.getWorldPosition(new THREE.Vector3())).dot(dn), 0, 1.5) + 0.1 : 0.5;
  npcs.shot(at.clone().addScaledVector(dn, -back), dir, far + back, npcWeapon(wd), scale, wd.w.damage?.pellets > 1 ? wd.w.damage.falloff : null);
}
let flameAt = 0;
// The flame streams a clip turned on: off once its fire events stop (the clip ended or changed).
const clipFlames = new Map();
let lastClipFire = '';
window.__lastClipFire = () => lastClipFire;
setInterval(() => { const now = performance.now(); for (const [o, until] of clipFlames) if (now > until || !o.parent) { clipFlames.delete(o); if (npcFight?.holding !== o) wfx.trigger(o, false); } }, 100);
window.__clipFlames = () => clipFlames.size;
// Buckshot: each pellet scores for itself (a third of a round's hit at the muzzle for nine, by the store's falloff
// with distance), the shell counted as one shot.
wfx.h.onPellet = (o, wd, at, dir, n) => npcShot(o, wd, at, dir, { scale: 3 / n, pellet: true });
wfx.h.onShot = (o, wd, at, dir) => (wd.w.projectile?.kind !== 'rocket' && !(wd.w.damage?.pellets > 1) && npcShot(o, wd, at, dir), game.on && !game.agentFiring && gameSerial(wd) ? game.shot(gameSerial(wd), at, dir, { ray: wd.w.projectile?.kind !== 'rocket', agent: onAgent(o) }) : null);
// The fireball is fx.radius_m; the hurt reaches blast_radius_m, by the store's falloff where it gives one (#3910 9307).
let blastBy = '';   // a thrown grenade's own name for its blast's hits (else the rocket's)
// A rocket's way past an enemy (within its body's reach of the line, between its feet and its head): where along it,
// or null.
wfx.h.foeOnWay = (from, dir, len) => {
  let best = null, bd = Infinity;
  for (const n of npcs.live) {
    if (n.dead) continue;
    const feet = n.holder.getWorldPosition(new THREE.Vector3()), sc = n.holder.getWorldScale(new THREE.Vector3()).y || 1, h = (n.def.height_m || 1.8) * sc, r = Math.max(0.45, (n.def.radius_m || 0.4) * sc);
    if (n.def.flies) feet.y += n.flyY || 0;
    // The nearest point of the way to the body's axis (a vertical segment).
    const mid = feet.clone().add(new THREE.Vector3(0, h / 2, 0)), t = THREE.MathUtils.clamp(mid.clone().sub(from).dot(dir), 0, len), p = from.clone().addScaledVector(dir, t);
    const dy = THREE.MathUtils.clamp(p.y, feet.y, feet.y + h);
    if (Math.hypot(p.x - mid.x, p.z - mid.z) < r && Math.abs(p.y - dy) < 0.3 && t < bd) { bd = t; best = p; }
  }
  return best;
};
wfx.h.onExplode = (at, rad, tok, e, wd) => { npcs.blast(at, Math.max(rad, +e?.blast_radius_m || 0), wd?.blastKey || blastBy || 'rpg grenade', e?.falloff); if (tok) game.blast(tok, at, rad); vehicleBlast(at, Math.max(rad, +e?.blast_radius_m || 0), wd); const D = wd?.w?.damage || wd?.item?.weapon?.damage || {}; destruct.blast(at, Math.max(rad, +e?.blast_radius_m || 0), (+D.base || 150) * (D.vs_structure != null ? +D.vs_structure : 4), D.type || 'explosive'); };
// A blast near the vehicle: its weapon's damage (an anti-armour round, explosive, four times over: an RPG takes a jeep
// in one), by distance from its hull, through its armor on the side it faces.
function vehicleBlast(at, rad, wd) {
  if (!vehicle.shown || vehicle.wrecked || !(rad > 0)) return;
  // The saucer's force field on takes the blast (it flares).
  if (vehicle.fieldOn) { const c0 = vehicle.g.getWorldPosition(new THREE.Vector3()); if (c0.distanceTo(at) < rad + 4) vehicle.fieldHit(); return; }
  const c = vehicle.g.getWorldPosition(new THREE.Vector3()); c.y += (vehicle.c.size?.[1] || 1.5) / 2;
  const reach = Math.max(...(vehicle.c.size || [2, 1.5, 4])) / 2, d = Math.max(0, c.distanceTo(at) - reach);
  if (d >= rad) return;
  const D = wd?.w?.damage || wd?.item?.weapon?.damage || {}, type = D.type || 'explosive', base = (+D.base || 100) * (Number.isFinite(+D.vs_vehicle) && D.vs_vehicle !== null ? +D.vs_vehicle : type === 'explosive' ? 4 : 1);   // the store's own vs_vehicle when it sends one
  vehicle.hit(base * (1 + (1 - d / rad)) / 2, { dir: c.clone().sub(at), pen: +D.penetration?.armor || 0.6, type });
}
// A short made sound where the store sends none for it yet (a grenade's pin, its spoon, its blast).
// A blast as heard from where it went off (big: 1 a grenade): a sharp crack, a body of noise darkening as it dies, a
// low thump and a rumble rolling off for seconds, with the slap of its echo. Made here: no take to fetch.
function blastSound(at, big = 1) {
  const ctx = sound.ctx; if (!ctx || !sound.start()) return;
  const out = sound.spot(at, { for_s: 5, ref_m: 8 }), t = ctx.currentTime + 0.005, sr = ctx.sampleRate;
  const noise = (secs, tau) => { const b = ctx.createBuffer(1, Math.ceil(sr * secs), sr), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (sr * tau)); const n = ctx.createBufferSource(); n.buffer = b; return n; };
  const bus = ctx.createGain(); bus.gain.value = big; bus.connect(out);
  // The echo: two slaps off what is round it, darker each time.
  const dl = ctx.createDelay(1.5); dl.delayTime.value = 0.32; const fb = ctx.createGain(); fb.gain.value = 0.32; const dlp = ctx.createBiquadFilter(); dlp.type = 'lowpass'; dlp.frequency.value = 900;
  bus.connect(dl); dl.connect(dlp).connect(fb).connect(dl); dlp.connect(out);
  const crack = noise(0.06, 0.012), hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1400; const cg = ctx.createGain(); cg.gain.value = 1.1; crack.connect(hp).connect(cg).connect(bus); crack.start(t);
  const body = noise(1.6, 0.32), lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(3200, t); lp.frequency.exponentialRampToValueAtTime(110, t + 1.4); const bg = ctx.createGain(); bg.gain.value = 1.0; body.connect(lp).connect(bg).connect(bus); body.start(t);
  const o = ctx.createOscillator(); o.frequency.setValueAtTime(75, t); o.frequency.exponentialRampToValueAtTime(26, t + 0.9); const og = ctx.createGain(); og.gain.setValueAtTime(1.0, t); og.gain.exponentialRampToValueAtTime(0.001, t + 1.0); o.connect(og).connect(bus); o.start(t); o.stop(t + 1.05);
  const rum = noise(3.6, 1.0), rl = ctx.createBiquadFilter(); rl.type = 'lowpass'; rl.frequency.value = 170; const rg = ctx.createGain(); rg.gain.setValueAtTime(0.0001, t); rg.gain.exponentialRampToValueAtTime(0.9, t + 0.12); rum.connect(rl).connect(rg).connect(bus); rum.start(t + 0.03);
}
window.__blastSound = (x, y, z, big) => blastSound(new THREE.Vector3(x, y, z), big);
// Is the agent seen near: its head within 10 m of the eye and in front of it (in VR the headset's view).
let springDt = 0;
const springFrustum = new THREE.Frustum(), springM = new THREE.Matrix4(), springS = new THREE.Sphere();
function springSeen() {
  const head = vrm?.humanoid?.getRawBoneNode('head'); if (!head) return true;
  const cam = renderer.xr.isPresenting ? renderer.xr.getCamera() : viewCamera();
  head.getWorldPosition(springS.center); springS.radius = 1.2;
  const eye = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
  if (eye.distanceTo(springS.center) > 10) return false;
  springM.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); springFrustum.setFromProjectionMatrix(springM);
  return springFrustum.intersectsSphere(springS);
}
window.__springSeen = () => springSeen();
function madeSound(kind) {
  const out = sound.sfx(), ctx = sound.ctx;
  if (!out || !ctx) return;
  const t = ctx.currentTime, g = ctx.createGain(); g.connect(out);
  if (kind === 'boom') {
    const n = ctx.createBufferSource(), buf = ctx.createBuffer(1, ctx.sampleRate * 1.4, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.28));
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(1800, t); lp.frequency.exponentialRampToValueAtTime(90, t + 1.1);
    n.buffer = buf; n.connect(lp).connect(g); g.gain.setValueAtTime(0.9, t); n.start(t);
    const o = ctx.createOscillator(); o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(32, t + 0.6);
    const og = ctx.createGain(); og.gain.setValueAtTime(0.8, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.8); o.connect(og).connect(out); o.start(t); o.stop(t + 0.85);
  } else {
    const o = ctx.createOscillator(); o.type = 'square'; o.frequency.setValueAtTime(kind === 'pin' ? 2600 : 1500, t); o.frequency.exponentialRampToValueAtTime(kind === 'pin' ? 900 : 500, t + 0.05);
    g.gain.setValueAtTime(0.25, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.08); o.connect(g); o.start(t); o.stop(t + 0.09);
  }
}
const grenadeSounds = { pin: ['pin_pull', 'pin'], spoon: ['spoon_release', 'spoon'], boom: ['explosion', 'explode'] };
const grenades = new Grenades({
  get hands() { return hands; },
  room: () => stageSet.world || scene,
  floorY: (p) => casingGround(p),
  pulse: (i) => { if (i != null) vr?.buzz(i, 0.9, 80); },
  note: (t) => vrNote('grenade', t),
  // What the store says of it, when it does: item.explosive {fuse_s, blast_radius_m, fx, sound_action}.
  block: (node, name) => { const it = (state?.props || []).find((q) => q.name === name)?.item; return it?.explosive || it?.weapon?.explosive || null; },
  sound: (kind, at, name) => { if (!itemSounds.play(name, grenadeSounds[kind], 0, null, at ? { at: at.clone() } : {})) madeSound(kind); },
  explode: (at, rad, block, node, name, agent = false) => {
    // Heard as a blast is (#4784 1018: "the sound is like someone hit a drum once with a drumstick"): the store's take
    // brought up (it is mastered 16 dB under a rifle shot) over a crack, a body, a thump and a rumble rolling off; an
    // incendiary pops and then roars and crackles where it burns (its area_start, then its area_loop).
    const it = itemSounds.itemOf(name), inc = /incendi|molotov|thermite|napalm|fire/i.test(`${name} ${it?.name || ''}`) || (!!it?.sounds?.area_loop && !it?.sounds?.explosion);
    const had = inc ? itemSounds.play(name, ['area_start'], 0, null, { at: at.clone(), ref_m: 6 }) : itemSounds.play(name, grenadeSounds.boom, 0, null, { at: at.clone(), ref_m: 6, gain: 3 });
    blastSound(at, inc ? 0.3 : 1);
    if (inc && it?.sounds?.area_loop) for (let k = 0; k < 3; k++) setTimeout(() => itemSounds.play(name, ['area_loop'], 0, null, { at: at.clone(), ref_m: 5, gain: 1 - k * 0.25 }), 600 + k * 2900);
    if (agent) npcs.by = 'agent';
    blastBy = `${name} ${it?.name || ''}`.trim();
    try { wfx.explode({ w: { explosive: { ...(block || {}), blast_radius_m: rad, grenade: true, incendiary: inc, sound_action: '-' } }, prop: name, item: it || {}, root: node }, at); } finally { npcs.by = 'owner'; blastBy = ''; }
    if (!agent) hands.gone(node);
  },
});
window.__grenadesObj = grenades;
window.__grenades = () => grenades.snapshot();
// Third person on the screen (fps.js): the frame drawn from behind and over the shoulder of his own body, looking where
// he looks, with his whole body shown (its layer, which his own eyes never draw). Only the draw moves: the headset,
// his hands, the aim and everything the page reads stay at his head; the camera is put back after the draw.
const chaseRay = new THREE.Raycaster(), fpsRay = new THREE.Raycaster();
let chaseAt = null, chaseHead = null;
// The way the chase view looks (third person), for the radar: up its screen is what the view shows.
let chaseLook = null;
const chaseTmp = new THREE.Vector3();
function drawChase() {
  const xr = renderer.xr, auto = xr.cameraAutoUpdate;
  xr.cameraAutoUpdate = false;
  camera.layers.enable(THIRD_PERSON);
  const cx = xr.getCamera(), cams = [cx, ...cx.cameras];
  const saved = [];
  try {
    xr.updateCamera(camera);
    for (const c of cams) saved.push([c.matrixWorld.clone(), c.matrixWorldInverse.clone()]);
    const m = cx.matrixWorld, H = new THREE.Vector3().setFromMatrixPosition(m), sc = new THREE.Vector3().setFromMatrixScale(m).x || 1;
    const e = m.elements, look = new THREE.Vector3(-e[8], -e[9], -e[10]).normalize();
    const flat = look.clone().setY(0); if (flat.lengthSq() < 1e-6) flat.set(0, 0, -1); flat.normalize();
    const right = new THREE.Vector3(-flat.z, 0, flat.x);
    let want = H.clone().addScaledVector(flat, -2.4 * sc).addScaledVector(right, 0.45 * sc).add(new THREE.Vector3(0, 0.45 * sc, 0));
    // Driving: behind the vehicle and over it, along its heading (eased), looking past it down the road.
    let carT = null;
    if (vehicle.driving && vehicle.g) {
      const G = vehicle.g.getWorldPosition(new THREE.Vector3()), f = new THREE.Vector3(0, 0, -1).applyQuaternion(vehicle.g.getWorldQuaternion(new THREE.Quaternion())).setY(0);
      if (f.lengthSq() > 1e-6) f.normalize(); else f.copy(flat);
      chaseHead = chaseHead ? chaseHead.lerp(f, 0.12).normalize() : f.clone();
      const L = vehicle.c.size?.[2] || 3.5, Hh = vehicle.c.size?.[1] || 1.5;
      // Riding (the agent at the wheel, or he is in a passenger's or a gunner's seat): round it the way he looks, to
      // see and aim all about; along its heading the view was fixed whatever he did with the mouse (the owner,
      // 2026-12-21: "my view in 3rd person was stuck so i couldnt move around to aim or see").
      const riding3 = vehicle.pilot === 'agent' || vehicle.ownerSeat !== 0;
      const dir = riding3 ? flat : chaseHead;
      want = G.clone().addScaledVector(dir, -(L * 0.9 + 2.6) * sc).add(new THREE.Vector3(0, (Hh + 1.0) * sc, 0));
      carT = riding3 ? G.clone().add(new THREE.Vector3(0, (Hh * 0.6 + 0.4) * sc, 0)).addScaledVector(look, 25 * sc)
        : G.clone().addScaledVector(chaseHead, 6 * sc).add(new THREE.Vector3(0, 0.8 * sc, 0));
    } else chaseHead = null;
    // A wall or a ceiling behind him: the camera comes in front of it.
    const to = want.clone().sub(H), len = to.length();
    let C = want;
    const room = stageSet.world;
    if (room && len > 0) {
      chaseRay.set(H, to.clone().divideScalar(len)); chaseRay.far = len + 0.25;
      // Leaves and a tree's trunk between are looked through: in a vehicle through a forest each trunk it passed pulled
      // the view in front of it and let it go a moment later (the owner, 2026-12-21: "driving through the forest makes the
      // third person view flash in and out"). A wall, a rock or the ground still bring it in.
      const thin = (h) => { if (stageSet.leafy?.(h)) return true; const g = h.object.geometry; if (!g) return false; g.boundingSphere || g.computeBoundingSphere(); const r = (g.boundingSphere?.radius || 0) * h.object.getWorldScale(chaseTmp).x; return r < 1.2 * sc || /trunk|tree|branch|bush|leaf|leaves|fol/i.test(`${h.object.name} ${h.object.parent?.name || ''}`); };
      const hit = chaseRay.intersectObject(room, true).find((h) => { for (let o = h.object; o; o = o.parent) if (!o.visible) return false; return !(vehicle.driving && thin(h)) && !stageSet.leafy?.(h); });
      if (hit) C = H.clone().addScaledVector(to, Math.max(0.15, (hit.distance - 0.25)) / len);
    }
    // Eased, both ways: in fast (a wall behind him), out slowly; never a jump (a jump was a flash).
    const nearer = chaseAt && C.distanceTo(H) < chaseAt.distanceTo(H);
    chaseAt = chaseAt && chaseAt.distanceTo(C) < 12 * sc ? chaseAt.lerp(C, nearer ? 0.35 : 0.08) : C.clone();
    const T = carT || H.clone().addScaledVector(look, 25 * sc);
    const cm = new THREE.Matrix4().lookAt(chaseAt, T, new THREE.Vector3(0, 1, 0)).setPosition(chaseAt);
    chaseLook = { dir: T.clone().sub(chaseAt).normalize(), at: performance.now() };
    for (const c of cams) { c.matrixWorld.copy(cm); c.matrixWorldInverse.copy(cm).invert(); }
    window.__chase = { cam: chaseAt.toArray().map((v) => +v.toFixed(2)), head: H.toArray().map((v) => +v.toFixed(2)) };
    renderer.render(scene, camera);
  } finally {
    cams.forEach((c, i) => { if (saved[i]) { c.matrixWorld.copy(saved[i][0]); c.matrixWorldInverse.copy(saved[i][1]); } });
    xr.cameraAutoUpdate = auto;
    camera.layers.disable(THIRD_PERSON);
  }
}
// His head in the world now, from the page's own camera (it rides the rig): three's XR camera holds the pose of the
// last render, and a render with a camera outside the rig (a lens, a mirror, the radar) leaves it where his real room
// is, without his walking. The optics measured his eye 0.8 m back where he had started (first person, 2026-12-18).
function headCam() {
  if (!renderer.xr.isPresenting) return null;
  const c = vr?.camera || camera;
  c.updateWorldMatrix(true, false);
  return c;
}
// Binoculars and the like (optics.js): the lens's picture before his eyes when one is raised.
const optics = new Optics({
  renderer, scene,
  get hands() { return hands; },
  head: headCam,
  around: () => stageSet.group,
  cast: (from, dir, far) => (stageSet.world && stageSet.doc?.kind !== 'equirect' ? stageSet.cast(from, dir, far) : null),
  dt: () => lastFrameDt,
  targets: () => {
    const rod = (o, h, lift, name) => { const a = o.getWorldPosition(new THREE.Vector3()); a.y += lift; return { a, b: a.clone().setY(a.y + h), r: Math.max(0.22, h * 0.14), name }; };
    const out = npcs.live.filter((n) => !n.dead).map((n) => rod(n.holder, +n.def.height_m || 1.8, n.body?.position.y || 0, n.def.title || n.def.id));
    if (vrm) out.push(rod(vrm.scene, framing.top || 1.6, 0, status?.agent || 'the agent'));
    return out;
  },
  uiShown: () => uiShown(),
  viewFar: () => viewFar(),
  block: (name) => (state?.props || []).find((q) => q.name === name)?.optics || null,
  // A long gun's scope (#4784 799): a gun whose round goes 300 m or more and has a sight socket, never one that
  // spins up (a minigun is not shouldered). The longer the reach, the stronger the glass.
  gun: (x) => {
    const wd = wfx.of?.(x.node);
    if (!wd || wd.w?.fire_control?.spin) return null;
    const sight = wfx.socket(wd, 'sight'), muzzle = wfx.socket(wd, 'muzzle') || muzzleOf(wd.root), reach = gunReach(wd, 0);
    // An installed scope (#3910 9566: mod-scope-4x on the AKM): its eye is the sight, at its own zoom, on any gun.
    const mo = muzzle && modOptic(wd.root, wd.item);
    if (mo) return { eye: mo.eye, from: () => muzzle.getWorldPosition(new THREE.Vector3()), dir: () => aimOf(muzzle, wd.root).normalize(), zoom: [mo.zoom], range_m: Math.max(reach, 100), mod: mo.def };
    // A red dot on it (a reflex sight, the owner: "aiming will also depend on which mods the gun has"): looked through
    // as it is, not the long gun's magnified sight.
    if (modReflex(wd.root, wd.item)) return null;
    // A sniper's rifle (its slot, 7) has a sniper's scope whatever range the store gives it (the owner, 2026-12-21: "the
    // spr-4 scope should go further than 4x": its .338 Lapua is listed at 350 m, so it had the carbine's 2x and 4x).
    const pp = (state?.props || []).find((q) => q.name === x.prop), sniper = !!pp && fpsKindOf(pp) === 7;
    // Iron sights look through as they are (the owner, 2026-12-24: "some iron sight weapons were acting like they had
    // scopes, ie scoped aim"; the 7.62 machine gun came to his eyes at 2x): magnified only with a scope, the sniper's
    // or one in its own model (a node named for it: the Barrett's, the plasma carbine's), as an installed one above.
    // The store's own word first (weapon.sight.type, asked on BnB #3910): only "scope" is magnified, at its zoom.
    const st = wd.w?.sight?.type;
    if (st && st !== 'scope') return null;
    if (st === 'scope' && sight && muzzle) { const zs = (wd.w.sight.zoom || []).map(Number).filter((z) => z >= 1 && z <= 64); const eye = (wd.w.sight.eye_node && wd.root.getObjectByName(wd.w.sight.eye_node)) || sight;
      return { eye, from: () => muzzle.getWorldPosition(new THREE.Vector3()), dir: () => aimOf(muzzle, wd.root).normalize(), zoom: zs.length ? zs : [4, 8], range_m: Math.max(reach, 300) }; }
    wd.root.userData.scoped ??= (() => { let f = false; wd.root.traverse((o) => { if (/scope/i.test(o.name || '')) f = true; }); return f; })();
    if (!sniper && !wd.root.userData.scoped) return null;
    if (!sight || !muzzle || (reach < 300 && !sniper)) return null;
    return { eye: sight, from: () => muzzle.getWorldPosition(new THREE.Vector3()), dir: () => aimOf(muzzle, wd.root).normalize(), zoom: reach >= 1000 || sniper ? [4, 8, 16] : [2, 4], range_m: Math.max(reach, sniper ? 1200 : 0) };
  },
  stickY: (grip) => {
    const i = [0, 1].find((k) => vr?.gripOf(k) === grip), hand = vr?.controllers?.[i]?.userData?.hand;
    const a = [...(renderer.xr.getSession()?.inputSources || [])].find((q) => q.handedness === hand)?.gamepad?.axes;
    return a ? (a.length >= 4 ? a[3] : a[1]) || 0 : 0;
  },
  note: (t) => vrNote('optics', t),
  buzz: (i) => { if (i != null) vr?.buzz(i, 0.4, 30); },
  rayOf: (i) => (renderer.xr.isPresenting ? vr?.controllers?.[i] || null : null),
});
window.__optics = () => optics.snapshot();
window.__opticsObj = optics;
// Tests: why the gun in the right hand is or is not at his eye (the sight from his eye along the barrel, and the barrel against his look).
window.__opticsWhy = () => { const x = hands.held.get(vr.gripOf(1)); const o = x && optics.of(x); if (!o) return null; const head = renderer.xr.getCamera(); const hp = new THREE.Vector3().setFromMatrixPosition(head.matrixWorld), e = head.matrixWorld.elements, look = new THREE.Vector3(-e[8], -e[9], -e[10]).normalize(); o.eye.updateWorldMatrix(true, false); const at = o.eye.getWorldPosition(new THREE.Vector3()); const aim = o.gun ? o.gun.dir() : null; if (!aim) return { gun: false }; const to = at.clone().sub(hp), along = to.dot(aim), off = to.addScaledVector(aim, -along).length(); return { along: +along.toFixed(3), off: +off.toFixed(3), same: +aim.dot(look).toFixed(3), up: o.up }; };
// The first vehicle (vehicle.js, #4784 796): a clear cube with a chair, driven with the sticks.
let vehicleFault = '';
const vehicle = new Vehicle({
  // (Its textures and shaders made off the frame before it is first seen: the saucer cold froze his page 10 s, 2026-12-25.)
  headlamp: (at) => wfx.holdLight(at),
  warm: (o) => warmUp(o),
  // Thrown off a motorcycle or a quad (vehsim crashed): hurt by how fast it was going (from 4 m/s, 4 hp a m/s, 60 at
  // most), told how, and how to pick it up.
  thrown: (why, v) => {
    const dmg = Math.min(60, Math.max(0, (v - 4) * 4));
    if (dmg > 0) npcs.hurt(dmg, null);
    vrNote('vehicle', `thrown off (${why}) at ${v} m/s, ${Math.round(dmg)} hp`);
    fps?.toast?.(`Thrown off: ${why}. Get back on, and the reset picks it up`, 2600);
  },
  // In: a store vehicle's engine starts (its own sounds); out: it stops; put away: silent at once.
  inOut: (inside, gone) => {
    if (!inside) for (const u of liveGuns()) if (u.man?.kind === 'fps') turrets.leave(u);
    // The agent comes along (the owner, 2026-12-20: "it should be easy to add the agent to your vehicle"): in the seat
    // beside him when he gets in, out with him when he gets out; N (or the menu) sends it in or out between.
    if (!inside) { vehAudio.stop(!!gone); if (riding) unride('he got out'); return; }
    // (Still walking off from the last stop: it comes as soon as it is done, up to 8 s.)
    const join = (n) => { if (!vehicle.driving || riding || meeting.on || !vehicle.c?.store || vehicle.c.seats.length < 2) return; const r = rideAlong(true); if (!r.ok && walking && n < 16) setTimeout(() => join(n + 1), 500); else if (!r.ok) vrNote('vehicle', `the agent stays out: ${r.why}`); };
    setTimeout(() => join(0), 400);
    const p = vehicle.c?.store ? (state?.props || []).find((x) => x.name === vehicle.storeName) : null;
    const v = p?.item?.vehicle || p?.item?.components?.vehicle || vehicle.storeFig;
    if (p) { vehAudio.start(p.name, p.item, v?.audio); if (vehicle.sirenOn) vehAudio.siren(true); }
  },
  siren: (on) => vehAudio.siren(on),
  // On a screen (FPS) he may drive off a drop as a driver can: the stop short of edges is for the headset.
  free: () => !!fps,
  space: () => (renderer.xr.isPresenting ? vr?.pivot || null : null),
  rig: () => vr.rig,
  head: () => (renderer.xr.isPresenting ? renderer.xr.getCamera() : null),
  headLocal: () => (camera.parent === vr?.rig ? camera.position : null),
  walk: (at, step, feet) => (stageSet.world ? stageSet.walk(at, step, feet, false, { half: 0.2, heights: [1.35, 0.9, 0.5], noMovers: true }) : step),
  // Solid ground only: a lake's sheet is not ground for its wheels (Water mode floats it).
  // To 40 m under its feet: deeper is a drop all the same (none found reads as an edge), and a cast 1.2 km down through
  // the whole room was most of a frame's cost on rock-hill.
  ground: (at, feet) => (stageSet.world ? groundHit(at, feet, true, 40)?.point.y ?? null : null),
  water: (at, y) => waterTop(at, y),
  // A lake's sheet is marked (its wheels and hull pass it: Water mode floats it on its top).
  cast: (from, dir, far, only) => { const c = stageSet.world ? stageSet.cast(from, dir, far, only) : null; if (c) c.water = watery(c.object); return c; }, touches: (box, m) => (stageSet.world ? stageSet.touches(box, m) : true),
  // His own body in the driver's seat: seated (the page's seated idle: a vehicle has no clip of its own for him; with
  // none his body stood there in its rest pose, arms out, the owner 2026-12-20: "the chase view ... in a T pose").
  // A hatch, door or windshield moved: the store's recorded sound for it (its audio action, else a hatch's).
  hatchSound: (id) => { try { vehAudio.once(id) || vehAudio.once('hatch'); } catch { /* no sound then */ } },
  body: (seat) => {
    if (seat && ownerSeat) takeSeat(null);
    if (seat && !seat.clip) seat.clip = ['seated-idle-loop', 'sitting-idle'].find((n) => (state?.animations || []).includes(n) && !refused(n)) || null;
    ownerBody.sit(seat);
  },
  put: (y) => { groundTrust = y; groundAt = performance.now() + 400; },
  note: (t) => vrNote('vehicle', t),
  // Damage, crash and attack, each on unless he turned it off (page settings, the watch's vehicle page).
  damageOn: (kind) => (kind === 'crash' ? state?.vehicle_crash_damage !== false : state?.vehicle_attack_damage !== false),
  damaged: (ev) => vehicleDamaged(ev),
});
function vehicleShield(n, dmg) {
  if (!vehicle.driving || vehicle.wrecked) return 1;
  const A = n.def.attack || {}, ranged = A.kind === 'ranged', D = A.damage || {};
  const from = n.holder.getWorldPosition(new THREE.Vector3()), c = vehicle.g.getWorldPosition(new THREE.Vector3());
  // The saucer's force field on: what an enemy outside it shoots or strikes stops on the field (it flares): nothing
  // reaches the saucer or him.
  if (vehicle.fieldOn && !vehicle.inField(from.clone().setY(from.y + 1))) { vehicle.fieldHit(); return 0; }
  const dir = c.sub(from).setY(0), pen = +D.penetration?.armor || (ranged ? 0.4 : 0.15), type = D.type || (ranged ? 'ballistic' : 'blunt');
  const face = vehicle.face(dir), k = Math.max(0, Math.min(1, vehicle.through(face, pen, type, dir)));
  vehicle.hit(dmg, { dir, pen, type, face });
  // He takes his seat's exposure of what gets through its armour: in an armoured hull a round it stops does not reach
  // him (the owner, 2026-12-21: "i seem to be taking damage, despite being in an armored vehicle, before the vehicle
  // does"; the crew's share had been taken of every hit, the armour's or not). An open jeep's sheet steel lets all through.
  return Math.max(0, Math.min(1, +vehicle.c.health?.crew_exposure || (vehicle.c.store ? 0.5 : 0.3))) * k;
}
// Its damage told and shown: a notice at smoke, fire and the wreck (a fireball where it stood).
function vehicleDamaged(ev) {
  if (ev.stage === 'wrecked') {
    vehicle.wreckAt = performance.now();   // (thrown out beside it: 3 s to get clear before its fire burns him)
    const at = vehicle.g?.getWorldPosition(new THREE.Vector3()); if (at) wfx.burst(at.setY(at.y + 1), Math.max(2, (vehicle.c.size?.[2] || 4) * 0.55));
    watchNotice('alert', `${vehicle.c.title} is wrecked`);
  } else if (ev.stage === 'fire') watchNotice('alert', `${vehicle.c.title} is on fire: get out or repair it`);
  else if (ev.stage === 'smoke') watchNotice('alert', `${vehicle.c.title} is badly damaged`);
}
// Each frame: smoke from a damaged one, flames from one on fire or wrecked, and a wreck's fire burns who stands in it.
let vehFxT = 0;
// A vehicle meets the enemies in its way (the owner, 2026-12-21: "i just drove it right into an enemy and instead of
// having impact it just drove through them"). One inside its footprint (its box and their 0.35 m) is put out at its
// nearest side and struck by its closing speed: a shove under 2 m/s, a kill from about 6 m/s (speed squared, as the
// energy goes; a boss takes a quarter); the vehicle gives up the speed the body's weight takes from it.
const ramTmp = new THREE.Vector3();
// The drive, for the agent's vehicle status (the owner, 2026-12-21: "the agent gets driving stats like top speed and
// current position recent history"): a sample a second while he is in it, the last two minutes; top speed and
// distance since he got in.
const drive = { t: 0, log: [], top: 0, dist: 0, last: null, since: 0 };
// The vehicle's speed, m/s: its body's velocity (a vector; read as a number it was always 0, the speedometer stood at
// 0 km/h, the owner 2026-12-22: "the speedometer doesnt seem to work"), else a craft's own speed.
function vehSpeed() { const v = vehicle.sim?.v; return v?.isVector3 ? v.length() : Math.abs(+vehicle.speed || 0); }
function driveLog(dt) {
  if (!vehicle.driving || !vehicle.g || !stageSet.world) { drive.log.length = 0; drive.top = 0; drive.dist = 0; drive.last = null; drive.since = 0; return; }
  const kmh = vehSpeed() * 3.6;
  drive.top = Math.max(drive.top, kmh); drive.since += dt;
  drive.t += dt; if (drive.t < 1) return; drive.t = 0;
  const p = stageSet.world.worldToLocal(vehicle.g.getWorldPosition(new THREE.Vector3()));
  if (drive.last) drive.dist += Math.hypot(p.x - drive.last.x, p.z - drive.last.z);
  drive.last = p.clone();
  const e = vehicle.g.matrixWorld.elements, tilt = Math.acos(Math.min(1, new THREE.Vector3(e[4], e[5], e[6]).normalize().y)) * 180 / Math.PI;
  drive.log.push({ at: [+p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1)], kmh: Math.round(kmh), heading_deg: Math.round(((-vehicle.yawNow * 180 / Math.PI) % 360 + 360) % 360), tilt_deg: Math.round(tilt), gear: vehicle.sim?.gear ?? null, by: vehicle.pilot, ms: Date.now() });
  while (drive.log.length > 120) drive.log.shift();
}
function hatchLabel(x) {
  if (x.id === 'windshield') return x.open ? 'Raise windshield' : 'Fold windshield';
  if (x.id === 'top') return x.open ? 'Raise top' : 'Lower top';
  const n = x.id.replace(/^(door|hatch)_?/, '').replace(/_/g, ' ').toUpperCase(), what = x.kind === 'door' ? 'door' : 'hatch';
  const side = { FL: 'front left', FR: 'front right', RL: 'rear left', RR: 'rear right', L: 'left', R: 'right' }[n] || n.toLowerCase();
  return `${x.open ? 'Shut' : 'Open'} ${side ? `${side} ` : ''}${what}`;
}
function driveStatus() {
  if (!vehicle.driving || !drive.log.length) return null;
  const now = drive.log[drive.log.length - 1], hp = vehicle.hpInfo();
  // The recent history: a sample every 10 s back over the last two minutes, the newest first, with how long ago.
  const recent = drive.log.filter((_, i) => (drive.log.length - 1 - i) % 10 === 0).reverse().map((x) => ({ ago_s: Math.round((Date.now() - x.ms) / 1000), at: x.at, kmh: x.kmh, heading_deg: x.heading_deg, tilt_deg: x.tilt_deg, by: x.by }));
  const moved10 = drive.log.length > 10 ? Math.hypot(now.at[0] - drive.log[drive.log.length - 11].at[0], now.at[2] - drive.log[drive.log.length - 11].at[2]) : null;
  return { speed_kmh: now.kmh, top_kmh: Math.round(drive.top), at: now.at, heading_deg: now.heading_deg, tilt_deg: now.tilt_deg, gear: now.gear === -1 ? 'R' : now.gear, low_range: !!vehicle.sim?.low,
    distance_m: Math.round(drive.dist), for_s: Math.round(drive.since), moved_last_10s_m: moved10 == null ? null : +moved10.toFixed(1), stuck: moved10 != null && moved10 < 2 && (vehicle.sim?.throttle || 0) > 0.3,
    health: hp ? { hp: hp.hp, max: hp.max, stage: hp.stage } : null, recent, note: 'positions are [x, y, z] in this room\'s metres; heading 0 is the room\'s -z, clockwise' };
}
window.__driveStatus = () => driveStatus();
function vehicleRam(dt) {
  if (!vehicle.shown || !vehicle.g || !vehicle.sim || !npcs.live.length) return;
  const g = vehicle.g; g.updateMatrixWorld(true);
  const [w, hgt, l] = vehicle.c.size || [1.8, 1.5, 4], R = 0.35, mass = vehicle.sim.s?.mass || 1500;
  const fwdW = new THREE.Vector3(0, 0, -1).transformDirection(g.matrixWorld);
  for (const n of npcs.live) {
    if (n.dead || n.def.flies || n.ride) continue;
    n.ramT = Math.max(0, (n.ramT || 0) - dt);
    const loc = g.worldToLocal(n.holder.getWorldPosition(ramTmp));
    if (loc.y > hgt + 0.3 || loc.y < -1) continue;
    const ox = w / 2 + R - Math.abs(loc.x), oz = l / 2 + R - Math.abs(loc.z);
    if (ox <= 0 || oz <= 0) continue;
    // Out the nearest side: across its width, or off its nose or tail.
    if (ox < oz) loc.x = Math.sign(loc.x || 1) * (w / 2 + R); else loc.z = Math.sign(loc.z || 1) * (l / 2 + R);
    const out = g.localToWorld(loc.clone()), par = n.holder.parent;
    if (par) n.holder.position.copy(par.worldToLocal(out.clone()));
    const v = Math.abs(vehicle.speed || 0);
    if (v < 2 || n.ramT > 0) continue;
    n.ramT = 0.6;
    const hits = Math.max(1, +n.def.health?.vehicle || +n.def.health?.default || 5);
    const mult = hits * (v / 6) ** 2 * (n.def.boss ? 0.25 : 1);
    const dir = fwdW.clone().multiplyScalar(Math.sign(vehicle.speed || 1)).setY(0).normalize();
    npcs.by = vehicle.pilot === 'agent' ? 'agent' : 'owner';
    try { npcs.damage(n, 'vehicle', mult, dir, false); } finally { npcs.by = 'owner'; }
    const m = +n.def.mass_kg || (n.def.boss ? 600 : 90);
    vehicle.sim.v.multiplyScalar(mass / (mass + m));
    window.__rams = (window.__rams || 0) + 1;
  }
}
// A vehicle meeting water (vehsim wadeForces): its splash going in (by its speed: a wall of water from a lake hit
// flat out), a sound to it, and spray off its front corners while it pushes through.
let wadeFxT = 0, lastSplash = null;
function vehicleWaterFx(dt) {
  const sim = vehicle.sim;
  if (!vehicle.shown || !vehicle.g || !sim?.wading) return;
  const g = vehicle.g, [w, , d] = vehicle.c.size || [1.8, 1.5, 4];
  const onWater = (x, z) => { const p = g.localToWorld(new THREE.Vector3(x, 0, z)), t = waterTop(p, p.y + 3); return t == null ? null : p.setY(t + 0.05); };
  const sp = sim.splash;
  if (sp && sp !== lastSplash) {
    lastSplash = sp; g.updateMatrixWorld(true);
    const k = Math.min(1, sp.speed / 12);
    for (const [x, z] of [[-w / 2, -d / 2], [w / 2, -d / 2], [0, -d / 2], [-w / 2, 0], [w / 2, 0]]) {
      const at = onWater(x, z);
      if (at) wfx.splash(at, { n: Math.round(6 + 22 * k), speed: 2.5 + 7 * k, spread: 0.5 + w * 0.4 * k, r: 0.05 + 0.05 * k, mist: Math.round(1 + 3 * k) });
    }
    splashSound(k);
    window.__splashes = (window.__splashes || 0) + 1;
  }
  const rate = sim.sprayRate || 0;
  if ((sim.wet || 0) > 0.02 && rate > 1) {
    wadeFxT -= dt; if (wadeFxT > 0) return; wadeFxT = 0.07;
    g.updateMatrixWorld(true);
    const fw = new THREE.Vector3(0, 0, -1).transformDirection(g.matrixWorld).multiplyScalar(Math.sign(vehicle.speed || 1));
    const k = Math.min(1, rate / 8);
    for (const x of [-w / 2, w / 2]) {
      const at = onWater(x, -Math.sign(vehicle.speed || 1) * d / 2);
      if (at) wfx.splash(at, { n: Math.round(2 + 5 * k), speed: 1.5 + 4 * k, spread: 0.4, r: 0.04 + 0.03 * k, along: fw.clone().multiplyScalar(vehSpeed() * 0.5).add(new THREE.Vector3(x * 1.5, 0, 0).transformDirection(g.matrixWorld).multiplyScalar(1 + 2 * k)) });
    }
  }
}
// Water hit: a low thump and a wash of noise, by how hard (0..1).
function splashSound(k) {
  const out = sound.sfx(), ctx = sound.ctx;
  if (!out || !ctx) return;
  const t = ctx.currentTime, len = 0.6 + 1.2 * k, n = ctx.createBufferSource(), buf = ctx.createBuffer(1, Math.round(ctx.sampleRate * len), ctx.sampleRate), dd = buf.getChannelData(0);
  for (let i = 0; i < dd.length; i++) dd[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * (0.12 + 0.3 * k)));
  const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.7; bp.frequency.setValueAtTime(2400, t); bp.frequency.exponentialRampToValueAtTime(500, t + len);
  const g = ctx.createGain(); g.gain.setValueAtTime(0.25 + 0.6 * k, t); n.buffer = buf; n.connect(bp).connect(g).connect(out); n.start(t);
  const o = ctx.createOscillator(), og = ctx.createGain(); o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(35, t + 0.4);
  og.gain.setValueAtTime(0.5 * k, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.45); o.connect(og).connect(out); o.start(t); o.stop(t + 0.5);
}
function vehicleFx(dt, veh = vehicle) {
  if (!veh.shown || veh.stage === 'ok' || !veh.stage) return;
  const mine = veh === vehicle;
  if (mine) { vehFxT -= dt; if (vehFxT > 0) return; } else { veh.fxT = (veh.fxT || 0) - dt; if (veh.fxT > 0) return; }
  const st = veh.stage, wreck = st === 'wrecked', every = wreck ? 0.06 : st === 'fire' ? 0.09 : 0.18;
  if (mine) vehFxT = every; else veh.fxT = every;
  const g = veh.g; g.updateMatrixWorld(true);
  const [w, hgt, d] = veh.c.size || [1.8, 1.5, 4];
  // The engine's end (its front), on top; a wreck burns all over.
  // (Over its hull's top, not inside it: inside, its own body hid the flames.)
  const local = wreck ? new THREE.Vector3((Math.random() - 0.5) * w * 0.8, hgt * (0.85 + Math.random() * 0.25), (Math.random() - 0.5) * d * 0.8)
    : new THREE.Vector3((Math.random() - 0.5) * w * 0.4, hgt * 0.8, -d * 0.32);
  const at = g.localToWorld(local);
  const smoke = wreck ? 0x26231f : st === 'fire' ? 0x332f2b : 0x6a6660;
  wfx.emitFire(at.clone(), { r: wreck ? 0.8 : 0.35, heat: 0.06, life: wreck ? 4.5 : 2.6, rise: 1.4, smoke, alpha: 0.75 });
  if (st !== 'smoke') wfx.emitFire(at.clone(), { r: wreck ? 0.75 : 0.3, heat: 1.5, life: wreck ? 1.1 : 0.8, rise: 1.6 });
  // A wreck's fire hurts him within its spread (the store's burn: dps, spread_m), attack damage on.
  const burn = veh.c.health?.burn;
  if (wreck && burn && state?.vehicle_attack_damage !== false && renderer.xr.isPresenting && performance.now() - (veh.wreckAt || 0) > 3000) {
    const me = npcHead(), c = g.getWorldPosition(new THREE.Vector3());
    if (Math.hypot(me.x - c.x, me.z - c.z) < (+burn.spread_m || 2.5) + Math.max(w, d) / 2) npcs.hurt((+burn.dps || 25) * Math.max(every, dt) * 0.5);
  }
}
window.__vehHit = (base, dir, pen, type) => vehicle.hit(base, { dir: dir ? new THREE.Vector3(...dir) : null, pen, type });
window.__vehShield = (dmg, ranged) => { const o = new THREE.Object3D(); vehicle.g.parent.add(o); o.position.copy(vehicle.g.position).add(new THREE.Vector3(-Math.sin(vehicle.yawNow), 0, -Math.cos(vehicle.yawNow)).multiplyScalar(10)); o.updateMatrixWorld(true); try { return vehicleShield({ def: { attack: { kind: ranged ? 'ranged' : 'melee' } }, holder: o }, dmg); } finally { o.removeFromParent(); } };
window.__vehCrash = (v) => { vehicle.sim.bump = v; vehicle.crashCheck(); return vehicle.hpInfo(); };
carryVehicle = (m) => vehicle.carry(m); vehicleGrips = () => {
  const g = vehicle.hold ? null : vehicle.grips();
  // A gun in his hand at the wheel: his left hand alone on the wheel, his right with the gun (the seat's pose).
  return g && fps && heldGun() && !(vehicleGunForHim() && !agentOnGun()) ? [g[0], null] : g;
};
// On the screen, what is in his hands is not drawn while he is on the vehicle's gun (his click is that gun's); at the
// wheel with no gun to man, his own stays in his hand and fires (one hand on the wheel).
let handsAway = false;
const vehicleGunForHim = () => liveGuns().some((u) => u.man?.kind === 'fps' || (u.t.control?.manned && !u.man));
const heldGun = () => [...hands.held.values()].find((h) => h?.node && wfx.of?.(h.node)) || null;
function driveHands() {
  // From the moment he is aboard with a gun his click takes (his, or free with nobody on it), not only after his first
  // shot: the AKM stayed in his hands at the wheel of the Flak truck until he fired.
  const away = !!fps && vehicle.driving && (!vehicle.hold || onGunnerSeat()) && !agentOnGun() && vehicleGunForHim();
  if (away === handsAway) { if (away) for (const h of hands.held.values()) if (h?.node) h.node.visible = false; return; }
  handsAway = away;
  for (const h of hands.held.values()) if (h?.node) { if (away) { h.node.userData.wasShown = h.node.visible; h.node.visible = false; } else { h.node.visible = h.node.userData.wasShown ?? true; delete h.node.userData.wasShown; } }
}

window.__vehicle = () => vehicle.snapshot();
window.__vehSim = () => vehicle.sim;
window.__vehicleDo = (what, a) => (what === 'spawn' ? vehicle.spawn(a || 'craft') : what === 'board' ? vehicle.board() : what === 'leave' ? vehicle.leave() : what === 'away' ? (vehicle.away(), true)
  : what === 'mode' ? vehicle.setMode(a) : what === 'next' ? vehicle.nextMode() : what === 'hold' ? vehicle.setHold(a !== false) : what === 'headsteer' ? vehicle.setHeadSteer(a !== false)
  : what === 'agent' ? rideAlong(a !== false) : false);
// (__agentSeatGap: below, along the vehicle's own up.)
window.__toRoom = (at) => (stageSet.world ? stageSet.world.worldToLocal(new THREE.Vector3(...at)).toArray() : at);
window.__fromRoom = (at) => (stageSet.world ? stageSet.world.localToWorld(new THREE.Vector3(...at)).toArray() : at);
// Where the room is in the world (riding moves its world node: shiftRoom).
window.__roomAt = () => { const w = stageSet.world || stageSet.group; return w ? w.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(3)) : null; };
window.__waterTop = (at, y) => waterTop(new THREE.Vector3(...at), y);
window.__vehicleObj = () => vehicle;
window.__vehicleField = () => ({ has: !!vehicle.parts?.field, on: vehicle.fieldOn, k: +(vehicle.parts?.field?.k || 0).toFixed(2), hits: vehicle.fieldHits || 0, shown: !!vehicle.parts?.field?.mesh.visible });
window.__vehicleMenu = () => vehiclePage().map((x) => ({ label: x.label, caption: x.caption, on: x.on }));
window.__vehicleRole = (i) => vehicle.role(i);
window.__vehicleTap = (label) => { const x = vehiclePage().find((q) => q.label === label); if (!x) return false; x.fn(); return true; };
window.__vehicleTo = (at, yaw) => vehicle.putAt(new THREE.Vector3(...at), yaw);
window.__groundAt = (at, y) => (stageSet.world ? groundHit(new THREE.Vector3(...at), y, true)?.point.y ?? null : null);
// Its mode, said on the wrist (a refusal says why).
// The comfort ring (#4784 838/840, the owner: "it's nauseating", "I feel seasick now"): in a vehicle, while it turns,
// speeds up or slows, climbs or dives, the edges of his view go dark, closing in with how hard it moves; steady, they
// open again. A soft-edged hole in a dark sheet just before his eyes. Off on the Vehicle page if he would rather.
// Off unless he turns it on (2026-12-25: "that keyhole or narrowing viewport effect when driving fast in VR and turning
// ... makes it hard to drive"): a new key, so the old default-on is not kept.
let ring = null, ringOn = (() => { try { return localStorage.getItem('avatarx.vehicle.comfort2') === '1'; } catch { return false; } })(), ringAt = 0;
function comfortRing(dt) {
  // A headset's aid only: on a screen (FPS) it closed his view to a keyhole for nothing (the owner, 2026-12-20).
  const want = renderer.xr.isPresenting && vehicle.driving && ringOn && !fps ? vehicle.motion : 0;
  ringAt += (want - ringAt) * Math.min(1, dt * 6);
  if (!ring && ringAt < 0.02) return;
  if (!ring) {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d'), grad = g.createRadialGradient(128, 128, 20, 128, 128, 128);
    grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(0.55, 'rgba(0,0,0,0)'); grad.addColorStop(0.85, 'rgba(0,0,0,0.92)'); grad.addColorStop(1, 'rgba(0,0,0,1)');
    g.fillStyle = grad; g.fillRect(0, 0, 256, 256);
    const m = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthTest: false, depthWrite: false, fog: false });
    ring = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), m); ring.renderOrder = 9999; ring.frustumCulled = false; ring.userData.ui = true;
    // Outside its sheet, all dark too, as the hole narrows: a frame of four dark quads round it.
    const edge = new THREE.MeshBasicMaterial({ color: 0x000000, depthTest: false, depthWrite: false, fog: false, transparent: true });
    for (const [x, y, w, h] of [[0, 1, 3, 1], [0, -1, 3, 1], [1, 0, 1, 1], [-1, 0, 1, 1]]) { const q = new THREE.Mesh(new THREE.PlaneGeometry(w, h), edge); q.position.set(x, y, 0); q.renderOrder = 9999; q.frustumCulled = false; ring.add(q); }
    ring.userData.edge = edge;
    scene.add(ring);
  }
  ring.visible = ringAt > 0.02;
  if (!ring.visible) return;
  const cam = renderer.xr.getCamera(), e = cam.matrixWorld.elements;
  const eye = new THREE.Vector3(e[12], e[13], e[14]), fwd = new THREE.Vector3(-e[8], -e[9], -e[10]).normalize();
  // Its hole: wide open (past the edges of his view) at rest, to about 55 degrees across at the hardest.
  // (At its narrowest about 80 degrees across: 55 was a keyhole, the owner 2026-12-21.)
  const d = 0.2, open = THREE.MathUtils.lerp(1.6, 0.62, Math.min(1, ringAt));
  ring.position.copy(eye).addScaledVector(fwd, d); ring.quaternion.setFromRotationMatrix(cam.matrixWorld);
  ring.scale.setScalar(open * d * 2.2);
  ring.material.opacity = Math.min(1, ringAt * 2.5); ring.userData.edge.opacity = ring.material.opacity;
}
// In VR, low in his view: frames a second, and driving, the speed and gear (the owner, 2026-12-23: "the vr ui prob needs
// an fps meter/counter and spedometer"). The screen's are in its HUD (fps.js); this one is drawn twice a second only.
let gauge = null;
function vrGauge() {
  const on = renderer.xr.isPresenting && !fps;   // a headset's: the screen's HUD has its own (fps.js)
  if (!on) { if (gauge) gauge.m.visible = false; return; }
  if (!gauge) {
    const c = document.createElement('canvas'); c.width = 512; c.height = 96;
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.03), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, fog: false }));
    m.renderOrder = 10000; m.frustumCulled = false; m.userData.ui = true; m.raycast = () => {};
    scene.add(m); gauge = { m, c, g: c.getContext('2d'), tex, n: 0, t0: performance.now(), text: '' };
  }
  gauge.n++;
  const now = performance.now();
  if (now - gauge.t0 >= 500) {
    const fpsN = Math.round(gauge.n * 1000 / (now - gauge.t0)); gauge.n = 0; gauge.t0 = now;
    const g = vehicle.driving ? vehicle.sim?.gear : null;
    const text = `${fpsN} fps${vehicle.driving ? `   ${Math.round(vehSpeed() * 3.6)} km/h${g == null ? '' : `  ${g < 0 ? 'R' : g === 0 ? 'N' : g}`}` : ''}`;
    if (text !== gauge.text) {
      gauge.text = text; const x = gauge.g; x.clearRect(0, 0, 512, 96);
      x.fillStyle = 'rgba(0,0,0,0.45)'; x.beginPath(); x.roundRect(0, 8, 512, 80, 20); x.fill();
      x.font = 'bold 52px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
      x.fillStyle = fpsN < 30 ? '#ff6b5b' : fpsN < 60 ? '#ffd27f' : '#9cf59c'; x.fillText(text, 256, 50);
      gauge.tex.needsUpdate = true;
    }
  }
  // 0.6 m ahead and a little under his line of sight: read with a glance down, never over what he aims at.
  const cam = renderer.xr.getCamera(), e = cam.matrixWorld.elements;
  const eye = new THREE.Vector3(e[12], e[13], e[14]), fwd = new THREE.Vector3(-e[8], -e[9], -e[10]), up = new THREE.Vector3(e[4], e[5], e[6]);
  gauge.m.position.copy(eye).addScaledVector(fwd, 0.6).addScaledVector(up, -0.2);
  gauge.m.quaternion.setFromRotationMatrix(cam.matrixWorld); gauge.m.visible = true;
}
window.__vrGauge = () => (gauge ? { shown: gauge.m.visible, text: gauge.text } : null);
window.__comfortRing = () => ({ on: ringOn, at: +ringAt.toFixed(2), shown: !!ring?.visible });
function setComfortRing(on) { ringOn = !!on; try { localStorage.setItem('avatarx.vehicle.comfort2', ringOn ? '1' : '0'); } catch { /* private window */ } vrNote('vehicle', `comfort ring ${ringOn ? 'on' : 'off'}`); return ringOn; }
// The room moved by -off (world) round the agent's body, as its walking moves it: by the room's own frame
// (stageSet.world), so where it stands in the room goes with it, and his rig and the vehicle carried along. Moving
// the outer groups instead left its place in the room where it got in: out of the jeep 83 m on, its follow found it
// that far behind him and walked it back and forth (the owner, 2026-12-20: "the agent didn't appear where I parked").
function shiftRoom(off, room) {
  const w = stageSet.world;
  if (!w?.parent) { vr.pivot.position.sub(off); vr.pivot.updateMatrixWorld(true); if (room) { room.position.sub(off); room.updateMatrixWorld(true); } return; }
  moveRoom(() => {
    w.updateWorldMatrix(true, false);
    const to = w.getWorldPosition(new THREE.Vector3()).sub(off);
    w.position.copy(w.parent.worldToLocal(to)); w.updateMatrixWorld(true);
  });
}
function carryAgent() {
  if (!riding) return;
  if (!vehicle.shown || !renderer.xr.isPresenting || !vrm) { unride('the vehicle is gone'); return; }
  const s = vehicle.seatAt(riding.seat);
  if (!s) return;
  // The body faces the vehicle's front (nothing else turns it while it rides: faceTo waits), and the room, the vehicle
  // and his rig move so the cushion is under its hips (a seated clip's chair is 0.45 m).
  const room = stageSet.group;
  // Tilted with it on a slope (the owner, 2026-12-21: "my avatar clips out of vehicles when on hills"), its hips the
  // seated clip's 0.45 m above the cushion along the vehicle's own up.
  const ve = vehicle.g?.matrixWorld.elements, up = ve ? new THREE.Vector3(ve[4], ve[5], ve[6]).normalize() : new THREE.Vector3(0, 1, 0);
  vrm.scene.quaternion.setFromEuler(new THREE.Euler(0, Math.atan2(s.fwd.x, s.fwd.z), 0)).premultiply(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), up));
  const p = s.pos.clone().addScaledVector(up, -0.45).add(new THREE.Vector3(0, 0.45, 0)), at = vrm.scene.position, off = new THREE.Vector3(p.x - at.x, p.y - 0.45 - at.y, p.z - at.z);
  if (off.lengthSq() > 1e-10) shiftRoom(off, room);
  if (!riding.sat) { riding.sat = true; pickIdle(); }
}
function rideAlong(on) {
  if (!on) { unride('he asked'); return { ok: true }; }
  if (!vehicle.shown) return { ok: false, why: 'no vehicle out' };
  if (vehicle.c.seats.length < 2) return { ok: false, why: 'it has no seat for a passenger' };
  if (!renderer.xr.isPresenting) return { ok: false, why: 'in VR only' };
  if (walking) return { ok: false, why: 'it is on its way somewhere: ask again when it gets there' };
  if (roomUse) { roomUse = null; window.__roomUse = null; }
  // A seat not his: the driver's when he sits elsewhere (it drives only when asked), else the first passenger's.
  const mine = vehicle.driving ? vehicle.ownerSeat : -1, n = vehicle.c.seats.length;
  // He outside (the owner, 2026-12-24: "a button to make the agent get in the vehicle in the event i want to stand
  // outside while it sits in the gunner or passenger seat(s)"): the gunner's seat where there is a gun, else the first
  // passenger's; never the driver's (it drives only when asked, and only with him aboard).
  const gunSeat = liveGuns().length ? [...Array(n).keys()].find((i) => vehicle.role(i) === 'gunner') : undefined;
  const seat = mine < 0 ? (gunSeat ?? [...Array(n).keys()].find((i) => i !== 0 && vehicle.role(i) !== 'driver') ?? null)
    : mine !== 0 ? 0 : [...Array(n).keys()].find((i) => i !== mine && vehicle.role(i) !== 'gunner') ?? [...Array(n).keys()].find((i) => i !== mine);
  if (seat == null) return { ok: false, why: 'no free seat' };
  riding = { seat, sat: false };
  vrNote('vehicle', `${vehicle.c.title}: the agent rides in the ${vehicle.role(seat)}'s seat`);
  return { ok: true };
}
function unride(why) {
  if (!riding) return;
  if (vehicle.pilot === 'agent') { autopilot.stop('the agent got out'); vehicle.pilot = 'owner'; vehicle.auto = null; vehicle.setSeat(0); }
  for (const u of liveGuns()) if (u.man?.kind === 'agent') turrets.leave(u);
  riding = null;
  if (vrm) { vrm.scene.rotation.x = 0; vrm.scene.rotation.z = 0; }  // upright again (it sat tilted on a slope)
  // Out beside the vehicle, on the ground there: the room stays where it is, its body a step to the seat's side.
  const s = vehicle.shown ? vehicle.seatAt(1) : null;
  if (s) {
    const side = new THREE.Vector3(-s.fwd.z, 0, s.fwd.x).multiplyScalar(-2.4), at = s.pos.clone().add(side);
    const g = groundHit(at.clone().setY(at.y + 2), at.y + 1, true)?.point.y ?? vrm.scene.position.y;
    const off = new THREE.Vector3(at.x - vrm.scene.position.x, g - vrm.scene.position.y, at.z - vrm.scene.position.z);
    shiftRoom(off, stageSet.group);
  }
  vrNote('vehicle', `the agent got out (${why})`);
  pickIdle();
}
// How far (degrees) his seated body and the agent's riding one lean off the vehicle's own up (0: with it), and its tilt.
window.__seatTilt = () => {
  if (!vehicle.g) return null;
  const e = vehicle.g.matrixWorld.elements, up = new THREE.Vector3(e[4], e[5], e[6]).normalize(), deg = (o) => (o ? +(new THREE.Vector3(0, 1, 0).applyQuaternion(o.getWorldQuaternion(new THREE.Quaternion())).angleTo(up) * 180 / Math.PI).toFixed(1) : null);
  return { tilt: +(Math.acos(Math.min(1, up.y)) * 180 / Math.PI).toFixed(1), owner: ownerBody.seat && ownerBody.vrm ? deg(ownerBody.vrm.scene) : null, agent: riding && vrm ? deg(vrm.scene) : null };
};
window.__riding = () => (riding ? { seat: riding.seat, idle: motion?.idleName || null } : null);
// --- The crew (the owner, 2026-12-20: "if I want to be a passenger or shoot", "be a passenger and film while two
// agents are driving and gunning"): the agent at the wheel (autopilot.js) with him in the next seat, the agent on the
// vehicle's gun, or both; he takes either back. The agent drives only with him aboard: its body stays put and the room
// moves round it, so without him the room would carry him off with it.
const DOWN = new THREE.Vector3(0, -1, 0);
let driveStep = null, driveStepFor = null;
const autopilot = new Autopilot({
  at: () => {
    if (!vehicle.shown || !stageSet.world) return null;
    const w = stageSet.world, s = vehicle.seatAt(0);
    const p = w.worldToLocal(vehicle.g.getWorldPosition(new THREE.Vector3()));
    // Its place on the ground (its origin may sit a metre up: from there the way's tests looked over a rock).
    const gy = autopilot.h.ground(p.clone().setY(p.y + 1)); if (gy != null) p.y = gy;
    const f = s.fwd.clone().transformDirection(new THREE.Matrix4().copy(w.matrixWorld).invert()).setY(0).normalize();
    return { p, fwd: f };
  },
  speed: () => vehicle.sim?.speed || 0,
  mode: () => vehicle.mode,
  get step() {
    if (driveStepFor !== vehicle.g || !driveStep) {
      const [wd, h] = vehicle.c.size;
      driveStep = stageSet.driveStepper({ half: wd / 2 + 0.35, clear: 0.4, top: h, slope: 0.47, water: (p, y) => waterTop(p, y), isWater: (o) => watery(o) });
      driveStepFor = vehicle.g;
    }
    return driveStep;
  },
  ground: (p) => {
    const w = stageSet.world; if (!w) return null;
    const h = stageSet.cast(w.localToWorld(p.clone().setY(p.y + 3)), DOWN, 40);
    return h && h.normal.y > 0.6 && !watery(h.object) ? w.worldToLocal(h.point.clone()).y : null;
  },
  // What stands in its way ahead (a wall, a rock's side, a tree), from its nose, at its belly and its chest: the
  // nearest, or null. Ground and slopes it can climb are not in its way.
  ahead: (p, dir, far) => {
    const w = stageSet.world; if (!w || !vehicle.g) return null;
    const [wd, , len] = vehicle.c.size, side = new THREE.Vector3(-dir.z, 0, dir.x);
    let best = null;
    for (const lat of [-wd / 2, 0, wd / 2]) for (const y of [0.55, 1.1]) {
      const o = w.localToWorld(p.clone().addScaledVector(dir, len / 2).addScaledVector(side, lat).setY(p.y + y));
      const d = dir.clone().transformDirection(w.matrixWorld).normalize();
      const h = stageSet.cast(o, d, far);
      if (h && h.normal.y < 0.6 && !(h.object && under(h.object, vehicle.g)) && h.distance < (best ?? Infinity)) { best = h.distance; aheadName = h.name || h.object?.name || '?'; }
    }
    return best;
  },
  note: (t) => vrNote('autopilot', t),
  aheadName: () => aheadName,
});
let aheadName = '';
window.__autopilot = () => autopilot.snapshot();
window.__Raycaster = THREE.Raycaster;   // tests: inside-a-mesh checks (both faces)
// Tests: the vehicle's step test along a line (room frame): each step's ground height or null.
window.__driveSteps = (x, z, dx, dz, n) => { const out = []; let at = { x, y: autopilot.h.ground(new THREE.Vector3(x, 5, z)) ?? 0, z }; for (let i = 0; i < n; i++) { const y = autopilot.h.step(at, dx, dz); out.push(y == null ? null : +y.toFixed(2)); if (y == null) break; at = { x: at.x + dx, y, z: at.z + dz }; } return out; };
window.__agentSeatGap = () => { if (!riding || !vrm) return null; const s = vehicle.seatAt(riding.seat), e = vehicle.g?.matrixWorld.elements, up = e ? new THREE.Vector3(e[4], e[5], e[6]).normalize() : new THREE.Vector3(0, 1, 0); return s ? +s.pos.clone().addScaledVector(up, -0.45).distanceTo(vrm.scene.position).toFixed(3) : null; };
// Tests: send it to a room point (x, z; on the ground there).
window.__autopilotGo = (x, z) => { const p = new THREE.Vector3(x, 0, z); p.y = autopilot.h.ground(p.clone().setY(30)) ?? 0; autopilot.goTo(p, `${x}, ${z}`); return p.toArray(); };
window.__crew = () => ({ pilot: vehicle.pilot, seat: vehicle.ownerSeat, role: vehicle.shown ? vehicle.role(vehicle.ownerSeat) : null, agentSeat: riding?.seat ?? null, agentGun: agentOnGun(), auto: autopilot.snapshot() });
// The agent takes the wheel (to: a room point, or null to drive about), or gives it back (on false).
function agentDrive(on, to = null, say = '') {
  if (!on) {
    if (vehicle.pilot !== 'agent') return { ok: true, pilot: vehicle.pilot };
    autopilot.stop('he took the wheel'); vehicle.pilot = 'owner'; vehicle.auto = null;
    if (riding && vehicle.ownerSeat !== 0) { const mine = vehicle.ownerSeat; vehicle.setSeat(0); riding.seat = mine; riding.sat = false; }
    else vehicle.setSeat(0);
    vrNote('vehicle', 'he has the wheel again');
    return { ok: true, pilot: 'owner' };
  }
  if (!vehicle.shown) return { ok: false, why: 'no vehicle out' };
  if (!vehicle.driving) return { ok: false, why: 'he is not in it: you drive only with him aboard' };
  if (vehicle.c.seats.length < 2) return { ok: false, why: 'it has one seat' };
  if (!riding) { const r = rideAlong(true); if (!r.ok) return r; }
  for (const u of liveGuns()) if (u.man?.kind === 'fps' && vehicle.pilot === 'owner') { /* his gun stays his */ }
  // He goes to the front passenger's seat (the first after the wheel), the one the agent leaves for the wheel; a back
  // seat only when that one is someone else's (the owner, 2026-12-24: "the passenger seat should be where you go
  // first ... so that when I have my agent drive I can be in the passenger seat instead of in the back"). From a back
  // seat too: the front one is free once the agent has the wheel.
  const n = vehicle.c.seats.length, seatsAfter = [...Array(n).keys()].slice(1);
  const front = seatsAfter.find((i) => vehicle.role(i) === 'passenger') ?? seatsAfter[0] ?? null;
  if (vehicle.ownerSeat === 0 || (front != null && vehicle.ownerSeat !== front && (riding.seat === front || riding.seat === 0))) {
    const free = front;
    if (free != null) vehicle.setSeat(free);
  }
  riding.seat = 0; riding.sat = false;
  vehicle.pilot = 'agent'; vehicle.auto = (dt) => autopilot.update(dt);
  if (vehicle.hold) vehicle.setHold(false);
  if (to) autopilot.goTo(to, say); else autopilot.roam();
  vrNote('vehicle', `the agent drives${say ? `: ${say}` : ' about the room'}`);
  return { ok: true, pilot: 'agent', to: say || 'about the room' };
}
// He moves to the next seat that is not the driver's (the owner, 2026-12-22: "make sure theres a way to switch to
// the next non driver seat in vehicles"): past the agent's. Leaving the wheel with nobody else on it, it stands on its
// brakes; leaving a gun he manned, it is free.
function ownerNextSeat() {
  if (!vehicle.driving) return { ok: false, why: 'you are not in a vehicle' };
  const taken = riding && riding.seat != null ? [riding.seat] : [];
  const i = vehicle.nextSeat(taken);
  if (i == null) return { ok: false, why: 'no other free seat' };
  for (const u of liveGuns()) if (u.man?.kind === 'fps') turrets.leave(u);
  if (vehicle.ownerSeat === 0 && vehicle.pilot === 'owner') { vehicle.pilot = 'none'; vehicle.setHold(true); }
  vehicle.setSeat(i);
  vrNote('vehicle', `he moved to seat ${i + 1} (${vehicle.role(i)})`);
  return { ok: true, seat: i, role: vehicle.role(i) };
}
// He takes the empty wheel (from a passenger's seat, nobody driving).
function ownerTakeWheel() {
  if (!vehicle.driving || vehicle.pilot === 'agent' || vehicle.ownerSeat === 0) return { ok: false, why: vehicle.pilot === 'agent' ? 'the agent has the wheel: L takes it back' : 'you have the wheel' };
  if (riding && riding.seat === 0) return { ok: false, why: 'the agent sits there' };
  for (const u of liveGuns()) if (u.man?.kind === 'fps') turrets.leave(u);
  vehicle.setSeat(0); vehicle.pilot = 'owner'; vehicle.setHold(false);
  vrNote('vehicle', 'he took the empty wheel');
  return { ok: true, seat: 0 };
}
window.__nextSeat = () => ownerNextSeat();
// Tests: where his eye is and each seat, in the room's frame, and what E would board.
window.__boardView = () => {
  const w = stageSet.world; if (!w || !vehicle.g) return null;
  const L = (p) => { const q = w.worldToLocal(p.clone()); return [+q.x.toFixed(2), +q.z.toFixed(2)]; };
  const eye = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld);
  return { eye: L(eye), seats: vehicle.c.seats.map((_, i) => L(vehicle.seatAt(i).pos)), raw: vehicle.c.seats, riding: riding ? riding.seat : null };
};
window.__takeWheel = () => ownerTakeWheel();
// The agent on the vehicle's main gun (on), or off it.
function agentGun(on) {
  const u = liveGuns()[0];
  if (!u) return { ok: false, why: 'this vehicle has no gun' };
  if (!on) { if (u.man?.kind === 'agent') turrets.leave(u); return { ok: true, gun: u.man?.kind || null }; }
  if (!riding) { const r = rideAlong(true); if (!r.ok) return r; }
  if (u.man && u.man.kind !== 'agent') turrets.leave(u);
  u.man = { kind: 'agent', fire: new Set(), hands: new Set() };
  vrNote('vehicle', `the agent mans the ${u.label} gun`);
  return { ok: true, gun: 'agent' };
}
const agentOnGun = () => liveGuns().some((u) => u.man?.kind === 'agent');
window.__agentGun = (on = true) => agentGun(on);
// Where he is looking, on the room (a point to drive to): null when he looks at the sky.
function lookPoint() {
  const c = headCam() || camera, o = c.getWorldPosition(new THREE.Vector3()), d = c.getWorldDirection(new THREE.Vector3());
  const h = stageSet.world ? stageSet.cast(o, d, 400) : null;
  return h ? stageSet.world.worldToLocal(h.point.clone()) : null;
}
// The agent's "drive to the lake" (findThing's names), "here"/"where he looks", or about the room.
function driveTarget(to) {
  const t = String(to || '').trim().toLowerCase();
  if (!t || /^(around|about|anywhere|roam|wander|explore)/.test(t)) return { p: null, say: 'about the room' };
  if (/^(here|there|where (he|i|you) (look|point)s?|that way)/.test(t)) { const p = lookPoint(); return p ? { p, say: 'where he looks' } : { error: 'he is not looking at the ground' }; }
  const th = findThing(to);
  if (!th) return { error: `no ${JSON.stringify(to)} in this room` };
  const box = new THREE.Box3().setFromObject(th.obj), mid = box.getCenter(new THREE.Vector3());
  return { p: stageSet.world.worldToLocal(mid.setY(box.min.y)), say: th.label || th.name };
}
// The agent's vehicle tool (POST /agent/v1/vehicle): status, drive (to), stop, wheel (give it back), gun, gun_off.
function agentVehicle(e) {
  const answer = (b) => pointAnswer(e.ask, b);
  const status = () => ({ vehicle: vehicle.shown ? vehicle.c.title : null, he_is_in: !!vehicle.driving, pilot: vehicle.shown ? vehicle.pilot : null, agent_aboard: !!riding,
    gun: liveGuns()[0] ? (liveGuns()[0].man?.kind === 'agent' ? 'you' : liveGuns()[0].man ? 'him' : 'free') : 'none', mode: vehicle.shown ? vehicle.mode : null, lights: vehicle.lights(), siren: !!vehicle.sirenOn, hatches: vehicle.hatches(), implements: vehicle.implementsList(), drive: driveStatus(), autopilot: autopilot.snapshot() });
  const a = String(e.action || 'status');
  if (a === 'status') return answer({ ...status() });
  if (a === 'drive') {
    const t = driveTarget(e.to);
    if (t.error) return answer({ error: t.error, ...status() });
    const r = agentDrive(true, t.p, t.say);
    return answer(r.ok ? { ...r, ...status() } : { error: r.why, ...status() });
  }
  if (a === 'stop') { if (vehicle.pilot === 'agent') autopilot.stop('asked to stop'); return answer({ ok: true, ...status() }); }
  if (a === 'wheel') { const r = agentDrive(false); return answer({ ...r, ...status() }); }
  // Its siren and lights (#3910 10592), by the agent: a police car's bar and siren, its headlights.
  if (a === 'siren_on' || a === 'siren_off' || a === 'lights_on' || a === 'lights_off') {
    if (!vehicle.shown) return answer({ ok: false, error: 'no vehicle is out' });
    const siren = a.startsWith('siren'), on = a.endsWith('_on');
    if (siren && !vehicle.hasLight('siren') && !vehAudio.hasSiren()) return answer({ ok: false, error: 'it has no siren' });
    if (!siren && !vehicle.hasLight('lights')) return answer({ ok: false, error: 'it has no lights to turn on' });
    if (siren) vehicle.setSiren(on); else vehicle.setLights(on);
    return answer({ ok: true, [siren ? 'siren' : 'lights']: on, ...status() });
  }
  if (a === 'hatch_open' || a === 'hatch_close') {
    const hs = vehicle.hatches(), id = String(e.hatch || '').trim() || (hs.length === 1 ? hs[0].id : '');
    if (!vehicle.shown) return answer({ ok: false, error: 'no vehicle is out' });
    const r = vehicle.hatch(id, a === 'hatch_open');
    return r == null ? answer({ ok: false, error: `no hatch "${id}" on it`, hatches: hs }) : answer({ ok: true, hatch: id, open: r, ...status() });
  }
  if (a === 'implement_raise' || a === 'implement_lower') {
    if (!vehicle.shown) return answer({ ok: false, error: 'no vehicle is out' });
    const r = vehicle.implement(String(e.implement || '').trim(), a === 'implement_raise' ? 'raise' : 'lower');
    return r == null ? answer({ ok: false, error: `no implement "${e.implement || ''}" on it`, implements: vehicle.implementsList() }) : answer({ ok: true, ...r, ...status() });
  }
  if (a === 'gun' || a === 'gun_off') { const r = agentGun(a === 'gun'); return answer(r.ok ? { ...r, ...status() } : { error: r.why, ...status() }); }
  return answer({ error: `no action ${a}: status, drive, stop, wheel, gun, gun_off` });
}
window.__agentVehicle = (action, to) => {
  const out = { action, to };
  return new Promise((res) => { const ask = Math.random().toString(16).slice(2); pendingVehicle.set(ask, res); agentVehicle({ action, to, ask }); });
};
const pendingVehicle = new Map();
function vehicleMode(m) {
  const r = m ? vehicle.setMode(m) : { ok: !!vehicle.nextMode() };
  if (r.ok) watchNotice('alert', `${VEHICLE_MODES[vehicle.mode]} mode`); else watchNotice('alert', r.why ? `${r.why[0].toUpperCase()}${r.why.slice(1)}` : 'No other mode here');
  return r;
}
// His store vehicles (items of kind "vehicle" with the store's figures): each one he can bring out and drive.
const storeVehicles = () => (state?.props || []).filter((p) => p.item?.kind === 'vehicle');
// One brought out: its model loaded (once, kept), its spec from its figures, put in front of him.
async function spawnStoreVehicle(name, ahead = 4.5) {
  const p = (state?.props || []).find((x) => x.name === name);
  if (!p) return false;
  try {
    let item = p.item;
    // Its figures, when its item came without them: from the store's item list, through the server.
    if (!item.vehicle && !item.components?.vehicle && item.def) {
      const r = await fetch(`/api/item-vehicle/${encodeURIComponent(item.def)}`).then((x) => x.json()).catch(() => ({}));
      if (r.vehicle) item = { ...item, vehicle: r.vehicle };
      vehicle.storeFig = r.vehicle || null;
    }
    const m = await loadModel(p.name, p.rev), model = m.root.clone(true);
    const built = buildStore(item, model, propLabel(p), m.animations);
    if (!built) { report('vehicle', `${name}: no vehicle figures from the store`); return false; }
    // Its own guns (the store's mounts: the Opel Blitz's Flak 38), on their nodes of its model: put on as it comes out.
    const fig = item.vehicle || item.components?.vehicle || vehicle.storeFig;
    storeMounts = { model, p, mounts: (fig?.mounts || []).filter((mt) => mt?.turret && mt?.weapon) };
    // Its textures and shaders made before it is shown (the owner, 2026-12-25: the page froze 1.5 s the frame a
    // tractor unit came out, in VR).
    await warmUp(built.g || model);
    return vehicle.spawn(name, ahead, built);
  } catch (e) { report('vehicle', `${name}: ${e.message}`); return false; }
}
// The vehicle's own guns while it is out (a store vehicle's mounts, the saucer's plasma gun); gone with it.
let vehicleGuns = [], gunsFor = null, storeMounts = null;
function dropVehicleGuns() { for (const u of vehicleGuns) turrets.remove(u); vehicleGuns = []; }
function liveGuns() {
  if (gunsFor === (vehicle.shown ? vehicle.g : null)) return vehicleGuns;
  dropVehicleGuns(); gunsFor = vehicle.shown ? vehicle.g : null;
  if (!gunsFor) return vehicleGuns;
  const sm = storeMounts && isUnder(storeMounts.model, gunsFor) ? storeMounts : null;
  const list = sm ? sm.mounts.map((mt) => ({ mt, p: sm.p, root: sm.model.getObjectByName(mt.turret.nodes?.root || '') || sm.model }))
    : vehicle.cls === 'craft' ? [{ mt: CRAFT_GUN, p: { name: 'craft', item: {} }, root: gunsFor.getObjectByName(CRAFT_GUN.turret.nodes.root) }].filter((x) => x.root) : [];
  for (const { mt, p, root } of list) {
    const u = turrets.attach({ name: p.name, rev: p.rev, item: { ...p.item, kind: 'turret', turret: mt.turret, weapon: mt.weapon } }, root);
    u.label = String(mt.id || 'main').replace(/[-_]/g, ' ');
    vehicleGuns.push(u);
  }
  return vehicleGuns;
}
const isUnder = (o, top) => { for (let x = o; x; x = x.parent) if (x === top) return true; return false; };

// --- Enemy vehicles (the owner, 2026-12-24: "have the agent spawn a few enemies in a technical so we can drive around
// shooting at each other ... same with any vehicle"): one of his store vehicles out in the room with an enemy crew.
// Its driver keeps it moving at fighting range round him (the agent's own autopilot: its way, its stops, backing off
// when stuck), its gunner works its own gun (the store mount: its rate, ammo, heat), and riders fire from their
// seats. His rounds and the agent's strike it as they would strike his own (armour by face, hp, smoke, fire, wreck)
// and strike its crew where they sit. Wrecked, or its driver down, it stops; the crew left alive get out and fight on.
const FOE_CREW = { driver: ['greywatch-rifleman', 'greywatch-pointman', 'soldier'], passenger: ['greywatch-rifleman', 'greywatch-pointman', 'soldier'], gunner: ['soldier', 'greywatch-pointman', 'greywatch-rifleman'] };
const foeSpace = () => (renderer.xr.isPresenting && vr?.pivot) || scene;
function foeCrewDef(role) {
  for (const id of FOE_CREW[role] || FOE_CREW.passenger) if (npcs.defs.has(id)) return id;
  // Else any enemy of his that shoots, else any at all (never a pack's monster: those are for target practice).
  const all = [...npcs.defs.values()].filter((d) => !d.pack?.id && !d.flies && d.kind !== 'friend');
  return (all.find((d) => d.attack?.kind === 'ranged') || all[0])?.id || null;
}
// The clip a rider has in its seat, from its def's: seated ones first (the store's seated_aim, seated_fire).
const hasClip = (n, c) => !!(n.def.clips?.[c] && n.clips.get(n.def.clips[c]));
function foeStation(n, role) {
  if (role === 'gunner') return { clip: ['aim', 'idle'].find((c) => hasClip(n, c)) || 'idle', fire: null, up_m: 0 };
  const seated = hasClip(n, 'seated_aim');
  return { clip: seated ? 'seated_aim' : 'idle', fire: role === 'driver' ? null : ['seated_fire', 'fire', 'attack'].find((c) => hasClip(n, c)) || null, up_m: seated ? 0 : 0.45 };
}
// An enemy helicopter's pilot (the owner, 2026-12-25: "all vehicles including choppers should run/fight/versus"): up
// off the ground to about 25 m over it (and 18 m over him), runs round him at 40-75 m and comes round to face him
// near each point so its chin gun bears, by the same controls he has (stick, pedals, collective). The autopilot's
// shape (state, goTo, h.at, update), so the enemy vehicle's tick sends it on as it does a truck.
function heliPilot(v) {
  const w0 = () => stageSet.world;
  const pi = {
    state: 'idle', goal: null, t: 0,
    h: { at: () => {
      const w = w0(); if (!v.shown || !w) return null;
      const p = w.worldToLocal(v.g.getWorldPosition(new THREE.Vector3())), sp = v.seatAt(0);
      return { p, fwd: sp.fwd.clone().transformDirection(new THREE.Matrix4().copy(w.matrixWorld).invert()).setY(0).normalize() };
    }, ground: (q) => { const w = w0(); if (!w) return null; const h = stageSet.cast(w.localToWorld(q.clone().setY(q.y + 200)), DOWN, 600); return h ? w.worldToLocal(h.point.clone()).y : null; } },
    goTo(goal) { pi.goal = goal.clone(); pi.state = 'going'; pi.t = 0; },
    update(dt) {
      const out = { go: 0, steer: 0, rise: 0 }, at = pi.h.at(), w = w0();
      if (!at || !w) return out;
      pi.t += dt;
      const me = w.worldToLocal(npcHead()), gy = pi.h.ground(at.p) ?? me.y - 1.6;
      const wantY = Math.max(gy + 25, me.y + 18), above = at.p.y - gy;
      out.rise = THREE.MathUtils.clamp((wantY - at.p.y) / 6, -1, 1);
      if (above < 6) { out.rise = 1; return out; }   // off the ground first, straight up
      // Gone too far from him (over 110 m; at its speed it ran on 50 m more before it came round): back toward him.
      const fromMe = at.p.clone().sub(me).setY(0).length();
      const tgt = fromMe > 110 ? me : pi.goal || me, d = tgt.clone().sub(at.p).setY(0), dist = d.length();
      const near = (dist < 18 || !pi.goal) && fromMe <= 110;
      // Near its point: nose round to him (its gun), slow; else to the point, faster the further.
      const aim = near ? me.clone().sub(at.p).setY(0) : d;
      const right = new THREE.Vector3(-at.fwd.z, 0, at.fwd.x), ang = Math.atan2(aim.dot(right), aim.dot(at.fwd));
      out.steer = THREE.MathUtils.clamp(ang / 0.6, -1, 1);
      // Its speed held to what it can turn in (a gunship's run, 8-28 m/s, slower in a turn): at full stick it went to
      // 53 m/s, its turns a quarter of a kilometre wide, and it ended a kilometre off, out of its gun's reach.
      const v0 = v.sim?.v ? Math.hypot(v.sim.v.x, v.sim.v.z) : 0;
      const want = near ? 0 : THREE.MathUtils.clamp(dist * 0.35, 8, 28) * (Math.abs(ang) > 0.8 ? 0.4 : 1);
      out.go = THREE.MathUtils.clamp((want - v0) / 8, -0.6, 0.85);
      if (near && pi.goal && (pi.state === 'going')) { pi.state = 'arrived'; }
      if (pi.t > 25) pi.state = 'arrived';   // never stuck on one point
      return out;
    },
  };
  return pi;
}
function foePilot(v) {
  let step = null, stepFor = null;
  const ap = new Autopilot({
    at: () => {
      if (!v.shown || !stageSet.world) return null;
      const w = stageSet.world, sp = v.seatAt(0), p = w.worldToLocal(v.g.getWorldPosition(new THREE.Vector3()));
      const gy = ap.h.ground(p.clone().setY(p.y + 1)); if (gy != null) p.y = gy;
      return { p, fwd: sp.fwd.clone().transformDirection(new THREE.Matrix4().copy(w.matrixWorld).invert()).setY(0).normalize() };
    },
    speed: () => v.sim?.speed || 0,
    mode: () => v.mode,
    get step() {
      if (stepFor !== v.g || !step) { const [wd, h] = v.c.size; step = stageSet.driveStepper({ half: wd / 2 + 0.35, clear: 0.4, top: h, slope: 0.47, water: (q, y) => waterTop(q, y), isWater: (o) => watery(o) }); stepFor = v.g; }
      return step;
    },
    ground: (q) => { const w = stageSet.world; if (!w) return null; const h = stageSet.cast(w.localToWorld(q.clone().setY(q.y + 3)), DOWN, 40); return h && h.normal.y > 0.6 && !watery(h.object) ? w.worldToLocal(h.point.clone()).y : null; },
    ahead: (q, dir, far) => {
      const w = stageSet.world; if (!w || !v.g) return null;
      const [wd, , len] = v.c.size, side = new THREE.Vector3(-dir.z, 0, dir.x); let best = null;
      for (const lat of [-wd / 2, 0, wd / 2]) for (const y of [0.55, 1.1]) {
        const o = w.localToWorld(q.clone().addScaledVector(dir, len / 2).addScaledVector(side, lat).setY(q.y + y)), d = dir.clone().transformDirection(w.matrixWorld).normalize();
        const h = stageSet.cast(o, d, far);
        if (h && h.normal.y < 0.6 && !(h.object && under(h.object, v.g)) && h.distance < (best ?? Infinity)) best = h.distance;
      }
      return best;
    },
    note: (t) => vrNote('foe', t),
    aheadName: () => '',
  });
  return ap;
}
// Where it can go in, from `near` (world) out `dist` m: the ground there flat under its four corners.
function foeSpot(near, dist, size) {
  const [w, , d] = size || [2, 2, 5];
  // Is c (ground near it) a place this vehicle stands and drives off from, facing look?
  const fits = (c, look) => {
    const gy = groundHit(c.clone().setY(c.y + 6), c.y + 2, true, 20)?.point.y;   // (feet: the highest ground it takes)
    if (gy == null) return null;
    const side = new THREE.Vector3(-look.z, 0, look.x);
    for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 1.4], [0, -1.4]]) {
      const q = c.clone().addScaledVector(side, x * w * 0.5).addScaledVector(look, z * d * 0.5), qy = groundHit(q.clone().setY(gy + 3), gy + 0.6, true, 6)?.point.y;
      if (qy == null || Math.abs(qy - gy) > 0.4) return null;
    }
    // Nothing standing there (a wall, a car) at its middle's height.
    if (stageSet.cast(c.clone().setY(gy + 1.2), look, d * 0.5)) return null;
    // And a way out of it: 15 m ahead its wheels can take (the room's vehicle step test: its width clear, no
    // ledge, no slope past its climb, no deep water). Never put in a yard it cannot leave.
    if (stageSet.world && stageSet.driveStepper) {
      const W = stageSet.world, step = stageSet.driveStepper({ half: w / 2 + 0.35, clear: 0.4, top: size?.[1] || 2, slope: 0.47, water: (q, y) => waterTop(q, y), isWater: (o) => watery(o) });
      const lp = W.worldToLocal(c.clone().setY(gy)), ld = look.clone().transformDirection(new THREE.Matrix4().copy(W.matrixWorld).invert()).setY(0).normalize();
      let at = { x: lp.x, y: lp.y, z: lp.z };
      for (let i = 0; i < 15; i++) { const y = step(at, ld.x, ld.z); if (y == null) return null; at = { x: at.x + ld.x, y, z: at.z + ld.z }; }
    }
    return { at: c.setY(gy), look };
  };
  // The map's own vehicle spawns first (BnB #3910 10484: attack_mode.vehicle_spawns, road-facing open ground), the
  // ones 25-120 m from him, nearest his distance first, each still checked; then a ring round him.
  const W = stageSet.world;
  if (W) {
    W.updateMatrixWorld(true);
    const q = new THREE.Quaternion(); W.getWorldQuaternion(q);
    const list = (stageSet.doc?.attack_mode?.vehicle_spawns || []).filter((v) => Array.isArray(v?.position) && (!v.max_size_m || (v.max_size_m[0] >= w && v.max_size_m[1] >= d)))
      .map((v) => { const at = W.localToWorld(new THREE.Vector3(...v.position)), f = +v.facing_deg; const look = Number.isFinite(f) ? new THREE.Vector3(Math.sin(f * Math.PI / 180), 0, Math.cos(f * Math.PI / 180)).applyQuaternion(q).setY(0).normalize() : near.clone().sub(at).setY(0).normalize(); return { at, look, far: at.distanceTo(near) }; })
      .filter((v) => v.far >= 25 && v.far <= 120 && !foes.some((f) => !f.out && f.v.g && f.v.g.getWorldPosition(new THREE.Vector3()).distanceTo(v.at) < 8))
      .sort((a, b) => Math.abs(a.far - dist) - Math.abs(b.far - dist));
    for (const v of list) { const r = fits(v.at, v.look); if (r) return r; }
  }
  for (const r of [dist, dist + 10, dist - 10, dist + 20]) for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2 + Math.random() * 0.3, c = near.clone().add(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r)).setY(near.y - 1.6);
    const out = fits(c, near.clone().sub(c).setY(0).normalize());
    if (out && Math.abs(out.at.y - (near.y - 1.6)) <= 4) return out;
  }
  return null;
}
async function spawnFoeRide(name, opts = {}) {
  const p = (state?.props || []).find((x) => x.name === name && x.item?.kind === 'vehicle');
  if (!p) return { ok: false, why: `no vehicle ${name}` };
  if (!stageSet.world) return { ok: false, why: 'no room' };
  let item = p.item;
  if (!item.vehicle && !item.components?.vehicle && item.def) {
    const r = await fetch(`/api/item-vehicle/${encodeURIComponent(item.def)}`).then((x) => x.json()).catch(() => ({}));
    if (r.vehicle) item = { ...item, vehicle: r.vehicle };
  }
  const fig = item.vehicle || item.components?.vehicle;
  const m = await loadModel(p.name, p.rev), model = m.root.clone(true);
  const built = buildStore(item, model, propLabel(p), m.animations);
  if (!built) return { ok: false, why: `${name}: no vehicle figures` };
  const air = built.c.phys?.modes?.[0] === 'heli';
  if (!air && built.c.phys?.modes?.[0] !== 'drive' && !built.c.phys?.modes?.includes('drive')) return { ok: false, why: `${name}: an enemy crew drives what drives on the ground or flies as a helicopter` };
  // Him up in the air (his helicopter): the ground under him is where it looks for room, not his height.
  const me = npcHead();
  if (vehicle.driving && (vehicle.sim?.heliH ?? 0) > 4) { const g = stageSet.cast(me.clone(), DOWN, 800); if (g) me.copy(g.point).y += 1.6; }
  const spot = opts.at ? { at: opts.at.clone(), look: me.clone().sub(opts.at).setY(0).normalize() } : foeSpot(me, opts.dist || 45, built.c.size);
  if (!spot) return { ok: false, why: 'no open ground for it near you' };
  const v = new Vehicle({
    space: () => foeSpace(), rig: () => vr?.rig || camera, head: () => null, free: () => false,
    walk: (at, step2) => step2,
    ground: (at, feet) => (stageSet.world ? groundHit(at, feet, true, 40)?.point.y ?? null : null),
    water: (at, y) => waterTop(at, y),
    cast: (from, dir, far, only) => { const c = stageSet.world ? stageSet.cast(from, dir, far, only) : null; if (c) c.water = watery(c.object); return c; }, touches: (box, m) => (stageSet.world ? stageSet.touches(box, m) : true),
    note: (t) => vrNote('foe', t),
    // His rounds always count on an enemy's: its crash damage as his own setting has it.
    damageOn: (kind) => (kind === 'crash' ? state?.vehicle_crash_damage !== false : true),
    damaged: (ev) => foeDamaged(f, ev),
  });
  // Its textures sent and its shaders built before it is in the room (his VR PC froze for seconds on the first frame
  // a new truck was drawn).
  await warmUp(built.g);
  v.placeBuilt(name, built, foeSpace(), spot.at, spot.look);
  // Its shaders again as it now is (its glass made see-through as it was placed), and its crew's bodies, before any
  // of them is drawn: built mid-fight they were seconds of freeze in VR.
  await warmUp(v.g);
  await npcs.warmUp([...new Set(['driver', 'gunner', 'passenger'].map((r) => foeCrewDef(r)).filter(Boolean))]);
  const f = { id: `foe-${++spawnFoeRide.n}`, name, title: propLabel(p), v, crew: [], guns: [], pilot: null, t: 0, goalT: 0, side: Math.random() < 0.5 ? 1 : -1, burst: 0, out: false, wreckT: 0, kills: 0 };
  f.air = air;
  f.pilot = air ? heliPilot(v) : foePilot(v);
  v.pilot = 'agent'; // No one at its wheel: its brake on (left rolling, it went on 150 m after its driver was shot).
  v.auto = (dt) => (f.out || !foeDriver(f) ? { go: 0, steer: 0, rise: 0, hand: true } : f.pilot.update(dt));
  // Its own guns, on their nodes (the store's mounts), each worked by its gunner.
  for (const mt of (fig?.mounts || []).filter((x) => x?.turret && x?.weapon)) {
    const root = model.getObjectByName(mt.turret.nodes?.root || '') || model;
    const u = turrets.attach({ name: p.name, rev: p.rev, item: { ...p.item, kind: 'turret', turret: mt.turret, weapon: mt.weapon } }, root);
    u.label = String(mt.id || 'main'); u.foe = f; u.mountId = mt.id;
    f.guns.push(u);
  }
  // The crew: one in each seat it has (opts.crew of them, the driver first, its gunners next), each from his
  // enemies that fit the seat.
  const seats = (fig?.seats || []).map((sd) => ({ sd, node: model.getObjectByName(sd.node || '') })).filter((x) => x.node);
  const drv = (r) => r === 'driver' || r === 'pilot';
  const order = [...seats.filter((x) => drv(x.sd.role)), ...seats.filter((x) => x.sd.role === 'gunner'), ...seats.filter((x) => !drv(x.sd.role) && x.sd.role !== 'gunner')];
  const want = Math.max(1, Math.min(order.length, opts.crew || order.length));
  const w = stageSet.world || npcHome; w.updateMatrixWorld(true);
  for (const { sd, node } of order.slice(0, want)) {
    const role = drv(sd.role) ? 'driver' : sd.role === 'gunner' ? 'gunner' : 'passenger', id = foeCrewDef(role);
    if (!id) continue;
    const at = w.worldToLocal(node.getWorldPosition(new THREE.Vector3()));
    const n = await npcs.spawn(id, at, 0).catch(() => null);
    if (!n) continue;
    const st = foeStation(n, role), gun = role === 'gunner' ? f.guns.find((u) => !sd.mount || u.mountId === sd.mount) || f.guns[0] : null;
    n.ride = { seat: node, g: v.g, half: (v.c.size?.[0] || 2) / 2, sit: role !== 'gunner' && !/stand/.test(sd.pose || ''), role, clip: st.clip, fire: st.fire, up_m: st.up_m, vel: () => v.sim?.v?.clone() || new THREE.Vector3(), face: gun ? () => new THREE.Vector3(0, 0, 1).transformDirection((gun.pitchN || gun.root).matrixWorld).setY(0).normalize() : null };
    // A helicopter's crew sit behind its armoured glass: rifle rounds (scale under 2.5) do not reach them; its wreck does.
    if (air) n.ride.armour = 2.5;
    n.foe = f; n.seatNode = node; n.rideRole = role;
    f.crew.push(n);
    if (gun) foeMan(f, gun, n);
  }
  foes.push(f);
  vrNote('foe', `${f.title} with ${f.crew.length} enemies (${f.crew.map((n) => `${n.def.id} ${n.ride?.role}`).join(', ')}), ${Math.round(spot.at.distanceTo(me))} m out`);
  fightNote?.('spawn', { by: 'npc', npc: `${name} crew` });
  return { ok: true, id: f.id, crew: f.crew.length, guns: f.guns.length, at: spot.at.toArray().map((x) => +x.toFixed(1)) };
}
spawnFoeRide.n = 0;
const foeDriver = (f) => f.crew.find((n) => n.ride?.role === 'driver' && !n.dead);
// Its gunner on its gun: it aims at him (at his vehicle when he drives), leading nothing, a little off as a gunner on a
// moving bed is; bursts of about a second and a half while it sees him and he is in the gun's reach.
function foeMan(f, u, n) {
  // Its aim wanders round him (a gun on a moving bed: about a round in four finds him at fighting range), its drift
  // slow, each round's scatter on top.
  const off = new THREE.Vector3();
  u.man = { kind: 'foe', npc: n, fire: new Set(), aim: () => {
    const t = foeTarget(), r = THREE.MathUtils.clamp(t.distanceTo(u.root.getWorldPosition(new THREE.Vector3())) / 12, 1.2, 4);
    off.lerp(new THREE.Vector3((Math.random() - 0.5) * 2 * r, (Math.random() - 0.5) * r, (Math.random() - 0.5) * 2 * r), 0.15);
    return t.add(off).add(new THREE.Vector3((Math.random() - 0.5) * r, (Math.random() - 0.5) * r * 0.5, (Math.random() - 0.5) * r));
  } };
}
// What it shoots at: him (his chest), or his vehicle's middle while he drives it.
function foeTarget() {
  if (vehicle.driving && vehicle.g) return vehicle.g.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, (vehicle.c.size?.[1] || 1.6) * 0.5, 0));
  return npcHead().add(new THREE.Vector3(0, -0.4, 0));
}
// An enemy gunner's round: on his vehicle (its armour, then him by its crew exposure), on him, else on the room.
// An enemy gunner's shell going off: him (or his vehicle while he drives) within its blast is hurt, more the nearer.
function foeBlast(u, at, rad, w) {
  const n = u.man?.npc; if (!n || n.dead) return;
  const me = vehicle.driving && vehicle.g && !vehicle.wrecked ? foeTarget() : npcHead().add(new THREE.Vector3(0, -0.4, 0));
  const d = me.distanceTo(at), reach = Math.max(rad, 1.5) + (vehicle.driving ? (vehicle.c.size?.[2] || 4) / 2 : 0);
  if (d > reach) return;
  // (A cannon's shells land many a second: he takes one blast's worth each 0.4 s at most, or a pass of its gun ended
  // him in ten seconds, no fight at all.)
  const now = performance.now(); if (now - (u.blastAt || 0) < 400) return; u.blastAt = now;
  const dmg = THREE.MathUtils.clamp((+w.damage?.base || 30) / 30, 0.6, 2.5) * (1 - (d / reach) * 0.7);
  u.foe.hits = (u.foe.hits || 0) + 1; npcs.hurt(dmg, n);
}
function foeRound(u, from, dir, far, w) {
  // A heavy gun's round is far less than its whole damage to him: a fight he can drive through for a minute or so.
  const n = u.man?.npc, dmg = THREE.MathUtils.clamp((+w.damage?.base || 30) / 30, 0.6, 2.5);
  u.foe && (u.foe.shots = (u.foe.shots || 0) + 1);
  if (!n || n.dead) return;
  // A helicopter's cannon from above: one strike on him each half second at most (its every round struck: a
  // technical under a Hind lasted twenty seconds, no fight at all).
  if (u.foe?.air) { const now = performance.now(); if (now - (u.hitAt || 0) < 500) return; u.hitAt = now; }
  const d = dir.clone().normalize();
  if (vehicle.driving && vehicle.g && !vehicle.wrecked) {
    vehRay.set(from, d); vehRay.far = far; const out = [];
    vehicle.g.traverse((m) => { if (m.isMesh && !m.userData?.dry) THREE.Mesh.prototype.raycast.call(m, vehRay, out); });
    if (out.length) { u.foe.hits = (u.foe.hits || 0) + 1; npcs.hurt(dmg, n); return; }
    return;
  }
  const me = npcHead().add(new THREE.Vector3(0, -0.4, 0)), t = me.clone().sub(from).dot(d);
  if (t < 0 || t > far) return;
  if (from.clone().addScaledVector(d, t).distanceTo(me) < 0.45) { u.foe.hits = (u.foe.hits || 0) + 1; npcs.hurt(dmg, n); }
}
// A round of his or the agent's at the enemies' vehicles: the nearest it strikes takes it (its armour by face); the
// distance to where it struck, or null.
function foeShot(wd, at, dir, far, scale = 1) {
  let best = null;
  const d = dir.clone().normalize();
  for (const f of foes) {
    if (!f.v.shown || f.v.wrecked) continue;
    vehRay.set(at, d); vehRay.far = best?.dist ?? far; const out = [];
    f.v.g.updateMatrixWorld(true);
    f.v.g.traverse((m) => { if (m.isMesh && !m.userData?.dry && m.visible) THREE.Mesh.prototype.raycast.call(m, vehRay, out); });
    if (!out.length) continue;
    out.sort((a, b) => a.distance - b.distance);
    if (!best || out[0].distance < best.dist) best = { f, dist: out[0].distance, h: out[0] };
  }
  if (!best) return null;
  const D = wd?.w?.damage || {}, pel = Math.max(1, +D.pellets || 1);
  best.f.v.hit((+D.base || 30) * scale / pel, { dir: d.clone(), pen: +D.penetration?.armor || 0.3, type: D.type || 'ballistic' });
  best.f.hitsTaken = (best.f.hitsTaken || 0) + 1;
  try { if (wd) wfx.impact(wd, { point: best.h.point, face: best.h.face, object: best.h.object, normal: best.h.face?.normal?.clone().transformDirection(best.h.object.matrixWorld) }, d); } catch { /* no spark then */ }
  return best.dist;
}
function foeDamaged(f, ev) {
  if (ev.stage !== 'wrecked') return;
  const at = f.v.g?.getWorldPosition(new THREE.Vector3()); if (at) wfx.burst(at.setY(at.y + 1), Math.max(2, (f.v.c.size?.[2] || 4) * 0.55));
  vrNote('foe', `${f.title} wrecked`);
  watchNotice('alert', `Enemy ${f.title} wrecked`);
  foeBail(f, 'wrecked');
}
// Out of it: each one alive steps down beside it and fights on foot.
function foeBail(f, why) {
  if (f.out) return;
  f.out = true;
  for (const u of f.guns) u.man = null;
  // A helicopter downed in the air: no one steps out of it there; its crew go down with it.
  if (f.air && (f.v.sim?.heliH ?? 0) > 3) {
    for (const n of f.crew) if (!n.dead) npcs.damage(n, 'crash', 1e9, new THREE.Vector3(0, -1, 0));
    // (Their bodies go with it: dropped from its seats in the air they fell through the room.)
    for (const n of f.crew) { n.ride = null; const i = npcs.live.indexOf(n); if (i >= 0) { n.mixer?.stopAllAction(); n.holder.removeFromParent(); npcs.live.splice(i, 1); } }
    vrNote('foe', `${f.title}: down in the air (${why}), its crew with it`);
    return;
  }
  const w = stageSet.world || npcHome; w.updateMatrixWorld(true);
  f.v.g?.updateMatrixWorld(true);
  // Each to a side (out of its door), on ground it can stand on, with nothing over it: the nearest such place of a
  // few round the vehicle (by a wall, the far side).
  const [vw, , vl] = f.v.c.size || [2, 2, 5];
  f.crew.forEach((n, i) => {
    if (n.dead || !n.ride) return;
    let to = null;
    for (const [sx, sz] of [[i % 2 ? 1 : -1, (i - 1) * 0.25], [i % 2 ? -1 : 1, (i - 1) * 0.25], [0, 1], [0, -1], [i % 2 ? 1 : -1, 0.8], [i % 2 ? 1 : -1, -0.8]]) {
      for (const out of [1.2, 2.2, 3.5]) {
        const atW = f.v.g.localToWorld(new THREE.Vector3(sx * (vw / 2 + out), 0, sz * (vl / 2 + (sx ? 0 : out))));
        const g = groundHit(atW.clone().setY(atW.y + 3), atW.y + 1, true, 10);
        if (!g) continue;
        const p = g.point;
        if (stageSet.cast(p.clone().setY(p.y + 0.1), new THREE.Vector3(0, 1, 0), 1.9)) continue;
        to = p; break;
      }
      if (to) break;
    }
    n.ride = null;
    if (to) n.holder.position.copy(w.worldToLocal(to)); else n.fl = { v: new THREE.Vector3(), t: 0 };
    n.via = null; n.plan = null; n.stuck = 0; n.gauge = null;
  });
  vrNote('foe', `${f.title}: the crew get out (${why})`);
}
// One enemy vehicle's fault is reported and it is taken away: never his own vehicle's frame.
function foesTick(dt) {
  for (const f of [...foes]) {
    try { foeTick(f, dt); } catch (e) { report('foe_failed', `${f.name}: ${e.message}`); foeErr = e.stack?.slice(0, 600) || e.message; foeRemove(f); }
  }
}
let foeErr = null;
window.__foeDebug = () => ({ n: foes.length, err: foeErr });
function foeTick(f, dt) {
  {
    if (!f.v.shown) { foeErr = `gone from the room (${f.v.g ? 'out of its parent' : 'no model'})`; foes.splice(foes.indexOf(f), 1); return; }
    f.t += dt;
    f.v.step(dt); f.v.animate?.(dt);
    vehicleFx(dt, f.v);
    if (!f.out && !foeDriver(f)) foeBail(f, 'its driver is down');
    if (f.out) { f.wreckT += dt; if (f.wreckT > 90 && !f.crew.some((n) => !n.dead && npcs.live.includes(n))) foeRemove(f); return; }
    // Its way: a place at fighting range round him, a new one every 6-9 s or when it gets there; he far off, toward him.
    f.goalT -= dt;
    const ap = f.pilot, w = stageSet.world;
    if (w && (f.goalT <= 0 || ['arrived', 'blocked', 'idle'].includes(ap.state))) {
      f.goalT = 6 + Math.random() * 3;
      const me = w.worldToLocal(npcHead()), at = ap.h.at()?.p;
      if (at) {
        const from = at.clone().sub(me).setY(0), dist = from.length(), r = f.air ? 40 + Math.random() * 35 : dist > 60 ? 30 : 14 + Math.random() * 14;
        const a = Math.atan2(from.z, from.x) + f.side * (0.6 + Math.random() * 0.6);
        let goal = null;
        for (let k = 0; k < 6 && !goal; k++) {
          const aa = a + (k ? (Math.random() - 0.5) * 2 : 0), q = me.clone().add(new THREE.Vector3(Math.cos(aa) * r, 0, Math.sin(aa) * r));
          if (f.air) { goal = q; break; }   // the air is open: any point round him
          const gy = ap.h.ground(q.clone().setY(me.y + 8)); if (gy != null && Math.abs(gy - (me.y - 1.6)) < 5) goal = q.setY(gy);
        }
        if (Math.random() < 0.25) f.side = -f.side;
        if (goal) ap.goTo(goal, 'round him');
      }
    }
    // Its gunner: bursts at him while it sees him and he is in its gun's reach.
    for (const u of f.guns) {
      if (u.man?.kind !== 'foe') continue;
      const n = u.man.npc;
      if (!n || n.dead || !n.ride) { u.man = null; continue; }
      const muz = (u.muzzles[0] || u.root).getWorldPosition(new THREE.Vector3()), t = foeTarget(), far = muz.distanceTo(t);
      const reach = Math.min(+u.w.range_m || 150, 160);
      f.burst = (f.burst + dt) % 3;
      const clear = far < reach && !stageSet.cast(muz, t.clone().sub(muz).normalize(), Math.max(0, far - 2.5));
      if (clear && f.burst < 1.6) u.man.fire.add(1); else u.man.fire.clear();
      if (u.man.fire.size && hasClip(n, 'fire') && n.actName !== n.def.clips.fire) { n.ride.clip = 'fire'; } else if (!u.man.fire.size) n.ride.clip = foeStation(n, 'gunner').clip;
    }
  }
}
function foeRemove(f) {
  for (const u of f.guns) turrets.remove(u);
  for (const n of f.crew) { if (n.ride) n.ride = null; }
  f.v.clear?.();
  const i = foes.indexOf(f); if (i >= 0) foes.splice(i, 1);
}
function foesClear() {
  for (const f of [...foes]) {
    for (const n of f.crew) { const i = npcs.live.indexOf(n); if (i >= 0) { n.mixer?.stopAllAction(); n.holder.removeFromParent(); npcs.live.splice(i, 1); } }
    foeRemove(f);
  }
}
// Clearing the enemies (the menu, the attack's end, going down) takes their vehicles with them.
{ const clear0 = npcs.clear.bind(npcs); npcs.clear = (...a) => { if (foes.length) foeErr = `cleared: ${new Error().stack.split('\n').slice(2, 5).join(' | ')}`; foesClear(); return clear0(...a); }; }
window.__foeSpawn = (name, opts = {}) => spawnFoeRide(name, { ...opts, at: opts.at ? new THREE.Vector3(...opts.at) : null });
window.__foes = () => foes.map((f) => ({ id: f.id, name: f.name, at: f.v.g ? f.v.g.getWorldPosition(new THREE.Vector3()).toArray().map((x) => +x.toFixed(2)) : null, speed: +(f.v.sim?.speed || 0).toFixed(2), hp: f.v.hpInfo?.()?.hp ?? null, wrecked: !!f.v.wrecked, out: f.out, pilot: f.pilot.state, shots: f.shots || 0, hits: f.hits || 0, hitsTaken: f.hitsTaken || 0,
  crew: f.crew.map((n) => ({ id: n.def.id, role: n.ride?.role || null, hipUp: n.ride ? (() => { let hb = null; n.body.traverse((o) => { if (!hb && o.isBone && /hips|pelvis/i.test(o.name)) hb = o; }); return hb ? +(hb.getWorldPosition(new THREE.Vector3()).y - n.ride.seat.getWorldPosition(new THREE.Vector3()).y).toFixed(2) : null; })() : null, headUp: n.ride ? (() => { let hb = null; n.body.traverse((o) => { if (!hb && o.isBone && /head/i.test(o.name)) hb = o; }); return hb ? +(hb.getWorldPosition(new THREE.Vector3()).y - n.ride.seat.getWorldPosition(new THREE.Vector3()).y).toFixed(2) : null; })() : null, dead: !!n.dead, hp: +n.hp.toFixed(1), at: n.holder.getWorldPosition(new THREE.Vector3()).toArray().map((x) => +x.toFixed(2)), shots: n.rideShots || 0, hits: n.rideHits || 0 })),
  guns: f.guns.map((u) => ({ man: u.man?.kind || null, shots: u.shots, firing: !!u.man?.fire?.size })) }));
// Enemy vehicles in the waves (the owner, 2026-12-24: "spawn enemies in various vehicles in the waves"): from the
// third, every other wave brings one of his ground vehicles with a crew (from the eighth, two, each a different one
// where he has more), a gunned one first; never while one is still out fighting, never with vehicles off for the room.
// Enemy helicopters: one with a gun and a seat for its gunner or more (the Hind, the Havoc, the gunship).
const foeAirRides = () => storeVehicles().filter((p) => { const v = p.item?.vehicle || p.item?.components?.vehicle; return v && (v.seats || []).length >= 2 && (v.mounts || []).some((m) => m?.turret && m?.weapon) && /heli|hind|havoc|gunship|chopper|mi24|mi28|\bah-?\d/i.test(`${p.name} ${v.class || ''}`); });
const foeRides = () => storeVehicles().filter((p) => { const v = p.item?.vehicle || p.item?.components?.vehicle; return v && (v.seats || []).length >= 2 && !/boat|plane|heli|sub|ship|aircraft|jet|drone/i.test(`${p.name} ${v.class || ''}`); });
// Open sky over him (nothing within 120 m straight up): where a helicopter can come.
function skyOver() { const h = npcHead(); return !!stageSet.world && !stageSet.cast(h.clone().setY(h.y + 0.5), new THREE.Vector3(0, 1, 0), 120); }
function waveVehicles(k) {
  if (!npcs.attack || npcs.attack.wave !== k || k < 3 || k % 2 === 0 || fightShow) return;
  if (state?.wave_vehicles === false) return;
  const list = foeRides(); if (!list.length) return;
  const gunned = list.filter((p) => ((p.item.vehicle || p.item.components?.vehicle).mounts || []).some((m) => m?.turret && m?.weapon));
  const pool = (gunned.length ? gunned : list).slice().sort(() => Math.random() - 0.5);
  const n = Math.min(k >= 8 ? 2 : 1, 3 - foes.filter((f) => !f.out).length);
  // From the fifth, every other vehicle wave one of them is a helicopter (his gunships with an enemy crew), under open
  // sky only (the owner, 2026-12-25: "all vehicles including choppers should run/fight/versus").
  const air = k >= 5 && k % 4 === 1 && skyOver() ? foeAirRides().sort(() => Math.random() - 0.5)[0] : null;
  for (let i = 0; i < n; i++) {
    const name = i === 0 && air ? air.name : pool[i % pool.length].name;
    spawnFoeRide(name, { dist: (i === 0 && air ? 90 : 50) + i * 15 }).then((r) => vrNote('foe', `wave ${k}: ${r.ok ? `${name} with ${r.crew}` : r.why}`));
  }
}
// The watch's Enemy vehicles page: each of his ground vehicles, a crew in it out there (45 m off, where it can drive);
// and all of them taken away.
function foeMenu() {
  const again = () => { if (onWrist()) showWrist(); };
  return [
    ...foeAirRides().map((p) => ({ label: propLabel(p), caption: 'an enemy helicopter, crewed', fn: () => spawnFoeRide(p.name, { dist: 90 }).then((r) => { if (!r.ok) watchNotice('alert', `No enemy helicopter: ${r.why}`); again(); }) })),
    ...foeRides().map((p) => ({ label: propLabel(p), caption: 'with an enemy crew', fn: () => spawnFoeRide(p.name).then((r) => { if (!r.ok) watchNotice('alert', `No enemy vehicle: ${r.why}`); else watchNotice('alert', `${propLabel(p)} coming, ${r.crew} aboard`); again(); }) })),
    ...(foes.length ? [{ label: 'Clear enemy vehicles', icon: 'trash', caption: `${foes.length} out`, fn: () => { foesClear(); again(); } }] : []),
    { label: 'Back', fn: () => openMenu(npcMenu, 'Enemies') },
  ];
}
window.__foeMenu = () => foeMenu().map((x) => x.label);
window.__waveVehicles = (k) => waveVehicles(k);
window.__foeRides = () => foeRides().map((p) => p.name);
window.__foeAirRides = () => foeAirRides().map((p) => p.name);
window.__foeSeatDbg = (i = 0) => { const f = foes[i]; if (!f) return null; return f.crew.map((n) => { const s = n.seatNode || n.ride?.seat; const ch = []; for (let o = s; o && ch.length < 8; o = o.parent) ch.push(o.name || o.type); return { role: n.rideRole || n.ride?.role || null, ride: !!n.ride, dead: !!n.dead, hp: n.hp, chain: ch.slice(0, 2) }; }); };
window.__foeGunDbg = (i = 0) => { const f = foes[i], u = f?.guns[0]; if (!u) return null; const muz = (u.muzzles[0] || u.root).getWorldPosition(new THREE.Vector3()), t = foeTarget(), far = muz.distanceTo(t); const a = u.man ? turrets.anglesTo(u, t) : null;
  return { man: u.man?.kind || null, npcDead: !!u.man?.npc?.dead, ride: !!u.man?.npc?.ride, fire: u.man ? u.man.fire.size : null, far: +far.toFixed(1), reach: Math.min(+u.w.range_m || 150, 160), blocked: !!stageSet.cast(muz, t.clone().sub(muz).normalize(), Math.max(0, far - 2.5)), want: a && [+THREE.MathUtils.radToDeg(a.yaw).toFixed(1), +THREE.MathUtils.radToDeg(a.elev).toFixed(1)], now: [+THREE.MathUtils.radToDeg(u.yaw).toFixed(1), +THREE.MathUtils.radToDeg(u.elev).toFixed(1)], spun: u.spun, shots: u.shots, burst: +f.burst.toFixed(2) }; };
window.__skyOver = () => skyOver();
window.__foeWreck = (i = 0) => { const f = foes[i]; return f ? !!f.v.damage(1e9, 'attack') || !!f.v.hpInfo?.()?.wrecked : false; };
window.__foesClear = () => foesClear();
// Tests: a picture of an enemy vehicle and its crew from beside it (side: +1 its right, -1 its left), as a PNG data URL.
// Tests: a close look at one of the agent's bones (a wrist on its gun, #4784 996), from `from` (in the agent's own
// frame, metres from the bone), 640x480 PNG.
window.__boneView = (bone = 'leftHand', from = [0.35, 0.1, 0.35], fov = 35) => {
  const b = vrm?.humanoid?.getRawBoneNode(bone); if (!b) return null;
  vrm.scene.updateMatrixWorld(true);
  const at = b.getWorldPosition(new THREE.Vector3()), q = vrm.scene.getWorldQuaternion(new THREE.Quaternion());
  const c = new THREE.PerspectiveCamera(fov, 4 / 3, 0.01, 50);
  c.position.copy(at).add(new THREE.Vector3(...from).applyQuaternion(q)); c.lookAt(at); c.layers.enableAll(); c.updateMatrixWorld(true);
  const rt = new THREE.WebGLRenderTarget(640, 480), xr = renderer.xr.enabled;
  renderer.xr.enabled = false; renderer.setRenderTarget(rt); renderer.render(scene, c); renderer.setRenderTarget(null); renderer.xr.enabled = xr;
  const px = new Uint8Array(640 * 480 * 4); renderer.readRenderTargetPixels(rt, 0, 0, 640, 480, px); rt.dispose();
  const cv = document.createElement('canvas'); cv.width = 640; cv.height = 480; const x = cv.getContext('2d'), im = x.createImageData(640, 480);
  for (let y = 0; y < 480; y++) im.data.set(px.subarray((479 - y) * 640 * 4, (480 - y) * 640 * 4), y * 640 * 4);
  x.putImageData(im, 0, 0); return cv.toDataURL('image/png');
};
window.__foeView = (i = 0, side = 1, back = 7) => {
  const f = foes[i]; if (!f?.v.g) return null;
  const g = f.v.g; g.updateMatrixWorld(true);
  const c = new THREE.PerspectiveCamera(50, 4 / 3, 0.05, 400), at = g.getWorldPosition(new THREE.Vector3());
  c.position.copy(g.localToWorld(new THREE.Vector3(side * back, 2.2, -1.5))); c.lookAt(at.clone().setY(at.y + 1)); c.updateMatrixWorld(true);
  const rt = new THREE.WebGLRenderTarget(640, 480), xr = renderer.xr.enabled;
  renderer.xr.enabled = false; renderer.setRenderTarget(rt); renderer.render(scene, c); renderer.setRenderTarget(null); renderer.xr.enabled = xr;
  const px = new Uint8Array(640 * 480 * 4); renderer.readRenderTargetPixels(rt, 0, 0, 640, 480, px); rt.dispose();
  const cv = document.createElement('canvas'); cv.width = 640; cv.height = 480; const x = cv.getContext('2d'), im = x.createImageData(640, 480);
  for (let y = 0; y < 480; y++) im.data.set(px.subarray((479 - y) * 640 * 4, (480 - y) * 640 * 4), y * 640 * 4);
  x.putImageData(im, 0, 0); return cv.toDataURL('image/png');
};
// Driving on the screen, his click is the vehicle's main gun (the owner, 2026-12-20: "mouse 1 in the car in fps is
// shooting the held weapon and it should shoot the main vehicle weapon unless the agent or another player is
// operating it"): he takes the first manned gun nobody else is on, his look aiming it. None free: no shot (his hands
// are on the wheel). Returns the gun he is on, or null.
const onGunnerSeat = () => !!(vehicle.driving && vehicle.role(vehicle.ownerSeat) === 'gunner');
function driverGun() {
  // In the gunner's seat the gun is his while the truck stands parked (nobody at the wheel parks it): his click went
  // to the pistol in his hand and the Flak never fired from its own seat.
  if (!fps || !vehicle.driving || (vehicle.hold && !onGunnerSeat()) || agentOnGun()) return null;
  const mine = liveGuns().find((u) => u.man?.kind === 'fps');
  if (mine) return mine;
  const u = liveGuns().find((x) => x.t.control?.manned && !x.man);
  if (!u) return null;
  turrets.manFps(u, () => {
    const c = headCam() || camera, o = c.getWorldPosition(new THREE.Vector3()), d = c.getWorldDirection(new THREE.Vector3());
    const h = fx.cast(o, d, 400, vrm?.scene || u.root);
    return h && h.distance > 4 ? h.point : o.addScaledVector(d, 200);
  });
  return u.man ? u : null;
}
// Tests: its i-th gun taken by someone else (as the agent or another player would man it).
window.__vehicleGunTaken = (i = 0) => { const u = liveGuns()[i]; if (!u) return false; u.man = { kind: 'other', fire: new Set() }; return true; };
// The mode he is playing in: its name on the menus, and how he leaves it.
function playMode() {
  if (fps) return { name: 'FPS', exit: () => setFps(false) };
  if (vr?.ar) return { name: 'AR', exit: () => vr.exit() };
  return { name: 'VR', exit: () => vr.exit() };
}
window.__playMode = () => playMode().name;
window.__vehicleGuns = () => liveGuns().map((u) => ({ name: u.p.name, manned: u.man?.kind || null, rounds: u.rounds, shots: u.shots, yaw: +u.yaw.toFixed(3), elev: +u.elev.toFixed(3) }));
window.__spawnStoreVehicle = (name, ahead) => spawnStoreVehicle(name, ahead);
// Its health, and the damage settings (the owner, 2026-12-21: crash and attack damage, each on or off).
function vehicleDamageItems(again) {
  return [...(vehicle.hpInfo() ? [{ label: vehicle.wrecked ? 'Wrecked' : `Health ${vehicle.hpInfo().hp}`, icon: 'level', caption: vehicle.wrecked ? 'burning out; bring a new one' : vehicle.hp < vehicle.hpMax ? `of ${vehicle.hpMax}: press to repair` : `of ${vehicle.hpMax}, no damage`,
      fn: () => { if (vehicle.repair()) watchNotice('alert', `${vehicle.c.title} repaired`); again(); } }] : []),
    { label: 'Crash damage', icon: 'gear', on: state?.vehicle_crash_damage !== false, caption: state?.vehicle_crash_damage !== false ? 'on: crashes hurt vehicles' : 'off', fn: () => patch({ vehicle_crash_damage: state?.vehicle_crash_damage === false }).then(again).catch((e) => report('vehicle', e.message)) },
    { label: 'Attack damage', icon: 'gear', on: state?.vehicle_attack_damage !== false, caption: state?.vehicle_attack_damage !== false ? 'on: weapons and enemies hurt vehicles' : 'off', fn: () => patch({ vehicle_attack_damage: state?.vehicle_attack_damage === false }).then(again).catch((e) => report('vehicle', e.message)) }];
}
// Unmanned: a store vehicle with no seat (its drones, its remote mechs); manned: the rest, and the saucer.
const vehicleUnmanned = (p) => { const v = p.item?.vehicle || p.item?.components?.vehicle; return !!v && !(v.seats || []).length; };
function vehicleKinds(kind) {
  const again = () => { if (onWrist()) showWrist(); };
  const list = storeVehicles().filter((p) => vehicleUnmanned(p) === (kind === 'unmanned')).sort(byName(propLabel))
    .map((p) => ({ label: propLabel(p), image: propThumb(p), caption: kind === 'unmanned' ? 'no seat: put it in front of me, then drive it from here' : 'put it in front of me', fn: () => { spawnStoreVehicle(p.name).then(again); } }));
  return kind === 'manned' ? [{ label: VEHICLES.craft.title, image: craftThumb(), caption: 'drives, flies and swims; put it in front of me', fn: () => { vehicle.spawn('craft'); again(); } }, ...list] : list;
}
window.__vehicleKinds = (k) => vehicleKinds(k).map((x) => x.label);
function vehiclePage() {
  const c = VEHICLES[vehicle.cls] || VEHICLES.craft, again = () => { if (onWrist()) showWrist(); };
  // (The saucer's picture too, the owner 2026-12-23: one drawn from a saucer made just for it, never the one out.)
  // Manned or unmanned first, then just those (the owner, 2026-12-25: "when i click either vehicles or turrets i see
  // manned or unmanned, select that and see just that type").
  if (!vehicle.shown) {
    const man = vehicleKinds('manned').length, un = vehicleKinds('unmanned').length;
    return [{ label: 'Manned', icon: 'move', caption: `${man} you ride or drive`, fn: () => openMenu(() => vehicleKinds('manned'), 'Manned vehicles') },
      { label: 'Unmanned', icon: 'move', caption: un ? `${un} drones and remote machines, no seat` : 'none on this account yet', fn: () => openMenu(() => vehicleKinds('unmanned'), 'Unmanned vehicles') }];
  }
  const how = { drive: 'left stick drives, either stick steers', fly: 'left stick flies, right stick up and down climbs and dives', water: 'left stick goes, right stick up and down dives and comes up' }[vehicle.mode] || 'left stick drives, either stick steers';
  if (vehicle.wrecked) return vehicleDamageItems(again).concat([{ label: 'Bring a new one', caption: 'in front of me', fn: () => { if (vehicle.storeName) spawnStoreVehicle(vehicle.storeName).then(again); else { vehicle.spawn(vehicle.cls); again(); } } }, { label: 'Put it away', fn: () => { vehicle.away(); again(); } }]);
  return [
    vehicle.driving ? (safariHolds() ? { label: 'End the safari', icon: 'exit', caption: 'you stay in to the lodge; this ends the ride here', fn: () => { safariEnd(null); again(); } } : { label: 'Get out', icon: 'exit', caption: 'it stays where it is', fn: () => { vehicle.leave(); again(); } })
      : { label: 'Get in', icon: 'move', caption: how, fn: () => { vehicle.board(); again(); } },
    // Drive, Fly, Water (the saucer): the one it is in lit; B on a controller steps to the next while he drives.
    ...(vehicle.craft ? Object.entries(VEHICLE_MODES).map(([m, label]) => ({ label, icon: 'move', on: vehicle.mode === m, caption: vehicle.mode === m ? `on: ${how}` : { drive: 'wheels out, headlights', fly: 'flying lights, wheels away', water: 'four pods out, floats and dives' }[m], fn: () => { vehicleMode(m); again(); } })) : []),
    ...(vehicle.c.seats.length > 1 ? [riding ? { label: 'Agent out', icon: 'exit', caption: 'it gets out beside the vehicle', fn: () => { rideAlong(false); again(); } }
      : vehicle.driving ? { label: 'Bring agent', icon: 'move', caption: 'it rides in the seat beside you', fn: () => { const r = rideAlong(true); if (!r.ok) watchNotice('alert', r.why); again(); } }
      : { label: 'Agent gets in', icon: 'move', caption: liveGuns().length ? 'it takes the gunner\'s seat and fires at enemies; you stay out' : 'it sits in a passenger seat; you stay out', fn: () => { const r = liveGuns().length ? agentGun(true) : rideAlong(true); if (!r.ok) watchNotice('alert', r.why); again(); } }] : []),
    // On its gun or off it while he is outside too.
    ...(!vehicle.driving && riding && liveGuns()[0] ? [agentOnGun() ? { label: 'Agent off gun', icon: 'exit', caption: 'it stays in its seat', fn: () => { agentGun(false); again(); } }
      : { label: 'Agent on gun', icon: 'sword', caption: 'it fires at enemies itself', fn: () => { const r = agentGun(true); if (!r.ok) watchNotice('alert', r.why); again(); } }] : []),
    // The crew: the agent at the wheel (he rides; it drives about, or where he looks), the agent on its gun.
    ...(vehicle.driving && vehicle.c.seats.length > 1 ? [vehicle.pilot === 'agent'
      ? { label: 'You drive', icon: 'move', caption: `the agent drives (${autopilot.state}); take the wheel back`, fn: () => { agentDrive(false); again(); } }
      : { label: 'Agent drives', icon: 'move', caption: 'it drives about the room; you ride, look round, film or shoot', fn: () => { const r = agentDrive(true); if (!r.ok) watchNotice('alert', r.why); again(); } },
      ...(vehicle.pilot === 'agent' ? [{ label: 'Drive there', icon: 'move', caption: 'where you are looking', fn: () => { const p = lookPoint(); if (p) autopilot.goTo(p, 'where he looks'); else watchNotice('alert', 'Look at the ground to send it there'); again(); } }] : []),
      ...(liveGuns()[0] ? [agentOnGun() ? { label: 'Agent off gun', icon: 'exit', caption: 'the gun is free for you', fn: () => { agentGun(false); again(); } }
        : { label: 'Agent on gun', icon: 'sword', caption: 'it fires at enemies itself', fn: () => { const r = agentGun(true); if (!r.ok) watchNotice('alert', r.why); again(); } }] : [])] : []),
    ...(vehicle.driving ? [{ label: vehicle.hold ? 'Go' : 'Hold', icon: 'move', on: vehicle.hold, caption: vehicle.hold ? 'held: the sticks are free; this, or the left stick pushed all the way, takes it again' : 'it stays right here, your hands free', fn: () => { vehicle.setHold(!vehicle.hold); again(); } }] : []),
    // Stuck, on its side or roof: set upright and let fall from just above where it is.
    ...(vehicle.driving && vehicle.c.seats.length > 1 ? [{ label: 'Next seat', icon: 'move', caption: `seat ${vehicle.ownerSeat + 1} of ${vehicle.c.seats.length} (${vehicle.role(vehicle.ownerSeat)}): move to the next one that is not the driver's (Z)`, fn: () => { const r = ownerNextSeat(); if (!r.ok) watchNotice('alert', r.why); again(); } }] : []),
    ...(vehicle.driving && vehicle.ownerSeat !== 0 && vehicle.pilot !== 'agent' ? [{ label: 'Take the wheel', icon: 'move', caption: 'nobody is driving: move to the driver\'s seat', fn: () => { const r = ownerTakeWheel(); if (!r.ok) watchNotice('alert', r.why); again(); } }] : []),
    ...(vehicle.shown && !vehicle.wrecked ? [{ label: 'Reset upright', icon: 'move', caption: 'stuck, tipped or flipped: drops it back on its wheels here', fn: () => { const r = vehicle.recover(); if (!r.ok) watchNotice('alert', r.why); again(); } }] : []),
    // Its doors, hatches and the jeep's windshield, each open or shut from here.
    // Its blade, plow, bucket or ripper: up to carry it, down to its edge on the ground.
    ...vehicle.implementsList().map((x) => ({ label: `${x.kind[0].toUpperCase()}${x.kind.slice(1)} ${x.raised ? 'down' : 'up'}`, icon: 'move', on: !x.raised, caption: `${x.raised ? 'carried' : x.lowered ? 'on the ground' : `at ${x.angle_deg} deg`}: tap to ${x.raised ? 'lower' : 'raise'} it (driving: Space up, Control down, held)`, fn: () => { vehicle.implement(x.id, x.raised ? 'lower' : 'raise'); again(); } })),
    ...(vehicle.parts?.field ? [{ label: 'Force field', icon: 'gear', on: vehicle.fieldOn, caption: vehicle.fieldOn ? 'on: shots, blasts and enemies stop on it' : 'off', fn: () => { vehicle.setField(); again(); } }] : []),
    // Its siren and its lights (a police car's light bar, its headlights), when it has them.
    ...((vehAudio.hasSiren() || vehicle.hasLight('siren')) && vehicle.driving ? [{ label: vehicle.sirenOn ? 'Siren off' : 'Siren', icon: 'sound', on: !!vehicle.sirenOn, caption: vehicle.sirenOn ? 'on: tap again to stop it (each time on, the next of its tones)' : 'off', fn: () => { vehicle.setSiren(); again(); } }] : []),
    ...(vehicle.hasLight('lights') ? [{ label: vehicle.lightsOn ? 'Lights off' : 'Lights', icon: 'gear', on: !!vehicle.lightsOn, caption: vehicle.lightsOn ? 'on' : 'off', fn: () => { vehicle.setLights(); again(); } }] : []),
    ...vehicle.hatches().map((x) => ({ label: hatchLabel(x), icon: 'move', on: x.open, caption: x.id === 'windshield' ? (x.open ? 'folded flat on the hood: tap to raise it' : 'up: tap to fold it flat') : x.id === 'top' ? (x.open ? 'down in the rim, open to the sky: tap to raise the dome' : 'the dome up: tap to lower it into the rim') : x.open ? 'open: tap to shut it' : 'shut: tap to open it', fn: () => { vehicle.hatch(x.id); again(); } })),
    ...(fps ? [] : [{ label: 'Comfort ring', icon: 'gear', on: ringOn, caption: ringOn ? 'on: your view narrows while it turns and speeds up' : 'off', fn: () => { setComfortRing(!ringOn); again(); } }]),
    { label: 'Head steer', icon: 'move', on: vehicle.headSteer, caption: vehicle.headSteer ? 'on: where you look turns it' : 'off: the sticks only', fn: () => { vehicle.setHeadSteer(!vehicle.headSteer); again(); } },
    ...(vehicle.driving ? [] : [{ label: 'Bring it here', caption: 'in front of me', fn: () => { if (vehicle.storeName) spawnStoreVehicle(vehicle.storeName).then(again); else { vehicle.spawn(vehicle.cls); again(); } } }]),
    ...vehicleDamageItems(again),
    { label: 'Put it away', fn: () => { unride('the vehicle was put away'); vehicle.away(); again(); } },
  ];
}
// A test's probe: the scope of the gun in hand i (where its sight is, the way its barrel looks), or null.
window.__opticsGun = (i = 1) => { const x = hands?.held.get(vr?.gripOf(i)), o = x && optics.of(x); if (!o?.gun) return null; o.eye.updateWorldMatrix(true, false); return { eye: o.eye.getWorldPosition(new THREE.Vector3()).toArray(), dir: o.gun.dir().toArray(), zooms: o.zooms, range_m: o.range_m }; };
// The agent's body takes its gun's kick (#4784 850): the chest and shoulders rock back and up with the muzzle's climb and
// come back over the gun's recovery, the gun held fast in the hands, so the two move as one. Laid over the clip's pose
// each frame (the clip sets every bone each frame, so nothing builds up).
let agentKick = null, agentKickPeak = 0;
wfx.h.bodyKick = (o, k) => {
  // His own gun in first person: his view and hand take the kick (fps.recoil); the gun's own kick goes on as well.
  if (fps && !onAgent(o) && [...hands.held.values()].some((x) => x.node === o)) { fps.recoil(k); return false; }
  if (!vrm || !onAgent(o)) return false;
  // At least a visible rock (a pistol's store pitch is a degree or two), never a flail.
  const pitch = THREE.MathUtils.clamp(k.pitch, THREE.MathUtils.degToRad(3.5), THREE.MathUtils.degToRad(9));
  agentKick = { pitch, yaw: THREE.MathUtils.clamp(k.yaw, -0.06, 0.06), rec: THREE.MathUtils.clamp(k.rec * 1.6, 0.12, 0.45), t: 0, side: Math.random() < 0.5 ? -1 : 1 };
  return true;
};
const kickEase = (x) => (x < 0.18 ? x / 0.18 : Math.max(0, 1 - (x - 0.18) / 0.82) ** 2);
function applyAgentKick(dt) {
  const k = agentKick;
  if (!k || !vrm?.humanoid) return;
  k.t += Math.min(dt, 0.05);
  const f = kickEase(Math.min(1, k.t / k.rec));
  const bone = (n) => vrm.humanoid.getNormalizedBoneNode(n);
  const tilt = (n, x, y = 0, z = 0) => { const b = bone(n); if (b) b.quaternion.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z))); };
  // Back and up through the spine and chest; the gun shoulder pushed back; a little sway to its side; the head steadied.
  tilt('spine', -k.pitch * 0.35 * f, k.yaw * 0.3 * f);
  tilt('chest', -k.pitch * 0.45 * f, k.yaw * 0.4 * f, k.side * 0.01 * f);
  tilt('upperChest', -k.pitch * 0.2 * f);
  tilt('rightShoulder', 0, -k.pitch * 0.5 * f, 0);
  tilt('neck', k.pitch * 0.5 * f);
  agentKickPeak = Math.max(agentKickPeak, k.pitch * f);
  if (k.t >= k.rec) agentKick = null;
}
window.__agentKickPeak = () => +THREE.MathUtils.radToDeg(agentKickPeak).toFixed(2);
wfx.h.onReload = (o, wd) => { if (game.on && gameSerial(wd)) game.reload(gameSerial(wd), { agent: onAgent(o) }); };
wfx.h.onFlame = (o, wd, at, dir) => {
  if (npcFight?.flaming === o) {   // the agent's: along its aim at the enemy, as far as the flame reaches
    if (performance.now() - (npcFight.burnAt || 0) > 350) {
      npcFight.burnAt = performance.now(); fightTally.agent.shots++; npcs.by = 'agent';
      try { npcs.shot(npcFight.from, npcFight.chest.clone().sub(npcFight.from).normalize(), npcFight.reach, `${npcWeapon(wd)}`); } finally { npcs.by = 'owner'; }
    }
    return;
  }
  if (performance.now() - flameAt > 350) { flameAt = performance.now(); npcShot(o, wd, at, dir); } if (game.on && gameSerial(wd)) game.shot(gameSerial(wd), at, dir, { agent: onAgent(o) }); };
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
window.__itemSoundsObj = itemSounds;
window.__itemSounds = () => itemSounds.played.slice();
window.__itemFire = (n) => { const h = motion?.props?.held.get(n); return h?.obj && h.frame?.visible ? fx.fire(h.obj) : null; };
// Blades held and showing: yours in VR, the agent's worn one and one handed to it.
// His blade or bar swung into an enemy hurts it (it only made the swing's sound before): the tip's and the middle's
// path since the last frame, fast enough for a swing, met against the enemies' hitboxes; one hit a swing.
const meleeAt = new Map();
function ownerMelee(dt) {
  const now = performance.now() / 1000, seen = new Set();
  for (const h of hands?.held?.values?.() || []) {
    const o = h.node;
    if (o?.userData?.item !== 'melee') continue;
    seen.add(o);
    const tip = (o.getObjectByName('tip') || o).getWorldPosition(new THREE.Vector3());
    const mid = (o.getObjectByName('grip_off') || o).getWorldPosition(new THREE.Vector3());
    const was = meleeAt.get(o), last = was?.last || 0;
    meleeAt.set(o, { tip, mid, last });
    if (!was || !(dt > 0) || tip.distanceTo(was.tip) / dt < 3.5 || now - last < 0.4) continue;
    const it = itemSounds.itemOf(h.prop) || {};
    const weapon = `${(state?.worn || []).join(' ')} ${it.name || h.prop || ''} melee ${it.weapon?.damage?.type || ''}`;
    for (const [a, b] of [[was.tip, tip], [was.mid, mid]]) {
      const d = b.clone().sub(a), len = d.length();
      if (len < 1e-4 || !npcs.shot(a, d.divideScalar(len), len + 0.25, weapon)) continue;
      meleeAt.get(o).last = now;
      itemSounds.play(h.prop, ['impact_flesh', 'hit']);
      vrNote('melee', `${h.prop || 'blade'} hit`);
      break;
    }
  }
  for (const o of meleeAt.keys()) if (!seen.has(o)) meleeAt.delete(o);
}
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
// Bowling in a room with lanes (set.json bowling, #3910 9287): the balls are picked up like the room's other things;
// one let go over a lane rolls, the pins fall, and they stand again after each throw.
// A room's game sounds (bowling.sounds; the server keeps each under its key): played where they happen, quieter
// with distance from his ears.
const setSnd = { raw: new Map(), buf: new Map(), loops: new Map(), played: {}, id: '' };
function setSndLoad(doc) {
  for (const l of setSnd.loops.values()) { try { l.src?.stop(); } catch { /* not started */ } }
  setSnd.raw.clear(); setSnd.buf.clear(); setSnd.loops.clear(); setSnd.id = doc?.id || '';
  for (const k of [...Object.keys(doc?.bowling?.sounds_stored || {}), ...Object.keys(doc?.destructible_sounds_stored || {})]) {
    const id = setSnd.id;
    fetch(`/api/sets/${encodeURIComponent(id)}/sound/${encodeURIComponent(k)}`).then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => { if (b && setSnd.id === id) setSnd.raw.set(k, b); }).catch(() => {});
  }
}
async function setSndBuf(k) {
  if (setSnd.buf.has(k)) return setSnd.buf.get(k);
  const raw = setSnd.raw.get(k);
  if (!raw || !sound.sfx()) return null;
  const p = sound.ctx.decodeAudioData(raw.slice(0)).catch(() => null);
  setSnd.buf.set(k, p);
  return p;
}
const setSndNear = (at) => { if (!at) return 1; const ear = renderer.xr.isPresenting ? new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld) : camera.position; return 1 / (1 + at.distanceTo(ear) / 8); };
function setSndPlay(k, at, gain = 1) {
  setSnd.played[k] = (setSnd.played[k] || 0) + 1;
  setSndBuf(k).then((buf) => {
    if (!buf) return;
    const src = sound.ctx.createBufferSource(), g = sound.ctx.createGain();
    src.buffer = buf; g.gain.value = gain * setSndNear(at); src.connect(g).connect(sound.sfx()); src.start();
  });
}
function setSndLoop(k, key, gain, at) {
  const id = `${k}:${key}`, l = setSnd.loops.get(id);
  if (gain <= 0) { if (l) { setSnd.loops.delete(id); l.g?.gain.setTargetAtTime(0, sound.ctx.currentTime, 0.08); setTimeout(() => { try { l.src?.stop(); } catch { /* not started */ } }, 400); } return; }
  if (l) { l.g?.gain.setTargetAtTime(gain * setSndNear(at), sound.ctx.currentTime, 0.06); return; }
  const mine = { src: null, g: null };
  setSnd.loops.set(id, mine); setSnd.played[`${k}_loop`] = (setSnd.played[`${k}_loop`] || 0) + 1;
  setSndBuf(k).then((buf) => {
    if (!buf || setSnd.loops.get(id) !== mine) return;
    mine.src = sound.ctx.createBufferSource(); mine.g = sound.ctx.createGain();
    mine.src.buffer = buf; mine.src.loop = true; mine.g.gain.value = gain * setSndNear(at); mine.src.connect(mine.g).connect(sound.sfx()); mine.src.start();
  });
}
window.__setSounds = () => ({ have: [...setSnd.raw.keys()].sort(), decoded: [...setSnd.buf.keys()].sort(), played: { ...setSnd.played }, loops: [...setSnd.loops.keys()] });
const bowling = new Bowling({ set: stageSet, scene, goHome: (n) => hands.goHome(n), report: (k, n) => report(k, n), sound: (k, at, gain) => setSndPlay(k, at, gain), loop: (k, key, gain, at) => setSndLoop(k, key, gain, at) });
window.__bowling = () => bowling.snapshot();
window.__bowl = (lane, aim, speed) => bowling.bowl(lane, aim, speed);
window.__camPut = (p, t) => { camera.position.set(...p); if (controls) { controls.target.set(...t); controls.update(); } else camera.lookAt(...t); orbited = true; };
const hands = new Hands({
  // The vehicle he sits in (its model): what he lets go in it lands on its seat or floor and rides along.
  ride: () => (vehicle.driving && vehicle.g?.parent ? vehicle.g : null),
  set: stageSet,
  scene,
  note: (t) => vrNote('drop', t),
  feet: () => (renderer.xr.isPresenting && vr?.rig ? vr.rig.position.y : 0),
  extra: () => bowling.grabbables(),
  thrown: (node, p, v) => bowling.take(node, p, v),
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
  // His head on the rig (headCam: three's XR camera keeps the last render's pose, without his walk).
  ownerAt: () => (renderer.xr.isPresenting && headCam() ? new THREE.Vector3().setFromMatrixPosition(headCam().matrixWorld).add(new THREE.Vector3(0, -0.35, 0)) : null),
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
  arm: (x, on, grip) => { const i = [0, 1].find((k) => vr?.gripOf(k) === grip); return grenades.use(x, on, i) || optics.use(x, on, i); },
  inHand: (obj, i) => optics.inHand(obj, i),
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
// What was asked for each capture and how far it got (#4784 605: a press said nothing until the picture landed):
// id -> { to: 'telegram'|'agent', at, got }. Shown on the watch at the press, and logged.
const capSent = new Map();
const SENT_TO = { telegram: 'Telegram', agent: 'the agent' };
function capAsked(c, to) {
  const was = capSent.get(c.id);
  if (was && was.to === to && Date.now() - was.at < 20000) { vrNote('capture_send', `${capName(c)} -> ${to}: pressed again, already asked`); return false; }
  capSent.set(c.id, { to, at: Date.now(), got: false });
  vrNote('capture_send', `${capName(c)} (${c.id}) -> ${to}: asked the agent`);
  vr?.buzz?.(vr.lastHand ?? 1, 0.5, 60);
  return true;
}
function capSentLine(c) {
  const x = capSent.get(c.id);
  if (!x) return '';
  return x.got ? `✓ ${x.to === 'telegram' ? 'sending to Telegram' : 'the agent has it'}` : `✓ asked: to ${SENT_TO[x.to]}`;
}
window.__capSent = (id) => capSent.get(id) || null;
window.__capAsk = (id, to) => { const c = captures.find((y) => y.id === id); if (!c) return null; const first = capAsked(c, to), again = capAsked(c, to); return { first, again, line: capSentLine(c) }; };
window.__capKeys = (id) => { const k = captures.findIndex((y) => y.id === id), i = k >= 0 && k < 6 ? capturesMenu()[k] : null; if (!i) return null; i.fn(); return capItems().map((x) => `${x.label}|${x.caption || ''}`); };
function askSend(c) {
  if (!capAsked(c, 'telegram')) return;
  $('text').value = `Please send me this ${c.kind === 'clip' ? 'video' : 'photo'} from the camera on Telegram: capture ${c.id} (${capName(c)}).`;
  $('say').requestSubmit();
}
// The agent looks at it (avatar_capture action=look: the photo, or frames of the video) and talks about it.
function askLook(c) {
  $('text').value = `Have a look at this ${c.kind === 'clip' ? 'video' : 'photo'} from the camera and tell me what you see: capture ${c.id} (${capName(c)}).`;
  $('say').requestSubmit();
}
// Handed to the agent for a bug report (#4784 538): it fetches the picture (avatar_capture look) and attaches it.
function askReport(c) {
  if (!capAsked(c, 'agent')) return;
  $('text').value = `Here is a ${c.kind === 'clip' ? 'video' : 'screenshot'} for my bug report: capture ${c.id} (${capName(c)}). Look at it and attach it to the report.`;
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
let capItems = () => [];
function capturesMenu(from = 'panel', page = 0) {
  const back = { label: 'Back', fn: () => { vrMenu = from === 'things' ? { items: thingsMenu(0) } : null; vr.lastDrawn = ''; } };
  if (!captures.length) return [{ label: 'No photos yet', fn: () => {} }, back];
  const per = 6, pages = Math.ceil(captures.length / per);
  const again = (items) => openMenu(items);
  return [...captures.slice(page * per, page * per + per).map((c) => ({ label: capName(c), image: thumbOf(c), badge: c.kind === 'clip' ? `▶ ${Math.round(c.seconds || 0)}s` : '', caption: capSentLine(c) || capWhen(c), fn: () => again((capItems = () => [
    { label: 'View', image: thumbOf(c), caption: 'View in your hand', fn: () => viewCapture(c) },
    // The key itself says it went, at the press (#4784 605), and again when the agent has picked the picture up.
    capSent.get(c.id)?.to === 'telegram' ? { label: 'Sent to Telegram', on: true, caption: capSentLine(c), fn: () => askSend(c) } : { label: 'Telegram', fn: () => { askSend(c); again(capItems()); } },
    capSent.get(c.id)?.to === 'agent' ? { label: 'Sent to agent', on: true, caption: capSentLine(c), fn: () => askReport(c) } : { label: 'To agent', fn: () => { askReport(c); again(capItems()); } },
    { label: 'Delete', fn: () => deleteCapture(c) },
    { label: 'Back', fn: () => again(capturesMenu(from, page)) }])()) })),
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
// On the SteamVR watch there is no hand to hold the print (the owner, 2026-12-12: View did nothing): the photo opens
// big on a panel of its own over the watch, ✕ to close it.
function holoViewPhoto(c) {
  const img = new Image();
  img.onload = () => {
    const W = 900, ih = Math.round(W * img.naturalHeight / img.naturalWidth), H = ih + 100, color = watch.settings.color || '#7fe3ff';
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.fillStyle = 'rgba(6,12,22,0.96)'; g.fillRect(0, 0, W, H); g.strokeStyle = color; g.lineWidth = 3; g.strokeRect(2, 2, W - 4, H - 4);
    g.fillStyle = '#E6F6FF'; g.font = '700 40px system-ui, sans-serif'; g.textBaseline = 'middle'; g.fillText('PHOTO', 28, 50);
    const close = { x: W - 110, y: 12, w: 90, h: 76, label: '✕ close', fn: () => holoViewClose() };
    g.strokeRect(close.x, close.y, close.w, close.h); g.textAlign = 'center'; g.font = '700 44px system-ui, sans-serif'; g.fillStyle = color; g.fillText('✕', close.x + close.w / 2, close.y + close.h / 2 + 2);
    g.drawImage(img, 0, 100, W, ih);
    holoW.viewer = { buttons: [close], W, H };
    holoSent(4e6); fetch(`http://127.0.0.1:${HOLO}/panel?id=5&w=${W}&h=${H}&wm=${(0.4 * uiScale()).toFixed(4)}`, { method: 'POST', body: g.getImageData(0, 0, W, H).data, targetAddressSpace: 'loopback' }).catch(() => {});
    report('watch_hud', 'photo viewed (SteamVR watch)');
  };
  img.onerror = () => report('capture_failed', 'the photo did not load');
  img.src = `/api/captures/${c.id}`;
}
function holoViewClose() {
  holoW.viewer = null;
  fetch(`http://127.0.0.1:${HOLO}/panel?id=5&close=1`, { method: 'POST', targetAddressSpace: 'loopback' }).catch(() => {});
}
window.__holoViewer = () => !!holoW.viewer;
function viewCapture(c) {
  if (HOLO) return holoViewPhoto(c);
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
  const facing = flat(lookOf(eye)).add(flat(vrm.scene.getWorldDirection(new THREE.Vector3())));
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
// In a game (the SteamVR watch), "what he sees" is the game in his headset, not this page (#4784 535): the watch app
// reads SteamVR's view of his eye; the shot lands in Photos like any capture.
async function headsetShot(meta) {
  const r = await fetch(`http://127.0.0.1:${HOLO}/shot`, { method: 'POST', targetAddressSpace: 'loopback' });
  if (!r.ok) throw new Error(`the watch app: ${(await r.text().catch(() => '')) || r.status}`);
  const buf = new Uint8Array(await r.arrayBuffer()), dv = new DataView(buf.buffer);
  const w = dv.getUint32(0, true), h = dv.getUint32(4, true);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(buf.buffer, 8, w * h * 4), w, h), 0, 0);
  const blob = await new Promise((ok) => cv.toBlob(ok, 'image/jpeg', 0.92));
  const q = new URLSearchParams({ by: meta.by || 'owner', set: '', request: meta.request || '', seconds: '', private: '' });
  const u = await fetch(`/api/captures?${q}`, { method: 'POST', body: blob, headers: { 'Content-Type': 'image/jpeg' } });
  const v = await u.json().catch(() => ({}));
  if (!u.ok) throw new Error(v.error || `${u.status}`);
  report('capture', `headset view ${w}x${h} for ${meta.by || 'owner'}`);
  return v;
}
// A picture of him alone (#4784 979/980, the owner: "Take a picture of me ... allow me to take a picture of the owner
// from outside their view"): from the agent's own eye where it stands when it is 1-12 m from him and sees him, else a
// camera before him on the side he faces; framed full (head to feet), waist (default) or head.
function ownerCamera(framing = 'waist') {
  const o = ownerBody.vrm;
  if (!renderer.xr.isPresenting || !o) return null;
  o.scene.updateMatrixWorld(true);
  const feet = o.scene.getWorldPosition(new THREE.Vector3()), head = (o.humanoid.getRawBoneNode('head') || o.scene).getWorldPosition(new THREE.Vector3());
  const tall = Math.max(0.6, head.y - feet.y + 0.12);
  const mid = head.clone(), span = framing === 'full' ? tall + 0.35 : framing === 'head' ? 0.5 : 1.05;
  mid.y = framing === 'full' ? feet.y + tall / 2 : framing === 'head' ? head.y : head.y - 0.38;
  const c = new THREE.PerspectiveCamera(50, 4 / 3, 0.05, 300);
  let from = null;
  if (vrm) {
    const eye = (vrm.humanoid.getRawBoneNode('head') || vrm.scene).getWorldPosition(new THREE.Vector3());
    const d = eye.distanceTo(mid), dir = mid.clone().sub(eye).normalize();
    const wall = stageSet.cast?.(eye, dir, d);
    if (d > 1 && d < 12 && (!wall || wall.distance > d - 0.6)) from = eye.addScaledVector(dir, 0.15);
  }
  if (!from) {
    const f = new THREE.Vector3(0, 0, 1).applyQuaternion(o.scene.getWorldQuaternion(new THREE.Quaternion())).setY(0).normalize();
    const want = (span / 2) / Math.tan(25 * Math.PI / 180), wall = stageSet.cast?.(mid, f, want + 0.3);
    from = mid.clone().addScaledVector(f, wall ? Math.max(0.6, wall.distance - 0.3) : want);
  }
  c.position.copy(from); c.lookAt(mid);
  c.fov = THREE.MathUtils.clamp(2 * Math.atan((span / 2) / from.distanceTo(mid)) * 180 / Math.PI * 1.1, 8, 75);
  c.updateProjectionMatrix(); c.updateMatrixWorld(true);
  return c;
}
// Both of you seated in a vehicle (#4784 985, the owner: "a third-person shot of both of us sitting ... from the front
// of us"): a camera out in front of the vehicle at your heads' height, looking back at you both through the windscreen;
// nobody is moved out of a seat for it.
function seatedUsCamera() {
  const o = ownerBody.vrm;
  if (!renderer.xr.isPresenting || !vrm || !o || !riding || !vehicle?.g) return null;
  const xc = renderer.xr.getCamera(), eye = xc.cameras?.[0] || xc;
  const a = new THREE.Vector3().setFromMatrixPosition(eye.matrixWorld), b = (vrm.humanoid.getRawBoneNode('head') || vrm.scene).getWorldPosition(new THREE.Vector3());
  const f = new THREE.Vector3(0, 0, 1).applyQuaternion(o.scene.getWorldQuaternion(new THREE.Quaternion())).setY(0).normalize();
  const mid = a.clone().lerp(b, 0.5); mid.y -= 0.12;
  const len = vehicle.c?.size?.[2] || 4.5, dist = Math.max(3, len * 0.75);
  const c = new THREE.PerspectiveCamera(40, 4 / 3, 0.05, 300);
  c.position.copy(mid).addScaledVector(f, dist); c.position.y = mid.y + 0.35;
  c.lookAt(mid);
  const across = a.distanceTo(b) + 0.9;
  c.fov = THREE.MathUtils.clamp(2 * Math.atan((across / 2) / (4 / 3) / dist) * 180 / Math.PI * 1.25, 18, 60);
  c.updateProjectionMatrix(); c.updateMatrixWorld(true);
  return c;
}
window.__ownerCamera = (fr) => { const c = ownerCamera(fr); return c && { at: c.position.toArray().map((v) => +v.toFixed(2)), fov: +c.fov.toFixed(1) }; };
window.__seatedUsCamera = () => { const c = seatedUsCamera(); return c && { at: c.position.toArray().map((v) => +v.toFixed(2)), fov: +c.fov.toFixed(1) }; };
async function captureFor(e) {
  const meta = { by: 'agent', request: e.request, ...(e.plain ? { plain: true } : {}) };
  if (HOLO && e.kind !== 'clip' && e.kind !== 'spot' && e.kind !== 'ink' && e.frame !== 'us' && e.frame !== 'owner') {
    try { await headsetShot(meta); } catch (err) { report('capture_failed', err.message); }
    return;
  }
  if (e.kind === 'ink') { const ink = inkShot(); await shooter.photo(ink?.cam || viewCamera(), meta, ink?.scene); return; }
  vrNote('capture', `${e.kind}${e.frame === 'us' ? ' of you both' : e.frame === 'owner' ? ' of you' : ''} for the agent`);
  if (e.kind === 'clip') {
    const us = e.frame === 'owner' ? ownerCamera(e.framing) : e.frame === 'us' ? (riding ? seatedUsCamera() : null) || usCamera() : null;
    if (!shooter.startClip(us ? () => us : viewCamera, meta, e.seconds || 5)) report('capture_failed', 'already recording');
    return;
  }
  const fixed = e.kind === 'spot' ? null : e.frame === 'owner' ? ownerCamera(e.framing) : e.frame === 'us' && riding ? seatedUsCamera() : null;
  const pose = fixed ? { cam: fixed, restore() {} } : e.kind === 'spot' ? spotCamera(e.spot) : e.frame === 'us' ? usPose() : null;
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
    watch.configure(w.settings); if (vr) vr.uiScale = uiScale(); watchNotices = w.notices || []; watch.unread = w.unread || 0; watch.draw(true); watchLoaded = true;
  } catch (e) { report('watch', e.message); }
}
function handIndex(side) {
  for (let i = 0; i < 2; i++) if (renderer.xr.getControllerGrip(i).userData.hand === side || renderer.xr.getController(i).userData.hand === side) return i;
  const src = renderer.xr.getSession?.()?.inputSources;
  if (src) for (let i = 0; i < src.length; i++) if (src[i]?.handedness === side) return i;
  return side === 'left' ? 0 : 1;
}
let watchTouch = false;
let watchEnv = null;
// A room's sounds at their places (set.json sounds): at the room sound's own level and mute.
const placed = new PlacedSounds();
function placedTick() {
  if (RENDER) return;
  placed.room(stageSet.doc?.sounds?.length ? stageSet.doc : null, stageSet.group, stageSet.world);
  if (!placed.list.length) return;
  const cam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
  placed.update(new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld), new THREE.Vector3(1, 0, 0).transformDirection(cam.matrixWorld), ambMute ? 0 : ambVol * (ambDuck ? 0.5 : 1));
}
window.__placedSounds = () => placed.view();
function stepWatch(dt) {
  npcMarksTick();
  placedTick();
  radarTick(dt || 0);
  // A fault in the small copy turns it off and says so: it never stops the frame (and so the whole picture) again.
  try { weatherTick(dt || 0); } catch (e) { report('weather_failed', e.message); setWeather('off'); }
  try { miniTick(dt || 0); } catch (e) {
    try { localStorage.setItem('avatarx.holo', '0'); } catch { /* private mode */ }
    mini?.root.removeFromParent(); mini = null;
    report('holo_failed', `the small agent over the watch was turned off: ${e.message}`);
    watchNotice('alert', 'Holo had a fault and was turned off. It has been reported.');
  }
  if (!renderer.xr.isPresenting) { watch.hide(); if (vr?.wpanel) vr.wpanel.visible = false; return; }
  // The gauntlet's metal shows a studio's light (the rooms have no reflections of their own: bare metal reads black).
  for (const part of [watch.root, watch.gauntlet, watch.device, watch.partner]) {
    if (!part || part.userData.env) continue;
    watchEnv ||= new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture;
    part.traverse((o) => { if (o.isMesh && o.material?.isMeshStandardMaterial) { o.material.envMap = watchEnv; o.material.envMapIntensity = 0.8; o.material.needsUpdate = true; } });
    part.userData.env = true;
  }
  if (!watch.root) { watch.load().catch((e) => report('watch', e.message)); if (!watchLoaded) { watchLoaded = true; watchRefresh(); } return; }
  const side = watch.settings.wrist === 'right' ? 'right' : 'left', xc = renderer.xr.getCamera();
  const eye = new THREE.Vector3().setFromMatrixPosition(xc.matrixWorld);
  watch.hp = { hp: Math.max(0, Math.round(npcs.health)), max: OWNER_HEALTH };   // his health on the face
  watch.step(ownerBody?.vrm || null, vr?.gripOf(handIndex(side)) || null, eye, xc, dt, vr?.gripOf(handIndex(side === 'left' ? 'right' : 'left')) || null);
  // Its HUD rides the watch while the menu shows the watch's own functions.
  if (vr && !vr.wristTitle) vr.wristTitle = () => watch.timeText?.() || '';
  if (vr && !vr.watchButton) vr.watchButton = { label: '\u231a watch', fn: () => clickWatch('ray') };
  if (vr) { vr.watchTarget = watch.target; vr.watchRoot = watch.root; vr.watchSide = side; vr.onWristPress ||= (l) => report('watch_hud', `pressed ${l}`); vr.onSurface ||= (w) => { menuSurface = w; }; vr.onUiScale ||= (s) => setUiScale(s); vr.uiScale = uiScale(); }
  watch.aimed = vr?.hover === vr?.watchButton;
  if (vr) { vr.wristColor = watch.settings.color; vr.wristStyle = watchStyle(); vr.wristAgent = wristAgent(); vr.wristAnchor = watch.root.visible ? watch.root : null; vr.stepWrist(); }  // its HUD, after the watch moved this frame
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
// Hologram mode has no VR session: the SteamVR watch shows the watch's pages, drawn here (holoWatch) and pointed at there.
const holoWrist = HOLO ? { wristMenu: null, wristNav: null, wPage: 0, wDrawn: '', hover: null, projection: null } : null;
const wr = () => (HOLO ? holoWrist : vr);
const onWrist = () => menuSurface === 'wrist' && !!wr()?.wristMenu;
const asBuild = (x) => (typeof x === 'function' ? x : () => x);
const firstLabel = (items) => items.find((x) => x.label !== 'Back' && x.label !== 'Cancel')?.label?.replace(/^✓ /, '') || '';
// Panels the watch opens (#4784 575): in the page's VR, a page opened from the watch's home is a panel of its own
// round him, beside the ones already open; a page opened from inside one goes on in that one (◀ back steps out).
let sideCtx = null, lastSide = null, lastSideAt = 0;
function sideFor() { const sd = sideCtx || (performance.now() - lastSideAt < 1500 ? lastSide : null); return sd && vr?.sides.includes(sd) ? sd : null; }
// The chat on a panel of its own: the last messages, and a keyboard (#4784 687). One at a time.
const chatPad = new ChatPad({
  // The agent's lines, typed or spoken, and a meeting's ("assistant", headed by the speaker's name: they were left out).
  log: () => [...($('log')?.children || [])].filter((d) => /\b(user|agent|assistant)\b/.test(d.className)).map((d) => ({ role: d.classList.contains('user') ? 'user' : 'agent', text: d.textContent || '' })),
  send: (t) => { $('text').value = t; $('say').requestSubmit(); vrNote('watch_chat', `sent ${t.length} chars`); },
  agent: () => status?.agent || 'Agent',
  // Everyone who may head a line with their name: the meeting's agents, and any that were in this visit's meetings.
  speakers: () => [...new Set([...(meeting.members || []).map((m) => m.agent), ...meetGuestNames()])],
});
function meetGuestNames() { try { return (meetGuests || []).map((g) => g.agent).filter(Boolean); } catch { return []; } }
function openChatPad() {
  if (!vr) return null;
  const was = vr.sides.find((x) => x.custom === chatPad);
  if (was) { was.drawn = ''; return was; }
  const sd = vr.addSide();
  sd.custom = chatPad; sd.stack.push({ title: 'Chat', build: () => [] });
  report('watch_hud', `panel opened: Chat (${vr.sides.length} open)`);
  return sd;
}
window.__chatPad = () => ({ open: !!vr?.sides.some((x) => x.custom === chatPad), text: chatPad.text, sent: chatPad.sent, log: chatPad.log().length });
window.__chatPress = (keys) => { for (const k of keys) chatPad.press(k); return chatPad.text; };
window.__openChatPad = () => !!openChatPad();
// A test's look at the panel as drawn, and a press of one of its buttons by label.
window.__chatPadShot = () => { const c = document.createElement('canvas'); c.width = 560; c.height = 720; const b = chatPad.draw(c.getContext('2d'), 560, 720, {}); return { url: c.toDataURL('image/png'), buttons: b.map((x) => x.label), back: chatPad.back }; };
window.__chatPadButton = (label) => { const c = document.createElement('canvas').getContext('2d'); const b = chatPad.draw(c, 560, 720, {}).find((x) => x.label === label); b?.fn(); return chatPad.back; };
function openSide(title, build) {
  // One of each (the owner, 2026-12-12: Enemies "opens duplicates"): a page already out comes back to its first view.
  const was = title && vr.sides.find((x) => x.stack[0]?.title === title);
  if (was) { was.stack.length = 1; was.stack[0].build = build; was.page = 0; was.offset = null; showSide(was); return was; }
  const sd = vr.addSide();
  sd.stack.push({ title, build });
  report('watch_hud', `panel opened: ${title || 'page'} (${vr.sides.length} open)`);
  showSide(sd);
  return sd;
}
// A page being made for one of the watch's panels (they page themselves, like the watch): its builder is told so.
// The watch's own menu closed with a panel left open, a builder asking "am I on the watch?" heard no, and Things made
// the floating panel's short page with a More button: the panel's own paging then ran over a list that changed under
// it (#4784 803, the owner: "once you start scrolling around with pagination it stops working ... a bunch are missing").
let sideBuild = 0;
const forSide = (build) => { sideBuild++; try { return build(); } finally { sideBuild--; } };
const onWatchList = () => sideBuild > 0 || !!sideCtx || onWrist();
function showSide(sd) {
  if (!vr?.sides.includes(sd)) return;
  const top = sd.stack[sd.stack.length - 1];
  const items = forSide(top.build).filter((x) => x.label !== 'Back' && x.label !== 'Cancel').map((it) => ({ ...it, icon: it.icon || (it.image ? null : iconFor(it.label)), fn: () => {
    sideCtx = sd; lastSide = sd; lastSideAt = performance.now();
    try { it.fn(); } finally { sideCtx = null; }
    setTimeout(() => showSide(sd), 150);   // a switch flipped: its new state
  } }));
  sd.menu = { items, title: top.title };
  sd.nav = {
    back: sd.stack.length > 1 ? () => { sd.stack.pop(); sd.page = 0; showSide(sd); } : null,
    close: () => { vr.removeSide(sd); report('watch_hud', `panel closed: ${top.title || 'page'}`); },
  };
  sd.drawn = '';
}
function showSides() { for (const sd of vr?.sides || []) showSide(sd); }
function openMenu(items, title = '') {
  // The FPS view's flat menu: its pages open in it, never as panels round him.
  const sd = vr && !vr.wristHide ? sideFor() : null;
  if (sd) {
    const build = asBuild(items), head = firstLabel(forSide(build));
    const at = sd.stack.findIndex((pg) => firstLabel(forSide(pg.build)) === head);
    if (at >= 0) sd.stack.length = at;
    sd.stack.push({ title: title || sd.stack[sd.stack.length - 1]?.title || '', build }); sd.page = 0;
    return showSide(sd);
  }
  // One watch: pages pop out of the menu on the SteamVR watch too (up to four, beside it), as on the page's.
  if (onWrist() && vr && !vr.wristHide && wristStack.length === 1 && (!HOLO || vr.sides.length < 4)) return openSide(title, asBuild(items));
  if (onWrist()) {
    const build = asBuild(items), head = firstLabel(build());
    // The same page again (a switch flipped, a list re-made): back to it in place, not one more page to step back from.
    const at = wristStack.findIndex((pg) => firstLabel(pg.build()) === head);
    if (at > 0) wristStack.length = at;
    wristStack.push({ title: title || wristStack[wristStack.length]?.title || '', build });
    if (wr()) wr().wPage = 0;
    return showWrist();
  }
  // His panel put away: the page comes up on the watch, and the panel stays away (#4784 1017: "spawning an enemy
  // shouldn't make the UI pop up if it's been hidden": the Enemies page, back after he pointed, raised it).
  if (vr && vr.panelHidden) { menuSurface = 'wrist'; return watchMenuTo(items); }
  vrMenu = { items: asBuild(items)() }; if (vr) vr.lastDrawn = '';
}
// The watch's page, made again from its builder (a switch shows its new state).
// Every tile on the watch has an icon: its own, else one its name calls for.
const ICON_WORDS = [[/sound|music|film/i, 'sound'], [/move|floor/i, 'move'], [/room|background/i, 'room'], [/photo|capture/i, 'photo'], [/panel/i, 'panel-on'],
  [/voice|talk|speak|mic/i, 'talk'], [/mood|look|standing|nod|agent|body/i, 'agent'], [/size|outfit|you|me\b|wear|put on|take off/i, 'me'],
  [/watch|clock|seconds|wrist|always|bright|dim|bigger|smaller|color/i, 'gear'], [/put away|delete|clear/i, 'trash'], [/read/i, 'check'], [/sword|pistol|rifle|weapon|hand/i, 'hand']];
function iconFor(label) { if (/^\u2713/.test(label)) return 'check'; return (ICON_WORDS.find(([re]) => re.test(label)) || [null, 'list'])[1]; }
function showWrist() {
  const vr = wr();
  if (!vr) return;
  showSides();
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
    panel: HOLO ? null : () => setPanel(!!vr.panelHidden), panelShown: !vr.panelHidden,
    // The owner, 2026-12-11: an X at its top right closes it.
    close: () => { watchMenuTo(null); report('watch_hud', 'closed (x)'); },
  };
  vr.wDrawn = '';
}
function watchMenuTo(items) { const vr = wr(); if (!items) { wristStack.length = 0; if (vr) { vr.wristMenu = null; vr.wDrawn = ''; vr.projection = null; } return; } wristStack.length = 0; wristStack.push({ title: '', build: asBuild(items) }); if (vr) vr.wPage = 0; showWrist(); }
function setPanel(on) { if (!vr) return; vr.setPanelShown(on); if (on) vrMenu = null; if (vr.wristMenu) showWrist(); report('vr_panel', on ? 'shown' : 'hidden'); }
// The menu stays open (the owner, 2026-12-12: a photo collapsed it; he photographs the menu to go over it).
// His recording of his view on or off (60 s at most): true when it started.
function ownerRecord(on = !shooter.rec) {
  if (!on) { if (shooter.rec) { shooter.stopClip()?.then(() => watchNotice('alert', 'Video saved to your captures')); vrNote('capture', 'his recording stopped'); } return false; }
  const ok = shooter.startClip(viewCamera, { by: 'owner' }, 60);
  if (ok) vrNote('capture', 'his recording started'); else report('capture_failed', 'already recording');
  return ok;
}
window.__ownerRecord = (on) => ownerRecord(on);
window.__recording = () => !!shooter.rec;
// The voice's take_capture: a photo of his view now, or his view recorded (until stop, or `seconds`), or stopped.
function voiceCapture(kind, seconds) {
  try {
    if (kind === 'stop') {
      if (!shooter.rec) return 'Nothing was recording.';
      shooter.stopClip()?.then(() => watchNotice('alert', 'Video saved to your captures'));
      vrNote('capture', 'video stopped by voice'); return 'Stopped recording; the video is in their captures.';
    }
    if (kind === 'video') {
      const s = Math.max(2, Math.min(60, +seconds || 60));
      if (shooter.rec) return 'Already recording; say stop to end it.';
      if (!shooter.startClip(viewCamera, { by: 'agent', request: 'voice' }, s)) return 'Recording could not start.';
      vrNote('capture', `video by voice, up to ${s} s`); watchNotice('alert', `Recording (${seconds ? `${s} s` : 'until you say stop'})`);
      return seconds ? `Recording their view for ${s} seconds.` : 'Recording their view now, until they say stop (60 seconds at most).';
    }
    shooter.photo(viewCamera(), { by: 'agent', request: 'voice' }).then(() => watchNotice('alert', 'Photo saved to your captures')).catch((err) => report('capture_failed', err.message));
    vrNote('capture', 'photo by voice');
    return 'Took a photo of their view; it is in their captures.';
  } catch (err) { report('capture_failed', err.message); return `It did not work: ${err.message}`; }
}
window.__voiceCapture = voiceCapture;
function quickPhoto() { photos++; shooter.photo(viewCamera(), { by: 'owner' }).then(() => watchNotice('alert', 'Photo saved to your captures')).catch((e) => report('capture_failed', e.message)); }
// The settings panel's own controls, driven from the menu: the same thing happens as when the page's control is used.
const fire = (el, ...kinds) => { for (const k of kinds) el.dispatchEvent(new Event(k, { bubbles: true })); };
function choicePage(id) {
  return () => { const el = $(id); if (!el) return []; return [...el.options].filter((o) => !o.disabled && o.value !== '').slice(0, 40).map((o) => ({ label: `${o.value === el.value ? '✓ ' : ''}${o.textContent}`, fn: () => { el.value = o.value; fire(el, 'input', 'change'); } })); };
}
// The agent's size in VR, always there (#4784 612, 613: it hung on a page select that some loads lacked, one level
// down, and the watch's own Bigger/Smaller were the watch's size): its sizes on a page, the current one lit.
const sizeName = (x) => (x === 1 ? 'Your height' : `${x} × your height`);
function agentSizeItem() {
  return { label: 'Agent size', caption: sizeName(vrSize), fn: () => openMenu(() => VR_SIZES.map((x) => ({ label: sizeName(x), on: x === vrSize, fn: () => { setVrSize(x); vrNote('vr_size', `${x}x`); openMenu(() => VR_SIZES.map((y) => ({ label: sizeName(y), on: y === vrSize, fn: () => setVrSize(y) })), 'Agent size'); } })), 'Agent size') };
}
window.__homeLabels = () => homeItems('wrist').map((x) => x.label);
window.__state = () => state;
window.__agentSizeItem = () => agentSizeItem().caption;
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
// A thing of the AvatarX room on the SteamVR watch (in a game there is no room: no things to take, no body to dress,
// no floor to jump to): shown, greyed by its caption, and a tap says where it works.
function roomOnly(it) {
  if (!HOLO) return it;
  return { ...it, caption: 'in the AvatarX room', fn: () => watchNotice('alert', `${it.label} works in the AvatarX room: open the AvatarX page in VR`) };
}
// Stay by my side (#4784 755), on and off from the home menu in every mode and J in FPS (the owner, 2026-12-20: "i
// cant disable stay by my side in fps, it should be easy to toggle in all modes"). It changes at once on the menu,
// not after the server answers; a failed save puts it back.
let stayLocal = null;
// His choice stands until the page's state says the same (the save answers before the state comes back with it).
const staying = () => { if (stayLocal !== null && !!state?.stay_by_side === stayLocal) stayLocal = null; return stayLocal ?? !!state?.stay_by_side; };
function toggleStay() {
  const on = !staying(); stayLocal = on;
  // The watch's items rebuilt (the FPS menu draws from them too), then the FPS menu.
  const redraw = () => { if (vr) vr.lastDrawn = ''; if (wr()?.wristMenu || fps?.flat?.open) showWrist(); if (fps?.flat?.open) fps.flat.draw(); };
  redraw();
  patch({ stay_by_side: on }).then(() => redraw()).catch((e) => { stayLocal = null; redraw(); report('follow', e.message); });
  return on;
}
window.__toggleStay = () => toggleStay();
function stayItem() { return { label: 'By my side', icon: 'agent', caption: staying() ? 'on: it follows you; tap to let it walk freely' : 'off: it walks freely; tap to keep it by you', on: staying(), fn: () => toggleStay() }; }
function homeItems(where) {
  const weapons = (state?.props || []).filter((p) => p.item && !isAttachment(p)).length;
  return [
    ...(meeting.on ? [{ label: meetStarting ? 'Connecting' : meeting.voice ? 'Stop' : 'Talk', fn: meetVoice },
      // One agent muted on its own (#4784 741): its voice silent for him and given no turns; the others go on.
      ...meeting.members.filter((m) => m.status !== 'failed').map((m) => ({ label: `${m.muted ? 'Unmute' : 'Mute'} ${m.agent}`, caption: m.muted ? 'muted: answers in words' : 'in the talk', on: !!m.muted, fn: () => { meeting.mute(m, !m.muted); if (vr) vr.lastDrawn = ''; if (wr()?.wristMenu) showWrist(); } })),
      ...(meeting.members.filter((m) => m.status !== 'failed').length > 1 ? [(() => { const all = meeting.members.filter((m) => m.status !== 'failed'), on = all.every((m) => m.muted);
        return { label: on ? 'Unmute all' : 'Mute all', caption: on ? 'all muted' : 'every agent', on, fn: () => { for (const m of all) meeting.mute(m, !on); if (vr) vr.lastDrawn = ''; if (wr()?.wristMenu) showWrist(); } }; })()] : []),
      { label: 'Leave', fn: toggleMeeting }]
      : [{ label: talkStarting ? 'Connecting' : call ? 'Stop' : 'Talk', icon: 'talk', caption: call ? 'talking now' : 'to the agent', fn: () => (talkStarting ? null : call ? stopTalk() : startTalk()) }, ...(meetGuests.length ? [{ label: 'Meet', icon: 'agent', fn: toggleMeeting }] : [])]),
    ...(call ? [{ label: call.muted ? 'Unmute' : 'Mute', icon: 'mute', fn: () => setMute(!call.muted) }] : []),
    // The SteamVR watch: hologram mode, the agent small and in 3D over the watch (the owner, 2026-12-12).
    // One watch (the owner, 2026-12-12): the same home on the page's VR watch and the SteamVR watch. What only works
    // in the AvatarX room says so on the SteamVR watch instead of going missing (roomOnly).
    ...(HOLO ? [{ label: 'Holo', icon: 'holo', caption: holoShown ? 'on the watch' : 'off', on: holoShown, fn: () => { holoShown = !holoShown; holoDo(holoShown ? 'show' : 'hide'); if (holoShown) watchMenuTo(null); } }] : []),
    ...(!HOLO && renderer.xr.isPresenting ? [{ label: 'Holo', icon: 'holo', on: miniOn(), caption: miniOn() ? 'the agent, small, over your watch; tap to hide' : 'the agent, small, over your watch',
      fn: () => { try { localStorage.setItem('avatarx.holo', miniOn() ? '0' : '1'); } catch { /* private mode: off */ } report('watch_hud', `holo ${miniOn() ? 'on' : 'off'}`); if (miniOn()) watchMenuTo(null); else if (onWrist()) showWrist(); } }] : []),
    ...(where === 'wrist' ? [{ label: 'Style', icon: 'gear', caption: styleCaption(), fn: nextStyle }] : []),
    ...(where === 'wrist' ? [weatherItem()] : []),
    ...(where === 'wrist' ? [{ label: 'Alerts', icon: 'bell', caption: watch.unread ? `${watch.unread} new` : 'all read', badge: watch.unread ? 'new' : '', fn: HOLO ? () => { noticeOpen = null; noticePage = 0; showNotices(); } : toggleNotices }] : []),
    roomOnly({ label: 'Things', icon: 'hand', caption: 'into your hand', fn: () => openMenu(() => thingsMenu(0), 'Things') }),
    ...(turretProps().length ? [roomOnly({ label: 'Turrets', icon: 'sword', caption: turrets.list.some((u) => !u.mounted) ? `${turrets.list.filter((u) => !u.mounted).length} down` : `${turretProps().length} to put down`, fn: () => openMenu(turretsMenu, 'Turrets') })] : []),
    roomOnly(stayItem()),
    ...(weapons || state?.xp ? [{ label: 'Loadout', icon: 'sword', caption: `${weapons} weapon${weapons === 1 ? '' : 's'}${state?.xp ? ` · level ${state.xp.level}` : ''}`, fn: () => openMenu(loadoutPage, 'Loadout') }] : []),
    // Put away, as on the panel (#4784 616): the room's loose things and what the agent wears; shown when there is any.
    ...(hands.loose.length || turrets.list.length || state?.worn?.length ? [{ label: 'Put away', icon: 'trash', caption: 'loose things, its gear', fn: () => { hands.putAway(); turrets.clear(); clearInk(); hushThings(); if (state?.worn?.length) api('POST', '/api/wear', { prop: 'none' }).catch(() => {}); vrNote('watch', 'put away'); if (onWrist()) showWrist(); } }] : []),
    // While an attack runs its stop is on the main menu too, one press (#4784 601).
    ...(npcs.attack ? [{ label: 'Stop attack', icon: 'close', on: true, caption: `wave ${npcs.attack.wave} · health ${npcs.health}`, fn: () => { npcAttack(false); if (onWrist()) showWrist(); } }] : []),
    ...(npcs.defs.size ? [roomOnly({ label: 'Enemies', icon: 'sword', caption: npcs.attack ? `attack on · ${npcs.health}` : `${npcs.defs.size} to spawn`, badge: npcs.attack ? 'on' : '', fn: () => openMenu(npcMenu, 'Enemies') })] : []),
    roomOnly({ label: 'Me', icon: 'me', caption: 'outfit, hats', fn: () => openMenu(youMenu, 'Me') }),
    { label: 'Agent', icon: 'agent', caption: 'size, mood, voice', fn: () => openMenu(agentPage, 'Agent') },
    { label: 'Room', icon: 'room', caption: 'sound, move', fn: () => openMenu(roomPage, 'Room') },
    { label: 'Settings', icon: 'gear', caption: 'mic, panel', fn: () => openMenu(settingsPage, 'Settings') },
    // On the watch these come on its second page: the first holds the eight most used.
    { label: 'Photos', icon: 'photo', caption: `${captures.length} kept`, fn: () => openMenu(() => capturesMenu(), 'Photos') },
    { label: 'Report a problem', icon: 'bell', caption: 'one press, with a picture', fn: () => openMenu(problemMenu, 'Report a problem') },
    // On the SteamVR watch: the headset's own view (the app's screenshot), into Photos.
    ...(vr ? [{ label: 'Chat', icon: 'talk', caption: 'messages; type to the agent', fn: () => openChatPad() }] : []),
    ...(where === 'wrist' ? [{ label: 'Quick photo', icon: 'shutter', caption: 'what you see', fn: HOLO ? () => { headsetShot({ by: 'owner' }).then(() => watchNotice('alert', 'Photo saved to your captures')).catch((e) => report('capture_failed', e.message)); } : quickPhoto }] : []),
    ...(HOLO ? [roomOnly({ label: 'Move', icon: 'move', caption: 'jump to a spot', fn: () => {} })] : [moveItem(),
    { label: 'Vehicle', icon: 'move', caption: vehicle.driving ? `${VEHICLE_MODES[vehicle.mode]?.toLowerCase() || 'driving'}: modes, get out` : vehicle.shown ? 'get in, modes, bring it, put it away' : 'drives, flies and swims', fn: () => openMenu(vehiclePage, 'Vehicle') },
    ...(where === 'panel' ? [{ label: 'Hide panel', fn: () => setPanel(false) }] : []),
    // Named for the mode he is in (the owner: "the fps tab menu says exit vr, it should say exit fps in that mode, and
    // when we have mobile mode it would say that mode"): a new mode adds its name and its way out to playMode().
    { label: `Exit ${playMode().name}`, icon: 'exit', caption: 'back to the page', fn: () => playMode().exit() }]),
  ];
}
function loadoutPage() {
  const x = state?.xp, items = (state?.props || []).filter((p) => p.item && !isAttachment(p) && p.item.kind !== 'vehicle' && !isTurret(p)).sort(byName(propLabel)), worn = state?.worn || [];
  return [
    ...(x && x.enabled !== false ? [{ icon: 'level', label: `Level ${x.level}${x.rank ? ` ${x.rank}` : ''}`, caption: `${x.total} XP${x.xp_to_next_level != null ? ` · ${x.xp_to_next_level} to go` : ''}`, fn: () => {} }] : []),
    ...items.map((p) => ({ icon: 'sword', image: weaponThumb(p), label: propLabel(p), caption: worn.includes(p.name) ? 'held' : '', fn: () => openMenu(() => weaponMenu(p), p.item.name || p.name) })),
    ...(items.some((p) => worn.includes(p.name)) ? [{ label: 'Agent puts all away', fn: () => api('POST', '/api/wear', { prop: 'none' }).catch((e) => report('wear', e.message)) }] : []),
    ...(hands.loose.length ? [{ label: 'Put away mine', fn: () => hands.putAway() }] : []),
    ...(items.some((p) => p.item.serial && p.item.class !== 'melee' && p.item.class !== 'shield') ? [{ icon: 'level', label: game.on ? 'End the game' : 'Scrapyard Holdout', caption: game.on ? 'the score goes to the store' : 'hold the tower', fn: () => { gameToggle().catch((e) => report('game', e.message)); watchMenuTo(null); } }] : []),
  ];
}
// What a shield lets through of a hit, by kind (1 = all of it): the store's block data when it has it (#3910 9067
// proposal: class shield, block {retain: {melee, ballistic, blunt}}); else a riot shield stops a blow and 60% of a
// bullet, a ballistic one both.
function shieldBlock(p) {
  const r = p?.item?.block?.retain || {}, num = (x, d) => (Number.isFinite(+x) && x !== null && x !== '' ? Math.max(0, Math.min(1, +x)) : d);
  const ballistic = /ballistic/i.test(p?.item?.def || p?.name || '');
  return { melee: num(r.melee, 0), ranged: num(r.ballistic, ballistic ? 0 : 0.4), blunt: num(r.blunt, 0) };
}
// A hit on you blocked by a shield you hold: the line from the enemy's chest to yours crosses the shield.
const blockRay = new THREE.Raycaster();
let shieldBlocks = 0;
function ownerBlock(n) {
  if (!renderer.xr.isPresenting || !vr) return 1;
  const head = npcHead(), chest = head.clone().setY(head.y - 0.35);
  const from = n.holder.localToWorld(new THREE.Vector3(0, Math.max(0.5, Number(n.def.height_m) || 1.8) * 0.6 + (n.body?.position.y || 0), 0));
  for (const i of [0, 1]) {
    const x = hands.held.get(vr.gripOf(i)), b = x?.node?.userData.block;
    if (!b) continue;
    for (const to of [chest, head]) {
      const dir = to.clone().sub(from), far = dir.length();
      blockRay.set(from, dir.normalize()); blockRay.far = far;
      const hit = blockRay.intersectObject(x.node, true)[0];
      if (!hit) continue;
      const keep = n.def.attack?.kind === 'ranged' ? b.ranged : b.melee;
      shieldMark(x.prop, x.node, hit, n.def.attack?.kind === 'ranged' ? 'shot' : 'blow');
      shieldBlocks++;
      vr.buzz?.(i, 0.8, 60);
      itemSounds.play(x.prop, ['block', 'impact_metal', 'hit']);
      vrNote('shield', `blocked ${n.def.id}: ${Math.round((1 - keep) * 100)}% stopped`);
      return keep;
    }
  }
  return 1;
}
window.__shieldBlocks = () => shieldBlocks;
// Each hit stays on the shield that took it (the owner, 2026-12-24: "when a shield that we are carrying is shot/hit by
// an enemy it should retain the shot like it would irl, there should be a reset shield option to clear it back to its
// state"): a round's strike (a lead splash and dent on a ballistic one, a star crack on a clear one), a blow's scuff,
// where it struck, on that shield until reset. Kept by shield, in its own frame: picked up again, it still has them.
const shieldMarks = new Map();   // prop -> [{ p: [x,y,z], n: [x,y,z], kind }] in the shield's frame
const SHIELD_MARKS = 60;
let markTex = null;
function markTextures() {
  if (markTex) return markTex;
  const draw = (f) => { const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d'); f(g); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; };
  const dent = draw((g) => {
    const r = g.createRadialGradient(64, 64, 4, 64, 64, 60);
    r.addColorStop(0, 'rgba(40,40,44,1)'); r.addColorStop(0.25, 'rgba(150,150,155,0.95)'); r.addColorStop(0.45, 'rgba(90,90,95,0.7)'); r.addColorStop(1, 'rgba(60,60,60,0)');
    g.fillStyle = r; g.beginPath(); g.arc(64, 64, 60, 0, 7); g.fill();
  });
  const crack = draw((g) => {
    g.strokeStyle = 'rgba(255,255,255,0.9)'; g.lineWidth = 2;
    for (let i = 0; i < 9; i++) { const a = (i / 9) * 6.283 + Math.random() * 0.4; let x = 64, y = 64; g.beginPath(); g.moveTo(x, y); for (let k = 0; k < 4; k++) { x += Math.cos(a + (Math.random() - 0.5) * 0.6) * 15; y += Math.sin(a + (Math.random() - 0.5) * 0.6) * 15; g.lineTo(x, y); } g.stroke(); }
    g.lineWidth = 1.2; for (const rr of [14, 30]) { g.beginPath(); g.arc(64, 64, rr, 0, 7); g.stroke(); }
    g.fillStyle = 'rgba(255,255,255,0.95)'; g.beginPath(); g.arc(64, 64, 5, 0, 7); g.fill();
  });
  const scuff = draw((g) => { g.strokeStyle = 'rgba(200,200,200,0.75)'; g.lineWidth = 2; for (let i = 0; i < 6; i++) { g.beginPath(); g.moveTo(20, 40 + i * 9); g.lineTo(108, 30 + i * 11); g.stroke(); } });
  return (markTex = { dent, crack, scuff });
}
function markMesh(prop, m) {
  const clear = /clear|riot|glass|poly/i.test(prop) && !/ballistic/i.test(prop), T = markTextures();
  const tex = m.kind === 'blow' ? T.scuff : clear ? T.crack : T.dent, size = m.kind === 'blow' ? 0.09 : clear ? 0.13 : 0.05;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, side: THREE.DoubleSide }));
  const nrm = new THREE.Vector3(...m.n);
  mesh.position.fromArray(m.p).addScaledVector(nrm, 0.002);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), nrm); mesh.rotateZ(Math.random() * 6.283);
  mesh.userData.ui = true; mesh.userData.shieldMark = true; mesh.raycast = () => {};
  return mesh;
}
// The node's marks made to match the shield's list (new hits, or a fresh node for the same shield).
function showShieldMarks(prop, node) {
  const list = shieldMarks.get(prop) || [];
  let g = node.userData.marks;
  if (!g || g.parent !== node) { g = new THREE.Group(); g.name = 'shield-marks'; node.add(g); node.userData.marks = g; }
  if (g.children.length > list.length) for (const c of [...g.children]) { g.remove(c); c.geometry.dispose(); c.material.dispose(); }
  for (let i = g.children.length; i < list.length; i++) g.add(markMesh(prop, list[i]));
}
function shieldMark(prop, node, hit, kind) {
  node.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
  const at = node.worldToLocal(hit.point.clone());
  let nrm = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld) : blockRay.ray.direction.clone().negate();
  if (nrm.dot(blockRay.ray.direction) > 0) nrm.negate();   // the face towards the one who struck
  nrm.transformDirection(inv);
  const list = shieldMarks.get(prop) || [];
  list.push({ p: at.toArray(), n: nrm.toArray(), kind });
  if (list.length > SHIELD_MARKS) {   // the oldest goes: drawn again from the list
    list.shift();
    const g = node.userData.marks;
    if (g) for (const c of [...g.children]) { g.remove(c); c.geometry.dispose(); c.material.dispose(); }
  }
  shieldMarks.set(prop, list);
  showShieldMarks(prop, node);
}
function resetShield(prop) {
  shieldMarks.delete(prop);
  for (const x of hands?.held?.values?.() || []) if (x.prop === prop && x.node?.userData.marks) showShieldMarks(prop, x.node);
  for (const x of hands?.loose || []) if (x.prop === prop && x.node?.userData.marks) showShieldMarks(prop, x.node);
}
// A shield shown again (picked up, spawned): its marks back on it.
function shieldMarksTick() {
  if (!shieldMarks.size) return;
  for (const x of hands?.held?.values?.() || []) if (x.node?.userData.block && shieldMarks.has(x.prop) && (x.node.userData.marks?.children.length || 0) !== shieldMarks.get(x.prop).length) showShieldMarks(x.prop, x.node);
}
window.__shieldMarks = (prop) => ({ kept: (shieldMarks.get(prop) || []).length, shown: [...(hands?.held?.values?.() || [])].filter((x) => x.prop === prop).map((x) => x.node.userData.marks?.children.length || 0) });
window.__resetShield = (prop) => resetShield(prop);
window.__ownerBlock = (n) => ownerBlock(n);
// A shield (store: keep_on hand left, slot hand_left; class shield once the store says so, #3910 9067).
const isShield = (p) => p?.item?.class === 'shield' || p?.keep_on?.slot === 'hand_left' || /shield/i.test(p?.item?.def || p?.name || '');
// Which of your hands takes a weapon from the Loadout (the owner, 2026-12-13: sword and shield, pistol and shield,
// or a shield alone): a shield the left, a weapon the right; a hand already holding the other kind keeps it, so a
// sword then a shield are one in each hand, never one put back for the other.
function loadoutHand(p) {
  const L = handIndex('left'), R = handIndex('right');
  const holds = (i) => hands.held.get(vr.gripOf(i));
  const shieldIn = (i) => { const x = holds(i); return !!x && isShield((state?.props || []).find((q) => q.name === x.prop)); };
  if (isShield(p)) return holds(L) && !shieldIn(L) && (!holds(R) || shieldIn(R)) ? R : L;
  return shieldIn(R) && !shieldIn(L) ? L : R;
}
window.__loadoutHand = (name) => { const p = (state?.props || []).find((q) => q.name === name); return p ? (loadoutHand(p) === handIndex('left') ? 'left' : 'right') : null; };
window.__inMyHand = (name) => { const p = (state?.props || []).find((q) => q.name === name); if (!p) return false; const i = loadoutHand(p); spawnProp(p, i, vr.gripOf(i)); return true; };
window.__putAwayMine = () => hands.putAway();
// Tests: a held shield's world box (its upright and face), and its face's way against your hand's pointing.
window.__shieldPose = () => {
  for (const i of [0, 1]) {
    const x = hands.held.get(vr.gripOf(i)); if (x?.node?.userData.item !== 'shield') continue;
    const g = vr.gripOf(i), fwd = new THREE.Vector3(0, 0, -1).transformDirection(g.matrixWorld);
    const n = new THREE.Vector3(...x.node.userData.shield.front).transformDirection(x.node.matrixWorld);
    const head = npcHead(), toHead = head.clone().sub(new THREE.Box3().setFromObject(x.node).getCenter(new THREE.Vector3())).normalize();
    const box = new THREE.Box3().setFromObject(x.node), size = box.getSize(new THREE.Vector3());
    return { hand: i === handIndex('left') ? 'left' : 'right', alongArm: +Math.abs(n.dot(fwd)).toFixed(3), frontAwayFromYou: +(-n.dot(toHead)).toFixed(3), front: n.toArray().map((v) => +v.toFixed(2)), q: x.node.quaternion.toArray().map((v) => +v.toFixed(2)), parentIsGrip: x.node.parent === g, gq: g.getWorldQuaternion(new THREE.Quaternion()).toArray().map((v) => +v.toFixed(2)), hand: g.userData.hand, size: size.toArray().map((v) => +v.toFixed(2)), mid: box.getCenter(new THREE.Vector3()).toArray().map((v) => +v.toFixed(2)), grip: new THREE.Vector3().setFromMatrixPosition(g.matrixWorld).toArray().map((v) => +v.toFixed(2)) };
  }
  return null;
};
window.__heldNow = () => ['left', 'right'].map((k) => { const x = hands.held.get(vr.gripOf(handIndex(k))); return x ? x.prop || x.g.label : null; });
// A gun part (a suppressor, a sight: kind attachment) is no weapon of its own (the owner, #4784 909 and 910: "it should
// not be listed as a weapon itself but rather a component tool for applicable weapons"): it is offered in the menu of
// each gun it fits, put on there, and drawn on that gun in his hand. Which guns: the store's own fits (families, defs)
// when it sends them; else a pistol suppressor on pistols, machine pistols and SMGs, a rifle one on rifles and sniper
// rifles, any other muzzle part on all of those, a sight on any gun with a sight socket but a launcher's.
const isPart = (p) => { const s = partSocket(p); return !!s && s !== 'ammo' && !ammoKind(p); };
// Any gun part (a suppressor, a sight, a mag, an ammo type, a core, a grip, a light): no item of its own to hold, give
// or spawn (the owner, 2026-12-24: "the suppressors, mags, etc all attachments shouldnt be listed as weapons or things
// to spawn"); those with a socket are put on in each gun's menu.
const isAttachment = (p) => p?.item?.kind === 'attachment' || isPart(p);
const partKey = (name) => `fit-${[...String(name)].reduce((h, c) => (Math.imul(h, 33) + c.charCodeAt(0)) >>> 0, 5381).toString(36)}`;
function partFits(part, gun) {
  const sock = partSocket(part), g = gun.item || {};
  if (!sock || !g.weapon || !g.sockets?.[sock]) return false;
  // A sight only where the store gives an optic mount (#3910 10444: no mount, no sight; a gun whose own sight is built
  // in, or that has no rail, takes none).
  if (sock === 'sight' && !g.mounts?.optic) return false;
  // The store's own: components.attachment.fits [{class, socket}], class the gun's weapon.family (#3910 10434).
  const byClass = Array.isArray(part.item?.attachment?.fits) ? part.item.attachment.fits.filter((f) => f?.class) : [];
  if (byClass.length) { const fam = String(g.weapon.family || '').toLowerCase(); return byClass.some((f) => String(f.class).toLowerCase() === fam && (!f.socket || f.socket === sock)); }
  const fits = Array.isArray(part.item?.fits) ? part.item.fits.filter((f) => f && (f.families || f.defs || f.family || f.def)) : [];
  if (fits.length) {
    const fam = String(g.weapon.family || '').toLowerCase(), def = String(g.def || gun.name);
    return fits.some((f) => [].concat(f.defs || f.def || []).includes(def) || [].concat(f.families || f.family || []).map((x) => String(x).toLowerCase()).includes(fam));
  }
  const k = fpsKindOf(gun), n = `${part.item?.def || part.name} ${part.item?.name || ''}`.toLowerCase();
  if (sock === 'sight') return k >= 2 && k <= 8;
  if (/pistol|9mm|smg/.test(n)) return k >= 2 && k <= 4;
  if (/rifle|5\.56|7\.62|\.50|sniper/.test(n)) return k === 6 || k === 7;
  return k >= 2 && k <= 7 && k !== 5;
}
const partsFor = (gun) => (state?.props || []).filter((q) => isPart(q) && partFits(q, gun));
const partOnGun = (gun, part) => !!state?.parts?.[gun.name]?.[partKey(part.name)];
// One part on each socket: a second muzzle part put on takes the first one off.
function setGunPart(gun, part, on) {
  const off = on ? partsFor(gun).filter((q) => q !== part && partSocket(q) === partSocket(part) && partOnGun(gun, q)) : [];
  return off.reduce((pr, q) => pr.then(() => patch({ part: { prop: gun.name, part: partKey(q.name), on: false } })), Promise.resolve())
    .then(() => patch({ part: { prop: gun.name, part: partKey(part.name), on } }))
    .then(() => {
      // Kept here at once too (the state the server sends back may come after the gun is drawn again).
      if (state) { state.parts ||= {}; state.parts[gun.name] = { ...(state.parts[gun.name] || {}), [partKey(part.name)]: on }; for (const q of off) state.parts[gun.name][partKey(q.name)] = false; }
      ownerParts(gun); refitHeld(gun);
    });
}
// The gun's fitted parts, its effects (muzzle, flash, sounds) to the shot and sound code, which read item.worn_parts.
function ownerParts(gun) {
  if (!gun?.item) return [];
  const on = partsFor(gun).filter((q) => partOnGun(gun, q));
  gun.item.worn_parts = [...(gun.item.worn_parts || []).filter((x) => !x.owner), ...on.map((q) => ({ socket: partSocket(q), def: q.name, prop: q.name, owner: true, effects: partEffects(q, partSocket(q)) }))];
  return on;
}
// Its parts drawn on the gun in his hand: made again when one is put on or taken off.
async function fitOwnerGun(gun, obj) {
  const tok = (obj.userData.fitTok = (obj.userData.fitTok || 0) + 1);   // a newer fitting wins over one still loading
  const old = []; obj.traverse((o) => { if (o.userData.ownerPart) old.push(o); });
  for (const o of old) o.parent?.remove(o);
  coverFor(obj, gun.item, 'sight', false);
  for (const q of ownerParts(gun)) {
    const node = partNode(obj, gun.item, partSocket(q));
    coverFor(obj, gun.item, partSocket(q), true);
    if (!node) { report('part', `${gun.name}: no ${partSocket(q)} node for ${q.name}`); continue; }
    try {
      const m = await loadModel(q.name, q.rev), model = m.root.clone(true), holder = new THREE.Group();
      if (obj.userData.fitTok !== tok) return;
      holder.userData.ownerPart = q.name; holder.add(model);
      mountOn(node, holder, model);
    } catch (e) { report('part', `${q.name}: ${e.message}`); }
  }
}
function refitHeld(gun) {
  for (const x of hands.loose) if (x.prop === gun.name) fitOwnerGun(gun, x.node);
  if (vr) vr.lastDrawn = '';
}
window.__loadout = () => loadoutPage().map((x) => x.label);
window.__gunParts = (gun) => { const g = (state?.props || []).find((x) => x.name === gun); return g ? partsFor(g).map((q) => ({ part: q.name, on: partOnGun(g, q) })) : null; };
window.__setGunPart = (gun, part, on) => { const g = (state?.props || []).find((x) => x.name === gun), q = (state?.props || []).find((x) => x.name === part); return g && q ? setGunPart(g, q, on).then(() => true) : Promise.resolve(false); };
window.__heldParts = (gun) => { const x = hands.loose.find((y) => y.prop === gun); const out = []; x?.node.traverse((o) => { if (o.userData.ownerPart) out.push({ part: o.userData.ownerPart, on: o.parent?.name }); }); return out; };
// The page a click came from, shown again when its action is done (a part put on or off): where it is, in place.
// Re-opened after the wait instead, it came out as one more panel when it was a page inside a panel (#4784 973, the
// owner: "two .50 Magnum Pistol interfaces because I added a suppressor") and raised the main menu he had closed
// when the watch's own menu had shut meanwhile ("opening stuff on my watch shouldn't make the main UI open").
function shownAgain(build, title) {
  const sd = sideCtx, wrist = !sd && onWrist(), main = !sd && !wrist && !!vrMenu && !vr?.panelHidden;
  return () => {
    if (vr) vr.lastDrawn = '';
    if (sd) { if (vr?.sides.includes(sd)) showSide(sd); return; }
    if (wrist) { if (onWrist()) showWrist(); return; }
    if (main && vrMenu && !vr?.panelHidden) openMenu(build, title);
  };
}
window.__shownAgain = shownAgain;
// A gun handed to the agent goes with the parts he fitted on it (#4784 977, the owner: "I had a pistol with a
// suppressor and a red dot on it ... when you received it there was no suppressor and no red dot"): his parts are his
// hand's alone, so the agent wears each of them too, and its gun mounts them and fires through them.
function agentTakesGun(p) {
  const parts = partsFor(p).filter((q) => partOnGun(p, q));
  return parts.reduce((pr, q) => pr.then(() => api('POST', '/api/wear', { prop: q.name })), api('POST', '/api/wear', { prop: p.name }));
}
window.__agentTakesGun = (gun) => { const g = (state?.props || []).find((x) => x.name === gun); return g ? agentTakesGun(g).then(() => true) : Promise.resolve(false); };
function weaponMenu(p) {
  const on = (state?.worn || []).includes(p.name), hand = loadoutHand(p);
  return [
    { label: 'In my hand', caption: hand === handIndex('left') ? 'left hand' : 'right hand', fn: () => { spawnProp(p, hand, vr.gripOf(hand)); watchMenuTo(null); } },
    // The parts that fit it (a suppressor, a sight): on it or off.
    ...partsFor(p).map((q) => { const is = partOnGun(p, q); return { label: propLabel(q), image: propThumb(q), caption: is ? 'on this gun' : 'off', on: is,
      fn: () => { const back = shownAgain(() => weaponMenu(p), propLabel(p)); return setGunPart(p, q, !is).then(back).catch((e) => report('part', e.message)); } }; }),
    // Its parts that switch (#3910 9372: the MAC-10's stock out for the SMG hold, its suppressor off).
    ...partsOf(p.item).filter(([, a]) => switchable(a)).map(([k, a]) => {
      const is = partOn(p.name, p.item, k), label = k.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
      return { label, caption: a.clips_when_on ? (is ? 'out: held as an SMG' : 'folded: held as a pistol') : (is ? 'on' : 'off'), on: is,
        fn: () => { const back = shownAgain(() => weaponMenu(p), propLabel(p)); return patch({ part: { prop: p.name, part: k, on: !is } }).then(back).catch((e) => report('part', e.message)); } };
    }),
    // Its installed light and laser (#3910 9566): on by the part's default until switched here.
    ...modsOf(p.item).flatMap((a) => ['light', 'laser'].filter((k) => a.effects[k]).flatMap((k) => {
      const is = modOn(state?.parts, p.name, a, k);
      const col = k !== 'laser' ? [] : [{ label: `Laser colour: ${laserColorName(p.name, a)}`, caption: 'tap: red, green, orange, pink, blue', fn: () => { nextLaserColor(p.name, a); return shownAgain(() => weaponMenu(p), propLabel(p))(); } }];
      return [{ label: modLabel(a, k), caption: is ? 'on' : 'off', on: is,
        fn: () => { const back = shownAgain(() => weaponMenu(p), propLabel(p)); return patch({ part: { prop: p.name, part: modKey(a, k), on: !is } }).then(back).catch((e) => report('part', e.message)); } }, ...col];
    })),
    // Its rounds (a core for an energy gun): standard, or a special kind he has.
    ...(ammoFor(p).length ? [{ label: `Rounds: ${loadedAmmo(p.name) ? propLabel(loadedAmmo(p.name)) : 'Standard'}`, caption: 'tap to load the next kind',
      fn: () => { const list = [null, ...ammoFor(p).map((q) => q.name)], i = list.indexOf(loadedAmmo(p.name)?.name || null); loadAmmo(p.name, list[(i + 1) % list.length]); return shownAgain(() => weaponMenu(p), propLabel(p))(); } }] : []),
    ...(isShield(p) ? [{ label: 'Reset shield', caption: (shieldMarks.get(p.name) || []).length ? `${shieldMarks.get(p.name).length} hits on it: clear them` : 'no hits on it', fn: () => { resetShield(p.name); vrNote('shield', 'shield reset'); return shownAgain(() => weaponMenu(p), propLabel(p))(); } }] : []),
    { label: on ? 'Agent puts it away' : 'Agent holds it', fn: () => (on ? api('POST', '/api/wear', { prop: p.name, off: true }) : agentTakesGun(p)).then(() => { if (onWrist()) showWrist(); }).catch((e) => report('wear', e.message)) },
    { label: 'Back', fn: () => openMenu(loadoutPage, 'Loadout') },
  ];
}
function agentPage() {
  return [
    { label: 'Body', icon: 'agent', caption: state?.avatars?.find((a) => a.id === state.active)?.name?.replace(/ — VRM Avatar$/, '') || '', fn: () => openMenu(bodiesMenu, 'Bodies') },
    agentSizeItem(),   // the agent's settings, not the room's (#4784 615)
    ...choiceItem('mood', 'Mood'), ...choiceItem('idle-pick', 'Standing'), ...switchItem('look', 'Look at me'),
    // Stay by my side (#4784 755): it keeps to your side as you move, until turned off here or by word.
    stayItem(),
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
const standAtMark = window.__standAt;   // (id): stand at a mark; (from, to): what a pointed ray stands on
// tests: what a pointed ray stands on with what was said about it, and a room node's box in the world
window.__standWhy = (from, to) => { const r = new THREE.Raycaster(new THREE.Vector3(...from), new THREE.Vector3(...to).sub(new THREE.Vector3(...from)).normalize()); const why = {}; const h = stageSet.world ? standAt(stageSet.world, r, why) : null; return { at: h ? h.point.toArray().map((v) => +v.toFixed(2)) : null, on: h ? h.object.name || h.object.parent?.name || '' : '', note: why.note || '' }; };
window.__levelNear = (at, r) => { const n = stageSet.world ? levelNear(stageSet.world, new THREE.Vector3(...at), r) : null; return n ? { at: n.hit.point.toArray().map((v) => +v.toFixed(1)), off: +n.off.toFixed(1), on: n.hit.object.name } : null; };
window.__nodeWorldBox = (name) => { stageSet.world?.updateMatrixWorld(true); const o = stageSet.world?.getObjectByName(name); if (!o) return null; const b = new THREE.Box3().setFromObject(o); return { min: b.min.toArray(), max: b.max.toArray() }; };
window.__standAt = (from, to) => { if (typeof from === 'string') return standAtMark(from); const r = new THREE.Raycaster(new THREE.Vector3(...from), new THREE.Vector3(...to).sub(new THREE.Vector3(...from)).normalize()); const h = stageSet.world ? standAt(stageSet.world, r) : null; return h ? h.point.toArray().map((v) => +v.toFixed(2)) : null; };
window.__floorAt = (from, to, feet) => {
  const o = new THREE.Vector3(...from), r = new THREE.Raycaster(o, new THREE.Vector3(...to).sub(o).normalize());
  const h = stageSet.world ? floorAt(stageSet.world, r, feet, vr?.reach?.() || 15) : null;
  return h ? h.point.toArray().map((v) => +v.toFixed(3)) : null;
};
// Move is a switch (#4784: "a toggle so that I can turn it on and then click a few times"): on, each pull of the
// trigger at a floor takes him there, until he turns it off here.
function moveItem() {
  return { label: vr?.moving ? 'Move: on' : 'Move', icon: 'move', on: !!vr?.moving, caption: vr?.moving ? 'point at a floor and pull the trigger; tap to stop' : 'jump to spots you point at',
    fn: () => { vr.moving = !vr.moving; vr.lastDrawn = ''; vrNote('vr_move', vr.moving ? 'move on' : 'move off'); } };
}
// The dungeon of this playthrough: its seed from the page's state (a new one each time it is put up).
// The starship and the forest are made the same way (the owner, 2026-12-23), each from a kit of its own theme
// (kit.json theme: dungeon, the default, or ship) when one is here; the forest from the page's stand-ins until its kit.
// A kit's theme: its own (kit.json theme), else told by its layout (open: a forest) or its id, else a dungeon's.
const kitTheme = (k) => k.theme || (k.layout?.type === 'open' ? 'forest' : /ship|space|star/i.test(k.id || '') ? 'ship' : /haunt|house|manor|mansion/i.test(k.id || '') ? 'haunted' : 'dungeon');
const made = {};
function dungeonSet(name = 'dungeon') {
  const seed = window.__playGuestSeed || state?.dungeon_seed || 1, theme = { starship: 'ship', forest: 'forest', 'haunted-house': 'haunted', safari: 'safari' }[name] || 'dungeon';
  const kit = theme === 'forest' ? null : (state?.kits || []).find((k) => k.format === 'bnb-kit/1' && kitTheme(k) === theme) || null;
  // (The safari only from its kit: there is no stand-in for it.)
  if (theme === 'safari' && !kit) return null;
  const was = made[name];
  if (was?.seed !== seed || was?.kit_id !== (kit?.id || null)) made[name] = theme === 'forest' ? forestDoc(seed) : theme === 'safari' ? safariDoc(seed, kit) : dungeonDoc(seed, { kit, theme });
  return made[name];
}
// Its enemies, waiting in its rooms (a crawl, not waves): one at each of its spots, up to 14, of this run's three to
// five kinds; the boss room's boss. Each stands guard until he comes within 12 m (the boss 16 m) or it is hit.
async function fillDungeon(doc) {
  if (doc?.kind !== 'dungeon' || doc.theme === 'safari' || !npcs) return;
  await npcs.ready?.();
  const all = [...npcs.defs.values()].filter((d) => d.kind !== 'target' && !d.flies);
  // The kit's own enemies when it names them and they are here; else any on the page.
  const named = doc.enemies ? all.filter((d) => doc.enemies.includes(d.id) && !d.boss) : [];
  const kinds = dungeonCast(doc.seed, (named.length >= 2 ? named : all.filter((d) => !d.boss && !(doc.bosses || []).includes(d.id))).map((d) => d.id));
  if (!kinds.length) { report('dungeon', 'no enemies on this page to fill it'); return; }
  npcs.clear();
  const w = stageSet.world, r = (k) => ((doc.seed * 2654435761 + k * 40503) >>> 0) % 1000 / 1000;
  // Spread through the dungeon, start to boss: every k-th spot by its depth, not the first 14 by the start.
  const byDepth = [...doc.spawns].sort((a, b) => (a.depth ?? 0) - (b.depth ?? 0)), k0 = Math.max(1, byDepth.length / 14);
  const spots = Array.from({ length: Math.min(14, byDepth.length) }, (_, i) => byDepth[Math.floor(i * k0 + r(i + 300) * (k0 - 1))]).filter(Boolean);
  let made = 0;
  for (const [k, s] of spots.entries()) {
    if (stageSet.doc !== doc) return;
    const id = kinds[Math.floor(r(k) * kinds.length)];
    try { const n = await npcs.spawn(id, new THREE.Vector3(...s.position), r(k + 99) * Math.PI * 2); if (n) { n.guard = 12; made++; } } catch (e) { report('dungeon', `${id}: ${e.message}`); }
  }
  // The boss: the kit's (over 3 m tall: only in the boss room, kept there), else a boss here.
  const bossList = doc.bosses ? [...npcs.defs.values()].filter((d) => doc.bosses.includes(d.id)) : all.filter((d) => d.boss);
  const bossDef = bossList.length ? bossList[Math.floor(r(8) * bossList.length)] : null;
  const bs = doc.boss_spawns?.[0];
  if (bs) {
    const id = bossDef?.id || kinds[0];
    try { const n = await npcs.spawn(id, new THREE.Vector3(...bs.position), 0); if (n) { n.guard = 16; n.dungeonBoss = true; if (doc.boss_room) n.leash = { cells: doc.boss_room }; } } catch (e) { report('dungeon', `boss ${id}: ${e.message}`); }
  }
  dungeonRun = { seed: doc.seed, kinds, made, boss: bossDef?.id || kinds[0], pieces: doc.pieces };
  report('dungeon', `seed ${doc.seed}: ${doc.pieces} pieces, ${made} enemies of ${kinds.join(', ')}, boss ${dungeonRun.boss}`);
  watchNotice?.('info', `A new dungeon: ${made} enemies waiting, a ${dungeonRun.boss.replace(/-/g, ' ')} at the end`);
}
let dungeonRun = null;
// The safari ride (#3910 10457/10600): the jeep at the camp, he at its wheel and the agent beside him on its gun, the
// two kept in it to the end (his Get out is held; a wreck still throws them out). Along the track, each ambush springs
// as the jeep comes level with it: enemies of its kind (out of the grass, off the rocks, out of the water, from the
// air) come for the jeep. At the lodge its boss, round the loop until it is down: the ride won, the time kept.
let safariRun = null;
const SAFARI_BEST = 'avatarx.safari.best';
async function startSafari(doc) {
  const kit = stageSet.kitOf?.(doc.kit_id), plan = kit && safariRide(doc.seed, kit);
  if (!plan || stageSet.doc !== doc) return;
  safariRun = { doc, plan, k: 0, t: 0, sprung: new Set(), live: new Set(), boss: null, phase: 'boarding', next: 0, kills: 0, queue: [], busy: false };
  await npcs.ready?.();
  npcs.clear();
  const name = doc.safari?.vehicle || 'vehicle-quarter-ton-4x4';
  for (let i = 0; i < 40 && !renderer.xr.isPresenting; i++) await new Promise((r) => setTimeout(r, 500));
  if (stageSet.doc !== doc || safariRun?.doc !== doc) return;
  if (!(state?.props || []).some((x) => x.name === name)) { report('safari', `no ${name} on this page`); watchNotice('alert', 'The safari needs the jeep from the store'); safariRun = null; return; }
  if (!vehicle.shown) await spawnStoreVehicle(name, 4.5);
  if (!vehicle.shown) { report('safari', 'no room for the jeep at the camp'); safariRun = null; return; }
  // On the camp's own spot, facing down the track (its place ahead of him is only near it).
  const sv = doc.safari, w = stageSet.world, sp = vehicle.g?.parent;
  if (sv && w && sp) {
    const f = THREE.MathUtils.degToRad(sv.facing_deg || 0), A = w.localToWorld(new THREE.Vector3(sv.at[0], sv.at[1] + 0.3, sv.at[2])), B = w.localToWorld(new THREE.Vector3(sv.at[0] + Math.sin(f) * 5, sv.at[1] + 0.3, sv.at[2] + Math.cos(f) * 5));
    const a = sp.worldToLocal(A.clone()), b = sp.worldToLocal(B.clone());
    vehicle.putAt(A, Math.atan2(-(b.x - a.x), -(b.z - a.z)));
  }
  if (!vehicle.driving) vehicle.board(0);
  setTimeout(() => { if (safariRun?.doc === doc) { const g = agentGun(true); if (!g.ok) rideAlong(true); } }, 1200);
  // (The enemies of every ambush kind, ready before the first comes.)
  const ids = [...new Set(Object.values(plan.kinds).flatMap((k) => k.npcs || []))].filter((id) => npcs.defs.has(id));
  // (Ready before the first comes: a model first drawn mid-ride froze it a second.) Up to 25 s, he told meanwhile.
  fps?.toast('Safari: getting the bush ready…', 4000);
  await Promise.race([npcs.warmUp(ids).catch(() => {}), new Promise((r) => setTimeout(r, 25000))]);
  if (safariRun?.doc !== doc) return;
  safariRun.phase = 'ride'; safariRun.t = 0;
  fps?.toast('Safari: drive the track to the old lodge. Things will come up: shoot them.', 6000);
  watchNotice('alert', 'Safari: to the old lodge');
  vrNote('safari', `seed ${doc.seed}: ${plan.spans.length} pieces, ${plan.ambushes.length} ambushes`);
}
// Who comes from an ambush of this kind: the kit's list for it that is on this page, else any enemy here that fits it
// (fliers from the air, swimmers from the water, the rest over the ground).
function safariCast(kind) {
  const all = [...npcs.defs.values()].filter((d) => d.kind !== 'target' && !d.boss && !(d.height_m > 4));
  const K = safariRun.plan.kinds, named = ((K[kind] || (kind === 'air' ? K.flyers || K.air : null))?.npcs || []).filter((id) => npcs.defs.has(id));
  if (named.length) return named;
  const air = kind === 'air' || kind === 'flyers', fits = all.filter((d) => (air ? d.flies : kind === 'water' ? d.habitat === 'water' || d.habitat === 'amphibious' : !d.flies && d.habitat !== 'water'));
  return (fits.length ? fits : all.filter((d) => !d.flies)).map((d) => d.id);
}
async function safariSpring(a) {
  const ids = safariCast(a.kind); if (!ids.length) return;
  const n = Math.min(a.max, Math.max(1, 8 - [...safariRun.live].filter((x) => !x.dead).length));
  for (let i = 0; i < n; i++) {
    const id = ids[Math.floor(Math.random() * ids.length)], ang = Math.random() * Math.PI * 2, d = Math.random() * a.spread;
    const at = new THREE.Vector3(a.at[0] + Math.cos(ang) * d, a.at[1] + (a.kind === 'air' || a.kind === 'flyers' ? 8 : 0), a.at[2] + Math.sin(ang) * d);
    try { const nn = await npcs.spawn(id, at, THREE.MathUtils.degToRad(a.facing_deg)); if (nn && safariRun) { nn.safari = a.id; safariRun.live.add(nn); } } catch (e) { report('safari', `${id}: ${e.message}`); }
  }
}
async function safariBoss() {
  const r = safariRun, P = r.plan.path, bs = r.doc.boss_spawns?.[0] || { position: P[P.length - 1] };
  const kit = stageSet.kitOf?.(r.doc.kit_id), named = (kit?.attack_mode?.bosses || []).filter((id) => npcs.defs.has(id));
  const pool = named.length ? named : [...npcs.defs.values()].filter((d) => d.boss && !d.flies).map((d) => d.id);
  const id = pool.length ? pool[Math.floor(Math.random() * pool.length)] : safariCast('ground_rush')[0];
  if (!id) { r.boss = { dead: true }; return; }
  try { const n = await npcs.spawn(id, new THREE.Vector3(...bs.position), 0); if (n) { n.safariBoss = true; r.boss = n; watchNotice('alert', `At the lodge: ${npcTitle(id)}`); fps?.toast(`The lodge: ${npcTitle(id)}! Circle and shoot it down`, 5000); } } catch (e) { report('safari', `boss ${id}: ${e.message}`); r.boss = { dead: true }; }
}
function safariEnd(how) {
  const r = safariRun; if (!r) return; safariRun = null;
  const s = +r.t.toFixed(1);
  if (how === 'won') {
    let best = 0; try { best = +localStorage.getItem(SAFARI_BEST) || 0; } catch { /* */ }
    const better = !best || s < best; if (better) try { localStorage.setItem(SAFARI_BEST, String(s)); } catch { /* */ }
    const t = `Safari done: ${courseFmt(s)}, ${r.kills} down${better ? (best ? ` · new best (was ${courseFmt(best)})` : ' · best') : ` · best ${courseFmt(best)}`}`;
    fps?.toast(t, 8000); watchNotice('alert', t); vrNote('safari', t);
  } else if (how === 'lost') { const t = 'Safari over: the jeep is done for'; fps?.toast(t, 6000); watchNotice('alert', t); vrNote('safari', t); }
  if (how) fightNote(`safari_${how}`, { by: 'owner', time_s: s });
}
function safariTick(dt) {
  const r = safariRun; if (!r) return;
  if (stageSet.doc !== r.doc) { safariRun = null; return; }
  if (r.phase !== 'ride') return;
  r.t += dt;
  for (const n of r.live) if (n.dead || !npcs.live.includes(n)) { r.live.delete(n); if (n.dead) r.kills++; }
  if (vehicle.wrecked || (npcs.health != null && npcs.health <= 0)) { safariEnd('lost'); return; }
  r.next -= dt; if (r.next > 0 || !vehicle.shown || !stageSet.world) return;
  r.next = 0.25;
  // How far along: the nearest point of the path a little behind to well ahead of the last.
  const at = stageSet.world.worldToLocal(vehicle.g.getWorldPosition(new THREE.Vector3())), P = r.plan.path;
  let bestK = r.k, bestD = Infinity;
  for (let k = Math.max(0, r.k - 6); k < Math.min(P.length, r.k + 60); k++) { const d = (P[k][0] - at.x) ** 2 + (P[k][2] - at.z) ** 2; if (d < bestD) { bestD = d; bestK = k; } }
  if (bestD < 30 * 30) r.k = Math.max(r.k, bestK);
  for (const a of r.plan.ambushes) if (!r.sprung.has(a.id) && r.k >= a.spring - 4) { r.sprung.add(a.id); r.queue.push(a); }
  // One ambush at a time, while fewer than 8 are up; one he has left well behind is let go.
  if (!r.busy && r.queue.length) {
    while (r.queue.length && r.queue[0].spring < r.k - 40) r.queue.shift();
    const up = [...r.live].filter((n) => !n.dead).length, a = r.queue[0];
    if (a && up < 8) { r.queue.shift(); r.busy = true; safariSpring(a).finally(() => { if (safariRun === r) r.busy = false; }); }
  }
  if (!r.boss && r.k >= r.plan.bossFrom && !r.busy) { r.boss = { pending: true }; r.busy = true; safariBoss().finally(() => { if (safariRun === r) r.busy = false; }); }
  if (r.boss && !r.boss.pending && (r.boss.dead || (r.boss.def && !npcs.live.includes(r.boss)))) safariEnd('won');
}
const safariHolds = () => !!safariRun && safariRun.phase === 'ride' && !vehicle.wrecked;
window.__safari = () => (safariRun ? { phase: safariRun.phase, k: safariRun.k, of: safariRun.plan.path.length, t: +safariRun.t.toFixed(1), sprung: safariRun.sprung.size, ambushes: safariRun.plan.ambushes.length, live: [...safariRun.live].filter((n) => !n.dead).length, kills: safariRun.kills, boss: safariRun.boss ? (safariRun.boss.def?.id || (safariRun.boss.pending ? 'coming' : 'none')) : null, bossFrom: safariRun.plan.bossFrom } : null);
window.__safariPlan = () => (safariRun ? safariRun.plan : null);
window.__safariEnd = (how) => safariEnd(how);
window.__roomDoc = (n) => { try { const d = dungeonSet(n); return d ? { id: d.id, pieces: d.pieces } : null; } catch (e) { return { error: String(e?.stack || e).slice(0, 600) }; } };
window.__safariJump = (k) => { if (safariRun) safariRun.k = k; };
window.__dungeon = () => ({ run: dungeonRun, doc: stageSet.doc?.kind === 'dungeon' ? { seed: stageSet.doc.seed, pieces: stageSet.doc.pieces, spawns: stageSet.doc.spawns.length, boss: stageSet.doc.boss_spawns } : null });
function roomTitle(id = state?.background) {
  return GENERATED.includes(id) ? `${{ dungeon: 'Dungeon', starship: 'Starship', forest: 'Forest', 'haunted-house': 'Haunted House', safari: 'Safari ride' }[id]} (new each time)` : id === 'nebula' ? 'Nebula' : (state?.sets || []).find((x) => x.id === id)?.title || stageSet.doc?.title || id || 'none';
}
// Every room, the one he is in first.
// One room asked for at a time, and the last asked for wins (the owner, 2026-12-25: on a stalled page fifty taps on
// rooms each went through in turn afterwards, one room after another every two seconds, each load stalling it more).
let roomWant = null, roomGoing = false;
async function roomTo(id) {
  // Seen at once, on the watch and in front of him: the tap took (he tapped one room 14 times, 2026-12-25).
  if (roomWant !== id) { watchNotice('info', `Going to ${roomTitle(id)}…`); vr?.flashText?.(`Loading ${roomTitle(id)}…`); }
  roomWant = id;
  if (roomGoing) return;
  roomGoing = true;
  try {
    await new Promise((ok) => setTimeout(ok, 400));
    while (roomWant && roomWant !== state?.background) {
      const w = roomWant;
      await patch({ background: w }).catch((e) => addMsg('error', e.message));
      if (roomWant === w) break;
    }
  } finally { roomGoing = false; roomWant = null; }
}
window.__roomTo = roomTo;
function roomsPage() {
  const ids = [...(state?.sets || []).map((x) => x.id), ...GENERATED.filter((id) => id !== 'safari' || (state?.kits || []).some((k) => kitTheme(k) === 'safari')), 'nebula'], here = state?.background;
  return [here, ...ids.filter((x) => x !== here).sort(byName((id) => roomTitle(id)))].filter(Boolean).map((id) => ({ label: id === here && GENERATED.includes(id) ? `New ${id.replace('-', ' ')}` : roomTitle(id), icon: 'room', on: id === here,
    // In a made one, pressing it again makes a new one.
    caption: id === here ? (GENERATED.includes(id) ? 'you are here; press for a new one' : 'you are here') : '', fn: () => { if (id !== state.background || GENERATED.includes(id)) { vrNote('room_by_watch', `${roomTitle(id)} -> ${id}`); roomTo(id); } } }));
}
// The places in this room to go to: every mark with a name (a seat, a deck, a lobby, a floor), by its label.
function ownerPlaces() {
  const doc = stageSet.doc; if (!doc) return [];
  const name = (m) => doc.labels?.[m.id]?.label || m.uses?.label || m.floor?.label || m.id.replace(/[-_]+/g, ' ');
  const seen = new Set();
  return doc.marks.filter((m) => !String(m.id).startsWith('@') && !m.place).map((m) => ({ mark: m.id, label: name(m) }))
    .filter((p) => !seen.has(p.label) && seen.add(p.label));
}
// He goes there, and the agent comes to his side (a seat he takes is his; it stands by him).
function goPlace(mark) {
  if (roomUse?.mark === mark && roomUse.seat != null) useRoom('none');
  takeSeat(mark); vrNote('seat', `you: ${mark} (watch)`);
  setTimeout(() => { if (renderer.xr.isPresenting) { const r = walkToOwner(null, false, true); vrNote('walk', r.note); } }, 700);
}
function placesPage() {
  return [...ownerPlaces()].sort(byName((p) => p.label)).map((p) => ({ label: p.label, on: ownerSeat === p.mark, fn: () => goPlace(p.mark) }));
}
window.__roomsPage = () => roomsPage().map((x) => ({ label: x.label, on: x.on }));
window.__roomPage = () => roomPage().map((x) => x.label);
window.__placesPage = () => placesPage().map((x) => ({ label: x.label, on: x.on }));
window.__goPlace = (label) => { const p = ownerPlaces().find((x) => x.label === label || x.mark === label); if (!p) return false; goPlace(p.mark); return true; };
window.__ground = () => ({ rig: vr?.rig?.getWorldPosition(new THREE.Vector3()).y ?? null, seat: ownerSeat, eyes: seatEyes });
function roomPage() {
  return [
    // The room he is in, on top (#4784: "the room menu should also list the current room at the top"), then every
    // room to pick from and the places in this one to go to, both of you (#4784: "a set of in-map locations that I
    // can click and go to"; "move around using the room list on the watch, but all there is is next room").
    { label: `Here: ${roomTitle()}`, icon: 'room', caption: 'the room you are in', on: true, fn: () => openMenu(() => roomsPage(), 'Rooms') },
    ...(state?.sets?.length ? [{ label: 'All rooms', icon: 'room', caption: `${state.sets.length + 1} to pick from`, fn: () => openMenu(() => roomsPage(), 'Rooms') }] : []),
    ...(ownerPlaces().length ? [{ label: 'Places', icon: 'move', caption: `${ownerPlaces().length} here: both of you go`, fn: () => openMenu(() => placesPage(), 'Places') }] : []),
    ...(state?.sets?.length ? [{ label: 'Next room', icon: 'room', fn: nextRoom }] : []),
    ...(floorPlaces().length ? [{ label: 'Floors', icon: 'room', caption: 'go up or down', fn: () => openMenu(() => floorsPage(), 'Floors') }] : []),
    ...choiceItem('background', 'Background'), ...clickItem('reload-room', 'Reload room'),
    moveItem(),
    ...levelItems('amb-vol', 'Room sound'), ...switchItem('amb-mute', 'Mute room sound'),
    ...clickItem('music-toggle', 'Music: pause/play'), ...levelItems('music-vol', 'Music'),
    ...clickItem('film-toggle', 'Film: pause/play'), ...levelItems('film-vol', 'Film'),
  ];
}
// Report a problem, on the watch and the panel: one press on what kind of problem it was sends it.
function problemMenu() {
  return [...PROBLEMS, 'Something else went wrong'].map((label) => ({ label, icon: 'bell', caption: 'send now', fn: () => { reportProblem(label); watchMenuTo(null); } }));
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
// A menu pinned in the room and left behind (he moved on, it is out of reach): the watch brings it back over itself
// rather than closing a menu he cannot see (#4784 795: pinned, then 300 m away with Move on).
function clickWatch(how) {
  const open = !!wr()?.wristMenu;
  if (open && !HOLO && vr?.pinned && renderer.xr.isPresenting) {
    const head = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld);
    if (vr.wpanel.getWorldPosition(new THREE.Vector3()).distanceTo(head) > 2.5) { vr.togglePin(); report('watch_hud', `brought back from its pin (${how})`); return; }
  }
  if (open) watchMenuTo(null); else openWatchMenu();
  report('watch_hud', `${open ? 'closed' : 'opened'} (${how})`);
}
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
const WATCH_STYLES = { card: 'agent card', fan: 'holo fan', ring: 'ring', tiles: 'tiles' };
const styleCaption = () => `${WATCH_STYLES[watchStyle()] || watchStyle()}${HOLO && holoGame.key ? ` in ${holoGame.name || 'this game'}` : ''}`;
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
    agentSizeItem(),
    { label: `Watch bigger (${st.size.toFixed(1)}x)`, fn: () => set({ size: Math.min(1.6, st.size + 0.15) }) },
    { label: 'Watch smaller', fn: () => set({ size: Math.max(0.7, st.size - 0.15) }) },
    // The menu and its panels (also by dragging the menu's bottom-right corner).
    { label: `Menu bigger (${Math.round(uiScale() * 100)}%)`, fn: () => setUiScale(uiScale() + 0.1) },
    { label: 'Menu smaller', fn: () => setUiScale(uiScale() - 0.1) },
    { label: 'Trim', caption: { chrome: 'chrome', black: 'black', lime: 'lime green', color: 'your colour' }[st.trim || 'chrome'], fn: () => { const k = ['chrome', 'black', 'lime', 'color']; set({ trim: k[(k.indexOf(st.trim || 'chrome') + 1) % k.length] }); } },
    { label: 'Color', caption: st.color, fn: () => set({ color: WATCH_COLORS[(WATCH_COLORS.indexOf(st.color) + 1) % WATCH_COLORS.length] }) },
    { label: 'Style', caption: styleCaption(), fn: nextStyle },
    weatherItem(),
    { label: 'Back', fn: () => openMenu(() => homeItems('wrist')) },
  ];
}
// An alert of the page's own (a photo saved): kept with the others.
function watchNotice(kind, text) { api('POST', '/api/notices', { kind, text }).catch(() => {}); }
function onNotice(e) {
  if (e.notice) {
    watchNotices = [e.notice, ...watchNotices.filter((n) => n.id !== e.notice.id)].slice(0, 20); watch.unread = e.unread ?? watch.unread + 1; watch.draw(true);
    // Never opened by itself (the owner, 2026-12-12: "the notification panel opened on its own ... only should open
    // when I click on it"): the count and the badge show it; a list already open takes the new one in.
    if (vr?.projection && !noticeOpen) showNotices();
    if (onWrist()) showWrist();
  }
}
window.__watchMenu = () => openWatchMenu();
window.__watchHud = () => { if (!vr) return null; const w = watch.root?.getWorldPosition(new THREE.Vector3()), d = (o) => w ? +o.getWorldPosition(new THREE.Vector3()).distanceTo(w).toFixed(3) : null; return { hud: vr.wpanel.visible, hudFromWatch: d(vr.wpanel), panelFromWatch: d(vr.panel), panelScale: vr.panel.scale.x, main: vrMenu ? vrMenu.items.map((x) => x.label).slice(0, 3) : null }; };
window.__watchWake = (look) => { const w = watch.root; if (!w) return null; w.updateMatrixWorld(true); const at = w.getWorldPosition(new THREE.Vector3()), n = new THREE.Vector3(0, 1, 0).transformDirection(w.matrixWorld);
  const c = new THREE.PerspectiveCamera(70, 1, 0.01, 50); c.position.copy(at).addScaledVector(n, 0.35); if (look) c.lookAt(at); else c.lookAt(at.clone().addScaledVector(n, 2)); c.updateMatrixWorld(true);
  const side = watch.settings.wrist === 'right' ? 'right' : 'left'; for (let i = 0; i < 40; i++) watch.step(ownerBody?.vrm || null, vr?.gripOf(handIndex(side)) || null, c.position.clone(), c, 0.05); return { awake: watch.awake, level: +watch.level.toFixed(2) }; };
window.__watchObj = () => watch;
window.__watchOpen = (label) => { const sdt = vr?.sides[vr.sides.length - 1], si = (sdt?.menu?.items || []).find((x) => x.label.startsWith(label)); if (si) { si.fn(); return true; } const w = (vr?.wristMenu?.items || []).find((x) => x.label.startsWith(label)); if (w) menuSurface = 'wrist'; const it = w || vrMenu?.items?.find((x) => x.label.startsWith(label)); if (!it) return false; it.fn(); return true; };
window.__wristNav = (k) => { if (vr?.sides.length) { const sd = vr.sides[vr.sides.length - 1]; if (k === 'home') { while (vr.sides.length) vr.removeSide(vr.sides[0]); } else if (k === 'back') { if (sd.nav?.back) sd.nav.back(); else sd.nav.close(); return true; } else if (sd.nav?.[k]) { sd.nav[k](); return true; } } const f = vr?.wristNav?.[k]; if (typeof f !== 'function') return false; menuSurface = 'wrist'; f(); return true; };
window.__wristCards = () => vr && vr.wcardList.map((c) => ({ label: c.b.label, z: c.pos[2], ry: +c.rot[1].toFixed(2) }));
window.__sides = () => vr && vr.sides.map((sd) => ({ title: sd.menu?.title || '', items: (sd.menu?.items || []).map((x) => x.label), at: sd.mesh.getWorldPosition(new THREE.Vector3()).toArray().map((x) => +x.toFixed(3)), held: !!sd.held }));
window.__sideTop = () => vr?.sides[vr.sides.length - 1] || null;
window.__wristPage = () => vr && vr.sides.length ? (() => { const sd = vr.sides[vr.sides.length - 1]; return { page: sd.page, title: sd.menu?.title || '', items: (sd.menu?.items || []).map((x) => x.label), depth: sd.stack.length + 1, panelHidden: !!vr.panelHidden, side: vr.sides.length }; })() : vr && { page: vr.wPage, title: vr.wristMenu?.title || '', items: (vr.wristMenu?.items || []).map((x) => x.label), depth: wristStack.length, panelHidden: !!vr.panelHidden };
window.__wristButtonAt = (label, own) => { const sdt = own ? null : vr?.sides[vr.sides.length - 1], sb = sdt?.buttons.find((x) => x.label.startsWith(label)); if (sb) { const p = sdt.mesh, W = p.geometry.parameters.width, H = p.geometry.parameters.height; p.updateMatrixWorld(true); return p.localToWorld(new THREE.Vector3(((sb.x + sb.w / 2) / 560 - 0.5) * W, (0.5 - (sb.y + sb.h / 2) / 720) * H, 0)).toArray(); } const p = vr?.wpanel, b = vr?.wbuttons.find((x) => x.label.startsWith(label)); if (!p || !b) return null; const card = vr.wcards?.children.find((m) => m.userData.label === b.label); if (card) { card.updateMatrixWorld(true); return card.getWorldPosition(new THREE.Vector3()).toArray(); } const W = p.geometry.parameters.width, H = p.geometry.parameters.height, c = p.material.map.image; p.updateMatrixWorld(true); return p.localToWorld(new THREE.Vector3(((b.x + b.w / 2) / c.width - 0.5) * W, (0.5 - (b.y + b.h / 2) / c.height) * H, 0)).toArray(); };
window.__panelButtonAt = (label) => { const p = vr?.panel, b = vr?.buttons.find((x) => x.label.startsWith(label)); if (!p || !b || !p.visible) return null; const W = p.geometry.parameters.width, H = p.geometry.parameters.height, c = p.material.map.image; p.updateMatrixWorld(true); return p.localToWorld(new THREE.Vector3(((b.x + b.w / 2) / c.width - 0.5) * W, (0.5 - (b.y + b.h / 2) / c.height) * H, 0)).toArray(); };
window.__panelItems = () => vr && !vr.panelHidden ? vr.buttons.map((b) => b.label) : null;
window.__openLoadoutSide = () => !!openSide('Loadout', asBuild(loadoutPage));   // tests: the Loadout page out as a watch panel
window.__wristMenu = () => vr?.wristMenu && vr.wristMenu.items.map((c) => c.label);
window.__watch = () => watch.root && { on: watch.on, shown: watch.root.visible, awake: watch.awake, level: +watch.level.toFixed(2), unread: watch.unread, settings: watch.settings, at: watch.root.getWorldPosition(new THREE.Vector3()).toArray().map((x) => +x.toFixed(3)), face: !!watch.face, drawn: watch.drawn };
window.__ownerBodyVrm = () => ownerBody?.vrm || null;
// Tests: how a body is posed: its thigh's drop (hip to knee, about 0 seated, -0.4 m standing or in the rest pose) and
// its upper arm's (about 0 with the arms straight out: the rest pose, a T).
window.__poseOf = (who) => {
  const v = who === 'owner' ? ownerBody?.vrm : vrm; if (!v?.humanoid) return null;
  const P = (n) => v.humanoid.getNormalizedBoneNode(n)?.getWorldPosition(new THREE.Vector3());
  const hip = P('leftUpperLeg'), knee = P('leftLowerLeg'), sh = P('leftUpperArm'), el = P('leftLowerArm');
  if (!hip || !knee || !sh || !el) return null;
  return { thigh: +(knee.y - hip.y).toFixed(2), arm: +(el.y - sh.y).toFixed(2), clip: who === 'owner' ? (ownerBody.seat ? `${ownerBody.seat.clip} mixer ${!!ownerBody.mixer}` : 'not seated') : motion?.idleName || null };
};
window.__RayC = THREE.Raycaster;   // tests: a ray of their own
window.__dropOwnerBody = () => ownerBody?.drop();
// Tests: a small loose thing let go at a world point (falling from rest), and where it is now.
window.__dropTest = (at) => {
  const room = stageSet.group || scene, m = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshBasicMaterial({ color: 0xff00ff }));
  m.name = `droptest-${Math.random().toString(36).slice(2, 7)}`; room.add(m); room.updateMatrixWorld(true);
  m.position.copy(room.worldToLocal(new THREE.Vector3(...at)));
  hands.flying.push({ g: { label: 'test box', loose: true, home: false }, node: m, v: new THREE.Vector3(), spin: new THREE.Vector3(), r: 0.05, rest: 0, t: 0, k: { bounce: 0.35, gravity: 1, drag: 0.05, ball: false } });
  return m.name;
};
window.__dropWhere = (name) => { const o = (stageSet.group || scene).getObjectByName(name); if (!o) return null; const f = hands.flying.find((x) => x.node === o); return { at: o.getWorldPosition(new THREE.Vector3()).toArray().map((v) => +v.toFixed(2)), resting: !f || f.rest > 0 }; };
window.__hitsDown = (at, n = 5) => { const r = new THREE.Raycaster(new THREE.Vector3(...at), new THREE.Vector3(0, -1, 0), 0, 6); return r.intersectObject(stageSet.group, true).filter((q) => q.face).slice(0, n).map((q) => ({ y: +q.point.y.toFixed(2), name: q.object.name, vis: q.object.visible, ny: +q.face.normal.clone().transformDirection(q.object.matrixWorld).y.toFixed(2), side: q.object.material?.side, skinned: !!q.object.isSkinnedMesh })); };
window.__groundTop = (at) => { const r = new THREE.Raycaster(new THREE.Vector3(at[0], at[1] + 3, at[2]), new THREE.Vector3(0, -1, 0), 0, 6); const h = r.intersectObject(stageSet.group, true).find((q) => q.face && q.object.visible && !q.object.isSkinnedMesh && !/^droptest/.test(q.object.name)); return h ? +h.point.y.toFixed(2) : null; };
window.__watchShot = async () => { if (!watch.root) return null; const at = watch.root.getWorldPosition(new THREE.Vector3()), up = new THREE.Vector3(0, 1, 0).transformDirection(watch.root.matrixWorld);
  const c = new THREE.PerspectiveCamera(30, 4 / 3, 0.01, 50); c.position.copy(at).addScaledVector(up, 0.2); c.up.set(1, 0, 0).transformDirection(watch.root.matrixWorld); c.lookAt(at.clone().addScaledVector(up, 0.03)); c.updateMatrixWorld(true);
  return (await shooter.photo(c, { by: 'owner' })).meta; };
window.__watchShot = ((shot) => async (far = 0) => { if (!far) return shot(); const at = watch.root.getWorldPosition(new THREE.Vector3()), up = new THREE.Vector3(0, 1, 0).transformDirection(watch.root.matrixWorld), along = new THREE.Vector3(1, 0, 0).transformDirection(watch.root.matrixWorld);
  const c = new THREE.PerspectiveCamera(40, 4 / 3, 0.01, 50); c.position.copy(at).addScaledVector(up, far * 0.7).addScaledVector(new THREE.Vector3().crossVectors(along, up), far * 0.7); c.lookAt(at.clone().addScaledVector(along, 0.06)); c.updateMatrixWorld(true);
  return (await shooter.photo(c, { by: 'owner' })).meta; })(window.__watchShot);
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
window.__weaponTalkOf = (clip, prop) => propWeaponTalk(clip, prop);
// The gun in his hand: how its barrel and its sight line up with his pointing ray, its stock state, where its grip is.
window.__heldGun = (i = 1) => {
  const g = vr.gripOf(i), o = hands.held.get(g)?.node, ray = vr.rayOf?.(i) || o?.userData.aimRay, f = o?.userData.gunFrame;
  if (!o || !f || !ray) return null;
  const q = o.getWorldQuaternion(new THREE.Quaternion()), rq = ray.getWorldQuaternion(new THREE.Quaternion());
  const aim = f.aim.clone().applyQuaternion(q), up = f.up.clone().applyQuaternion(q);
  const st = o.getObjectByName('stock');
  return { along: aim.dot(new THREE.Vector3(0, 0, -1).applyQuaternion(rq)), up: up.dot(new THREE.Vector3(0, 1, 0).applyQuaternion(rq)), grip_off_m: f.grip.getWorldPosition(new THREE.Vector3()).distanceTo(g.getWorldPosition(new THREE.Vector3())), stock: st ? st.visible : null };
};
window.__propInHand = (name, i = 1) => { const p = (state?.props || []).find((q) => q.name === name); if (!p) return false; spawnProp(p, i, vr.gripOf(i)); return true; };
window.__toyInHand = (id, i = 1) => { const toy = makeToy(id, toyCtx); return !!(toy && hands.spawn(i, vr.gripOf(i), toy.obj, toy.label, toy)); };
window.__trigger = (i = 1, on = true) => hands.use(vr.gripOf(i), on);
window.__fxProps = () => motion?.props;
window.__heldNode = (i = 1) => hands.held.get(vr.gripOf(i))?.node || null;
// The Things menu in VR: the page's toys and every store prop this agent has, into the hand that pressed.
// Lists by name, A to Z (the owner, 2026-12-21: "alphabetize the things and rooms, weapon menus").
const byName = (f) => (a, b) => String(f(a) || '').localeCompare(String(f(b) || ''), undefined, { sensitivity: 'base', numeric: true });
function thingsMenu(page = 0) {
  const props = (state?.props || []).filter((p) => p.name !== 'chair' && p.name !== 'desk' && !isAttachment(p) && p.item?.kind !== 'vehicle' && !isTurret(p)).sort(byName(propLabel));
  const per = onWatchList() ? 999 : 8, pages = Math.max(1, Math.ceil(props.length / per));
  const into = (fn) => () => fn(vr.lastHand ?? 1, vr.gripOf(vr.lastHand ?? 1));
  const items = [
    ...(page === 0 ? [...TOYS].sort(byName((t) => t.label)).map((t) => ({ label: t.label, image: toyThumb(t), fn: into((i, grip) => { const toy = makeToy(t.id, toyCtx); if (toy) hands.spawn(i, grip, toy.obj, toy.label, toy); }) })) : []),
    ...props.slice(page * per, page * per + per).map((p) => ({ label: propLabel(p), image: propThumb(p), fn: into((i, grip) => spawnProp(p, i, grip)) })),
    ...(page === 0 ? [{ label: 'You', fn: () => openMenu(youMenu, 'Me') }] : []),
    ...(page === 0 ? [{ label: 'Photos', fn: () => openMenu(() => capturesMenu('things'), 'Photos') }, { label: 'Bodies', fn: () => openMenu(bodiesMenu, 'Bodies') }] : []),
    ...(pages > 1 && !onWatchList() ? [{ label: 'More', fn: () => openMenu(() => thingsMenu((page + 1) % pages), 'Things') }] : []),
    // Put away: everything brought out, in any room and either of you holding it, and what the agent wears (#4784 175).
    ...(hands.loose.length || turrets.list.length || state?.worn?.length ? [{ label: 'Put away', fn: () => { hands.putAway(); turrets.clear(); clearInk(); hushThings(); if (state?.worn?.length) api('POST', '/api/wear', { prop: 'none' }).catch(() => {}); } }] : []),
  ];
  return items;
}
// His turrets in a menu of their own (the owner, 2026-12-24: "the turrets need their own menu in the watch and ui,
// i think they're just stuffed in Things now"): each put down before him (again: moved there), each one down packed up
// on its own, all packed at once.
const turretProps = () => (state?.props || []).filter((p) => isTurret(p)).sort(byName(propLabel));
function turretsMenu() {
  const down = turrets.list.filter((u) => !u.mounted);
  // Their models fetched and read the moment the menu opens (#4784 992: 7-12 s between his tap and the turret, the
  // model loaded then, at 6-13 fps; a second tap made a second one): a tap then answers at once.
  for (const p of turretProps()) loadModel(p.name, p.rev).catch(() => {});
  const manned = (p) => !!(p.item?.turret || p.item?.components?.turret)?.control?.manned;
  const pick = (kind) => turretProps().filter((p) => manned(p) === (kind === 'manned'));
  const nm = pick('manned').length, nu = pick('unmanned').length;
  return [
    // Manned or unmanned first, then just those (the owner, 2026-12-25).
    { label: 'Manned', icon: 'sword', caption: `${nm} you sit or stand at and fire`, fn: () => openMenu(() => turretsOf('manned'), 'Manned turrets') },
    { label: 'Unmanned', icon: 'sword', caption: `${nu} that fire at enemies themselves`, fn: () => openMenu(() => turretsOf('unmanned'), 'Unmanned turrets') },
    ...down.map((u) => ({ label: `Pack up ${propLabel(u.p)}`, icon: 'trash', fn: () => { turrets.pack(u); if (vr) vr.lastDrawn = ''; } })),
    ...(down.length > 1 ? [{ label: 'Pack up all', icon: 'trash', fn: () => { for (const u of down) turrets.pack(u); if (vr) vr.lastDrawn = ''; } }] : []),
  ];
}
function turretsOf(kind) {
  const manned = (p) => !!(p.item?.turret || p.item?.components?.turret)?.control?.manned;
  const down = turrets.list.filter((u) => !u.mounted && manned(u.p) === (kind === 'manned'));
  return [
    ...turretProps().filter((p) => manned(p) === (kind === 'manned')).map((p) => { const n = down.filter((u) => u.p.name === p.name).length;
      return { label: propLabel(p), image: propThumb(p), on: n > 0, caption: turretArmed === p.name ? 'point where it goes' : n ? 'down: put another' : 'tap, then point where', fn: () => Promise.resolve(turretPoint(p)).then(() => { if (vr) vr.lastDrawn = ''; }) }; }),
    ...down.map((u) => ({ label: `Pack up ${propLabel(u.p)}`, icon: 'trash', fn: () => { turrets.pack(u); if (vr) vr.lastDrawn = ''; } })),
    ...(down.length > 1 ? [{ label: 'Pack up all', icon: 'trash', fn: () => { for (const u of down) turrets.pack(u); if (vr) vr.lastDrawn = ''; } }] : []),
  ];
}
window.__mainMenuLabels = () => homeItems('panel').map((x) => x.label);
// Tests: the first face of obj (not its fitted parts) down from a point in its own frame: how far.
window.__castDownIn = (obj, at) => { obj.updateMatrixWorld(true); const o = obj.localToWorld(new THREE.Vector3(...at)), d = new THREE.Vector3(0, -1, 0).transformDirection(obj.matrixWorld);
  const keep = []; obj.traverse((m) => { if (!m.isMesh || !m.visible) return; for (let q = m; q; q = q.parent) if (q.userData.ownerPart || q.userData.part) return; keep.push(m); });
  const h = new THREE.Raycaster(o, d, 0, 1).intersectObjects(keep, false)[0]; return h ? h.distance / obj.getWorldScale(new THREE.Vector3()).y : null; };
window.__turretsMenu = () => turretsMenu().map((x) => ({ label: x.label, caption: x.caption, on: x.on }));
window.__turretsOf = (k) => turretsOf(k).map((x) => ({ label: x.label, caption: x.caption, on: x.on }));
window.__thingsMenu = () => thingsMenu(0).map((x) => x.label);
window.__openTurrets = () => openMenu(turretsMenu, 'Turrets');
// An item by its own name and edition ("Wayfarer Longsword #7 of ∞"); any other prop by its name.
// Just the thing's name (#4784 537: "AKM Rifle", not "AKM Rifle #4 of ∞").
function propLabel(p) { return p.item?.name || p.name.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()); }
// A weapon's own picture for the watch (#4784 537: a sword was drawn for every gun): its model, drawn once from the
// side on a clear background, kept per name. Blank until drawn; the watch draws again when it is.
// A picture of anything the menus list (the owner, 2026-12-23: "all selection, (except rooms for now) should show a
// thumbnail pic of the item in the watch or ui menu. so vehicles, guns, enemies, everything"): its model drawn once on
// a clear background, kept on this device by name and version so it is not drawn again. One at a time, a beat apart
// (the owner, 2026-12-12: loading every model at once made the menu "all laggy"). Blank until drawn; the menus draw
// again when it is. view: 'side' (a gun, its long side across), 'front' (a body), 'three' (a vehicle or a thing,
// from a front corner, a little above).
const menuThumbs = new Map();
let menuThumbQueue = Promise.resolve();
const thumbStore = (k) => `avatarx.thumb.${k}`;
function thumbsChanged() { if (vr) { vr.lastDrawn = ''; vr.wDrawn = ''; } if (onWrist()) showWrist(); }
function menuThumb(key, load, view = 'three') {
  if (menuThumbs.has(key)) return menuThumbs.get(key);
  const cv = document.createElement('canvas'); cv.width = 0; cv.height = 0; menuThumbs.set(key, cv);
  let kept = null; try { kept = localStorage.getItem(thumbStore(key)); } catch { /* private mode */ }
  if (kept) {
    const im = new Image();
    im.onload = () => { cv.width = im.width; cv.height = im.height; cv.getContext('2d').drawImage(im, 0, 0); thumbsChanged(); };
    im.onerror = () => { try { localStorage.removeItem(thumbStore(key)); } catch { /* */ } menuThumbs.delete(key); };
    im.src = kept;
    return cv;
  }
  // Kept on the page's server (drawn once, by any browser, out of VR), else drawn here: never in VR, where loading
  // each model to draw it froze his headset every time he opened Vehicles or Enemies (#4784 1014/1015, up to 4.6 s at
  // once). In VR a missing picture waits, its row shown by name, and is drawn once he is out.
  const show = (src, keep) => {
    const im = new Image();
    im.onload = () => { cv.width = im.width; cv.height = im.height; cv.getContext('2d').drawImage(im, 0, 0); thumbsChanged(); if (keep) URL.revokeObjectURL(src); };
    im.src = src;
  };
  fetch(`/api/thumbs/${encodeURIComponent(key)}`).then((r) => (r.ok ? r.blob() : null)).then((b) => {
    if (b) { show(URL.createObjectURL(b), true); return; }
    drawLater(key, cv, load, view);
  }).catch(() => drawLater(key, cv, load, view));
  return cv;
}
const thumbsWaiting = new Map();
function drawLater(key, cv, load, view) {
  if (renderer.xr.isPresenting) { thumbsWaiting.set(key, [cv, load, view]); return; }
  menuThumbQueue = menuThumbQueue.then(() => new Promise((r) => setTimeout(r, 250))).then(() => {
    if (renderer.xr.isPresenting) { thumbsWaiting.set(key, [cv, load, view]); return null; }
    return load();
  }).then((obj) => {
    if (!obj) return;
    drawThumb(cv, obj, view); window.__thumbDraws = (window.__thumbDraws || 0) + 1;
    if (obj.userData.loose) freeModel(obj);   // read for the picture only (props.js modelForPicture)
    const url = cv.toDataURL('image/webp', 0.8);
    try { localStorage.setItem(thumbStore(key), url); } catch { /* full: the server keeps it */ }
    fetch(url).then((r) => r.blob()).then((b) => fetch(`/api/thumbs/${encodeURIComponent(key)}`, { method: 'PUT', body: b, headers: { 'Content-Type': 'image/webp' } })).catch(() => {});
    thumbsChanged();
  }).catch((e) => report('thumb', `${key}: ${e.message}`));
}
// Out of VR: the pictures that waited are drawn now, one by one.
renderer.xr.addEventListener('sessionend', () => { const w = [...thumbsWaiting]; thumbsWaiting.clear(); for (const [k, [cv, load, view]] of w) drawLater(k, cv, load, view); });
function drawThumb(cv, obj, view) {
  const W = 320, H = 200, sc = new THREE.Scene();
  sc.add(obj); obj.updateMatrixWorld(true);
  // A body: the box its bones give (the file's own box is its T, arms out), from its hips up: a portrait, its face
  // big enough to know it by.
  const box = obj.userData.thumbBox || new THREE.Box3().setFromObject(obj);
  const size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
  const dir = view === 'side' ? (size.x >= size.z ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0))
    : view === 'front' ? new THREE.Vector3(0, 0.08, 1) : new THREE.Vector3(1, 0.55, 1.25);
  dir.normalize();
  const far = size.length() * 2 + 1;
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, far * 2);
  cam.position.copy(mid).addScaledVector(dir, far); cam.lookAt(mid); cam.updateMatrixWorld(true);
  // Fitted to the box as seen from there (its eight corners in the camera's frame), the picture's shape kept.
  const inv = cam.matrixWorldInverse, lo = new THREE.Vector2(Infinity, Infinity), hi = new THREE.Vector2(-Infinity, -Infinity);
  for (let k = 0; k < 8; k++) {
    const c = new THREE.Vector3(k & 1 ? box.max.x : box.min.x, k & 2 ? box.max.y : box.min.y, k & 4 ? box.max.z : box.min.z).applyMatrix4(inv);
    lo.min(new THREE.Vector2(c.x, c.y)); hi.max(new THREE.Vector2(c.x, c.y));
  }
  const cx = (lo.x + hi.x) / 2, cy = (lo.y + hi.y) / 2;
  let w = (hi.x - lo.x) * 1.08, h = (hi.y - lo.y) * 1.08;
  if (w / h < W / H) w = h * W / H; else h = w * H / W;
  cam.left = cx - w / 2; cam.right = cx + w / 2; cam.top = cy + h / 2; cam.bottom = cy - h / 2; cam.updateProjectionMatrix();
  // Lit from where it is seen, and all round: the watch is dark, so a dark gun would vanish on it.
  // A body's toon skin takes light flat: lit softly, or it washes out white.
  const soft = view === 'front' ? 0.35 : 1;
  sc.add(new THREE.HemisphereLight(0xffffff, 0x445566, 2.2 * soft));
  sc.add(new THREE.AmbientLight(0xffffff, 2.5 * soft)); const key = new THREE.DirectionalLight(0xffffff, 3.5 * soft); key.position.copy(cam.position).add(new THREE.Vector3(0, 2, 0)); sc.add(key);
  const rt = new THREE.WebGLRenderTarget(W, H), was = renderer.getRenderTarget(), bg = renderer.getClearAlpha();
  const xrOn = renderer.xr.enabled; renderer.xr.enabled = false;   // in VR it would draw through the headset's eyes: a blank picture
  renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 0); renderer.clear(); renderer.render(sc, cam); renderer.xr.enabled = xrOn;
  const px = new Uint8Array(W * H * 4); renderer.readRenderTargetPixels(rt, 0, 0, W, H, px);
  renderer.setRenderTarget(was); renderer.setClearAlpha(bg); rt.dispose();
  cv.width = W; cv.height = H; const g = cv.getContext('2d'), img = g.createImageData(W, H);
  for (let y = 0; y < H; y++) img.data.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
  g.putImageData(img, 0, 0);
}
// A prop's picture: a gun side on, anything else (a vehicle, a turret, a helmet) from a front corner.
function propThumb(p) {
  const gun = !!p.item?.weapon || p.item?.kind === 'weapon';
  return menuThumb(`prop.${p.name}.${p.rev || 0}`, () => modelForPicture(p.name, p.rev), gun ? 'side' : 'three');
}
const weaponThumb = (p) => menuThumb(`prop.${p.name}.${p.rev || 0}`, () => modelForPicture(p.name, p.rev), 'side');
// The saucer's picture: one built just for it.
const craftThumb = () => menuThumb('vehicle.craft.1', () => Promise.resolve(buildCraft(VEHICLES.craft).g), 'three');
// A toy's picture: one made just for it (no hand, no room: nothing it does starts).
const toyThumb = (t) => menuThumb(`toy.${t.id}.1`, () => Promise.resolve(makeToy(t.id, {})?.obj || null), 'three');
// A body's picture: the plain file (never the detail one), its textures small, seen from the front.
function avatarThumb(a) {
  return menuThumb(`avatar.${a.id}`, async () => {
    const raw = await new THREE.FileLoader().setResponseType('arraybuffer').loadAsync(`/api/avatars/${a.id}/file`);
    const loader = new GLTFLoader(); loader.register((q) => new VRMLoaderPlugin(q));
    const lite = lighten(raw, { look: a.look, budget: 256 }); loader.register(capTextures(lite.caps));
    const v = (await loader.parseAsync(lite.data, '')).userData.vrm; if (!v) return null;
    VRMUtils.rotateVRM0(v); try { wearLook(v, a.look); } catch { /* its plain look */ }
    // Turned as a VRM 1 is (rotateVRM0), it faces +z: the picture looks from +z at its face. Its arms down (not the
    // file's T), and the picture from its hips up.
    const hb = (n) => v.humanoid?.getNormalizedBoneNode(n);
    if (hb('leftUpperArm')) hb('leftUpperArm').rotation.z = -1.2;
    if (hb('rightUpperArm')) hb('rightUpperArm').rotation.z = 1.2;
    v.humanoid?.update(); v.scene.updateMatrixWorld(true);
    const at = (n) => v.humanoid.getRawBoneNode(n)?.getWorldPosition(new THREE.Vector3());
    const hip = at('hips'), head = at('head'), l = at('leftShoulder') || at('leftUpperArm'), r = at('rightShoulder') || at('rightUpperArm');
    if (hip && head && l && r) {
      const half = Math.max(0.22, Math.abs(l.x - r.x) * 1.2), top = head.y + (head.y - hip.y) * 0.45;
      v.scene.userData.thumbBox = new THREE.Box3(new THREE.Vector3(hip.x - half, hip.y - 0.05, -0.3), new THREE.Vector3(hip.x + half, top, 0.3));
    }
    return v.scene;
  }, 'front');
}
function spawnProp(p, i, grip) {
  if (isTurret(p)) return turretPlace(p);
  return loadModel(p.name, p.rev).then((m) => {
    const obj = m.root.clone(true);
    if (p.item) obj.userData.item = isShield(p) ? 'shield' : p.item.class || 'item';
    if (isShield(p)) obj.userData.block = shieldBlock(p);
    if (p.item?.weapon) fitOwnerGun(p, obj);
    const ok = hands.spawn(i, grip, obj, propLabel(p), null, p.name);
    if (ok && p.item) itemSounds.play(p.name, ['draw', 'equip']);
    return ok;
  }).catch((e) => { report('prop_failed', `${p.name}: ${e.message}`); return false; });
}
// Tap, then point (#4784 992, the owner: "I should be able to click a turret and then point to where I want it to be
// rather than just have it spawn in front of me"): in the headset his ray shows the ring on the floor and the trigger
// puts it there, facing away from him; on a screen, where the cross is (within 30 m on a floor), else before him. One
// tap, one turret: a tap while one waits to be pointed changes which, and a tap while one is going down does nothing.
let turretArmed = null, turretGoing = false;
function turretPoint(p) {
  if (turretGoing) return false;
  if (!vr || !renderer.xr.isPresenting) {
    const cam = headCam() || camera, o = cam.getWorldPosition(new THREE.Vector3()), d = cam.getWorldDirection(new THREE.Vector3());
    const h = fx.cast(o, d, 30, vrm?.scene);
    if (h && h.face && new THREE.Vector3().copy(h.face.normal).transformDirection(h.object.matrixWorld).y > 0.7) return turretAt(p, h.point, o);
    return turretPlace(p);
  }
  turretArmed = p.name;
  vrNote('turret', `${p.name}: point where it goes`);
  watchNotice('info', `${propLabel(p)}: point at the floor, pull the trigger`);
  vr.pickFar = true;
  vr.picking = (at) => {
    vr.pickHint = null; vr.pickFar = false;
    const name = turretArmed; turretArmed = null;
    const q = (state?.props || []).find((x) => x.name === name) || p;
    if (!at) { watchNotice('alert', 'No floor where you pointed: try again'); openMenu(turretsMenu, 'Turrets'); return; }
    const head = (headCam() || camera).getWorldPosition(new THREE.Vector3());
    if (at.distanceTo(head) > 40) { watchNotice('alert', 'Too far: within 40 m'); openMenu(turretsMenu, 'Turrets'); return; }
    turretAt(q, at, head).then(() => openMenu(turretsMenu, 'Turrets'));
  };
  vr.pickHint = `${propLabel(p)}: point at the floor, pull the trigger`;
  return true;
}
function turretAt(p, at, from) {
  const fwd = at.clone().sub(from).setY(0);
  if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
  turretGoing = true;
  return turrets.place(p, at.clone(), Math.atan2(fwd.x, fwd.z)).then(() => true).catch((e) => { report('turret_failed', `${p.name}: ${e.message}`); return false; }).finally(() => { turretGoing = false; });
}
window.__turretPoint = (name) => { const p = (state?.props || []).find((x) => x.name === name); return p ? turretPoint(p) : false; };
window.__turretArmed = () => turretArmed;
// A turret on the floor 1.6 m before him, facing where he looks (his feet's level when the floor is not met).
function turretPlace(p) {
  const cam = headCam() || camera, head = cam.getWorldPosition(new THREE.Vector3());
  const fwd = cam.getWorldDirection(new THREE.Vector3()).setY(0);
  if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
  fwd.normalize();
  const at = head.clone().addScaledVector(fwd, 1.6);
  const feet = vr?.rig ? vr.rig.getWorldPosition(new THREE.Vector3()).y : 0;
  const r = new THREE.Raycaster(at.clone().setY(head.y), new THREE.Vector3(0, -1, 0));
  const f = stageSet.world ? floorAt(stageSet.world, r, feet, 4) : null;
  at.y = f ? f.point.y : feet;
  return turrets.place(p, at, Math.atan2(fwd.x, fwd.z)).then(() => true).catch((e) => { report('turret_failed', `${p.name}: ${e.message}`); return false; });
}
// The screen's Y: near one of his, it is taken up; else the next of his turrets is put down.
function turretKey() {
  const cam = headCam() || camera, at = cam.getWorldPosition(new THREE.Vector3());
  const u = turrets.near(at, 2.2);
  if (u && !u.man) return turrets.pack(u) ? 'packed' : null;
  const list = (state?.props || []).filter(isTurret);
  if (!list.length) return 'none';
  const last = turrets.list.at(-1)?.p.name, next = list[(list.findIndex((p) => p.name === last) + 1) % list.length];
  turretPlace(next);
  return 'placed';
}
// The nearest enemy hit sphere his line passes through (within its radius, and a little more), before `far`.
function enemyOnLine(from, dir, far) {
  const ray = new THREE.Ray(from, dir.clone().normalize()), c = new THREE.Vector3();
  let best = null;
  for (const n of npcs.live) {
    if (n.dead) continue;
    const sc = n.holder.getWorldScale(new THREE.Vector3()).x || 1;
    for (const b of n.hit || []) {
      b.o.getWorldPosition(c); if (b.up) c.y += b.up;
      const r = b.r * sc * 1.3;
      if (ray.distanceSqToPoint(c) > r * r) continue;
      const d = from.distanceTo(c);
      if (d < far && (!best || d < best.d)) best = { n, d, at: c.clone() };
    }
  }
  return best;
}
// The screen's E near a manned one: his look aims it (the point the cross is on), E again lets go.
function turretUse() {
  const m = turrets.manned();
  if (m?.man?.kind === 'fps') { turrets.leave(m); return true; }
  const cam = headCam() || camera, at = cam.getWorldPosition(new THREE.Vector3());
  const u = turrets.near(at, 1.8);
  if (!u || !u.t.control?.manned) return false;
  return turrets.manFps(u, () => {
    const c = headCam() || camera, o = c.getWorldPosition(new THREE.Vector3()), d = c.getWorldDirection(new THREE.Vector3());
    // What the cross is on, past the agent's body and anything at arm's length (a point that near would swing the
    // gun to its limit): else far along the look.
    const h = fx.cast(o, d, 400, vrm?.scene || u.root);
    // An enemy on his line is what the cross is on (the room's cast passes through them: the gun aimed at the floor
    // behind the zombie, and from a low mount its rounds went under its hips, the test's 'aimed by his look' failing).
    const e = enemyOnLine(o, d, h && h.distance > 3 ? h.distance : 400);
    if (e && e.d > 2) return e.at;
    return h && h.distance > 3 ? h.point : o.addScaledVector(d, 150);
  });
}
window.__turretPlace = (name) => { const p = (state?.props || []).find((x) => x.name === name); return p ? turretPlace(p) : false; };
window.__turretKey = () => turretKey();
window.__turretUse = () => turretUse();
window.__turretsObj = turrets;
function clearInk() { const dead = []; hands.room().traverse((o) => { if (o.userData.ink) dead.push(o); }); for (const o of dead) { o.parent.remove(o); o.geometry.dispose(); o.material.dispose(); } }
window.__vrMenuClear = () => { vrMenu = null; if (vr) vr.lastDrawn = ""; };
window.__things = (page = 0) => thingsMenu(page).map((x) => x.label);
window.__thing = (label) => { const x = [0, 1, 2, 3, 4, 5].flatMap((pg) => thingsMenu(pg)).find((t) => t.label === label); if (x) x.fn(); return !!x; };
window.__vrOpen = (label) => { if (label === 'Photos') { menuSurface = 'panel'; openMenu(() => capturesMenu(), 'Photos'); return true; } if (label === 'Enemies') { menuSurface = 'panel'; openMenu(npcMenu, 'Enemies'); return true; } return false; };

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
// The backpack (#4784 695): what is in it shows on the pack (or is out of sight inside), and long hair is kept off it.
const hairGuard = new HairGuard();
let packSeen = null;
// Putting a thing in the pack or taking it out (#4784 705): the pack's own move for the thing's grip class and hand
// plays as delivered (fingers baked); the thing stays in the hand until the move's release, or in the pack until its
// grab. No move for it here (a class the base lacks, a clip not fitted to this body): it goes at once.
const packMoves = new Map();  // item -> { kind, from: its place on the pack while it waits to be taken }
let packHad = null;           // the server's contents last seen: item -> place
function packMove(kind, n, pack, base, from) {
  const item = (state?.props || []).find((p) => p.name === n);
  const cls = item?.stow?.clip_class, moves = pack?.pack_moves;
  if (!cls || !moves || (moves.unsupported?.[base] || []).includes(cls)) return;
  const side = /^left/.test(motion.props.wornAt?.(item)?.bone || '') ? 'left' : 'right';
  const low = /crouch/.test(`${motion.clip?.name || ''} ${motion.idleName || ''}`);
  const m = moves[kind]?.[cls]?.[low ? `crouch_${side}` : side] || moves[kind]?.[cls]?.[side];
  const names = state?.animations || [];
  const clip = m && (names.includes(m.clip) ? m.clip : names.includes(`bnb-${m.clip}`) ? `bnb-${m.clip}` : null);
  if (!clip) { vrNote('backpack', `${kind} ${n}: no ${m?.clip || `${kind} move for ${cls}`} for this body, at once`); return; }
  const at = kind === 'stow' ? m.release : m.grab;
  const mv = { kind, from, clip };
  packMoves.set(n, mv);
  playGesture(clip);
  vrNote('backpack', `${kind} ${n}: ${clip}, ${kind === 'stow' ? 'release' : 'grab'} at ${at}s`);
  setTimeout(() => { if (packMoves.get(n) === mv) { packMoves.delete(n); packNow(); } }, Math.max(0, at) * 1000);
}
function packNow() {
  if (!motion?.props) return;
  const { pack, base, map } = stowedOf(state, state?.props, motion.props.hash, motion.props.store);
  const worn = [...(state?.worn || [])];
  if (pack && packHad) {
    for (const n of map.keys()) if (!packHad.has(n) && !packMoves.has(n)) packMove('stow', n, pack, base);
    for (const [n, at] of packHad) if (!map.has(n) && worn.includes(n) && !packMoves.has(n)) packMove('retrieve', n, pack, base, at);
  }
  packHad = pack ? new Map(map) : null;
  if (!pack) packMoves.clear();
  // While a move plays: the thing still in the hand (stow, before release) or still on the pack (retrieve, before grab).
  const shown = new Map(map);
  for (const [n, mv] of packMoves) {
    if (mv.kind === 'stow') { shown.delete(n); if (!worn.includes(n)) worn.push(n); } else { shown.set(n, mv.from); const i = worn.indexOf(n); if (i >= 0) worn.splice(i, 1); }
  }
  motion.props.worn = worn;
  motion.props.stowed = shown;
  try { hairGuard.set(vrm, pack, base, motion.props.flip); } catch (e) { report('backpack', `hair collider: ${e.message}`); }
  const seen = JSON.stringify([pack?.name || null, base || null, [...map.keys()]]);
  if (seen !== packSeen) { packSeen = seen; if (pack) vrNote('backpack', `pack ${pack.name} (${base}): ${[...map.entries()].map(([n, at]) => `${n}@${at ? at.stowed : 'inside'}`).join(', ') || 'empty'}`); }
}
// Tests: where a shown prop is, and how far behind the chest along the body's facing (+: behind).
window.__propWorld = (n) => {
  const h = motion?.props?.held.get(n), chest = vrm?.humanoid?.getNormalizedBoneNode('chest');
  if (!h?.frame?.visible || !chest) return null;
  const at = (h.holder || h.frame).getWorldPosition(new THREE.Vector3()), c = chest.getWorldPosition(new THREE.Vector3());
  const fwd = new THREE.Vector3(0, 0, motion.props.flip ? -1 : 1).applyQuaternion(chest.getWorldQuaternion(new THREE.Quaternion()));
  return { at: at.toArray(), behind: +(-at.clone().sub(c).dot(fwd)).toFixed(3) };
};
window.__pack = () => ({ moving: [...packMoves].map(([n, m]) => ({ name: n, kind: m.kind, clip: m.clip })), springs: vrm?.springBoneManager?.joints?.size ?? null, stowed: [...(motion?.props?.stowed || new Map()).entries()].map(([n, at]) => ({ name: n, at })), hair: hairGuard.active,
  shown: [...(motion?.props?.stowed || new Map()).keys()].map((n) => ({ name: n, visible: !!motion.props.held.get(n)?.frame?.visible, bone: motion.props.held.get(n)?.frame?.parent?.name || null })) });
let wornSeen = null;
let capturesLoaded = false;
function wearNow() {
  postHeld();
  if (!capturesLoaded) { capturesLoaded = true; capturesChanged(); }  // the page just (re)opened or the state changed: the server hears what the agent holds now
  const now = [...(state?.worn || [])];
  if (motion?.props) motion.props.worn = now;
  packNow();
  const before = wornSeen;
  wornSeen = now;
  if (!before || !motion) return;
  // All put away (his button, or the agent's own wear none): nothing of them keeps sounding (#4784 672).
  if (before.length && !now.length) hushThings();
  itemSounds.wornChanged(before, now);
  const has = (c) => c && (state.animations || []).find((a) => a === c || a === `bnb-${c}`);
  const keep = (n) => (state.props || []).find((p) => p.name === n)?.keep_on || {};
  // The clip is that thing's alone while it plays (props.js clipFor): nine head props share the crown clips, and
  // every one of them showed in the hand (#4784 816, the owner: "it shows like a whole stack of them").
  for (const n of now.filter((x) => !before.includes(x))) { const c = has(keep(n).put_on); if (c) { motion.props?.clipFor(c, n); playGesture(c); } }
  for (const n of before.filter((x) => !now.includes(x))) { const c = has(keep(n).take_off); if (c) { motion.props?.clipFor(c, n); playGesture(c); } }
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
// Where a thing named in at= is, as a world point: his spot (by id, label or node; this page's, else the server's: a
// spot made on his headset's page is not in another page's memory, #4784 847), else a thing in the room. Null if none.
const bareName = (x) => String(x || '').trim().toLowerCase().replace(/^(the|a|an)\s+/, '');
let spotsKnown = [];
function spotRecord(at) {
  const a = bareName(at), id = String(at || '').trim();
  const sp = [...laser.spots.values()].reverse().find((x) => x.id === id || [x.label, x.node, x.words?.split('|')[0]].some((v) => v && bareName(v) === a));
  if (sp?.point) return { point: sp.point.clone(), label: sp.label || sp.node || `spot ${sp.id}` };
  const here = stageSet.doc?.id || stageSet.id || '';
  const k = [...spotsKnown].reverse().find((x) => x.set === here && Array.isArray(x.point_set) && (x.id === id || [x.label, x.node, String(x.words || '').split('|')[0]].some((v) => v && bareName(v) === a)));
  if (k && stageSet.world) return { point: stageSet.world.localToWorld(new THREE.Vector3(...k.point_set)), label: k.label || k.node || `spot ${k.id}` };
  return null;
}
function refreshSpots() { return api('GET', '/api/spots').then((r) => { spotsKnown = Array.isArray(r?.spots) ? r.spots.slice(-60) : []; }).catch(() => {}); }
function pointFor(at) {
  const sp = spotRecord(at);
  if (sp) return sp;
  const t = at && findThing(at);
  return t ? { point: new THREE.Box3().setFromObject(t.obj).getCenter(new THREE.Vector3()), label: t.label } : null;
}
// The agent's throw (#4784 847/848/849): a throw move with a grenade in her hand lets it go partway through the clip,
// to his point (at=), else to the nearest enemy, else 10 m ahead of her. It flies, lands and goes off (grenade.js).
const THROW_CLIP = /^weapon-(.+?)-(standing|seated|crouching|prone|walking)(-.+)?-throw$/;
function agentThrows(name, at) {
  const m = THROW_CLIP.exec(name);
  if (!m || !vrm) return false;
  const prop = (state?.worn || []).find((w) => w === m[1]) || m[1];
  const h = motion?.props?.held.get(prop);
  if (!h?.obj || !grenades.h.block(h.obj, prop) && !/grenade/i.test(prop)) return false;
  const it = itemSounds.itemOf(prop) || {};
  const ev = Object.values(it.handling || {}).find((x) => x?.clip === name)?.events || [];
  const rel = ev.find((e) => /release|throw|let_?go/i.test(String(e?.event || '')))?.t;
  const after = Number.isFinite(+rel) ? +rel : 0.55;
  const go = (pt) => setTimeout(() => {
    const from = h.obj.getWorldPosition(new THREE.Vector3());
    grenades.throwFrom(h.obj, prop, from, pt);
  }, after * 1000);
  const ahead = () => vrm.scene.localToWorld(new THREE.Vector3(0, 0, 10));
  if (at && !/^(owner|me|you|viewer|camera|front)$/i.test(String(at).trim())) {
    const p = pointFor(at);
    if (p) { go(p.point); return true; }
    refreshSpots().then(() => { const q = pointFor(at); go(q ? q.point : ahead()); });
    return true;
  }
  const foe = npcs.live.filter((n) => !n.dead).map((n) => n.holder.getWorldPosition(new THREE.Vector3())).sort((a, b) => a.distanceTo(vrm.scene.getWorldPosition(new THREE.Vector3())) - b.distanceTo(vrm.scene.getWorldPosition(new THREE.Vector3())))[0];
  go(npcFight?.aim?.clone() || foe || ahead());
  return true;
}
window.__agentThrows = (name, at) => agentThrows(name, at);
window.__pointFor = (at) => { const p = pointFor(at); return p && { point: p.point.toArray().map((v) => +v.toFixed(2)), label: p.label }; };
function yawFor(at) {
  const a = String(at).trim().toLowerCase();
  const dirs = { left: 90, right: -90, 'half left': 45, 'half right': -45, 'half-left': 45, 'half-right': -45, away: 180, downrange: 180 };
  if (a in dirs) return { yaw: dirs[a] * Math.PI / 180, label: a };
  if (/^-?\d+(\.\d+)?$/.test(a)) return { yaw: Math.max(-180, Math.min(180, +a)) * Math.PI / 180, label: `${a} degrees` };
  if (!vrm?.scene.parent) return null;
  // What he pointed at, by its spot id, label or node, newest first (#4784 595: "the sky" was his point, yet not a
  // thing in the room the agent could aim at): the very point he picked.
  const bare = (x) => String(x || '').trim().toLowerCase().replace(/^(the|a|an)\s+/, '');
  const sp = [...laser.spots.values()].reverse().find((x) => x.id === String(at).trim() || [x.label, x.node, x.words?.split('|')[0]].some((v) => v && bare(v) === bare(a)));
  if (sp?.point) {
    const p = vrm.scene.parent.worldToLocal(sp.point.clone()), me = vrm.scene.position;
    return { yaw: Math.atan2(p.x - me.x, p.z - me.z), label: sp.label || sp.node || `spot ${sp.id}` };
  }
  const known = spotRecord(at);
  if (known) {
    const p = vrm.scene.parent.worldToLocal(known.point.clone()), me = vrm.scene.position;
    return { yaw: Math.atan2(p.x - me.x, p.z - me.z), label: known.label };
  }
  const t = findThing(at);
  if (!t) return null;
  const c = new THREE.Box3().setFromObject(t.obj).getCenter(new THREE.Vector3());
  const p = vrm.scene.parent.worldToLocal(c), me = vrm.scene.position;
  return { yaw: Math.atan2(p.x - me.x, p.z - me.z), label: t.label };
}
function faceFor(at, name) {
  if (!vrm) return;
  let want = 0;
  if (at && !/^(owner|me|you|viewer|camera|front)$/i.test(String(at).trim())) {
    const y = yawFor(at);
    // Not found: the facing stays as it was (#4784 595: turning to him put the held weapon on him); the miss is told.
    if (!y) {
      // Not on this page: his points from the server (made on another page of his), then once more.
      if (!faceFor.retry) { faceFor.retry = true; refreshSpots().then(() => faceFor(at, name)).finally(() => { faceFor.retry = false; }); return; }
      report('aim', `no ${JSON.stringify(at)} in this room or among his points: facing kept`); vrNote('aim', `no ${at} here`); return;
    }
    want = y.yaw; vrNote('aim', `${name} toward ${y.label}`);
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
  agentThrows(name, at);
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
    hands.putAway(); turrets.clear(); clearInk(); hushThings();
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
$('stay')?.addEventListener('change', () => patch({ stay_by_side: $('stay').checked }));
$('veh-crash')?.addEventListener('change', () => patch({ vehicle_crash_damage: $('veh-crash').checked }));
$('veh-attack')?.addEventListener('change', () => patch({ vehicle_attack_damage: $('veh-attack').checked }));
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
    if (e.type === 'agent_vehicle') agentVehicle(e);
    if (e.type === 'notice') onNotice(e);
    if (e.type === 'experiences') loadExperiences();
    if (e.type === 'npc' && document.visibilityState === 'visible' && e.do === 'mode') { const r = setPlayMode(String(e.mode || ''), !!e.start, 'agent'); if (!r.ok) vrNote('npc', r.why); }
    if (e.type === 'npc' && document.visibilityState === 'visible') { if (e.do === 'hunt') { const r = huntStart(e.enemy || 'pointed', 'agent'); if (!r.ok) vrNote('hunt', r.why); } else if (e.do === 'hold') huntStop('told to hold'); else if (e.do === 'vehicle') { for (let i = 0; i < Math.min(3, e.n || 1); i++) spawnFoeRide(e.vehicle, { dist: 45 + i * 15 }).then((r) => { vrNote('foe', `the agent's: ${r.ok ? `${e.vehicle} with ${r.crew}` : r.why}`); if (!r.ok) watchNotice('alert', `No enemy vehicle: ${r.why}`); }); } else if (e.do === 'spawn') for (let i = 0; i < (e.n || 1); i++) npcSpawnSomewhere(e.id, i); else if (e.do === 'attack') npcAttack(!!e.on, false, 'agent'); }
    if (e.type === 'watch' && e.settings) watch.configure(e.settings);
    if (e.type === 'game') game.onState(e.game);
    if (e.type === 'report') { const t = e.ok ? `Problem report sent to Bots & Borgs${e.store_id ? ` (${e.store_id})` : ''}. Thank you.` : `The store did not take the report: ${e.error || 'try again later'}`; addMsg('note', t); if (renderer.xr.isPresenting || HOLO) watchNotice('alert', t); }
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
    // The agent hosts a game for him (its tool): this page, in the room, starts it.
    if (e.type === 'play_host' && !play.on) play.host(e.mode || 'coop').then(() => playUi()).catch((x) => vrNote('play_failed', x.message));
    // The agent sets its size in VR on his ask ("make your size 1x", #4784 613).
    if (e.type === 'vr_size' && VR_SIZES.includes(+e.size)) { setVrSize(+e.size); vrNote('vr_size', `${e.size}x (the agent)`); }
    // The agent picked up a picture it was asked to send (#4784 605): the watch says it is on its way.
    if (e.type === 'capture_fetched') {
      const x = capSent.get(e.id), c = captures.find((y) => y.id === e.id);
      if (x && !x.got) { x.got = true; vrNote('capture_send', `${c ? capName(c) : e.id} -> ${x.to}: the agent has it`); if (vrMenu) vr.lastDrawn = ''; }
    }
    if (e.type === 'seat_guest' && !RENDER) {
      const g = meeting.member(e.who) || meeting.members.find((x) => !x.own && x.agent?.toLowerCase() === String(e.who || '').toLowerCase());
      if (!g) report('seat_guest', `${e.who}: not in a meeting here`);
      // A floor (#4784 508) is a place to stand, not a seat: put there as it is.
      else if (stageSet.doc?.marks.find((x) => x.id === e.mark)?.floor) meeting.putOn(g, e.mark).then((ok) => report('seat_guest', `${g.name}: ${ok ? 'on' : 'not on'} ${e.mark}`));
      else seatMember(g, e.mark || 'any').then((r) => report('seat_guest', `${g.name}: ${r}`));
    }
    if (e.type === 'seat_owner' && !RENDER && !HOLO) {
      // The agent seats the owner (#4784 299): his own sit-at; never the seat the agent's body is on.
      let m = e.mark === 'none' ? null : e.mark;
      // A named place: its mark first (a room mark at it, when there is one).
      if (m && String(m).startsWith('@place:')) { const pm = placeMark(m.slice(7)); if (pm && !pm.place) m = pm.id; }
      // A seat the agent is in stays its own; a place to stand is shared: he goes there and it steps to his side
      // (#4784 631: "the office building" was refused while the agent stood in its lobby).
      if (m && roomUse?.mark === m && roomUse.seat != null) report('seat_owner', `${m}: the agent is sitting there`);
      else if (m && !stageSet.spotOf(m)) report('seat_owner', `${m}: not in this room`);
      else { takeSeat(m); vrNote('seat', m ? `you: ${m}` : 'you: standing'); if (m) setTimeout(besideIfOnHim, 400); }
    }
    // To him (#4784 597): only the page he is in VR on answers (the SteamVR watch's page, or one left open on a screen,
    // knows nothing of where he stands and stays quiet), and says what happened, for the agent's answer.
    if (e.type === 'use' && !RENDER && !HOLO && /^@owner/.test(e.mark || '')) {
      if (renderer.xr.isPresenting) {
        const side = e.mark === '@owner' ? undefined : e.mark.slice(7), r = walkToOwner(side);
        vrNote('walk', r.note);
        if (e.ask) api('POST', '/api/use-ack', { ask: e.ask, ok: r.ok, note: r.note }).catch(() => {});
      }
      return;
    }
    if (e.type === 'use' && !RENDER && !HOLO) { if (!useRoom(e.mark)) report('room_use', `${e.mark}: not here, or its clip is missing`); }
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
  talkStarting = true; talkRedraw();
  try { await startTalkOnce(); } finally { talkStarting = false; talkRedraw(); }
}
// The watch's and the FPS menu's Talk button drawn again as a call starts, comes up and ends: they were drawn once, so
// it read "Connecting" all through a call that was up (the owner, 2026-12-21: "avatarx is stuck on connecting for
// realtime talk"; the page had the call: channel open, reply audio playing).
function talkRedraw() {
  try { if (vr) vr.lastDrawn = ''; if (wr()?.wristMenu || fps?.flat?.open) showWrist(); if (fps?.flat?.open) fps.flat.draw(); } catch { /* a menu not up */ }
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
      // In a shared game his agent's spoken voice goes to his friends too (their agent line).
      if (ev.track.kind === 'audio') play.setAgentTrack(ev.track);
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
  talkRedraw();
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
  // Coming to him is the page's own as well (the owner, 2026-12-17: "come here" did nothing while the agent's turn was
  // held up): the body walks at once, and staying at his side is switched here.
  if (e.type === 'response.function_call_arguments.done' && e.name === 'come_to_me') {
    let a = {};
    try { a = JSON.parse(e.arguments || '{}') || {}; } catch { /* as asked plainly */ }
    const out = comeToMe(a.where, a.stay);
    if (call?.dc?.readyState === 'open') voiceSay(call, { type: 'function_call_output', call_id: e.call_id, output: out }, { type: 'response.create', response: { instructions: 'In a few words, say what you just did.' } });
    return;
  }
  // A photo or video of his view is the page's own too: at once, not a minute later through the agent's turn.
  if (e.type === 'response.function_call_arguments.done' && e.name === 'take_capture') {
    let a = {};
    try { a = JSON.parse(e.arguments || '{}') || {}; } catch { /* a photo then */ }
    const out = voiceCapture(a.kind, a.seconds);
    if (call?.dc?.readyState === 'open') voiceSay(call, { type: 'function_call_output', call_id: e.call_id, output: out }, { type: 'response.create', response: { instructions: 'In a few words, say what you just did.' } });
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

const WEAPON_CLIP = /^(weapon-.+-(?:standing|seated|crouching|prone|walking-aim))-[\w-]+$/;
// Blunt and shield moves too (#4784 703: light_swing, heavy_swing, jab, attack, block-in/out/attack).
const WEAPON_ONCE = /^weapon-.*-(fire|auto|reload|reload_start|reload_end|reload_empty|draw|holster|fire_start|fire_end|strike[\w-]*|slash[\w-]*|block|(?:light|heavy)_(?:swing|slash|strike)|jab|thrust|attack|block-attack|block-in|block-out)$/;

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
  if (!HOLO) offerWatch();
  await refresh();
  setTimeout(joinPlayLink, 1500);
  const { lines } = await api('GET', '/api/chat');
  $('log').replaceChildren();
  lines.forEach((l) => addMsg(l.role, l.text));
  connectEvents();
  loadMeetGuests();
}

// The VR watch app asking to pair (it opened ?watchpair=<its port> in this browser): one press of Add, and it gets
// its own sign-in by a link back to it on this PC. Kept across the login in this tab.
const WATCH = 'avatarx.watchPair';
{
  const q = new URLSearchParams(location.search), w = Number(q.get('watchpair'));
  if (w > 1023 && w < 65536) {
    sessionStorage.setItem(WATCH, String(w));
    q.delete('watchpair');
    history.replaceState(null, '', location.pathname + (q.toString() ? `?${q}` : '') + location.hash);
  }
}
async function offerWatch() {
  const port = Number(sessionStorage.getItem(WATCH));
  if (!port) return;
  sessionStorage.removeItem(WATCH);
  if (!confirm(`Add the VR watch on this PC?\n\nIt takes ${status.agent} into your SteamVR games: on your wrist, and beside you as a hologram.`)) return;
  try {
    const v = await api('POST', '/api/watch/pair', { port, page: location.origin });
    location.href = v.link;
  } catch (e) { alert(`The watch could not be added: ${e.message}`); }
}

// --- Shared worlds (mp.js): this page hosts a game in its room, or joins a friend's from an invite.
const vehSize = new Map();
const play = new Play({
  api,
  room: () => stageSet.world || null,
  roomId: () => stageSet.doc?.id || null,
  // Into the game's room: this page's own copy of it, by id (the store's session pass brings one it lacks).
  goRoom: async (id) => {
    if (stageSet.doc?.id === id) return true;
    if (!(state?.sets || []).some((x) => x.id === id)) return false;
    await patch({ background: id }).catch((e) => addMsg('error', e.message));
    for (let i = 0; i < 240 && stageSet.doc?.id !== id; i++) await new Promise((r) => setTimeout(r, 250));
    return stageSet.doc?.id === id;
  },
  me: () => {
    const xr = renderer.xr.isPresenting, m = (xr ? renderer.xr.getCamera() : camera).matrixWorld;
    const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3(); m.decompose(p, q, sc);
    return { head: [p, q], feet: xr && vr?.rig ? vr.rig.getWorldPosition(new THREE.Vector3()).y : p.y - 1.6 };
  },
  agent: () => {
    if (!vrm) return null;
    return { p: vrm.scene.getWorldPosition(new THREE.Vector3()), q: vrm.scene.getWorldQuaternion(new THREE.Quaternion()), clip: motion?.clip?.name || motion?.idleName || '' };
  },
  vehicle: () => {
    if (!vehicle.shown || !vehicle.g) return null;
    const name = vehicle.storeName || vehicle.cls || 'vehicle';
    if (!vehSize.has(name)) { const q0 = vehicle.g.quaternion.clone(); vehicle.g.quaternion.identity(); vehicle.g.updateMatrixWorld(true); const b = new THREE.Box3().setFromObject(vehicle.g); vehicle.g.quaternion.copy(q0); vehicle.g.updateMatrixWorld(true); const sz = b.getSize(new THREE.Vector3()); vehSize.set(name, [sz.x, sz.y, sz.z].map((v) => +v.toFixed(2))); }
    // Where its model sits in it, and its hatches (node, turn), for a friend whose page has the same vehicle.
    const out = { p: vehicle.g.getWorldPosition(new THREE.Vector3()), q: vehicle.g.getWorldQuaternion(new THREE.Quaternion()), size: vehSize.get(name), name };
    const m = storeMounts?.model;
    if (m && isUnder(m, vehicle.g)) {
      vehicle.g.updateMatrixWorld(true);
      const rel = new THREE.Matrix4().copy(vehicle.g.matrixWorld).invert().multiply(m.matrixWorld), mp = new THREE.Vector3(), mq = new THREE.Quaternion(), ms = new THREE.Vector3();
      rel.decompose(mp, mq, ms);
      out.mt = { p: mp.toArray().map((v) => +v.toFixed(3)), q: mq.toArray().map((v) => +v.toFixed(4)), s: ms.toArray().map((v) => +v.toFixed(4)) };
      out.hatches = [...(vehicle.parts?.hatches || []), ...(vehicle.parts?.implements || [])].filter((x) => x.o?.name).map((x) => [x.o.name, x.o.quaternion.toArray().map((v) => +v.toFixed(4))]);
    }
    return out;
  },
  openMic: () => openMic(),
  audio: () => (sound.start() ? { ctx: sound.ctx, out: sound.sfx() } : null),
  ear: () => (renderer.xr.isPresenting ? renderer.xr.getCamera() : camera),
  // This page's own copy of a friend's vehicle (he has the same one in his locker), its model only.
  vehModel: (name) => { const p = (state?.props || []).find((x) => x.name === name); return p ? loadModel(p.name, p.rev).then((m) => m.root.clone(true)) : null; },
  // The game's room for a guest: a dungeon is the host's run (its seed), not this page's own.
  opened: (p) => { if (play.role === 'host') play.sendTo(p.id, { type: 'world', dungeon_seed: state?.dungeon_seed || 1 }); },
  name: () => localStorage.getItem('avatarx.play.name') || (state?.agent_name ? `${state.agent_name}'s owner` : 'Player'),
  note: (k, t) => vrNote(k, t),
  npcState: () => npcs.shareState(),
  mirror: (list) => npcs.mirror(list, () => { const g = new THREE.Group(), m = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 1.1, 4, 10), new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.7 })); m.position.y = 0.85; g.add(m); return g; }),
  // In a friend's game the friend's page runs the enemies: this page's own fight stops.
  joined: () => { if (npcs.attack) npcAttack(false, true); npcs.clear(); },
  onEvent: (p, ev) => {
    window.__playEvents = (window.__playEvents || []).concat([{ from: p.id, ...ev }]).slice(-50);
    // Host: a friend's shot on one of the room's enemies, checked here (it is still up), applied by its weapon.
    if (ev.type === 'hit' && play.role === 'host') { const ok = npcs.hitFromFriend(ev.k, ev, `friend:${p.id}`); vrNote('play_hit', `${p.name} hit ${ev.k}: ${ok ? 'landed' : 'gone'}`); }
    // Guest: the host's enemy went for this page's owner.
    if (ev.type === 'hurt' && play.role === 'guest') npcs.hurt(+ev.dmg || 0, null);
    // Versus: a friend's round, taken only where he was.
    if (ev.type === 'pvp_hit' && play.session?.mode === 'pvp') {
      const ok = play.taken(ev);
      vrNote('pvp', `${p.name} ${ok ? 'hit you' : 'claimed a hit where you were not'}${ok && ev.head ? ' in the head' : ''}`);
      if (ok) { const was = npcs.health; npcs.hurt(Math.max(0, Math.min(200, +ev.dmg || 0)), null); if (npcs.health > was) play.sendTo(p.id, { type: 'pvp_down', name: play.h.name() }); }
      window.__pvpTaken = (window.__pvpTaken || []).concat([{ ok, dmg: ev.dmg }]);
    }
    if (ev.type === 'pvp_down') { addMsg('note', `You took down ${ev.name || p.name}.`); window.__pvpKills = (window.__pvpKills || 0) + 1; }
    // Their round: its streak and flash from their muzzle, its sound from there (his own copy of their gun's take
    // when he has the gun, else a plain report), muffled when they fire suppressed.
    if (ev.type === 'shot' && Array.isArray(ev.at) && Array.isArray(ev.dir)) {
      const at = play.shotFx(ev.at, ev.dir, +ev.far || 120);
      const ps = at && play.placeSound(at);
      if (ps) {
        const own = ev.prop && itemSounds.itemOf(ev.prop)?.sounds?.[ev.act]?.length;
        if (own) itemSounds.play(ev.prop, [ev.act], 0, null, { out: ps.out });
        else gunReport(ps, /suppress/.test(ev.act || ''));
      }
    }
    // Their blast: its fire and its boom where it went off. The room's things it broke come as their own damage.
    if (ev.type === 'boom' && Array.isArray(ev.at)) { const at = play.boomFx(ev.at, +ev.r || 3); const ps = at && play.placeSound(at); if (ps) boomReport(ps, +ev.r || 3); }
    // A thing of the room they wore down: the same damage here.
    if (ev.type === 'destr' && ev.id) destruct.damageFrom(String(ev.id), +ev.dmg || 0, Array.isArray(ev.at) ? stageSet.world?.localToWorld(new THREE.Vector3(...ev.at)).toArray() : null);
    // The host's room: a dungeon is the host's run.
    if (ev.type === 'world' && play.role === 'guest') {
      const sd = +ev.dungeon_seed || 0;
      if (sd && sd !== window.__playGuestSeed) { window.__playGuestSeed = sd; if (stageSet.doc?.kind === 'dungeon' || GENERATED.includes(play.session?.set)) setBackground(GENERATED.includes(play.session?.set) ? play.session.set : stageSet.doc.id); vrNote('play', `the host's dungeon (seed ${sd})`); }
    }
    // A friend went down: the host's enemies leave them be till they are back.
    if (ev.type === 'down') { p.down = true; setTimeout(() => { p.down = false; }, 5000); }
  },
});
// Versus: his own rounds meet a friend's body before any enemy behind it; the friend's page checks and takes the hit.
{
  const shot0 = npcs.shot.bind(npcs);
  npcs.shot = (from, dir, far, weapon, scale = 1, falloff = null) => {
    if (play.on && (npcs.by || 'owner') === 'owner') {
      const f = play.shotAtFriends(from, dir, far);
      if (f) {
        const room = stageSet.world, dmg = +(((+npcs.h.baseDamage?.(weapon) || 25) * scale * (f.head ? 2 : 1)) * 0.5).toFixed(1);
        play.sendTo(f.p.id, { type: 'pvp_hit', dmg, head: f.head, weapon: String(weapon || ''), at: room.worldToLocal(f.at.clone()).toArray() });
        vrNote('pvp', `hit ${f.p.name}${f.head ? ' in the head' : ''} for ${dmg}`);
        window.__pvpShots = (window.__pvpShots || 0) + 1;
        return true;
      }
    }
    return shot0(from, dir, far, weapon, scale, falloff);
  };
}
// The room's enemies go for whoever is nearest, him or a friend, in a game this page hosts.
npcs.h.targetOf = (n, head) => {
  n.target = 'me';
  if (play.role !== 'host') return head;
  const at = n.holder.getWorldPosition(new THREE.Vector3());
  let best = head, d = at.distanceToSquared(head);
  for (const f of play.friendHeads()) { const e = at.distanceToSquared(f.p); if (e < d) { d = e; best = f.p; n.target = f.id; } }
  return best;
};
npcs.h.hurtFriend = (id, dmg) => play.sendTo(id, { type: 'hurt', dmg });
npcs.h.remoteHit = (n, hit) => play.sendTo('host', { type: 'hit', k: n.rk, ...hit });
// His shots and blasts, and what he wears down of the room, to his friends (what they see and hear of them).
{
  const shot0 = wfx.shot.bind(wfx);
  wfx.shot = (obj) => {
    const ok = shot0(obj);
    if (ok && play.on && wfx.lastShot && stageSet.world) {
      const room = stageSet.world, at = room.worldToLocal(new THREE.Vector3(...wfx.lastShot.at)), d = new THREE.Vector3(...wfx.lastShot.dir).transformDirection(new THREE.Matrix4().copy(room.matrixWorld).invert()).normalize();
      const last = itemSounds.played.at(-1), wd = wfx.of(obj);
      play.send({ type: 'shot', at: at.toArray().map((v) => +v.toFixed(3)), dir: d.toArray().map((v) => +v.toFixed(4)), prop: last?.prop || wd?.prop || '', act: last?.action || 'fire', far: 150 });
    }
    return ok;
  };
  const boom0 = wfx.h.onExplode;
  wfx.h.onExplode = (at, rad, ...rest) => {
    if (play.on && stageSet.world) play.send({ type: 'boom', at: stageSet.world.worldToLocal(at.clone()).toArray().map((v) => +v.toFixed(2)), r: +(+rad || 3).toFixed(1) });
    return boom0(at, rad, ...rest);
  };
  destruct.h.onDamage = (id, dmg, at) => { if (play.on) play.send({ type: 'destr', id, dmg: +(+dmg).toFixed(2), at: at && stageSet.world ? stageSet.world.worldToLocal(at.clone()).toArray().map((v) => +v.toFixed(2)) : null }); };
  // His agent's spoken line (the page's speech): its voice to his friends while it talks.
  const sp = $('speech'); let spCap = null;
  sp.addEventListener('playing', () => { if (!play.on) return; try { spCap ||= sp.captureStream?.() || sp.mozCaptureStream?.(); play.setAgentTrack(spCap?.getAudioTracks()[0] || null); } catch (e) { vrNote('play_failed', `agent voice: ${e.message}`); } });
}
// A plain gun's report through a friend's place (theirs had no take this page has): a crack and its thump, quieter
// suppressed.
function gunReport(ps, quiet) {
  const ctx = ps.ctx, t = ctx.currentTime, n = Math.floor(ctx.sampleRate * 0.25), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * (quiet ? 0.02 : 0.045)));
  const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = buf; f.type = 'lowpass'; f.frequency.value = quiet ? 1400 : 5000; g.gain.value = quiet ? 0.25 : 0.9;
  src.connect(f).connect(g).connect(ps.out); src.start(t);
  const o = ctx.createOscillator(), og = ctx.createGain();
  o.frequency.setValueAtTime(quiet ? 90 : 140, t); o.frequency.exponentialRampToValueAtTime(40, t + 0.12);
  og.gain.setValueAtTime(quiet ? 0.2 : 0.6, t); og.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
  o.connect(og).connect(ps.out); o.start(t); o.stop(t + 0.16);
  window.__gunReports = (window.__gunReports || 0) + 1;
}
// A blast's boom through where it went off: a low roll, bigger for a bigger blast.
function boomReport(ps, r) {
  const ctx = ps.ctx, t = ctx.currentTime, len = Math.min(2.5, 0.8 + r * 0.15), n = Math.floor(ctx.sampleRate * len), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * len * 0.25));
  const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = buf; f.type = 'lowpass'; f.frequency.value = 600; g.gain.value = 1.2;
  src.connect(f).connect(g).connect(ps.out); src.start(t);
  window.__boomReports = (window.__boomReports || 0) + 1;
}
window.__play = () => play.snapshot();
window.__playObj = () => play;
window.__vrmScene = () => vrm?.scene || null;
window.__playHost = (mode) => play.host(mode);
window.__playJoin = (code) => play.join(code);
window.__playLeave = () => play.leave();
window.__playSend = (ev) => play.send(ev);
// A game invite opened as a link (#play=…): out of the address at once, then joined once the page is up.
const PLAY_JOIN = 'avatarx.playJoin';
function takePlay() {
  if (!location.hash.startsWith('#play=')) return false;
  sessionStorage.setItem(PLAY_JOIN, decodeURIComponent(location.hash.slice(6)));
  history.replaceState(null, '', location.pathname + location.search);
  return true;
}
takePlay();
function joinPlayLink() {
  const code = sessionStorage.getItem(PLAY_JOIN);
  if (!code) return;
  sessionStorage.removeItem(PLAY_JOIN);
  play.join(code).then((r) => addMsg('note', `Joined ${r.host}'s game.`)).catch((e) => addMsg('error', `Could not join the game: ${e.message}`));
}
addEventListener('hashchange', () => { if (takePlay() && !$('app').hidden) joinPlayLink(); });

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
  onGrab: (i, grip, ray) => turrets.grab(i, grip.getWorldPosition(new THREE.Vector3())) || hands.grab(i, grip, ray),
  onRelease: (i, grip) => turrets.release(i) || hands.release(grip),
  onMoved: (p) => { groundTrust = p.y; },
  onUse: (i, grip, on) => turrets.trigger(i, on) || hands.use(grip, on),
  // A/X leaves what that hand holds hanging in the air where it is, a weapon too (#4784 821, the owner: "change reload
  // to B and make A stick in place like everything else, for weapons"); B/Y reloads a store weapon, and pressing the
  // thumbstick turns its fire selector (safe, auto, semi), told on the wrist.
  onButton: (i, b) => {
    const o = hands.held.get(vr.gripOf(i))?.node;
    // Driving with that hand empty: B steps the saucer to its next mode (drive, fly, water).
    if (!o && b === 'b' && vehicle.driving && vehicle.craft) { vehicleMode(null); vr.buzz?.(i, 0.3, 20); return; }
    if (o && b === 'a') { if (wfx.of(o)) wfx.trigger(o, false); if (hands.park(vr.gripOf(i))) { vrNote('hands', 'parked in the air'); vr.buzz?.(i, 0.3, 20); postHeld?.(); } return; }
    if (!o || !wfx.of(o)) return;
    if (b === 'b') { wfx.reload(o); vrNote('weapon', 'reload'); }
    else if (b === 'stick') { const m = wfx.cycleMode(o); if (m) { vrNote('weapon', `mode ${m}`); vr.buzz?.(i, 0.3, 20); } }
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
    // Out of the headset the attack is over (the owner: "the fact that exit vr didnt end the attack is a bug"): the
    // waves kept walking at the page's camera. Only the fight show goes on without him.
    if (npcs.attack && !fightShow) npcAttack(false, false, 'owner');
    $('vr').textContent = vrReady ? 'Enter VR' : 'VR'; $('ar').textContent = 'AR';
    if (window.__avatar) { window.__avatar.vr = false; window.__avatar.ar = false; }
    if (stageSet.group) stageSet.group.visible = true;
    placeCamera(); resize();
  },
  actions: () => vrMenu ? [...vrMenu.items.map((c) => ({ ...c, fn: () => { vrMenu = null; c.fn(); } })), { label: 'Cancel', fn: () => { vrMenu = null; } }] : homeItems('panel'),
  // With where his feet are: left out, the room took them to be at 0 m, and on ground below that each step of a walk
  // went down by the difference (11 cm a frame on a bank 0.2 m down), under the ground in a quarter second, and the
  // look for a floor under him then found only the one 900 m down (the Woods, 2026-12-17; "down 898 m" in the log).
  // His own walk steps off a ledge with something under it (he falls: fallOwner).
  walk: (at, step, feet) => {
    const out = stageSet.walk(at, step, feet, false, null, true, fps?.jumpY || 0);
    if (stageSet.steppedOff && performance.now() - stageSet.steppedOff.at < 50) { groundTrust = null; ownerFall.armed = performance.now(); }
    return out;
  },
  onNote: (k, t) => vrNote(k, t),
  doorstep: () => stageSet.doorstep(),
  around: () => stageSet.group,
  // How far a jump may go: a room's 15 m, or as far as a big outdoor room is drawn.
  reach: () => Math.max(15, +stageSet.doc?.view_distance_m || 0),
  // Standing or talking it turns; in a move, on a chair, the floor or the pole it stays as the clip has it.
  // Never with a vehicle out (#4784 831/833, the owner: "the vehicle moves just by looking around"): turning her to
  // him swings the whole room round her, and the vehicle and his seat in it with the room.
  pace: () => (fps?.pace || 1) * npcs.paceNow(),   // (slowed by an enemy's on_hit: npcs.js)
  noWatchRay: () => !!(fps && !fps.menu),
  mayTurn: () => !vehicle.shown && !walking && !meeting.on && !game.on && !!motion && !motion.clip && !motion.gesture && !/sit|seat|chair|floor|kneel|lie|lying|prone|pole/.test(`${motion.idleName || ''} ${motion.talking ? motion.talkName || '' : ''}`),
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
  face: () => ownFace() || agentFace,
  lines: () => {
    // While anyone is still on the way (or did not make it), they head the panel.
    const coming = meetStatus.filter((g) => STATUS_KIND(g.status) !== 'on').map((g) => ({ role: g.status === 'failed' ? 'msg error' : 'msg note', text: `${g.agent}: ${g.status}${g.why ? ` (${g.why})` : ''}` }));
    return [...coming, ...[...document.querySelectorAll('#log .msg')].slice(-5).map((m) => ({ role: m.className, text: m.textContent }))].slice(0, 6);
  },
});
vr.drive = (hand, x, y) => vehicle.stick(hand, x, y);
window.__vr = vr;  // for the tests
window.__addMsg = (role, text) => addMsg(role, text);  // for the tests
window.__agentFace = () => agentFace ? agentFace.toDataURL('image/png') : null;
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
// Tests: one bone's turn (in the body's frame) each frame for ms, with the clip playing: [{t, q, clip, w}].
window.__boneTrace = (bone, ms = 1200) => new Promise((res) => {
  const out = [], t0 = performance.now(), h = vrm?.humanoid;
  window.__onFrame = (dt) => {
    const n = h?.getRawBoneNode(bone);
    const hp = h?.getRawBoneNode(bone.startsWith('right') ? 'rightHand' : 'leftHand'); const hand = hp ? vrm.scene.worldToLocal(hp.getWorldPosition(new THREE.Vector3())).toArray().map((v) => +v.toFixed(3)) : null;
    const hands = ['leftHand', 'rightHand', 'head', 'leftFoot', 'rightFoot'].map((b) => { const x = h?.getRawBoneNode(b); return x ? vrm.scene.worldToLocal(x.getWorldPosition(new THREE.Vector3())).toArray().map((v) => +v.toFixed(3)) : null; });
    if (n) { const sq = vrm.scene.getWorldQuaternion(new THREE.Quaternion()), q = sq.clone().invert().multiply(n.getWorldQuaternion(new THREE.Quaternion())); const yaw = new THREE.Euler().setFromQuaternion(sq, 'YXZ').y; out.push({ t: Math.round(performance.now() - t0), dt: +dt.toFixed(3), q: q.toArray(), yaw: +(yaw * 180 / Math.PI).toFixed(1), clip: (walking && walking.clip) || motion?.idleName || '', talk: motion?.talkW > 0.5 ? motion.talkName : '', hand, hands, idle: motion?.idleName || '', fade: motion?.idleFade ? +motion.idleFade.w.toFixed(2) : null, mclip: motion?.clip?.name || null, talkW: +(motion?.talkW || 0).toFixed(2) }); }
    if (performance.now() - t0 >= ms) { window.__onFrame = null; res(out); }
  };
});
window.__clipNow = () => (walking && walking.clip) || motion?.idleName || motion?.clip?.name || '';
// Tests: the main bones' world turns (a flip between two frames shows as a big jump in one).
window.__boneSnap = () => { const h = vrm?.humanoid; if (!h) return null; const out = {}; for (const b of ['hips', 'spine', 'chest', 'neck', 'head', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'rightUpperLeg', 'rightLowerLeg']) { const n = h.getRawBoneNode(b); if (n) out[b] = vrm.scene.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(n.getWorldQuaternion(new THREE.Quaternion())).toArray(); } out.yaw = [Math.round(new THREE.Euler().setFromQuaternion(vrm.scene.getWorldQuaternion(new THREE.Quaternion()), 'YXZ').y * 180 / Math.PI)]; return out; };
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
// First person on the screen, its keys (fps.js): what is to hand, into the right hand, eaten, the flashlight.
const FOOD = /cupcake|cake|cookie|gingerbread|candy|cocoa|donut|doughnut|apple|banana|bread|sandwich|pizza|burger|snack|ration|medkit|med_kit|health/i;
const isGrenadeProp = (p) => /grenade/i.test(`${p.name} ${p.item?.def || ''} ${p.item?.name || ''}`) || !!(p.explosive || p.item?.explosive);
// The hotbar by kind, the stronger the higher (the owner, 2026-12-19: "1 is melee 2 is pistol 3 is auto pistol 4 smg
// and so on so higher number is more powerful, like most games do"): each number one kind, its key again the next of
// that kind; 0 his tools. The kind is the store's own (weapon.family, class melee), else told by the name.
const FPS_KINDS = [
  [1, 'Melee', /melee|blade|blunt/, /crowbar|sword|knife|axe|bat\b|machete|hammer|club/],
  [2, 'Pistol', /^(pistol|handgun|revolver)$/, /pistol|revolver|handgun/],
  [3, 'Auto pistol', /machine_?pistol|auto_?pistol/, /mac-?10|mac-?11|uzi-?pistol|micro-?uzi|tec-?9|skorpion|glock-?18|\bg-?18\b|beretta-?93|93r|stechkin|m712|schnellfeuer|cz-?75-?auto|vp-?70|steyr-?tmp|\bmp-?9\b|machine-?pistol|auto-?pistol/],
  [4, 'SMG', /smg|submachine/, /mp5|mp-?40|uzi|smg|sub-?machine|p90|vector|ump|mp7|mpx|thompson|tommy|sten\b|ppsh|pps-?43|grease|kriss|scorpion-?evo/],
  [5, 'Shotgun', /shotgun/, /shotgun|spas|benelli|saiga|aa-?12/],
  [6, 'Rifle', /^(rifle|carbine|assault|battle_?rifle|assault_?rifle|dmr)$/, /rifle|carbine|ak-?47|akm|m4|m16|ar-?15/],
  [7, 'Sniper', /sniper|anti_?materiel/, /barrett|m82|sniper|awp|l96|m24|dragunov|svd|rail-?gun/],
  [8, 'Heavy', /lmg|machine_?gun|minigun|flame/, /minigun|m134|m249|pkm|lmg|flame|machine-?gun|\bmg-?(42|34|3)\b/],
  [9, 'Launcher', /launcher|rocket/, /rpg|launcher|rocket|at-?4|m72|javelin/],
];
// A machine pistol by name first (the owner: the MAC-10 is a machine pistol, no front grip, not full size; the store
// files it as smg); then the store's own family; then its class (melee); then a name; none of them: a rifle.
function fpsKindOf(p) {
  const it = p.item || {}, w = it.weapon || {}, fam = String(w.family || '').toLowerCase(), n = `${p.name} ${it.def || ''} ${it.name || ''}`.toLowerCase();
  if (it.class === 'melee' || w.class === 'melee') return 1;
  if (FPS_KINDS[2][3].test(n)) return 3;
  // A name that says what it is beats the store's broad family (the owner, 2026-12-21: "some of the guns in the slot 6
  // should be in other slots, the pindad spr-4 is a sniper rifle it should go w the m82": the store files its sniper,
  // its machine guns and a 9 mm submachine gun all as "rifle"). SMG before heavy: a submachine gun is no machine gun.
  if (!FPS_KINDS[1][2].test(fam)) for (const k of [4, 7, 8, 9]) if (FPS_KINDS[k - 1][3].test(n)) return k;
  if (fam) for (const [k, , f] of FPS_KINDS) if (f.test(fam)) return k;
  if (w.damage?.type === 'explosive') return 9;
  if (w.projectile?.kind === 'flame_stream' || w.damage?.type === 'fire') return 8;
  for (const [k, , , m] of FPS_KINDS.slice(1)) if (m.test(n)) return k;
  return 6;
}
const fpsPower = (p) => +(p.item?.weapon?.damage?.base || 0) * Math.max(1, +(p.item?.weapon?.damage?.pellets || 1));
// [{ n, label, items: [{id, label, kind, name}] }]: the numbers with something on them, 1 to 9, then 0.
function fpsHotbar() {
  const props = state?.props || [];
  const ent = (p) => ({ id: `prop:${p.name}`, label: propLabel(p), kind: 'prop', name: p.name, image: propThumb(p) });
  // Weapons only: a mod (a suppressor, a sight), a shield or a grenade has no number (the owner: "the suppressors are
  // not weapons theyre mods, so only weapons on the number hotkeys").
  const guns = props.filter((p) => p.item?.weapon && (p.item.kind || 'weapon') === 'weapon' && !isShield(p) && !isGrenadeProp(p));
  const out = FPS_KINDS.map(([n, label]) => ({ n, label, items: guns.filter((p) => fpsKindOf(p) === n).sort((a, b) => fpsPower(a) - fpsPower(b)).map(ent) })).sort((a, b) => a.n - b.n);
  const tools = [...props.filter((p) => !p.item && p.optics).map(ent), { id: 'toy:camera', label: 'Camera', kind: 'toy', name: 'camera', image: toyThumb({ id: 'camera' }) }];
  // No gaps (the owner: "4 is missing a wep, isnt that shotgun?"): the kinds he has, in order, on 1, 2, 3 and on.
  const has = out.filter((c) => c.items.length).slice(0, 9).map((c, i) => ({ ...c, n: i + 1 }));
  return [...has, { n: 0, label: 'Tools', items: tools }].filter((c) => c.items.length);
}
const fpsGrip = () => vr.gripOf(handIndex('right'));
function fpsPutAway() {
  const g = fpsGrip(), x = hands.held.get(g);
  if (!x) return false;
  if (x.g.loose) hands.gone(x.node); else hands.release(g);
  return true;
}
async function fpsEquip(e) {
  if (!vr) return false;
  fpsPutAway();
  const g = fpsGrip(), i = handIndex('right');
  if (e.kind === 'toy') { const toy = makeToy(e.name, toyCtx); return !!(toy && hands.spawn(i, g, toy.obj, toy.label, toy)); }
  const p = (state?.props || []).find((q) => q.name === e.name);
  return p ? spawnProp(p, i, g) : false;
}
function fpsHolding() {
  const x = vr && hands.held.get(fpsGrip());
  if (!x) return null;
  const p = x.prop && (state?.props || []).find((q) => q.name === x.prop);
  const lens = optics.of(x);
  return { name: x.prop || x.g.label, melee: x.node.userData.item === 'melee', lens: !!(lens && !lens.gun), weapon: !!(wfx.of?.(x.node) || x.node.userData.item), eat: !!(p?.consumable || p?.item?.consumable || FOOD.test(x.prop || x.g.label || '')) };
}
// E with food in hand: eaten, a quarter of his health back.
function fpsEat() {
  const x = hands.held.get(fpsGrip());
  if (!x) return false;
  const was = npcs.health ?? OWNER_HEALTH;
  npcs.health = Math.min(OWNER_HEALTH, was + 25);
  hands.gone(x.node);
  vrNote('fps', `ate ${x.prop || x.g.label}: health ${Math.round(was)} to ${Math.round(npcs.health)}`);
  fps?.toast(npcs.health > was ? `Ate it: health ${Math.round(npcs.health)}` : 'Ate it (health already full)', 1800);
  return true;
}
// F: a light from his head, where he looks (the room's baked surfaces by the torch's own term, the rest by a spot).
let fpsSpot = null;
function fpsLight(on) {
  if (!fpsSpot) { fpsSpot = new THREE.SpotLight(0xfff1d0, 0, 22, 0.5, 0.45, 1.2); fpsSpot.userData.fx = true; scene.add(fpsSpot, fpsSpot.target); }
  if (!on) { fpsSpot.intensity = 0; torch.lit = false; return; }
  const c = headCam(); if (!c) return;
  const at = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld), e = c.matrixWorld.elements, dir = new THREE.Vector3(-e[8], -e[9], -e[10]).normalize();
  fpsSpot.position.copy(at).addScaledVector(dir, 0.1); fpsSpot.target.position.copy(at).addScaledVector(dir, 5); fpsSpot.intensity = 30;
  torch.pos.value.copy(at); torch.dir.value.copy(dir); torch.lit = true; torch.seen = performance.now();
}
// On the screen in first person his rounds go where the cross is (as a gun zeroed to its sights): from the hip the
// hand only points near it, and a sight line over the barrel is a few degrees from the bore (2.5 on the shotgun).
let fpsAimCache = null;
let fpsAimWorld = null, fpsAimAt = 0;
function fpsZero() {
  if (!fps || fps.menu || !fpsAimWorld || performance.now() - fpsAimAt > 500) return;
  const x = hands.held.get(fpsGrip());
  if (x && wfx.of?.(x.node)) wfx.aimAt(x.node, fpsAimWorld);
}
// His gun's rounds, as a counter: in first person on the screen, the corner's (fps.js); in VR a small one on the gun
// (the owner, 2026-12-19: "for VR and FPS i need an ammo counter"). And its reload to be seen: a magazine that is
// its own part (the MAC-10's, the Barrett's) drops out and goes back in.
let ammoTag = null;
function heldGunAmmo() {
  for (const [g, x] of hands?.held || []) {
    const a = wfx.of?.(x.node) && wfx.ammo?.(x.node);
    if (a) return { ...a, node: x.node, grip: g, name: x.prop };
  }
  return null;
}
window.__ammo = () => { const a = heldGunAmmo(); return a && { rounds: a.rounds, cap: a.cap, mode: a.mode, reloading: a.reloading, p: a.p, name: a.name, tag: !!ammoTag?.visible, tagText: ammoTag?.userData.text || null }; };
function ammoText(a) { return a.reloading && !a.tube ? 'RELOAD' : `${a.rounds}/${a.cap}`; }
function ownerAmmo() {
  const a = vr ? heldGunAmmo() : null;
  // The magazine out and back in, by the reload's own time.
  for (const x of hands?.held?.values?.() || []) {
    const m = wfx.of?.(x.node) && x.node.getObjectByName('magazine_body');
    if (!m) continue;
    const st = wfx.ammo(x.node);
    if (!m.userData.home) m.userData.home = m.position.clone();
    const p = st?.p;
    if (p == null) { m.position.copy(m.userData.home); m.visible = true; continue; }
    const out = p < 0.3 ? p / 0.3 : p < 0.65 ? 1 : p < 0.95 ? 1 - (p - 0.65) / 0.3 : 0;
    m.position.copy(m.userData.home).y -= 0.2 * out * out;
    m.visible = !(p >= 0.3 && p < 0.65);
  }
  if (!a || !renderer.xr.isPresenting || fps) { if (ammoTag) ammoTag.visible = false; return; }
  if (!ammoTag) {
    const c = document.createElement('canvas'); c.width = 256; c.height = 96;
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    ammoTag = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
    ammoTag.renderOrder = 10; ammoTag.userData.fx = true; ammoTag.userData.ctx = c.getContext('2d'); ammoTag.userData.tex = tex;
    scene.add(ammoTag);
  }
  const text = ammoText(a);
  if (ammoTag.userData.text !== text) {
    const ctx = ammoTag.userData.ctx, low = !a.reloading && a.rounds <= Math.max(1, Math.ceil(a.cap * 0.2));
    ctx.clearRect(0, 0, 256, 96);
    ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.beginPath(); ctx.roundRect(4, 4, 248, 88, 18); ctx.fill();
    ctx.fillStyle = a.reloading ? '#fbbf24' : low ? '#f87171' : '#e5e7eb'; ctx.font = 'bold 56px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 128, 50);
    ammoTag.userData.tex.needsUpdate = true; ammoTag.userData.text = text;
  }
  // Beside the gun, above its grip on the side toward his eyes: a glance down the gun reads it.
  const sc = new THREE.Vector3().setFromMatrixScale(vr.rig.matrixWorld).x || 1;
  const s = a.node.getObjectByName('sight') || a.node, at = s.getWorldPosition(new THREE.Vector3());
  // On the side of the gun toward his face (the gun's own left or right as he holds it), a little above its top; held
  // up to aim (his eye behind it), its left.
  const up = new THREE.Vector3(0, 1, 0).transformDirection(a.node.matrixWorld), fwd = new THREE.Vector3(0, 0, 1).transformDirection(a.node.matrixWorld);
  const c = headCam(), eye = c ? new THREE.Vector3().setFromMatrixPosition(c.matrixWorld) : at.clone();
  const side = eye.clone().sub(at); side.addScaledVector(fwd, -side.dot(fwd)).addScaledVector(up, -side.dot(up));
  if (side.length() < 0.03 * sc) side.set(-1, 0, 0).transformDirection(a.node.matrixWorld); else side.normalize();
  ammoTag.position.copy(at).addScaledVector(up, 0.025 * sc).addScaledVector(side, 0.045 * sc);
  ammoTag.scale.set(0.075 * sc, 0.028 * sc, 1);
  ammoTag.visible = true;
}
// A gun's iron sight line in its own frame (the owner, 2026-12-19: "it doesnt line them up in front of the cam so i
// can use them to aim"): its sight node is a point on the gun's top, not the line one looks along (the MAC-10's is
// on the back of its receiver, and the eye put there saw the back plate). The line: over the top of what stands on
// the gun's middle line by its sight node (the rear sight) and the top of what stands on it toward the muzzle (the
// front sight). Kept on the gun; null without the two nodes or a model to read.
// A red dot or holo built into the gun (the store's weapon.sight.type, BnB #3910 10540: the AKM's, the SS2's, the
// M4A1's): looked through at its eye node, along the bore. Null for irons, scopes and guns without the mark.
function builtInDot(wd) {
  const sg = wd?.w?.sight;
  if (!sg || (sg.type !== 'reflex' && sg.type !== 'holo')) return null;
  return (sg.eye_node && wd.root.getObjectByName(sg.eye_node)) || wfx.socket(wd, 'sight') || null;
}
function ironLine(node) {
  if (node.userData.ironLine !== undefined) return node.userData.ironLine;
  let line = null;
  const s = node.getObjectByName('rear_sight') || node.getObjectByName('sight'), m = node.getObjectByName('muzzle');
  if (s && m) {
    node.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(node.matrixWorld).invert();
    const sp = s.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv), mp = m.getWorldPosition(new THREE.Vector3()).applyMatrix4(inv);
    if (mp.z - sp.z > 0.03) {
      // The gun's top along its middle line, from its rear sight to its muzzle (what is fitted on it, a suppressor,
      // included: aiming goes by the mods on it).
      const pts = [], v = new THREE.Vector3(), k = new THREE.Matrix4(), seen = (o) => { for (let x = o; x && x !== node; x = x.parent) if (!x.visible) return false; return true; };
      node.traverse((o) => {
        const pos = o.isMesh && seen(o) && o.geometry?.attributes?.position;
        if (!pos || o.isSkinnedMesh) return;
        k.multiplyMatrices(inv, o.matrixWorld);
        const step = Math.max(1, Math.floor(pos.count / 150000));
        for (let i = 0; i < pos.count; i += step) {
          v.fromBufferAttribute(pos, i).applyMatrix4(k);
          if (Math.abs(v.x - sp.x) <= 0.008 && v.z > sp.z - 0.04 && v.z < mp.z + 0.01) pts.push(v.y, v.z);
        }
      });
      // The rear sight's top; then the line from it over everything ahead (touching the highest-standing thing: the
      // front sight, or a fitted part that would stand in the way), so nothing of the gun is before his eye.
      let ry = -Infinity, rz = sp.z;
      for (let i = 0; i < pts.length; i += 2) if (Math.abs(pts[i + 1] - sp.z) < 0.04 && pts[i] > ry) { ry = pts[i]; rz = pts[i + 1]; }
      let slope = -Infinity, fz = mp.z;
      for (let i = 0; i < pts.length; i += 2) { const dz = pts[i + 1] - rz; if (dz > 0.03) { const t = (pts[i] - ry) / dz; if (t > slope) { slope = t; fz = pts[i + 1]; } } }
      // Sights that look along the gun: within 10 degrees of its length (a tall rear sight over a low front, as a
      // MAC-10's, slopes it a few: the rounds are zeroed to it, fpsZero).
      if (Number.isFinite(ry) && Number.isFinite(slope) && Math.abs(Math.atan(slope)) < 0.18) {
        line = { rear: new THREE.Vector3(sp.x, ry + 0.002, rz), front: new THREE.Vector3(sp.x, ry + 0.002 + slope * (fz - rz), fz) };
      }
    }
  }
  node.userData.ironLine = line;
  return line;
}
// The barrel's way in the world (a scope looks down it): the gun's own, else its +Z.
function fpsBarrel() {
  const x = vr && hands.held.get(fpsGrip());
  if (!x || x.node.userData.item === 'melee') return null;
  const o = optics.of(x);
  // A rangefinder (a lens, not a gun): the way it looks, +Z of its eye; held so always (the owner: "the range
  // finders need to be tilted back 90 degrees in fps mode": a held pose made for a real controller's grip).
  if (o && !o.gun) { o.eye.updateWorldMatrix(true, false); return Object.assign(new THREE.Vector3(0, 0, 1).transformDirection(o.eye.matrixWorld), { always: true }); }
  // Iron sights: the sight line, rear to front, is what goes along his look (a red dot: the bore, zeroed to the cross).
  const wd = wfx.of?.(x.node), il = !o && wd && !modReflex(wd.root, wd.item) && !builtInDot(wd) && ironLine(x.node);
  if (il) return il.front.clone().applyMatrix4(x.node.matrixWorld).sub(il.rear.clone().applyMatrix4(x.node.matrixWorld)).normalize();
  const g = o?.gun;
  // A built-in red dot or holo (the store's sight.type): the bore, as a fitted red dot is.
  const mz = !g && wd && builtInDot(wd) ? wfx.socket(wd, 'muzzle') || muzzleOf(wd.root) : null;
  const d = g?.dir?.() || (mz ? aimOf(mz, wd.root) : null) || (wd ? new THREE.Vector3(0, 0, 1).transformDirection(x.node.matrixWorld) : null);
  return d ? d.clone().normalize() : null;
}
function fpsSight() {
  const x = vr && hands.held.get(fpsGrip());
  if (!x) return null;
  const o = optics.of(x);
  if (o?.eye) return { at: o.eye.getWorldPosition(new THREE.Vector3()), gun: !!o.gun };
  if (x.node.userData.item === 'melee' || !wfx.of?.(x.node)) return null;
  // What he aims by, by the gun's mods: a scope (above), a red dot, else its iron sights.
  const wd = wfx.of(x.node), rd = modReflex(wd.root, wd.item);
  if (rd) return { at: rd.eye.getWorldPosition(new THREE.Vector3()), gun: true, iron: true, reflex: rd.def || true };
  const bd = builtInDot(wd);
  if (bd) return { at: bd.getWorldPosition(new THREE.Vector3()), gun: true, iron: true, reflex: true };
  const il = ironLine(x.node);
  if (il) return { at: il.rear.clone().applyMatrix4(x.node.matrixWorld), gun: true, iron: true };
  const s = x.node.getObjectByName('rear_sight') || x.node.getObjectByName('sight');
  return s ? { at: s.getWorldPosition(new THREE.Vector3()), gun: true, iron: true } : null;
}
// For the tests: the sight's way off the line of his eye (m), how far ahead, and the gun's angle to his look (deg).
window.__fpsSightCheck = () => {
  const s = fpsSight(), c = headCam(), x = hands.held.get(fpsGrip());
  if (!s || !c || !x) return null;
  const inv = new THREE.Matrix4().copy(c.matrixWorld).invert(), l = s.at.clone().applyMatrix4(inv);
  const look = new THREE.Vector3(0, 0, -1).transformDirection(c.matrixWorld);
  const gunDir = fpsBarrel() || new THREE.Vector3(0, 0, 1).transformDirection(x.node.matrixWorld);
  // Anything of the gun on his line of sight within 3 m (its own body before his eye blocks the view).
  const eye = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld), rc = new THREE.Raycaster(eye, look, 0, 3);
  const hits = rc.intersectObject(x.node, true).filter((h) => h.object.isMesh);
  const il = ironLine(x.node);
  const bore = new THREE.Vector3(0, 0, 1).transformDirection(x.node.matrixWorld);
  return { off: +Math.hypot(l.x, l.y).toFixed(4), ahead: +(-l.z).toFixed(3), deg: +THREE.MathUtils.radToDeg(gunDir.angleTo(look)).toFixed(2), iron: !!s.iron, reflex: !!s.reflex,
    line: !!il, blocked: hits.length ? +hits[0].distance.toFixed(3) : null, by: hits.length ? `${hits[0].object.name}<${hits[0].object.parent?.name || ''}` : null,  bore_deg: +THREE.MathUtils.radToDeg(bore.angleTo(look)).toFixed(2) };
};
// What the aim did, in the log (the owner, 2026-12-20: "right click still doesnt work to aim, it makes the gun like
// rotate in mid air", not seen in the tests): each second of an aim, up to six, the gun, how far its sight is off his
// eye's line, the gun's angle to his look, the hand's correction, and how far the gun turned against his head since.
const aimLog = { n: 0, q: null };
setInterval(() => {
  if (!fps?.adsHeld) { aimLog.n = 0; aimLog.q = null; return; }
  if (aimLog.n >= 6) return;
  const c = window.__fpsSightCheck?.(), x = hands.held.get(fpsGrip()), cam = headCam();
  if (!x || !cam) { if (aimLog.n++ === 0) vrNote('fps_aim', `right-click held with nothing aimable in hand (${fpsHolding()?.label || 'empty'})`); return; }
  const rel = cam.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(x.node.getWorldQuaternion(new THREE.Quaternion()));
  const turned = aimLog.q ? THREE.MathUtils.radToDeg(aimLog.q.angleTo(rel)).toFixed(1) : '-';
  aimLog.q = rel;
  vrNote('fps_aim', `${aimLog.n}s ${x.prop || x.g?.label || '?'}: ${c ? `sight ${(c.off * 1000).toFixed(0)} mm off his eye line, ${c.ahead} m ahead, gun ${c.deg} deg to his look, ${c.iron ? 'iron sights' : 'scope or none'}` : 'no sight found'}; hand fix ${(fps.adsFix.length() * 100).toFixed(1)} cm, barrel fix ${fps.barrelFix ? THREE.MathUtils.radToDeg(2 * Math.acos(Math.min(1, Math.abs(fps.barrelFix.w)))).toFixed(0) : 0} deg; turned ${turned} deg against his head since the last`);
  aimLog.n++;
}, 1000);
// For the tests: the scope's picture against his look before he raised it (deg between the two; 0: dead on).
window.__fpsScopeCheck = (look) => {
  const v = optics.v; if (!v?.cam || !optics.shown) return null;
  const d = v.cam.getWorldDirection(new THREE.Vector3());
  return { deg: +THREE.MathUtils.radToDeg(d.angleTo(new THREE.Vector3(...look))).toFixed(3), shown: optics.shown.name };
};
window.__fpsLook = () => { const c = headCam(); return new THREE.Vector3(0, 0, -1).transformDirection(c.matrixWorld).toArray(); };
window.__fpsTurn = (a) => { fps.yaw += a; return fps.yaw; };   // tests: turn him about
window.__fpsHolding = () => fpsHolding();
window.__ownerHealth = (v) => { if (v != null) npcs.health = v; return npcs.health; };
// The first-person button: on, the page reloads as a flat headset played by keyboard and mouse; off, back to the page.
$('fps')?.addEventListener('click', () => setFps(!fpsWanted()));
if ($('fps')) { $('fps').textContent = fpsDevice ? 'Leave FPS' : 'FPS'; $('fps').title = fpsDevice ? 'Back to the normal page' : 'Play on this screen, first person, with keyboard and mouse (no headset)'; }
if (fpsDevice) {
  // The mouse-drag camera stays out of it: with the mouse locked to the view its pointer capture throws.
  if (controls) controls.enabled = false;
  fps = new Fps({
    device: fpsDevice, canvas: renderer.domElement,
    camera: () => headCam(),
    // What right-click lines up with his eye: a scope's eyepiece, else the gun's own iron sights (the owner,
    // 2026-12-19: "right click for aim should work on iron sights in fps and line up so it can be used to aim").
    sight: () => fpsSight(),
    barrel: () => fpsBarrel(),
    // The headset's space in the world: the rig's turn (a snap turn, a room's) between the hands' own and the world's.
    space: () => (vr?.rig ? vr.rig.getWorldQuaternion(new THREE.Quaternion()) : new THREE.Quaternion()),
    // flat: the FPS view's 2D menu shows it; the watch and the floating panel stay away.
    toggleWatch: (on, flat) => { if (vr) vr.wristHide = !!(on && flat); if (on) { if (vr && !flat) vr.panelForce = true; openWatchMenu(); } else { watchMenuTo(null); if (vr) vr.projection = null; } },
    health: () => ({ hp: Math.max(0, Math.round(npcs.health)), max: OWNER_HEALTH }),
    vehicleHp: () => (vehicle.driving || vehicle.wrecked ? vehicle.hpInfo() : null),
    recover: () => vehicle.recover(),
    // His own photo and video of his view, by key (the owner, 2026-12-22: "a record or a snapshot hotkey and record what
    // im doing and looking at"): as he sees it, first or third person, in his captures.
    photo: () => quickPhoto(),
    record: () => ownerRecord(),
    vehicleSpeed: () => { if (!vehicle.driving) return null; const g = vehicle.sim?.gear; return { mps: vehSpeed(), gear: g == null ? '' : g < 0 ? 'R' : g === 0 ? 'N' : String(g) }; },
    watchState: () => (vr ? { menu: vr.wristMenu, nav: vr.wristNav, pj: vr.projection, color: vr.wristColor } : null),
    note: (k, t) => vrNote(k, t),
    leave: () => setFps(false),
    stay: () => toggleStay(),
    // How far the eye's line goes to what it meets (the room or an enemy), in the headset's metres.
    aimDist: () => {
      const c = headCam(); if (!c) return 25;
      // Ten times a second is enough for where the cross meets the room (a cast a frame over a big set cost a tenth of it).
      const o = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld), e = c.matrixWorld.elements, sc = new THREE.Vector3().setFromMatrixScale(vr.rig.matrixWorld).x || 1;
      fpsRay.set(o, new THREE.Vector3(-e[8], -e[9], -e[10]).normalize()); fpsRay.far = 400 * sc;
      // Its distance is kept a tenth of a second; the point is always on his eye's line now (his rounds go to it).
      const nowA = performance.now();
      if (fpsAimCache && nowA - fpsAimCache.t < 100) { fpsAimWorld = o.clone().addScaledVector(fpsRay.ray.direction, fpsAimCache.w); fpsAimAt = nowA; return fpsAimCache.d; }
      const targets = [stageSet.world, ...npcs.live.filter((n) => !n.dead).map((n) => n.holder)].filter(Boolean);
      const hit = fpsRay.intersectObjects(targets, true).find((h) => { for (let x = h.object; x; x = x.parent) if (!x.visible || x.userData?.ui || x.userData?.fx) return false; return true; });
      // Where the cross is on, for his rounds (zeroed to it, from the hip and down the sights: fpsZero).
      fpsAimWorld = hit ? hit.point.clone() : o.clone().addScaledVector(fpsRay.ray.direction, 400 * sc);
      fpsAimAt = performance.now();
      fpsAimCache = { t: nowA, d: hit ? hit.distance / sc : 25, w: hit ? hit.distance : 400 * sc };
      return fpsAimCache.d;
    },
    // (First person can start, third person saved, before his body's loader is made further down this file: the
    // owner's page, 2026-12-21, "fps isnt working for me": reading it then threw and the page stopped.)
    hasBody: () => { let b = null; try { b = ownerBody; } catch { /* not made yet */ } return !!(b?.vrm || b?.id || localStorage.getItem('avatarx.ownerBody')); },
    // The hotbar (1 to 9): his weapons as the Loadout lists them, then his tools (a lens: the rangefinder), the Camera.
    hotbar: () => fpsHotbar(),
    grenades: () => (state?.props || []).filter(isGrenadeProp).map((p) => ({ id: `prop:${p.name}`, label: propLabel(p), kind: 'prop', name: p.name, image: propThumb(p) })),
    equip: (e) => fpsEquip(e),
    holding: () => fpsHolding(),
    putAway: () => fpsPutAway(),
    release: () => { const g = fpsGrip(); if (hands.held.get(g)) hands.release(g); },
    eat: () => fpsEat(),
    light: (on) => fpsLight(on),
    ammo: () => { const m = turrets.manned(); if (m?.man?.kind === 'fps') return m.t.heat ? { rounds: Math.round((1 - m.heat) * 100), cap: 100, mode: m.lock > 0 ? 'overheated' : 'heat', reloading: m.lock > 0, p: 0 } : { rounds: m.rounds, cap: Math.round(+m.t.ammo?.capacity || 0) || 1, mode: 'turret', reloading: m.reload > 0, p: m.reload > 0 ? 1 - m.reload / (+m.t.ammo?.reload_s || 1) : 0 }; const x = vr && hands.held.get(fpsGrip()), a = x && wfx.of?.(x.node) && wfx.ammo(x.node); return a || null; },
    turret: { use: () => turretUse(), fire: (on) => turrets.fpsFire(on), key: () => turretKey(), manned: () => turrets.manned()?.man?.kind === 'fps' },
    rays: (on) => { vr?.controllers?.forEach((c, i) => { if (c.userData.ray) c.userData.ray.visible = on && i === 1; }); },
    // The attack key: on as the watch's Start attack does it, off as its Stop attack; and the wave for the heads-up.
    attack: () => (npcs.attack ? (npcAttack(false), 'off') : npcAttack(true) ? 'on' : 'none'),
    wave: () => npcs.waveInfo(),
    // Vehicles from the keyboard: in it, or within reach of its side (its half length and 2 m), and getting in or out.
    ride: {
      state: () => {
        if (!vehicle.shown || !vehicle.g) return null;
        const title = vehicle.c.title || 'vehicle';
        if (vehicle.driving) return { in: true, title, space: !!vehicle.sim?.s?.fly?.space };
        const at = vehicle.g.getWorldPosition(new THREE.Vector3()), eye = new THREE.Vector3().setFromMatrixPosition(renderer.xr.getCamera().matrixWorld);
        const near = !vehicle.wrecked && Math.hypot(at.x - eye.x, at.z - eye.z) < (vehicle.c.size?.[2] || 3) / 2 + 2 && Math.abs(at.y - eye.y) < 3;
        // The seat nearest him (the driver's door, the passenger's, the gun's: the owner, 2026-12-20: "walk up and
        // press E to get in the turret too"), not the agent's.
        const seat = near ? vehicle.nearestSeat(eye, riding ? [riding.seat] : []) : null;
        return { in: false, near, title, seat, role: seat == null ? null : vehicle.role(seat) };
      },
      use: () => {
        const s = fpsRide();
        if (!s) return null;
        if (s.in) { if (safariHolds()) { fps?.toast('On the safari you stay in the jeep to the lodge (the menu can end it)', 2500); return { in: true, title: s.title }; } vehicle.leave(); return { in: false, title: s.title }; }
        if (s.near) { vehicle.board(s.seat ?? 0); return vehicle.driving ? { in: true, title: s.title, role: vehicle.role(vehicle.ownerSeat) } : null; }
        return null;
      },
      horn: () => vehAudio.horn(),
      // Parked (held where it is, hands free: his own gun fires) or driving again (B).
      park: () => { if (!vehicle.driving) return null; vehicle.setHold(!vehicle.hold); if (vehicle.hold) for (const u of liveGuns()) if (u.man?.kind === 'fps') turrets.leave(u); return vehicle.hold; },
      parked: () => vehicle.driving && vehicle.hold && !onGunnerSeat(),
      // The saucer's mode (drive, fly, water), how many it has, and the next one (M).
      mode: () => (vehicle.driving ? vehicle.mode : null),
      rider: () => !!(vehicle.driving && vehicle.sim?.s?.ride),
      implement: () => (vehicle.driving && vehicle.mode === 'drive' && vehicle.pilot === 'owner' ? vehicle.implementsList()[0] || null : null),
      modes: () => (vehicle.driving ? vehicle.c.modes?.length || 1 : 0),
      next: () => (vehicle.driving ? vehicle.nextMode() : null),
      // His click aboard: the vehicle's gun if it is free (or his); else what is in his hand fires, at the wheel too
      // (the owner, 2026-12-22: "while driving the jeep ... shoot with m1 with the users held weapon"): one hand on
      // the wheel, the gun in the other, aimed where he looks. His rounds meet his own vehicle as anything else: the
      // jeep's windshield up stops a shot ahead, folded flat it is out of the way.
      fire: (on) => { const u = driverGun(); if (u) { turrets.fpsFire(on); return true; } return false; },
      // The crew: the agent at the wheel or not (L), on the gun or not (U), and where it drives (G: where he looks).
      pilot: () => (vehicle.pilot === 'agent' ? agentDrive(false) : agentDrive(true)),
      gunner: () => agentGun(!agentOnGun()),
      // The windshield folded or raised (the owner, 2026-12-23), else its doors and hatches all opened or shut.
      // The saucer's force field (off when it comes out).
      hasField: () => !!vehicle.parts?.field,
      field: () => vehicle.setField(),
      hasHatch: () => vehicle.hatches().some((x) => x.id === 'windshield') ? 'windshield' : vehicle.hatches().some((x) => x.id === 'top') ? 'top' : vehicle.hatches().length ? 'doors' : '',
      hatch: () => {
        const hs = vehicle.hatches();
        if (!hs.length) return { ok: false, why: 'it has no windshield, doors or hatches' };
        const ws = hs.find((x) => x.id === 'windshield' || x.id === 'top');
        if (ws) { vehicle.hatch(ws.id); return { ok: true, label: hatchLabel(ws) }; }
        const open = !hs.some((x) => x.open);
        for (const x of hs) vehicle.hatch(x.id, open);
        return { ok: true, label: open ? 'Opened its doors and hatches' : 'Shut its doors and hatches' };
      },
      seat: () => ownerNextSeat(),
      there: () => { if (vehicle.pilot !== 'agent') return { ok: false, why: 'you have the wheel' }; const p = lookPoint(); if (!p) return { ok: false, why: 'look at the ground to send it there' }; autopilot.goTo(p, 'where he looks'); return { ok: true }; },
      crew: () => ({ pilot: vehicle.pilot, seat: vehicle.ownerSeat, agentGun: agentOnGun(), gun: !!liveGuns()[0], auto: autopilot.state }),
      gun: () => { const u = liveGuns().find((x) => x.man?.kind === 'fps') || liveGuns().find((x) => x.t.control?.manned && !x.man); return u ? { name: u.label || u.p.name, rounds: u.rounds, cap: Math.round(+u.t.ammo?.capacity || 0) } : null; },
      // The agent in or out of the seat beside him (N).
      agent: () => { if (!vehicle.shown) return 'none'; if (riding) { rideAlong(false); return 'out'; } const r = rideAlong(true); return r.ok ? 'in' : r.why; },
      // The handbrake, held (his sprint key while driving).
      hand: (on) => { vehicle.hand = !!on && vehicle.driving; },
    },
  });
  function fpsRide() { return fps?.h?.ride?.state?.() ?? null; }
  window.__fps = () => fps.snapshot();
  window.__fpsHotbar = () => fpsHotbar().map((c) => [c.n, c.label, c.items.map((e) => e.name)]);
  fpsLight(false);   // its light in the scene from the start: one added later rebuilds every material's shader
  window.__fpsObj = fps;
  // On a phone (a touch screen, no mouse; or ?touch=1): FPS mode by thumbs (touch.js).
  if (isTouchOnly() || new URLSearchParams(location.search).get('touch') === '1' || localStorage.getItem('avatarx.touch') === '1') {
    touchPlay = new TouchPlay(fps, { riding: () => !!fps.h.ride?.state?.()?.in, slots: () => (fps.h.hotbar?.() || []).map((c) => c.n) });
    window.__touch = () => touchPlay.snapshot();
    window.__touchObj = touchPlay;
    vrNote('fps', 'touch controls on (a phone)');
  }
  // Tests: the view turned onto the i-th live enemy's chest.
  window.__fpsFaceNpc = (i = 0) => {
    const n = npcs.live.filter((x) => !x.dead)[i];
    if (!n) return false;
    const p = n.holder.getWorldPosition(new THREE.Vector3()); p.y += (+n.def.height_m || 1.8) * 0.6 * (n.holder.getWorldScale(new THREE.Vector3()).y || 1);
    const d = p.sub(new THREE.Vector3().setFromMatrixPosition(headCam().matrixWorld)).applyQuaternion(vr.rig.getWorldQuaternion(new THREE.Quaternion()).invert());
    fps.yaw = Math.atan2(-d.x, -d.z); fps.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    return +d.length().toFixed(2);
  };
  // Into the view by itself once the page has its agent: no headset to put on, nothing to press.
  const go = setInterval(() => {
    if (renderer.xr.isPresenting) { clearInterval(go); return; }
    if (!state || !vr) return;
    clearInterval(go);
    phoneWatch('first person starting');
    vr.enter('vr').then(() => { vrNote('fps', 'first person started'); phoneWatch('first person started'); }).catch((e) => { report('fps', `first person did not start: ${e.message}`); addMsg('error', `First person did not start: ${e.message}`); });
  }, 500);
}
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
  const body = JSON.stringify({ kind, note: String(note).slice(0, 200), device: deviceKind() });
  const ns = (window.__notes ||= []); ns.push(`${kind} ${String(note).slice(0, 200)}`); if (ns.length > 200) ns.shift();   // (the tests read them)
  if (!navigator.sendBeacon?.('/api/client-log', new Blob([body], { type: 'application/json' }))) report(kind, note);
}
// A phone's own record of how it goes (the owner, 2026-12-23: "mobile still crashes for me"; its page died with
// nothing said): from the start of loading, every 10 s for 3 minutes, what it holds and how it draws, sent by beacon
// so the last one before it dies is in the server's log; a lost WebGL context and the page going away said at once.
let phoneBeat = null;
function phoneWatch(stage) {
  if (!onPhone()) return;
  vrNote('phone', `${stage}: ${gpuName()}, ua ${/Android|Mobile/i.test(navigator.userAgent) ? 'mobile' : 'desktop-mode'}, room textures capped ${stageSet.maxTexture || 'no'}, avatar budget ${Math.round(textureBudget() / 1e6)} MB, ${navigator.deviceMemory ?? '?'} GB, ${innerWidth}x${innerHeight} at ${devicePixelRatio}`);
  if (phoneBeat) return;
  const t0 = performance.now(); let last = 0, frames0 = 0;
  const beat = () => {
    const t = (performance.now() - t0) / 1000, m = performance.memory, r = renderer.info, vs = window.__vrState?.() || {};
    const fpsNow = vs.frames != null ? Math.round((vs.frames - frames0) / Math.max(1, t - last)) : null; frames0 = vs.frames ?? 0; last = t;
    // (Short: the log keeps 200 characters. ktx2 the room's textures done/started; agent and twin: up, loading, none.)
    const K = ktx2Stats, L = window.__lite;
    vrNote('phone', `${Math.round(t)}s ${fpsNow ?? '?'}fps ${r.render.calls}d ${r.memory.textures}tx | ktx2 ${K.done}/${K.started}${K.failed ? ` f${K.failed}` : ''}${K.workerErrors ? ` we${K.workerErrors} ${K.last}` : ''} | room ${stageSet?.doc?.id ? 'up' : (stageSet?.phase || '-').replace('fetching ', 'got ')} | agent ${window.__avatar?.ready ? 'up' : 'loading'}${L ? ` ${L.loadedMB}MB` : ''} twin ${twin ? 'up' : twinFor ? 'loading' : '-'}`);
    if (t > 180) { clearInterval(phoneBeat); phoneBeat = true; }
  };
  phoneBeat = setInterval(beat, 3000);
  renderer.domElement.addEventListener('webglcontextlost', () => vrNote('phone', `WebGL context lost at ${Math.round((performance.now() - t0) / 1000)} s`));
  addEventListener('pagehide', () => vrNote('phone', `page going away at ${Math.round((performance.now() - t0) / 1000)} s`));
  document.addEventListener('visibilitychange', () => { if (document.hidden) vrNote('phone', `page hidden at ${Math.round((performance.now() - t0) / 1000)} s`); });
  addEventListener('error', (e) => vrNote('phone', `error: ${String(e.message).slice(0, 150)}`));
  addEventListener('unhandledrejection', (e) => vrNote('phone', `rejection: ${String(e.reason?.message || e.reason).slice(0, 150)}`));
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
    vrNote('vr_started', `page ${status?.version || '?'}, session in ${ms()} ms, ${session?.visibilityState}, try ${window.__vrRetried ? 2 : 1}`);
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
// Where his body's hands go. On the screen in a seat (the owner, 2026-12-22: "3rd person view in the jeep shows 2
// agent avatars with 1 in t pose": as a passenger his arms reached for the screen's stand-in hands, level ahead):
// at the wheel, on its grips (the left alone with a gun in his right); otherwise an empty hand keeps the seat's pose
// and only a hand holding something goes to it.
function ownerHands() {
  if (!fps) return xrHands();
  const g = vehicleGrips?.();
  if (!ownerBody.seat) return g || xrHands();
  const xr = xrHands(), holding = (i) => !!hands.held.get(vr?.gripOf(i))?.node;
  return [0, 1].map((i) => (g?.[i]) || (holding(i) ? xr[i] : null));
}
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
let agentFace = null, faceDue = null, faceAgain = [], faceSig = null, faceSigAt = 0, faceN = 0;
window.__faceAgain = () => { faceDue = { id: vrmId, at: performance.now() }; };
window.__faceN = () => faceN;
// The agent's own profile picture (state.agent_face, the one it uses on its chats: the owner, 2026-12-17), when the
// agent has given one: it is the picture beside its words; the body's face only until then or without one.
let ownFaceImg = null;
// The patch the agent chose (patch.js): its picture onto the hook-and-loop panels of what it wears, looked at twice a
// second (a helmet put on later gets it too).
const patches = new Patches();
let patchImg = null, patchAt = 0;
function stepPatches() {
  const now = performance.now();
  if (now - patchAt < 500) return;
  patchAt = now;
  const f = state?.agent_patch || '';
  if (!f) { patches.set('', null); patchImg = null; return; }
  if (patchImg?.dataset.id !== f) { patchImg = new Image(); patchImg.dataset.id = f; patchImg.onerror = () => report('patch_failed', 'the patch picture did not load'); patchImg.src = `/api/pictures/${f}`; }
  if (!patchImg.complete || !patchImg.naturalWidth) return;
  patches.set(f, patchImg);
  for (const slot of motion?.props?.held?.values() || []) if (slot.obj && slot.frame?.visible) patches.dress(slot.obj);
}
window.__patches = () => ({ id: patches.id, on: [...patches.made].filter((m) => m.parent).map((m) => ({ panel: m.parent.name, at: m.getWorldPosition(new THREE.Vector3()).toArray(), w: +m.geometry.parameters.width.toFixed(3), h: +m.geometry.parameters.height.toFixed(3), out: new THREE.Vector3(0, 0, 1).applyQuaternion(m.getWorldQuaternion(new THREE.Quaternion())).toArray().map((v) => +v.toFixed(2)), up: new THREE.Vector3(0, 1, 0).applyQuaternion(m.getWorldQuaternion(new THREE.Quaternion())).toArray().map((v) => +v.toFixed(2)) })) });
function ownFace() {
  const f = state?.agent_face || '';
  if (!f) { ownFaceImg = null; return null; }
  if (ownFaceImg?.dataset.id !== f) {
    ownFaceImg = new Image(); ownFaceImg.dataset.id = f; ownFaceImg.dataset.n = '0';
    ownFaceImg.onload = () => { ownFaceImg.dataset.n = '1'; };
    ownFaceImg.onerror = () => report('face_failed', 'the agent picture did not load');
    ownFaceImg.src = `/api/pictures/${f}`;
  }
  return ownFaceImg.complete && ownFaceImg.naturalWidth ? ownFaceImg : null;
}
window.__ownFace = () => { const f = ownFace(); return f ? { id: f.dataset.id, w: f.naturalWidth, h: f.naturalHeight } : null; };
let viewerEyes = 0, sizedRest = null, eyeSamples = [], sizeSaid = 0;
function setVrSize(x) { vrSize = x; localStorage.setItem('avatarx.vrSize', String(x)); if ($('vr-size')) $('vr-size').value = String(x); if (vr) vr.lastDrawn = ''; }
function nextVrSize() { setVrSize(VR_SIZES[(VR_SIZES.indexOf(vrSize) + 1) % VR_SIZES.length]); }
function fitToViewer(head) {
  if (!vrm) return;
  let s = 1;
  if (renderer.xr.isPresenting && head) {
    // His height above his own floor (the headset's tracked floor, the rig), not above the agent's: put on an upper
    // floor or a roof, the room's height under him made him "taller" for the rest of the visit and the agent with him
    // (#4784 633: "it seems like you're a little bigger than 1x").
    const rig = vr?.rig, own = rig ? rig.worldToLocal(head.clone()).y * (rig.getWorldScale(new THREE.Vector3()).y || 1) : head.y;
    // His standing eye height: the 90th percentile of the last two minutes' heights between 1 and 2.1 m, one a half second.
    // The highest ever seen (to 2.2 m) kept one spike (the headset lifted on, put on a shelf) for the whole visit, and
    // the agent stood half again his height at "1x" (#4784 736: "way bigger than 1x, even though you're set to 1x").
    const now = performance.now();
    if (own >= 1.0 && own <= 2.1 && now - (eyeSamples.at(-1)?.t ?? -1e9) > 500) { eyeSamples.push({ t: now, y: own }); while (eyeSamples.length && now - eyeSamples[0].t > 120000) eyeSamples.shift(); }
    if (eyeSamples.length >= 4) { const ys = eyeSamples.map((e) => e.y).sort((x, y) => x - y); viewerEyes = ys[Math.floor((ys.length - 1) * 0.9)]; }
    else viewerEyes = Math.max(viewerEyes, Math.min(2.1, own));
    const eyes = viewerEyes >= 1.3 ? viewerEyes : 1.6;
    if (sizedRest?.v !== vrm) sizedRest = { v: vrm, h: meeting.restHeight(vrm) || 1.45 };
    // The head bone sits a little below the eyes: put the avatar's eyes at yours.
    s = THREE.MathUtils.clamp(((eyes - 0.06) * vrSize) / sizedRest.h, 0.2, 6);
    // In the page log when it changes by a tenth or more: his eyes and the scale it gave.
    if (Math.abs(s - sizeSaid) / Math.max(sizeSaid, 0.01) > 0.1) { sizeSaid = s; vrNote('vr_fit', `eyes ${viewerEyes.toFixed(2)} m, body ${sizedRest.h.toFixed(2)} m, size ${vrSize}x: scale ${s.toFixed(2)}`); }
  } else { viewerEyes = 0; eyeSamples = []; sizeSaid = 0; }
  if (Math.abs(vrm.scene.scale.x - s) > 1e-3) vrm.scene.scale.setScalar(s);
}
$('vr-size').replaceChildren(...VR_SIZES.map((x) => { const o = document.createElement('option'); o.value = String(x); o.textContent = x === 1 ? 'Your height' : `${x} × your height`; return o; }));
$('vr-size').value = String(vrSize);
$('vr-size').addEventListener('change', () => setVrSize(Number($('vr-size').value)));
window.__vrSize = () => ({ size: vrSize, eyes: viewerEyes, scale: vrm?.scene.scale.x ?? null, rest: sizedRest?.h ?? null });
// A test's measure of the body showing: its rest height as the sizing reads it, and its head's real height over its
// feet at scale 1 (both in metres).
window.__restCheck = () => { if (!vrm) return null; const s0 = vrm.scene.scale.x; vrm.scene.scale.setScalar(1); vrm.scene.updateMatrixWorld(true);
  const head = vrm.humanoid?.getNormalizedBoneNode('head'), foot = vrm.humanoid?.getNormalizedBoneNode('leftFoot'), T = THREE.Vector3;
  const r = { rest: meeting.restHeight(vrm), head: head ? +head.getWorldPosition(new T()).y.toFixed(3) : null, foot: foot ? +foot.getWorldPosition(new T()).y.toFixed(3) : null, root: +vrm.scene.position.y.toFixed(3) };
  vrm.scene.scale.setScalar(s0); vrm.scene.updateMatrixWorld(true); return r; };

// "You Died" (the owner, 2026-12-21: "a bloody drippy 'You Died' in 2d for fps and 3d for vr, before resetting
// them"): one drawing, the words in dark red with blood running down from them over a reddening dark; on the screen in
// FPS, on a panel held in front of his eyes in VR.
const DEATH_MS = 3800;
let death = null;
function deathDrips(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ x: Math.random(), w: 0.004 + Math.random() * 0.009, len: 0.12 + Math.random() * 0.45, speed: 0.5 + Math.random() * 0.9, delay: Math.random() * 0.6 });
  return out;
}
function drawDeath(g, W, H, t, d) {
  const k = Math.min(1, t / 0.9);
  g.clearRect(0, 0, W, H);
  const vg = g.createRadialGradient(W / 2, H / 2, H * 0.1, W / 2, H / 2, Math.max(W, H) * 0.75);
  vg.addColorStop(0, `rgba(30,0,0,${0.45 * k})`); vg.addColorStop(1, `rgba(70,0,0,${0.85 * k})`);
  g.fillStyle = vg; g.fillRect(0, 0, W, H);
  const fs = Math.round(Math.min(W / 5.2, H / 3.2)), cy = H * 0.44;
  g.font = `900 ${fs}px Georgia, "Times New Roman", serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  const tw = g.measureText('YOU DIED').width, x0 = W / 2 - tw / 2;
  g.globalAlpha = Math.min(1, t / 0.5);
  // The drips first, from the letters' lower edge, each a run and a bead at its end.
  const red = '#8f0606';
  for (const dr of d.drips) {
    const tt = Math.max(0, t - dr.delay), L = dr.len * H * (1 - Math.exp(-tt * dr.speed));
    if (L < 1) continue;
    const x = x0 + dr.x * tw, y = cy + fs * 0.28, w = dr.w * W;
    g.fillStyle = red; g.beginPath(); g.moveTo(x - w, y); g.lineTo(x + w, y); g.lineTo(x + w * 0.6, y + L); g.lineTo(x - w * 0.6, y + L); g.closePath(); g.fill();
    g.beginPath(); g.arc(x, y + L, w * 1.5, 0, Math.PI * 2); g.fill();
  }
  // Spatter.
  for (const s of d.spat) { g.fillStyle = `rgba(120,4,4,${0.85 * k})`; g.beginPath(); g.arc(W / 2 + s.x * tw * 0.7, cy + s.y * fs, s.r * fs * 0.06, 0, Math.PI * 2); g.fill(); }
  const tg = g.createLinearGradient(0, cy - fs / 2, 0, cy + fs / 2);
  tg.addColorStop(0, '#d21010'); tg.addColorStop(0.55, '#9a0707'); tg.addColorStop(1, '#5a0202');
  g.shadowColor = 'rgba(0,0,0,0.85)'; g.shadowBlur = fs * 0.12; g.shadowOffsetY = fs * 0.04;
  g.fillStyle = tg; g.fillText('YOU DIED', W / 2, cy);
  g.shadowBlur = 0; g.shadowOffsetY = 0; g.lineWidth = Math.max(1, fs * 0.015); g.strokeStyle = 'rgba(20,0,0,0.8)'; g.strokeText('YOU DIED', W / 2, cy);
  g.globalAlpha = 1;
}
function showDeath() {
  endDeath();
  const d = death = { t0: performance.now(), drips: deathDrips(22), spat: Array.from({ length: 14 }, () => ({ x: (Math.random() - 0.5) * 1.6, y: (Math.random() - 0.5) * 1.4, r: 0.3 + Math.random() })), fps: !!fps };
  if (fps || !renderer.xr.isPresenting) {
    const c = d.canvas = document.createElement('canvas'); c.className = 'death-2d';
    const dpr = Math.min(2, window.devicePixelRatio || 1); c.width = Math.round(innerWidth * dpr); c.height = Math.round(innerHeight * dpr);
    document.body.appendChild(c);
  } else {
    const c = d.canvas = document.createElement('canvas'); c.width = 1024; c.height = 512;
    d.tex = new THREE.CanvasTexture(c); d.tex.colorSpace = THREE.SRGBColorSpace;
    d.mesh = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.7), new THREE.MeshBasicMaterial({ map: d.tex, transparent: true, depthWrite: false, toneMapped: false }));
    d.mesh.renderOrder = 9999; d.mesh.userData.fx = true; d.mesh.userData.ui = true; scene.add(d.mesh);
  }
  vrNote('npc', 'you died');
}
function endDeath() {
  if (!death) return;
  death.canvas?.remove?.(); if (death.mesh) { scene.remove(death.mesh); death.mesh.geometry.dispose(); death.mesh.material.dispose(); death.tex.dispose(); }
  death = null;
}
function deathTick() {
  const d = death; if (!d) return;
  const t = (performance.now() - d.t0) / 1000;
  if (t * 1000 > DEATH_MS) { endDeath(); return; }
  const g = d.canvas.getContext('2d');
  drawDeath(g, d.canvas.width, d.canvas.height, t, d);
  if (d.mesh) {
    const cam = renderer.xr.isPresenting ? renderer.xr.getCamera() : camera;
    const p = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld), q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(cam.matrixWorld));
    d.mesh.position.copy(p).add(new THREE.Vector3(0, 0, -0.9).applyQuaternion(q));   // near: over the room, about 75 degrees across d.mesh.quaternion.copy(q);
    d.tex.needsUpdate = true;
  }
}
window.__die = () => npcs.hurt(1e6);
window.__death = () => (death ? { shown: true, kind: death.mesh ? '3d' : '2d', t: +((performance.now() - death.t0) / 1000).toFixed(2) } : { shown: false });
const ownerBody = new OwnerBody(scene);
// His own body's legs on foot: the page's walk (as the agent's) and a calm idle.
ownerBody.clips = () => { const have = new Set(state?.animations || []); return { walk: walkClip(false) || null, idle: ['idle-relaxed', 'idle-confident', 'idle-attentive', 'idle'].find((n) => have.has(n) && !refused(n)) || null }; };
window.__ownerGait = () => ownerBody.gaitNow();
// A body nobody has seen yet has its textures sent to the graphics chip and its shaders built on the first frame it
// is drawn: for a big body that froze the page for seconds on Enter VR ("page not responding", 2026-12-03). Done
// here ahead of time, the shaders without blocking the page where the browser can.
const warmKeys = new Set();
window.__warmKeys = () => [...warmKeys];
async function warmUp(obj) {
  if (!obj) return;
  const was = obj.visible;
  obj.visible = true;
  try {
    // Its textures to the GPU one at a time, a pause between (all at once was one long frame on his 1070).
    const tex = new Set();
    obj.traverse((o) => { for (const m of [].concat(o.material || [])) for (const v of Object.values(m)) if (v?.isTexture) tex.add(v); });
    for (const t of tex) { renderer.initTexture(t); await new Promise((ok) => setTimeout(ok, 0)); }
    await renderer.compileAsync(obj, camera, scene);
    // (Tests: what a warm-up built, off the frame, against what a frame had to build in it.)
    for (const p of renderer.info.programs || []) warmKeys.add(`${p.name}|${String(p.cacheKey || '')}`);
  } catch { /* drawing it will do the same, only later */ }
  obj.visible = was;
}
async function loadOwnerBody() {
  const id = localStorage.getItem('avatarx.ownerBody') || '';
  const a = state?.avatars?.find((x) => x.id === id);
  try { await ownerBody.load(a ? id : '', `/api/avatars/${id}/file`, a?.look); await warmUp(ownerBody.vrm?.scene); } catch (err) { addMsg('error', `Your body did not load: ${err.message}`); }
}
window.__loadOwnerBody = () => loadOwnerBody();
window.__warmUp = warmUp;
setModelWarm(warmUp);
stageSet.warm = warmUp;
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
// Games (mp.js): host in this room, join a friend's from a copied invite, leave.
function playUi() {
  const on = play.on;
  $('play-leave').hidden = !on; $('play-host').hidden = on; $('play-join').hidden = on;
  if (!on) $('play-box').hidden = true;
}
$('play-host').addEventListener('click', async () => {
  try {
    const r = await play.host($('play-mode').value);
    playInvite = r.code;
    if (r.qr) { drawQr(r.qr, $('play-qr')); $('play-box').hidden = false; }
    navigator.clipboard?.writeText(r.code).catch(() => {});
    $('play-note').textContent = `Hosting in ${r.set}. The invite is copied: send it to your friend (or their agent).`;
  } catch (e) { $('play-note').textContent = e.message; }
  playUi();
});
let playInvite = '';
$('play-copy').addEventListener('click', () => { navigator.clipboard?.writeText(playInvite).then(() => { $('play-note').textContent = 'Invite copied.'; }).catch((e) => { $('play-note').textContent = e.message; }); });
$('play-join').addEventListener('click', async () => {
  try {
    const code = ((await navigator.clipboard.readText()) || '').trim().match(/avatarx-play:[A-Za-z0-9_-]+/)?.[0];
    if (!code) { $('play-note').textContent = 'Nothing copied looks like a game invite (avatarx-play:…).'; return; }
    const r = await play.join(code);
    $('play-note').textContent = `In ${r.host}'s game.`;
  } catch (e) { $('play-note').textContent = e.message; }
  playUi();
});
$('play-voice').checked = !play.muted;
$('play-voice').addEventListener('change', async () => { await play.setMuted(!$('play-voice').checked); $('play-note').textContent = play.muted ? 'Friends do not hear you.' : 'Friends hear you (and your agent).'; });
window.__playMute = (on) => play.setMuted(on);
$('play-leave').addEventListener('click', async () => { await play.leave(); $('play-note').textContent = 'Left the game.'; playUi(); });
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
// In VR a swung hand punches (the store's bare-hand melee, rules v10): a fist moving faster than 1.2 m/s that is at
// a bot which reached you. Either hand, a gun in it or not; the game keeps the store's punch rate.
const punchHands = [null, null];
function gamePunches(dt) {
  if (!game.on || game.over || !game.melee || !vr || !renderer.xr.isPresenting || !(dt > 0)) { punchHands[0] = punchHands[1] = null; return; }
  for (const i of [0, 1]) {
    const p = vr.gripOf(i).getWorldPosition(new THREE.Vector3()), was = punchHands[i];
    punchHands[i] = p;
    if (!was || p.distanceTo(was) / dt < 1.2) continue;
    if (game.punch(p)) { vr.buzz(i, 0.8, 60); }
  }
}
window.__gamePunch = (instance) => !!game.punch(null, instance ? { instance } : {});
// On a screen: click the yard to shoot with the picked gun (1-4 pick, R reloads, F punches what reached you; a click
// on such a bot punches too when the gun will not fire). A drag still turns the view.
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
    else if (!game.punch(null)) itemSounds.play(g.prop, ['dry_fire']);
  });
  addEventListener('keydown', (e) => {
    if (!game.on || renderer.xr.isPresenting || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) return;
    const guns = game.guns(itemSounds.items);
    if (/^[1-4]$/.test(e.key)) { pick = +e.key - 1; addMsg('note', `Gun: ${guns[pick % Math.max(1, guns.length)]?.name || 'none'}`); }
    if (e.key === 'r' || e.key === 'R') { const g = guns[pick % Math.max(1, guns.length)]; if (g) { game.reload(g.serial); itemSounds.play(g.prop, ['mag_out', 'reload']); } }
    if (e.key === 'f' || e.key === 'F') game.punch(null);
  });
}
// Bowling on a screen: a double-click on a lane rolls the next ball from the foul line at that spot.
canvas.addEventListener('dblclick', (e) => {
  if (!bowling.on || game.on || renderer.xr.isPresenting || !stageSet.world) return;
  const r = canvas.getBoundingClientRect(), ray = new THREE.Raycaster();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
  const hit = ray.intersectObject(stageSet.world, true)[0];
  const aim = hit && bowling.aimAt(hit.point);
  if (aim) bowling.bowl(aim.lane, aim.aim, 7.5);
});
// Report a problem, in Settings: a line of your own, or one of the ready ones.
$('problem-send')?.addEventListener('click', async () => { if (await reportProblem($('problem-text').value)) $('problem-text').value = ''; });
$('problem-text')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('problem-send').click(); } });
for (const b of document.querySelectorAll('.problem-pick')) b.addEventListener('click', () => reportProblem(b.textContent));
fillVroidLinks();
// The headset's picture drawn at fewer pixels when its frames come slow and the page's own work is not why (the
// graphics chip is: the owner's GTX 1070 drew 1.9 M triangles twice over at his Index's full size, 16 fps with the
// page busy 27 ms of each 62 ms frame, 2026-12-25: "UNPLAYABLE"). Down a tenth a second while under 30 fps, to 60%;
// back up a twentieth while over 42. Smooth first, then sharp. (Browsers without viewport scaling: as before.)
let xrScale = 1, xrWin = { t: 0, n: 0, work: 0 };
window.__xrEyes = () => renderer.xr.getCamera().cameras.map((x) => x.viewport.toArray());
window.__xrScale = (v) => { if (v != null) xrScale = Math.min(1, Math.max(0.5, +v)); return xrScale; };
if (typeof XRWebGLLayer !== 'undefined' && typeof XRView !== 'undefined' && XRView.prototype.requestViewportScale) {
  const gv = XRWebGLLayer.prototype.getViewport;
  XRWebGLLayer.prototype.getViewport = function (view) { try { view.requestViewportScale?.(xrScale); } catch { /* not this view */ } return gv.call(this, view); };
}
if (typeof XRWebGLBinding !== 'undefined' && typeof XRView !== 'undefined' && XRView.prototype.requestViewportScale && XRWebGLBinding.prototype.getViewSubImage) {
  const gs = XRWebGLBinding.prototype.getViewSubImage;
  XRWebGLBinding.prototype.getViewSubImage = function (layer, view) { try { view.requestViewportScale?.(xrScale); } catch { /* not this view */ } return gs.call(this, layer, view); };
}
function animateTimed(t, frame) {
  const t0 = performance.now();
  animate(t, frame);
  if (!renderer.xr.isPresenting) { xrWin = { t: 0, n: 0, work: 0 }; return; }
  const t1 = performance.now();
  if (!xrWin.t) xrWin.t = t1;
  xrWin.n++; xrWin.work += t1 - t0;
  const span = t1 - xrWin.t;
  if (span < 1000) return;
  const fps = (xrWin.n * 1000) / span, busy = xrWin.work / span;
  const was = xrScale;
  if (fps < 30 && busy < 0.6) xrScale = Math.max(0.6, +(xrScale - 0.1).toFixed(2));
  else if (fps > 42 && xrScale < 1) xrScale = Math.min(1, +(xrScale + 0.05).toFixed(2));
  if (xrScale !== was && (xrScale <= 0.6 || was === 1 || xrScale === 1)) vrNote('vr_scale', `${Math.round(fps)} fps, page busy ${Math.round(busy * 100)}%: drawn at ${Math.round(xrScale * 100)}% (was ${Math.round(was * 100)}%), eye ${renderer.xr.getCamera().cameras[0]?.viewport.z | 0} px wide`);
  xrWin = { t: t1, n: 0, work: 0 };
}
renderer.setAnimationLoop(animateTimed);
start().catch((err) => { document.body.append(err.message); });
window.__vrUi = () => ({ ui: vr?.uiScale, wrist: vr?.wpanel.scale.x, sides: (vr?.sides || []).map((sd) => sd.mesh.scale.x) });
window.__setUi = (s) => setUiScale(s);
// The way the body as drawn faces (from its shoulders, after the clip has posed it), in the room (#4784 608).
window.__agentBodyFacing = () => { const w = stageSet.world, h = vrm?.humanoid; if (!w || !h) return null; vrm.scene.updateMatrixWorld(true); w.updateMatrixWorld(true);
  const L = h.getRawBoneNode('leftUpperArm')?.getWorldPosition(new THREE.Vector3()), R = h.getRawBoneNode('rightUpperArm')?.getWorldPosition(new THREE.Vector3()); if (!L || !R) return null;
  const inv = new THREE.Matrix4().copy(w.matrixWorld).invert(); L.applyMatrix4(inv); R.applyMatrix4(inv);
  const f = new THREE.Vector3(0, 1, 0).cross(R.sub(L)); f.y = 0; f.normalize(); return [+f.x.toFixed(3), +f.z.toFixed(3)]; };
window.__agentFacingRoom = () => { const w = stageSet.world; if (!w || !vrm) return null; w.updateMatrixWorld(true); const d = vrm.scene.getWorldDirection(new THREE.Vector3()).transformDirection(new THREE.Matrix4().copy(w.matrixWorld).invert()); return [d.x, d.z]; };
window.__npcMenuDo = (label) => { const it = npcMenu().find((x) => x.label === label); if (!it) return false; it.fn(); return true; }; window.__npcMenuLabels = () => npcMenu().map((x) => x.label + (x.caption ? ' | ' + x.caption : ''));
window.__gauntlet = () => { const g = watch.gauntlet; if (!g || !watch.face) return { loaded: false }; g.updateMatrixWorld(true); const d = g.getObjectByName('display'), f = watch.face.getWorldPosition(new THREE.Vector3()); const b = new THREE.Box3().setFromObject(g), sz = b.getSize(new THREE.Vector3()); return { loaded: true, shown: g.visible && watch.root.visible, band: watch.band.some((x) => x.visible), gap: d ? +d.getWorldPosition(new THREE.Vector3()).distanceTo(f).toFixed(4) : null, long: +Math.max(sz.x, sz.y, sz.z).toFixed(3) }; };
window.__watchSet = (p) => api('PATCH', '/api/watch', p).then((v) => { watch.configure(v); return true; });
window.__device = () => { const v = watch.device; if (!v) return { loaded: false }; const a = watch.accents?.[0]; return { loaded: true, shown: v.visible && watch.root.visible, screen: !!watch.screen?.visible, partner: !!watch.partner?.visible && !!watch.partner.parent, band: watch.band.some((x) => x.visible), trim: watch.settings.trim, accent: a ? [a.color.r, a.color.g, a.color.b].map((x) => +x.toFixed(2)) : null }; };
window.__openAlert = () => { noticeOpen = watchNotices[0]?.id ?? null; showNotices(); return noticeOpen; };
window.__aimTest = (label, x, y, z) => { laser.spots.set('t1', { id: 't1', label, node: 'sky', point: new THREE.Vector3(x, y, z) }); const before = vrm.scene.rotation.y; faceFor('nothing-here', 'weapon-x-standing-fire'); const kept = Math.abs(vrm.scene.rotation.y - before) < 1e-6; faceFor('sky', 'weapon-x-standing-fire'); return { kept, facing: window.__facing }; };
