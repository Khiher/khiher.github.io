// Worst-case Viking Vengeance math: Viking waves vs a member city (or the alliance HQ).
// Wraps the vendored combat engine (lib/kingshot-sim, read-only) — nothing here changes its rules.
//
// WORST-CASE MODEL (all overridable through `assumptions`, see DEFAULT_ASSUMPTIONS)
//  - Losses accumulate: the garrison is never replenished between waves (wounded can't heal during
//    the event). Every city wave 1..throughWave is fought in order with whatever is left.
//  - Defender (role 'garrison' via fightSide()): the CITY OWNER's PlayerProfile leads every troop in
//    the city when assumptions.useOwnerProfile (default true) and a profile is given:
//      profile.stats  → side.stats (battle-report totals, statMode 'report'; a missing number falls
//                       back to defenderStatPct). profile.heroGear/stars are NOT added: report totals
//                       already include them.
//      profile.heroes → side.leaders (Guard Station heroes), handled by the engine's normal leader
//                       code: legendary = all expedition skills + widget skill (if widget level given),
//                       epic = first skill; lv[] missing → engine default (level 5). Unknown names are
//                       engine no-ops. Hero skills limited to rallies are skipped (role 'garrison').
//    Reinforcers' heroes are NEVER counted (no joiners) and reinforcers fight with the owner's stats.
//    No profile (or useOwnerProfile false) → defenderStatPct on atk/def/let/hp, no heroes.
//    Requirements are therefore PER CITY (memoized on a stable hash of profile stats + heroes);
//    troopValue is a profile-independent relative weight.
//    NO territory bonus by default (assumptions.territory = true turns it on); a city in alliance
//    territory may in reality get +10% atk/def, so the default is conservative.
//    TrueGold troop skills (TG3/5/8) stay ON: they belong to the troops, not to heroes.
//  - Vikings: tier = upper end of the wave's troop_tier ('T8-T9' → T9), TG0, stat bonus =
//    vikingStatPct, no heroes. Their inf/cav/arc split is unknown, so every wave is fought against
//    each candidate split in SPLITS and the worst one for the defender is kept (per wave: a split
//    that makes the wave fail beats one that doesn't; then most defender value lost; then fewest
//    Vikings killed). Picking per wave is conservative (the real split is fixed by the game).
//  - Mixed tiers inside one troop type use the engine's 'blend' mode (troop-weighted average
//    att/def, losses proportional across tiers), so a garrison's per-troop stats never change during
//    the chain and only its type totals shrink.
//  - Two rules per wave:
//    targetRule (planning target, default 'kill100'): what requiredValue* sizes for.
//      'kill100' — every wave is fully destroyed: the garrison wins outright (winner === 'defender',
//                  so killFrac = 1 with troops left; a draw/timeout does not count). Points scale
//                  with kill fraction, so this maximizes points.
//      'kill50'  — the garrison kills >= 50% of the wave's Vikings.
//    successRule (survival / game rule, default 'kill50'): reported per wave as `survived`.
//      'kill50'  — a wave counts as defended when >= 50% of its Vikings die (game rule).
//      'win'     — the garrison must win outright.
//    The engine always runs each fight to the end, so defender losses are those of the full fight
//    (conservative under 'kill50'). A city that fails survival twice is knocked out and not attacked
//    again; after one failure it keeps being attacked (simulateCity models this, and reports
//    killFrac so partial points can be estimated: owner points ≈ self_def × killFrac).
//  - assumeAllOnline (default true): Hero waves (7/14/17, target 'online') hit every city.
//    King waves (10/20, target 'hq') never hit a city; see hqRequiredValue.
//
// TROOP VALUE: additive approximation for the optimizer, calibrated with the engine (see VALUE_TABLE).
import { VV } from '../data/vv-levels.js';
import { prepareSide, simulate, attPerTroop } from '../../../lib/kingshot-sim/engine.js';
import { fightSide } from '../../../lib/kingshot-sim/roles.js';
import { HERO_DB } from '../../../lib/kingshot-sim/heroes-data.js';
import { TYPES, STAT_KEYS, tierId, tierStats, tgSkill, ARC_VOLLEY_CHANCE } from '../../../lib/kingshot-sim/db.js';

