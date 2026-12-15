// Toys for your hands in VR, made here (no files): a flashlight, a marker that draws in the air, an instant camera
// whose photos come out as prints, a plush bear, a toy pistol and a laser pointer (fx.js fires and draws for both). Each is { obj, label, use?(on), update?(dt, ctx), bounce? }.
// The trigger uses the one in that hand. Store props come to hand too (hands.js); this is what the page adds.
import * as THREE from 'three';
import { torch } from './torch.js';

const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...extra });

export const TOYS = [
  { id: 'flashlight', label: 'Flashlight' },
  { id: 'marker', label: 'Marker' },
  { id: 'camera', label: 'Camera' },
  { id: 'bear', label: 'Plush bear' },
  { id: 'pistol', label: 'Toy pistol' },
  { id: 'laser', label: 'Laser pointer' },
];

export function makeToy(id, ctx) {
  if (id === 'flashlight') return flashlight();
  if (id === 'marker') return marker(ctx);
  if (id === 'camera') return camera(ctx);
  if (id === 'bear') return bear();
  if (id === 'pistol') return pistol(ctx);
  if (id === 'laser') return laser(ctx);
  return null;
}

// Pointing along -Z, as a controller does: the light shines where the hand points.
function flashlight() {
  const obj = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.016, 0.16, 16), mat(0x222831, { metalness: 0.6 }));
  body.rotation.x = Math.PI / 2;
  const head = new THREE.Mesh(new THREE.CylinderGeometry(0.027, 0.019, 0.04, 16), mat(0x30363f, { metalness: 0.7 }));
  head.rotation.x = Math.PI / 2; head.position.z = -0.095;
  const lens = new THREE.Mesh(new THREE.CircleGeometry(0.024, 16), new THREE.MeshBasicMaterial({ color: 0xfff6d8 }));
  lens.position.z = -0.116; lens.rotation.y = Math.PI;
  const light = new THREE.SpotLight(0xfff1d0, 12, 14, 0.38, 0.45, 1.6);
  light.position.z = -0.12;
  const target = new THREE.Object3D(); target.position.z = -2;
  light.target = target;
  obj.add(body, head, lens, light, target);
  let on = true;
  // The beam on the room's own (unlit) surfaces, from where the lens is each time it is drawn (torch.js).
  const at = new THREE.Vector3(), aim = new THREE.Vector3();
  lens.onBeforeRender = () => {
    light.getWorldPosition(at); target.getWorldPosition(aim);
    torch.pos.value.copy(at); torch.dir.value.copy(aim.sub(at).normalize()); torch.cos.value = Math.cos(light.angle);
    torch.lit = on; torch.seen = performance.now();
  };
  return { obj, label: 'flashlight', use(press) { if (!press) return; on = !on; light.visible = on; torch.lit = on; lens.material.color.set(on ? 0xfff6d8 : 0x333333); } };
}

// Hold the trigger to draw: dots every 4 mm from the tip, a new colour each stroke. ctx.ink(): where strokes go.
function marker(ctx) {
  const obj = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.13, 12), mat(0xf5f5f5));
  body.rotation.x = Math.PI / 2;
  const tip = new THREE.Mesh(new THREE.ConeGeometry(0.008, 0.02, 12), mat(0xff3b6b));
  tip.rotation.x = -Math.PI / 2; tip.position.z = -0.075;
  obj.add(body, tip);
  const COLORS = [0xff3b6b, 0x22d3ee, 0xfacc15, 0x4ade80, 0xa78bfa, 0xfb923c];
  let stroke = null, n = 0, last = null, c = 0;
  const at = new THREE.Vector3();
  return {
    obj, label: 'marker',
    use(press) {
      if (press) {
        const color = COLORS[c++ % COLORS.length];
        tip.material.color.set(color);
        stroke = new THREE.InstancedMesh(new THREE.SphereGeometry(0.005, 6, 6), new THREE.MeshBasicMaterial({ color }), 4000);
        stroke.count = 0; stroke.frustumCulled = false; stroke.userData.ink = true;
        ctx.ink().add(stroke); n = 0; last = null;
      } else stroke = null;
    },
    update() {
      if (!stroke) return;
      tip.getWorldPosition(at);
      const local = stroke.parent.worldToLocal(at.clone());
      if (last && local.distanceTo(last) < 0.004) return;
      // Fill the gap from the last dot, so a fast stroke stays a line.
      const steps = last ? Math.min(40, Math.ceil(local.distanceTo(last) / 0.004)) : 1;
      for (let k = 1; k <= steps && n < 4000; k++) {
        const p = last ? last.clone().lerp(local, k / steps) : local;
        stroke.setMatrixAt(n++, new THREE.Matrix4().makeTranslation(p.x, p.y, p.z));
      }
      stroke.count = n; stroke.instanceMatrix.needsUpdate = true;
      last = local;
    },
  };
}

