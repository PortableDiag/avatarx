// The watch's drawing: its plate, keys, tiles and icons, and the menu in each of its four styles (drawWatch). Shared by
// the VR page's wrist and the SteamVR watch (the page's hologram mode draws it there too).
export function wrap(g, text, width) {
  const out = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (g.measureText(next).width > width && line) { out.push(line); line = word; } else line = next;
  }
  if (line) out.push(line);
  return out;
}

// The watch's look (the owner, 2026-12-07: "futuristic", not flat boxes): a dark glass plate with lit corner
// brackets and faint scan lines; keys and tiles with cut corners and lit edges; icons drawn as strokes in the accent.
export function hexA(hex, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); const n = m ? parseInt(m[1], 16) : 0x7fe3ff;
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}
export function chamfer(g, x, y, w, h, c) {
  g.beginPath(); g.moveTo(x + c, y); g.lineTo(x + w, y); g.lineTo(x + w, y + h - c); g.lineTo(x + w - c, y + h); g.lineTo(x, y + h); g.lineTo(x, y + c); g.closePath();
}
export function hudFrame(g, W, H, color) {
  const bg = g.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, 'rgba(4,10,20,0.93)'); bg.addColorStop(1, 'rgba(2,6,14,0.95)');
  chamfer(g, 4, 4, W - 8, H - 8, 34); g.fillStyle = bg; g.fill();
  g.strokeStyle = hexA(color, 0.35); g.lineWidth = 2; g.stroke();
  g.save(); g.globalAlpha = 0.035; g.fillStyle = color; for (let y = 8; y < H; y += 6) g.fillRect(8, y, W - 16, 1); g.restore();
  g.save(); g.strokeStyle = color; g.lineWidth = 5; g.shadowColor = color; g.shadowBlur = 14; const L = 46;
  for (const [x, y, dx, dy] of [[10, 10, 1, 1], [W - 10, 10, -1, 1], [10, H - 10, 1, -1], [W - 10, H - 10, -1, -1]]) { g.beginPath(); g.moveTo(x + dx * L, y); g.lineTo(x, y); g.lineTo(x, y + dy * L); g.stroke(); }
  g.restore();
}
export function rule(g, x, y, w, color) {
  const gr = g.createLinearGradient(x, 0, x + w, 0); gr.addColorStop(0, hexA(color, 0)); gr.addColorStop(0.15, hexA(color, 0.7)); gr.addColorStop(0.85, hexA(color, 0.7)); gr.addColorStop(1, hexA(color, 0));
  g.fillStyle = gr; g.fillRect(x, y, w, 2);
}
export function fitFont(g, text, w, px, weight) { do { g.font = `${weight} ${px}px system-ui, sans-serif`; px -= 2; } while (g.measureText(text.toUpperCase()).width > w && px > 26); }
// Names cut short while a watch menu is drawn: pointed at, the whole name shows in a tip over the key.
let cutShort = null;
export function clip(g, t, w) { const t0 = t; while (t.length > 2 && g.measureText(t).width > w) t = t.slice(0, -3) + '…'; if (t !== t0) cutShort?.add(t0); return t; }
// A small key: an icon, or a short word.
export function hudKey(g, b, name, color, lit, text) {
  chamfer(g, b.x, b.y, b.w, b.h, 12);
  if (lit) { g.save(); g.shadowColor = color; g.shadowBlur = 18; g.fillStyle = hexA(color, 0.92); g.fill(); g.restore(); } else { g.fillStyle = hexA(color, 0.07); g.fill(); }
  g.strokeStyle = hexA(color, lit ? 1 : 0.55); g.lineWidth = 2; g.stroke();
  const ink = lit ? '#04070D' : color;
  if (text) {
    const ic = name ? 40 : 0; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = lit ? '#04070D' : '#E6F6FF';
    g.font = `600 ${Math.max(MIN_PX, 30)}px system-ui, sans-serif`; text = clip(g, text, b.w - 28 - ic);
    if (name) icon(g, name, b.x + 34, b.y + b.h / 2, 30, ink);
    g.fillText(text, b.x + (b.w + ic) / 2, b.y + b.h / 2 + 1);
  } else if (name) icon(g, name, b.x + b.w / 2, b.y + b.h / 2, Math.min(b.w, b.h) * 0.46, ink);
}
// A tile of a page: its icon at the left, its name (and a caption) beside it; a switch at the right if it has one.
export function hudTile(g, b, a, color, lit) {
  chamfer(g, b.x, b.y, b.w, b.h, 16);
  if (lit) { g.save(); g.shadowColor = color; g.shadowBlur = 20; g.fillStyle = hexA(color, 0.92); g.fill(); g.restore(); }
  else { const gr = g.createLinearGradient(b.x, b.y, b.x, b.y + b.h); gr.addColorStop(0, hexA(color, 0.11)); gr.addColorStop(1, hexA(color, 0.03)); g.fillStyle = gr; g.fill(); }
  g.strokeStyle = hexA(color, lit ? 1 : 0.42); g.lineWidth = 2; g.stroke();
  const ink = lit ? '#04070D' : '#E6F6FF', acc = lit ? '#04070D' : color;
  const sw = a.on === true || a.on === false;
  // A photo or a video's frame (#4784 431): the picture fills the tile, its name and time on a strip along the foot,
  // a clip's length in the corner.
  if (a.image) {
    const pic = a.image.tagName === 'CANVAS' ? (a.image.width > 0 ? a.image : null) : (a.image.complete && a.image.naturalWidth > 0 ? a.image : null);
    const x = b.x + 8, y = b.y + 8, w = b.w - 16, h = b.h - 16;
    g.save(); chamfer(g, x, y, w, h, 10); g.clip();
    if (pic) { const iw = pic.naturalWidth || pic.width, ih = pic.naturalHeight || pic.height, k = Math.max(w / iw, h / ih); g.drawImage(pic, x + (w - iw * k) / 2, y + (h - ih * k) / 2, iw * k, ih * k); }
    else { g.fillStyle = hexA(color, 0.12); g.fillRect(x, y, w, h); icon(g, 'photo', x + w / 2, y + h / 2 - 10, h * 0.35, hexA(color, 0.6)); }
    const sh = Math.min(48, h * 0.42), sg = g.createLinearGradient(0, y + h - sh - 10, 0, y + h); sg.addColorStop(0, 'rgba(2,6,14,0)'); sg.addColorStop(0.35, 'rgba(2,6,14,0.78)'); sg.addColorStop(1, 'rgba(2,6,14,0.9)');
    g.fillStyle = sg; g.fillRect(x, y + h - sh - 10, w, sh + 10);
    g.restore();
    g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = '#E6F6FF'; g.font = '650 26px system-ui, sans-serif';
    g.fillText(clip(g, a.caption ? `${a.label} \u00b7 ${a.caption}` : a.label, w - 16), x + 10, y + h - 16);
    if (a.badge && a.badge !== 'new') {
      g.font = '700 20px ui-monospace, Menlo, monospace'; const bw = g.measureText(a.badge).width + 14;
      g.fillStyle = 'rgba(2,6,14,0.8)'; g.beginPath(); g.roundRect(x + w - bw - 6, y + 6, bw, 26, 6); g.fill();
      g.fillStyle = color; g.fillText(a.badge, x + w - bw + 1, y + 19);
    }
    return;
  }
  const ic = a.icon ? 52 : 0;
  if (false) {
  } else if (a.icon) icon(g, a.icon, b.x + 18 + 18, b.y + b.h / 2, 34, acc);
  if (a.badge === 'new' || (a.badge && !a.image)) { g.save(); g.shadowColor = '#ff3b4d'; g.shadowBlur = 12; g.fillStyle = '#ff3b4d'; g.beginPath(); g.arc(b.x + b.w - 18, b.y + 18, 9, 0, Math.PI * 2); g.fill(); g.restore(); }
  if (sw) {
    const pw = 58, ph = 30, x = b.x + b.w - pw - 14, y = b.y + (b.h - ph) / 2;
    g.beginPath(); g.roundRect(x, y, pw, ph, ph / 2); g.fillStyle = a.on ? (lit ? '#04070D' : color) : 'rgba(51,65,85,0.9)'; g.fill();
    g.fillStyle = a.on ? (lit ? color : '#04070D') : '#94A3B8'; g.beginPath(); g.arc(a.on ? x + pw - ph / 2 : x + ph / 2, y + ph / 2, ph / 2 - 5, 0, Math.PI * 2); g.fill();
  }
  const x0 = b.x + 16 + ic, room = b.w - 30 - ic - (sw ? 72 : 0);
  // A caption shows only when short and the tile has room for it at a readable size.
  if (a.caption && (a.caption.length > 14 || b.h < 2.6 * MIN_PX)) a = { ...a, caption: '' };
  let px = Math.max(MIN_PX, Math.min(34, Math.floor(b.h * (a.caption ? 0.3 : 0.34)))), lines, most = a.caption ? 1 : 2;
  for (;;) { g.font = `650 ${px}px system-ui, sans-serif`; lines = wrap(g, a.label, room); if ((lines.length <= most && lines.every((l) => g.measureText(l).width <= room)) || px <= MIN_PX) break; px -= 2; }
  lines = lines.slice(0, most).map((l, i, all) => (i === all.length - 1 ? clip(g, l, room) : l));
  g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = ink;
  const y0 = b.y + b.h / 2 - (a.caption ? px * 0.55 : (lines.length - 1) * px * 0.6);
  lines.forEach((l, i) => g.fillText(l, x0, y0 + i * px * 1.2, room));
  if (a.caption) { g.font = `500 ${Math.max(MIN_PX - 2, Math.round(px * 0.8))}px system-ui, sans-serif`; g.fillStyle = lit ? '#04070D' : hexA(color, 0.8); g.fillText(clip(g, a.caption, room), x0, b.y + b.h / 2 + px * 0.72, room); }
}
// Icons, drawn as strokes so they stay sharp and take the accent: centred at (cx, cy), about s across.
export function icon(g, name, cx, cy, s, color) {
  if (!name) return;
  const r = s / 2;
  g.save(); g.translate(cx, cy); g.strokeStyle = color; g.fillStyle = color; g.lineWidth = Math.max(2, s / 12); g.lineCap = 'round'; g.lineJoin = 'round';
  const P = (pts, close) => { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x * r, y * r) : g.moveTo(x * r, y * r))); if (close) g.closePath(); g.stroke(); };
  const C = (x, y, rr, fill) => { g.beginPath(); g.arc(x * r, y * r, rr * r, 0, Math.PI * 2); fill ? g.fill() : g.stroke(); };
  switch (name) {
    case 'back': g.beginPath(); g.moveTo(-0.45 * r, 0); g.lineTo(0.35 * r, -0.6 * r); g.lineTo(0.35 * r, 0.6 * r); g.closePath(); g.fill(); break;
    case 'next': g.beginPath(); g.moveTo(0.45 * r, 0); g.lineTo(-0.35 * r, -0.6 * r); g.lineTo(-0.35 * r, 0.6 * r); g.closePath(); g.fill(); break;
    case 'home': P([[-0.8, 0], [0, -0.75], [0.8, 0]]); P([[-0.55, -0.15], [-0.55, 0.75], [0.55, 0.75], [0.55, -0.15]]); break;
    case 'close': P([[-0.6, -0.6], [0.6, 0.6]]); P([[0.6, -0.6], [-0.6, 0.6]]); break;
    case 'panel-on': g.strokeRect(-0.8 * r, -0.6 * r, 1.6 * r, 1.2 * r); g.fillRect(-0.5 * r, -0.3 * r, 1.0 * r, 0.6 * r); break;
    case 'panel-off': g.setLineDash([s / 8, s / 10]); g.strokeRect(-0.8 * r, -0.6 * r, 1.6 * r, 1.2 * r); g.setLineDash([]); break;
    case 'talk': for (const [x, h] of [[-0.6, 0.3], [-0.3, 0.7], [0, 1], [0.3, 0.6], [0.6, 0.35]]) P([[x, -h * 0.8], [x, h * 0.8]]); break;
    case 'mute': P([[-0.6, -0.3], [-0.6, 0.3]]); P([[-0.2, -0.7], [-0.2, 0.7]]); P([[-0.8, 0.8], [0.8, -0.8]]); break;
    case 'bell': g.beginPath(); g.moveTo(-0.65 * r, 0.45 * r); g.quadraticCurveTo(-0.5 * r, 0.2 * r, -0.5 * r, -0.15 * r); g.arc(0, -0.15 * r, 0.5 * r, Math.PI, 0); g.quadraticCurveTo(0.5 * r, 0.2 * r, 0.65 * r, 0.45 * r); g.closePath(); g.stroke(); C(0, 0.68, 0.14, true); break;
    case 'hand': P([[-0.5, 0.8], [-0.5, -0.2]]); P([[-0.2, 0], [-0.2, -0.75]]); P([[0.1, 0], [0.1, -0.85]]); P([[0.4, 0], [0.4, -0.6]]); P([[-0.5, -0.2], [-0.75, -0.45]]); P([[-0.5, 0.8], [0.4, 0.8], [0.4, 0]]); break;
    case 'sword': P([[-0.7, 0.7], [0.65, -0.65]]); P([[-0.6, 0.2], [-0.2, 0.6]]); P([[-0.8, 0.8], [-0.62, 0.62]]); break;
    case 'me': C(0, -0.45, 0.3); g.beginPath(); g.arc(0, 0.85 * r, 0.7 * r, Math.PI * 1.1, Math.PI * 1.9); g.stroke(); break;
    case 'agent': g.strokeRect(-0.6 * r, -0.45 * r, 1.2 * r, 1.0 * r); C(-0.25, 0.05, 0.12, true); C(0.25, 0.05, 0.12, true); P([[0, -0.45], [0, -0.75]]); C(0, -0.82, 0.1, true); break;
    case 'room': P([[0, -0.8], [0.75, -0.4], [0.75, 0.45], [0, 0.85], [-0.75, 0.45], [-0.75, -0.4]], true); P([[-0.75, -0.4], [0, 0], [0.75, -0.4]]); P([[0, 0], [0, 0.85]]); break;
    case 'gear': C(0, 0, 0.32); for (let i = 0; i < 8; i++) { const t = i * Math.PI / 4; P([[Math.cos(t) * 0.5, Math.sin(t) * 0.5], [Math.cos(t) * 0.8, Math.sin(t) * 0.8]]); } break;
    case 'photo': g.strokeRect(-0.8 * r, -0.5 * r, 1.6 * r, 1.1 * r); C(0, 0.05, 0.3); P([[-0.35, -0.5], [-0.2, -0.75], [0.2, -0.75], [0.35, -0.5]]); break;
    case 'shutter': C(0, 0, 0.75); C(0, 0, 0.35, true); break;
    case 'move': P([[0, -0.8], [0, 0.8]]); P([[-0.8, 0], [0.8, 0]]); P([[-0.2, -0.6], [0, -0.8], [0.2, -0.6]]); P([[-0.2, 0.6], [0, 0.8], [0.2, 0.6]]); P([[-0.6, -0.2], [-0.8, 0], [-0.6, 0.2]]); P([[0.6, -0.2], [0.8, 0], [0.6, 0.2]]); break;
    case 'exit': P([[0.1, -0.75], [-0.7, -0.75], [-0.7, 0.75], [0.1, 0.75]]); P([[-0.2, 0], [0.8, 0]]); P([[0.5, -0.3], [0.8, 0], [0.5, 0.3]]); break;
    case 'sound': P([[-0.75, -0.25], [-0.4, -0.25], [0, -0.6], [0, 0.6], [-0.4, 0.25], [-0.75, 0.25]], true); g.beginPath(); g.arc(0.05 * r, 0, 0.45 * r, -0.8, 0.8); g.stroke(); g.beginPath(); g.arc(0.05 * r, 0, 0.75 * r, -0.8, 0.8); g.stroke(); break;
    case 'list': for (const y of [-0.5, 0, 0.5]) { C(-0.65, y, 0.08, true); P([[-0.35, y], [0.75, y]]); } break;
    case 'check': P([[-0.65, 0], [-0.2, 0.45], [0.7, -0.5]]); break;
    case 'trash': P([[-0.7, -0.5], [0.7, -0.5]]); P([[-0.2, -0.5], [-0.15, -0.75], [0.15, -0.75], [0.2, -0.5]]); P([[-0.5, -0.5], [-0.4, 0.8], [0.4, 0.8], [0.5, -0.5]]); break;
    case 'level': P([[-0.7, 0.6], [-0.7, 0.2]]); P([[-0.25, 0.6], [-0.25, -0.15]]); P([[0.2, 0.6], [0.2, -0.45]]); P([[0.65, 0.6], [0.65, -0.8]]); break;
    case 'star': P([0, 1, 2, 3, 4, 5].map((i) => { const t = -Math.PI / 2 + i * 4 * Math.PI / 5; return [Math.cos(t) * 0.8, Math.sin(t) * 0.8]; }), true); break;
    case 'store': P([[-0.7, -0.3], [-0.55, -0.75], [0.55, -0.75], [0.7, -0.3]]); P([[-0.7, -0.3], [-0.6, 0.75], [0.6, 0.75], [0.7, -0.3]]); P([[-0.25, -0.05], [-0.25, 0.1]]); break;
    case 'here': g.beginPath(); g.moveTo(0, 0.85 * r); g.quadraticCurveTo(-0.65 * r, 0.05 * r, -0.6 * r, -0.25 * r); g.arc(0, -0.25 * r, 0.6 * r, Math.PI, 0); g.quadraticCurveTo(0.65 * r, 0.05 * r, 0, 0.85 * r); g.stroke(); C(0, -0.25, 0.18, true); break;
    case 'holo': P([[0, -0.85], [0.75, -0.42], [0.75, 0.42], [0, 0.85], [-0.75, 0.42], [-0.75, -0.42]], true); P([[-0.75, -0.42], [0, 0], [0.75, -0.42]]); P([[0, 0], [0, 0.85]]); break;
    default: C(0, 0, 0.5);
  }
  g.restore();
}