export const DEFAULT_ASSUMPTIONS = Object.freeze({
  throughWave: 19,
  vikingStatPct: 0,
  defenderStatPct: 0,
  safetyMargin: 1.10,
  assumeAllOnline: true,
  targetRule: 'kill100',   // 'kill100' | 'kill50' — what requiredValue sizes for
  successRule: 'kill50',   // 'kill50' | 'win'     — survival rule (game: >= 50% killed)
  territory: false,        // territory bonus for the defender (off = worst case)
  useOwnerProfile: true,   // city owner's report stats + Guard Station heroes lead the garrison
});
export const normAssumptions = a => ({ ...DEFAULT_ASSUMPTIONS, ...(a || {}) });

// Candidate Viking compositions [inf, cav, arc] as fractions.
export const SPLITS = [
  ['thirds', [1 / 3, 1 / 3, 1 / 3]],
  ['inf50', [0.5, 0.25, 0.25]], ['cav50', [0.25, 0.5, 0.25]], ['arc50', [0.25, 0.25, 0.5]],
  ['inf60', [0.6, 0.2, 0.2]], ['cav60', [0.2, 0.6, 0.2]], ['arc60', [0.2, 0.2, 0.6]],
  ['inf100', [1, 0, 0]], ['cav100', [0, 1, 0]], ['arc100', [0, 0, 1]],
];

const ZERO = { inf: 0, cav: 0, arc: 0 };
const total = n => n.inf + n.cav + n.arc;
const NO_HEROES = {}; // Vikings: no leaders, no joiners → buildSkills adds nothing

// Profile → { stats, leaders } actually used (null-safe), and a stable cache key for it.
function profileParts(profile, a) {
  const use = a.useOwnerProfile && profile && (profile.stats || profile.heroes);
  const stats = {}, leaders = {};
  for (const t of TYPES) {
    stats[t] = {};
    for (const k of STAT_KEYS) {
      const v = use ? profile.stats?.[t]?.[k] : undefined;
      stats[t][k] = v === '' || v == null || !Number.isFinite(+v) ? +a.defenderStatPct || 0 : +v;
    }
    const h = use ? profile.heroes?.[t] : null;
    if (h && h.hero) {
      const L = { hero: String(h.hero) };
      if (Array.isArray(h.lv)) L.lv = h.lv.map(x => +x || 0);
      if (h.widget != null && h.widget !== '') L.widget = +h.widget || 0;
      leaders[t] = L;
    }
  }
  return { stats, leaders };
}
export function profileKey(profile, assumptions) {
  const a = normAssumptions(assumptions);
  const { stats, leaders } = profileParts(profile, a);
  return JSON.stringify([TYPES.map(t => STAT_KEYS.map(k => stats[t][k])),
    TYPES.map(t => leaders[t] ? [leaders[t].hero, leaders[t].lv || null, leaders[t].widget ?? null] : null)]);
}

function baseSide(tier, pct, territory) {
  const s = { atk: pct, def: pct, let: pct, hp: pct };
  return {
    tiers: { inf: tier, cav: tier, arc: tier },
    stats: { inf: { ...s }, cav: { ...s }, arc: { ...s } },
    statMode: 'report', leaderPreset: 'none', leaders: {},
    leaderTroops: { ...ZERO }, joiners: [], cap: 0, territory: !!territory,
  };
}

export function levelData(level) {
  const L = VV.levels[level - 1];
  if (!L) throw new Error(`Unknown Viking Vengeance level ${level}`);
  return L;
}
export function waveData(level, wave) {
  const w = levelData(level).waves.find(x => x.wave === wave);
  if (!w) throw new Error(`Unknown wave ${wave} at level ${level}`);
  return w;
}
// 'T8-T9' → 'T9', 'T4' → 'T4'
export function vikingTier(troopTier) {
  const nums = String(troopTier).match(/\d+/g);
  if (!nums) throw new Error(`Bad troop_tier "${troopTier}"`);
  return `T${Math.max(...nums.map(Number))}`;
}

function splitTroops(n, f) {
  const out = { inf: Math.floor(n * f[0]), cav: Math.floor(n * f[1]), arc: Math.floor(n * f[2]) };
  let rest = n - total(out);
  for (const t of TYPES) if (rest > 0 && f[TYPES.indexOf(t)] > 0) { out[t] += rest; rest = 0; }
  return out;
}

