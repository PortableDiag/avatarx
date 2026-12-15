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

export class ChatPad {
  // log(): [{ role: 'user' | 'agent', text }], oldest first; send(text): hands the line to the chat.
  constructor({ log, send, agent }) {
    Object.assign(this, { log, send, agent, text: '', shift: false, mode: 'abc', sent: 0 });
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

  stamp(hover) {
    const l = this.log();
    return JSON.stringify([this.text, this.shift, this.mode, l.length, l.at(-1)?.text?.length || 0, hover]);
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
    // The last messages, newest at the bottom.
    const top = 64, bottom = 330;
    g.font = '20px system-ui, sans-serif'; g.textAlign = 'left';
    const lines = [];
    for (const m of this.log().slice(-12)) {
      const who = m.role === 'user' ? 'You' : this.agent?.() || 'Agent';
      for (const [k, l] of wrap(g, `${who}: ${m.text}`, W - 40).entries()) lines.push({ text: l, user: m.role === 'user', first: k === 0 });
    }
    const fit = Math.floor((bottom - top) / 24);
    lines.slice(-fit).forEach((l, i) => { g.fillStyle = l.user ? '#9fdcff' : '#E6F6FF'; g.fillText(l.text, 20, top + 12 + i * 24); });
    if (!lines.length) { g.fillStyle = '#94A3B8'; g.fillText('No messages yet.', 20, top + 12); }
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
