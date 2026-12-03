// Kingshot rally combat engine, following kingshotsim.com/damage-formula:
//   damage = army_factor × att_per_troop_attacker / def_per_troop_target
//            × type_bonus × SkillMod × fatigue_factor / 100
//   deaths = ceil(damage)
import {
  TYPES, tierStats, canonTier, tierRank, tgSkill, tgStatBonus, BASE_LET, BASE_DEF, COUNTERS, TYPE_BONUS, TARGET_ORDER,
  CAV_BYPASS_CHANCE, ARC_VOLLEY_CHANCE, FATIGUE_PER_ROUND, OPS, FAMILIES,
  MAX_SKILL_LEVEL, MAX_COUNTED_JOINERS, TERRITORY_BONUS, LEADER_PRESETS,
} from './db.js';
import { HERO_STATS, WIDGETS, getHero, widgetStats, widgetStep } from './heroes-data.js';

// ---------- per-troop stats ----------
export function attPerTroop(baseAtk, atkPct, letPct) {
  return baseAtk * (1 + atkPct / 100) * BASE_LET * (1 + letPct / 100) / 100;
}
export function defPerTroop(baseHp, defPct, hpPct) {
  return BASE_DEF * (1 + defPct / 100) * baseHp * (1 + hpPct / 100) / 100;
}

// Territory garrison: B = A × (1 + S) + S on Attack and Defense.
export function territory(pct, S = TERRITORY_BONUS) {
  return pct * (1 + S / 100) + S;
}

// Leader hero names per slot (a kingshotsim preset brings its own trio).
export function leaderHeroes(side) {
  const preset = LEADER_PRESETS[side.leaderPreset];
  if (preset && preset.slots) return { ...preset.slots };
  return { inf: side.leaders?.inf?.hero || '', cav: side.leaders?.cav?.hero || '', arc: side.leaders?.arc?.hero || '' };
}

// Hero contribution to the visible stat bonuses of the leader's own troop class:
//   Expedition Attack/Defense % (hero stars) + exclusive gear Lethality/Health % + hero gear.
// Values come from side.heroOver[hero] (user edits) falling back to HERO_STATS (max star / max level).
// The gear part follows the slot's widget level (0 = nothing). Without a level (kingshotsim preset,
// or a side object that never set one) it's the level-10 value. heroOver always wins.
// Hero gear (side.heroGear[slot]) belongs to the slot, so it stays when the hero is swapped.
export function heroContribution(side, t, heroName = leaderHeroes(side)[t]) {
  const c = { atk: 0, def: 0, let: 0, hp: 0 };
  const g = side.heroGear?.[t] || {};
  for (const k of ['atk', 'def', 'let', 'hp']) c[k] += +g[k] || 0;
  if (!heroName) return c;
  const d = HERO_STATS[heroName] || { exp: 0, excl: { let: 0, hp: 0 } };
  const o = side.heroOver?.[heroName] || {};
  const exp = num(o.exp, d.exp);
  c.atk += exp; c.def += exp;
  const L = side.leaders?.[t];
  const lvl = !hasPreset(side) && L?.hero === heroName ? L.widget : null;
  const excl = lvl == null ? d.excl : widgetStats(heroName, lvl);
  c.let += num(o.exclLet, excl.let);
  c.hp += num(o.exclHp, excl.hp);
  return c;
}
const hasPreset = side => (LEADER_PRESETS[side.leaderPreset] || LEADER_PRESETS.none) !== LEADER_PRESETS.none;
const num = (v, dflt) => (v === '' || v == null || isNaN(+v)) ? dflt : +v;

// Account-wide passives (owned hero, even when not deployed): Helga +2%/star Atk & Def,
// Amadeus +3%/star Lethality & Health, all troop types.
export function passiveContribution(side) {
  const h = +side.passives?.helga || 0, a = +side.passives?.amadeus || 0;
  return { atk: 2 * h, def: 2 * h, let: 3 * a, hp: 3 * a };
}

