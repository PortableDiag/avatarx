// A meeting: the owner and several agents in one room. Each guest agent's body, clips and voice come from its own
// sidecar through this page's server (/api/meet/g/<name>/…); this page's own agent is the guest called `self`.
//
// Who answers: one pair of ears (a transcription session) hears the owner, and the page decides who was spoken to:
// a name said, else the one looked at (in VR), else whoever spoke last. Only that agent gets the owner's words and
// may use its agent (ask_agent). The others hear what was said as lines named for their speaker, context only and
// never an instruction (DESIGN › Meetings, D12). At most one agent answers another per owner turn, with no tools.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { Motion, parseClip, ArmIK, POLE_CLIP, loadClip } from './motion.js';
import { createVRMAnimationClip } from '@pixiv/three-vrm-animation';
import { fitState, fitUse } from './fit.js';
import { wearLook, closeOpenShells } from './look.js';
import { lighten, capTextures, textureBudget } from './lite.js';
import { openMic } from './mic.js';
import { makeShadow, placeShadow } from './shadow.js';

const EVERYONE = /\b(everyone|everybody|all of you|you all|y'all|both of you|you two|you three|team)\b/i;
const GAZE = 0.35;           // radians: how near the middle of your view an agent must be to count as looked at
const SPACING = 1.05;        // metres between agents standing in the arc
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function levelOf(an, buf) {
  an.getByteTimeDomainData(buf);
  let sum = 0;
  for (const v of buf) { const x = (v - 128) / 128; sum += x * x; }
  return Math.min(1, Math.sqrt(sum / buf.length) * 4);
}

// Where the agents stand: this page's own in the middle, the guests in an arc either side, all facing the owner.
export function seats(n, viewer = 2.2) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const k = i === 0 ? 0 : Math.ceil(i / 2) * (i % 2 ? -1 : 1);
    const x = k * SPACING, z = -Math.abs(k) * 0.35;
    out.push({ x, z, yaw: Math.atan2(-x, viewer - z) });
  }
  return out;
}

// Who the owner spoke to: names said (earliest first), everyone, the one looked at, else whoever has the floor.
const RELAY = /\b(ask|asks|tell|check with|contact|call|reach|message|text|talk to|speak to|get hold of|have a word with|find out from|ping|let)\b/;
export function addressed(text, members, { gaze = null, floor = null } = {}) {
  if (EVERYONE.test(text)) return members.map((m) => m.name);
  const low = ` ${text.toLowerCase()} `;
  const said = members
    .map((m) => ({ m, at: low.search(new RegExp(`[^a-z0-9]${m.agent.toLowerCase().replace(/[^a-z0-9]/g, '.?')}[^a-z0-9]`)) }))
    .filter((x) => x.at >= 0).sort((a, b) => a.at - b.at);
  // "Ana, ask Rex about it" is to Ana alone: a name after a word of reaching someone is who she reaches
  // (#4784 742), not a second one spoken to.
  if (said.length > 1) {
    const between = low.slice(said[0].at, said[1].at);
    if (RELAY.test(between)) return [said[0].m.name];
  }
  if (said.length) return said.map((x) => x.m.name);
  if (gaze) return [gaze];
  if (floor && members.some((m) => m.name === floor)) return [floor];
  return members.length ? [members[0].name] : [];
}

// The one tool a meeting adds to each agent's voice: the room carries it out, so the agent's own tools are not asked.
const MOVE_TOOL = (others) => ({
  type: 'function', name: 'meet_move',
  description: `In this meeting, when your owner asks you to turn to someone, shake hands or high-five with another agent here (${others.join(', ') || 'none'}), or to sit down (at the table, in a chair) or stand up: do it with this, not ask_agent, and only say you did once it answers that you did. Then say a few words.`,
  parameters: { type: 'object', properties: {
    move: { type: 'string', enum: ['face', 'handshake', 'high_five', 'sit', 'stand'] },
    with: { type: 'string', description: 'face/handshake/high_five: an agent here by name, or "owner". sit: the seat if one was named (a chair, the table), else "any"' },
  }, required: ['move'] },
});

export class Meeting {
  // o: { scene, renderer, camera, api, addMsg, report, self: () => ({ vrm, motion, agent }), viewer: () => z of the owner }
  constructor(o) {
    Object.assign(this, o);
    this.on = false;
    this.members = [];
    this.queue = [];
    this.group = new THREE.Group();
    this.group.name = 'meeting';
    this.id = '';
    this.floor = null;
    this.voice = null;      // { mic, ears }
    this.followed = 0;      // agent-to-agent answers this owner turn
    this.busy = false;
  }

  room() { return this.members.map((m) => m.agent); }
  // Who takes part: the page's own agent, a guest with a body, and one whose page shows none (a name plate).
  here(m) { return m.own || m.vrm || m.present; }

  // A guest with no body to show still has a seat: its name, standing where it would stand.
  plate(m) {
    const c = document.createElement('canvas'); c.width = 512; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(15, 23, 42, 0.85)'; g.beginPath(); g.roundRect(8, 8, 496, 112, 28); g.fill();
    g.strokeStyle = '#22d3ee'; g.lineWidth = 4; g.stroke();
    g.fillStyle = '#e2e8f0'; g.font = 'bold 56px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(m.agent.slice(0, 16), 256, 66);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true }));
    sp.scale.set(0.8, 0.2, 1);
    m.plate = sp;
    this.group.add(sp);
    if (m.seat) sp.position.set(m.seat.x, 1.45, m.seat.z);
  }
  member(name) { return this.members.find((m) => m.name === name); }

  // Where each guest is in coming in (#4784 310): connecting, bringing its body, joining the talk, in, or why not.
  // The page shows it beside the name, on the screen and on the VR panel, while the meeting is on.
  setStatus(m, status, why = '') {
    m.status = status; m.why = why;
    this.onStatus?.(this.statuses());
  }
  statuses() {
    return this.members.filter((m) => !m.own).map((m) => ({ name: m.name, agent: m.agent, status: m.status || 'invited', why: m.why || '' }));
  }

  async start() {
    const { guests } = await this.api('GET', '/api/meet/guests');
    const own = this.self();
    this.id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
    this.members = [{ name: 'self', agent: own.agent, own: true, pending: [] },
      ...guests.map((g) => ({ name: g.name, agent: g.agent, pending: [], status: 'invited' }))];
    this.scene.add(this.group);
    this.on = true;
    this.place();
    window.__meeting = () => this.snapshot();
    window.__meetMove = (who, move, withWhom) => this.move(this.member(who), move, withWhom);
    window.__meetMute = (who, on) => this.mute(this.member(who), on);
    this.api('GET', '/api/meet/g/self/state').then((st) => { this.ownMoves = new Map((st.stage?.moves || []).map((d) => [d.clip, d])); }).catch(() => {});
    // A guest whose body is still coming when the owner presses Talk joins the talk as it arrives (#4784 106: Talk was
    // pressed a second after Meeting; the guest's lent body took longer, and it never heard a word).
    const late = (m) => { if (this.voice && !m.rt && this.here(m)) this.join(m).catch((err) => { this.report('meet_voice_failed', `${m.name}: ${err.message}`); this.addMsg('error', `${m.agent} has no voice here: ${err.message}`); }); };
    this.onStatus?.(this.statuses());
    // One that could not be reached is tried again every 20 s while the meeting is on, for 5 minutes (2026-12-15: a
    // moment's failed name lookup kept a guest out of the whole meeting; it was up all along).
    const id = this.id;
    const retry = (m, n) => setTimeout(() => {
      if (!this.on || this.id !== id || m.vrm || !this.members.includes(m)) return;
      this.load(m).then(() => { m.error = null; this.report('meet_guest_retry', `${m.name}: in on try ${n + 1}`); this.addMsg('note', `${m.agent} joined the meeting.`); this.place(); late(m); }, (err) => {
        if (n < 15 && /reach|timed? ?out|network|fetch|5\d\d/i.test(err.message)) retry(m, n + 1);
      });
    }, 20000);
    const loads = this.members.filter((m) => !m.own).map((m) => this.load(m).then(() => late(m), (err) => {
      m.error = err.message;
      if (m.status !== 'failed') this.setStatus(m, 'failed', err.message);
      const again = /reach|timed? ?out|network|fetch|5\d\d/i.test(err.message);
      this.addMsg('error', `${m.agent} could not join: ${err.message}${again ? '; trying again' : ''}`);
      this.report('meet_guest_failed', `${m.name}: ${err.message}`);
      if (again) retry(m, 1);
    }));
    await Promise.all(loads);
    this.addMsg('note', `Meeting with ${this.room().join(', ')}. Say a name to talk to one, or "everyone".`);
  }

