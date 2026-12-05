// Escape rooms (set.json adventure, "adventure/1", Bots & Borgs 0.89): a room played in steps. Groups show one state
// each (its nodes from either file, the group's other nodes hidden); turnables turn in steps about a pivot; each
// step fires once the steps it comes after are done and its `do` happens: a turn matching every position, a use of
// its node, a take of its node (into the agent's hand), or a place of the held node on another. A step's `sets`
// switches groups; the solved step ends it. The owner acts by pointing (click, tap, trigger); the agent by using a
// mark (avatar_use) or picking up (avatar_grab). Hints: the next step's on request, a clue's when pointed at.

export class Adventure {
  // hooks: { set, say(text), tell(text), grab(node), place(node, on) }
  constructor(hooks) {
    this.h = hooks;
    this.a = null;
  }

  get on() { return !!this.a; }

  start(doc) {
    this.a = doc?.adventure && Array.isArray(doc.adventure.steps) ? doc.adventure : null;
    this.groups = {}; this.turns = {}; this.done = new Set(); this.held = null; this.solved = false; this.id = doc?.id || null;
    if (!this.a) return;
    for (const g of this.a.groups || []) this.show(g.id, g.start);
    for (const t of this.a.turnables || []) { this.turns[t.node] = t.start || 0; this.h.set.turnTo(t.node, this.turns[t.node]); }
    if (this.a.intro) this.h.say(`${this.a.title ? this.a.title + ': ' : ''}${this.a.intro}`);
  }

  show(id, state) {
    const g = (this.a?.groups || []).find((x) => x.id === id);
    if (!g || !g.states?.[state]) return;
    this.groups[id] = state;
    const all = new Set(Object.values(g.states).flatMap((s) => s.show || []));
    for (const n of all) for (const o of this.h.set.nodesNamed(n)) o.visible = false;
    for (const n of g.states[state].show || []) for (const o of this.h.set.nodesNamed(n)) o.visible = true;
  }

  pending() { return (this.a?.steps || []).filter((s) => !this.done.has(s.id) && (s.after || []).every((x) => this.done.has(x))); }

  hint() {
    if (!this.a) return null;
    if (this.solved) return this.a.solved?.text || 'Solved.';
    return this.pending()[0]?.hint || null;
  }

  clue(node) { return (this.a?.clues || []).find((c) => c.node === node)?.hint || null; }

  // The thing a point landed on, by its name and its parents' (a ring is a child of the dial): what the room does.
  pointed(names) {
    if (!this.a || this.solved) return false;
    for (const n of names) {
      if (this.turns[n] !== undefined) { this.turn(n); return true; }
      if (this.use(n)) return true;
    }
    return false;
  }

  turn(node) {
    const t = (this.a?.turnables || []).find((x) => x.node === node);
    if (!t) return false;
    this.turns[node] = ((this.turns[node] || 0) + 1) % (t.positions || 8);
    this.h.set.turnTo(node, this.turns[node]);
    for (const s of this.pending()) if (s.do?.type === 'turn' && Object.entries(s.do.to || {}).every(([n, p]) => this.turns[n] === p)) this.fire(s);
    return true;
  }

  // A use, a take or a place on that node, whichever step is waiting for it.
  use(node) {
    for (const s of this.pending()) {
      const d = s.do || {};
      if (d.type === 'use' && d.node === node) { this.fire(s); return true; }
      if (d.type === 'take' && d.node === node) { this.h.grab(node); this.held = node; this.fire(s); return true; }
      if (d.type === 'place' && d.on === node && this.held === d.node) { this.h.place(d.node, node); this.held = null; this.fire(s); return true; }
    }
    return false;
  }

  // The agent used a mark: the waiting step at that mark, when it is something a hand does there.
  atMark(mark) {
    if (!this.a || this.solved) return false;
    const s = this.pending().find((x) => x.mark === mark && ['use', 'take', 'place'].includes(x.do?.type));
    if (!s) return false;
    return this.use(s.do.type === 'place' ? s.do.on : s.do.node);
  }

  // The agent picked a thing up (avatar_grab): a take step waiting for it is done.
  took(node) {
    const s = this.pending().find((x) => x.do?.type === 'take' && x.do.node === node);
    if (!s) return false;
    this.held = node; this.fire(s);
    return true;
  }

  fire(s) {
    if (this.done.has(s.id)) return;
    this.done.add(s.id);
    for (const [g, st] of Object.entries(s.sets || {})) this.show(g, st);
    if (this.a.solved?.step === s.id) {
      this.solved = true;
      this.h.say(this.a.solved.text || 'Solved!');
      this.h.tell(`The escape room is solved: ${this.a.solved.text || ''}`);
      return;
    }
    const next = this.pending()[0];
    this.h.tell(`Escape room: step "${s.id}" is done.${next ? ` What is left next: ${next.hint || next.id}` : ''}`);
  }

  snapshot() {
    return { on: this.on, id: this.id, groups: { ...this.groups }, turns: { ...this.turns }, done: [...this.done], held: this.held, solved: this.solved, next: this.pending()[0]?.id || null };
  }
}