// Candidate Viking armies for one wave (worst-case splits).
export function vikingWaveSide(level, wave, opts = {}) {
  const w = waveData(level, wave);
  const tier = vikingTier(w.troop_tier);
  return SPLITS.map(([name, f]) => ({ name, split: f, troops: splitTroops(w.troops, f), tiers: { inf: tier, cav: tier, arc: tier } }));
}

// Prepared engine sides per (level, wave, vikingStatPct).
const vikingCache = new Map();
function vikingPrepared(level, wave, pct) {
  const key = `${level}|${wave}|${pct}`;
  let v = vikingCache.get(key);
  if (!v) {
    v = vikingWaveSide(level, wave).map(c => ({
      name: c.name, troops: c.troops,
      A: prepareSide(fightSide(baseSide(c.tiers.inf, pct, false), 'rally'), NO_HEROES, c.troops),
    }));
    vikingCache.set(key, v);
  }
  return v;
}

// City waves in order (King/HQ waves never hit cities; Hero waves only if online is assumed).
export function cityWaves(level, { throughWave = DEFAULT_ASSUMPTIONS.throughWave, assumeAllOnline = DEFAULT_ASSUMPTIONS.assumeAllOnline, online = false } = {}) {
  return levelData(level).waves.filter(w => w.wave <= throughWave && w.target_kind !== 'hq'
    && (w.target_kind === 'all' || (w.target_kind === 'online' && (assumeAllOnline || online))));
}

// ---------- defender preparation ----------
const rowTierId = r => tierId(+String(r.tier).replace(/^T/, ''), +r.tg || 0);

function rowsToMix(rows) {
  const mix = { inf: {}, cav: {}, arc: {} }, troops = { ...ZERO };
  for (const r of rows || []) {
    const c = +r.count || 0;
    if (c <= 0 || !TYPES.includes(r.type)) continue;
    const id = rowTierId(r);
    if (!tierStats(id)) throw new Error(`No stats for tier ${r.tier} TG${r.tg || 0}`);
    mix[r.type][id] = (mix[r.type][id] || 0) + c;
    troops[r.type] += c;
  }
  return { mix, troops };
}

function prepareDefender(rows, a, profile) {
  const { mix, troops } = rowsToMix(rows);
  const side = baseSide('T10', 0, a.territory);
  const { stats, leaders } = profileParts(profile, a);
  side.stats = stats;
  side.leaders = leaders;
  const D = prepareSide(fightSide(side, 'garrison'), HERO_DB, troops, mix);
  // value per troop of each type (for "most value lost" when ranking splits)
  const vpt = {};
  for (const t of TYPES) {
    let v = 0, n = 0;
    for (const [id, c] of Object.entries(mix[t])) { const p = parseId(id); v += troopValue(t, p.tier, p.tg) * c; n += c; }
    vpt[t] = n ? v / n : 0;
  }
  return { D, troops, vpt };
}
const parseId = id => { const m = /^T(\d+)(?:-TG(\d))?$/.exec(id); return { tier: +m[1], tg: +(m[2] || 0) }; };

// One wave vs the current garrison: all candidate splits, keep the worst for the defender.
function fightWave(prep, troops, level, wave, a) {
  let worst = null;
  for (const v of vikingPrepared(level, wave, a.vikingStatPct)) {
    const r = simulate(v.A, { ...prep.D, troops }, { mode: 'expected' });
    const vStart = total(v.troops);
    const killFrac = vStart > 0 ? Math.min(1, r.lost[0] / vStart) : 1;
    const won = r.winner === 'defender';
    const met = a.targetRule === 'kill50' ? killFrac >= 0.5 : won;
    const survived = a.successRule === 'win' ? won : killFrac >= 0.5;
    const left = r.remaining[1];
    let lostValue = 0;
    for (const t of TYPES) lostValue += (troops[t] - left[t]) * prep.vpt[t];
    const cand = { name: v.name, met, survived, killFrac, winner: r.winner, left, lostValue, defLost: total(troops) - total(left), vikingTroops: vStart };
    if (!worst || worse(cand, worst)) worst = cand;
  }
  return worst;
}
const worse = (x, y) => x.met !== y.met ? !x.met
  : x.survived !== y.survived ? !x.survived
  : Math.abs(x.lostValue - y.lostValue) > 1e-9 ? x.lostValue > y.lostValue : x.killFrac < y.killFrac;