  // A guest added while the meeting is on walks in now, and joins the talk if it is going (2026-12-05: a guest added
  // mid-meeting never came in).
  async addGuest(g) {
    if (!this.on || !g?.name || this.member(g.name)) return false;
    const m = { name: g.name, agent: g.agent || g.name, pending: [], status: 'invited' };
    this.members.push(m);
    this.onStatus?.(this.statuses());
    this.place();
    try {
      await this.load(m);
      if (this.voice && !m.rt && this.here(m)) await this.join(m);
      this.addMsg('note', `${m.agent} joined the meeting.`);
    } catch (err) {
      m.error = err.message;
      if (!/^in/.test(m.status || '')) this.setStatus(m, 'failed', err.message);
      this.addMsg('error', `${m.agent} could not join: ${err.message}`);
      this.report('meet_guest_failed', `${m.name}: ${err.message}`);
    }
    return true;
  }

  async stop() {
    this.stopVoice();
    for (const m of this.members) {
      if (m.vrm) { this.group.remove(m.vrm.scene); VRMUtils.deepDispose(m.vrm.scene); }
      if (m.shadow) { this.group.remove(m.shadow); m.shadow.geometry.dispose(); m.shadow.material.dispose(); }
      if (m.plate) { this.group.remove(m.plate); m.plate.material.map.dispose(); m.plate.material.dispose(); m.plate = null; }
      m.vrm = null; m.motion = null;
    }
    this.scene.remove(this.group);
    const own = this.self();
    own.vrm?.scene.position.set(0, 0, 0); own.vrm?.scene.rotation.set(0, 0, 0);
    this.members = []; this.on = false; this.floor = null; this.queue = []; clearTimeout(this.kickTimer);
    this.onStatus?.([]);
  }

  place() {
    const s = seats(this.members.length, this.viewer?.() ?? 2.2);
    this.members.forEach((m, i) => { m.seat = s[i]; });
    const own = this.self();
    if (own.vrm) { own.vrm.scene.position.set(0, 0, 0); }
    for (const m of this.members) if (m.vrm && !m.spot) { m.vrm.scene.position.set(m.seat.x, 0, m.seat.z); m.vrm.scene.rotation.y = m.seat.yaw; }
    for (const m of this.members) if (m.plate && m.seat) m.plate.position.set(m.seat.x, 1.45, m.seat.z);
  }

  // --- a room's marks (0.4.57, BnB #3910 8204): the owner puts a guest on one: on the pole, a dance mark, a seat --------

  /** The loop a guest plays on a mark: the mark's own clip (as the guest has it), else on a dance mark one of its
   * dances (one with a tempo first, a different one per guest), else none: it stands there. */
  loopFor(m, s) {
    const has = (c) => (m.loops?.has(c) ? c : m.loops?.has(`bnb-${c}`) ? `bnb-${c}` : '');
    if (s.uses?.clip) return has(s.uses.clip);
    if (!s.use.includes('dance')) return '';
    const ds = [...(m.loops?.values() || [])].filter((d) => d.dance && !POLE_CLIP.test(d.clip));
    ds.sort((a, b) => (b.tempo ? 1 : 0) - (a.tempo ? 1 : 0));
    const i = Math.max(0, this.members.indexOf(m));
    return ds.length ? ds[i % ds.length].clip : '';
  }

  /** Puts a guest on a room's mark (null: back in the line). False when it is not here, the mark is not, or the
   * guest lacks the mark's clip (nothing is faked). */
  async putOn(m, mark) {
    if (!m || m.own || !m.vrm) return false;
    if (!mark) {
      m.spot = null; m.fit = null;
      m.motion.roomPole = false;
      await m.motion.useIdle('');
      this.place();
      return true;
    }
    const s = this.spotOf?.(mark);
    if (!s) return false;
    const clip = this.loopFor(m, s);
    if (s.uses?.clip && !clip) return false;
    for (const o of this.members) if (o !== m && o.spot?.mark === mark) await this.putOn(o, null);  // one body to a mark
    const u = s.uses || {};
    m.spot = { mark, clip, pole: POLE_CLIP.test(clip) && u.node ? u.node : '', poleAt: null,
      use: { play: clip, seat: typeof u.seat_height_m === 'number' ? u.seat_height_m : null, reach: typeof u.reach_height_m === 'number' ? u.reach_height_m : null,
        perch: /perch/.test(clip) || s.use.includes('perch') } };
    m.fit = fitState();
    m.fit.seatObj = u.node ? this.nodeObject?.(u.node) : null;
    m.motion.roomPole = !!m.spot.pole;
    await m.motion.useIdle(clip);
    if (m.spot?.pole && m.spot.clip === clip) {
      // Where this body's hands meet the pole over the routine as it plays (Motion.polePoint), in its own space.
      const raw = await m.motion.boneClip(clip);
      const v = m.vrm, keep = [v.scene.position.clone(), v.scene.rotation.y];
      v.scene.position.set(0, 0, 0); v.scene.rotation.y = 0; v.scene.updateMatrixWorld(true);
      m.spot.poleAt = m.motion.polePoint(new THREE.AnimationClip(raw.name, raw.duration, m.motion.loopTracks(raw, true)));
      v.scene.position.copy(keep[0]); v.scene.rotation.y = keep[1];
    }
    this.report('meet_spot', `${m.name}: ${mark} ${clip || '(standing)'}`);
    return true;
  }

  /** Every frame: a guest on a mark stands where the mark is now (the room moves when the page's own body changes
   * mark); at a pole, so its hands meet the room's pole. */
  stand(m) {
    const s = this.spotOf?.(m.spot.mark), v = m.vrm;
    if (!s || !v) return;
    v.scene.rotation.y = s.yaw;
    v.scene.position.copy(s.pos);
    const c = m.spot.pole && m.spot.poleAt && this.nodeCentre?.(m.spot.pole);
    if (c) {
      const k = v.scene.scale.x, [x, z] = m.spot.poleAt, cy = Math.cos(s.yaw), sy = Math.sin(s.yaw);
      v.scene.position.x = c.x - k * (x * cy + z * sy);
      v.scene.position.z = c.z - k * (-x * sy + z * cy);
    }
  }

  // --- moves: facing someone, and two-person clips (a handshake, a high five) ----------------------------------

  bodyOf(m) { return m?.own ? this.self().vrm : m?.vrm; }
  motionOf(m) { return m?.own ? this.self().motion : m?.motion; }
  movesOf(m) { return (m?.own ? this.ownMoves : m?.moves) || new Map(); }
  // How tall a body stands at rest, from its own bones (not the clip it plays): the rest heights of hips to head.
  restHeight(v) {
    const pose = v?.humanoid?.normalizedRestPose || {};
    const y = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head'].reduce((t, b) => t + (pose[b]?.position?.[1] || 0), 0);
    return y > 0.3 ? y : null;
  }

  // Every guest stands as tall as this page's own body: models are made at any scale (one came in a head taller).
  matchSizes() {
    const own = this.self()?.vrm, want = own && this.restHeight(own) * own.scene.scale.x;  // the page's body as drawn (in VR: your height)
    for (const m of this.members) {
      if (m.own || !m.vrm) continue;
      m.rest ??= this.restHeight(m.vrm);
      const s = want && m.rest ? THREE.MathUtils.clamp(want / m.rest, 0.5, 2) : 1;
      if (Math.abs(m.vrm.scene.scale.x - s) > 1e-3) m.vrm.scene.scale.setScalar(s);
    }
  }

  // How tall a body stands: its head's height above its feet, plus the top of the head.
  heightOf(v) {
    const h = v?.humanoid?.getNormalizedBoneNode('head')?.getWorldPosition(new THREE.Vector3());
    return h ? Math.max(0.8, h.y - v.scene.position.y + 0.12) : 1.7;
  }

  seatOf(m) { return m.own ? { x: 0, z: 0, yaw: 0 } : m.seat; }

  // Slide a body to {x, z, yaw} over `secs`, the short way round; resolves when it is there.
  glide(m, to, secs = 0.8) {
    const v = this.bodyOf(m);
    if (!v) return Promise.resolve();
    const from = { x: v.scene.position.x, z: v.scene.position.z, yaw: v.scene.rotation.y };
    const d = Math.atan2(Math.sin(to.yaw - from.yaw), Math.cos(to.yaw - from.yaw));
    return new Promise((done) => { m.glide = { from, to: { ...to, yaw: from.yaw + d }, t: 0, secs: Math.max(0.05, secs), done }; });
  }

