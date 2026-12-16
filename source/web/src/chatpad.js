// The chat on the watch (#4784 687: "I still don't have a prompt or text interface or conversation log in my watch;
// it's only on the main user interface"): the last messages, a line to type in and a keyboard to type it with, drawn
// on one of the watch's panels and pressed with the controller's ray like its other buttons.
const ROWS = {
  abc: ['qwertyuiop', 'asdfghjkl', '⇧zxcvbnm⌫', ['123', ',', 'space', '.', 'Send']],
  num: ['1234567890', '-/:;()$&@"', "#=+?!'*_%⌫", ['abc', ',', 'space', '.', 'Send']],
};

function wrap(g, text, w) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      const t = line ? `${line} ${word}` : word;
      if (g.measureText(t).width > w && line) { out.push(line); line = word; } else line = t;
    }
    out.push(line);
  }
  return out;
}

// Each speaker's own colour: you in cyan, each agent its own, the same every time.
const COLOURS = ['#FBBF24', '#A78BFA', '#34D399', '#F472B6', '#FB923C', '#60A5FA'];
function speakerColour(name, you) {
  if (you) return '#22D3EE';
  let h = 0; for (const c of name.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLOURS[h % COLOURS.length];
}

export class ChatPad {
  // log(): [{ role: 'user' | 'agent', text }], oldest first (a meeting's lines start with the speaker's name);
  // send(text): hands the line to the chat.
  constructor({ log, send, agent, speakers }) {
    Object.assign(this, { log, send, agent, speakers, text: '', shift: false, mode: 'abc', sent: 0, back: 0 });
  }

  press(key) {
    if (key === '⌫') this.text = this.text.slice(0, -1);
    else if (key === '⇧') this.shift = !this.shift;
    else if (key === '123') this.mode = 'num';
    else if (key === 'abc') this.mode = 'abc';
    else if (key === 'space') this.text += ' ';
    else if (key === 'Send') {
      const t = this.text.trim();
      if (t) { this.send(t); this.sent++; this.text = ''; }
    } else { this.text += this.shift ? key.toUpperCase() : key; this.shift = false; }
    this.text = this.text.slice(0, 500);
  }

  // Redrawn when any of the last lines changes (#4784 744/745 "way behind on the dialogue": the page keeps only its
  // last messages, so their count stopped changing and the panel was never redrawn).
  stamp(hover) {
    const l = this.log();
    return JSON.stringify([this.text, this.shift, this.mode, this.back, l.slice(-3).map((m) => `${m.role}${m.text}`), hover]);
  }

  // Who said it: the owner, or the speaker named at the line's head in a meeting ("Name: ..."), else the agent.
  who(m) {
    if (m.role === 'user') return { name: 'You', text: m.text };
    const named = /^([^:\n]{1,32}):\s+([\s\S]*)$/.exec(m.text), known = (this.speakers?.() || []).map((n) => n.toLowerCase());
    return named && known.includes(named[1].trim().toLowerCase()) ? { name: named[1].trim(), text: named[2] } : { name: this.agent?.() || 'Agent', text: m.text };
  }

  // Draws it; the keys and the close button, each { x, y, w, h, label, fn }.
  draw(g, W, H, { color = '#7fe3ff', hover = '', close } = {}) {
    const buttons = [];
    g.clearRect(0, 0, W, H);
    g.fillStyle = 'rgba(4,7,13,0.92)'; g.beginPath(); g.roundRect(0, 0, W, H, 18); g.fill();
    g.strokeStyle = color; g.lineWidth = 2; g.stroke();
    // The bar: its name and the close.
    g.fillStyle = '#E6F6FF'; g.font = '600 28px system-ui, sans-serif'; g.textBaseline = 'middle'; g.textAlign = 'left';
    g.fillText(`Chat with ${this.agent?.() || 'the agent'}`, 20, 32);
    const x = { x: W - 66, y: 6, w: 56, h: 52, label: 'chat:close', fn: () => close?.() };
    buttons.push(x);
    g.fillStyle = hover === x.label ? color : 'rgba(127,227,255,0.12)'; g.beginPath(); g.roundRect(x.x, x.y, x.w, x.h, 10); g.fill();
    g.fillStyle = hover === x.label ? '#04070D' : '#E6F6FF'; g.textAlign = 'center'; g.fillText('✕', x.x + x.w / 2, x.y + x.h / 2);
    // The messages, newest at the bottom; each under its speaker's name in that speaker's colour (#4784 744: "very hard
    // to see who says what"), and scrolled back with ▲ ▼ beside them.
    const top = 64, bottom = 330, TW = W - 96;
    g.textAlign = 'left';
    const lines = [];
    for (const m of this.log().slice(-60)) {
      const { name, text } = this.who(m), col = speakerColour(name, m.role === 'user');
      lines.push({ text: name, name: true, col });
      g.font = '20px system-ui, sans-serif';
      for (const l of wrap(g, text, TW)) lines.push({ text: l, col });
    }
    const fit = Math.floor((bottom - top) / 23);
    const most = Math.max(0, lines.length - fit);
    this.back = Math.min(this.back, most);
    const end = lines.length - this.back;
    lines.slice(Math.max(0, end - fit), end).forEach((l, i) => {
      g.font = l.name ? '600 19px system-ui, sans-serif' : '20px system-ui, sans-serif';
      g.fillStyle = l.name ? l.col : '#E6EDF7';
      g.fillText(l.text, l.name ? 20 : 30, top + 12 + i * 23);
    });
    if (!lines.length) { g.font = '20px system-ui, sans-serif'; g.fillStyle = '#94A3B8'; g.fillText('No messages yet.', 20, top + 12); }
    const step = Math.max(1, fit - 2);
    for (const [k, sc] of [['▲', { y: top, dis: this.back >= most, go: () => { this.back = Math.min(most, this.back + step); } }], ['▼', { y: bottom - 56, dis: this.back === 0, go: () => { this.back = Math.max(0, this.back - step); } }]]) {
      const b = { x: W - 66, y: sc.y, w: 56, h: 56, label: `chat:${k === '▲' ? 'up' : 'down'}`, fn: sc.go };
      buttons.push(b);
      g.fillStyle = hover === b.label && !sc.dis ? color : `rgba(127,227,255,${sc.dis ? 0.04 : 0.12})`; g.beginPath(); g.roundRect(b.x, b.y, b.w, b.h, 10); g.fill();
      g.fillStyle = sc.dis ? '#475569' : hover === b.label ? '#04070D' : '#E6F6FF'; g.font = '600 26px system-ui, sans-serif'; g.textAlign = 'center'; g.fillText(k, b.x + b.w / 2, b.y + b.h / 2);
      g.textAlign = 'left';
    }
    if (this.back) { g.font = '16px system-ui, sans-serif'; g.fillStyle = '#94A3B8'; g.textAlign = 'center'; g.fillText('older', W - 38, top + 70); g.textAlign = 'left'; }
    // The line being typed.
    g.fillStyle = 'rgba(127,227,255,0.10)'; g.beginPath(); g.roundRect(14, 338, W - 28, 56, 10); g.fill();
    g.strokeStyle = color; g.lineWidth = 1.5; g.stroke();
    g.font = '24px system-ui, sans-serif'; g.fillStyle = '#E6F6FF';
    let shown = this.text;
    while (shown && g.measureText(`${shown}|`).width > W - 52) shown = shown.slice(1);
    g.fillText(`${shown}|`, 26, 366);
    // The keys.
    const rows = ROWS[this.mode], kh = 70, y0 = 404;
    rows.forEach((row, r) => {
      const keys = Array.isArray(row) ? row : [...row];
      const wide = (k) => (k === 'space' ? 4 : k === 'Send' ? 2 : k.length > 1 ? 1.5 : 1);
      const units = keys.reduce((t, k) => t + wide(k), 0), kw = (W - 20) / Math.max(units, 10);
      let kx = 10 + ((W - 20) - units * kw) / 2;
      for (const k of keys) {
        const b = { x: kx + 3, y: y0 + r * kh + 3, w: wide(k) * kw - 6, h: kh - 6, label: `key:${k}`, fn: () => this.press(k) };
        buttons.push(b);
        const lit = hover === b.label || (k === '⇧' && this.shift);
        g.fillStyle = lit ? color : k === 'Send' ? 'rgba(34,211,238,0.35)' : 'rgba(127,227,255,0.10)';
        g.beginPath(); g.roundRect(b.x, b.y, b.w, b.h, 8); g.fill();
        g.fillStyle = lit ? '#04070D' : '#E6F6FF'; g.font = `${k.length > 1 ? '600 22px' : '28px'} system-ui, sans-serif`; g.textAlign = 'center';
        g.fillText(k === 'space' ? 'space' : this.shift && k.length === 1 ? k.toUpperCase() : k, b.x + b.w / 2, b.y + b.h / 2);
        kx += wide(k) * kw;
      }
    });
    return buttons;
  }
}