function scaleRows(rows, start, left) {
  // Remaining TroopRows: each type shrinks proportionally across its tiers (blend mode),
  // rounded with largest remainders so per-type totals match the engine.
  const out = rows.map(r => ({ ...r }));
  for (const t of TYPES) {
    const idx = out.map((r, i) => i).filter(i => out[i].type === t && (+out[i].count || 0) > 0);
    if (!idx.length) continue;
    const f = start[t] > 0 ? left[t] / start[t] : 0;
    const target = Math.round(left[t]);
    const exact = idx.map(i => (+out[i].count) * f);
    const fl = exact.map(Math.floor);
    let rest = target - fl.reduce((s, x) => s + x, 0);
    const order = exact.map((x, k) => [x - fl[k], k]).sort((p, q) => q[0] - p[0]);
    for (const [, k] of order) { if (rest <= 0) break; fl[k]++; rest--; }
    idx.forEach((i, k) => { out[i].count = fl[k]; });
  }
  return out;
}

// Full chain for one city.
// opts.online: this city's owner is online (Hero waves hit it even if assumeAllOnline is false).
// opts.stopOnFail: stop at the first wave that misses targetRule (faster; used by the searches).
// -> { holds,        every wave met targetRule (default: fully destroyed)
//      survives,     every wave met successRule (default: >= 50% killed)
//      brokenAt,     first wave that missed targetRule (null if none)
//      failedAt,     first wave that missed successRule (null if none)
//      knockedOutAt, wave of the 2nd survival failure (city not attacked after it), else null
//      survivalFailures,
//      perWave:[{wave, worstSplit, met, survived, killFrac, vikingTroops, defStart, defLost, defLeft, defLeftByType}],
//      remaining: TroopRow[] }   troops left after the last wave fought
// ownerProfile: the city owner's PlayerProfile (optional).
export function simulateCity(defRows, level, assumptions, ownerProfile, opts = {}) {
  const a = normAssumptions(assumptions);
  const prep = prepareDefender(defRows, a, ownerProfile);
  const r = runCity(prep, level, a, opts);
  const { final, ...rest } = r;
  return { ...rest, remaining: scaleRows(defRows || [], prep.troops, final) };
}

function runCity(prep, level, a, opts = {}) {
  const waves = cityWaves(level, { ...a, online: !!opts.online });
  let troops = { ...prep.troops };
  const perWave = [];
  let survivalFailures = 0, brokenAt = null, failedAt = null, knockedOutAt = null;
  for (const w of waves) {
    const defStart = total(troops);
    let res;
    if (defStart <= 0) res = { name: null, met: false, survived: false, killFrac: 0, left: { ...ZERO }, defLost: 0, vikingTroops: w.troops };
    else res = fightWave(prep, troops, level, w.wave, a);
    troops = { ...res.left };
    perWave.push({
      wave: w.wave, worstSplit: res.name, met: res.met, survived: res.survived, killFrac: res.killFrac,
      vikingTroops: res.vikingTroops, defStart, defLost: res.defLost, defLeft: total(troops), defLeftByType: { ...troops },
    });
    if (!res.met && brokenAt == null) {
      brokenAt = w.wave;
      if (opts.stopOnFail) break;
    }
    if (!res.survived) {
      survivalFailures++;
      if (failedAt == null) failedAt = w.wave;
      if (survivalFailures >= 2) { knockedOutAt = w.wave; break; }
    }
  }
  return { holds: brokenAt == null, survives: survivalFailures === 0, brokenAt, failedAt, knockedOutAt, survivalFailures, perWave, final: troops };
}