  stepGlide(m, dt) {
    const g = m.glide, v = this.bodyOf(m);
    if (!g || !v) return;
    g.t = Math.min(g.secs, g.t + dt);
    const k = g.t / g.secs, e = k * k * (3 - 2 * k);
    v.scene.position.set(g.from.x + (g.to.x - g.from.x) * e, 0, g.from.z + (g.to.z - g.from.z) * e);
    v.scene.rotation.y = g.from.yaw + (g.to.yaw - g.from.yaw) * e;
    if (k >= 1) { m.glide = null; g.done(); }
  }

  // Play one of m's clips to its end; a held one (a turn) hands its last frame to onEnd.
  playMove(m, name, opts = {}) {
    const mo = this.motionOf(m);
    if (!mo) return Promise.reject(new Error('no body'));
    return new Promise((done, fail) => {
      mo.playClip(name, 0, { hold: !!opts.hold, onEnd: () => { try { opts.onEnd?.(); } finally { done(); } } }).catch(fail);
    });
  }

  // Turn to face a point: a turn clip for the bulk of it where m has one, then a short slide for the rest.
  async face(m, at) {
    const v = this.bodyOf(m);
    if (!v || !at) return;
    const want = Math.atan2(at.x - v.scene.position.x, at.z - v.scene.position.z);
    let d = Math.atan2(Math.sin(want - v.scene.rotation.y), Math.cos(want - v.scene.rotation.y));
    const turns = [...this.movesOf(m).values()].filter((x) => typeof x.turn_deg === 'number');
    const best = turns.sort((a, b) => Math.abs(d - a.turn_deg * Math.PI / 180) - Math.abs(d - b.turn_deg * Math.PI / 180))[0];
    if (best && Math.abs(d) > 0.6 && Math.abs(d - best.turn_deg * Math.PI / 180) < Math.abs(d)) {
      const turn = best.turn_deg * Math.PI / 180;
      await this.playMove(m, best.clip, { hold: true, onEnd: () => { v.scene.rotation.y += turn; } });
      d -= turn;
    }
    if (Math.abs(d) > 0.02) await this.glide(m, { x: v.scene.position.x, z: v.scene.position.z, yaw: v.scene.rotation.y + d }, Math.min(1, 0.25 + Math.abs(d) * 0.4));
  }

  where(name) {
    if (name === 'owner' || name === 'me') return this.viewerAt || null;
    const b = this.bodyOf(this.member(name) || this.members.find((x) => x.agent?.toLowerCase() === String(name || '').toLowerCase()));
    return b ? b.scene.position.clone() : null;
  }

  // m does `move` with `withWhom`: "face" anyone (or the owner), or a two-person clip with another agent here.
  async move(m, move, withWhom) {
    if (!m) throw new Error('no such member');
    if (m.moving) throw new Error(`${m.agent} is already moving`);
    if (!m.own && !m.vrm) throw new Error(`${m.agent} has no body here to move`);
    const other = this.member(withWhom) || this.members.find((x) => x.agent?.toLowerCase() === String(withWhom || '').toLowerCase());
    if (other && !other.own && !other.vrm) throw new Error(`${other.agent} has no body here to move with`);
    m.moving = true;
    try {
      if (move === 'face') {
        const at = this.where(other ? other.name : withWhom);
        if (!at) throw new Error(`no one called ${withWhom} is here`);
        await this.face(m, at);
        return `${m.agent} turned to face ${other ? other.agent : 'you'}`;
      }
      const name = String(move || '').replace(/_/g, '-');
      const mine = this.movesOf(m).get(name);
      if (!mine?.pair) throw new Error(`${m.agent} has no ${name} that two can do`);
      if (!other || other === m) throw new Error(`${name} needs another agent here: ${this.room().filter((a) => a !== m.agent).join(', ') || 'none'}`);
      if (other.moving) throw new Error(`${other.agent} is busy moving`);
      if (!this.movesOf(other).get(name)) throw new Error(`${other.agent} has no ${name}`);
      other.moving = true;
      try {
        const a = this.bodyOf(m), b = this.bodyOf(other);
        // They meet halfway, a step toward the owner (clear of whoever stands between them, and seen side on), as far
        // apart as the clip wants for their real size (it is made for 1.7 m bodies), m's partner where the clip puts it.
        const scale = Math.min(1.3, Math.max(0.6, (this.heightOf(a) + this.heightOf(b)) / 2 / 1.7));
        const [px, , pz] = mine.pair.partner_at.map((v) => v * scale);
        const pa = a.scene.position, pb = b.scene.position;
        const along = Math.atan2(pb.x - pa.x, pb.z - pa.z);
        const y = along - Math.atan2(px, pz), c = Math.cos(y), s = Math.sin(y);
        const vec = { x: px * c + pz * s, z: -px * s + pz * c };
        const mid = { x: (pa.x + pb.x) / 2, z: (pa.z + pb.z) / 2 };
        const to = this.viewerAt ? { x: this.viewerAt.x - mid.x, z: this.viewerAt.z - mid.z } : { x: 0, z: 1 };
        const len = Math.hypot(to.x, to.z) || 1, step = Math.min(0.9, len * 0.4);
        mid.x += to.x / len * step; mid.z += to.z / len * step;
        await Promise.all([
          this.glide(m, { x: mid.x - vec.x / 2, z: mid.z - vec.z / 2, yaw: y }, 1.0),
          this.glide(other, { x: mid.x + vec.x / 2, z: mid.z + vec.z / 2, yaw: y + (mine.pair.partner_facing ?? 180) * Math.PI / 180 }, 1.0),
        ]);
        await Promise.all([this.playMove(m, name), this.playMove(other, name)]);
        const back = this.seatOf(other), mineSeat = this.seatOf(m);
        await Promise.all([this.glide(other, back, 1.0), this.glide(m, mineSeat, 0.8)]);
        return `${m.agent} and ${other.agent} did ${name}`;
      } finally { other.moving = false; }
    } finally { m.moving = false; }
  }

  async load(m) {
    this.setStatus(m, 'connecting');
    let st;
    if (window.__meetFailOnce === m.name) { window.__meetFailOnce = null; this.setStatus(m, 'failed', 'not reachable (a test)'); throw new Error(`${m.agent} is not reachable (a test)`); }
    try { st = await this.api('GET', `/api/meet/g/${m.name}/state`); } catch (err) { this.setStatus(m, 'failed', `it did not answer: ${err.message}`); throw err; }
    this.setStatus(m, 'bringing its body');
    m.agent = st.agent || m.agent;
    m.voiceOk = !!st.voice;
    m.dances = new Map((st.stage?.dances || []).map((d) => [d.clip, d.sha256]));
    m.moves = new Map((st.stage?.moves || []).map((d) => [d.clip, d]));
    m.loops = new Map((st.stage?.loops || []).map((d) => [d.clip, d]));  // 0.4.57: seated loops, pole routines, dances
    const a = st.stage?.avatar;
    // Its page answered but shows no body (or its body will not come): it joins as a name plate, still in the talk.
    const bodiless = (why) => { m.present = true; m.error = why; this.plate(m); this.setStatus(m, 'in, no body', why); this.addMsg('note', `${m.agent} joined without a body (${why}): it can still talk.`); this.report('meet_guest_bodiless', `${m.name}: ${why}`); };
    if (!a) { bodiless('its page shows none'); return; }
    const r = await fetch(`/api/meet/g/${m.name}/file?path=/stage/v1/avatar&sha=${a.sha256}`);
    if (!r.ok) { bodiless((await r.json().catch(() => ({}))).error || `the host answered ${r.status}`); return; }
    // A meeting draws several bodies: each gets a share of what this device can hold.
    const lite = lighten(await r.arrayBuffer(), { look: st.stage.look, budget: textureBudget({}) / Math.max(2, this.members.length) });
    const loader = new GLTFLoader();
    loader.register((p) => new VRMLoaderPlugin(p));
    loader.register(capTextures(lite.caps));
    const gltf = await loader.parseAsync(lite.data, '');
    if (!this.on) { VRMUtils.deepDispose(gltf.scene); return; }
    const v = gltf.userData.vrm;
    if (!v) throw new Error('its body has no VRM data');
    VRMUtils.rotateVRM0(v);
    v.scene.traverse((o) => { o.frustumCulled = false; });
    closeOpenShells(v);
    wearLook(v, st.stage.look);
    m.target = new THREE.Object3D();
    if (v.lookAt) v.lookAt.target = m.target;
    m.motion = new Motion(v, { guest: true, load: (name) => this.clip(m, name) });
    m.presets = new Set(Object.keys(v.expressionManager?.expressionMap || {}));
    m.blink = { next: 1 + Math.random() * 3, t: -1 };
    m.mouth = 0;
    this.group.add(v.scene);
    m.shadow = makeShadow();
    this.group.add(m.shadow);
    m.vrm = v;
    this.place();
    m.motion.update(0, 0, { x: 0, y: 0 });
    v.update(0);
    this.setStatus(m, this.voice ? 'joining the talk' : 'in');
    this.arrived?.(m);
  }