// Labels are never small (the owner, 2026-12-12: "do not put small letters as labels, I can't read them and they
// don't fit"): at least MIN_PX (about 6.5 mm tall on the 14 cm menu); a longer one is cut short with "…".
const MIN_PX = 26;
function fitText(g, text, w, px, weight = 650) { px = Math.max(px, MIN_PX); g.font = `${weight} ${px}px system-ui, sans-serif`; return clip(g, text, w); }
// A round key (the ring and the fan): its icon over its name; lit when pointed at or on.
function roundKey(g, b, a, color, lit) {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2, r = Math.min(b.w, b.h) / 2 - 2;
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2);
  if (lit) { g.save(); g.shadowColor = color; g.shadowBlur = 20; g.fillStyle = hexA(color, 0.92); g.fill(); g.restore(); } else { g.fillStyle = a.on ? hexA(color, 0.28) : hexA(color, 0.09); g.fill(); }
  g.strokeStyle = hexA(color, lit || a.on ? 1 : 0.5); g.lineWidth = 2; g.stroke();
  const ink = lit ? '#04070D' : color;
  // A name too long for the round key: the icon alone, bigger; its name in the tip when pointed at (the owner,
  // 2026-12-12: "use icons and hovertips instead").
  g.font = `650 ${Math.max(Math.round(r * 0.34), MIN_PX)}px system-ui, sans-serif`;
  const fits = g.measureText(a.label).width <= r * 1.75;
  if (!fits) cutShort?.add(a.label);
  if (!picture(g, a.image, cx, fits ? cy - r * 0.2 : cy, r * 1.5, fits ? r * 0.9 : r * 1.2)) icon(g, a.icon, cx, fits ? cy - r * 0.2 : cy, fits ? r * 0.72 : r * 0.95, ink);
  if (fits) { g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = lit ? '#04070D' : '#E6F6FF'; g.fillText(a.label, cx, cy + r * 0.52); }
  if (a.badge) { g.save(); g.shadowColor = '#ff3b4d'; g.shadowBlur = 10; g.fillStyle = '#ff3b4d'; g.beginPath(); g.arc(cx + r * 0.7, cy - r * 0.7, 8, 0, Math.PI * 2); g.fill(); g.restore(); }
}
// A picture (a weapon's own, #4784 537) fitted in a w x h box centred at (cx, cy); false while it is not drawn yet.
function picture(g, img, cx, cy, w, h) {
  const ok = img && (img.tagName === 'CANVAS' ? img.width > 0 : img.complete && img.naturalWidth > 0);
  if (!ok) return false;
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height, k = Math.min(w / iw, h / ih);
  g.drawImage(img, cx - iw * k / 2, cy - ih * k / 2, iw * k, ih * k);
  return true;
}
// A row of a list (the card): its icon, its name, its caption at the right.
function rowKey(g, b, a, color, lit) {
  chamfer(g, b.x, b.y, b.w, b.h, 10);
  if (lit) { g.save(); g.shadowColor = color; g.shadowBlur = 16; g.fillStyle = hexA(color, 0.92); g.fill(); g.restore(); } else { g.fillStyle = hexA(color, 0.06); g.fill(); }
  g.strokeStyle = hexA(color, lit ? 1 : 0.3); g.lineWidth = 2; g.stroke();
  const ink = lit ? '#04070D' : '#E6F6FF';
  const pic = picture(g, a.image, b.x + 60, b.y + b.h / 2, 104, b.h - 10);
  if (!pic) icon(g, a.icon, b.x + 34, b.y + b.h / 2, 30, lit ? '#04070D' : color);
  if (pic) b = { ...b, x: b.x + 54, w: b.w - 54 };
  // The name; at the right only a short state (a check when on, a count), never a sentence. On reads as a check, not
  // the word (#4784 680: "items that should have a checkmark and instead it says 'on'"); off shows nothing.
  const side = a.on === true ? '\u2713' : a.on === false ? '' : (a.caption && a.caption.length <= 8 ? a.caption : '');
  g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = ink;
  g.fillText(fitText(g, a.label, b.w - 90 - (side ? 110 : 0), 32), b.x + 66, b.y + b.h / 2);
  if (side) { g.textAlign = 'right'; g.fillStyle = lit ? '#04070D' : hexA(color, 0.9); g.fillText(fitText(g, side, 100, 28, 600), b.x + b.w - 18, b.y + b.h / 2); }
  if (a.badge) { g.fillStyle = '#ff3b4d'; g.beginPath(); g.arc(b.x + b.w - 12, b.y + 12, 7, 0, Math.PI * 2); g.fill(); }
}
const PER = { tiles: 8, ring: 8, card: 6, fan: 5 };
// The watch's menu in one of its four styles (the owner's pick, 2026-12-11; mock-ups A Ring, B Tiles, C Agent card,
// D Holo fan): m = { style, items, nav, title, time, page, color, hover, agent: { name, status } }. Returns the keys
// drawn (each { x, y, w, h, label, fn }, for pointing) and the page shown.
function tooltip(g, W, H, a, color) {
  const text = String(a.help || a.caption || '');
  g.save();
  g.font = '22px system-ui, sans-serif';
  const words = text.split(/\s+/).filter(Boolean), lines = [];
  let line = '';
  for (const w of words) { const t = line ? `${line} ${w}` : w; if (g.measureText(t).width > W - 64 && line) { lines.push(line); line = w; } else line = t; }
  if (line) lines.push(line);
  g.font = '600 26px system-ui, sans-serif';
  const title = [];
  line = '';
  for (const w of String(a.label).split(/\s+/)) { const t = line ? `${line} ${w}` : w; if (g.measureText(t).width > W - 64 && line) { title.push(line); line = w; } else line = t; }
  if (line) title.push(line);
  const shown = [...title.slice(0, 2).map((t) => ({ t, b: true })), ...lines.slice(0, 3).map((t) => ({ t, b: false }))];
  const h = 24 + shown.length * 30, y = H - h - 12;
  g.fillStyle = 'rgba(4,7,13,0.94)'; g.beginPath(); g.roundRect(14, y, W - 28, h, 12); g.fill();
  g.strokeStyle = color; g.lineWidth = 2; g.stroke();
  g.textAlign = 'left'; g.textBaseline = 'middle';
  shown.forEach((l, i) => { g.font = l.b ? '600 26px system-ui, sans-serif' : '22px system-ui, sans-serif'; g.fillStyle = l.b ? '#E6F6FF' : '#B8CBDB'; g.fillText(l.t, 32, y + 27 + i * 30); });
  g.restore();
}
export function drawWatch(g, W, H, m) {
  const style = PER[m.style] ? m.style : 'tiles', color = m.color || '#7fe3ff', nav = m.nav || {}, all = m.items || [];
  const per = PER[style], pages = Math.max(1, Math.ceil(all.length / per)), page = Math.min(Math.max(0, m.page || 0), pages - 1);
  const acts = all.slice(page * per, page * per + per), buttons = [];
  const lit = (b) => m.hover === b.label || m.pressed === b.label;
  cutShort = new Set();
  const key = (b, name, opt = {}) => { buttons.push(b); hudKey(g, b, name, color, opt.lit || lit(b)); };
  const flip = (d) => () => m.turn?.((page + d + pages) % pages);
  g.clearRect(0, 0, W, H);
  hudFrame(g, W, H, color);
  // The bar, the same in every style: back, the page's name over the time (home: the time, big), home, panel, close.
  const BH = 70, BY = 20;
  if (nav.back) key({ x: 20, y: BY, w: 76, h: BH, label: '◀ back', fn: nav.back }, 'back');
  if (nav.close) key({ x: W - 96, y: BY, w: 76, h: BH, label: '✕ close', fn: nav.close }, 'close');
  const rx = nav.close ? W - 180 : W - 96;
  if (nav.panel) key({ x: rx, y: BY, w: 76, h: BH, label: nav.panelShown ? '▣ hide panel' : '▣ show panel', fn: nav.panel }, nav.panelShown ? 'panel-on' : 'panel-off');
  if (nav.home) key({ x: rx - 84, y: BY, w: 76, h: BH, label: '⌂ home', fn: nav.home }, 'home');
  const tx0 = nav.back ? 108 : 28, tw = rx - 100 - tx0;
  g.textAlign = 'left'; g.textBaseline = 'middle';
  const bigTime = !m.title && style === 'tiles' || (style === 'card' && !m.title && !(m.agent && page === 0));
  if (m.title) {
    g.fillStyle = '#E6F6FF'; fitFont(g, m.title, tw, 40, 700); g.fillText(m.title.toUpperCase(), tx0, BY + 24);
    g.fillStyle = color; g.font = '600 24px ui-monospace, Menlo, monospace'; g.globalAlpha = 0.85; g.fillText(m.time || '', tx0, BY + 56); g.globalAlpha = 1;
  } else if (bigTime) {
    g.save(); g.shadowColor = color; g.shadowBlur = 18; g.fillStyle = color; g.font = '700 60px ui-monospace, Menlo, monospace'; g.fillText(m.time || '', tx0, BY + BH / 2 + 2); g.restore();
  }
  rule(g, 20, BY + BH + 14, W - 40, color);
  const top = BY + BH + 30, foot = pages > 1 ? 80 : 0, bottom = H - 22 - foot;
  if (style === 'tiles') {
    const gap = 12, cols = 2, rows = 4;
    const h = Math.floor((bottom - top - (rows - 1) * gap) / rows), w = (W - 40 - (cols - 1) * gap) / cols;
    for (const [k, a] of acts.entries()) {
      const b = { x: 20 + (k % cols) * (w + gap), y: top + Math.floor(k / cols) * (h + gap), w, h, label: a.label, fn: a.fn };
      buttons.push(b); hudTile(g, b, a, color, lit(b));
    }
  } else if (style === 'ring') {
    // A dial: the time in the middle (a tap there is the first thing, Talk on the home page), the rest round it.
    const cx = W / 2, cy = (top + bottom) / 2, R = Math.min(W - 40, bottom - top) / 2, s = R * 0.5;
    const mid = acts[0], ring = acts.slice(1);
    g.beginPath(); g.arc(cx, cy, R - 2, 0, Math.PI * 2); g.strokeStyle = hexA(color, 0.25); g.lineWidth = 2; g.stroke();
    ring.forEach((a, i) => {
      const t = -Math.PI / 2 + i * (Math.PI * 2 / Math.max(ring.length, 1)), r = R - s / 2 - 6;
      const b = { x: cx + Math.cos(t) * r - s / 2, y: cy + Math.sin(t) * r - s / 2, w: s, h: s, label: a.label, fn: a.fn };
      buttons.push(b); roundKey(g, b, a, color, lit(b));
    });
    if (mid) {
      const c = R * 0.42, b = { x: cx - c, y: cy - c, w: c * 2, h: c * 2, label: mid.label, fn: mid.fn };
      buttons.push(b);
      g.beginPath(); g.arc(cx, cy, c, 0, Math.PI * 2);
      const on = lit(b); g.fillStyle = on ? hexA(color, 0.92) : 'rgba(10,20,34,0.95)'; g.fill(); g.strokeStyle = color; g.lineWidth = mid.on || /stop/i.test(mid.label) ? 6 : 3; g.stroke();
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = on ? '#04070D' : color;
      g.font = `700 ${Math.round(c * 0.42)}px ui-monospace, Menlo, monospace`; g.fillText(m.title ? clip(g, mid.label, c * 1.7) : m.time || '', cx, cy - c * 0.12);
      g.fillStyle = on ? '#04070D' : '#E6F6FF';
      g.fillText(fitText(g, m.title ? '' : mid.label, c * 1.7, Math.round(c * 0.24), 600), cx, cy + c * 0.42);
    }
  } else if (style === 'card') {
    // The agent's card: who is with you and what they are doing; a tap there is the first thing (Talk).
    let y = top;
    if (m.agent && page === 0 && !m.title) {
      const first = acts[0], b = { x: 20, y, w: W - 40, h: 110, label: first?.label || 'agent', fn: first?.fn || (() => {}) };
      buttons.push(b);
      chamfer(g, b.x, b.y, b.w, b.h, 18); g.fillStyle = lit(b) ? hexA(color, 0.9) : hexA(color, 0.1); g.fill(); g.strokeStyle = hexA(color, 0.6); g.lineWidth = 2; g.stroke();
      g.beginPath(); g.arc(b.x + 60, b.y + 55, 36, 0, Math.PI * 2); g.fillStyle = 'rgba(20,34,56,1)'; g.fill(); g.strokeStyle = color; g.lineWidth = 4; g.stroke();
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#E6F6FF'; g.font = '700 34px system-ui, sans-serif'; g.fillText((m.agent.name || '?')[0].toUpperCase(), b.x + 60, b.y + 57);
      g.textAlign = 'left'; g.font = '700 36px system-ui, sans-serif'; g.fillStyle = lit(b) ? '#04070D' : '#E6F6FF'; g.fillText(clip(g, m.agent.name || 'Agent', b.w - 260), b.x + 116, b.y + 38);
      g.fillStyle = lit(b) ? '#04070D' : color; g.fillText(fitText(g, m.agent.status || '', b.w - 140, 28, 600), b.x + 116, b.y + 78);
      g.textAlign = 'right'; g.font = '700 34px ui-monospace, Menlo, monospace'; g.fillStyle = lit(b) ? '#04070D' : color; g.fillText(m.time || '', b.x + b.w - 20, b.y + 38);
      y += 126;
    }
    // One list, every key a row (the owner, 2026-12-13: three round keys over a list "makes it confusing").
    const rest = acts.slice(m.agent && page === 0 && !m.title ? 1 : 0);
    const rh = Math.min(72, Math.floor((bottom - y - Math.max(rest.length - 1, 0) * 8) / Math.max(rest.length, 1)));
    rest.forEach((a, i) => { const b = { x: 20, y: y + i * (rh + 8), w: W - 40, h: rh, label: a.label, fn: a.fn }; buttons.push(b); rowKey(g, b, a, color, lit(b)); });
  } else {
    // The fan: a small face at the foot, five tiles fanned over it; the middle one biggest.
    const cx = W / 2, fy = bottom - 70, fr = 64;
    g.save(); const gl = g.createLinearGradient(0, fy, 0, top + 60); gl.addColorStop(0, hexA(color, 0.28)); gl.addColorStop(1, hexA(color, 0));
    g.fillStyle = gl; g.beginPath(); g.moveTo(cx - 20, fy); g.lineTo(cx + 20, fy); g.lineTo(W - 30, top + 40); g.lineTo(30, top + 40); g.closePath(); g.fill(); g.restore();
    g.beginPath(); g.arc(cx, fy, fr, 0, Math.PI * 2); g.fillStyle = 'rgba(6,12,22,0.98)'; g.fill(); g.strokeStyle = hexA(color, 0.7); g.lineWidth = 4; g.stroke();
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = color; g.font = '700 30px ui-monospace, Menlo, monospace'; g.fillText(m.time || '', cx, fy);
    // On an oval wider at the foot than it is tall at the top, 46 degrees apart, so no two tiles touch.
    const rx = W / 2 - 90, ry = fy - top - 80;
    acts.forEach((a, i) => {
      const n = acts.length, t = (-90 + (i - (n - 1) / 2) * 46) * Math.PI / 180, s = i === (n - 1) >> 1 ? 136 : 112;
      const b = { x: cx + Math.cos(t) * rx - s / 2, y: fy + Math.sin(t) * ry - s / 2, w: s, h: s, label: a.label, fn: a.fn };
      buttons.push(b);
      chamfer(g, b.x, b.y, b.w, b.h, 18); g.save(); g.shadowColor = color; g.shadowBlur = 18; g.fillStyle = lit(b) ? hexA(color, 0.92) : hexA(color, 0.16); g.fill(); g.restore();
      g.strokeStyle = hexA(color, 0.85); g.lineWidth = 2; g.stroke();
      if (!picture(g, a.image, b.x + s / 2, b.y + s * 0.4, s - 16, s * 0.5)) icon(g, a.icon, b.x + s / 2, b.y + s * 0.4, s * 0.36, lit(b) ? '#04070D' : '#EAF9FF');
      g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = lit(b) ? '#04070D' : '#EAF9FF';
      g.fillText(fitText(g, a.label, s - 14, 28), b.x + s / 2, b.y + s * 0.8);
      if (a.badge) { g.fillStyle = '#ff3b4d'; g.beginPath(); g.arc(b.x + s - 12, b.y + 12, 8, 0, Math.PI * 2); g.fill(); }
    });
  }
  if (pages > 1) {
    const y = H - 22 - 64;
    key({ x: 20, y, w: 140, h: 64, label: '◀ page', fn: flip(-1) }, 'back');
    key({ x: W - 176, y, w: 124, h: 64, label: 'page ▶', fn: flip(1) }, 'next');
    // The list says which page in words; the other styles keep their dots (the owner: a list and dots together confuse).
    if (style === 'card') { g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = hexA(color, 0.8); g.font = '700 28px ui-monospace, Menlo, monospace'; g.fillText(`${page + 1} / ${pages}`, W / 2, y + 32); }
    else for (let i = 0; i < pages; i++) { g.fillStyle = i === page ? color : 'rgba(148,163,184,0.45)'; g.beginPath(); g.arc(W / 2 + (i - (pages - 1) / 2) * 26, y + 32, i === page ? 8 : 6, 0, Math.PI * 2); g.fill(); }
  }
  // The tip: the whole name of the key pointed at, when its key shows it cut short or not at all.
  const tipKey = m.hover && cutShort.has(m.hover) ? buttons.find((b) => b.label === m.hover) : null;
  if (tipKey) {
    g.save(); g.font = '700 32px system-ui, sans-serif';
    const text = clip(g, tipKey.label, W - 60), tw = g.measureText(text).width + 36, th = 54;
    const tx = Math.min(W - 20 - tw, Math.max(20, tipKey.x + tipKey.w / 2 - tw / 2)), ty = tipKey.y > th + 30 ? tipKey.y - th - 8 : tipKey.y + tipKey.h + 8;
    chamfer(g, tx, ty, tw, th, 10); g.fillStyle = 'rgba(4,8,16,0.96)'; g.fill(); g.shadowColor = color; g.shadowBlur = 14; g.strokeStyle = color; g.lineWidth = 2.5; g.stroke();
    g.shadowBlur = 0; g.fillStyle = '#EAF9FF'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(text, tx + 18, ty + th / 2 + 1);
    g.restore();
  }
  const shortened = cutShort || new Set();
  cutShort = null;
  // The resize grip, the bottom-right corner (dragged with the trigger held: the menu and its panels, the ratio kept).
  if (!m.noGrip) {
    g.save(); g.strokeStyle = hexA(color, 0.9); g.lineWidth = 4; g.lineCap = 'round'; g.shadowColor = color; g.shadowBlur = 8;
    for (const k of [0, 1, 2]) { const d = 14 + k * 12; g.beginPath(); g.moveTo(W - 10 - d, H - 10); g.lineTo(W - 10, H - 10 - d); g.stroke(); }
    g.restore();
  }
  g.textAlign = 'left'; g.textBaseline = 'top';
  // Pointed at, a thing's tip (#4784 688, 689: "a hover tooltip that has a description of what it does", with "the title
  // of the menu option at the top, in case ... the title's too long"): its full name, then what it does.
  // (shortened: read before cutShort is let go above; reading it after threw on every hover, and the frame it threw in
  // was lost: the whole view flashed as he moved from item to item, #4784 711-718)
  const tipOf = all.find((a) => a.label && a.label === m.hover);
  if (tipOf && (tipOf.caption || tipOf.help || shortened.has(tipOf.label))) tooltip(g, W, H, tipOf, color);
  return { buttons, page, pages };
}