// ---------- troop value ----------
// Defensive worth of one troop, normalized so one T10-TG0 troop = 1.0 (type-independent).
// Method (calibrated with the engine, not guessed):
//   VALUE_TABLE[tier][tg] = k(T10-TG0 thirds) / k(tier-TG thirds), where k(mix) is the smallest
//   scale of a balanced (1/3 inf, 1/3 cav, 1/3 arc) garrison of that one tier/TG that destroys every
//   city wave 1..19 at level 10 under DEFAULT_ASSUMPTIONS (requiredValueForMix). In words: "one
//   troop of this tier does the job of VALUE_TABLE T10-TG0 troops". Regenerate/verify with
//   calibrateTierValue(). Stability checked: the table is identical within ~0.3% at level 20, and
//   within ~2% with targetRule 'kill50' or defenderStatPct 100 / vikingStatPct 50, because the
//   engine's damage formula is scale-free.
//   It grows like (Attack × Health)^~0.65 between tiers (sqrt would be the naive Lanchester guess;
//   the engine's army factor makes quality count for more) and TG skills add ~6-12% per step.
//   Attack × Health is the same for inf/cav/arc of a tier in the sourced tables, so one value per
//   tier/TG is used for every type. Type balance is NOT captured: a garrison far from 1/3 each
//   (especially archer-heavy, since Vikings hit infantry first) can need more than its value says.
// Row = tier 1..11, columns = TG0..TG8.
export const VALUE_TABLE = {
  1: [0.0696, 0.0729, 0.0776, 0.0924, 0.0981, 0.1104, 0.1173, 0.1264, 0.1451],
  2: [0.1181, 0.1245, 0.1329, 0.1578, 0.1681, 0.1892, 0.2013, 0.2151, 0.2473],
  3: [0.1864, 0.1949, 0.2091, 0.2463, 0.2628, 0.2945, 0.3143, 0.3372, 0.3861],
  4: [0.2632, 0.2775, 0.2937, 0.3507, 0.3717, 0.4199, 0.4444, 0.4775, 0.5482],
  5: [0.3345, 0.3516, 0.3768, 0.4432, 0.4724, 0.5321, 0.5717, 0.6076, 0.7004],
  6: [0.4176, 0.4391, 0.4698, 0.5542, 0.5866, 0.6644, 0.7090, 0.7546, 0.8710],
  7: [0.5200, 0.5445, 0.5858, 0.6910, 0.7314, 0.8285, 0.8817, 0.9396, 1.0861],
  8: [0.6475, 0.6817, 0.7265, 0.8628, 0.9133, 1.0288, 1.0979, 1.1748, 1.3469],
  9: [0.8063, 0.8501, 0.9022, 1.0671, 1.1434, 1.2829, 1.3690, 1.4589, 1.6772],
  10: [1.0000, 1.0571, 1.1204, 1.3270, 1.4257, 1.5910, 1.7047, 1.8118, 2.0914],
  11: [1.2605, 1.3252, 1.4316, 1.6772, 1.7923, 2.0081, 2.1401, 2.2962, 2.6362],
};
export function troopValue(type, tier, tg = 0) {
  const tn = +String(tier).replace(/^T/, ''), g = +tg || 0;
  const v = VALUE_TABLE[tn]?.[g];
  if (v == null || !TYPES.includes(type)) throw new Error(`No troop value for ${type} T${tn} TG${g}`);
  return v;
}
// Re-derive one VALUE_TABLE entry with the engine (≈25 ms).
export function calibrateTierValue(tier, tg = 0, level = 10, assumptions) {
  const thirds = (t, g) => TYPES.map(type => ({ type, tier: `T${t}`, tg: g, count: 1 }));
  return requiredValueForMix(level, thirds(10, 0), assumptions).k / requiredValueForMix(level, thirds(tier, tg), assumptions).k;
}
export function rowsValue(rows) {
  let s = 0;
  for (const r of rows || []) if ((+r.count || 0) > 0) s += troopValue(r.type, r.tier, r.tg) * r.count;
  return s;
}