  async clip(m, name) {
    const sha = m.dances?.get(name) || m.moves?.get(name)?.sha256 || m.loops?.get(name)?.sha256;
    if (!sha) throw new Error(`${m.agent} has no ${name}`);
    const r = await fetch(`/api/meet/g/${m.name}/file?path=/stage/v1/clips/${encodeURIComponent(name)}&sha=${sha}`);
    if (!r.ok) throw new Error(`the host answered ${r.status}`);
    return parseClip(await r.arrayBuffer());
  }

  // The one looked at: in VR, the agent nearest the middle of your view.
  gaze(head, dir) {
    if (!head || !dir) return null;
    let best = null, bestA = GAZE;
    for (const m of this.members) {
      const at = m.own ? this.self().vrm?.humanoid?.getNormalizedBoneNode('head')?.getWorldPosition(new THREE.Vector3())
        : m.vrm?.humanoid?.getNormalizedBoneNode('head')?.getWorldPosition(new THREE.Vector3());
      if (!at) continue;
      const a = dir.angleTo(at.sub(head).normalize());
      if (a < bestA) { bestA = a; best = m.name; }
    }
    return best;
  }

  // Every frame: guests look at you, blink, and move their mouths to their own voices.
  update(dt, viewerPos) {
    if (!this.on) return;
    if (viewerPos) this.viewerAt = new THREE.Vector3(viewerPos.x, 0, viewerPos.z);
    this.matchSizes();
    for (const m of this.members) {
      this.stepGlide(m, dt);
      if (m.own || !m.vrm) continue;
      const v = m.vrm;
      if (m.spot) this.stand(m);
      placeShadow(m.shadow, v);
      let level = m.analyser ? levelOf(m.analyser, m.levels) : 0;
      if (level === 0 && performance.now() < (m.textMouthUntil || 0)) level = 0.25 + 0.2 * Math.abs(Math.sin(performance.now() / 90));
      m.mouth += (level - m.mouth) * Math.min(1, dt * 18);
      if (level > 0.03) m.spoke = performance.now();
      m.motion.talking = performance.now() - (m.spoke || -1e9) < 1200;
      m.motion.thinkingOn = !!m.thinking;
      let look = { x: 0, y: 0 };
      const head = v.humanoid?.getNormalizedBoneNode('head')?.getWorldPosition(new THREE.Vector3());
      if (viewerPos && head) {
        m.target.position.copy(viewerPos);
        const d = viewerPos.clone().sub(head).applyAxisAngle(new THREE.Vector3(0, 1, 0), -v.scene.rotation.y);
        look = { x: Math.atan2(d.x, d.z) * 1.6, y: Math.atan2(d.y, Math.hypot(d.x, d.z)) * 2 };
      }
      m.motion.update(dt, m.mouth, look);
      if (m.spot) fitUse(m.fit, v, m.motion, m.spot.use, dt);  // a seat's height, a control's reach: as the page's own body
      const em = v.expressionManager;
      if (em) {
        if (m.presets.has('blink')) {
          m.blink.next -= dt;
          if (m.blink.next <= 0 && m.blink.t < 0) { m.blink.t = 0; m.blink.next = 2.5 + Math.random() * 4; }
          let b = 0;
          if (m.blink.t >= 0) { m.blink.t += dt; b = m.blink.t < 0.07 ? m.blink.t / 0.07 : Math.max(0, 1 - (m.blink.t - 0.07) / 0.1); if (m.blink.t > 0.17) m.blink.t = -1; }
          em.setValue('blink', b);
        }
        if (m.presets.has('aa')) em.setValue('aa', Math.min(1, m.mouth * 1.1));
      }
      v.update(dt);
    }
  }

  // This page's own agent's voice level, for the page's own body.
  selfLevel() {
    const m = this.member('self');
    return m?.analyser ? levelOf(m.analyser, m.levels) : 0;
  }

  // The meeting's dialogue for each agent, in order, until its next request takes it along (#4784 740: the agent got
  // only the lines said to it and could not answer "did you get that last dialogue?"): the owner's every line, to
  // whom, each agent's words, its own voice's words. The last 40.
  note(m, name, text) { (m.pending ||= []).push({ name, text }); if (m.pending.length > 40) m.pending.shift(); }
  mute(m, on) {
    m.muted = !!on;
    if (m.audio) m.audio.muted = m.muted;
    if (on && m.replying) this.send(m, { type: 'response.cancel' });
    if (on) { m.audioOut = false; this.queue = this.queue.filter((t) => t.m !== m); this.nextTurn(); }
    this.report('meet_mute', `${m.name}: ${on ? 'muted' : 'unmuted'}`);
    this.addMsg('note', `${m.agent} ${on ? 'muted: it still hears and does what you ask; its answers show here, not aloud' : 'unmuted'}`);
  }
  context(m) { const c = m.pending; m.pending = []; return m.places ? [{ name: 'the room', text: m.places }, ...c] : c; }

