// Game database, sourced from kingshotsim.com methodology pages
// (damage-formula, skillmod, stat-bonuses, rally-and-troops).
// Confidence grades from the source: C = confirmed, P = probable, S = speculative.

export const TYPES = ['inf', 'cav', 'arc'];
export const TYPE_NAMES = { inf: 'Infantry', cav: 'Cavalry', arc: 'Archer' };

// Stats in the in-game order. Display order only: saved stats are keyed by name.
export const STAT_KEYS = ['atk', 'def', 'let', 'hp'];
export const STAT_NAMES = { atk: 'Attack', def: 'Defense', let: 'Lethality', hp: 'Health' };

// Base Lethality = base Defense = 10 for every tier and type (C).
export const BASE_LET = 10;
export const BASE_DEF = 10;

// Real engine base stats (not the training-panel placeholders). Only Attack and Health vary.
// Row = [inf atk, inf hp, cav atk, cav hp, arc atk, arc hp].
// Sources
//  - kingshotsim.com/rally-and-troops: T6, T9, T10, T10 TG1-5 (confirmed there), T11 (probable).
//  - Absy's open-source simulator, same author as kingshotsim (MIT):
//    github.com/Absyyyyyyy/ksbattlehelp_public @463dba7, kingshot_sim/data/reference.py:
//    T1-T5, T7, T8 and TG_MULT. Its parser reads the old id "T10.3" as tier 10, TG 3.
//  - Cross-check: github.com/ReubeyWynne/kingslop @2a45c2f, js/battle-engine.js, a table labelled
//    by tier and TG (T1-T11, TG0-5). All 66 TG0 cells match, and all 396 cells are within 1 point.
// Both lineages go back to State of Survival data, so they are not fully independent.
const TG0_STATS = {
  1: [63, 189, 189, 63, 252, 47],        2: [94, 283, 283, 94, 378, 71],
  3: [132, 397, 397, 132, 529, 99],      4: [172, 516, 516, 172, 688, 129],
  5: [206, 619, 619, 206, 825, 155],     6: [243, 730, 730, 243, 974, 183],
  7: [287, 862, 862, 287, 1149, 215],    8: [339, 1017, 1017, 339, 1356, 254],
  9: [400, 1200, 1200, 400, 1600, 300],  10: [472, 1416, 1416, 472, 1888, 354],
  11: [566, 1699, 1699, 566, 2266, 390],
};
const T10_TG_STATS = { // published values, used instead of TG_MULT
  1: [491, 1473, 1473, 491, 1964, 368],
  2: [515, 1546, 1546, 515, 2062, 387],
  3: [541, 1624, 1624, 541, 2165, 406],
  4: [568, 1705, 1705, 568, 2273, 426],
  5: [597, 1790, 1790, 597, 2387, 448],
};
// TG1-5 reproduce the labelled table to within 1 point. TG6-8 are in Absy's code only, with no
// stated basis (they continue at about 5% a step).
export const TG_MULT = [1, 1.04, 1.092, 1.147, 1.204, 1.265, 1.328, 1.395, 1.464];
export const TIERS = Object.keys(TG0_STATS).map(Number);
export const TG_LEVELS = TG_MULT.map((_, tg) => tg);

// Troop ids. Exactly one canonical id per troop, used in side.tiers, row tiers and saved mixes:
//   'T10'                 exact tier at TG0          'T10-TG3'  exact tier at TG3
//   'L8.4' / 'L10-TG2'    AVERAGE level shown in a battle report (not a tier), optional TG badge
// The old ids 'T10.1'..'T10.5' meant T10 at TG1-5, not "Lv. 10.1". They still work as aliases.
export const tierId = (tier, tg = 0) => `T${tier}${tg ? `-TG${tg}` : ''}`;
export const levelId = (level, tg = 0) => `L${+(+level).toFixed(2)}${tg ? `-TG${tg}` : ''}`;
export function parseTier(id) {
  const old = /^T10\.([1-5])$/.exec(id);
  if (old) return { level: 10, tg: +old[1], avg: false };
  const m = /^([TL])(\d+(?:\.\d+)?)(?:-TG([1-8]))?$/.exec(id);
  if (!m || (m[1] === 'T' && m[2].includes('.'))) return null;
  return { level: +m[2], tg: +(m[3] || 0), avg: m[1] === 'L' };
}

