// A 3D set (bnb-set/1): a room or a 360 scene the avatar stands in. It is moved so its mark lies where the
// avatar already stands, facing the way it faces: nothing else on the page has to know where it is.
// - the set's own lights light the body (a set without any keeps the page's);
// - the camera stays inside the set's limits, and walls it names step aside when the camera is behind them;
// - a soft patch of shadow keeps the feet on the floor.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const RAD = Math.PI / 180;

/** A yaw (any degrees) inside [a, b]; a > b wraps past 180. */
export function inRange(yaw, [a, b]) {
  const y = ((yaw + 180) % 360 + 360) % 360 - 180;
  return a <= b ? y >= a && y <= b : y >= a || y <= b;
}

/** What a set's loop says at t seconds (BnB #3910 6035): a UV shift, a brightness or a distance along its axis. */
export function loopAt(l, t) {
  if (l.type === 'frames') {
    const k = Math.floor(t * Math.min(12, l.fps)) % l.count;
    return [(k % l.cols) * l.du, Math.floor(k / l.cols) * l.dv];
  }
  const turn = 2 * Math.PI * (t / Math.max(0.5, l.period_s) + (l.phase || 0));  // never faster than twice a second
  if (l.type === 'swing') return Math.min(25, l.angle_deg) * RAD * Math.sin(2 * Math.PI * (t / Math.max(3, l.period_s) + (l.phase || 0)));
  return l.type === 'pulse' ? l.min + (l.max - l.min) * (0.5 - 0.5 * Math.cos(turn)) : l.amount_m * Math.sin(turn);
}

/** A mark more than 5 cm over the floor stands on what is there (a table top, BnB #3910 8153): how far up. */
export function raised(m, floor) { const up = (m.position?.[1] ?? floor) - floor; return up > 0.05 ? up : 0; }

/** The mark to stand on: main, or the first. */
export function mainMark(doc) { return doc.marks.find((m) => m.id === 'main') || doc.marks[0]; }

/** Where a light stands, in the set's own directions (+Z = front at facing 0, +X = the avatar's left there). */
export function lightFrom(doc, light) {
  if (doc.kind !== 'equirect') return new THREE.Vector3(...light.from);
  const yaw = (180 - (light.at_deg[0] - doc.front_deg)) * RAD, up = light.at_deg[1] * RAD;
  return new THREE.Vector3(Math.sin(yaw) * Math.cos(up), Math.sin(up), Math.cos(yaw) * Math.cos(up)).multiplyScalar(8);
}

/**
 * What a 360 picture lies on: the floor, flat out to ground_radius, then a half sphere of that same radius round
 * the mark; projected from the eye (BnB #3910 5943). The picture's column `front` (+ = to the right) is at -Z.
 */