  // What one agent said goes to everyone else as a named line: context, never an instruction.
  heard(from, text) {
    this.note(from, 'you (your voice, in this meeting)', text);
    for (const o of this.members) {
      if (o === from) continue;
      this.note(o, from.agent, text);
      this.send(o, { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `${from.agent}: ${text}` }] } });
    }
  }

  // The owner said something, typed or spoken.
  async owner(text, { gaze = null } = {}) {
    const to = addressed(text, this.members.filter((m) => this.here(m)), { gaze, floor: this.floor });
    this.followed = 0;
    this.lastOwner = { text, to };
    window.__meetTurns = [...(window.__meetTurns || []), { text, to }];
    // The others hear it too, as what the owner said to someone else: context for their voices only.
    const names = to.map((n) => this.member(n)?.agent).filter(Boolean).join(' and ');
    for (const o of this.members) if (!to.includes(o.name)) this.send(o, { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `(Your owner, to ${names}): ${text}` }] } })
    for (const o of this.members) this.note(o, to.includes(o.name) ? `Your owner, to you${to.length > 1 ? ` and ${to.filter((n) => n !== o.name).map((n) => this.member(n)?.agent).join(' and ')}` : ''}` : `Your owner, to ${names || 'the room'}`, text);;
    for (const name of to) {
      const m = this.member(name);
      if (!m) continue;
      this.floor = name;
      if (this.voice && m.rt?.open) { this.speakTurn(m, text); continue; }
      await this.typedTurn(m, text);
    }
  }

  async typedTurn(m, text) {
    m.thinking = true;
    try {
      const r = await this.api('POST', `/api/meet/g/${m.name}/ask`, { text, room: this.room(), meeting: this.id, context: this.context(m) });
      this.addMsg('assistant', `${m.agent}: ${r.text}`);
      m.textMouthUntil = performance.now() + Math.min(8000, r.text.length * 55);
      this.heard(m, r.text);
      this.follow(m, r.text);
    } catch (err) {
      this.addMsg('error', `${m.agent}: ${err.message}`);
    } finally { m.thinking = false; }
  }

  // Ask a voice for a reply: once the one it is giving ends, never a second at once (the service refuses it).
  // Where everyone is, told to every agent when it changes (2026-12-05: the agents could not tell where the others
  // were). Each hears it with itself as "you". As a system note: the room's word, not a person's.
  tellPlaces(list) {
    if (!this.on) return;
    for (const m of this.members) {
      const text = 'Where everyone in this meeting is now (the room tells you; it is true): ' + list.map((p) => (p.name === m.name ? `you (${p.agent}) ${p.where.replace(/^is /, "are ").replace(/^has /, "have ")}` : `${p.agent} ${p.where}`)).join('; ') + '.';
      if (m.placesSaid === text) continue;
      m.placesSaid = text;
      m.places = text;
      if (m.rt?.open) this.send(m, { type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text }] } });
    }
  }

  // One voice at a time across the meeting (2026-12-05: they all talked over each other): while another agent is
  // answering or its voice still plays, this one waits its turn.
  reply(m, response) {
    // Muted (#4784 741, 742: "prevent them from talking but still have them receive instructions and listen"): it
    // still hears everything, takes its turns and uses its tools, and answers in words on the panel, not aloud.
    if (m.muted) { this.send(m, { type: 'response.create', response: { ...response, output_modalities: ['text'] } }); return; }
    const go = () => this.send(m, { type: 'response.create', response });
    if (m.replying) { (m.afterReply ||= []).push(go); return; }
    if (this.talking(m)) { this.queue.push({ m, go }); this.kick(); return; }
    go();
  }
  talking(except = null) { return this.members.some((o) => o !== except && (o.replying || o.audioOut)); }
  nextTurn() {
    if (this.talking()) return;
    const t = this.queue.shift();
    if (t) t.go();
  }
  // A voice that never says it stopped does not hold the floor for ever.
  kick() {
    clearTimeout(this.kickTimer);
    if (!this.queue.length) return;
    this.kickTimer = setTimeout(() => { for (const o of this.members) { o.audioOut = false; } this.nextTurn(); this.kick(); }, 30000);
  }

  // An agent that names another may get one answer back, with no tools: a peer's words are never an order.
  // When the owner asked for it (#4784 742: "they need to be able to contact each other when asked": "Ana, ask
  // Rex ..."), the one named answers in full, with its own memory and tools, typed or aloud, up to two exchanges;
  // the peer's words reach it as the meeting's dialogue, never as the owner's request.
  follow(from, text) {
    const others = this.members.filter((o) => o !== from && this.here(o));
    const named = addressed(text, others, {}).filter((n) => new RegExp(`\\b${esc(this.member(n).agent)}\\b`, 'i').test(text));
    const o = this.member(named[0]);
    if (!o) return;
    const lo = this.lastOwner, asked = !!lo && lo.to.includes(from.name) && new RegExp(`\\b${esc(o.agent)}\\b`, 'i').test(lo.text);
    if (this.followed >= (asked ? 2 : 1)) return;
    this.followed++;
    if (this.voice && o.rt?.open) {
      o.ownerTurn = !!asked;
      if (asked) this.send(o, { type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: `Your owner asked ${from.agent} to reach you ("${lo.text}"). ${from.agent} has just spoken to you: answer ${from.agent} now, aloud, using ask_agent for anything from your memory or tools.` }] } });
      this.reply(o, { tool_choice: asked ? 'auto' : 'none' });
    } else if (asked && !this.voice) {
      this.typedTurn(o, `Your owner asked ${from.agent} to reach you ("${lo.text}"). ${from.agent}'s words to you are the meeting's last line from ${from.agent}. Answer ${from.agent}.`);
    }
  }

  // --- voice -------------------------------------------------------------------------------------------------------

  async connect(value, model, { mic = null, onEvent, onTrack = null }) {
    const pc = new RTCPeerConnection();
    const c = { pc, dc: null, open: false };
    // Before the answer: its track arrives while the answer is set, so a handler set after would miss it (#4784 161).
    if (onTrack) pc.ontrack = onTrack;
    if (mic) mic.getTracks().forEach((t) => pc.addTrack(t, mic));
    else pc.addTransceiver('audio', { direction: 'recvonly' });
    c.dc = pc.createDataChannel('oai-events');
    c.dc.onopen = () => { c.open = true; };
    c.dc.onmessage = (ev) => onEvent(JSON.parse(ev.data));
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const q = model ? `?model=${encodeURIComponent(model)}` : '';
    const r = await fetch(`https://api.openai.com/v1/realtime/calls${q}`, { method: 'POST', body: offer.sdp, headers: { Authorization: `Bearer ${value}`, 'Content-Type': 'application/sdp' } });
    if (!r.ok) throw new Error(`the voice service answered ${r.status}`);
    await pc.setRemoteDescription({ type: 'answer', sdp: await r.text() });
    return c;
  }

  async startVoice() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('this browser only gives a page the microphone on https or localhost');
    const mic = await openMic();
    this.voice = { mic, ears: null, ctx: new AudioContext() };
    try {
      const ears = await this.api('POST', '/api/voice/transcribe');
      this.voice.ears = await this.connect(ears.value, null, { mic, onEvent: (e) => this.onEars(e) });
      await Promise.all(this.members.filter((m) => this.here(m)).map((m) => this.join(m).catch((err) => {
        this.report('meet_voice_failed', `${m.name}: ${err.message}`);
        const unset = /no voice yet/.test(err.message || '');
        this.addMsg('error', unset
          ? (m.own ? `${m.agent} has no voice chosen yet: pick one at the top of Settings (opened for you).` : `${m.agent} has no voice chosen yet: pick one at the top of Settings on ${m.agent}'s own page.`)
          : `${m.agent} has no voice here: ${err.message}`);
        if (unset && m.own) window.__askVoice?.();
      })));
    } catch (err) { this.stopVoice(); throw err; }
  }

  async join(m) {
    this.setStatus(m, 'joining the talk');
    let k;
    try { k = await this.api('POST', `/api/meet/g/${m.name}/voice`, { room: this.room(), meeting: this.id }); } catch (err) { this.setStatus(m, 'in, no voice', err.message); throw err; }
    const onTrack = (ev) => {
      const stream = ev.streams[0] || new MediaStream([ev.track]);
      // An element in the page, played: the way one-to-one talk is heard, in VR too.
      if (!m.audio) { m.audio = document.createElement('audio'); m.audio.autoplay = true; m.audio.hidden = true; m.audio.dataset.meet = m.name; document.body.appendChild(m.audio); }
      m.audio.muted = !!m.muted;
      m.audio.srcObject = stream;
      m.audio.play().catch((err) => this.report('meet_audio_blocked', `${m.name}: ${err.name || err.message}`));
      if (this.voice) {
        const an = this.voice.ctx.createAnalyser(); an.fftSize = 512;
        this.voice.ctx.createMediaStreamSource(stream).connect(an);
        m.analyser = an; m.levels = new Uint8Array(an.fftSize);
      }
      this.report('meet_audio', `${m.name}: track`);
    };
    m.rt = await this.connect(k.value, k.model, { onEvent: (e) => this.onAgent(m, e), onTrack });
    // The page hears the owner once; no agent listens on its own.
    const ready = () => this.send(m, { type: 'session.update', session: { type: 'realtime', audio: { input: { turn_detection: null } } } });
    const live = () => { m.rt.open = true; ready(); this.setStatus(m, 'in, talking'); };
    if (m.rt.dc.readyState === 'open') live(); else m.rt.dc.addEventListener('open', live, { once: true });
  }

  stopVoice() {
    if (!this.voice) return;
    this.voice.mic.getTracks().forEach((t) => t.stop());
    this.voice.ears?.pc.close();
    for (const m of this.members) { m.rt?.pc.close(); m.rt = null; if (m.audio) { m.audio.srcObject = null; m.audio.remove(); m.audio = null; } m.analyser = null; if (m.status === 'in, talking' || m.status === 'joining the talk') m.status = 'in'; }
    this.voice.ctx.close();
    this.voice = null;
    this.onStatus?.(this.statuses());
  }

  send(m, ev) {
    if (!(m.rt?.open && m.rt.dc.readyState === 'open')) return;
    m.rt.dc.send(JSON.stringify(ev));
  }

  onEars(e) {
    // The owner starts to speak: whoever is talking stops, as a person in a room would.
    if (e.type === 'input_audio_buffer.speech_started') {
      for (const m of this.members) if (m.speaking) { this.send(m, { type: 'response.cancel' }); this.send(m, { type: 'output_audio_buffer.clear' }); m.speaking = false; }
    }
    // Transcripts can finish out of order (a short "Iris," after the long question it began): take them in the order
    // the audio was spoken.
    const q = (this.spoken ||= { order: [], text: new Map() });
    if (e.type === 'input_audio_buffer.committed' && e.item_id) q.order.push(e.item_id);
    if (e.type === 'conversation.item.input_audio_transcription.completed') q.text.set(e.item_id, (e.transcript || '').trim());
    if (e.type === 'conversation.item.input_audio_transcription.failed') q.text.set(e.item_id, '');
    if (e.type === 'conversation.item.input_audio_transcription.completed' && !q.order.includes(e.item_id)) q.order.push(e.item_id);
    while (q.order.length && q.text.has(q.order[0])) {
      const id = q.order.shift(), text = q.text.get(id);
      q.text.delete(id);
      if (!text) continue;
      this.addMsg('you-said user', text);
      this.heardOwner(text);
    }
  }

  // "Iris," on its own is someone being called, and the rest is on its way: hold it a moment and say it together.
  heardOwner(text) {
    const gaze = this.gazeNow?.() || null;
    if (this.held) { clearTimeout(this.held.timer); text = `${this.held.text} ${text}`; this.held = null; }
    const words = text.replace(/[^\p{L}\p{N}' ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
    const only = words.length <= 3 && this.members.some((m) => words.some((w) => w.toLowerCase() === m.agent.toLowerCase()));
    if (only) {
      this.held = { text, timer: setTimeout(() => { const h = this.held; this.held = null; if (h) this.owner(h.text, { gaze }); }, 2500) };
      return;
    }
    this.owner(text, { gaze });
  }

  speakTurn(m, text) {
    m.ownerTurn = true;
    this.send(m, { type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
    this.reply(m, { tool_choice: 'auto' });
  }

  async onAgent(m, e) {
    if ((e.type === 'session.created' || e.type === 'session.updated') && !m.moveTool) {
      // Its own tools stay; this meeting adds one the room itself carries out.
      m.moveTool = true;
      const tools = (e.session?.tools || []).filter((t) => t.name !== 'meet_move');
      this.send(m, { type: 'session.update', session: { type: 'realtime', tools: [...tools, MOVE_TOOL(this.room().filter((a) => a !== m.agent))] } });
    }
    if (e.type === 'response.function_call_arguments.done' && e.name === 'meet_move') {
      let output;
      if (!m.ownerTurn) output = 'Not done: only your owner may ask you to move.';
      else {
        try {
          const a = JSON.parse(e.arguments || '{}');
          if (a.move === 'sit' || a.move === 'stand') {
            // The room seats it (#4784: "take a seat" left the guests standing while they said they sat).
            output = await (this.seat?.(m, a.move === 'stand' ? 'none' : a.with || 'any') ?? 'Not done: this page cannot seat anyone.');
          } else output = await this.move(m, a.move, a.with);
        } catch (err) { output = `Could not: ${err.message}`; }
      }
      this.send(m, { type: 'conversation.item.create', item: { type: 'function_call_output', call_id: e.call_id, output } });
      this.reply(m, { tool_choice: 'none' });
      return;
    }
    if (e.type === 'response.created') { m.speaking = true; m.replying = true; this.floor = m.name; }
    if (e.type === 'output_audio_buffer.started') m.audioOut = true;
    if (e.type === 'output_audio_buffer.stopped' || e.type === 'output_audio_buffer.cleared') { m.audioOut = false; this.nextTurn(); }
    if (e.type === 'response.done') {
      m.speaking = false; m.replying = false; const next = m.afterReply || []; m.afterReply = []; next.forEach((f) => f());
      if (!m.audioOut) this.nextTurn();
    }
    // A muted agent's answer, in words only.
    if (e.type === 'response.output_text.done' && e.text?.trim()) { const t = e.text.trim(); this.addMsg('assistant', `${m.agent}: ${t}`); this.heard(m, t); this.follow(m, t); }
    if (e.type === 'response.output_audio_transcript.done' && e.transcript?.trim()) {
      const t = e.transcript.trim();
      this.addMsg('assistant', `${m.agent}: ${t}`);
      this.heard(m, t);
      if (m.ownerTurn) this.follow(m, t);
    }
    if (e.type === 'error' && e.error?.code !== 'conversation_already_has_active_response') this.report('meet_voice_error', `${m.name}: ${e.error?.code || e.error?.type || 'error'}`);
    if (e.type === 'response.function_call_arguments.done' && e.name === 'ask_agent') {
      if (!m.ownerTurn) {
        // D12: only the owner's own words reach an agent's tools.
        this.send(m, { type: 'conversation.item.create', item: { type: 'function_call_output', call_id: e.call_id, output: 'Not available: only your owner\'s own words may use ask_agent. Answer from what you know, briefly.' } });
        this.reply(m, { tool_choice: 'none' });
        return;
      }
      let a = {};
      try { a = JSON.parse(e.arguments || '{}'); } catch { /* empty ask */ }
      // An agent's own voice may name it `request` (Iris, as on its DialX calls) rather than `text`.
      this.askLater(m, e.call_id, a.text || a.request || '');
    }
  }

  // As on the page: the voice never waits on its agent. The ask is answered at once, sent to the agent one at a
  // time in order (a repeat of one under way is not sent again), and each answer is spoken when it arrives.
  askLater(m, callId, text) {
    const q = (m.asks ||= { queue: [], running: null });
    const key = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const dup = key && [q.running, ...q.queue].some((j) => j && j.key === key);
    const ahead = (q.running ? 1 : 0) + q.queue.length;
    const output = dup
      ? `Already asked ${m.agent} that; it is still working on it. Do not ask again: the answer comes by itself.`
      : `Sent to ${m.agent}${ahead ? `, after ${ahead} earlier request${ahead > 1 ? 's' : ''}` : ''}. Its answer comes by itself when it is done. Say in a few words that you are on it; never ask again for the same thing and never guess the answer.`;
    this.send(m, { type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output } });
    this.reply(m, { tool_choice: 'none' });
    if (dup || !key) return;
    q.queue.push({ text, key, room: this.room(), meeting: this.id, context: this.context(m) });
    this.pumpAsks(m);
  }

  async pumpAsks(m) {
    const q = m.asks;
    if (q.running || !q.queue.length) return;
    const job = q.running = q.queue.shift();
    m.thinking = true;
    let said;
    try {
      const r = await this.api('POST', `/api/meet/g/${m.name}/ask`, { text: job.text, room: job.room, meeting: job.meeting, context: job.context });
      said = `Your own answer (from your memory and tools) to "${job.text}": ${r.text}`;
    } catch (err) { said = `${m.agent} could not be reached for "${job.text}": ${err.message}`; }
    q.running = null;
    m.thinking = !!q.queue.length;
    if (this.on && this.id === job.meeting && m.rt?.open) {
      this.send(m, { type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: said }] } });
      this.reply(m, { tool_choice: 'auto', instructions: `Tell your owner now, as yourself in the first person and in your own natural speech, keeping every fact, what you found for "${job.text}". Never speak of yourself by name or in the third person. If it failed, say so plainly.` });
    } else this.addMsg('assistant', said);
    this.pumpAsks(m);
  }

  snapshot() {
    return { on: this.on, id: this.id, floor: this.floor, voice: !!this.voice, followed: this.followed,
      members: this.members.map((m) => ({ name: m.name, agent: m.agent, muted: !!m.muted, status: m.own ? 'host' : m.status || 'invited', why: m.why || null, loaded: m.own ? !!this.self().vrm : !!m.vrm, present: !!m.present, error: m.error || null,
        seat: m.seat, scale: m.vrm ? m.vrm.scene.scale.x : 1, rest: m.own ? this.restHeight(this.self().vrm) : this.restHeight(m.vrm), moves: [...this.movesOf(m).keys()], moving: !!m.moving, clip: this.motionOf(m)?.clip?.name || null, clipT: this.motionOf(m)?.clip?.t ?? null, voice: !!m.rt?.open, speaking: !!m.speaking, at: m.vrm ? m.vrm.scene.position.toArray() : null, yaw: m.vrm?.scene.rotation.y ?? null,
        spot: m.spot ? { mark: m.spot.mark, clip: m.spot.clip, pole: m.spot.pole || null } : null, idle: m.own ? null : m.motion?.idleName || null, inTime: m.own ? null : m.motion?.inTime || null, seatFit: m.fit?.seatInfo || null })) };
  }
}