// The stat bonuses that actually fight.
//   statMode 'report': side.stats are battle-report totals (heroes, gear, passives already inside).
//   statMode 'build':  side.stats are account bonuses without heroes; hero + passive parts are added.
export function effectiveStats(side) {
  const out = {};
  const build = side.statMode === 'build';
  const lead = leaderHeroes(side);
  const pas = build ? passiveContribution(side) : null;
  for (const t of TYPES) {
    const s = side.stats[t];
    const r = { atk: +s.atk || 0, def: +s.def || 0, let: +s.let || 0, hp: +s.hp || 0 };
    if (build) {
      const h = heroContribution(side, t, lead[t]);
      for (const k in r) r[k] += h[k] + pas[k];
    }
    out[t] = r;
  }
  return out;
}

// Tier a row sends for each type: the row's own pick, else the side's default tier.
// Always a canonical id, so 'T10.3' and 'T10-TG3' count as the same tier.
export const rowTier = (side, row, t) => canonTier(row?.tiers?.[t]) || canonTier(side.tiers[t]) || side.tiers[t];

// Troops per tier for each type, counting only troops that actually march (rally cap applied).
// Leader = row 0, joiners follow. Returns { inf: { T10: 5000, T9: 2000 }, cav: {...}, arc: {...} }.
export function tierMix(side) {
  const m = marchTroops(side);
  const rows = [{ tiers: side.leaderTiers }, ...(side.joiners || [])];
  const mix = { inf: {}, cav: {}, arc: {} };
  m.accepted.forEach((got, i) => {
    for (const t of TYPES) if (got[t] > 0) {
      const tier = rowTier(side, rows[i], t);
      mix[t][tier] = (mix[t][tier] || 0) + got[t];
    }
  });
  return mix;
}

// Per-troop attack and defense for each type. A type made of several tiers fights with the
// troop-weighted average of each tier's per-troop values (assumption: losses come off every tier
// proportionally, so the mix and these averages stay constant through the fight).
// `mix` only matters as proportions; types with no troops use the side's default tier.
export function perTroopStats(side, mix = tierMix(side)) {
  const out = {};
  const eff = effectiveStats(side);
  for (const t of TYPES) {
    const s = eff[t];
    let atk = s.atk, def = s.def;
    if (side.territory) { atk = territory(atk); def = territory(def); }
    const merged = {};
    for (const [id, c] of Object.entries(mix?.[t] || {})) {
      const tier = canonTier(id);   // saved mixes may still use old ids
      if (tier && c > 0) merged[tier] = (merged[tier] || 0) + c;
    }
    const parts = Object.entries(merged);
    if (!parts.length) parts.push([canonTier(side.tiers[t]) || side.tiers[t], 1]);
    const tot = parts.reduce((a, [, c]) => a + c, 0);
    let att = 0, dfn = 0;
    const tiers = [];
    for (const [tier, c] of parts) {
      const row = tierStats(tier);
      if (!row) throw new Error(`No sourced stats for troop tier "${tier}"`);
      const base = row[t];
      const tgOn = side.tgSkills !== false;
      const plus = tgOn ? tgStatBonus(t, row.tg) : { atk: 0, def: 0 };
      const a = attPerTroop(base.atk, atk + plus.atk, s.let), d = defPerTroop(base.hp, def + plus.def, s.hp);
      att += a * c / tot;
      dfn += d * c / tot;
      tiers.push({ tier, att: a, def: d, frac: c / tot, tg: tgOn ? tgSkill(t, row.tg) : null });
    }
    out[t] = { att, def: dfn, tiers, mix: Object.fromEntries(parts.map(([tier, c]) => [tier, c / tot])) };
  }
  return out;
}

// ---------- joiners & SkillMod ----------
// Pick the 4 counted joiners: highest skill level, ties by join order (list order).
export function countedJoiners(joiners) {
  return joiners
    .map((j, i) => ({ ...j, _i: i }))
    .filter(j => j.hero && (+j.level || 0) > 0)
    .sort((a, b) => (b.level - a.level) || (a._i - b._i))
    .slice(0, MAX_COUNTED_JOINERS);
}

