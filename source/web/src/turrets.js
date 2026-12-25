// Turrets from the store (#3910 9611, 9785: item kind "turret", its components.turret as item.turret): put down on
// the floor in front of the owner, they aim and fire by the store's contract.
//  - nodes: yaw turns about its local +Y (positive: the muzzle from +Z toward +X), pitch about its local +X by
//    -elevation, within aim.yaw_limits_deg / pitch_limits_deg at their speeds; rounds leave each muzzles[] node along
//    its +Z in fire.muzzle_order (together, alternate, salvo); the recoil node kicks back recoil_m along -Z.
//  - control.auto: the nearest enemy inside range_m and fov_deg that its line_of_sight_node sees, fired at inside
//    fire_cone_deg after reaction_s, dropped past lose_range_m. Never the owner: it only shoots enemies.
//  - control.manned: the owner takes it. In the headset by the grips (grip_main, grip_off: the grip button near
//    one), the trigger fires, the gun follows the hands; on the screen (FPS) by E near it, the cross aims, a click
//    fires, E again lets go.
//  - ammo (capacity, reload_s) or heat (per_shot, cool_per_s, overheat_lockout_s); limits.max_deployed_per_owner.
// Hits score on the enemies as the owner's (npcs.shot, npcs.blast for an explosive round).
import * as THREE from 'three';

const D = THREE.MathUtils.degToRad;
const num = (x, d) => (x !== null && x !== '' && Number.isFinite(+x) ? +x : d);
const Z = new THREE.Vector3(0, 0, 1);
const clampA = (a, lim) => THREE.MathUtils.clamp(a, D(lim[0]), D(lim[1]));
const toward = (a, b, step) => (Math.abs(b - a) <= step ? b : a + Math.sign(b - a) * step);

export const isTurret = (p) => p?.item?.kind === 'turret';

export class Turrets {
  // h: { scene, load(p) -> Promise<Object3D>, fx (launch, flash, cast), npcs, sound(prop, actions), buzz(i, s, ms),
  //      handAt(i) -> Vector3 | null, ownerAt() -> Vector3 (his head), note(kind, text), foeRound(u, from, dir, far, w):
  //      an enemy gunner's round (man.kind 'foe': man.aim() its aim point, man.fire a non-empty Set while it fires) }
  constructor(h) {
    this.h = h;
    this.list = [];
    this.count = { placed: 0, shots: 0, packed: 0 };
    this.v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  }

  spec(p) { return p?.item?.turret || {}; }

  // Put one down at `at` (world, on the floor) facing `yaw` (radians about +Y; 0 faces +Z).
  async place(p, at, yaw) {
    const t = this.spec(p);
    const root = await this.h.load(p);
    const max = Math.max(1, Math.round(num(t.limits?.max_deployed_per_owner, 1)));
    const same = this.list.filter((x) => x.p.name === p.name && !x.mounted);
    while (same.length >= max) this.remove(same.shift());
    root.position.copy(at); root.rotation.set(0, yaw, 0);
    root.userData.turret = true;
    this.h.scene.add(root);
    root.updateMatrixWorld(true);
    return this.make(p, root, t);
  }

  // A vehicle's own gun (its store mount: turret and weapon as a turret item's), on the node of the vehicle's model it
  // turns on: no deploying, it goes with the vehicle and is taken away with it. p: { name, item: { turret, weapon } }.
  attach(p, root) {
    const u = this.make(p, root, this.spec(p), true);
    u.ready = 0; u.mounted = true; root.scale.setScalar(1);
    return u;
  }