// What the wearer's own eyes see of their body (#4784 199: a single-mesh Skull's face stayed in front of the eyes):
// the VRM's first-person setup (a copy without what is weighted to the head, on layer 9, the whole on layer 10), then
// that copy cut of every triangle above the neck as the body stands at rest, whatever its weights; a separate part
// up there (hair, a hat) is seen by others only. The page's camera sees layer 9 and not 10; photos see 10, not 9.
export const FIRST_PERSON = 9, THIRD_PERSON = 10;
function firstPersonCut(v) {
  try { v.firstPerson?.setup({ firstPersonOnlyLayer: FIRST_PERSON, thirdPersonOnlyLayer: THIRD_PERSON }); } catch { return false; }
  v.scene.updateMatrixWorld(true);
  const neck = v.humanoid.getRawBoneNode('neck') || v.humanoid.getRawBoneNode('head');
  if (!neck) return false;
  const top = neck.getWorldPosition(new THREE.Vector3()).y;
  const p = new THREE.Vector3();
  let cut = 0;
  v.scene.traverse((o) => {
    if (!o.isMesh) return;
    const fp = o.layers.isEnabled(FIRST_PERSON), tp = o.layers.isEnabled(THIRD_PERSON), both = o.layers.isEnabled(0);
    if (both && !fp && !tp) {
      // A part shown to everyone: one that sits above the neck is for the others only.
      const c = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
      if (c.y > top) o.layers.set(THIRD_PERSON);
      return;
    }
    if (!fp || tp) return;
    const g = o.geometry, pos = g.attributes.position;
    const idx = g.index ? g.index.array : Array.from({ length: pos.count }, (_, i) => i);
    const bind = o.isSkinnedMesh ? o.bindMatrix : o.matrixWorld;
    const high = new Uint8Array(pos.count);
    for (let i = 0; i < pos.count; i++) high[i] = p.fromBufferAttribute(pos, i).applyMatrix4(bind).y > top ? 1 : 0;
    const keep = [];
    for (let t = 0; t < idx.length; t += 3) if (!(high[idx[t]] || high[idx[t + 1]] || high[idx[t + 2]])) keep.push(idx[t], idx[t + 1], idx[t + 2]);
    cut += (idx.length - keep.length) / 3;
    const copy = g.clone(); copy.setIndex(keep); o.geometry = copy;
  });
  window.__firstPersonCut = cut;
  return true;
}

