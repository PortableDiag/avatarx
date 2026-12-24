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
  //      vehicle() -> { p, q, size, name, mt?, hatches? } world or null, name(), note(kind, text), onEvent(from, ev),
  //      openMic() -> MediaStream, audio() -> { ctx, out } or null, ear() -> the listener's camera (Object3D),
  //      vehModel(name) -> Promise<Object3D> (this page's own copy of that vehicle) or null }
  constructor(h) {
    this.h = h; this.peers = new Map(); this.role = null; this.you = null; this.session = null; this.pollT = null; this.sendT = 0; this.t0 = performance.now();
    this.stats = { sent: 0, got: 0, events: 0, signals: 0 };
    // Voice (the plan's "voice runs over the same call"): two audio lines per friend, his mic and his agent's voice,
    // each sounding from where that one stands. Each agent hears only its own owner (its own page's mic): a friend's
    // words are played to him, never put to his agent.
    this.mic = null; this.agentTrack = null; this.muted = localStorage.getItem('avatarx.play.mute') === '1';
    this.fx = [];
  }

  get on() { return !!this.role; }

  // --- the game ------------------------------------------------------------------------------------------------
  async host(mode = 'coop') {
    const set = this.h.roomId();
    if (!set) throw new Error('go into a room first: the game is played in the room you are in');
    const r = await this.h.api('POST', '/api/play/host', { set, mode, name: this.h.name() });
    this.role = 'host'; this.you = 'host'; this.session = { session: r.session, set, mode, seed: r.seed, players: [] };
    this.openVoice();
    this.h.note('play', `hosting ${set} (${mode})`);
    this.poll(POLL_FAST);
    return r;
  }

  async join(code) {
    const r = await this.h.api('POST', '/api/play/join', { code, name: this.h.name() });
    this.role = 'guest'; this.you = r.you; this.session = r.session;
    await this.openVoice();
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
    this.session = null; this.you = null; window.__playGuestSeed = 0;
    for (const t of this.mic?.getTracks() || []) t.stop();
    this.mic = null;
  }

  // --- voice --------------------------------------------------------------------------------------------------------
  async openVoice() {
    if (this.mic || this.muted || !this.h.openMic) return;
    try { this.mic = await this.h.openMic(); this.h.note('play', 'friends hear you'); }
    catch (e) { this.h.note('play_failed', `no mic for friends: ${e.message}`); }
    for (const p of this.peers.values()) this.attach(p);
  }
  // His mic to friends, or not (the Games page's Friends hear me).
  async setMuted(on) {
    this.muted = !!on; localStorage.setItem('avatarx.play.mute', on ? '1' : '0');
    if (!on && this.role) await this.openVoice();
    for (const p of this.peers.values()) this.attach(p);
    return this.muted;
  }
  // His agent's voice now (its spoken line's track), to every friend's agent line.
  setAgentTrack(track) {
    if (this.agentTrack === track) return;
    this.agentTrack = track || null;
    for (const p of this.peers.values()) this.attach(p);
  }
  attach(p) {
    const ts = p.pc.getTransceivers().filter((t) => t.receiver.track?.kind === 'audio');
    const mic = this.muted ? null : this.mic?.getAudioTracks()[0] || null;
    ts[0]?.sender.replaceTrack(mic).catch(() => {});
    ts[1]?.sender.replaceTrack(this.agentTrack).catch(() => {});
  }
  // A friend's line heard from where they are: through a panner the page puts at their body each frame.
  hearLine(p, slot, stream) {
    const a = this.h.audio?.();
    if (!a) return;
    // A remote stream only flows into the audio graph while an element plays it (Chrome): a muted one.
    const el = new Audio(); el.muted = true; el.srcObject = stream; el.play().catch(() => {});
    const src = a.ctx.createMediaStreamSource(stream), pan = a.ctx.createPanner();
    Object.assign(pan, { panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 1.5, maxDistance: 80, rolloffFactor: 1 });
    src.connect(pan).connect(a.out);
    (p.lines ||= [])[slot]?.stop();
    p.lines[slot] = { el, src, pan, stop: () => { try { src.disconnect(); pan.disconnect(); el.srcObject = null; } catch { /* gone */ } } };
    this.h.note('play', `hearing ${p.name}${slot ? "'s agent" : ''}`);
  }
  // A point in the room (world) as the listener hears it: his camera's own frame (it faces -Z).
  earAt(world) {
    const ear = this.h.ear?.();
    return ear ? ear.worldToLocal(world.clone()) : world.clone();
  }
  // A sound at a point of the room: a panner there for one sound (a friend's shot, their blast). { out } or null.
  placeSound(world) {
    const a = this.h.audio?.();
    if (!a) return null;
    const pan = a.ctx.createPanner(), e = this.earAt(world);
    Object.assign(pan, { panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 2, maxDistance: 400, rolloffFactor: 1.1 });
    pan.positionX.value = e.x; pan.positionY.value = e.y; pan.positionZ.value = e.z;
    pan.connect(a.out);
    setTimeout(() => { try { pan.disconnect(); } catch { /* gone */ } }, 6000);
    return { out: pan, ctx: a.ctx, dist: e.length() };
  }

  // --- a friend's shots and blasts, drawn here ----------------------------------------------------------------------
  // A round's line from their muzzle (room frame) along its way: a streak for 60 ms, a flash at the muzzle.
  shotFx(at, dir, far = 120, color = 0xffd27a) {
    const room = this.h.room();
    if (!room) return;
    const from = room.localToWorld(new THREE.Vector3(...at)), d = new THREE.Vector3(...dir).transformDirection(room.matrixWorld).normalize();
    const len = Math.max(1, Math.min(far, 300));
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false });
    const line = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 1, 5, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.5), mat);
    line.scale.set(1, 1, len); line.position.copy(room.worldToLocal(from.clone()));
    const lq = room.getWorldQuaternion(new THREE.Quaternion()).invert();
    line.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), d).premultiply(lq);
    const flash = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), new THREE.MeshBasicMaterial({ color: 0xfff0b0, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
    flash.position.copy(line.position);
    for (const o of [line, flash]) { noRays(o); o.userData.mp = true; room.add(o); this.fx.push({ o, t: 0, life: o === line ? 0.06 : 0.05 }); }
    this.shotsSeen = (this.shotsSeen || 0) + 1;
    return from;
  }
  // A blast's ball of fire where it went off (room frame), r metres.
  boomFx(at, r = 3) {
    const room = this.h.room();
    if (!room) return;
    const ball = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffa040, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }));
    ball.position.set(...at); ball.userData.mp = true; noRays(ball); room.add(ball);
    this.fx.push({ o: ball, t: 0, life: 0.6, grow: Math.max(0.5, r) });
    this.boomsSeen = (this.boomsSeen || 0) + 1;
    return room.localToWorld(new THREE.Vector3(...at));
  }
  stepFx(dt) {
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i]; f.t += dt;
      const k = f.t / f.life;
      if (f.grow) f.o.scale.setScalar(f.grow * (0.3 + 0.7 * Math.min(1, k * 2)));
      f.o.material.opacity = Math.max(0, 1 - k) * 0.9;
      if (k >= 1) { f.o.removeFromParent(); f.o.geometry.dispose(); f.o.material.dispose(); this.fx.splice(i, 1); }
    }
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
        if (d.sdp.type === 'offer') { for (const t of p.pc.getTransceivers()) if (t.receiver.track?.kind === 'audio') t.direction = 'sendrecv'; this.attach(p); await p.pc.setLocalDescription(await p.pc.createAnswer()); this.signal(m.from, { sdp: p.pc.localDescription }); }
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
    // Their two audio lines, in the order the caller made them: 0 his mic, 1 his agent's voice.
    pc.ontrack = (ev) => {
      if (ev.track.kind !== 'audio') return;
      const slot = pc.getTransceivers().filter((t) => t.receiver.track?.kind === 'audio').indexOf(ev.transceiver);
      this.hearLine(p, Math.max(0, slot), ev.streams[0] || new MediaStream([ev.track]));
    };
    pc.onconnectionstatechange = () => { this.h.note('play', `${p.name}: ${pc.connectionState}`); if (pc.connectionState === 'failed') this.drop(id); };
    return p;
  }

  async call(id, name) {
    const p = this.peerFor(id, name);
    // Two audio lines both ways, made now so either end can put a voice on later with no new handshake.
    p.pc.addTransceiver('audio', { direction: 'sendrecv' }); p.pc.addTransceiver('audio', { direction: 'sendrecv' });
    this.attach(p);
    this.wire(p, p.pc.createDataChannel('s', { ordered: false, maxRetransmits: 0 }));
    this.wire(p, p.pc.createDataChannel('e', { ordered: true }));
    await p.pc.setLocalDescription(await p.pc.createOffer());
    this.signal(id, { sdp: p.pc.localDescription });
  }

  wire(p, ch) {
    p[ch.label] = ch;
    if (ch.label === 'e') { const go = () => this.h.opened?.(p); if (ch.readyState === 'open') go(); else ch.addEventListener('open', go); }
    ch.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (ch.label === 's') {
        this.stats.got++; if (!this.stamp(p, m, performance.now())) return;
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
    for (const l of p.lines || []) l?.stop();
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
    for (const p of this.peers.values()) { this.draw(p, room, now); this.placeLines(p); }
    this.stepFx(dt);
  }
  // Their voice from their head, their agent's from its.
  placeLines(p) {
    for (const [slot, key] of [[0, 'owner'], [1, 'agent']]) {
      const l = p.lines?.[slot], o = p.objs[key];
      if (!l || !o) continue;
      const hd = o.getObjectByName('head') || o;
      const e = this.earAt(hd.getWorldPosition(new THREE.Vector3()));
      l.pan.positionX.value = e.x; l.pan.positionY.value = e.y; l.pan.positionZ.value = e.z;
    }
  }

  local(room, p, q) {
    const inv = new THREE.Matrix4().copy(room.matrixWorld).invert();
    const m = new THREE.Matrix4().compose(p, q, new THREE.Vector3(1, 1, 1)).premultiply(inv);
    const lp = new THREE.Vector3(), lq = new THREE.Quaternion(), ls = new THREE.Vector3();
    m.decompose(lp, lq, ls);
    return { p: lp.toArray().map((v) => +v.toFixed(3)), q: lq.toArray().map((v) => +v.toFixed(4)) };
  }

  // A friend's word put on this page's clock by the time it was sent, not the time it came (the owner, 2026-12-23:
  // driving must be smooth with friends: stamped on arrival, each bit of the network's jitter was a jump, 0.6 m for
  // 30 ms at 20 m/s): its clock is ours plus the quickest word's delay of the last two seconds. The channel is
  // unordered, so a word older than the newest is dropped (a late one drawn after a newer threw him back). Its gap
  // (how often that page sends: a headset at 20 fps sends less often) and the jitter set how far behind he is drawn.
  stamp(p, m, now) {
    let last = p.snaps.at(-1);
    if (typeof m.t !== 'number') { m.at = now; } else {
      if (last?.t != null && m.t < last.t - 3000) { p.snaps.length = 0; p.offs = []; p.base = p.gap = p.jit = null; last = null; }   // its clock began again
      else if (last?.t != null && m.t <= last.t) return false;
      const off = now - m.t;
      (p.offs ||= []).push(off); if (p.offs.length > 40) p.offs.shift();
      const base = Math.min(...p.offs);
      if (p.base != null && base !== p.base) for (const x of p.snaps) if (x.t != null) x.at += base - p.base;
      p.base = base; m.at = m.t + base;
      if (last?.t != null) p.gap = p.gap ? p.gap * 0.9 + (m.t - last.t) * 0.1 : m.t - last.t;
      p.jit = p.jit != null ? p.jit * 0.9 + (off - base) * 0.1 : off - base;
    }
    p.snaps.push(m); if (p.snaps.length > 30) p.snaps.shift(); p.last = now;
    return true;
  }

  // How far behind a friend is drawn, in ms: a gap and a bit, and twice the jitter; 100 ms at the least, 400 at most.
  lagOf(p) { return Math.min(400, Math.max(LAG * 1000, (p.gap || 0) * 1.25 + (p.jit || 0) * 2)); }

  sendState(room) {
    room.updateMatrixWorld(true);
    const me = this.h.me(), ag = this.h.agent(), v = this.h.vehicle();
    const msg = { t: Math.round(performance.now() - this.t0) };
    if (me) { msg.head = this.local(room, me.head[0], me.head[1]); msg.feet = +(room.worldToLocal(me.head[0].clone().setY(me.feet)).y).toFixed(3); }
    if (ag) { msg.agent = this.local(room, ag.p, ag.q); msg.clip = ag.clip || ''; }
    if (v) { msg.veh = { ...this.local(room, v.p, v.q), size: v.size, name: v.name || '', ...(v.mt ? { mt: v.mt } : {}), ...(v.hatches ? { h: v.hatches } : {}) }; }
    if (this.role === 'host' && this.h.npcState) msg.npc = this.h.npcState();
    const s = JSON.stringify(msg);
    for (const p of this.peers.values()) if (p.s?.readyState === 'open') { p.s.send(s); this.stats.sent++; }
  }

  // A friend's owner, agent and vehicle, drawn LAG behind their newest word, between the two that bracket it.
  draw(p, room, now) {
    if (p.snaps.length === 0) return;
    const at = now - this.lagOf(p);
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
    // Their vehicle: this page's own copy of it when he has the same one (its model where theirs sits in it, its
    // hatches as theirs are), else a box its size.
    put('veh', () => this.vehicleFor(p, b.veh), a.veh, b.veh, (o, x) => {
      o.position.copy(x.p); o.quaternion.copy(x.q);
      if (o.userData.vehName !== b.veh.name) { o.removeFromParent(); delete p.objs.veh; return; }
      const m = o.userData.model;
      if (m) {
        if (b.veh.mt) { m.position.fromArray(b.veh.mt.p); m.quaternion.fromArray(b.veh.mt.q); m.scale.fromArray(b.veh.mt.s || [1, 1, 1]); }
        for (const [node, q] of b.veh.h || []) { const n = o.userData.nodes[node] ||= m.getObjectByName(node); if (n) n.quaternion.fromArray(q); }
      }
    });
  }

  vehicleFor(p, veh) {
    const g = boxStandIn(veh.size || [2, 1.8, 4.5], p.color);
    g.userData.vehName = veh.name; g.userData.nodes = {};
    const want = this.h.vehModel?.(veh.name);
    want?.then((m) => {
      if (!m || p.objs.veh !== g) return;
      for (const c of [...g.children]) g.remove(c);
      noRays(m); g.add(m); g.userData.model = m; g.userData.real = true;
    }).catch(() => {});
    return g;
  }

  snapshot() {
    return {
      role: this.role, you: this.you, session: this.session, stats: { ...this.stats }, muted: this.muted, mic: !!this.mic, agentVoice: !!this.agentTrack,
      shotsSeen: this.shotsSeen || 0, boomsSeen: this.boomsSeen || 0,
      peers: [...this.peers.values()].map((p) => ({
        id: p.id, name: p.name, state: p.pc.connectionState, s: p.s?.readyState || null, e: p.e?.readyState || null, snaps: p.snaps.length,
        last: p.snaps.at(-1) || null, drawn: Object.fromEntries(Object.entries(p.objs).map(([k, o]) => [k, o.position.toArray().map((v) => +v.toFixed(2))])),
        vehReal: !!p.objs.veh?.userData.real, lines: (p.lines || []).map((l) => !!l), flowing: p.pc.getTransceivers().filter((t) => t.receiver.track?.kind === 'audio').map((t) => !t.receiver.track.muted),
      })),
    };
  }
}