  make(p, root, t, mounted = false) {
    const nd = t.nodes || {}, by = (n) => (n ? root.getObjectByName(n) : null);
    const muzzles = (nd.muzzles || []).map(by).filter(Boolean);
    if (!muzzles.length) { const m = by('muzzle_0') || by('muzzle'); if (m) muzzles.push(m); }
    const yawN = by(nd.yaw), pitchN = by(nd.pitch), recoil = by(nd.recoil);
    const man = t.control?.manned || null;
    const u = {
      p, root, t, w: p.item.weapon || {}, yawN, pitchN, recoil, spin: by(nd.spin), muzzles,
      yawQ: yawN?.quaternion.clone(), pitchQ: pitchN?.quaternion.clone(), recoilAt: recoil?.position.clone(),
      grips: man ? [by(man.grip_main), by(man.grip_off)].filter(Boolean) : [], eye: man ? by(man.eye_node) : null,
      los: by(t.control?.auto?.line_of_sight_node) || pitchN || root,
      yaw: 0, elev: D(num(t.aim?.rest_pitch_deg, 0)), rounds: Math.round(num(t.ammo?.capacity, 100)), heat: 0, lock: 0, reload: 0,
      ready: Math.max(0.3, Math.min(2, num(t.deploy?.deploy_s, 1))), wait: 0, mi: 0, salvo: 0, kick: 0, spun: 0,
      target: null, seenT: 0, man: null, fire: false, scan: Math.random() * 6, shots: 0,
    };
    // Where the grips sit at rest, and the pivot (root space): the hands move the gun by how they move from there.
    const local = (o) => root.worldToLocal(o.getWorldPosition(new THREE.Vector3()));
    u.pivot = pitchN ? local(pitchN) : new THREE.Vector3(0, num(t.deploy?.height_m, 1), 0);
    u.grip0 = u.grips.length ? u.grips.map(local).reduce((a, b) => a.add(b), new THREE.Vector3()).multiplyScalar(1 / u.grips.length) : null;
    this.list.push(u);
    if (mounted) { this.h.note?.('turret', `${p.name}: its own gun (${t.control?.manned ? 'manned' : 'auto'})`); return u; }
    root.scale.setScalar(0.01);
    this.count.placed++;
    this.h.sound?.(p.name, ['deploy', 'charge']);
    this.h.note?.('turret', `placed ${p.name}${man ? ' (manned)' : ''}${t.control?.auto ? ' (auto)' : ''}`);
    return u;
  }

  remove(u) {
    if (!u) return;
    if (u.man) this.leave(u);
    if (!u.mounted) u.root.parent?.remove(u.root);
    this.list = this.list.filter((x) => x !== u);
  }

  clear() { for (const u of [...this.list]) if (!u.mounted) this.remove(u); }

  // The nearest of his turrets within `r` m of a point (world).
  near(at, r = 1.8) {
    let best = null, bd = r;
    for (const u of this.list) { if (u.mounted) continue; const d = u.root.getWorldPosition(this.v[0]).setY(at.y).distanceTo(at); if (d < bd) { bd = d; best = u; } }
    return best;
  }

  // Take it up again: gone from the floor.
  pack(u) { if (!u) return false; this.h.sound?.(u.p.name, ['pack']); this.remove(u); this.count.packed++; return true; }

  // --- manned
  // The grip button near one of its grips (the headset): that hand takes it. True when it did.
  grab(i, at) {
    for (const u of this.list) {
      if (!u.grips.length || u.ready > 0) continue;
      for (const g of u.grips) {
        if (g.getWorldPosition(this.v[0]).distanceTo(at) > 0.2) continue;
        u.man ||= { kind: 'vr', hands: new Set(), fire: new Set() };
        if (u.man.kind !== 'vr') return false;
        u.man.hands.add(i);
        this.h.buzz?.(i, 0.4, 40);
        return true;
      }
    }
    return false;
  }

  release(i) {
    for (const u of this.list) {
      if (u.man?.kind !== 'vr' || !u.man.hands.has(i)) continue;
      u.man.hands.delete(i); u.man.fire.delete(i);
      if (!u.man.hands.size) this.leave(u);
      return true;
    }
    return false;
  }

  // The trigger of a hand on a turret's grips: it fires while held. True when the hand is on one.
  trigger(i, on) {
    for (const u of this.list) {
      if (u.man?.kind !== 'vr' || !u.man.hands.has(i)) continue;
      if (on) u.man.fire.add(i); else u.man.fire.delete(i);
      return true;
    }
    return false;
  }

