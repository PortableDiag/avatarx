// Shared worlds, page to page (the owner, 2026-12-22: "2 humans and their agents, playing on the same map"): this page
// hosts a game on its room or joins a friend's, and the pages speak WebRTC to each other directly. The handshake
// (offers, answers, candidates) goes through each page's own sidecar to the host's mailbox (src/session.rs); nothing
// of the game goes through a server.
//
// Two channels per friend: `s`, unordered and never resent, carries where everyone is 20 times a second (a late one is
// worth nothing); `e`, reliable and in order, carries what happened (a shot, a hit, a door, a reset).
//
// Everything is said in the ROOM's own frame: the page moves the room round its agent, so world coordinates on one
// page mean nothing on the other. What a friend's page draws for a body, a vehicle or a gun it does not own is a
// stand-in until the store's session pass and public looks exist (never another owner's file).
import * as THREE from 'three';

const RATE = 20, LAG = 0.1, POLL_FAST = 400, POLL_SLOW = 4000;
const COLORS = [0x38bdf8, 0xf472b6, 0xa3e635, 0xfbbf24];

// A plain body: a capsule and a head at the height said, a name over it. Never another owner's model.
function standIn(color, label, scale = 1) {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.1 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.2, 0.9, 4, 12), mat); body.position.y = 0.85; g.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 12), mat); head.name = 'head'; g.add(head);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.1, 8), mat); nose.rotation.x = Math.PI / 2; nose.position.z = 0.15; head.add(nose);
  if (label) g.add(nameTag(label));
  g.scale.setScalar(scale);
  g.userData.mp = true;
  return g;
}
function nameTag(text) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const x = c.getContext('2d'); x.fillStyle = 'rgba(0,0,0,0.55)'; x.fillRect(0, 0, 256, 64);
  x.fillStyle = '#fff'; x.font = 'bold 30px sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(text.slice(0, 16), 128, 32);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false, transparent: true }));
  s.scale.set(0.8, 0.2, 1); s.position.y = 2.05; s.name = 'tag'; s.renderOrder = 999;
  return s;
}
function boxStandIn(size, color) {
  const g = new THREE.Group();
  const [w, h, l] = size;
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), new THREE.MeshStandardMaterial({ color, roughness: 0.7, transparent: true, opacity: 0.85 }));
  m.position.y = h / 2; g.add(m); g.userData.mp = true;
  return g;
}
// A friend's stand-ins are never ground, a wall or something to pick: the page's rays pass through them.
const noRays = (g) => { g.traverse((o) => { o.raycast = () => {}; }); return g; };
const lerpPose = (a, b, k, out) => { out.p.lerpVectors(a.p, b.p, k); out.q.slerpQuaternions(a.q, b.q, k); return out; };
const pose = (x) => x && { p: new THREE.Vector3(...x.p), q: new THREE.Quaternion(...x.q) };

export class Play {
  // h: { api(method, path, body), room() -> the room's frame (an Object3D) or null, roomId(), goRoom(id) -> ok?,
  //      me() -> { head: [p, q], feet } world, agent() -> { p, q, clip } world or null,
  //      vehicle() -> { p, q, size, name } world or null, name(), note(kind, text), onEvent(from, ev) }
  constructor(h) {
    this.h = h; this.peers = new Map(); this.role = null; this.you = null; this.session = null; this.pollT = null; this.sendT = 0; this.t0 = performance.now();
    this.stats = { sent: 0, got: 0, events: 0, signals: 0 };
  }

  get on() { return !!this.role; }

  // --- the game ------------------------------------------------------------------------------------------------
  async host(mode = 'coop') {
    const set = this.h.roomId();
    if (!set) throw new Error('go into a room first: the game is played in the room you are in');
    const r = await this.h.api('POST', '/api/play/host', { set, mode, name: this.h.name() });
    this.role = 'host'; this.you = 'host'; this.session = { session: r.session, set, mode, seed: r.seed, players: [] };
    this.h.note('play', `hosting ${set} (${mode})`);
    this.poll(POLL_FAST);
    return r;
  }

