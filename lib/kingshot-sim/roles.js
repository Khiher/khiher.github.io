// Which job a side does, and safe copies between sides.
//
// side.role is 'rally' (attacking) or 'garrison' (defending). It always comes from where the
// side sits (its slot), never from the side it was copied from, a report or a file.

export const clone = o => JSON.parse(JSON.stringify(o));

// The side as it fights in a slot: role set, and the territory bonus for garrisons only.
// Shallow copy: the stored side (including a stored territory flag) isn't changed.
export function fightSide(side, role) {
  return { ...side, role, territory: role === 'garrison' && !!side.territory };
}

// Account-level fields: they describe the leader's account, not this march.
// Leader heroes, troops, joiners, capacity, territory and role stay with the destination.
// widgetInReport describes the report totals in `stats`, so it goes with them.
export const ACCOUNT_FIELDS = ['tiers', 'stats', 'statMode', 'heroOver', 'heroGear', 'passives', 'tgSkills', 'widgetInReport'];

export function copyAccount(from, to) {
  const out = clone(to);
  for (const k of ACCOUNT_FIELDS) if (from[k] !== undefined) out[k] = clone(from[k]);
  return out;
}

// Copy everything (deep copy, unknown fields included) into a slot that plays `role`.
// The destination keeps its own name and territory setting, because territory belongs to the
// building. Capacity isn't copied when the job changes: rally and garrison capacity are
// different limits.
export function copySetup(from, to, role) {
  const out = clone(from);
  out.name = to.name;
  out.territory = role === 'garrison' ? !!to.territory : false;
  if (from.role !== role) out.cap = to.cap ?? '';
  out.role = role;
  return out;
}

// ---------- merge a partial update into a side ----------
const isObj = v => v != null && typeof v === 'object' && !Array.isArray(v);
const blank = v => v == null || (typeof v === 'string' && v.trim() === '') || (typeof v === 'number' && !Number.isFinite(v));
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

// Deep merge that never lets a blank replace a value. Arrays merge by index, so a short array
// never deletes rows and holes or blanks keep what was there. Anything not mentioned is kept.
export function mergePatch(base, patch) {
  if (blank(patch)) return base;
  if (Array.isArray(patch)) {
    const out = Array.isArray(base) ? base.slice() : [];
    for (let i = 0; i < patch.length; i++) {
      const v = mergePatch(out[i], patch[i]);
      if (v !== undefined) out[i] = v;
    }
    return out;
  }
  if (isObj(patch)) {
    const out = isObj(base) ? { ...base } : {};
    for (const [k, v] of Object.entries(patch)) {
      if (UNSAFE.has(k)) continue;
      const m = mergePatch(out[k], v);
      if (m !== undefined) out[k] = m;
    }
    return out;
  }
  return patch;
}

// A new side = side + patch. `troops` is shorthand for the leader row's counts. The role can't be
// patched: the user picks the slot, and a report can't tell whose role is whose.
export function patchSide(side, patch) {
  const { role: _ignored, troops, ...rest } = patch || {};
  const merged = mergePatch(clone(side), clone(rest));
  if (troops) merged.leaderTroops = mergePatch(merged.leaderTroops, clone(troops));
  merged.role = side.role;
  return merged;
}