// Every exact tier × TG, lowest rank first. conf: 'confirmed' | 'probable' | 'derived'.
export const TROOP_TIERS = {};
for (const tier of TIERS) for (const tg of TG_LEVELS) {
  const given = tg === 0 ? TG0_STATS[tier] : tier === 10 ? T10_TG_STATS[tg] : null;
  const v = given || TG0_STATS[tier].map(x => Math.round(x * TG_MULT[tg]));
  const conf = !given ? 'derived' : tier === 6 || tier === 9 || tier === 10 ? 'confirmed' : 'probable';
  const note = given ? '' : tg <= 5 ? 'TG0 × TG multiplier, within 1 point of a second table'
    : 'TG0 × TG6-8 multiplier: one source, no stated basis';
  TROOP_TIERS[tierId(tier, tg)] = {
    inf: { atk: v[0], hp: v[1] }, cav: { atk: v[2], hp: v[3] }, arc: { atk: v[4], hp: v[5] }, tg, conf, note,
  };
}
export const TIER_NAMES = Object.keys(TROOP_TIERS);

// Stats of any id (old aliases and average levels included), or null if it isn't supported.
// An average level is a straight line between the two nearest tiers at the same TG. That is an
// approximation: 8.4 can be many different mixes, and average stats ≠ stats of the average.
const levelCache = new Map();
export function tierStats(id) {
  const p = parseTier(id);
  if (!p) return null;
  if (!p.avg) return TROOP_TIERS[tierId(p.level, p.tg)] || null;
  const key = levelId(p.level, p.tg);
  if (levelCache.has(key)) return levelCache.get(key);
  const lo = TROOP_TIERS[tierId(Math.floor(p.level), p.tg)], hi = TROOP_TIERS[tierId(Math.ceil(p.level), p.tg)];
  if (!lo || !hi) return null;
  const f = p.level - Math.floor(p.level);
  const out = { tg: p.tg, conf: 'approx', avg: true, note: 'average level: the real tier mix is unknown' };
  for (const t of TYPES) out[t] = { atk: lo[t].atk * (1 - f) + hi[t].atk * f, hp: lo[t].hp * (1 - f) + hi[t].hp * f };
  levelCache.set(key, out);
  return out;
}
export function canonTier(id) {
  if (!tierStats(id)) return null;
  const p = parseTier(id);
  return p.avg ? levelId(p.level, p.tg) : tierId(p.level, p.tg);
}
// Batch order for "strongest / weakest first": tier first, then TG. So T11 at TG0 ranks above T10
// at TG5 (same order as before), although its stats are lower: "highest tier first" is a rule
// about tiers. Kingshot doesn't publish the real order. An average level ranks by its number.
export const tierRank = id => { const p = parseTier(id); return p ? p.level * 100 + p.tg : -1; };
export const tierLabel = id => {
  const p = parseTier(id);
  return !p ? String(id) : p.avg ? `avg Lv ${p.level.toFixed(1)}${p.tg ? ` TG${p.tg}` : ''} ≈` : tierId(p.level, p.tg).replace('-', ' ');
};

// Battle report {level, tg} for ONE type → an id to store in side.tiers[type] (or a row's tiers).
// tg null / '' = no badge, read as TG0. Never falls back to a different tier.
//   → { ok: true, id, stats, approx: true, conf, note } | { ok: false, unsupported: true, reason }
export function resolveLevel({ level, tg = null } = {}) {
  const no = reason => ({ ok: false, unsupported: true, reason });
  if (level === '' || level == null || !Number.isFinite(+level)) return no('no troop level');
  const g = tg === '' || tg == null ? 0 : +tg;
  if (!TG_LEVELS.includes(g)) return no(`TG ${tg} is not a whole number from 0 to ${TG_LEVELS.length - 1}`);
  const id = levelId(level, g);
  const stats = tierStats(id);
  if (!stats) return no(`level ${level} is outside the sourced tiers (T${TIERS[0]}-T${TIERS[TIERS.length - 1]})`);
  return { ok: true, id, stats, approx: true, conf: stats.conf, note: stats.note };
}