  async join(code) {
    const r = await this.h.api('POST', '/api/play/join', { code, name: this.h.name() });
    this.role = 'guest'; this.you = r.you; this.session = r.session;
    this.h.note('play', `joined ${r.host}'s game in ${r.session.set}`);
    this.h.joined?.();
    const ok = await this.h.goRoom(r.session.set);
    if (!ok) this.h.note('play', `this page has no ${r.session.set}: it needs the store's session pass (stand-in floor until then)`);
    // The one who comes in calls everyone already there.
    for (const p of r.session.players || []) if (p.id !== this.you) this.call(p.id, p.name);
    this.poll(POLL_FAST);
    return r;
  }

  async leave() {
    const was = this.role;
    this.role = null; clearTimeout(this.pollT);
    for (const id of [...this.peers.keys()]) this.drop(id);
    try { await this.h.api('DELETE', was === 'host' ? '/api/play/host' : '/api/play/join'); } catch { /* gone already */ }
    this.session = null; this.you = null;
  }

  // --- the handshake, through the sidecars --------------------------------------------------------------------
  poll(ms) {
    clearTimeout(this.pollT);
    if (!this.role) return;
    this.pollT = setTimeout(async () => {
      let busy = false;
      try {
        const r = await this.h.api('GET', '/api/play/signal');
        if (r.session) this.session = r.session;
        for (const m of r.messages || []) { busy = true; await this.mail(m); }
      } catch (e) { this.h.note('play_failed', e.message); if (/not a player|no game/.test(e.message)) { this.leave(); return; } }
      const connecting = [...this.peers.values()].some((p) => p.pc.connectionState !== 'connected');
      this.poll(busy || connecting ? POLL_FAST : POLL_SLOW);
    }, ms);
  }

  async mail(m) {
    if (m.type === 'joined') { this.h.note('play', `${m.name} joined`); this.peerFor(m.from, m.name); return; }
    if (m.type === 'left') { this.h.note('play', `${this.peers.get(m.from)?.name || m.from} left`); this.drop(m.from); return; }
    if (m.type !== 'signal') return;
    this.stats.signals++;
    const p = this.peerFor(m.from, this.session?.players?.find((x) => x.id === m.from)?.name);
    const d = m.data || {};
    try {
      if (d.sdp) {
        await p.pc.setRemoteDescription(d.sdp);
        if (d.sdp.type === 'offer') { await p.pc.setLocalDescription(await p.pc.createAnswer()); this.signal(m.from, { sdp: p.pc.localDescription }); }
        for (const c of p.early.splice(0)) await p.pc.addIceCandidate(c).catch(() => {});
      } else if (d.ice) {
        if (p.pc.remoteDescription) await p.pc.addIceCandidate(d.ice).catch(() => {}); else p.early.push(d.ice);
      }
    } catch (e) { this.h.note('play_failed', `handshake with ${p.name}: ${e.message}`); }
  }

  signal(to, data) { return this.h.api('POST', '/api/play/signal', { to, data }).catch((e) => this.h.note('play_failed', e.message)); }

  peerFor(id, name) {
    let p = this.peers.get(id);
    if (p) { if (name) p.name = name; return p; }
    // LAN first: no outside server is asked for an address (the store's relay comes in for a game across the internet).
    const pc = new RTCPeerConnection({ iceServers: this.iceServers || [] });
    p = { id, name: name || id, pc, early: [], s: null, e: null, snaps: [], color: COLORS[this.peers.size % COLORS.length], objs: {}, last: 0 };
    this.peers.set(id, p);
    pc.onicecandidate = (ev) => { if (ev.candidate) this.signal(id, { ice: ev.candidate.toJSON() }); };
    pc.ondatachannel = (ev) => this.wire(p, ev.channel);
    pc.onconnectionstatechange = () => { this.h.note('play', `${p.name}: ${pc.connectionState}`); if (pc.connectionState === 'failed') this.drop(id); };
    return p;
  }

  async call(id, name) {
    const p = this.peerFor(id, name);
    this.wire(p, p.pc.createDataChannel('s', { ordered: false, maxRetransmits: 0 }));
    this.wire(p, p.pc.createDataChannel('e', { ordered: true }));
    await p.pc.setLocalDescription(await p.pc.createOffer());
    this.signal(id, { sdp: p.pc.localDescription });
  }