// A quick trigger press takes a photo of what the lens sees: kept (Captures) and out of the top as a print you can
// take and throw. Held, it records a video while held (a red light on it), kept when let go (#4784 169).
function camera(ctx) {
  const obj = new THREE.Group();
  obj.add(new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.085, 0.06), mat(0xe9e4da)));
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.025, 20), mat(0x15171c, { metalness: 0.5 }));
  lens.rotation.x = Math.PI / 2; lens.position.z = -0.04;
  const flash = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.015, 0.005), new THREE.MeshBasicMaterial({ color: 0xbfbfbf }));
  flash.position.set(0.035, 0.03, -0.031);
  obj.add(lens, flash);
  const eye = new THREE.PerspectiveCamera(55, 4 / 3, 0.05, 80);
  eye.position.z = -0.06; eye.rotation.y = 0; obj.add(eye);
  const red = new THREE.Mesh(new THREE.SphereGeometry(0.006, 8, 6), new THREE.MeshBasicMaterial({ color: 0x441111 }));
  red.position.set(-0.045, 0.034, -0.031); obj.add(red);
  let hold = null, recording = false;
  const photo = () => {
    flash.material.color.set(0xffffff); setTimeout(() => flash.material.color.set(0xbfbfbf), 120);
    Promise.resolve(ctx.photo(eye)).then((tex) => {
      if (!tex) return;
      const print = new THREE.Group();
      print.add(new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.12, 0.002), mat(0xfafafa)));
      const pic = new THREE.Mesh(new THREE.PlaneGeometry(0.088, 0.066), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
      pic.position.set(0, 0.012, 0.0015);
      print.add(pic);
      ctx.print(print, obj);
    });
  };
  return {
    obj, label: 'camera',
    use(press) {
      if (press) {
        clearTimeout(hold);
        hold = setTimeout(() => { hold = null; recording = ctx.startClip(eye); if (recording) red.material.color.set(0xff2020); }, 350);
        return;
      }
      if (hold) { clearTimeout(hold); hold = null; photo(); return; }
      if (recording) { recording = false; red.material.color.set(0x441111); ctx.stopClip(); }
    },
  };
}

function bear() {
  const obj = new THREE.Group();
  const fur = mat(0x9a6b45, { roughness: 1 }), snout = mat(0xd9b48f, { roughness: 1 }), dark = mat(0x1c120c);
  const ball = (r, m, x, y, z, sx = 1, sy = 1, sz = 1) => { const b = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 12), m); b.position.set(x, y, z); b.scale.set(sx, sy, sz); obj.add(b); return b; };
  ball(0.075, fur, 0, 0, 0, 1, 1.15, 0.9);          // body
  ball(0.06, fur, 0, 0.11, 0);                        // head
  ball(0.022, fur, -0.045, 0.16, 0); ball(0.022, fur, 0.045, 0.16, 0);   // ears
  ball(0.025, snout, 0, 0.1, 0.05, 1, 0.8, 0.8);     // snout
  ball(0.008, dark, 0, 0.108, 0.07);                  // nose
  ball(0.007, dark, -0.022, 0.128, 0.05); ball(0.007, dark, 0.022, 0.128, 0.05);  // eyes
  ball(0.028, fur, -0.075, 0.02, 0.01, 1, 1.4, 1); ball(0.028, fur, 0.075, 0.02, 0.01, 1, 1.4, 1);  // arms
  ball(0.03, fur, -0.04, -0.08, 0.03, 1, 1, 1.3); ball(0.03, fur, 0.04, -0.08, 0.03, 1, 1, 1.3);   // legs
  return { obj, label: 'plush bear', bounce: 0.15 };
}

// A toy pistol, barrel down -Z: the trigger fires a shot out of the muzzle (ctx.fx).
function pistol(ctx) {
  const obj = new THREE.Group();
  const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.032, 0.15), mat(0x2b2f36, { metalness: 0.5 }));
  barrel.position.set(0, 0.03, -0.045);
  const grip = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.09, 0.035), mat(0xe76f51));
  grip.position.set(0, -0.02, 0.01); grip.rotation.x = -0.25;
  const muzzle = new THREE.Object3D(); muzzle.name = 'muzzle'; muzzle.position.set(0, 0.03, -0.122);
  obj.add(barrel, grip, muzzle);
  ctx.fx?.watch(obj);
  return { obj, label: 'toy pistol', use(press) { if (press) ctx.fx?.fire(obj); } };
}

// A laser pointer, pointing down -Z: on while held; the trigger turns it off and on.
function laser(ctx) {
  const obj = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.12, 12), mat(0x9aa3ad, { metalness: 0.8, roughness: 0.3 }));
  body.rotation.x = Math.PI / 2;
  const button = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.004, 0.012), mat(0xd62828));
  button.position.set(0, 0.009, -0.01);
  const emitter = new THREE.Object3D(); emitter.name = 'emitter'; emitter.position.z = -0.061;
  obj.add(body, button, emitter);
  ctx.fx?.watch(obj);
  return { obj, label: 'laser pointer', use(press) { if (press) ctx.fx?.toggle(obj); } };
}