// TrueGold troop skills, unlocked by TG level (TG3, TG5 upgrade, TG8 extra). They come on top of
// Ambusher (bypass) and Volley below. No source gives a minimum troop tier for them.
// p = chance, mult = damage multiplier when it fires. out = damage dealt, in = damage taken.
// Sources: TG3 kingshotmastery.com castle-battle guide ("current in-game tooltip") + Absy
// troop_skills.py. TG5 and TG8: Absy + kingshotguide.org TG5-TG8 guide (which doesn't give the
// TG5 infantry and archer chances). TG8 infantry and archer extras only apply when the TG5 skill
// fires, and add to it (36 + 10 = 46%, 50 + 25 = 75%).
const TG_SKILLS = {
  inf: { name: 'Unyielding Shield', 3: { in: { p: 0.25, mult: 0.64 } }, 5: { in: { p: 0.375, mult: 0.64 } }, 8: { in: { p: 0.375, mult: 0.54 } } },
  cav: { name: 'Assault Lance', 3: { out: { p: 0.10, mult: 2 } }, 5: { out: { p: 0.15, mult: 2 } }, 8: { out: { p: 0.15, mult: 2 }, in: { p: 0.10, mult: 0.5 } } },
  arc: { name: 'Howling Wind', 3: { out: { p: 0.20, mult: 1.5 } }, 5: { out: { p: 0.30, mult: 1.5 } }, 8: { out: { p: 0.30, mult: 1.75 } } },
};
export const TG_SKILL_STEPS = [3, 5, 8];
export const TG_SKILL_CONF = { 3: 'confirmed', 5: 'probable', 8: 'probable' };
export const tgSkillName = t => TG_SKILLS[t].name;
export const tgSkill = (t, tg) => { const step = tg >= 8 ? 8 : tg >= 5 ? 5 : tg >= 3 ? 3 : 0; return step ? TG_SKILLS[t][step] : null; };
// TG8 also gives +4% infantry Defense / +4% archer Attack. Absy adds it as percentage points; the
// guide says "+4% base". Whether reports already include it is unknown.
export const tgStatBonus = (t, tg) => ({ atk: tg >= 8 && t === 'arc' ? 4 : 0, def: tg >= 8 && t === 'inf' ? 4 : 0 });

// Infantry > Cavalry > Archer > Infantry. +10% damage only, no defensive bonus (C).
export const COUNTERS = { inf: 'cav', cav: 'arc', arc: 'inf' };
export const TYPE_BONUS = 1.10;

// Targeting order: first available enemy line (C).
export const TARGET_ORDER = ['inf', 'cav', 'arc'];

export const CAV_BYPASS_CHANCE = 0.20;   // Ambusher: hit archers directly (community figure)
export const ARC_VOLLEY_CHANCE = 0.10;   // double attack (community figure)
export const FATIGUE_PER_ROUND = 0.0001; // S: from SoS engine, off by default

// SkillMod op codes (skillmod page). Same op = additive, different ops = multiplicative.
export const OPS = {
  101: { family: 'DamageUp',       label: 'Lethality % (own)',            short: 'Lethality' },
  102: { family: 'DamageUp',       label: 'Attack % / Damage Up (own)',   short: 'Attack/Dmg' },
  103: { family: 'DamageUp',       label: 'Skill / extra damage % (own)', short: 'Skill dmg' },
  111: { family: 'DefenseUp',      label: 'Damage Taken Down (own)',      short: 'Dmg taken ↓' },
  112: { family: 'DefenseUp',      label: 'Defense % (own)',              short: 'Defense' },
  113: { family: 'DefenseUp',      label: 'Health % (own)',               short: 'Health' },
  201: { family: 'OppDamageDown',  label: 'Enemy Damage Dealt Down',      short: 'Enemy dmg ↓' },
  202: { family: 'OppDamageDown',  label: 'Enemy Attack % Down',          short: 'Enemy Atk ↓' },
  203: { family: 'OppDamageDown',  label: 'Enemy damage down (generic / "Lethality Down")', short: 'Enemy Let ↓' },
  211: { family: 'OppDefenseDown', label: 'Enemy Damage Taken Up',        short: 'Enemy dmg taken ↑' },
  212: { family: 'OppDefenseDown', label: 'Enemy Defense % Down',         short: 'Enemy Def ↓' },
};
export const OP_CODES = Object.keys(OPS).map(Number);
export const FAMILIES = ['DamageUp', 'OppDefenseDown', 'OppDamageDown', 'DefenseUp'];

// Leader trio presets: aggregate op sums for a full mythic kit in expected mode.
export const LEADER_PRESETS = {
  none:    { label: 'None / unknown', leaders: [], ops: {} },
  offense: { label: 'Offensive trio (Amadeus · Petra · Marlin)', leaders: ['Amadeus', 'Petra', 'Marlin'], slots: { inf: 'Amadeus', cav: 'Petra', arc: 'Marlin' },
             ops: { 101: 40, 102: 145, 211: 25, 111: 25, 203: 18 } },
  defense: { label: 'Defensive trio (Eric · Hilde · Jaeger)', leaders: ['Eric', 'Hilde', 'Jaeger'], slots: { inf: 'Eric', cav: 'Hilde', arc: 'Jaeger' },
             ops: { 102: 84.5, 111: 40, 112: 25, 113: 80, 202: 20, 203: 18 } },
};

export const MAX_SKILL_LEVEL = 5;
export const MAX_COUNTED_JOINERS = 4;
export const TERRITORY_BONUS = 10; // % Attack and Defense, B = A×(1+S)+S