// The owner's own body in VR: its head goes where the headset is (and is hidden from the owner's own eyes), the
// body turns with where they face, and the hands reach for the controllers or tracked hands.
// The head's turn from the body, kept to what a neck does: in the chase view the camera goes round him with the mouse,
// and the head turned with it all the way round (the owner, 2026-12-21: "moving the mouse in some vehicles seems to
// spin the driver around").
function neckTurn(rel) {
  const e = new THREE.Euler().setFromQuaternion(rel, 'YXZ');
  e.y = THREE.MathUtils.clamp(e.y, -1.3, 1.3); e.x = THREE.MathUtils.clamp(e.x, -0.8, 0.8); e.z = THREE.MathUtils.clamp(e.z, -0.4, 0.4);
  return rel.setFromEuler(e);
}
export class OwnerBody {
  constructor(scene) { this.scene = scene; this.vrm = null; this.id = ''; }

  async load(id, url, look) {
    if (id === this.id) return;
    this.drop();
    this.id = id;
    if (!id) return;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`the server answered ${r.status}`);
    const lite = lighten(await r.arrayBuffer(), { look, budget: textureBudget({}) / 3 });
    const loader = new GLTFLoader();
    loader.register((p) => new VRMLoaderPlugin(p));
    loader.register(capTextures(lite.caps));
    const g = await loader.parseAsync(lite.data, '');
    const v = g.userData.vrm;
    if (!v || id !== this.id) { VRMUtils.deepDispose(g.scene); return; }
    VRMUtils.rotateVRM0(v);
    v.scene.traverse((o) => { o.frustumCulled = false; });
    closeOpenShells(v);
    wearLook(v, look);
    v.scene.updateMatrixWorld(true);
    const hum = v.humanoid;
    const head = hum.getNormalizedBoneNode('head');
    // The eyes' height on this body, to put the headset there.
    this.eyes = head.getWorldPosition(new THREE.Vector3()).y + 0.08;
    this.ik = new ArmIK(v, 0.12);
    // Stylized bodies have short arms for a wearer (#4784 200: Skull 47 cm, Spacer Black 39 cm, where a person reaches
    // about 0.4 times their eye height): the raw elbow and wrist bones are moved out along the arm to the wearer's
    // reach, which lengthens the arm and leaves its thickness and the hand's size alone.
    this.stretch = Object.fromEntries(['left', 'right'].map((side) => {
      const lo = hum.getRawBoneNode(`${side}LowerArm`), ha = hum.getRawBoneNode(`${side}Hand`);
      return [side, lo && ha ? { lo, ha, loAt: lo.position.clone(), haAt: ha.position.clone() } : null];
    }));
    this.head = head;
    this.headRest = head.quaternion.clone();
    // Owner 2026-12-05: your own eyes see none of your body. Photos, videos, the agents and mirrors do: it is all on
    // the layer the eyes never draw and the capture cameras and mirrors do (THIRD_PERSON).
    v.scene.traverse((o) => { if (o.isMesh) o.layers.set(THIRD_PERSON); });
    this.split = true;  // nothing to cut or shrink: the head stays its size for the cameras
    void firstPersonCut;
    this.vrm = v;
    this.scene.add(v.scene);
    v.scene.visible = false;
    // Already in a seat (the body came, or came again, after he sat: a vehicle boarded before it loaded): its seat's
    // clip on this body, or it sat in the rest pose (the owner, 2026-12-22: "3rd person view in the jeep shows 2 agent
    // avatars with 1 in t pose").
    if (this.seat) this.sit(this.seat);
    window.__ownerBody = () => ({ acting: !!this.acting, seated: !!this.seat, seatClip: !!this.mixer, id: this.id, visible: v.scene.visible, at: v.scene.position.toArray(), yaw: v.scene.rotation.y, headScale: this.head.scale.x,
      seen: (() => { let eyes = 0, cams = 0; v.scene.traverse((o) => { if (!o.isMesh || !o.visible) return; for (let x = o; x; x = x.parent) if (x.name === 'owner-watch') return; if (o.layers.mask & (1 | (1 << FIRST_PERSON))) eyes++; if (o.layers.mask & (1 << THIRD_PERSON)) cams++; }); return { eyes, cams }; })() });
    // The hand as drawn (the raw bone: the stretch moves it, the solver's normalized copy does not).
    window.__ownerBodyHand = (side) => hum.getRawBoneNode(`${side}Hand`)?.getWorldPosition(new THREE.Vector3()) || this.ik.handAt(side);
    this.handAtNow = (side) => hum.getRawBoneNode(`${side}Hand`)?.getWorldPosition(new THREE.Vector3()) || null;
    window.__ownerBodyHips = () => v.humanoid.getRawBoneNode('hips')?.getWorldPosition(new THREE.Vector3()).toArray() || null;
    window.__ownerBodySeat = () => this.seat && { pos: this.seat.pos.toArray(), height: this.seat.height, clip: this.seat.clip, mixer: !!this.mixer, sceneY: v.scene.position.y, normHips: v.humanoid.getNormalizedBoneNode('hips').getWorldPosition(new THREE.Vector3()).toArray() };
    window.__ownerBodyArms = () => { const k = v.scene.scale.x, f = this.armStretch || 1, s = this.ik.sides.right, sh = s?.up.getWorldPosition(new THREE.Vector3()); return s && { reach: +((s.l1 + s.l2) * k * f).toFixed(3), stretch: +f.toFixed(2), shoulder: sh.toArray().map((x) => +x.toFixed(3)), scale: +k.toFixed(3), eyes: +this.eyes.toFixed(3) }; };
  }

  drop() {
    if (this.vrm) { this.scene.remove(this.vrm.scene); VRMUtils.deepDispose(this.vrm.scene); }
    this.vrm = null;
    // Its id goes with it: the same body asked for again loads again (it was kept, and load then did nothing: no body).
    // A load still on its way finds the id changed and drops what it made.
    this.id = '';
    // The seat stays his (a body loaded again while he rides sits in it again: load); only its clip goes.
    this.mixer = null;
  }

  // Your body does a held prop's move (#4784 235: the foam finger's cheer): the clip once, the prop moved from your
  // controller into the body's hand where the prop's data puts it, and back when it ends. place: { bone, position,
  // rotation (deg), scale }.
  async act(clip, node, place) {
    const v = this.vrm;
    if (!v || this.acting || this.seat) return false;
    let c;
    try { c = await loadClip(clip); } catch { return false; }
    if (!c.vrma || this.vrm !== v) return false;
    const mixer = new THREE.AnimationMixer(v.scene), a = mixer.clipAction(createVRMAnimationClip(c.vrma, v));
    a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = false; a.play();
    const bone = v.humanoid.getRawBoneNode(place?.bone || 'rightHand');
    const was = node && { parent: node.parent, pos: node.position.clone(), quat: node.quaternion.clone(), scale: node.scale.clone() };
    if (node && bone) {
      bone.add(node);
      node.position.fromArray(place?.position || [0, 0, 0]);
      node.rotation.set(...(place?.rotation || [0, 0, 0]).map((d) => d * Math.PI / 180));
      node.scale.setScalar((place?.scale || 1) / (v.scene.scale.x || 1));
    }
    this.actMixer = mixer;
    this.acting = { until: performance.now() + a.getClip().duration * 1000, node, was };
    return true;
  }

  endAct() {
    const x = this.acting;
    this.acting = null; this.actMixer?.stopAllAction(); this.actMixer = null;
    if (x?.node && x.was?.parent) { x.was.parent.add(x.node); x.node.position.copy(x.was.pos); x.node.quaternion.copy(x.was.quat); x.node.scale.copy(x.was.scale); }
  }

  // You on a room's seat (#4784 223): the body sits there, facing as the seat does, in the seat's own clip (else the
  // given one); your hands and head still lead its arms and head. null stands you up (the body under the headset).
  // His legs on foot (the owner, 2026-12-21: "in fps 3rd person doesn't have a walk animation"): the page's own idle and
  // walk clips (clips() gives their names), the walk's weight and pace by how fast his eyes go across the floor; the
  // arms are the hands' (ik) over them as before.
  gaitTick(dt, eye) {
    const v = this.vrm, names = this.clips?.() || {};
    if (!this.gait || this.gait.vrm !== v || this.gait.key !== `${names.idle}|${names.walk}`) {
      this.gait?.mixer?.stopAllAction();
      const g = this.gait = { vrm: v, key: `${names.idle}|${names.walk}`, mixer: null, idle: null, walk: null, speed: 0, last: null };
      Promise.all([names.idle, names.walk].map((n) => (n ? loadClip(n).catch(() => null) : null))).then(([ci, cw]) => {
        if (this.gait !== g || this.vrm !== v) return;
        g.mixer = new THREE.AnimationMixer(v.scene);
        if (ci?.vrma) { g.idle = g.mixer.clipAction(createVRMAnimationClip(ci.vrma, v)); g.idle.play(); }
        if (cw?.vrma) { g.walk = g.mixer.clipAction(createVRMAnimationClip(cw.vrma, v)); g.walk.play(); g.walk.weight = 0; }
      });
    }
    const g = this.gait, h = Math.min(dt, 0.1);
    if (g.last && h > 0) {
      const sp = Math.hypot(eye.x - g.last.x, eye.z - g.last.z) / h;
      g.speed += (Math.min(sp, 8) - g.speed) * Math.min(1, h * 8);
    }
    g.last = eye.clone();
    if (!g.mixer) return;
    const w = g.walk ? THREE.MathUtils.clamp((g.speed - 0.2) / 0.6, 0, 1) : 0;
    if (g.walk) { g.walk.weight = w; g.walk.timeScale = THREE.MathUtils.clamp(g.speed / 1.25, 0.7, 2.4); }
    if (g.idle) g.idle.weight = 1 - w;
    g.mixer.update(h);
  }
  gaitNow() { const g = this.gait; return g ? { speed: +g.speed.toFixed(2), walk: +(g.walk?.weight ?? 0).toFixed(2), idle: +(g.idle?.weight ?? 0).toFixed(2), loaded: !!g.mixer } : null; }

  async sit(seat) {
    this.mixer?.stopAllAction(); this.mixer = null;
    this.seat = seat || null;
    const v = this.vrm;
    if (!seat || !v) return;
    if (seat.clip) {
      try {
        const c = await loadClip(seat.clip);
        if (this.seat !== seat || this.vrm !== v || !c.vrma) return;
        this.mixer = new THREE.AnimationMixer(v.scene);
        this.mixer.clipAction(createVRMAnimationClip(c.vrma, v)).play();
      } catch { /* no clip: the body still sits there, legs as they are */ }
    }
  }

  updateSeated(dt, xrCam, hands) {
    const v = this.vrm, st = this.seat;
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(xrCam.matrixWorld));
    const scale = this.seatScale || (this.seatScale = v.scene.scale.x || 1);
    v.scene.scale.setScalar(scale);
    v.scene.position.copy(st.pos);
    // A vehicle's seat tilts with it on a slope: his body leans with it (st.up, the vehicle's own up).
    const tilt = st.up ? new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), st.up) : null;
    const bodyQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, st.yaw, 0));
    if (tilt) bodyQ.premultiply(tilt);
    v.scene.quaternion.copy(bodyQ);
    this.mixer?.update(dt);
    v.scene.updateMatrixWorld(true);
    // The hips on the cushion: the clip's hips height is for its own seat; this one's is st.height.
    const hips = v.humanoid.getNormalizedBoneNode('hips');
    if (hips && this.mixer) {
      const hy = hips.getWorldPosition(new THREE.Vector3()).y;
      // On the cushion as the room has it (#4784 232: the declared height put him inside a booth's cushion); the
      // declared height only when nothing is under the seat.
      const top = st.top ?? st.pos.y + st.height;
      // Along the seat's own up (tilted, his hips move with the cushion, not straight up out of it).
      const lift = top + 0.09 * scale - hy;
      if (st.up && st.up.y > 0.3) v.scene.position.addScaledVector(st.up, lift / st.up.y); else v.scene.position.y += lift;
      v.scene.updateMatrixWorld(true);
    }
    const flip = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI, 0));
    this.head.quaternion.copy(neckTurn(bodyQ.invert().multiply(q).multiply(flip))).multiply(this.headRest);
    if (!this.split) this.head.scale.setScalar(0.001);
    ['left', 'right'].forEach((side, i) => {
      const at = hands?.[i];
      if (!at) return;
      const hint = new THREE.Vector3(side === 'left' ? 0.6 : -0.6, -1, -0.4).applyAxisAngle(new THREE.Vector3(0, 1, 0), st.yaw);
      this.ik.solve(side, { at, off: [0, 0, 0], elbow: hint.toArray() }, 1);
    });
    v.update(dt);
  }

  // xrCam: the headset's camera; hands: [left, right] world positions or null.
  update(dt, xrCam, hands) {
    const v = this.vrm;
    if (!v) return;
    if (!xrCam) { v.scene.visible = false; return; }
    v.scene.visible = true;
    if (this.seat) return this.updateSeated(dt, xrCam, hands);
    // A prop's move (act): the clip leads the arms until it ends.
    if (this.acting && performance.now() > this.acting.until) this.endAct();
    const eye = new THREE.Vector3().setFromMatrixPosition(xrCam.matrixWorld);
    const q = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(xrCam.matrixWorld));
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(q);
    const yaw = Math.atan2(fwd.x, fwd.z);
    // Stand under the headset, a little behind the eyes so you never see inside your own face.
    const back = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw)).multiplyScalar(-0.1);
    const scale = THREE.MathUtils.clamp(eye.y / this.eyes, 0.6, 1.4);
    v.scene.scale.setScalar(scale);
    this.seatScale = scale;
    // The arm solver sizes the arms by the body's own scale (motion.js ArmIK); the stretch makes them the wearer's.
    const side0 = this.ik.sides.right || this.ik.sides.left;
    const f = side0 ? THREE.MathUtils.clamp((0.4 * eye.y) / ((side0.l1 + side0.l2) * scale), 1, 1.7) : 1;
    for (const [k, st] of Object.entries(this.stretch)) {
      if (!st || !this.ik.sides[k]) continue;
      st.lo.position.copy(st.loAt).multiplyScalar(f); st.ha.position.copy(st.haAt).multiplyScalar(f);
      this.ik.sides[k].lk = f;
    }
    this.armStretch = f;
    v.scene.position.set(eye.x + back.x, 0, eye.z + back.z);
    v.scene.rotation.set(0, yaw, 0);
    if (!this.acting) this.gaitTick(dt, eye);
    v.scene.updateMatrixWorld(true);
    // The head follows the headset's nod and tilt; it is shrunk away so it never blocks the view.
    // The headset looks down -z and a VRM head down +z: the head's turn from the body is the headset's, half-turned.
    const bodyQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
    const flip = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI, 0));
    this.head.quaternion.copy(neckTurn(bodyQ.invert().multiply(q).multiply(flip))).multiply(this.headRest);
    // Your eyes see a copy with nothing above the neck (firstPersonCut); a body that could not be cut has its head shrunk.
    if (!this.split) this.head.scale.setScalar(0.001);
    if (this.acting) { this.actMixer.update(dt); v.update(dt); return; }
    ['left', 'right'].forEach((side, i) => {
      const at = hands?.[i];
      if (!at) return;
      const hint = new THREE.Vector3(side === 'left' ? 0.6 : -0.6, -1, -0.4).applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      this.ik.solve(side, { at, off: [0, 0, 0], elbow: hint.toArray() }, 1);
    });
    v.update(dt);
  }
}