// Share of the kills each row makes (reinforcer points are split by kill share).
// Approximation of the engine's round-1 damage: a type's squad deals ∝ sqrt(n_type) × avg att
// (× archer volley, × TG "out" skill), and within a type the damage is split by count × att of
// each row's tier (blend mode). Counter bonuses depend on the unknown Viking split and are ignored.
// -> array aligned with rows (shares sum to 1; rows with no troops get 0).
export function killShare(rows) {
  const per = { inf: [], cav: [], arc: [] };
  (rows || []).forEach((r, i) => {
    const c = +r.count || 0;
    if (c <= 0 || !TYPES.includes(r.type)) return;
    const st = tierStats(rowTierId(r))[r.type];
    const sk = tgSkill(r.type, +r.tg || 0);
    const out = sk?.out ? 1 + sk.out.p * (sk.out.mult - 1) : 1;
    per[r.type].push({ i, c, w: c * attPerTroop(st.atk, 0, 0) * out });
  });
  const shares = new Array((rows || []).length).fill(0);
  let sum = 0;
  const typeDmg = {};
  for (const t of TYPES) {
    const n = per[t].reduce((s, x) => s + x.c, 0);
    const w = per[t].reduce((s, x) => s + x.w, 0);
    typeDmg[t] = n ? Math.sqrt(n) * (w / n) * (t === 'arc' ? 1 + ARC_VOLLEY_CHANCE : 1) : 0;
    sum += typeDmg[t];
  }
  if (!sum) return shares;
  for (const t of TYPES) {
    const w = per[t].reduce((s, x) => s + x.w, 0);
    for (const x of per[t]) shares[x.i] = typeDmg[t] / sum * x.w / w;
  }
  return shares;
}

// ---------- required amounts ----------
// Reference garrison for requiredValue: even thirds of T10-TG0 (value 1 per troop).
export const REFERENCE_ROWS = TYPES.map(type => ({ type, tier: 'T10', tg: 0, count: 1 }));

// Smallest k (relative tolerance tol) such that ok(k) is true. ok must be monotone.
function smallestK(ok, start, tol = 0.002) {
  let hi = Math.max(start, 1), lo = 0;
  let guard = 0;
  while (!ok(hi)) { lo = hi; hi *= 2; if (++guard > 60) return Infinity; }
  while (hi - lo > tol * hi) {
    const mid = lo > 0 ? Math.sqrt(lo * hi) : hi / 2;
    if (mid - lo < 1e-9) break;
    if (ok(mid)) hi = mid; else lo = mid;
  }
  return hi;
}

const keyOf = (level, a, profile, extra = '') => `${level}|${a.throughWave}|${a.vikingStatPct}|${a.assumeAllOnline}|${a.targetRule}|${a.territory}|${profileKey(profile, a)}|${extra}`;

// Scale factor k such that k × rows just holds every city wave (no safety margin).
// -> { k, value: k × rowsValue(rows), required: value × safetyMargin }
const mixCache = new Map();
export function requiredValueForMix(level, rows, assumptions, ownerProfile) {
  const a = normAssumptions(assumptions);
  const key = keyOf(level, a, ownerProfile, JSON.stringify(rows.map(r => [r.type, r.tier, r.tg || 0, r.count])));
  let k = mixCache.get(key);
  if (k == null) {
    const base = rowsToMix(rows);
    const prep = prepareDefender(rows, a, ownerProfile);   // per-troop stats don't depend on k (blend mode)
    const n0 = total(base.troops);
    if (!n0) return { k: Infinity, value: Infinity, required: Infinity };
    const lastWave = cityWaves(level, a).at(-1);
    const guess = lastWave ? lastWave.troops / n0 : 1;
    k = smallestK(kk => {
      const p = { ...prep, troops: { inf: base.troops.inf * kk, cav: base.troops.cav * kk, arc: base.troops.arc * kk } };
      return runCity(p, level, a, { stopOnFail: true }).holds;
    }, guess);
    mixCache.set(key, k);
  }
  const value = k * rowsValue(rows);
  return { k, value, required: value * a.safetyMargin };
}

// Min total value a city garrison needs so every wave 1..throughWave meets targetRule (default:
// fully destroyed), losses accumulating (includes safetyMargin).
// In T10-TG0-equivalent troops (balanced thirds reference garrison), led by ownerProfile (optional).
// Memoized per level + assumptions + profile hash. Compare with effectiveValue(rows) (or
// rowsValue(rows) for a roughly balanced garrison).
export function requiredValue(level, assumptions, ownerProfile) {
  return requiredValueForMix(level, REFERENCE_ROWS, assumptions, ownerProfile).required;
}