const chanceAt = (c, i) => c == null ? null : Array.isArray(c) ? c[i] / 100 : c;

// Add one skill at a level into fixed sums or the chance list. A skill with a role only counts
// when the side has that role (no side.role = role-limited skills are skipped).
function addSkill(sk, level, fixed, chance, tag, role) {
  if (!sk || sk.q === 'none' || !sk.ops?.length || !(level > 0)) return;
  if (sk.role && sk.role !== role) return;
  const i = Math.min(level, MAX_SKILL_LEVEL) - 1;
  const ops = sk.ops.map(([k, lv]) => [String(k), lv[i]]);
  const p = chanceAt(sk.chance, i);
  if (p == null) for (const [k, v] of ops) fixed[k] = (fixed[k] || 0) + v;
  else chance.push({ p, ops, tag });
}

// Turns a side into { fixed: {opKey: sum}, chance: [{p, ops:[[opKey,v]]}] }.
// opKey is "102" (all squads) or "102@arc" (archers only).
// Leaders: legendary = all 3 expedition skills + the widget skill, epic = first skill only.
// Widget skills count in both stat modes (side.widgetInReport = true leaves them out in report
// mode, for reports whose totals already include them). Presets already include widgets.
// Joiners: top 4 by first-skill level; duplicate chance skills only roll once.
export function buildSkills(side, heroes) {
  const fixed = {};
  const chance = [];
  const preset = LEADER_PRESETS[side.leaderPreset] || LEADER_PRESETS.none;
  for (const [op, v] of Object.entries(preset.ops)) fixed[op] = (fixed[op] || 0) + v;
  for (const [op, v] of Object.entries(side.leaderOps || {})) if (+v) fixed[op] = (fixed[op] || 0) + +v;

  // A kingshotsim full-kit preset replaces the individual leader heroes.
  const usePreset = hasPreset(side);
  for (const t of usePreset ? [] : TYPES) {
    const L = side.leaders?.[t];
    const h = L && getHero(heroes, L.hero);   // unknown name → no-op placeholder
    if (!h) continue;
    const n = h.rarity === 'legendary' ? h.skills.length : 1;
    for (let k = 0; k < n; k++) addSkill(h.skills[k], +(L.lv?.[k] ?? MAX_SKILL_LEVEL), fixed, chance, `${L.hero} ${k + 1}`, side.role);
    const skipWidget = side.widgetInReport && side.statMode !== 'build';
    if (h.rarity === 'legendary' && !skipWidget) addSkill(WIDGETS[L.hero], widgetStep(L.widget), fixed, chance, `${L.hero} widget`, side.role);
  }

  const seenChance = new Set();
  const counted = countedJoiners(side.joiners || []);
  for (const j of counted) {
    const h = getHero(heroes, j.hero);   // rare / unknown hero: takes the slot, adds nothing
    const sk = h?.skills?.[0];
    if (!sk) continue;
    if (sk.chance != null) {
      if (seenChance.has(j.hero)) continue;
      seenChance.add(j.hero);
    }
    addSkill(sk, +j.level, fixed, chance, j.hero, side.role);
  }
  return { fixed, chance, counted };
}

export function expectedOps(skills) {
  const o = { ...skills.fixed };
  for (const c of skills.chance) for (const [op, v] of c.ops) o[op] = (o[op] || 0) + v * c.p;
  return o;
}

// Family multipliers for one squad type (type = null: only all-squad effects).
// Same op code sums additively (including type-scoped entries), different ops multiply.
export function familyValues(ops, type = null) {
  const byOp = {};
  for (const [key, v] of Object.entries(ops)) {
    if (!v) continue;
    const [op, only] = key.split('@');
    if (only && only !== type) continue;
    byOp[op] = (byOp[op] || 0) + v;
  }
  const f = { DamageUp: 1, OppDefenseDown: 1, OppDamageDown: 1, DefenseUp: 1 };
  for (const [op, v] of Object.entries(byOp)) if (OPS[op]) f[OPS[op].family] *= 1 + v / 100;
  return f;
}
export const typeFamilies = (ops) => ({ inf: familyValues(ops, 'inf'), cav: familyValues(ops, 'cav'), arc: familyValues(ops, 'arc') });
export const offense = f => f.DamageUp * f.OppDefenseDown;
export const defense = f => f.OppDamageDown * f.DefenseUp;

