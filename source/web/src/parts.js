// A gun's parts the owner can switch (the store's MAC-10, #3910 9359 and 9372): `weapon.attachments.<part>`
// {default, removable, node, sounds_when_on, clips_when_on, muzzle_socket_removed, muzzle_flash_scale_when_on}.
// A part is on by its definition's `default` until the owner switches it on the watch (the page's state `parts`:
// {prop: {part: on}}, the same on every screen). On, it changes the gun's sounds, the clips its holder plays
// (<stance>-<move>_smg in place of <stance>-<move>: each with its own fitted gun file) and its muzzle flash; off, a
// removable one's node is hidden and the round leaves from `muzzle_socket_removed`.
let picks = {};
export function setPicks(p) { picks = p && typeof p === 'object' ? p : {}; }
export const partsOf = (item) => Object.entries(item?.weapon?.attachments || {}).filter(([, a]) => a && typeof a === 'object');
// One the owner may switch: it comes off, or it changes the hold.
export const switchable = (a) => a?.removable === true || !!a?.clips_when_on;
export function partOn(prop, item, part) {
  const a = item?.weapon?.attachments?.[part];
  if (!a || typeof a !== 'object') return false;
  const c = picks[prop]?.[part];
  return typeof c === 'boolean' && switchable(a) ? c : a.default !== false;
}
export const onParts = (prop, item) => partsOf(item).filter(([k]) => partOn(prop, item, k)).map(([, a]) => a);
// The clip to play for `name` (weapon-<prop>-<stance>-<move>): a part that is on names another for its move, used
// when `has` it (the body's fit holds it); else `name`.
export function partClip(prop, item, name, has) {
  if (!name || !(name.startsWith(`weapon-${prop}-`) || name.startsWith(`bnb-weapon-${prop}-`))) return name;
  for (const a of onParts(prop, item)) {
    for (const [move, to] of Object.entries(a.clips_when_on || {})) {
      if (typeof to !== 'string' || !name.endsWith(`-${move}`)) continue;
      const c = name.slice(0, -move.length) + to;
      if (has(c)) return c;
    }
  }
  return name;
}
// A removable part's node shown or hidden on a gun's model (any copy of it: the plain one, a body's fitted one).
// A folding part (the MAC-10's wire stock, kind folding-stock) is not removable, but off it is folded (#4784 824, the
// owner: "the MAC-10 idle grip has the stock fully extended so it clips through the arm; it needs to have the stock
// collapsed"): its <node>_folded shown in its place when the model has one, else the extended one hidden.
export function showParts(prop, item, root) {
  if (!root) return;
  for (const [k, a] of partsOf(item)) {
    if (typeof a.node !== 'string') continue;
    const folds = a.removable !== true && /fold/i.test(String(a.kind || ''));
    if (a.removable !== true && !folds) continue;
    const on = partOn(prop, item, k);
    root.traverse((o) => {
      if (o.name === a.node && o.visible !== on) o.visible = on;
      if (folds && o.name === `${a.node}_folded` && o.visible !== !on) o.visible = !on;
    });
  }
}
// The muzzle socket's name: a part taken off may name the bare one.
export function muzzleName(prop, item) {
  for (const [k, a] of partsOf(item)) if (a.muzzle_socket_removed && !partOn(prop, item, k)) return a.muzzle_socket_removed;
  return 'muzzle';
}
// What the parts that are on make of the muzzle flash's size.
export function flashScale(prop, item) {
  return onParts(prop, item).reduce((s, a) => s * (typeof a.muzzle_flash_scale_when_on === 'number' ? a.muzzle_flash_scale_when_on : 1), 1);
}