export function panorama(eye, r, front, cols = 192) {
  // Rows from the zenith down: even in angle to the rim, then even in distance, so the floor is not smeared.
  const rim = Math.atan2(eye, r), rows = [];
  for (let i = 0; i <= 64; i++) rows.push(Math.PI / 2 - (Math.PI / 2 + rim) * i / 64);
  for (let i = 1; i <= 64; i++) rows.push(-Math.atan2(eye, r * (1 - i / 64)));
  const pos = [], uv = [], idx = [];
  for (const up of rows) {
    for (let c = 0; c <= cols; c++) {
      const a = (c / cols - 0.5) * 2 * Math.PI - front * RAD, dy = Math.sin(up), dx = Math.sin(a) * Math.cos(up), dz = -Math.cos(a) * Math.cos(up);
      const t = up < -rim - 1e-9 ? eye / -dy : -eye * dy + Math.sqrt(Math.max(0, eye * eye * dy * dy - eye * eye + r * r));
      pos.push(dx * t, Math.max(0, eye + dy * t), dz * t);
      uv.push(c / cols, 0.5 + up / Math.PI);
    }
  }
  const w = cols + 1;
  for (let y = 0; y < rows.length - 1; y++) {
    for (let c = 0; c < cols; c++) { const k = y * w + c; idx.push(k, k + w, k + 1, k + 1, k + w, k + w + 1); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/** The camera distance and opening that keep a framing made for `dist` inside the set's limits. */
export function fitDistance(dist, fov, [lo, hi]) {
  const d = Math.min(hi, Math.max(lo, dist));
  if (d === dist) return { dist: d, fov };
  return { dist: d, fov: Math.min(75, 2 * Math.atan(Math.tan(fov * RAD / 2) * dist / d) / RAD) };
}

function shadowPatch() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d'), r = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  r.addColorStop(0, 'rgba(0,0,0,0.5)'); r.addColorStop(0.45, 'rgba(0,0,0,0.26)'); r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  m.rotation.x = -Math.PI / 2;
  m.position.y = 0.004;
  m.renderOrder = 1;
  return m;
}

// --- live surfaces (BnB #3910 8200) ---------------------------------------------------------------------------
// A shader is a SaverX-style `mainImage(out vec4, in vec2)` in GLSL ES 3.00, drawn on a named node of the room, with
// iTime, iResolution (the node's picture size) and any uniforms the set gives; its `audio` names uniforms that carry
// the page's sound bands. One that does not compile here keeps the node's baked look, and is reported, never black.
function glslType(v) { return Array.isArray(v) ? `vec${v.length}` : 'float'; }
function declared(code, name) { return new RegExp(`\\buniform\\s+\\w+\\s+${name}\\b`).test(code); }
export function shaderBody(code, sh) {
  const want = { iTime: 'float', iResolution: 'vec3' };
  for (const [k, v] of Object.entries(sh.uniforms || {})) want[k] = glslType(v);
  for (const u of Object.values(sh.audio || {})) want[u] = 'float';
  const decls = Object.entries(want).filter(([k]) => !declared(code, k)).map(([k, t]) => `uniform ${t} ${k};`).join('\n');
  return `${decls}\nvarying vec2 vUv;\n${code}\n`;
}
let scratch = null;
/** Does it compile? In a scratch WebGL2 context, as the page will build it; '' when it does, else the log. */
export function shaderError(code, sh) {
  if (!/\bmainImage\s*\(/.test(code)) return 'no mainImage(out vec4, in vec2)';
  scratch ||= document.createElement('canvas').getContext('webgl2');
  if (!scratch) return 'this browser has no WebGL2';
  const body = shaderBody(code, sh).replace(/\bvarying\b/g, 'in');
  const src = `#version 300 es\nprecision highp float;\nprecision highp int;\n${body}out vec4 o_;\nvoid main() { vec4 c = vec4(0.0); mainImage(c, vUv * iResolution.xy); o_ = c; }\n`;
  const s = scratch.createShader(scratch.FRAGMENT_SHADER);
  scratch.shaderSource(s, src);
  scratch.compileShader(s);
  const ok = scratch.getShaderParameter(s, scratch.COMPILE_STATUS);
  const log = ok ? '' : (scratch.getShaderInfoLog(s) || 'it did not compile').trim().slice(0, 300);
  scratch.deleteShader(s);
  return log;
}
function shaderMaterial(code, sh, size) {
  const uniforms = { iTime: { value: 0 }, iResolution: { value: new THREE.Vector3(size[0], size[1], 1) } };
  for (const [k, v] of Object.entries(sh.uniforms || {})) uniforms[k] = { value: Array.isArray(v) ? new THREE[`Vector${v.length}`](...v) : v };
  for (const u of Object.values(sh.audio || {})) uniforms[u] = { value: 0 };
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: 'varying vec2 vUv;\nvoid main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `${shaderBody(code, sh)}void main() { vec4 c = vec4(0.0); mainImage(c, vUv * iResolution.xy); gl_FragColor = vec4(c.rgb, 1.0); }`,
    side: THREE.DoubleSide,
  });
}
/** How much a loop moves with the sound: 1 in silence, up to 1 + its gains with every band full. */
export function audioGain(audio, bands) {
  if (!audio || !bands) return 1;
  let g = 1;
  for (const [k, v] of Object.entries(audio)) g += (Number(v) || 0) * (bands[k] || 0);
  return g;
}

export class StageSet {
  constructor(scene, pageLights, maxTexture) {
    Object.assign(this, { scene, pageLights, maxTexture, doc: null, group: null, limits: null, shadow: null });
    this.usual = pageLights.map((l) => l.intensity);
  }

  /** Loads a set and puts it on the stage, unless another was asked for meanwhile; the one before it goes. */
  async load(doc, wanted = () => true) {
    const url = `/api/sets/${encodeURIComponent(doc.id)}/file?v=${doc.sha256.slice(0, 12)}`;
    const mark = mainMark(doc), group = new THREE.Group(), world = new THREE.Group(), hide = [], loops = [], shaders = [], shaderNotes = [];
    if (doc.kind === 'equirect') {
      const tex = await new THREE.TextureLoader().loadAsync(url);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;  // the ground is seen at a slant
      const sky = new THREE.Mesh(panorama(doc.eye_height_m, doc.ground_radius_m, doc.front_deg), new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, depthWrite: false }));
      sky.renderOrder = -10;
      sky.position.y = -0.005;
      sky.userData.sky = true;
      world.add(sky);
    } else {
      const { scene: room } = await new GLTFLoader().loadAsync(url);
      for (const h of doc.hide || []) {
        const nodes = [];
        // The loader rewrites a node's name (spaces, dots) and keeps the true one in userData.
        room.traverse((o) => { if (h.nodes.includes(o.userData?.name ?? o.name) || h.nodes.includes(o.name)) nodes.push(o); });
        hide.push({ nodes, when: h.when_camera_deg });
      }
      for (const l of doc.loops || []) {
        if (!['frames', 'pulse', 'sway', 'swing'].includes(l.type)) continue;
        room.traverse((o) => {
          if ((o.userData?.name ?? o.name) !== l.node && o.name !== l.node) return;
          const loop = { l, node: o, at: o.position.clone(), axis: l.axis && new THREE.Vector3(...l.axis).normalize(), maps: [], colors: [] };
          if (l.type === 'sway') loop.axis = new THREE.Vector3(...l.axis);
          if (l.type === 'swing') loop.pivot = o.parent.worldToLocal(new THREE.Vector3(...l.pivot));  // the room is not placed yet: world is the set's own
          if (l.type === 'frames' || l.type === 'pulse') {
            o.traverse((m) => {
              if (!m.isMesh) return;
              // Its own material (the room shares one), the picture itself still held once.
              if (!m.userData.own) { m.material = m.material.clone(); m.userData.own = true; if (m.material.map) m.material.map = m.material.map.clone(); }
              if (l.type === 'frames' && m.material.map) loop.maps.push([m.material.map, m.material.map.offset.clone()]);
              if (l.type === 'pulse') loop.colors.push([m.material.color, m.material.color.clone()]);
            });
          }
          loops.push(loop);
        });
      }
      // A beam of light is seen through and walked through, and drawn after everything solid.
      room.traverse((o) => {
        if (!(doc.beams || []).some((b) => b === (o.userData?.name ?? o.name) || b === o.name)) return;
        o.traverse((m) => { if (m.isMesh) { m.userData.beam = true; m.renderOrder = 5; m.material.depthWrite = false; } });
      });
      world.add(room);
      for (const [i, sh] of (doc.shaders || []).entries()) {
        if (!sh.stored) continue;
        const nodes = [];
        room.traverse((o) => { if ((o.userData?.name ?? o.name) === sh.node || o.name === sh.node) nodes.push(o); });
        if (!nodes.length) { shaderNotes.push({ node: sh.node, error: 'no such node' }); continue; }
        let code = '';
        try {
          const r = await fetch(`/api/sets/${encodeURIComponent(doc.id)}/shader/${i}?v=${sh.stored.slice(7, 19)}`);
          code = r.ok ? await r.text() : '';
        } catch { /* left baked */ }
        const error = code ? shaderError(code, sh) : 'not fetched';
        shaderNotes.push({ node: sh.node, error });
        if (error) continue;
        let size = [512, 512];
        nodes[0].traverse((m) => { const img = m.isMesh && m.material?.map?.image; if (img?.width && size[0] === 512) size = [img.width, img.height]; });
        const mat = shaderMaterial(code, sh, size);
        for (const n of nodes) n.traverse((m) => { if (m.isMesh) m.material = mat; });
        shaders.push({ sh, mat });
      }
    }
    const floor = doc.kind === 'equirect' ? 0 : doc.floor_y;
    const lights = (doc.lights || []).map((l) => {
      const o = l.type === 'ambient' ? new THREE.AmbientLight(l.color, l.intensity) : new THREE.DirectionalLight(l.color, l.intensity);
      if (l.type === 'directional') {
        o.target.position.set(mark.position[0], floor + 1, mark.position[2]);
        o.position.copy(lightFrom(doc, l)).add(new THREE.Vector3(mark.position[0], floor, mark.position[2]));
        world.add(o.target);
      }
      world.add(o);
      return o;
    });
    const raise = raised(mark, floor);
    world.position.set(-mark.position[0], -(floor + raise), -mark.position[2]);
    const turn = new THREE.Group();
    turn.rotation.y = -mark.facing_deg * RAD;
    turn.add(world);
    const shadow = shadowPatch();
    group.add(turn, shadow);
    const old = this.group;
    if (!wanted()) { this.drop(group); return false; }
    if (old) this.clear();
    Object.assign(this, { doc, group, hide, loops, shaders, shaderNotes, t: 0, mark, shadow, limits: doc.camera[mark.id], solid: null, world, turn, floor, raise });
    this.pageLights.forEach((l, i) => { l.intensity = lights.length ? 0 : this.usual[i]; });
    this.scene.add(group);
    return true;
  }

  /** Stand at another mark (a room prop's: the chair, the deck): the room moves so that mark is where the body is. */
  standAt(id) {
    const m = this.doc?.marks.find((x) => x.id === id) || (this.doc && mainMark(this.doc));
    if (!m || !this.world) return null;
    this.raise = raised(m, this.floor);
    this.world.position.set(-m.position[0], -(this.floor + this.raise), -m.position[2]);
    this.turn.rotation.y = -m.facing_deg * RAD;
    this.mark = m;
    this.limits = this.doc.camera[m.id] || this.doc.camera[mainMark(this.doc).id];
    return m;
  }

  /** Moves the room along the floor so the middle of a named node (a pole) is at `at` (a world point beside the body):
   * the body stays where it is and plays its clip as made. Undone by the next standAt. Returns the move, or null. */
  fitNode(name, at) {
    if (!this.world || !this.turn) return null;
    let node = null;
    this.world.traverse((o) => { if (!node && ((o.userData?.name ?? o.name) === name || o.name === name)) node = o; });
    if (!node) return null;
    this.group.updateMatrixWorld(true);
    const c = new THREE.Box3().setFromObject(node).getCenter(new THREE.Vector3());
    const want = this.turn.worldToLocal(at.clone()), got = this.turn.worldToLocal(c.clone());
    const dx = want.x - got.x, dz = want.z - got.z;
    if (Math.hypot(dx, dz) > 1) return null;  // a node that far off is not the one the mark means
    this.world.position.x += dx; this.world.position.z += dz;
    this.group.updateMatrixWorld(true);
    return { node: name, moved: +Math.hypot(dx, dz).toFixed(3) };
  }

  /** The room props a person can use here: marks with `uses` (BnB #3910 8095), each {mark, node, clip, prop, label}. */
  uses() {
    const main = this.doc && mainMark(this.doc);
    // A place to stand that is not the main mark (the board room's table top): offered too, with no clip of its own.
    const places = (this.doc?.marks || []).filter((m) => m !== main && !m.uses?.clip && (m.use || []).includes('stand')).map((m) => ({
      mark: m.id, node: '', clip: '', prop: '', seat: null,
      label: `stand on ${this.doc.labels?.[m.id]?.label || m.id.replace(/[-_]+/g, ' ')}`,
    }));
    const all = (this.doc?.marks || []).filter((m) => m.uses?.clip).map((m) => ({
      mark: m.id, node: m.uses.node || '', clip: m.uses.clip, prop: m.uses.prop || '', seat: typeof m.uses.seat_height_m === 'number' ? m.uses.seat_height_m : null,
      reach: typeof m.uses.reach_height_m === 'number' ? m.uses.reach_height_m : null,
      // A perch (a stool, a bunk's edge: BnB #3910 8166): the feet hang, so the thighs are not swung to the floor.
      perch: /perch/.test(m.uses.clip) || (m.use || []).includes('perch'),
      label: m.uses.label || this.doc.labels?.[m.uses.node]?.label || (m.use || []).find((v) => !['stand', 'talk', 'dance'].includes(v)) || m.id,
    }));
    // Two of a kind (the train's two window seats): numbered, so each button and each name is one place.
    const was = all.map((u) => u.label);
    all.forEach((u, i) => {
      const same = was.filter((l) => l === was[i]).length;
      if (same > 1) u.label = `${was[i]} ${was.slice(0, i + 1).filter((l) => l === was[i]).length}`;
    });
    return all.concat(places);
  }

  drop(group) {
    group.traverse((o) => {
      o.geometry?.dispose();
      for (const m of [].concat(o.material || [])) {
        for (const v of Object.values(m)) if (v?.isTexture) { v.dispose(); v.image?.close?.(); }
        m.dispose();
      }
    });
  }

  clear() {
    if (!this.group) return;
    this.scene.remove(this.group);
    this.drop(this.group);
    Object.assign(this, { doc: null, group: null, hide: [], loops: [], shaders: [], shaderNotes: [], limits: null, shadow: null });
    this.pageLights.forEach((l, i) => { l.intensity = this.usual[i]; });
  }

  /** Every frame: the walls the camera stands behind step aside, the shadow follows the hips. */
  update(camera, hips, height, inside = false, dt = 0) {
    if (!this.group) return;
    this.t += dt;
    for (const { sh, mat } of this.shaders || []) {
      mat.uniforms.iTime.value = this.t;
      for (const [band, u] of Object.entries(sh.audio || {})) mat.uniforms[u].value = this.bands?.[band] || 0;
    }
    if (!this.still) for (const x of this.loops) {
      const g = audioGain(x.l.audio, this.bands);
      const v = x.l.type === 'frames' ? loopAt(x.l, this.t) : loopAt(x.l, this.t) * g;
      if (x.l.type === 'frames') for (const [map, base] of x.maps) map.offset.set(base.x + v[0], base.y + v[1]);
      else if (x.l.type === 'pulse') for (const [color, base] of x.colors) color.copy(base).multiplyScalar(v);
      else if (x.l.type === 'swing') {
        // About its pivot; the node itself has no turn of its own.
        x.node.quaternion.setFromAxisAngle(x.axis, v);
        x.moved = x.at.clone().sub(x.pivot).applyQuaternion(x.node.quaternion).add(x.pivot);
        x.node.position.copy(x.moved);
      }
    }
    // After any turn of the same node: turn first, then move.
    if (!this.still) for (const x of this.loops) if (x.l.type === 'sway') {
      const turned = this.loops.find((y) => y.node === x.node && y.l.type === 'swing');
      x.node.position.copy(turned?.moved || x.at).addScaledVector(x.axis, loopAt(x.l, this.t) * audioGain(x.l.audio, this.bands));
    }
    // World positions: in VR the camera rides a rig.
    const at = camera.getWorldPosition(new THREE.Vector3());
    const yaw = Math.atan2(at.x, at.z) / RAD + this.mark.facing_deg;
    for (const h of this.hide) for (const n of h.nodes) n.visible = true;
    // Standing in the room every wall is there; what is hidden all round (the day's window, at night) stays hidden.
    for (const h of this.hide) if (inside ? h.when[1] - h.when[0] >= 360 : inRange(yaw, h.when)) for (const n of h.nodes) n.visible = false;
    if (this.shadow && hips) {
      const size = Math.max(0.3, height * 0.55);
      const up = Math.max(0, hips.y / Math.max(0.2, height) - 0.55);   // a jump: the patch thins
      const at = this.group.worldToLocal(hips.clone());  // in VR the set turns round the avatar
      this.shadow.position.x = at.x; this.shadow.position.z = at.z;
      this.shadow.scale.set(size, size, 1);
      this.shadow.material.opacity = Math.max(0.2, 1 - up * 2.5);
    }
  }

  /** The camera kept inside the set's limits (its arc, its distance and its height, around the mark). */
  clampControls(controls) {
    const [a, b] = this.limits.arc_deg;
    const all = b - a >= 359;
    controls.minAzimuthAngle = all ? -Infinity : a * RAD;
    controls.maxAzimuthAngle = all ? Infinity : b * RAD;
    controls.maxDistance = this.limits.distance_m[1];
    // The heights are over the room's floor; a raised mark's feet are `raise` over it.
    const r = this.raise || 0, hi = this.limits.height_m[1] - r, lo = Math.max(0.1 - r, this.limits.height_m[0] - r, -r + 0.1);
    const d = Math.max(0.01, controls.object.position.distanceTo(controls.target));
    const polar = (y) => Math.acos(Math.min(1, Math.max(-1, (y - controls.target.y) / d)));
    controls.minPolarAngle = Math.max(0.15, polar(hi));
    controls.maxPolarAngle = Math.max(controls.minPolarAngle + 0.01, Math.min(Math.PI * 0.62, polar(lo)));
  }

  /** In VR: how far a step from `at` (the head) along `step` may go, kept off the walls and inside the set. */
  walk(at, step) {
    if (!this.group || step.lengthSq() < 1e-10) return step;
    const out = step.clone();
    if (this.doc.kind === 'equirect') {
      // The picture is true from the mark; near the dome it stretches.
      const far = Math.max(1.8, this.doc.ground_radius_m * 0.6), to = at.clone().add(out);
      const d = Math.hypot(to.x, to.z);
      if (d > far && d > Math.hypot(at.x, at.z)) out.set(0, 0, 0);
      return out;
    }
    if (!this.solid) { this.solid = []; this.group.traverse((o) => { if (o.isMesh && o !== this.shadow && !o.userData.beam) this.solid.push(o); }); }
    const shown = this.solid.filter((o) => { for (let a = o; a; a = a.parent) if (!a.visible) return false; return true; });
    let hit = null;
    const free = (v) => {
      const len = v.length();
      if (len < 1e-6) return true;
      const dir = v.clone().normalize(), ray = new THREE.Raycaster(at.clone(), dir, 0, 2 * len + 0.3);
      // A body, not a point: the middle and each shoulder, so the end of a wall is not slipped past.
      const across = new THREE.Vector3(-dir.z, 0, dir.x);
      for (const side of [0, -0.2, 0.2]) for (const y of [1.35, 0.9]) {
        ray.ray.origin.copy(at).addScaledVector(across, side).setY(y);
        const h = ray.intersectObjects(shown, false)[0];
        if (h) { hit = h; return false; }
      }
      // And a floor to stand on there: never out through an open side.
      // (a little ahead: the head's place is a frame old).
      const down = new THREE.Raycaster(at.clone().add(v).addScaledVector(v.clone().normalize(), 0.25).setY(1), new THREE.Vector3(0, -1, 0), 0, 1.4);
      return down.intersectObjects(shown, false).length > 0;
    };
    if (free(out)) return out;
    // Along the wall, when straight on is barred: along its own face, so a room turned to face you slides the same
    // (sliding along the world's axes crept into a turned wall a little each step, and then through it).
    const slides = [];
    if (hit?.face) {
      const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).setY(0);
      if (n.lengthSq() > 1e-6) { n.normalize(); slides.push(out.clone().addScaledVector(n, -out.dot(n))); }
    }
    for (const slide of slides) if (slide.lengthSq() > 1e-10 && free(slide)) return slide;
    return out.set(0, 0, 0);
  }

  /** Where somebody coming in by VR stands: in front of the avatar, as near as the set's camera may be, never past it. */
  doorstep(usual = 1.5) {
    return this.limits ? Math.min(Math.max(usual, Math.min(this.limits.distance_m[0], 2)), this.limits.distance_m[1]) : usual;
  }
}
