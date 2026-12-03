// Troop helpers shared by the player and admin pages (and Node tests).
// TroopRow = { type: 'inf'|'cav'|'arc', tier: 'T1'..'T11', tg: 0..8, count: number }  (see docs/CONTRACTS.md)

export const TROOP_TYPES = [
  { key: 'inf', label: 'Infantry' },
  { key: 'cav', label: 'Cavalry' },
  { key: 'arc', label: 'Archer' },
];
export const TYPE_KEYS = TROOP_TYPES.map(t => t.key);
export const TIERS = Array.from({ length: 11 }, (_, i) => `T${i + 1}`);
export const TG_LEVELS = [0, 1, 2, 3, 4, 5, 6, 7, 8];
export const MAX_MARCHES = 6; // in-game maximum march queue
export const MAX_ROWS = 40;
export const MAX_COUNT = 1e8; // exclusive upper bound per row (matches firestore.rules)

export const typeLabel = key => (TROOP_TYPES.find(t => t.key === key) || { label: key }).label;
export const tierNum = tier => Number(String(tier).replace(/^T/i, '')) || 0;
/** TrueGold only exists for T10 and above. */
export const tgApplies = tier => tierNum(tier) >= 10;

const SUFFIX = { k: 1e3, m: 1e6, b: 1e9 };

/**
 * Parse a troop count typed by a human: "250k", "1.2m", "1,234", "12 345", "3.5K", 1500.
 * Commas/spaces/underscores are thousands separators. Returns a non-negative integer, or NaN if invalid.
 */
export function parseCount(input) {
  if (typeof input === 'number') return Number.isFinite(input) && input >= 0 ? Math.round(input) : NaN;
  if (input == null) return NaN;
  let s = String(input).trim().toLowerCase().replace(/[,_\s']/g, '');
  if (s === '') return NaN;
  let mult = 1;
  const last = s.slice(-1);
  if (SUFFIX[last]) { mult = SUFFIX[last]; s = s.slice(0, -1); }
  if (!/^\d*\.?\d+$|^\d+\.$/.test(s)) return NaN;
  const n = Number(s) * mult;
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : NaN;
}

/** 1234567 -> "1,234,567" */
export function formatCount(n) {
  if (!Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString('en-US');
}

/** 1250000 -> "1.25M", 250000 -> "250K", 999 -> "999" */
export function formatShort(n) {
  if (!Number.isFinite(n)) return '—';
  const a = Math.abs(n);
  const f = (v, s) => `${Number(v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2))}${s}`;
  if (a >= 1e9) return f(n / 1e9, 'B');
  if (a >= 1e6) return f(n / 1e6, 'M');
  if (a >= 1e3) return f(n / 1e3, 'K');
  return String(Math.round(n));
}

/** Normalize one row: valid type/tier, tg forced to 0 below T10, count as a non-negative int. */
export function normalizeRow(r) {
  const type = TYPE_KEYS.includes(r?.type) ? r.type : 'inf';
  const tier = TIERS.includes(String(r?.tier).toUpperCase()) ? String(r.tier).toUpperCase() : 'T1';
  let tg = Math.trunc(Number(r?.tg) || 0);
  tg = tgApplies(tier) ? Math.min(8, Math.max(0, tg)) : 0;
  let count = parseCount(r?.count);
  if (!Number.isFinite(count)) count = 0;
  count = Math.min(MAX_COUNT - 1, count);
  return { type, tier, tg, count };
}

export const rowKey = r => `${r.type}|${r.tier}|${r.tg || 0}`;

export function rowLabel(r) {
  return `${typeLabel(r.type)} ${r.tier}${tgApplies(r.tier) ? ` TG${r.tg || 0}` : ''}`;
}

/** Sort: type order, then highest tier, then highest TG. */
export function sortRows(rows) {
  return [...rows].sort((a, b) =>
    TYPE_KEYS.indexOf(a.type) - TYPE_KEYS.indexOf(b.type) ||
    tierNum(b.tier) - tierNum(a.tier) || (b.tg || 0) - (a.tg || 0));
}

/**
 * Normalize rows and merge duplicates (same type+tier+tg -> counts added). Rows with count 0 are dropped
 * unless keepZero is set (the editor keeps half-filled rows while typing).
 */
export function mergeRows(rows, { keepZero = false } = {}) {
  const map = new Map();
  for (const raw of rows || []) {
    const r = normalizeRow(raw);
    const k = rowKey(r);
    const prev = map.get(k);
    if (prev) prev.count = Math.min(MAX_COUNT - 1, prev.count + r.count);
    else map.set(k, { ...r });
  }
  return sortRows([...map.values()].filter(r => keepZero || r.count > 0));
}

/** Totals per type: { inf, cav, arc, total } */
export function totalsByType(rows) {
  const t = { inf: 0, cav: 0, arc: 0, total: 0 };
  for (const r of rows || []) {
    const c = Number(r.count) || 0;
    if (t[r.type] != null) t[r.type] += c;
    t.total += c;
  }
  return t;
}

export const totalTroops = rows => totalsByType(rows).total;

/** Short one-line description of a set of rows, e.g. "120K Infantry T10 TG3 + 80K Archer T9". */
export function describeRows(rows) {
  const list = sortRows((rows || []).filter(r => r.count > 0));
  if (!list.length) return 'no troops';
  return list.map(r => `${formatShort(r.count)} ${rowLabel(r)}`).join(' + ');
}

/** Validation problems for a player's troop rows (empty array = ok). */
export function validateRows(rows) {
  const errs = [];
  if (!Array.isArray(rows)) return ['Troops must be a list'];
  if (rows.length > MAX_ROWS) errs.push(`At most ${MAX_ROWS} troop rows`);
  for (const r of rows) {
    if (!Number.isInteger(r.count) || r.count < 0 || r.count >= MAX_COUNT) errs.push(`Bad count for ${rowLabel(r)}`);
  }
  return errs;
}
