// Store games (Bots & Borgs 0.101.0). First: Scrapyard Holdout, a stationary wave shooter. You stand on a night
// watchtower with your guns; rogue bots walk the yard's lanes to the wall in front of the tower and beat on it until
// it falls; drones fly in at eye level and come for you; shoot their glowing cores, punch what reaches you. The last
// wave is the Junk Titan. (Rules version 10, store 0.114.0: the wall, flying lanes, bare-hand punches, music.)
//
// The store is the authority. It seeds the enemy schedule (the same instances both sides name), and checks every
// shot, hit and kill against each gun's stats and the combat rules. So this page plays by the store's numbers, not
// the weapon effects' own: a shot is reported only when the store would take it (its fire rate, magazine, reserve and
// reload), a hit only within the gun's range, and a kill only when the store's damage formula says the bot is dead.
// Anything else would be a strike, and five strikes forfeit the game.
//
// The page holds no store key. Its events go to the server (POST /api/game/events, one seq stream), the agent sends
// them to the store, and the store's answer comes back as a `game` event (game.rs, the store plugin's relay).
//
// The arena is the store's, in metres, tower floor origin, +Z the tower's front. It is drawn lowered by the stand
// point's height, so the tower top is the page's floor and the agent stands on it beside you. Bots and the tower are
// stand-ins until the store's scene and bot models are made (their assets are null for now).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