  // On the screen: take the one near him (E), his look aims it (`aim()` gives the point the cross is on).
  manFps(u, aim) {
    if (!u?.grips.length && !u?.t.control?.manned) return false;
    if (u.ready > 0) return false;
    u.man = { kind: 'fps', aim, fire: new Set() };
    this.h.note?.('turret', `manned ${u.p.name}`);
    return true;
  }

  leave(u) { if (u) { u.man = null; u.fire = false; } }

  manned() { return this.list.find((u) => u.man) || null; }

  fpsFire(on) { const u = this.list.find((x) => x.man?.kind === 'fps'); if (!u) return false; if (on) u.man.fire.add(0); else u.man.fire.delete(0); return true; }

  // --- each frame
  update(dt) {
    for (const u of this.list) this.step(u, dt);
  }

  step(u, dt) {
    const t = u.t, aim = t.aim || {};
    if (u.ready > 0) { u.ready -= dt; u.root.scale.setScalar(THREE.MathUtils.clamp(1 - Math.max(0, u.ready) / 0.8, 0.01, 1)); if (u.ready > 0) return; u.root.scale.setScalar(1); }
    if (u.reload > 0) { u.reload -= dt; if (u.reload <= 0) u.rounds = Math.round(num(t.ammo?.capacity, 100)); }
    if (t.heat) { u.heat = Math.max(0, u.heat - num(t.heat.cool_per_s, 0.2) * dt); if (u.lock > 0) u.lock -= dt; }
    let want = null, fire = false, cone = 2;
    const pivotW = u.root.localToWorld(u.pivot.clone());
    // Walked away from it on the screen: off it.
    if (u.man?.kind === 'fps' && !u.mounted) { const o = this.h.ownerAt?.(); if (o && u.root.getWorldPosition(this.v[0]).setY(o.y).distanceTo(o) > 2.6) this.leave(u); }
    // The agent on it (a vehicle's gun it mans, #crew): it finds its own targets, as an auto turret does, with the
    // gun's own reach.
    const agentAuto = u.man?.kind === 'agent' ? (t.control?.auto || { range_m: num(u.w.range_m, 150), reaction_s: 0.5, fire_cone_deg: 4 }) : null;
    if (u.man && !agentAuto) {
      if (u.man.kind === 'vr') {
        const hs = [...u.man.hands].map((i) => this.h.handAt?.(i)).filter(Boolean);
        if (hs.length && u.grip0) {
          const hm = u.root.worldToLocal(hs.reduce((a, b) => a.add(b), new THREE.Vector3()).multiplyScalar(1 / hs.length));
          const d = u.pivot.clone().sub(hm), d0 = u.pivot.clone().sub(u.grip0);
          want = { yaw: Math.atan2(d.x, d.z) - Math.atan2(d0.x, d0.z), elev: Math.atan2(d.y, Math.hypot(d.x, d.z)) - Math.atan2(d0.y, Math.hypot(d0.x, d0.z)) };
        }
      } else {
        const p = u.man.aim?.();
        u.aimP = p || null;
        if (p) want = this.anglesTo(u, p);
      }
      fire = u.man.fire.size > 0;
      cone = 180;
    } else if (agentAuto || t.control?.auto) {
      const a = agentAuto || t.control.auto;
      if (u.target && (u.target.dead || this.dist(u, u.target) > num(a.lose_range_m, num(a.range_m, 50) * 1.2) || !this.sees(u, u.target))) u.target = null;
      if (!u.target) { u.target = this.pick(u, a); u.seenT = 0; }
      if (u.target) { u.seenT += dt; want = this.anglesTo(u, this.chest(u.target)); fire = u.seenT >= num(a.reaction_s, 0.3); cone = num(a.fire_cone_deg, 3); }
      // The agent on a vehicle's gun: bursts of a second and a half, its aim wandering as a gun on a moving bed does
      // (#4784, enemies in vehicles: from a dead-steady aim it wrecked theirs in ten seconds, no fight at all).
      if (agentAuto && u.mounted && want) {
        u.burstT = ((u.burstT || 0) + dt) % 2.6; if (u.burstT > 1.5) fire = false;
        u.jit ||= { y: 0, e: 0 }; u.jit.y += ((Math.random() - 0.5) * 0.06 - u.jit.y) * 0.12; u.jit.e += ((Math.random() - 0.5) * 0.03 - u.jit.e) * 0.12;
        want = { yaw: want.yaw + u.jit.y, elev: want.elev + u.jit.e }; cone = Math.max(cone, 6);
      }
    }
    // Nothing to shoot: an auto one sweeps; a manned one stays where it was left.
    if (!want) { u.scan += dt; want = u.man || !t.control?.auto ? { yaw: u.yaw, elev: u.elev } : { yaw: Math.sin(u.scan * 0.5) * Math.min(D(40), D(Math.max(...(aim.yaw_limits_deg || [-40, 40]).map(Math.abs)))), elev: D(num(aim.rest_pitch_deg, 0)) }; }
    const yl = aim.yaw_limits_deg || [-180, 180], pl = aim.pitch_limits_deg || [-10, 30];
    const full = yl[1] - yl[0] >= 359;
    let wy = want.yaw;
    if (full) { while (wy - u.yaw > Math.PI) wy -= 2 * Math.PI; while (wy - u.yaw < -Math.PI) wy += 2 * Math.PI; } else wy = clampA(wy, yl);
    // Manned, the gun goes where the hands put it (a man swings it faster than its motor); auto, at its speeds.
    const byHand = u.man && !agentAuto, ys = byHand ? 6 : D(num(aim.yaw_speed_dps, 90)), ps = byHand ? 6 : D(num(aim.pitch_speed_dps, 60));
    u.yaw = toward(u.yaw, wy, ys * dt);
    u.elev = toward(u.elev, clampA(want.elev, pl), ps * dt);
    this.pose(u, dt);
    const err = Math.max(Math.abs(wy - u.yaw), Math.abs(clampA(want.elev, pl) - u.elev));
    // The spin of a gun that spins up (fire.spin): it fires at full speed only, when it says so.
    const sp = t.fire?.spin;
    if (sp) { u.spun = THREE.MathUtils.clamp(u.spun + (fire ? dt / num(sp.up_s, 0.5) : -dt / num(sp.down_s, 1)), 0, 1); if (u.spin) u.spin.rotateZ(u.spun * num(sp.revolutions_per_second, 10) * 2 * Math.PI * dt); if (sp.fire_only_at_full_speed && u.spun < 1) fire = false; }
    u.fire = fire;
    u.wait -= dt;
    if (fire && err <= D(cone) && u.wait <= 0) this.shoot(u, pivotW);
  }