// SkillMod for `a` hitting `b`.
export function skillMod(fa, fb) {
  return offense(fa) / defense(fb);
}

// ---------- the round formula ----------
export function roundDamage({ squad, armyMin, att, def, counter, skill, fatigue }) {
  const armyFactor = Math.sqrt(squad * armyMin);
  return armyFactor * att / def * (counter ? TYPE_BONUS : 1) * skill * fatigue / 100;
}

const total = n => n.inf + n.cav + n.arc;

// Troops that actually march. The leader fills first, then joiners in join order until the
// rally / garrison capacity (side.cap) is full; later marches are cut off (partially for the
// joiner that hits the cap). Returns totals and the per-row accepted counts.
export function marchTroops(side) {
  const cap = +side.cap > 0 ? +side.cap : Infinity;
  const rows = [{ ...side.leaderTroops }, ...(side.joiners || []).map(j => ({ ...j.troops }))];
  const n = { inf: 0, cav: 0, arc: 0 };
  let room = cap, offered = 0;
  const accepted = rows.map(r => {
    const want = { inf: +r.inf || 0, cav: +r.cav || 0, arc: +r.arc || 0 };
    const w = want.inf + want.cav + want.arc;
    offered += w;
    const f = w <= room ? 1 : Math.max(0, room) / w;
    const got = { inf: Math.floor(want.inf * f), cav: Math.floor(want.cav * f), arc: Math.floor(want.arc * f) };
    room -= got.inf + got.cav + got.arc;
    for (const t of TYPES) n[t] += got[t];
    return got;
  });
  return { n, accepted, offered, cap, rejected: offered - (n.inf + n.cav + n.arc) };
}
export function sideTroops(side) { return marchTroops(side).n; }

export function armyFactors(A, D) {
  const total = x => x.inf + x.cav + x.arc;
  const armyMin = Math.min(total(A), total(D));
  const f = n => ({ inf: Math.sqrt(n.inf * armyMin), cav: Math.sqrt(n.cav * armyMin), arc: Math.sqrt(n.arc * armyMin) });
  return { armyMin, att: f(A), def: f(D) };
}

// Prepare a side for simulation (cache stats and skills).
// troopsOverride: troop totals to fight with (search / chain). Their tier mix defaults to the
// proportions of the side's rows; pass `mix` to set it exactly (e.g. from a per-player allocation).
export function prepareSide(side, heroes, troopsOverride, mix) {
  const skills = buildSkills(side, heroes);
  const ops = expectedOps(skills);
  return {
    troops: troopsOverride || sideTroops(side),
    pt: perTroopStats(side, mix || tierMix(side)),
    skills,
    expFam: familyValues(ops),
    expTypeFam: typeFamilies(ops),
  };
}