// The store's own origin (its game sounds; the page's CSP lets it in, config.rs).
const STORE = 'https://botsandborgs.com';
// The store's arena scene (rules v3: arena.scene {url, sha256}, in game coordinates), once per page per sha256.
const scenes = new Map();
// The store's models (the arena's scene, each enemy's: rules.enemies[].asset), once per page per sha256, checked.
function loadAsset(v) {
  const url = String(v?.url || ''), sha = String(v?.sha256 || '').toLowerCase();
  if (!/^\/api\/games\/[a-z0-9-]+\/assets\/[0-9a-f]{64}\.glb$/.test(url) || !/^[0-9a-f]{64}$/.test(sha)) return null;
  if (!scenes.has(sha)) {
    scenes.set(sha, fetch(STORE + url).then(async (r) => {
      if (!r.ok) throw new Error(`the store answered ${r.status}`);
      const b = await r.arrayBuffer();
      const got = [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('');
      if (got !== sha) throw new Error('the model is not the one the rules name');
      const g = await new GLTFLoader().parseAsync(b, '');
      const root = g.scene || g.scenes?.[0];
      if (!root) throw new Error('no scene in the model');
      return { root, animations: g.animations || [] };
    }).catch((e) => { scenes.delete(sha); throw e; }));
  }
  return scenes.get(sha);
}
function loadScene(v) { return loadAsset(v)?.then((x) => x.root) ?? null; }
const BATCH_MS = 1000, BATCH_MAX = 25;
const TYPE_LOOK = {
  'scrap-drone': { color: 0x8a96a3, hover: 1.4 },
  'rust-walker': { color: 0x8b4a2b, hover: 0 },
  crusher: { color: 0x5b5f45, hover: 0 },
  'junk-titan': { color: 0x3d3a36, hover: 0 },
};
const num = (v, d) => (Number.isFinite(+v) ? +v : d);
// How high a stand-in hovers over its lane; the store's model hovers by itself (its drone's body 0.4 m up in the model).
const hoverOf = (T) => (T.asset ? 0 : TYPE_LOOK[T.type]?.hover || 0);

export class Game {
  // h: { parent, vr, camera, controls, canvas, wfx, items, api, report, setWorld(on), agentGun(), note(text) }
  constructor(h) {
    this.h = h;
    this.on = false;
    this.view = { state: 'idle' };
    this.arena = null;
    this.seq = 0;
    this.queue = [];       // events not yet sent
    this.sentAt = 0;
    this.sending = false;
    this.acks = {};
    this.rejected = 0;
    this.stats = { shots: 0, counted: 0, hits: 0, kills: 0, tower: 0 };
    this.ray = new THREE.Raycaster();
    window.__game = this;  // tests
  }

  // ----- the server side: start, the state it sends, end -----

  // The guns on the page the store can play: ranged weapons with a serial, at most four.
  guns(items) {
    return [...items.entries()].filter(([, it]) => it?.serial && it.kind !== 'attachment' && it.class !== 'melee' && it.class !== 'shield').slice(0, 4).map(([prop, it]) => ({ prop, serial: it.serial, name: it.name || prop, owner: it.owner === true }));
  }

  // ownerGuns: guns the owner plays as their own shooter (store join, as_owner), while the agent plays `loadout` as its
  // own. The session is then started for the owner (for_link), so they can join it. A refused join leaves the round
  // live with the agent's shooter.
  async start(game = 'scrapyard-holdout', loadout, players = ['owner'], ownerGuns = []) {
    if (!loadout?.length) throw new Error('no gun to play with: the agent has none on this page yet');
    this.starting = true;
    this.ownerGuns = ownerGuns?.length ? ownerGuns : null;
    this.joinAsked = false; this.joined = false; this.joinRefused = false; this.oldSid = this.sid;
    this.view = await this.h.api('POST', '/api/game/start', { game, loadout, players, ...(this.ownerGuns ? { for_link: true } : {}) });
    this.h.note?.('Starting Scrapyard Holdout: the agent is opening the game at the store…');
    this.poll();
    return this.view;
  }

  // The server's game state (a `game` event, or a read).
  onState(v) {
    if (!v) return;
    const was = this.view?.state;
    this.view = v;
    if (v.acks && v.acks !== this.acks) this.onAcks(v.acks);
    // The page that pressed start plays the game; one already running elsewhere (another tab, a reload mid-game) is
    // not joined: its clock and its bots' damage are that page's.
    if (v.state === 'live' && v.session && this.starting && v.session.session?.id !== this.oldSid) { this.starting = false; this.begin(v.session); }
    if (v.state === 'live' && this.on) this.onJoin(v);
    if (v.state === 'failed') this.starting = false;
    if (v.state === 'failed' && was !== 'failed') { this.h.note?.(`The game did not start: ${v.error || 'the store refused it'}`); this.stop(); }
    if (v.state === 'ended' && was !== 'ended') this.finished(v);
    if (v.state === 'idle' && this.on) this.stop();
    this.hudDirty = true;
  }

  // The owner's own shooter: asked for once the game is live; its guns join this game's when the store answers.
  onJoin(v) {
    if (!this.ownerGuns) return;
    if (!this.joinAsked) {
      this.joinAsked = true;
      this.h.api('POST', '/api/game/join', { loadout: this.ownerGuns }).catch((e) => this.h.report?.('game', `join: ${e.message}`));
      return;
    }
    if (v.join && !this.joined) {
      this.joined = true;
      const me = v.join.session?.shooter || 's2';
      this.ownerShooter = me;
      for (const x of v.join.guns || []) this.armed.set(x.serial, { ...x, shooter: x.shooter || me, next: 0, inMag: 0, total: 0, reloadUntil: 0 });
      this.h.note?.(`You play as your own shooter (${me}); the agent as its own.`);
      this.hudDirty = true;
    } else if (v.join_error && !this.joined && !this.joinRefused) {
      // The game stays live (#4784 515: starting it over under the agent's shooter tore a live round down, and the
      // store refused that start: the agent may not fire the owner's guns). The agent and the bots play on; the store's
      // own words say why the owner's shots do not count.
      this.joinRefused = true;
      this.h.note?.(`The store did not let you join as your own shooter: ${v.join_error}. The round goes on with the agent; your shots do not count in it.`);
      this.h.report?.('game', `join refused: ${String(v.join_error).slice(0, 200)}`);
    }
  }

  async poll() {
    // The `game` events bring every change; a read now and then covers a stream that was down.
    clearTimeout(this.pollT);
    try { this.onState(await this.h.api('GET', '/api/game')); } catch (e) { this.h.report?.('game', e.message); }
    if (['starting', 'live', 'ending'].includes(this.view.state)) this.pollT = setTimeout(() => this.poll(), this.view.state === 'live' ? 5000 : 1500);
  }

  onAcks(a) {
    this.acks = a;
    if (a.error) this.h.report?.('game', `store: ${a.error}`);
    // Each rejection once (#4784 513: the page's every read of the game brought the last batch's back, five lines a
    // second). A rejected shot's rounds were never counted by the store, and its hits are not sent.
    this.seenRejects ||= new Set();
    for (const r of a.rejected || []) {
      if (this.seenRejects.has(r.seq)) continue;
      this.seenRejects.add(r.seq);
      this.rejected++;
      this.h.report?.('game', `rejected ${r.seq}: ${r.reason}`);
      this.h.offer?.('The store refused an event in the round');
      const sh = this.shots?.get(r.seq);
      if (sh && !sh.refused) { sh.refused = true; sh.gun.inMag = Math.max(0, sh.gun.inMag - sh.rounds); sh.gun.total = Math.max(0, sh.gun.total - sh.rounds); }
    }
    this.takeAmmo(a);
    if (a.status && a.status !== 'open' && this.on && !this.over) { this.over = a.status; this.h.note?.(`The store closed the game (${a.status}).`); this.finish(); }
  }

  // The store's own round count (store 0.106.0 `ammo`, per magazine-fed gun): what each gun holds is read from it, less the
  // rounds this page fired since the batch it answered. A reload the store has not seen yet keeps the page's own count.
  takeAmmo(a) {
    if (!a?.ammo || !this.armed) return;
    const acked = num(a.last_accepted_seq, 0), R = num(this.limits?.reserve_magazines, 10);
    for (const [serial, m] of Object.entries(a.ammo)) {
      const g = this.armed.get(serial);
      if (!g || !m || typeof m.loaded !== 'number') continue;
      if ((g.reloadSeq || 0) > acked) continue;
      // The store's own reload window (#4784 513: shots the page thought ready were "fired while reloading").
      if (g.reloadSeq) g.reloadHeard = true;
      if (typeof m.reload_until_ms === 'number') g.reloadUntil = Math.max(g.reloadUntil, m.reload_until_ms);
      if (typeof m.magazine === 'number' && m.magazine > 0) g.magazine = m.magazine;
      if (g.magazine == null) continue;
      let pending = 0;
      for (const sh of this.shots?.values() || []) if (sh.serial === serial && sh.seq > acked) pending += sh.rounds;
      const loaded = Math.max(0, m.loaded - pending), reserve = Math.max(0, num(m.reserve, 0));
      g.inMag = g.magazine - loaded;
      g.total = g.magazine * (1 + R) - (loaded + reserve);
      g.storeCount = true;
      this.hudDirty = true;
    }
  }

  // Rounds a gun holds now and rounds left after this magazine.
  rounds(g) {
    const R = num(this.limits?.reserve_magazines, 10);
    const loaded = g.magazine - g.inMag;
    return { loaded, reserve: Math.max(0, g.magazine * (1 + R) - g.total - loaded) };
  }

  async end() {
    if (!this.on) return;
    this.over = this.over || 'quit';
    await this.flush(true);
    try { this.onState(await this.h.api('POST', '/api/game/end', {})); } catch (e) { this.h.report?.('game', e.message); }
    this.poll();
  }

  finished(v) {
    this.stopMusic();
    this.h.agentAim?.(null, true);  // the round over: it stops aiming, turns back, its idle returns
    const r = v.result || {};
    const xp = (r.shooters || []).map((s) => s.xp).filter((x) => x != null).reduce((a, b) => a + b, 0);
    this.h.note?.(v.error ? `Game over. The store did not record it: ${v.error}`
      : `Game over: score ${r.score ?? this.acks.score ?? 0}, ${r.waves_cleared ?? 0} wave${r.waves_cleared === 1 ? '' : 's'} cleared${r.won ? ', the yard held!' : ''}${xp ? `, ${xp} XP` : ''}.`);
    this.result = r;
    this.hudDirty = true;
    setTimeout(() => { if (this.view.state === 'ended') this.stop(); }, 12000);
  }

  // ----- the game itself -----

  begin(s) {
    this.stop(true);
    const g = s.game || {}, rules = g, arena = g.arena || {};
    this.s = s; this.sid = s.session?.id;
    this.rules = rules; this.limits = g.limits || {};
    this.armor = s.combat_rules?.armor_classes || {};
    this.enemyTypes = new Map((g.enemies || []).map((e) => [e.type, e]));
    // Every enemy's model from the start (the owner, 2026-12-11: some looked frozen): fetched only when the first of a
    // type came on, each showed as its plain stand-in for the 7-9 MB download, gliding with nothing moving.
    for (const e of g.enemies || []) loadAsset(e.asset)?.catch(() => {});
    this.paths = new Map((arena.paths || []).map((p) => [p.id, p.waypoints || []]));
    this.standY = num(arena.stand?.pos?.[1], 6);
    this.towerHp = num(g.tower?.hp, 1000);
    // The wall the ground lanes end at (rules v10); none in an older game, where the bots reach the tower itself.
    this.barricade = Array.isArray(arena.barricade?.pos) ? arena.barricade : null;
    this.melee = g.melee && num(g.melee.damage, 0) > 0 ? g.melee : null;
    this.stand = new THREE.Vector3(...(arena.stand?.pos || [0, this.standY, 0]));
    this.eyeH = num(arena.stand?.eye_height_m, 1.6);
    this.playR = num(arena.play_radius_m, 1.5);
    this.flies = new Map((arena.paths || []).map((p) => [p.id, (p.waypoints || []).some((w) => num(w[1], 0) > num(arena.ground_y_m, 0) + 0.01)]));
    this.punchNext = 0; this.ownerShooter = null;
    this.waves = (s.waves || []).map((w) => ({ ...w, cleared: null }));
    this.armed = new Map((s.guns || []).map((x) => [x.serial, { ...x, next: 0, inMag: 0, total: 0, reloadUntil: 0 }]));
    this.bots = [];
    for (const [wi, w] of this.waves.entries()) {
      for (const sp of w.spawns || []) this.bots.push({ wi, ...sp, type: this.enemyTypes.get(sp.type) || {}, damage: 0, dead: false, deadAt: 0, towerDealt: 0, reported: 0, obj: null, lastHit: null });
    }
    this.byInstance = new Map(this.bots.map((b) => [b.instance, b]));
    this.seq = 0; this.queue = []; this.shots = new Map(); this.seenRejects = new Set(); this.ownerUsed = new Map(); this.towerTaken = 0; this.over = null; this.rejected = 0; this.result = null;
    this.stats = { shots: 0, counted: 0, hits: 0, kills: 0, tower: 0, punches: 0 };
    this.t0 = performance.now();
    this.loadSounds(g.sounds);
    this.on = true;
    this.startMusic();
    this.build(arena);
    this.h.setWorld?.(true);
    this.place();
    this.horn(`Wave 1 in ${Math.round(num(this.waves[0]?.start_s, 5))} s`);
    this.h.note?.(`Scrapyard Holdout: ${this.waves.length} waves, ${this.bots.length} bots. Shoot the glowing cores; hold the ${this.barricade ? 'wall' : 'tower'}${this.melee ? '; punch what reaches you (swing a hand, or F)' : ''}.`);
  }

  stop(quiet) {
    this.stopMusic();
    this.h.agentAim?.(null, true);
    if (this.arena) { this.arena.removeFromParent(); this.arena.traverse((o) => { o.geometry?.dispose?.(); }); this.arena = null; }
    this.wallTex?.dispose?.(); this.wallTex = null; this.wallCtx = null; this.wallBar = null;
    if (this.on) this.h.setWorld?.(false);
    this.on = false;
    if (!quiet) this.h.unplace?.();
  }

  now() { return Math.round(performance.now() - this.t0); }

  // Wave n starts at its start_s, or intermission_s after the one before is cleared, if that is sooner (the store's rule).
  waveStart(wi) {
    const rule = num(this.waves[wi]?.start_s, 0) * 1000;
    if (wi === 0) return rule;
    const prev = this.waves[wi - 1];
    return prev?.cleared != null ? Math.min(rule, prev.cleared + num(prev.intermission_s, 10) * 1000) : rule;
  }

  // ----- events, in one seq stream -----

  push(kind, body, t = this.now()) {
    const e = { seq: ++this.seq, t_ms: Math.max(t, this.lastT || 0), kind, ...body };
    this.lastT = e.t_ms;
    this.queue.push(e);
    if (this.queue.length >= BATCH_MAX) this.flush();
    return e;
  }

  async flush(now) {
    if (!this.queue.length || (this.sending && !now)) return;
    this.sending = true;
    const batch = this.queue.slice(0, 200), last = batch[batch.length - 1].seq;
    try {
      await this.h.api('POST', '/api/game/events', { events: batch });
      this.queue = this.queue.filter((e) => e.seq > last);
      this.sentAt = performance.now();
    } catch (e) { this.h.report?.('game', `events: ${e.message}`); }
    finally { this.sending = false; }
  }

  // ----- shooting -----

  // Arena coordinates of a point or direction in the page's world.
  toArena(v, dir) {
    const o = this.arena;
    if (dir) return v.clone().transformDirection(o.matrixWorld.clone().invert());
    return o.worldToLocal(v.clone());
  }

  // A round the page fired with one of this game's guns. Counted (an event, and its hits) only when the store would
  // take it; else it flew for show. Returns the shot (for a rocket's blast) or null.
  shot(serial, atWorld, dirWorld, { rounds = 1, ray = true, agent = false } = {}) {
    if (!this.on || this.over) return null;
    const g = this.armed.get(serial);
    this.stats.shots++;
    if (!g) return null;
    if (!this.agentShooting && !agent) (this.ownerUsed ||= new Map()).set(serial, this.now());
    const t = this.now(), slack = num(this.limits.timing_slack_ms, 150);
    const mag = g.magazine, reserve = num(this.limits.reserve_magazines, 10);
    if (t < g.reloadUntil + slack || t < g.next - slack * 0.5) return null;
    // After a reload, a round counts once the store has answered for that reload (its window is then known), or a
    // few seconds past the page's own window if no answer comes.
    if (g.reloadSeq && !g.reloadHeard && t < g.reloadUntil + 4000) return null;
    if (mag != null && (g.inMag + rounds > mag || g.total + rounds > mag * (1 + reserve))) return null;
    g.next = Math.max(g.next, t) + rounds * 1000 / Math.max(num(g.rate, 1), 0.01);
    g.inMag += rounds; g.total += rounds;
    const origin = this.toArena(atWorld), dir = this.toArena(dirWorld, true).normalize();
    const e = this.push('shot', { serial, rounds, origin: v3(origin), dir: v3(dir) }, t);
    const shot = { seq: e.seq, t, serial, origin, dir, hits: 0, rounds, gun: g, agent: agent || !!this.agentShooting };
    this.shots.set(e.seq, shot);
    this.stats.counted++;
    if (ray) this.rayHit(shot);
    this.hudDirty = true;
    return shot;
  }

  // A round from where you stand at a bot's core (the tests aim this way).
  shootAt(serial, instance) {
    const b = this.byInstance?.get(instance);
    if (!b || !this.arena) return null;
    const from = new THREE.Vector3(-1.2, this.standY + 1.5, 0.3);
    const dir = (this.coreAt(b) || corePos(this.botPos(b, this.now()), b.type, b.facing)).sub(from).normalize();
    this.arena.updateMatrixWorld(true);
    return this.shot(serial, this.arena.localToWorld(from.clone()), dir.transformDirection(this.arena.matrixWorld));
  }

  reload(serial, { agent = false } = {}) {
    const g = this.armed.get(serial);
    if (!this.on || this.over || !g || g.magazine == null) return;
    const t = this.now();
    if (!this.agentShooting && !agent) (this.ownerUsed ||= new Map()).set(serial, t);
    // One reload at a time: the agent's reload also starts its reload clip, which reports a reload of its own.
    if (g.inMag === 0 && t < g.reloadUntil) return;
    g.inMag = 0;
    const e = this.push('reload', { serial }, t);
    g.reloadUntil = e.t_ms + num(g.reload_s, num(this.limits.default_reload_s, 2)) * 1000;
    g.reloadSeq = e.seq; g.reloadHeard = false;
    this.flush(true);
    this.hudDirty = true;
  }

  // The first bot the round meets, within the gun's range: its core, else its body.
  rayHit(shot) {
    const t = shot.t, range = num(shot.gun.range_m, 200);
    let best = null;
    for (const b of this.bots) {
      if (!this.alive(b, t)) continue;
      const p = this.botPos(b, t);
      const hit = hitBot(shot.origin, shot.dir, p, b.type, b.facing, this.coreAt(b));
      if (hit && hit.d <= range && (!best || hit.d < best.hit.d)) best = { b, hit };
    }
    if (best) this.hit(shot, best.b, best.hit.part, best.hit.point);
  }

  // A blast (the RPG's rocket): every bot within its radius, up to the store's splash limit.
  blast(shot, atWorld, radius) {
    if (!shot || !this.on || this.over) return;
    const at = this.toArena(atWorld), t = this.now();
    const max = shot.gun.multi_hit ? num(this.limits.splash_max_hits, 8) : 1;
    const near = this.bots.filter((b) => this.alive(b, t)).map((b) => ({ b, p: this.botPos(b, t) })).map((x) => ({ ...x, d: x.p.distanceTo(at) }))
      .filter((x) => x.d <= radius + num(x.b.type.hitbox?.radius, 0.5)).sort((a, b) => a.d - b.d);
    for (const { b, p } of near.slice(0, Math.max(0, max - shot.hits))) this.hit(shot, b, 'body', p.clone().setY(p.y + 0.5), t);
  }

  hit(shot, b, part, point, t = this.now()) {
    if (shot.refused) return;
    if (!shot.agent) b.ownerAt = t;  // the owner's target: the agent covers the others
    if (t > shot.t + num(this.limits.max_flight_ms, 6000)) return;
    const per = shot.gun.multi_hit ? num(this.limits.splash_max_hits, 8) : 1;
    if (shot.hits >= shot.rounds * per) return;
    const d = shot.origin.distanceTo(point);
    if (shot.gun.range_m != null && d > shot.gun.range_m) return;
    shot.hits++;
    this.push('hit', { shot_seq: shot.seq, instance: b.instance, part, point: v3(point) }, t);
    b.damage += this.damage(shot.gun, b.type, part, d);
    b.lastHit = shot.serial;
    b.flash = 0.15;
    this.stats.hits++;
    this.sound(part === 'core' ? 'core_break' : 'hit', part === 'core' ? 0.8 : 0.5, 0.06);
    if (b.damage + 1e-6 >= num(b.type.hp, 100)) this.kill(b, shot.serial, t);
  }

  // Can this bot be punched at all (the store's own test): its lane ends within the fists' reach, its body and the
  // room you have to move in, from where you stand; and it is there. Drones qualify; walkers stop at the wall.
  punchable(b, t = this.now()) {
    if (!this.melee || !this.alive(b, t)) return false;
    const wp = this.paths.get(b.path);
    if (!wp?.length) return false;
    this.botPos(b, t);
    if (!b.arrived) return false;
    const end = new THREE.Vector3(...wp[wp.length - 1]);
    const far = Math.max(end.distanceTo(this.stand), end.distanceTo(this.stand.clone().setY(this.stand.y + this.eyeH)));
    return far <= num(this.melee.reach_m, 1.1) + num(b.type.hitbox?.radius, 0.4) + this.playR;
  }

  // One punch with bare hands (rules.melee, no item). atWorld: the fist (a hand in VR), which must be at the bot;
  // none (the F key, a tap): the nearest bot within reach. No faster than the store's rate. Returns the bot or null.
  punch(atWorld = null, { instance = null } = {}) {
    if (!this.on || this.over || !this.melee || !this.arena) return null;
    const t = this.now(), M = this.melee;
    if (t < this.punchNext) return null;
    this.arena.updateMatrixWorld(true);
    const at = atWorld ? this.toArena(atWorld) : null;
    let best = null;
    for (const b of this.bots) {
      if (instance ? b.instance !== instance : false) continue;
      if (!this.punchable(b, t)) continue;
      const c = this.coreAt(b) || this.botPos(b, t);
      const d = at ? at.distanceTo(c) : c.distanceTo(this.stand);
      if (at && d > num(b.type.hitbox?.radius, 0.4) + 0.3) continue;
      if (!best || d < best.d) best = { b, c, d };
    }
    if (!best) return null;
    const b = best.b;
    // The store's interval, and a little over: a punch a frame early would be a strike.
    this.punchNext = t + 1000 / Math.max(num(M.rate_per_s, 2.5), 0.1) * (1 + num(this.limits.rate_tolerance, 0.1)) + 20;
    const who = this.joined ? this.ownerShooter : null;
    this.push('melee', { instance: b.instance, ...(who ? { shooter: who } : {}), point: v3(at || best.c) }, t);
    b.damage += this.damage({ damage: { base: num(M.damage, 25), type: M.damage_type || 'blunt', armor_penetration: 0 } }, b.type, 'body', 0);
    b.ownerAt = t; b.lastHit = null; b.flash = 0.15;
    this.stats.punches++;
    this.sound('hit', 0.7, 0.06);
    if (b.damage + 1e-6 >= num(b.type.hp, 100)) this.kill(b, null, t, who);
    this.hudDirty = true;
    return b;
  }

  // The store's formula (games.rs damage(), without the shooter's XP multiplier, which only adds): base x falloff x
  // part x armor.
  damage(g, enemy, part, d) {
    const dm = g.damage || {};
    const a = this.armor[enemy.armor] || {};
    const resistance = num(a.resistance, 0), retention = num(a.retention?.[dm.type], 1);
    const armor = 1 - (1 - retention) * Math.max(0, resistance - num(dm.armor_penetration, 0));
    const pm = part === 'core' ? num(enemy.core?.damage_mult, 1) : 1;
    return num(dm.base, 10) * falloff(dm.falloff, d) * pm * armor;
  }

  // serial null: killed with bare hands (no gun's log); `shooter` then names who punched.
  kill(b, serial, t, shooter = null) {
    b.dead = true; b.deadAt = t;
    this.sound('death', 0.8, 0.05);
    const who = serial ? this.armed.get(serial)?.shooter : shooter;
    this.push('kill', { instance: b.instance, ...(serial ? { serial } : {}), ...(who && this.joined ? { shooter: who } : {}) }, t);
    this.stats.kills++;
    this.clears(t);
  }

  // Waves clear in order: a straggler of wave 1 holds wave 2's clear until it dies too.
  clears(t) {
    for (const [wi, w] of this.waves.entries()) {
      if (w.cleared != null) continue;
      if (!this.bots.some((x) => x.wi === wi) || !this.bots.every((x) => x.wi !== wi || x.dead)) return;
      w.cleared = t;
      this.push('wave_clear', { wave: w.n }, t);
      this.flush(true);
      if (this.waves.every((x) => x.cleared != null)) { this.over = 'won'; this.horn('The yard held!'); this.finish(); return; }
      this.horn(`Wave ${w.n} cleared`);
    }
  }

  finish() {
    setTimeout(() => this.end(), 1500);
  }

  // ----- the bots -----

  spawnAt(b) { return this.waveStart(b.wi) + num(b.t_s, 0) * 1000; }
  alive(b, t) { return !b.dead && t >= this.spawnAt(b); }

  // Where a bot is at t: along its path at its speed, then at the tower.
  botPos(b, t) {
    const wp = this.paths.get(b.path) || [[0, 0, 40], [0, 0, 3]];
    // A lane with heights of its own (rules v10: drones fly at eye level) is followed as given; on a ground lane a
    // drone's stand-in hovers over it.
    const hov = this.flies?.get(b.path) ? 0 : hoverOf(b.type);
    let left = Math.max(0, (t - this.spawnAt(b)) / 1000) * num(b.type.speed_mps, 1);
    const out = new THREE.Vector3(...wp[0]);
    for (let i = 1; i < wp.length; i++) {
      const a = new THREE.Vector3(...wp[i - 1]), c = new THREE.Vector3(...wp[i]);
      const seg = a.distanceTo(c);
      if (left <= seg) { out.copy(a).lerp(c, seg ? left / seg : 1); b.arrived = false; b.facing = Math.atan2(c.x - a.x, c.z - a.z); return out.setY(out.y + hov); }
      left -= seg;
      out.copy(c);
    }
    if (!b.arrived) { b.arrived = true; b.arrivedAt = this.spawnAt(b) + pathLen(wp) / num(b.type.speed_mps, 1) * 1000; }
    b.facing = Math.atan2(-out.x, -out.z);  // at the wall, or at you: facing the tower
    return out.setY(out.y + hov);
  }

  update(dt) {
    if (!this.on) return;
    const t = this.now();
    if (!this.over) {
      // Each wave's horn as it starts; each bot's spawn sound as it comes through its gate (one at a time).
      for (const [wi, w] of this.waves.entries()) if (!w.horned && t >= this.waveStart(wi)) { w.horned = true; this.sound('wave_horn', 0.9); }
      for (const b of this.bots) {
        if (b.dead || t < this.spawnAt(b)) continue;
        if (!b.spawned) { b.spawned = true; this.sound('spawn', 0.4, 0.25); }
        this.botPos(b, t);
        // At the wall (a drone: at you): it hits, dps a second, told to the store once a second.
        if (b.arrived && t - (b.reported || b.arrivedAt) >= 1000) {
          const from = Math.max(b.reported || 0, b.arrivedAt);
          const amount = Math.min(num(b.type.attack?.dps, 5) * (t - from) / 1000, this.towerHp - this.towerTaken);
          b.reported = t;
          if (amount > 1e-6) {
            this.towerTaken += amount; b.towerDealt += amount;
            this.push('tower_damage', { instance: b.instance, amount: +amount.toFixed(3) }, t);
            this.sound('wall_hit', 0.55, 0.12);
            this.stats.tower = this.towerTaken;
            this.hudDirty = true;
            if (this.towerTaken + 1e-6 >= this.towerHp) { this.push('tower_down', {}, t); this.over = 'lost'; this.horn(this.fellText()); this.flush(true); this.finish(); }
          }
        }
      }
      this.agentStep(t);
    }
    if (this.queue.length && performance.now() - this.sentAt >= BATCH_MS) this.flush();
    this.draw(dt, t);
  }

  // The agent beside you (when it holds one of the game's guns): it shoots the nearest bot it can reach, at half its
  // gun's rate. Its rounds count like yours (the same shooter at the store until the store lets the owner have his own).
  // Only on its own shooter's guns (#3910 8914): never a gun of the owner's shooter, nor one the owner is firing (in a
  // game where all the guns are one shooter's): it cannot see that gun's reload or magazine, and the store refused
  // its rounds as fired while reloading. Holding the owner's gun, it fires another of its own, or holds fire.
  agentGunNow(t) {
    const a = this.h.agentGun?.();
    if (!a) return null;
    const mine = this.s?.session?.shooter || 's1';
    const ok = (g) => g && (!g.shooter || g.shooter === mine) && !(t - (this.ownerUsed?.get(g.serial) ?? -1e9) < 15000);
    if (ok(this.armed.get(a.serial))) return a;
    const other = [...this.armed.values()].find(ok);
    return other ? { serial: other.serial, obj: a.obj } : null;
  }

  // The agent's target (the owner, 2026-12-11: like a teammate, not a turret on the nearest bot): in range, the bot
  // nearest the tower first (one at the tower before all), a boss over the rest at the same reach; the bot the owner
  // hit in the last 1.5 s is theirs while another is there to cover.
  agentTarget(t, from, range) {
    const cands = [];
    for (const b of this.bots) {
      if (!this.alive(b, t)) continue;
      const p = this.botPos(b, t);
      if (p.distanceTo(from) > range) continue;
      const toTower = Math.hypot(p.x, p.z);
      cands.push({ b, p, d: toTower, score: (b.arrived ? -1000 : toTower) - (b.type.boss ? 8 : 0), owners: t - (b.ownerAt ?? -1e9) < 1500 });
    }
    cands.sort((x, y) => x.score - y.score);
    return cands.find((c) => !c.owners) || cands[0] || null;
  }

  agentStep(t) {
    if (!this.arena) return;  // the yard not built yet, or already gone
    const a = this.agentGunNow(t);
    if (!a) return;
    const g = this.armed.get(a.serial);
    // Its target every frame, so the body turns smoothly; it fires at its gun's pace.
    const from = new THREE.Vector3(0, this.standY + 1.4, 0.25);
    const best = this.agentTarget(t, from, num(g.range_m, 100));
    this.h.agentAim?.(best ? this.arena.localToWorld(best.p.clone().setY(best.p.y + 1)) : null);
    if (t < (this.agentNext || 0)) return;
    if (t < g.reloadUntil + num(this.limits.timing_slack_ms, 150) || (g.reloadSeq && !g.reloadHeard && t < g.reloadUntil + 4000)) return;
    if (g.magazine != null && g.inMag >= g.magazine) {
      this.agentShooting = true;
      try { this.reload(a.serial); this.h.wfx?.reload?.(a.obj); } finally { this.agentShooting = false; }
      this.agentNext = t + num(g.reload_s, 2) * 1000 + 200; return;
    }
    if (!best) return;
    this.agentNext = t + 2000 / Math.max(num(g.rate, 1), 0.1);
    const core = this.coreAt(best.b) || corePos(best.p, best.b.type, best.b.facing);
    const aim = core.clone().sub(from).normalize();
    aim.add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(0.04)).normalize();
    const w = (v, dir) => (dir ? v.clone().transformDirection(this.arena.matrixWorld) : this.arena.localToWorld(v.clone()));
    this.agentFiring = true;
    try { if (a.obj) this.h.wfx?.shot?.(a.obj); } finally { this.agentFiring = false; }
    this.agentShooting = true;
    try { this.shot(a.serial, w(from), w(aim, true)); } finally { this.agentShooting = false; }
  }

  // ----- drawing: the yard, the tower, the bots, the board -----

  build(arena) {
    const A = new THREE.Group();
    A.name = 'avatarx-game';
    A.position.y = -this.standY;
    this.h.parent().add(A);
    this.arena = A;
    // Stand-ins for the yard, the gates and the tower until the store's scene is in; then they go.
    const S = new THREE.Group();
    S.name = 'avatarx-game-standins';
    A.add(S);
    const mat = (c, e = 0) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.9, metalness: 0.2, emissive: e ? c : 0x000000, emissiveIntensity: e });
    // the yard
    const ground = new THREE.Mesh(new THREE.CircleGeometry(140, 48).rotateX(-Math.PI / 2), mat(0x1d1b19));
    ground.position.y = num(arena.ground_y_m, 0);
    S.add(ground);
    const rnd = mulberry(parseInt(String(this.s.session?.seed || '1').slice(0, 8), 16) || 1);
    for (let i = 0; i < 70; i++) {
      const a = rnd() * Math.PI * 2, d = 14 + rnd() * 90;
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      if (z > 0 && [...this.paths.values()].some((wp) => nearPath(wp, x, z, 5))) continue;
      const s = 1 + rnd() * 4;
      const pile = new THREE.Mesh(new THREE.BoxGeometry(s, s * (0.4 + rnd()), s * (0.6 + rnd())), mat([0x3b3631, 0x4a3b2c, 0x2f3437, 0x52402a][i % 4]));
      pile.position.set(x, s * 0.3, z); pile.rotation.y = rnd() * 3;
      S.add(pile);
    }
    // the lanes, faintly lit, and the gates they start from
    for (const wp of this.paths.values()) {
      const pts = wp.map((p) => new THREE.Vector3(p[0], 0.05, p[2]));
      S.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0x6b4a2a, transparent: true, opacity: 0.5 })));
    }
    for (const sp of arena.spawns || []) {
      const gate = new THREE.Mesh(new THREE.TorusGeometry(3, 0.25, 8, 24, Math.PI), mat(0xff5a1f, 0.8));
      gate.position.set(sp.pos[0], 0, sp.pos[2]);
      S.add(gate);
    }
    // the tower: a column to the yard, a 4 m deck at the stand point, rails
    const y = this.standY;
    const col = new THREE.Mesh(new THREE.BoxGeometry(3, y, 3), mat(0x34302b)); col.position.y = y / 2 - 0.15; S.add(col);
    const deck = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.3, 4.4), mat(0x4a4038)); deck.position.y = y - 0.15; S.add(deck);
    this.deck = deck;
    for (const [x, z, w, d] of [[0, 2.15, 4.4, 0.08], [0, -2.15, 4.4, 0.08], [2.15, 0, 0.08, 4.4], [-2.15, 0, 0.08, 4.4]]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(w, 0.06, d), mat(0x8a7a5a)); rail.position.set(x, y + 1.0, z); S.add(rail);
    }
    // the wall the lanes end at (the store's scene has its own), and over it the hit points it has left
    if (this.barricade) {
      const B = this.barricade, bw = num(B.width_m, 26), bh = num(B.height_m, 1.7);
      const wall = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, 0.6), mat(0x5a4a3a)); wall.position.set(B.pos[0], num(B.pos[1], 0) + bh / 2, B.pos[2]); S.add(wall);
      const wc = document.createElement('canvas'); wc.width = 1024; wc.height = 128;
      this.wallCtx = wc.getContext('2d');
      this.wallTex = new THREE.CanvasTexture(wc); this.wallTex.colorSpace = THREE.SRGBColorSpace;
      const ww = Math.min(bw * 0.6, 14);
      const bar = new THREE.Mesh(new THREE.PlaneGeometry(ww, ww / 8), new THREE.MeshBasicMaterial({ map: this.wallTex, transparent: true, toneMapped: false, depthWrite: false }));
      bar.name = 'avatarx-game-wall-hp';
      bar.position.set(B.pos[0], num(B.pos[1], 0) + bh + ww / 16 + 0.5, B.pos[2]); bar.rotation.y = Math.PI;  // facing the tower
      bar.userData.ui = true;
      A.add(bar);
      this.wallBar = bar;
    }
    // night: a moon, a dim sky light, a flood on the yard
    A.add(new THREE.HemisphereLight(0x3a4a7a, 0x120f0c, 0.5));
    const moon = new THREE.DirectionalLight(0xaabbff, 0.6); moon.position.set(-30, 60, 40); A.add(moon);
    const flood = new THREE.SpotLight(0xffe2b0, 80, 90, 0.7, 0.6, 1.2); flood.position.set(0, y + 3, 0); flood.target.position.set(0, 0, 35); S.add(flood, flood.target);
    this.sceneState = arena.scene ? 'loading' : 'none';
    loadScene(arena.scene)?.then((root) => {
      if (this.arena !== A) return;
      const c = root.clone(true);
      c.name = 'avatarx-game-scene';
      c.traverse((o) => { if (o.isMesh) { o.userData.gameScene = true; } });
      A.add(c);
      S.visible = false;
      this.sceneState = 'shown';
    }).catch((e) => { this.sceneState = 'failed'; this.h.report?.('game_scene', e.message); });
    // the board: wave, tower, ammo, score
    const c = document.createElement('canvas'); c.width = 512; c.height = 256;
    this.hudCtx = c.getContext('2d');
    this.hudTex = new THREE.CanvasTexture(c); this.hudTex.colorSpace = THREE.SRGBColorSpace;
    const hud = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.5), new THREE.MeshBasicMaterial({ map: this.hudTex, transparent: true, toneMapped: false }));
    hud.position.set(-1.3, y + 1.6, 2.1); hud.rotation.y = Math.PI;
    hud.userData.ui = true;
    A.add(hud);
    this.hudDirty = true;
  }

  botObj(b) {
    const T = b.type, look = TYPE_LOOK[T.type] || { color: 0x777777 };
    const r = num(T.hitbox?.radius, 0.4), h = num(T.hitbox?.height, 1.8);
    const g = new THREE.Group();
    const body = T.type === 'scrap-drone'
      ? new THREE.Mesh(new THREE.SphereGeometry(r * 0.9, 14, 10), new THREE.MeshStandardMaterial({ color: look.color, metalness: 0.7, roughness: 0.4 }))
      : new THREE.Mesh(new THREE.CapsuleGeometry(r * 0.85, Math.max(0.01, h - 2 * r), 4, 12), new THREE.MeshStandardMaterial({ color: look.color, metalness: 0.5, roughness: 0.7 }));
    body.position.y = T.type === 'scrap-drone' ? 0 : h / 2;
    g.add(body);
    if (T.type === 'scrap-drone') for (const s of [-1, 1]) { const rot = new THREE.Mesh(new THREE.BoxGeometry(r * 2.4, 0.02, 0.08), new THREE.MeshStandardMaterial({ color: 0x222222 })); rot.position.set(0, r * 0.7, s * 0.05); rot.rotation.y = s; rot.userData.spin = s; g.add(rot); }
    else for (const s of [-1, 1]) { const eye = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.04, r * 0.12), 8, 6), new THREE.MeshBasicMaterial({ color: 0xff3020 })); eye.position.set(s * r * 0.35, h * 0.9, r * 0.75); g.add(eye); }
    const core = new THREE.Mesh(new THREE.SphereGeometry(num(T.core?.radius, 0.15), 12, 10), new THREE.MeshBasicMaterial({ color: 0xffa020, toneMapped: false }));
    core.position.set(0, coreY(T), r * 0.8);  // the same place corePos() tests
    core.name = 'core';
    g.add(core);
    g.userData.body = body; g.userData.core = core;
    this.arena.add(g);
    // The store's model for this enemy, when it has one: in place of the stand-in, its own animations, its core node.
    loadAsset(T.asset)?.then(({ root, animations }) => {
      if (!g.parent) return;
      const m = cloneSkinned(root);
      m.traverse((o) => { o.frustumCulled = false; });
      for (const c of [...g.children]) c.visible = false;
      g.add(m);
      const coreNode = m.getObjectByName(String(T.core?.node || 'core'));
      if (coreNode) {
        // Its core glows where the model has it (a node with no mesh of its own gets the stand-in's glow).
        let mesh = false; coreNode.traverse((o) => { if (o.isMesh) mesh = true; });
        if (!mesh) { core.position.set(0, 0, 0); core.visible = true; coreNode.add(core); }
      }
      const mixer = new THREE.AnimationMixer(m);
      const act = (n) => { const c = animations.find((a) => a.name === n); return c ? mixer.clipAction(c) : null; };
      g.userData.model = { m, mixer, coreNode, acts: { walk: act('walk'), run: act('run'), attack: act('attack'), hit: act('hit'), death: act('death') }, now: null };
      this.modelsShown = (this.modelsShown || 0) + 1;
    }).catch((e) => this.h.report?.('game_enemy', `${T.type}: ${e.message}`));
    return g;
  }

  draw(dt, t) {
    for (const b of this.bots) {
      const shown = t >= this.spawnAt(b) && (!b.dead || t - b.deadAt < 1500);
      if (!shown) { if (b.obj) b.obj.visible = false; continue; }
      if (!b.obj) b.obj = this.botObj(b);
      const o = b.obj;
      o.visible = true;
      const p = this.botPos(b, b.dead ? b.deadAt : t);
      o.position.copy(p).setY(p.y - (TYPE_LOOK[b.type.type]?.hover ? 0 : 0));
      o.rotation.y = b.facing ?? 0;
      if (!o.userData.model) o.position.y += Math.sin(t / 180 + b.instance.length) * (b.type.type === 'scrap-drone' ? 0.08 : 0.03);
      for (const c of o.children) if (c.userData.spin) c.rotation.y += dt * 40 * c.userData.spin;
      const M = o.userData.model;
      if (M) {
        // Its own animations: walk on its lane, attack at the tower, a hit when struck, its death once.
        const want = b.dead ? 'death' : b.arrived ? 'attack' : 'walk';
        if (M.now !== want) {
          const a = M.acts[want] || (want === 'walk' ? M.acts.run : null);
          if (a) {
            a.reset(); a.setLoop(want === 'death' ? THREE.LoopOnce : THREE.LoopRepeat, Infinity); a.clampWhenFinished = want === 'death';
            const was = M.acts[M.now]; a.play(); if (was && was !== a) a.crossFadeFrom(was, 0.2, false);
          }
          M.now = want;
        }
        if (b.flash > 0.14 && M.acts.hit && !b.dead) { const h = M.acts.hit; h.reset(); h.setLoop(THREE.LoopOnce, 1); h.setEffectiveWeight(0.6); h.play(); }
        if (b.flash > 0) b.flash -= dt;
        M.mixer.update(dt);
        if (b.dead) o.userData.core.visible = false;
      } else {
        if (b.dead) { const k = Math.min(1, (t - b.deadAt) / 900); o.rotation.x = -k * 1.4; o.scale.setScalar(1 - k * 0.4); o.userData.core.visible = false; }
        if (b.flash > 0) { b.flash -= dt; o.userData.body.material.emissive?.setHex(b.flash > 0 ? 0xff6030 : 0x000000); }
        if (b.arrived && !b.dead) o.userData.body.position.z = Math.sin(t / 120) * 0.15;  // hitting the tower
      }
    }
    if (this.hudDirty && this.hudCtx) this.drawHud(t);
  }

  drawHud(t) {
    this.hudDirty = false;
    const g = this.hudCtx, W = 512, H = 256;
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(8,12,20,0.78)'; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#ff8a3a'; g.lineWidth = 3; g.strokeRect(2, 2, W - 4, H - 4);
    const wave = this.waves.findIndex((w) => w.cleared == null);
    const hp = Math.max(0, this.towerHp - this.towerTaken);
    g.fillStyle = '#ffd7a8'; g.font = 'bold 34px sans-serif';
    g.fillText(this.over ? (this.over === 'won' ? 'The yard held!' : this.over === 'lost' ? this.fellText() : 'Game over') : `Wave ${wave < 0 ? this.waves.length : wave + 1} of ${this.waves.length}`, 20, 48);
    g.font = '26px sans-serif'; g.fillStyle = '#e6edf6';
    g.fillText(`${this.barricade ? 'Wall' : 'Tower'} ${Math.round(hp)} / ${this.towerHp}`, 20, 92);
    g.fillStyle = '#2a2f38'; g.fillRect(20, 102, 472, 14); g.fillStyle = hp / this.towerHp > 0.3 ? '#5ad17a' : '#ff4a3a'; g.fillRect(20, 102, 472 * hp / this.towerHp, 14);
    g.fillStyle = '#e6edf6';
    g.fillText(`Score ${this.result?.score ?? this.acks.score ?? 0}   Kills ${this.stats.kills}`, 20, 152);
    const guns = [...this.armed.values()].map((x) => { const r = x.magazine != null ? this.rounds(x) : null; return `${(x.name || x.serial).split(' ')[0]} ${r ? `${r.loaded}/${x.magazine} +${r.reserve}` : '∞'}${this.now() < x.reloadUntil ? ' (reloading)' : ''}`; });
    g.font = '22px sans-serif'; g.fillText(guns.join('   ').slice(0, 44), 20, 196);
    if (this.rejected) { g.fillStyle = '#ff8a8a'; g.fillText(`${this.rejected} not counted by the store`, 20, 236); }
    this.hudTex.needsUpdate = true;
    this.drawWall(hp);
  }

  fellText() { return this.barricade ? 'The wall fell' : 'The tower fell'; }

  // The wall's hit points, over the wall, read from the tower 20 m away: a wide bar and its number.
  drawWall(hp) {
    const g = this.wallCtx;
    if (!g) return;
    const W = 1024, H = 128, k = Math.max(0, Math.min(1, hp / this.towerHp));
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(8,12,20,0.8)'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#2a2f38'; g.fillRect(12, 12, W - 24, H - 24);
    g.fillStyle = k > 0.5 ? '#5ad17a' : k > 0.25 ? '#ffb02a' : '#ff4a3a'; g.fillRect(12, 12, (W - 24) * k, H - 24);
    g.strokeStyle = '#ffd7a8'; g.lineWidth = 6; g.strokeRect(6, 6, W - 12, H - 12);
    g.fillStyle = '#ffffff'; g.font = 'bold 76px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 8; g.strokeStyle = 'rgba(0,0,0,0.75)';
    const text = `WALL ${Math.round(hp)} / ${Math.round(this.towerHp)}`;
    g.strokeText(text, W / 2, H / 2 + 4); g.fillText(text, W / 2, H / 2 + 4);
    g.textAlign = 'start'; g.textBaseline = 'alphabetic';
    this.wallShown = Math.round(hp);
    this.wallTex.needsUpdate = true;
  }

  // The store's game sounds (rules.sounds, store 0.105: {kind: {url, sha256}}), content-addressed on the store; none
  // there (an older game version) and the page's own horn stands in for the wave horn, the rest stay quiet.
  loadSounds(list) {
    this.snd = new Map(); this.sndAt = new Map();
    for (const [k, v] of Object.entries(list || {})) {
      const url = String(v?.url || '');
      if (!/^\/api\/games\/[a-z0-9-]+\/assets\/[0-9a-f]{64}\.ogg$/.test(url)) continue;
      const ac = this.audio();
      if (!ac) return;
      this.snd.set(k, fetch(STORE + url).then((r) => { if (!r.ok) throw new Error(`the store answered ${r.status}`); return r.arrayBuffer(); })
        .then((b) => ac.decodeAudioData(b)).catch((e) => { this.h.report?.('game_sound', `${k}: ${e.message}`); return null; }));
    }
  }

  // The game's music (rules.sounds.music, a seamless loop): quietly under the effects, for as long as the round runs.
  startMusic() {
    const ac = this.audio(), p = this.snd?.get('music'), sid = this.sid;
    if (!ac || !p) return;
    p.then((buf) => {
      if (!buf || !this.on || this.sid !== sid || this.music || this.over) return;
      const src = ac.createBufferSource(), v = ac.createGain();
      src.buffer = buf; src.loop = true; v.gain.value = 0.12;
      src.connect(v).connect(ac.destination); src.start();
      this.music = src;
    });
  }

  stopMusic() { try { this.music?.stop(); } catch { /* never started */ } this.music = null; }

  v3(x, y, z) { return new THREE.Vector3(x, y, z); }

  // A bot's core where its model shows it (animated), in the arena's space; none (a stand-in): null.
  coreAt(b) {
    const n = b.obj?.visible && b.obj.userData.model?.coreNode;
    if (!n) return null;
    this.arena.updateWorldMatrix(true, false); b.obj.updateWorldMatrix(true, true);
    return this.arena.worldToLocal(n.getWorldPosition(new THREE.Vector3()));
  }

  audio() { try { return this.ac || (this.ac = new AudioContext()); } catch { return null; } }

  // One sound, at most once every `gap` seconds of its kind (an auto gun's hits stay a rattle, not a roar).
  sound(kind, gain = 0.6, gap = 0) {
    const ac = this.audio(), p = this.snd?.get(kind);
    if (!ac || !p) return false;
    const now = ac.currentTime;
    if (gap && now - (this.sndAt.get(kind) ?? -1e9) < gap) return true;
    this.sndAt.set(kind, now);
    p.then((buf) => {
      if (!buf) return;
      this.played = (this.played || 0) + 1;
      const src = ac.createBufferSource(), v = ac.createGain();
      src.buffer = buf; v.gain.value = gain;
      src.connect(v).connect(ac.destination); src.start();
    });
    return true;
  }

  horn(text) {
    this.h.note?.(text);
    if (this.snd?.has('wave_horn')) return;
    try {
      const ac = this.audio();
      const o = ac.createOscillator(), v = ac.createGain();
      o.type = 'sawtooth'; o.frequency.setValueAtTime(110, ac.currentTime); o.frequency.linearRampToValueAtTime(82, ac.currentTime + 1.2);
      v.gain.setValueAtTime(0.0001, ac.currentTime); v.gain.exponentialRampToValueAtTime(0.15, ac.currentTime + 0.1); v.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 1.3);
      o.connect(v).connect(ac.destination); o.start(); o.stop(ac.currentTime + 1.4);
    } catch { /* no audio yet */ }
  }

  // You on the tower: in VR the rig at the stand point facing the yard; on a screen the camera there.
  place() { this.h.place?.(); }

  snapshot() {
    return { on: this.on, state: this.view.state, sid: this.sid, seq: this.seq, queued: this.queue.length, over: this.over, rejected: this.rejected, acks: this.acks,
      stats: this.stats, models: this.modelsShown || 0, scene: this.sceneState || 'none', wall: this.wallBar ? { hp: this.wallShown ?? null, z: this.barricade.pos[2] } : null, music: !!this.music, melee: !!this.melee, sounds: [...(this.snd?.keys() || [])], played: this.played || 0, bots: this.bots?.length || 0, alive: (this.bots || []).filter((b) => !b.dead && this.on && this.now() >= this.spawnAt(b)).length,
      waves: (this.waves || []).map((w) => w.cleared),
      targets: (this.bots || []).filter((b) => this.on && this.alive(b, this.now())).map((b) => b.instance), guns: [...(this.armed?.values() || [])].map((g) => ({ serial: g.serial, inMag: g.inMag, total: g.total, ...(g.magazine != null ? this.rounds(g) : {}), store: !!g.storeCount })) };
  }
}