  wire(p, ch) {
    p[ch.label] = ch;
    ch.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (ch.label === 's') {
        this.stats.got++; m.at = performance.now(); p.snaps.push(m); if (p.snaps.length > 30) p.snaps.shift(); p.last = m.at;
        // The host runs the room's enemies: its list is what this page shows.
        if (m.npc && p.id === 'host' && this.role === 'guest') this.h.mirror?.(m.npc);
      }
      else { this.stats.events++; this.h.onEvent?.(p, m); }
    };
  }

  drop(id) {
    const p = this.peers.get(id);
    if (!p) return;
    try { p.pc.close(); } catch { /* closed */ }
    for (const o of Object.values(p.objs)) o.removeFromParent();
    this.peers.delete(id);
  }

  // What happened, to everyone (reliable).
  send(ev) {
    const s = JSON.stringify(ev);
    for (const p of this.peers.values()) if (p.e?.readyState === 'open') p.e.send(s);
  }

  // To one friend only (reliable).
  sendTo(id, ev) {
    const p = this.peers.get(id);
    if (p?.e?.readyState === 'open') { p.e.send(JSON.stringify(ev)); return true; }
    return false;
  }

  // Where each friend's head is now (world), newest word: whom the host's enemies may go for.
  friendHeads() {
    const room = this.h.room();
    if (!room) return [];
    const out = [];
    for (const p of this.peers.values()) {
      const s = p.snaps.at(-1);
      if (s?.head && performance.now() - s.at < 3000 && !p.down) out.push({ id: p.id, p: room.localToWorld(new THREE.Vector3(...s.head.p)) });
    }
    return out;
  }

  // --- versus (mode pvp) ------------------------------------------------------------------------------------------
  // His round against each friend's body as this page draws it: a head (0.15 m) and a body from the feet up (0.28 m).
  // The nearest within `far`, or null. The friend's page has the last word (taken()).
  shotAtFriends(from, dir, far) {
    if (this.session?.mode !== 'pvp') return null;
    const ray = new THREE.Ray(from, dir.clone().normalize()), at = new THREE.Vector3(), seg = new THREE.Vector3();
    let best = null;
    for (const p of this.peers.values()) {
      const o = p.objs.owner;
      if (!o || p.down) continue;
      const hd = o.getObjectByName('head').getWorldPosition(new THREE.Vector3()), feet = o.getWorldPosition(new THREE.Vector3());
      const sc = o.getWorldScale(new THREE.Vector3()).x;
      const top = feet.clone().lerp(hd, 0.8);
      let d = null, head = false;
      if (ray.distanceSqToPoint(hd) <= (0.15 * sc) ** 2) { d = from.distanceTo(hd); head = true; }
      else if (ray.distanceSqToSegment(feet, top, seg, at) <= (0.28 * sc) ** 2) d = from.distanceTo(seg);
      if (d != null && d <= far && (!best || d < best.d)) best = { p, d, head, at: (head ? hd : seg).clone() };
    }
    return best;
  }

  // A friend says its round met this page's owner: true when he was near that point in the last 400 ms (his page's
  // own record, so a page cannot hit what it never saw there).
  taken(hit) {
    const room = this.h.room();
    if (!room || !Array.isArray(hit.at)) return false;
    const p = room.localToWorld(new THREE.Vector3(...hit.at)), t = performance.now();
    return (this.trail || []).some((x) => t - x.t <= 400 && x.p.distanceTo(p) <= 1.4);
  }

  // His own head, kept 1 s (world), for taken().
  keepTrail() {
    const me = this.h.me();
    if (!me) return;
    const t = performance.now();
    (this.trail ||= []).push({ t, p: me.head[0].clone() });
    while (this.trail.length && t - this.trail[0].t > 1000) this.trail.shift();
  }

  // --- every frame -----------------------------------------------------------------------------------------------
  step(dt) {
    if (!this.role) return;
    const room = this.h.room();
    if (!room) return;
    const now = performance.now();
    if (now - this.sendT >= 1000 / RATE) { this.sendT = now; this.sendState(room); }
    if (this.session?.mode === 'pvp') this.keepTrail();
    for (const p of this.peers.values()) this.draw(p, room, now);
  }

  local(room, p, q) {
    const inv = new THREE.Matrix4().copy(room.matrixWorld).invert();
    const m = new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1)).premultiply(inv);
    const lp = new THREE.Vector3(), lq = new THREE.Quaternion(), ls = new THREE.Vector3();
    m.decompose(lp, lq, ls);
    return { p: lp.toArray().map((v) => +v.toFixed(3)), q: lq.toArray().map((v) => +v.toFixed(4)) };
  }

  sendState(room) {
    room.updateMatrixWorld(true);
    const me = this.h.me(), ag = this.h.agent(), v = this.h.vehicle();
    const msg = { t: Math.round(performance.now() - this.t0) };
    if (me) { msg.head = this.local(room, me.head[0], me.head[1]); msg.feet = +(room.worldToLocal(me.head[0].clone().setY(me.feet)).y).toFixed(3); }
    if (ag) { msg.agent = this.local(room, ag.p, ag.q); msg.clip = ag.clip || ''; }
    if (v) { msg.veh = { ...this.local(room, v.p, v.q), size: v.size, name: v.name || '' }; }
    if (this.role === 'host' && this.h.npcState) msg.npc = this.h.npcState();
    const s = JSON.stringify(msg);
    for (const p of this.peers.values()) if (p.s?.readyState === 'open') { p.s.send(s); this.stats.sent++; }
  }

  // A friend's owner, agent and vehicle, drawn LAG behind their newest word, between the two that bracket it.
  draw(p, room, now) {
    if (p.snaps.length === 0) return;
    const at = now - LAG * 1000;
    let a = p.snaps[0], b = p.snaps[p.snaps.length - 1];
    for (let i = p.snaps.length - 1; i > 0; i--) if (p.snaps[i - 1].at <= at) { a = p.snaps[i - 1]; b = p.snaps[i]; break; }
    const k = b.at > a.at ? THREE.MathUtils.clamp((at - a.at) / (b.at - a.at), 0, 1) : 1;
    const put = (key, make, sa, sb, apply) => {
      if (!sb) { if (p.objs[key]) { p.objs[key].removeFromParent(); delete p.objs[key]; } return; }
      let o = p.objs[key];
      if (!o) { o = p.objs[key] = noRays(make()); }
      if (o.parent !== room) room.add(o);
      const pa = pose(sa || sb), pb = pose(sb);
      apply(o, lerpPose(pa, pb, k, { p: new THREE.Vector3(), q: new THREE.Quaternion() }));
    };
    put('owner', () => standIn(p.color, p.name), a.head, b.head, (o, x) => {
      // The body stands under the head, turned the way the head faces (level), the head itself as it is.
      const yaw = new THREE.Euler().setFromQuaternion(x.q, 'YXZ').y;
      o.position.set(x.p.x, b.feet ?? x.p.y - 1.6, x.p.z); o.rotation.set(0, yaw, 0);
      const hd = o.getObjectByName('head'); hd.position.set(0, Math.max(0.6, x.p.y - o.position.y), 0);
      hd.quaternion.copy(new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -yaw, 0))).multiply(x.q);
    });
    put('agent', () => standIn(new THREE.Color(p.color).multiplyScalar(0.6).getHex(), `${p.name}'s agent`), a.agent, b.agent, (o, x) => {
      o.position.copy(x.p); o.quaternion.copy(x.q);
      o.getObjectByName('head').position.set(0, 1.55, 0);
    });
    put('veh', () => boxStandIn(b.veh.size || [2, 1.8, 4.5], p.color), a.veh, b.veh, (o, x) => { o.position.copy(x.p); o.quaternion.copy(x.q); });
  }

  snapshot() {
    return {
      role: this.role, you: this.you, session: this.session, stats: { ...this.stats },
      peers: [...this.peers.values()].map((p) => ({
        id: p.id, name: p.name, state: p.pc.connectionState, s: p.s?.readyState || null, e: p.e?.readyState || null, snaps: p.snaps.length,
        last: p.snaps.at(-1) || null, drawn: Object.fromEntries(Object.entries(p.objs).map(([k, o]) => [k, o.position.toArray().map((v) => +v.toFixed(2))])),
      })),
    };
  }
}