// Simulate a full fight. mode: 'expected' (deterministic averages) or 'mc' (random rolls).
// tierMode — how a troop type made of several tiers fights (not published by Kingshot):
//   'blend'  (default) all tiers fight as one squad with troop-weighted average att/def;
//            losses come off every tier proportionally.
//   'strong' highest tier fights first: only the front batch attacks (its own troop count
//            feeds the army factor) and takes hits; damage beyond it carries into the next
//            batch (converted by the defense ratio). 'weak' = lowest tier in front.
//            Order = tierRank (db.js): tier, then TG. An average level ('L8.4') is one batch,
//            placed by its number, because its real mix is unknown.
// TrueGold skills are a separate multiplier outside SkillMod, as in Absy's simulator (round.py):
// dealt multiplier of the attacking squad × taken multiplier of the squad being hit. In 'mc' each
// rolls once per squad per round. When only part of a blended squad has a skill, its effect is
// scaled by that share of the troops. In batch modes the batch that fights (or is hit) counts.
export function simulate(A, D, { mode = 'expected', fatigue = false, maxRounds = 2000, rng = Math.random, log = false, tierMode = 'blend' } = {}) {
  const P = [A, D];
  // Share of the batch that has each skill: [{ w, sk }]. Same skill = one shared roll.
  const tgParts = (tiers, whole) => {
    const m = new Map();
    for (const x of tiers || []) if (x.tg) m.set(x.tg, (m.get(x.tg) || 0) + (whole ? 1 : x.frac));
    return [...m].map(([sk, w]) => ({ sk, w }));
  };
  const tgMult = (parts, dir) => {
    let m = 1;
    for (const { sk, w } of parts) {
      const e = sk[dir];
      if (e) m += w * (mode === 'expected' ? e.p : rng() < e.p ? 1 : 0) * (e.mult - 1);
    }
    return m;
  };
  const batchesFor = (side, troops) => {
    const b = {};
    for (const t of TYPES) {
      const pt = side.pt[t];
      const list = tierMode === 'blend' || !pt.tiers || pt.tiers.length < 2 ? null
        : [...pt.tiers].sort((x, y) => (tierRank(y.tier) - tierRank(x.tier)) * (tierMode === 'weak' ? -1 : 1));
      if (!list) { b[t] = [{ tier: null, att: pt.att, def: pt.def, n: troops[t] || 0, tg: tgParts(pt.tiers), in: 1 }]; continue; }
      let left = troops[t] || 0;
      b[t] = list.map((x, i) => {
        const c = i === list.length - 1 ? left : Math.round((troops[t] || 0) * x.frac);
        left -= c;
        return { tier: x.tier, att: x.att, def: x.def, n: Math.max(0, c), tg: tgParts([x], true), in: 1 };
      });
    }
    return b;
  };
  const B = [batchesFor(A, A.troops), batchesFor(D, D.troops)];
  const frontBatch = (s, t) => B[s][t].find(x => x.n > 0);
  const n = [{ ...A.troops }, { ...D.troops }];
  const start = [{ ...A.troops }, { ...D.troops }];
  const armyMin = Math.min(total(n[0]), total(n[1]));
  const history = [];
  let round = 0;

  const famFor = (side) => {
    if (mode === 'expected') return side.expTypeFam;
    const o = { ...side.skills.fixed };
    for (const c of side.skills.chance) if (rng() < c.p) for (const [op, v] of c.ops) o[op] = (o[op] || 0) + v;
    return typeFamilies(o);
  };

  while (total(n[0]) > 0 && total(n[1]) > 0 && round < maxRounds) {
    const fat = fatigue ? 1 - round * FATIGUE_PER_ROUND : 1;
    const fam = [famFor(A), famFor(D)];
    const off = fam.map(f => ({ inf: offense(f.inf), cav: offense(f.cav), arc: offense(f.arc) }));
    const dfn = fam.map(f => ({ inf: defense(f.inf), cav: defense(f.cav), arc: defense(f.arc) }));
    const deaths = [{ inf: 0, cav: 0, arc: 0 }, { inf: 0, cav: 0, arc: 0 }];
    const rlog = log ? { round, hits: [] } : null;
    const tgOut = B.map((_, s) => Object.fromEntries(TYPES.map(t => [t, tgMult(frontBatch(s, t)?.tg || [], 'out')])));
    for (const side of B) for (const t of TYPES) for (const b of side[t]) if (b.n > 0) b.in = tgMult(b.tg, 'in');

    for (let s = 0; s < 2; s++) {
      const e = 1 - s;
      const front = TARGET_ORDER.find(t => n[e][t] > 0);
      for (const t of TYPES) {
        const act = frontBatch(s, t);
        if (!act) continue;
        const squad = act.n;
        const hit = (tt, frac, mult) => {
          const target = frontBatch(e, tt);
          const tg = tgOut[s][t] * target.in;
          const d = roundDamage({
            squad, armyMin, att: act.att, def: target.def,
            counter: COUNTERS[t] === tt, skill: off[s][t] / dfn[e][tt], fatigue: fat,
          }) * frac * mult * tg;
          const k = Math.ceil(d);
          deaths[e][tt] += k;
          if (rlog) rlog.hits.push({ side: s, from: t, to: tt, dmg: d, deaths: k, sm: off[s][t] / dfn[e][tt], tg });
        };
        let mult = 1;
        if (t === 'arc') mult = mode === 'expected' ? 1 + ARC_VOLLEY_CHANCE : (rng() < ARC_VOLLEY_CHANCE ? 2 : 1);
        if (t === 'cav' && front !== 'arc' && n[e].arc > 0) {
          if (mode === 'expected') { hit(front, 1 - CAV_BYPASS_CHANCE, mult); hit('arc', CAV_BYPASS_CHANCE, mult); }
          else hit(rng() < CAV_BYPASS_CHANCE ? 'arc' : front, 1, mult);
        } else hit(front, 1, mult);
      }
    }
    // Deaths were counted against each type's front batch; spill the excess into later batches.
    for (let s = 0; s < 2; s++) for (const t of TYPES) {
      let k = deaths[s][t];
      const bs = B[s][t];
      for (let i = 0; i < bs.length && k > 0; i++) {
        const b = bs[i];
        if (b.n <= 0) continue;
        const take = Math.min(b.n, k);
        b.n -= take; k -= take;
        const nx = bs.slice(i + 1).find(x => x.n > 0);
        if (k > 0 && nx) k = Math.ceil(k * b.def / nx.def * (nx.in / b.in));
      }
      n[s][t] = bs.reduce((a, b) => a + b.n, 0);
    }
    if (rlog) { rlog.after = [{ ...n[0] }, { ...n[1] }]; history.push(rlog); }
    round++;
  }

  const ta = total(n[0]), td = total(n[1]);
  const winner = ta > 0 && td === 0 ? 'attacker' : td > 0 && ta === 0 ? 'defender' : (ta === 0 && td === 0 ? 'draw' : 'timeout');
  const lost = [total(start[0]) - ta, total(start[1]) - td];
  return {
    winner, rounds: round, remaining: [{ ...n[0] }, { ...n[1] }], start, lost,
    remainingTiers: B.map(side => Object.fromEntries(TYPES.map(t => [t, side[t].filter(b => b.tier).map(b => ({ tier: b.tier, n: b.n }))]))),
    trade: lost[0] > 0 ? lost[1] / lost[0] : Infinity,
    skillMod: [skillMod(A.expFam, D.expFam), skillMod(D.expFam, A.expFam)],
    history,
  };
}