// A round against one bot: its core (a sphere) first, then its body (a capsule standing on its feet; a drone's is a
// ball). Arena coordinates; returns {part, point, d} or null.
export function hitBot(o, dir, pos, T, facing = 0, coreAt = null) {
  const cr = num(T.core?.radius, 0.15), r = num(T.hitbox?.radius, 0.4), h = num(T.hitbox?.height, 1.8);
  const drone = T.type === 'scrap-drone';
  const c = raySphere(o, dir, coreAt || corePos(pos, T, facing), cr * 1.15);
  if (c != null) return { part: 'core', d: c, point: o.clone().addScaledVector(dir, c) };
  // A drone is a ball: at its stand-in's centre, or (the store's model, hovering by itself) at its core's height.
  const dy = coreAt ? coreAt.y - pos.y : 0;
  const a = pos.clone().add(new THREE.Vector3(0, drone ? dy : Math.min(r, h / 2), 0));
  const b = pos.clone().add(new THREE.Vector3(0, drone ? dy : Math.max(h - r, h / 2), 0));
  const d = rayCapsule(o, dir, a, b, r);
  return d == null ? null : { part: 'body', d, point: o.clone().addScaledVector(dir, d) };
}

// The core sits on the bot's front, at its chest (a drone's on its nose), where the stand-in draws it.
export function corePos(pos, T, facing = 0) {
  const f = num(T.hitbox?.radius, 0.4) * 0.8;
  return pos.clone().add(new THREE.Vector3(Math.sin(facing) * f, coreY(T), Math.cos(facing) * f));
}