// The menu in depth (#4784 576: "the holo fan is not a holo fan, it's just drawn on a 2D card"): each item of the
// fan, ring and tiles styles stands off the watch's plate as a card of its own, placed and turned in 3D, so it has
// parallax as the head moves. The card style stays a card. Returns, for each item drawn, its part of the picture
// (uv, 0..1 from the top left) and its place on the plate (metres: x right, y up, z toward the eyes) and turn
// (radians about x and y). The plate is `pw` metres wide, the picture W by H.
const LIFT = { fan: true, ring: true, tiles: true };
export function liftCards(style, buttons, items, W, H, pw) {
  if (!LIFT[style]) return [];
  const labels = new Set((items || []).map((a) => a.label)), ph = pw * H / W, out = [];
  for (const b of buttons) {
    if (!labels.has(b.label)) continue;   // the bar's keys and the pager stay on the plate
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2, u = cx / W * 2 - 1, v = 1 - cy / H * 2;   // -1..1 across, up
    const x = (cx / W - 0.5) * pw, y = (0.5 - cy / H) * ph;
    let z = 0.02, rx = 0, ry = 0;
    if (style === 'fan') {
      // An arc thrown up off the watch: the higher, the further out (the middle card most); the sides turned in.
      z = 0.025 + 0.07 * Math.max(0, v + 0.6); ry = -u * 0.55; rx = -0.15 * v;
    } else if (style === 'ring') {
      // A bowl: the middle key furthest out, the ring's keys turned in toward it.
      const r = Math.hypot(u, v); z = r < 0.25 ? 0.045 : 0.025; ry = -u * 0.35; rx = v * 0.35;
    } else {
      z = 0.018 + 0.012 * u * u; ry = -u * 0.25;
    }
    out.push({ b, uv: [b.x / W, b.y / H, (b.x + b.w) / W, (b.y + b.h) / H], pos: [x, y, z], rot: [rx, ry], size: [b.w / W * pw, b.h / H * ph] });
  }
  return out;
}

// The plate under lifted cards: the picture with their places cleared (a faint socket left where each stood).
export function clearSockets(g, cards, color) {
  for (const c of cards) {
    const b = c.b;
    g.clearRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4);
    // No socket left behind (the owner: the dashed places read as a pop-up book): the keys stand free.
    void color;
  }
}