// ======================= Monte Carlo + seeded randomness (self-contained block) =======================
// Seeded generator (mulberry32). Run i of seed S always gets the same stream, so results are
// reproducible and every candidate compared under one seed starts each run from the same random
// numbers. The streams stay aligned only while both candidates draw equally often per round
// (a different number of chance skills shifts them).
export function runRng(seed, i = 0) {
  let a = (Math.imul((seed | 0) ^ 0x9e3779b9, 0x85ebca6b) + Math.imul(i + 1, 0xc2b2ae35)) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// winRate = attacker wins, holdRate = garrison still standing with the rally wiped.
// Draws (both sides hit zero) and timeouts count as neither, so holdRate is NOT 1 - winRate.
// opts.seed (optional) makes the result reproducible.
export function monteCarlo(A, D, runs = 300, opts = {}) {
  const { seed, ...simOpts } = opts;
  const count = { attacker: 0, defender: 0, draw: 0, timeout: 0 };
  const lost = [0, 0], left = [0, 0];
  for (let i = 0; i < runs; i++) {
    const r = simulate(A, D, { ...simOpts, ...(seed != null ? { rng: runRng(seed, i) } : {}), mode: 'mc' });
    count[r.winner]++;
    for (let s = 0; s < 2; s++) { lost[s] += r.lost[s]; left[s] += total(r.remaining[s]); }
  }
  return {
    winRate: count.attacker / runs, holdRate: count.defender / runs,
    drawRate: count.draw / runs, timeoutRate: count.timeout / runs,
    avgLost: lost.map(v => v / runs), avgLeft: left.map(v => v / runs), runs,
  };
}