function coreY(T) {
  const h = num(T.hitbox?.height, 1.8);
  return T.type === 'scrap-drone' ? 0 : h * 0.62;
}

function raySphere(o, d, c, r) {
  const oc = o.clone().sub(c), b = oc.dot(d), q = oc.lengthSq() - r * r, disc = b * b - q;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  return t >= 0 ? t : (-b + Math.sqrt(disc) >= 0 ? 0 : null);
}

function rayCapsule(o, d, a, b, r) {
  // closest approach of the ray to segment ab, then a sphere test at that point of the segment
  const ab = b.clone().sub(a), L = ab.length();
  if (L < 1e-6) return raySphere(o, d, a, r);
  let best = null;
  for (let i = 0; i <= 8; i++) {
    const t = raySphere(o, d, a.clone().addScaledVector(ab, i / 8), r);
    if (t != null && (best == null || t < best)) best = t;
  }
  return best;
}

function falloff(f, d) {
  if (!Array.isArray(f) || !f.length) return 1;
  const pts = f.map((x) => (Array.isArray(x) ? [num(x[0], 0), num(x[1], 1)] : [num(x.distance_m, 0), num(x.multiplier, 1)]));
  for (let i = 1; i < pts.length; i++) {
    if (d <= pts[i][0]) {
      const span = Math.max(pts[i][0] - pts[i - 1][0], 1e-9), k = Math.min(1, Math.max(0, (d - pts[i - 1][0]) / span));
      return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k;
    }
  }
  return pts[pts.length - 1][1];
}

function pathLen(wp) { let s = 0; for (let i = 1; i < wp.length; i++) s += Math.hypot(wp[i][0] - wp[i - 1][0], wp[i][1] - wp[i - 1][1], wp[i][2] - wp[i - 1][2]); return s; }
function nearPath(wp, x, z, r) {
  for (let i = 1; i < wp.length; i++) {
    const [ax, , az] = wp[i - 1], [bx, , bz] = wp[i];
    const dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz || 1, k = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / L));
    if (Math.hypot(ax + dx * k - x, az + dz * k - z) < r) return true;
  }
  return false;
}
function v3(v) { return [+v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3)]; }
function mulberry(a) { return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