  pose(u, dt) {
    if (u.yawN) u.yawN.quaternion.copy(u.yawQ).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), u.yaw));
    if (u.pitchN) u.pitchN.quaternion.copy(u.pitchQ).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -u.elev));
    if (u.recoil) {
      u.kick = Math.max(0, u.kick - dt / Math.max(0.01, num(u.t.fire?.recoil_s, 0.08)));
      u.recoil.position.copy(u.recoilAt).addScaledVector(Z, -num(u.t.fire?.recoil_m, 0.01) * u.kick);
    }
    u.root.updateMatrixWorld(true);
  }

  // The yaw and elevation that point the gun at a world point, from its pivot, in its own frame.
  anglesTo(u, p) {
    const d = u.root.worldToLocal(p.clone()).sub(u.pivot);
    return { yaw: Math.atan2(d.x, d.z), elev: Math.atan2(d.y, Math.hypot(d.x, d.z)) };
  }

  dist(u, n) { return n.holder.getWorldPosition(this.v[1]).distanceTo(u.root.getWorldPosition(this.v[2])); }

  chest(n) {
    const b = n.hit.find((x) => x.mult === 1) || n.hit[0];
    const p = b.o.getWorldPosition(new THREE.Vector3());
    if (b.up) p.y += b.up * n.holder.getWorldScale(this.v[1]).y;
    return p;
  }

  // Its line of sight to an enemy: the first thing a ray from its sight node meets is that enemy (or nothing).
  // Its line to that one, looked again at most every quarter second (#4784 993: every turret cast to its target
  // every frame, and to every enemy in range while it had none: turrets 11.6 ms a frame with two up in Inner City).
  sees(u, n) {
    u.losSeen ||= new Map();
    const now = performance.now(), was = u.losSeen.get(n);
    if (was && now - was.t < 250) return was.v;
    const from = u.los.getWorldPosition(new THREE.Vector3()), to = this.chest(n), dir = to.clone().sub(from), far = dir.length();
    const hit = this.h.fx.cast(from, dir.normalize(), far, u.root);
    let v = !hit || hit.distance > far - 0.6;
    if (!v) for (let o = hit.object; o; o = o.parent) if (o === n.holder) { v = true; break; }
    if (u.losSeen.size > 64) u.losSeen.clear();
    u.losSeen.set(n, { t: now, v });
    return v;
  }

  pick(u, a) {
    const fwd = new THREE.Vector3(0, 0, 1).transformDirection(u.root.matrixWorld).setY(0).normalize();
    const at = u.root.getWorldPosition(new THREE.Vector3());
    let best = null, bd = num(a.range_m, 50);
    for (const n of this.h.npcs.live) {
      if (n.dead) continue;
      const p = n.holder.getWorldPosition(this.v[1]), d = p.distanceTo(at);
      if (d > bd) continue;
      const flat = p.clone().sub(at).setY(0).normalize();
      if (num(a.fov_deg, 360) < 360 && flat.angleTo(fwd) > D(num(a.fov_deg, 360) / 2)) continue;
      if (!this.sees(u, n)) continue;
      best = n; bd = d;
    }
    return best;
  }

  // One shot: its muzzles by its order, a round each (the hit at once; the round drawn on its way), the flash,
  // the kick, the sound; then the ammo or the heat.
  shoot(u, pivotW) {
    const t = u.t, w = u.w, f = t.fire || {};
    if (t.ammo && (u.reload > 0 || u.rounds <= 0)) { if (u.reload <= 0) this.startReload(u); return; }
    if (t.heat && u.lock > 0) return;
    const order = f.muzzle_order || 'together';
    const ms = order === 'together' ? u.muzzles : [u.muzzles[u.mi++ % Math.max(1, u.muzzles.length)]].filter(Boolean);
    const rate = Math.max(0.1, num(w.rate, 4));
    for (const m of ms.length ? ms : [u.pitchN || u.root]) this.round(u, m, pivotW);
    u.kick = 1;
    u.shots++; this.count.shots++;
    if (u.man?.kind === 'vr') for (const i of u.man.hands) this.h.buzz?.(i, 0.6, 30);
    this.h.sound?.(u.p.name, ['fire'], u.root);
    if (order === 'salvo' && f.salvo) {
      u.salvo++;
      u.wait = u.salvo < num(f.salvo.rounds, 2) ? num(f.salvo.interval_s, 0.2) : (u.salvo = 0, 1 / rate);
    } else u.wait = 1 / rate;
    if (t.ammo) { u.rounds--; if (u.rounds <= 0) this.startReload(u); }
    if (t.heat) { u.heat += num(t.heat.per_shot, 0.05); if (u.heat >= 1) { u.lock = num(t.heat.overheat_lockout_s, 3); u.heat = 1; this.h.sound?.(u.p.name, ['overheat'], u.root); } }
  }

  startReload(u) { u.reload = num(u.t.ammo?.reload_s, 4); this.h.sound?.(u.p.name, ['reload'], u.root); }

  round(u, m, pivotW) {
    const w = u.w, at = m.getWorldPosition(new THREE.Vector3()), dir = Z.clone().transformDirection(m.matrixWorld).normalize();
    const range = num(w.range_m, num(u.t.control?.auto?.range_m, 200));
    const key = [u.p.name, u.p.item.def, 'turret'].filter(Boolean).join(' ').toLowerCase();
    const scale = THREE.MathUtils.clamp(num(w.damage?.base, 25) / 25, 0.5, 6);
    const rad = num(w.explosive?.blast_radius_m, 0);
    const col = w.tracer?.color_rgba ? new THREE.Color(...w.tracer.color_rgba.slice(0, 3)) : new THREE.Color(w.damage?.type === 'energy' ? 0x7fe7ff : 0xffd08a);
    this.h.fx.flash(at, 0.12, col.getHex());
    // From the pivot behind the barrel: an enemy at the muzzle is still met.
    const back = Math.min(2, Math.max(0, at.clone().sub(pivotW).dot(dir)) + 0.1), from = at.clone().addScaledVector(dir, -back);
    // A rocket (the missile turret): the store's rocket, its motor and trail, its blast (weaponfx, as a launcher's).
    if (w.projectile?.kind === 'rocket' && this.h.rocket) { this.h.rocket(u, at, dir, key); return; }
    if (rad > 0) {
      this.h.fx.launch(u.root, at, dir, { speed: Math.min(num(w.projectile?.speed_mps, 120), 200), life: range / 120, gravity: 0, look: { color: col.getHex(), kind: w.damage?.type === 'energy' ? 'plasma' : 'tracer', size: THREE.MathUtils.clamp(Math.sqrt(scale), 0.8, 2) }, onHit: (hit) => { if (this.h.boom) this.h.boom(u, hit.point, rad); else this.h.fx.flash(hit.point, rad * 0.3, 0xff7a2a); if (u.man?.kind === 'foe') this.h.foeBlast?.(u, hit.point, rad, w); else this.h.npcs.blast(hit.point, rad, key, w.explosive?.falloff); } });
      // An enemy gunner's shell (the Hind's cannon): its blast is on him, not on its own side (it went at no one).
      if (u.man?.kind === 'foe' && u.foe) u.foe.shots = (u.foe.shots || 0) + 1;
      return;
    }
    const hit = this.h.fx.cast(at, dir, range, u.root);
    let far = range;
    if (hit) { let isNpc = false; for (let o = hit.object; o; o = o.parent) if (o.userData?.npc) { isNpc = true; break; } if (!isNpc) far = hit.distance; }
    this.h.fx.launch(u.root, at, dir, { speed: 300, life: Math.min(1.5, far / 300), gravity: 0, look: { color: col.getHex(), kind: w.damage?.type === 'energy' ? 'plasma' : 'tracer', size: THREE.MathUtils.clamp(Math.sqrt(scale), 0.8, 2) } });
    // An enemy on it (an enemy vehicle's gunner): its rounds go at him, his vehicle and the agent (h.foeRound), never
    // at the enemies.
    if (u.man?.kind === 'foe') { this.h.foeRound?.(u, from, dir, far + back, w); return; }
    // A vehicle in the way (an enemy crew's) takes the round where it strikes.
    far = (this.h.strike?.(u, from, dir, far + back, w) ?? far + back) - back;
    if (this.h.npcs.live.some((n) => !n.dead)) this.h.npcs.shot(from, dir, far + back, key, scale, w.damage?.falloff || null);
  }

  // Tests and the page's state: each one's place, aim, rounds and who has it.
  snapshot() {
    return this.list.map((u) => ({ prop: u.p.name, at: u.root.position.toArray().map((v) => +v.toFixed(2)), yaw: +THREE.MathUtils.radToDeg(u.yaw).toFixed(1), elev: +THREE.MathUtils.radToDeg(u.elev).toFixed(1),
      rounds: u.rounds, reload: +Math.max(0, u.reload).toFixed(2), heat: +u.heat.toFixed(2), man: u.man?.kind || null, target: u.target?.def?.id || null, shots: u.shots, ready: u.ready <= 0, fire: u.fire, ...(u.aimP ? { aim: u.aimP.toArray().map((v) => +v.toFixed(2)) } : {}) }));
  }
}