// Value needed to beat a King wave (10 or 20) at the HQ: single fight, same worst case and
// targetRule (kill100 by default), balanced T10 reference garrison, includes safetyMargin. Memoized.
const hqCache = new Map();
// leaderProfile: profile of the player assumed to lead the HQ garrison (optional).
export function hqRequiredValue(level, wave, assumptions, leaderProfile) {
  const a = normAssumptions(assumptions);
  const w = waveData(level, wave);
  if (w.target_kind !== 'hq') throw new Error(`Wave ${wave} is not a King (HQ) wave`);
  const key = keyOf(level, a, leaderProfile, `hq${wave}`);
  let k = hqCache.get(key);
  if (k == null) {
    const prep = prepareDefender(REFERENCE_ROWS, a, leaderProfile);
    k = smallestK(kk => fightWave(prep, { inf: kk, cav: kk, arc: kk }, level, wave, a).met, w.troops / 3);
    hqCache.set(key, k);
  }
  return k * rowsValue(REFERENCE_ROWS) * a.safetyMargin;
}

// ---------- type-balance correction ----------
// How much more a garrison of the given inf/cav/arc shares needs than a balanced one (T10-TG0,
// default assumptions, level 10; identical within 0.2% at level 20). Grid step 0.1:
// COMPOSITION_GRID[i][j] = factor for inf = i/10, cav = j/10, arc = 1 - inf - cav.
// Measured with requiredValueForMix. Best ≈ 0.94 (inf 50%, cav 20%, arc 30%); pure types need
// 1.8–2.4×, because Vikings always hit infantry first and counters go unanswered.
export const COMPOSITION_GRID = [
  [2.131, 2.014, 1.9, 1.778, 1.67, 1.591, 1.536, 1.489, 1.477, 1.574, 1.795],
  [1.67, 1.511, 1.416, 1.354, 1.315, 1.271, 1.244, 1.245, 1.358, 1.519],
  [1.424, 1.257, 1.199, 1.142, 1.133, 1.101, 1.108, 1.219, 1.343],
  [1.26, 1.105, 1.051, 1.025, 1.021, 1.025, 1.131, 1.214],
  [1.17, 1.004, 0.967, 0.969, 0.985, 1.079, 1.134],
  [1.122, 0.963, 0.938, 0.971, 1.04, 1.067],
  [1.11, 0.95, 0.972, 1.032, 1.037],
  [1.153, 1.029, 1.053, 1.036],
  [1.382, 1.147, 1.067],
  [1.867, 1.178],
  [2.356],
];
const gridAt = (i, j) => COMPOSITION_GRID[i][j];
// Factor for value shares {inf, cav, arc} (any scale), barycentric interpolation on the grid.
export function compositionFactor(rowsOrShares) {
  let sh = rowsOrShares;
  if (Array.isArray(rowsOrShares)) {
    sh = { ...ZERO };
    for (const r of rowsOrShares) if ((+r.count || 0) > 0 && TYPES.includes(r.type)) sh[r.type] += troopValue(r.type, r.tier, r.tg) * r.count;
  }
  const tot = total(sh);
  if (!(tot > 0)) return Infinity;
  const x = Math.min(10, 10 * sh.inf / tot), y = Math.min(10 - x, 10 * sh.cav / tot);
  let i0 = Math.min(9, Math.floor(x)), j0 = Math.floor(y);
  if (i0 + j0 > 9) j0 = 9 - i0;
  const fx = x - i0, fy = y - j0;
  const f = fx + fy <= 1 || i0 + j0 + 2 > 10 ? gridAt(i0, j0) * (1 - fx - fy) + gridAt(i0 + 1, j0) * fx + gridAt(i0, j0 + 1) * fy
    : gridAt(i0 + 1, j0 + 1) * (fx + fy - 1) + gridAt(i0, j0 + 1) * (1 - fx) + gridAt(i0 + 1, j0) * (1 - fy);
  return f / THIRDS_FACTOR;   // balanced thirds (the requiredValue reference) = exactly 1
}
let THIRDS_FACTOR = 1;
THIRDS_FACTOR = compositionFactor({ inf: 1, cav: 1, arc: 1 });
// rowsValue corrected for type balance: compare this with requiredValue (better than rowsValue
// when garrisons can be lopsided). Still an approximation: re-check with simulateCity.
export function effectiveValue(rows) {
  const v = rowsValue(rows);
  return v > 0 ? v / compositionFactor(rows) : 0;
}

export function clearCaches() { mixCache.clear(); hqCache.clear(); vikingCache.clear(); }
