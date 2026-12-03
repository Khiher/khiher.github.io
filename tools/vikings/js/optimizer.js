// Viking Vengeance allocation optimizer: who sends which march to which city (and to the HQ).
//
// Pure, deterministic, synchronous. Input: Player[] + {id, difficulty, assumptions}. Output: Allocation
// (docs/CONTRACTS.md), with a few extra fields (names, per-player point breakdowns, HQ hand-off info).
//
// ALGORITHM
//  0. Prep. Each player's troops are cleaned/merged. A player can deploy at most marchQueue × marchSize
//     troops; if they own more, the "sendable pool" takes the best troops of each type in proportion to
//     the player's type mix (so infantry is always sent along), the rest is forced to stay home (and
//     defends the player's own city). All marches of a player are proportional slices of that pool, so
//     planning works with per-troop value vectors {inf, cav, arc} (garrison.troopValue units).
//  1. Requirements. For every city: hold target = requiredValue(level, assumptions, ownerProfile)
//     (kill 100% of every wave through throughWave, safety margin included; Hero waves count if the
//     owner is online or assumeAllOnline), survive target = same scaled by the kill50/kill100 ratio of
//     the reference garrison. Garrison strength is measured with the composition-corrected
//     effectiveValue (Vikings hit infantry first, lopsided garrisons need more). Each city also has a
//     repair multiplier k (step 6).
//  2. Target selection. Budget = alliance sendable effective value × 0.95. If it cannot cover every
//     hold target, a ratio greedy (points gained per value spent) picks upgrades none→survive→hold per
//     city (online cities are worth far more because of Hero waves; offline cities need less).
//  3. Personal claims (maximizePersonal players, strongest first, round-robin): claim the most valuable
//     targeted city that ONE of their marches can hold alone (march carved to exactly what is needed)
//     → they are that city's sole reinforcer (other players' surplus never goes there).
//  4. Fill. Remaining targeted cities in priority order: repeatedly carve a march from the best donor
//     (not the owner): prefer donors that finish the city with one march and the least overshoot,
//     then best fit (keep big marches for big cities), then the better resulting troop-type balance.
//     A carve never leaves a donor unable to send the rest of their troops with their remaining
//     march slots (min carve = rem − (slots−1)·marchSize). cityCap (reinforcement troop count) is
//     respected everywhere.
//  5. Surplus. Every leftover troop is sent out (troops at home steal kill share and earn nothing):
//     leftovers are split into marches over the remaining slots and each goes where it adds the most
//     alliance points: (a) cities still below their target, (b) cities whose owner has troops at home
//     (diluting the owner's kill share raises reinforce points), then (c) as a tie-break, where the
//     sender's own kill share is largest (spreads players over several cities → fair personal points).
//  6. Validate + repair. Every city's garrison (owner home troops + marches, as real TroopRows) is run
//     through simulateCity with the owner's profile. Cities that miss their target get their k raised
//     (by how early they broke) and steps 2–5 are re-run (max 7 rounds); the best round (cities held,
//     then cities surviving, then points) is kept.
//  7. HQ (King waves 10/20): candidates are all city marches of hqEligible players, valued after the
//     losses their city took in waves 1–9 (resp. 1–19; per troop type, from simulateCity). One march per
//     player first (more participants), strongest first, up to hqMarches, then extra marches of the
//     same players if slots remain. Leader = participant whose profile gives the lowest
//     hqRequiredValue. The march goes back to its city before wave 11 (wave 20 is last). No city wave
//     happens during waves 10/20, so the temporary absence is free.
//  8. Points (points.js): per city from the simulation's per-wave killFrac, reinforce split by
//     garrison.killShare; HQ points split by kill share.
//  Personal preferences are only a tie-break: the plan is also computed without them and the personal
//  plan is kept only if it reaches ≥ 99.5% of those alliance points (and holds as many cities).
import {
  simulateCity, requiredValue, hqRequiredValue, troopValue, rowsValue, killShare,
  compositionFactor, effectiveValue,
} from './garrison.js';
import { cityPotential, expectedCityPoints, hqPoints } from './points.js';
import { MAX_MARCHES } from './troops.js';

const TYPES = ['inf', 'cav', 'arc'];
const SURVIVE_POINT_FRAC = 0.6;   // planning estimate: a city that survives (≥50% kills) earns ~60% of a fully held one
const BUDGET_EFF = 0.95;
const MAX_ROUNDS = 7;
const EPS = 1e-9;

// ---------------------------------------------------------------- small helpers
const tierNum = t => +String(t).replace(/^T/i, '') || 0;
const rowKey = r => `${r.type}|${r.tier}|${r.tg || 0}`;
const zeroVec = () => ({ inf: 0, cav: 0, arc: 0 });
const vecSum = v => v.inf + v.cav + v.arc;
const vecAdd = (a, b, k = 1) => ({ inf: a.inf + b.inf * k, cav: a.cav + b.cav * k, arc: a.arc + b.arc * k });
const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function safeValue(r) {
  try { return troopValue(r.type, r.tier, r.tg || 0); } catch { return 0; }
}

/** Merge/clean rows; drops invalid or empty rows. */
function cleanRows(rows) {
  const map = new Map();
  for (const r of rows || []) {
    if (!r || !TYPES.includes(r.type)) continue;
    const c = Math.floor(+r.count || 0);
    if (!(c > 0)) continue;
    const row = { type: r.type, tier: `T${tierNum(r.tier)}`, tg: tierNum(r.tier) >= 10 ? Math.max(0, Math.min(8, Math.trunc(+r.tg || 0))) : 0, count: c };
    if (!safeValue(row)) continue;
    const k = rowKey(row);
    if (map.has(k)) map.get(k).count += c; else map.set(k, row);
  }
  return sortRows([...map.values()]);
}

/** Infantry first (Vikings hit infantry first), then cavalry, archers; highest tier/TG first. */
export function sortRows(rows) {
  return [...rows].sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type)
    || tierNum(b.tier) - tierNum(a.tier) || (b.tg || 0) - (a.tg || 0));
}

const countOf = rows => rows.reduce((s, r) => s + r.count, 0);
function typeValueOf(rows) {
  const v = zeroVec();
  for (const r of rows) v[r.type] += safeValue(r) * r.count;
  return v;
}
function effOf(vec) {
  const s = vecSum(vec);
  if (!(s > 0)) return 0;
  const f = compositionFactor(vec);
  return Number.isFinite(f) && f > 0 ? s / f : 0;
}

/** Largest-remainder split of integer n by weights. */
function apportion(n, weights) {
  const tot = weights.reduce((s, w) => s + w, 0);
  if (!(tot > 0) || n <= 0) return weights.map(() => 0);
  const exact = weights.map(w => n * w / tot);
  const fl = exact.map(Math.floor);
  let rest = n - fl.reduce((s, x) => s + x, 0);
  const order = exact.map((x, i) => [x - fl[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (rest <= 0) break; fl[i]++; rest--; }
  return fl;
}

export function fmtShort(n) {
  const a = Math.abs(n);
  const f = (v, s) => `${Number(v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2))}${s}`;
  if (a >= 1e9) return f(n / 1e9, 'B');
  if (a >= 1e6) return f(n / 1e6, 'M');
  if (a >= 1e3) return f(n / 1e3, 'K');
  return String(Math.round(n));
}
const TYPE_LABEL = { inf: 'inf', cav: 'cav', arc: 'arc' };
export function describeRows(rows) {
  const list = sortRows((rows || []).filter(r => r.count > 0));
  if (!list.length) return 'no troops';
  return list.map(r => `${fmtShort(r.count)} ${r.tier}${tierNum(r.tier) >= 10 && r.tg ? ` TG${r.tg}` : ''} ${TYPE_LABEL[r.type]}`).join(' + ');
}

// ---------------------------------------------------------------- step 0: players
function prepPlayer(p, idx) {
  const rows = cleanRows(p.troops);
  const queue = Math.max(0, Math.min(MAX_MARCHES, Math.floor(+p.marchQueue || 0)));
  const size = Math.max(0, Math.floor(+p.marchSize || 0));
  const total = countOf(rows);
  const sendCount = Math.min(total, queue * size);
  // per-type quotas proportional to the player's type mix, best troops of each type first
  const typeCount = TYPES.map(t => countOf(rows.filter(r => r.type === t)));
  const quota = apportion(sendCount, typeCount);
  const pool = [], home = [];
  TYPES.forEach((t, ti) => {
    let q = quota[ti];
    const ofType = rows.filter(r => r.type === t).sort((a, b) => safeValue(b) - safeValue(a));
    for (const r of ofType) {
      const take = Math.min(q, r.count);
      q -= take;
      if (take > 0) pool.push({ ...r, count: take });
      if (r.count - take > 0) home.push({ ...r, count: r.count - take });
    }
  });
  const poolCount = countOf(pool);
  const poolVec = typeValueOf(pool);
  const vptVec = poolCount > 0 ? { inf: poolVec.inf / poolCount, cav: poolVec.cav / poolCount, arc: poolVec.arc / poolCount } : zeroVec();
  return {
    id: String(p.id), name: p.name || String(p.id), idx, raw: p,
    online: !!p.online, maxPersonal: !!p.maximizePersonal, hqEligible: p.hqEligible !== false,
    cityCap: +p.cityCap > 0 ? Math.floor(+p.cityCap) : 0, profile: p.profile,
    queue, size, rows, total, pool: sortRows(pool), poolCount, vptVec, vpt: vecSum(vptVec),
    forcedHome: sortRows(home), forcedHomeVec: typeValueOf(home), forcedHomeCount: countOf(home),
  };
}

// ---------------------------------------------------------------- context (requirements)
function buildContext(players, event, opts) {
  const level = Math.max(1, Math.min(20, Math.round(+event.difficulty || 1)));
  const a = { throughWave: 19, safetyMargin: 1.10, assumeAllOnline: true, targetRule: 'kill100', successRule: 'kill50', hqMarches: 15, useOwnerProfile: true, vikingStatPct: 0, defenderStatPct: 0, ...(event.assumptions || {}) };
  const sorted = [...players].filter(p => p && p.id != null).sort((x, y) => cmpStr(String(x.id), String(y.id)));
  const P = sorted.map(prepPlayer);
  const byId = new Map(P.map(p => [p.id, p]));
  const survRatioCache = new Map();
  const survRatio = aCity => {
    const k = String(aCity.assumeAllOnline);
    if (!survRatioCache.has(k)) {
      const h = requiredValue(level, aCity), s = requiredValue(level, { ...aCity, targetRule: 'kill50' });
      survRatioCache.set(k, h > 0 && Number.isFinite(s / h) ? Math.min(1, s / h) : 1);
    }
    return survRatioCache.get(k);
  };
  const cities = P.map(p => {
    const aCity = { ...a, assumeAllOnline: !!(a.assumeAllOnline || p.online) };
    const profile = a.useOwnerProfile !== false && p.profile ? p.profile : undefined;
    const reqHold = requiredValue(level, aCity, profile);
    const reqSurv = reqHold * survRatio(aCity);
    const pot = cityPotential(level, { online: p.online, throughWave: a.throughWave });
    return { id: p.id, owner: p, aCity, profile, reqHold, reqSurv, pot: pot.total, reinfSum: pot.reinforce };
  });
  return { level, a, P, byId, cities, opts: opts || {} };
}

// ---------------------------------------------------------------- steps 2–5: one plan
function buildPlan(ctx, kMult, usePersonal, allowSurvive = true) {
  const { P, cities } = ctx;
  const ps = new Map(P.map(p => [p.id, { p, rem: p.poolCount, slots: p.queue, marches: [] }]));
  const cs = cities.map(c => {
    const k = kMult.get(c.id) || 1;
    return {
      c, k, holdT: c.reqHold * k, survT: c.reqSurv * k,
      vec: { ...c.owner.forcedHomeVec }, homeVec: { ...c.owner.forcedHomeVec },
      reinfCount: 0, reinfVal: 0, capLeft: c.owner.cityCap > 0 ? c.owner.cityCap : Infinity,
      exclusive: null, target: 'none', prio: 1e9, entries: [], pv: new Map(),
    };
  });
  const csById = new Map(cs.map(x => [x.c.id, x]));

  // cityCap: if the cap cannot let enough reinforcement value in, the owner keeps troops home.
  const vpts = P.filter(p => p.poolCount > 0).map(p => p.vpt).sort((x, y) => y - x);
  for (const C of cs) {
    if (!(C.capLeft < Infinity)) continue;
    const topVpt = vpts.slice(0, 3).reduce((s, x) => s + x, 0) / Math.max(1, Math.min(3, vpts.length));
    const capEff = C.capLeft * topVpt;
    const need = C.holdT - effOf(C.vec);
    const st = ps.get(C.c.id);
    if (need > capEff && st.p.vpt > 0) {
      const extra = Math.min(st.rem, Math.ceil((need - capEff) / st.p.vpt * 1.05));
      st.rem -= extra;
      C.vec = vecAdd(C.vec, st.p.vptVec, extra);
      C.homeVec = vecAdd(C.homeVec, st.p.vptVec, extra);
    }
  }

  // ---- step 2: targets
  let poolVec = zeroVec();
  for (const st of ps.values()) poolVec = vecAdd(poolVec, st.p.vptVec, st.rem);
  let budget = effOf(poolVec) * BUDGET_EFF;
  const level = new Map(cs.map(C => [C.c.id, 0])); // 0 none, 1 survive, 2 hold
  const needOf = (C, t) => Math.max(0, t - effOf(C.homeVec));
  let order = 0;
  for (;;) {
    let best = null;
    for (const C of cs) {
      const lv = level.get(C.c.id);
      const nS = needOf(C, C.survT), nH = needOf(C, C.holdT);
      const opts = [];
      if (lv === 0) { if (allowSurvive) opts.push([1, SURVIVE_POINT_FRAC * C.c.pot, nS]); opts.push([2, C.c.pot, nH]); }
      if (lv === 1) opts.push([2, (1 - SURVIVE_POINT_FRAC) * C.c.pot, Math.max(0, nH - nS)]);
      for (const [to, gain, cost] of opts) {
        if (cost > budget + EPS) continue;
        const ratio = cost <= EPS ? Infinity : gain / cost;
        const cand = { C, to, cost, ratio, gain };
        if (!best || ratio > best.ratio + EPS || (Math.abs(ratio - best.ratio) <= EPS && (gain > best.gain + EPS
          || (Math.abs(gain - best.gain) <= EPS && cmpStr(C.c.id, best.C.c.id) < 0)))) best = cand;
      }
    }
    if (!best) break;
    budget -= best.cost;
    level.set(best.C.c.id, best.to);
    if (best.C.prio === 1e9) best.C.prio = order++;
  }
  for (const C of cs) C.target = ['none', 'survive', 'hold'][level.get(C.c.id)];
  const targetEff = C => (C.target === 'hold' ? C.holdT : C.target === 'survive' ? C.survT : 0);

  // ---- carving helpers
  const maxCarve = (st, C) => Math.max(0, Math.min(st.p.size, st.rem, C.capLeft));
  const minCarve = st => Math.max(1, st.rem - (st.slots - 1) * st.p.size);
  // smallest count c ≤ max with eff(C.vec + c·vpt) ≥ target, or null
  const carveFor = (st, C, target, max) => {
    if (effOf(C.vec) >= target - EPS) return 0;
    if (max <= 0 || effOf(vecAdd(C.vec, st.p.vptVec, max)) < target - EPS) return null;
    let lo = 0, hi = max;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if (effOf(vecAdd(C.vec, st.p.vptVec, mid)) >= target - EPS) hi = mid; else lo = mid;
    }
    return hi;
  };
  const addMarch = (st, C, count, kind) => {
    const existing = st.marches.find(m => m.to === C.c.id && m.count + count <= st.p.size);
    if (existing) existing.count += count;
    else { st.marches.push({ to: C.c.id, count, kind }); st.slots--; }
    st.rem -= count;
    C.vec = vecAdd(C.vec, st.p.vptVec, count);
    C.reinfCount += count;
    C.reinfVal += count * st.p.vpt;
    C.pv.set(st.p.id, (C.pv.get(st.p.id) || 0) + count * st.p.vpt);
    if (C.capLeft < Infinity) C.capLeft -= count;
  };
  const donorList = () => [...ps.values()].filter(st => st.slots > 0 && st.rem > 0 && st.p.size > 0);

  // ---- step 3: personal claims (sole garrison)
  if (usePersonal) {
    const personal = donorList().filter(st => st.p.maxPersonal)
      .sort((x, y) => Math.min(y.p.size, y.rem) * y.p.vpt - Math.min(x.p.size, x.rem) * x.p.vpt || cmpStr(x.p.id, y.p.id));
    let claimed = true;
    while (claimed) {
      claimed = false;
      for (const st of personal) {
        if (st.slots <= 0 || st.rem <= 0) continue;
        let pick = null;
        for (const C of cs) {
          if (C.target !== 'hold' || C.exclusive || C.entries.length || C.reinfCount > 0 || C.c.id === st.p.id) continue;
          const t = targetEff(C);
          if (effOf(C.vec) >= t - EPS) continue;
          const c = carveFor(st, C, t, maxCarve(st, C));
          if (c == null) continue;
          const better = !pick || C.c.pot > pick.C.c.pot + EPS
            || (Math.abs(C.c.pot - pick.C.c.pot) <= EPS && (t > targetEff(pick.C) + EPS || (Math.abs(t - targetEff(pick.C)) <= EPS && cmpStr(C.c.id, pick.C.c.id) < 0)));
          if (better) pick = { C, c };
        }
        if (!pick) continue;
        const count = Math.min(maxCarve(st, pick.C), Math.max(pick.c, minCarve(st)));
        addMarch(st, pick.C, count, 'claim');
        pick.C.exclusive = st.p.id;
        pick.C.entries.push(st.p.id);
        claimed = true;
      }
    }
  }

  // ---- step 4: fill targeted cities
  const fillOrder = cs.filter(C => C.target !== 'none')
    .sort((x, y) => (y.target === 'hold') - (x.target === 'hold') || x.prio - y.prio || cmpStr(x.c.id, y.c.id));
  for (const C of fillOrder) {
    const t = targetEff(C);
    for (let guard = 0; guard < 64; guard++) {
      const cur = effOf(C.vec);
      if (cur >= t - EPS) break;
      if (C.exclusive) {
        // exclusive city short (e.g. after rounding): top up from the same player only
        const st = ps.get(C.exclusive);
        const max = maxCarve(st, C);
        if (st.rem <= 0 || max <= 0 || (st.slots <= 0 && !st.marches.some(m => m.to === C.c.id && m.count < st.p.size))) { C.exclusive = null; continue; }
        const c = carveFor(st, C, t, max) ?? max;
        addMarch(st, C, Math.max(1, c), 'fill');
        continue;
      }
      let best = null;
      for (const st of donorList()) {
        if (st.p.id === C.c.id) continue;
        const max = maxCarve(st, C);
        if (max <= 0) continue;
        const need = carveFor(st, C, t, max);
        const finishes = need != null;
        const mn = Math.min(max, minCarve(st));
        const count = finishes ? Math.max(need, mn) : max;
        const after = vecAdd(C.vec, st.p.vptVec, count);
        const overshoot = finishes ? (effOf(after) - t) / t : 0;
        const cand = { st, count, finishes, overshoot, gain: effOf(after) - cur, fit: max * st.p.vpt, factor: compositionFactor(after) };
        if (!best) { best = cand; continue; }
        const b = best;
        let better;
        if (cand.finishes !== b.finishes) better = cand.finishes;
        else if (cand.finishes) {
          const ro = Math.round(cand.overshoot * 50), rb = Math.round(b.overshoot * 50);
          if (ro !== rb) better = ro < rb;
          else if (Math.abs(cand.fit - b.fit) > 1e-6 * Math.max(cand.fit, b.fit)) better = cand.fit < b.fit;
          else if (Math.abs(cand.factor - b.factor) > 1e-6) better = cand.factor < b.factor;
          else better = cmpStr(cand.st.p.id, b.st.p.id) < 0;
        } else {
          if (Math.abs(cand.gain - b.gain) > 1e-6 * Math.max(cand.gain, b.gain)) better = cand.gain > b.gain;
          else better = cmpStr(cand.st.p.id, b.st.p.id) < 0;
        }
        if (better) best = cand;
      }
      if (!best || best.count <= 0) break;
      addMarch(best.st, C, best.count, 'fill');
    }
  }

  // ---- step 5: surplus
  const estPts = (C, eff) => {
    const pot = C.c.pot;
    if (eff >= C.holdT - EPS) return pot;
    if (eff >= C.survT - EPS) return SURVIVE_POINT_FRAC * pot + (1 - SURVIVE_POINT_FRAC) * pot * (eff - C.survT) / Math.max(EPS, C.holdT - C.survT);
    return 0.5 * SURVIVE_POINT_FRAC * pot * eff / Math.max(EPS, C.survT);
  };
  const chunks = [];
  for (const st of [...ps.values()].sort((x, y) => cmpStr(x.p.id, y.p.id))) {
    if (st.rem <= 0 || st.p.size <= 0 || st.slots <= 0) continue;
    const k = Math.min(st.slots, Math.max(Math.ceil(st.rem / st.p.size), Math.ceil(st.rem / Math.max(st.p.size * 0.5, 15000))));
    apportion(st.rem, new Array(k).fill(1)).forEach(n => { if (n > 0) chunks.push({ st, n }); });
  }
  chunks.sort((x, y) => y.n * y.st.p.vpt - x.n * x.st.p.vpt || cmpStr(x.st.p.id, y.st.p.id));
  const placeChunk = (st, n, needSlot) => {
    let best = null;
    for (const C of cs) {
      if (C.c.id === st.p.id || C.capLeft < n) continue;
      if (C.exclusive && C.exclusive !== st.p.id) continue;
      if (!needSlot && !st.marches.some(m => m.to === C.c.id && m.count + n <= st.p.size)) continue;
      const v = n * st.p.vpt;
      const cur = effOf(C.vec), nxt = effOf(vecAdd(C.vec, st.p.vptVec, n));
      const H = vecSum(C.homeVec), R = C.reinfVal;
      const dil = C.c.reinfSum * ((R + v) / Math.max(EPS, R + v + H) - (R + H > 0 ? R / (R + H) : 0));
      const primary = (estPts(C, nxt) - estPts(C, cur)) + (H > 0 ? dil : 0);
      // sender's own marginal kill-share gain (reinforce points they personally add)
      const own = C.pv.get(st.p.id) || 0;
      const secondary = C.c.reinfSum * ((own + v) / (R + H + v) - (R + H > 0 ? own / (R + H) : 0));
      const cand = { C, primary, secondary };
      if (!best) { best = cand; continue; }
      const scale = 1e-7 * Math.max(1, Math.abs(primary), Math.abs(best.primary));
      if (primary > best.primary + scale) best = cand;
      else if (Math.abs(primary - best.primary) <= scale) {
        if (secondary > best.secondary * (1 + 1e-9)) best = cand;
        else if (Math.abs(secondary - best.secondary) <= best.secondary * 1e-9 && cmpStr(C.c.id, best.C.c.id) < 0) best = cand;
      }
    }
    return best;
  };
  for (const { st, n } of chunks) {
    const n2 = Math.min(n, st.rem);
    if (n2 <= 0) continue;
    const best = st.slots > 0 ? placeChunk(st, n2, true) : placeChunk(st, n2, false);
    if (best) addMarch(st, best.C, n2, 'surplus');
  }
  // last sweep: top up existing marches with anything still unassigned (rounding / caps)
  for (const st of [...ps.values()].sort((x, y) => cmpStr(x.p.id, y.p.id))) {
    for (const m of st.marches) {
      if (st.rem <= 0) break;
      const C = csById.get(m.to);
      const add = Math.min(st.rem, st.p.size - m.count, C.capLeft);
      if (add > 0 && (!C.exclusive || C.exclusive === st.p.id)) {
        m.count += add; st.rem -= add;
        C.vec = vecAdd(C.vec, st.p.vptVec, add); C.reinfCount += add; C.reinfVal += add * st.p.vpt;
        C.pv.set(st.p.id, (C.pv.get(st.p.id) || 0) + add * st.p.vpt);
        if (C.capLeft < Infinity) C.capLeft -= add;
      }
    }
  }
  return { ps, cs, csById };
}

// ---------------------------------------------------------------- materialize marches into TroopRows
function materialize(st) {
  const { p } = st;
  const cols = st.marches.map(m => m.count);
  const homeTarget = p.poolCount - cols.reduce((s, x) => s + x, 0);
  const targets = [...cols, homeTarget];
  const N = p.poolCount;
  const alloc = p.pool.map(r => {
    const out = [];
    let cum = 0, prev = 0;
    for (const t of targets) {
      cum += t;
      const T = N > 0 ? Math.round(r.count * cum / N) : 0;
      out.push(T - prev); prev = T;
    }
    return out;
  });
  // fix column sums (rounding) so every march has exactly its planned count (never above marchSize)
  for (let guard = 0; guard < 10000; guard++) {
    const sums = targets.map((_, k) => alloc.reduce((s, row) => s + row[k], 0));
    const over = sums.findIndex((s, k) => s > targets[k]);
    const under = sums.findIndex((s, k) => s < targets[k]);
    if (over < 0 || under < 0) break;
    const ri = alloc.findIndex(row => row[over] > 0);
    if (ri < 0) break;
    const mv = Math.min(alloc[ri][over], sums[over] - targets[over], targets[under] - sums[under]);
    alloc[ri][over] -= mv; alloc[ri][under] += mv;
  }
  const colRows = k => sortRows(p.pool.map((r, ri) => ({ type: r.type, tier: r.tier, tg: r.tg, count: alloc[ri][k] })).filter(r => r.count > 0));
  const marches = st.marches.map((m, k) => ({ to: m.to, rows: colRows(k) }));
  const unsent = colRows(targets.length - 1);
  const keepHome = mergeRowLists(p.forcedHome, unsent);
  return { marches, keepHome };
}
function mergeRowLists(...lists) {
  const map = new Map();
  for (const l of lists) for (const r of l) {
    const k = rowKey(r);
    if (map.has(k)) map.get(k).count += r.count; else map.set(k, { ...r });
  }
  return sortRows([...map.values()].filter(r => r.count > 0));
}

// ---------------------------------------------------------------- step 6/8: evaluate a plan
function evaluate(ctx, plan, simCache) {
  const { level, P } = ctx;
  const mats = new Map(P.map(p => [p.id, materialize(plan.ps.get(p.id))]));
  const cityRows = new Map(P.map(p => [p.id, { home: mats.get(p.id).keepHome, reinf: [] }]));
  for (const p of P) {
    mats.get(p.id).marches.forEach((m, i) => cityRows.get(m.to).reinf.push({ playerId: p.id, index: i + 1, march: m.rows }));
  }
  const cities = plan.cs.map(C => {
    const id = C.c.id;
    const { home, reinf } = cityRows.get(id);
    reinf.sort((x, y) => cmpStr(x.playerId, y.playerId) || x.index - y.index);
    const tagged = [...home.map(r => ({ r, who: null })), ...reinf.flatMap(m => m.march.map(r => ({ r, who: m.playerId })))];
    const rows = tagged.map(t => t.r);
    const key = id + '|' + JSON.stringify(rows.map(r => [r.type, r.tier, r.tg, r.count]));
    let sim = simCache.get(key);
    if (!sim) {
      sim = rows.length ? simulateCity(rows, level, C.c.aCity, C.c.profile, { online: C.c.owner.online })
        : { holds: false, survives: false, brokenAt: 1, failedAt: 1, knockedOutAt: null, perWave: [], remaining: [] };
      simCache.set(key, sim);
    }
    const ks = rows.length ? killShare(rows) : [];
    const shares = {};
    tagged.forEach((t, i) => { if (t.who) shares[t.who] = (shares[t.who] || 0) + ks[i]; });
    const pts = expectedCityPoints({ ...sim, online: C.c.owner.online, ownerId: id, shares }, level);
    return { C, home, reinf, rows, sim, shares, pts, value: rowsValue(rows), eff: effectiveValue(rows) };
  });
  const held = cities.filter(x => x.sim.holds).length;
  const surviving = cities.filter(x => x.sim.survives).length;
  const points = cities.reduce((s, x) => s + x.pts.total, 0);
  return { plan, mats, cities, held, surviving, points };
}
// Cities fully held first (leader's priority 1), then alliance points, then cities surviving.
const betterEval = (x, y) => !y || x.held > y.held || (x.held === y.held && (x.points > y.points * (1 + 1e-9)
  || (Math.abs(x.points - y.points) <= y.points * 1e-9 && x.surviving > y.surviving)));

function solveOnce(ctx, usePersonal, simCache, allowSurvive) {
  const kMult = new Map();
  let best = null, rounds = 0;
  for (let r = 0; r < MAX_ROUNDS; r++) {
    rounds++;
    const ev = evaluate(ctx, buildPlan(ctx, kMult, usePersonal, allowSurvive), simCache);
    if (betterEval(ev, best)) best = ev;
    const failing = ev.cities.filter(x => (x.C.target === 'hold' && !x.sim.holds) || (x.C.target === 'survive' && !x.sim.survives));
    if (!failing.length) break;
    for (const x of failing) {
      const pw = x.sim.perWave || [];
      const total = Math.max(1, pw.length);
      const okUpTo = x.C.target === 'hold' ? pw.filter(w => w.met).length : pw.filter(w => w.survived).length;
      const frac = okUpTo / total;
      const k = kMult.get(x.C.c.id) || 1;
      kMult.set(x.C.c.id, Math.min(4, k * (1 + Math.max(0.06, 0.6 * (1 - frac)))));
    }
  }
  best.rounds = rounds;
  return best;
}
// Survive-only targets compete with spending the same troops on diluting home troops elsewhere:
// when the plan uses any, also try a hold-only plan and keep the better one.
function solve(ctx, usePersonal, simCache) {
  const a = solveOnce(ctx, usePersonal, simCache, true);
  if (!a.cities.some(x => x.C.target === 'survive')) return a;
  const b = solveOnce(ctx, usePersonal, simCache, false);
  return betterEval(b, a) ? b : a;
}

// ---------------------------------------------------------------- step 7: HQ
function depletedRows(cityEval, rows, beforeWave) {
  const pw = (cityEval.sim.perWave || []).filter(w => w.wave < beforeWave);
  if (!pw.length) return rows.map(r => ({ ...r }));
  const last = pw[pw.length - 1];
  const start = zeroVec();
  for (const r of cityEval.rows) start[r.type] += r.count;
  const left = last.defLeftByType || null;
  return rows.map(r => {
    let f;
    if (left) f = start[r.type] > 0 ? left[r.type] / start[r.type] : 0;
    else f = pw[0].defStart > 0 ? last.defLeft / pw[0].defStart : 0;
    return { ...r, count: Math.floor(r.count * Math.max(0, Math.min(1, f))) };
  }).filter(r => r.count > 0);
}

function planHQ(ctx, ev, warnings) {
  const { level, a, byId } = ctx;
  const maxMarches = Math.max(0, Math.floor(+a.hqMarches || 15));
  const out = { pointsByPlayer: {}, points: 0 };
  for (const wave of [10, 20]) {
    const cands = [];
    for (const ce of ev.cities) {
      for (const m of ce.reinf) {
        const pl = byId.get(m.playerId);
        if (!pl || !pl.hqEligible) continue;
        const rows = depletedRows(ce, m.march, wave);
        const v = rowsValue(rows);
        if (v > 0) cands.push({ playerId: m.playerId, fromCity: ce.C.c.id, marchIndex: m.index, rows, value: v });
      }
    }
    cands.sort((x, y) => y.value - x.value || cmpStr(x.playerId, y.playerId) || x.marchIndex - y.marchIndex);
    const chosen = [], seen = new Set();
    for (const c of cands) if (chosen.length < maxMarches && !seen.has(c.playerId)) { chosen.push(c); seen.add(c.playerId); }
    for (const c of cands) if (chosen.length < maxMarches && !chosen.includes(c)) chosen.push(c);
    chosen.sort((x, y) => y.value - x.value || cmpStr(x.playerId, y.playerId) || x.marchIndex - y.marchIndex);
    // leader: participant profile with the lowest requirement
    let leader = null, req = hqRequiredValue(level, wave, a);
    if (a.useOwnerProfile !== false) {
      for (const id of [...new Set(chosen.map(c => c.playerId))].sort(cmpStr)) {
        const prof = byId.get(id).profile;
        if (!prof) continue;
        const r = hqRequiredValue(level, wave, a, prof);
        if (r < req - EPS) { req = r; leader = id; }
      }
    }
    const allRows = chosen.flatMap(c => c.rows);
    const eff = allRows.length ? effectiveValue(allRows) : 0;
    const holds = eff >= req - EPS && chosen.length > 0;
    const killFrac = holds ? 1 : Math.min(1, req > 0 ? eff / req : 0);
    const ks = allRows.length ? killShare(allRows) : [];
    const shares = {};
    let i = 0;
    for (const c of chosen) for (const _ of c.rows) { shares[c.playerId] = (shares[c.playerId] || 0) + ks[i++]; }
    const hp = hqPoints(level, wave, { killFrac, shares });
    for (const [id, s] of Object.entries(hp.byPlayer)) out.pointsByPlayer[id] = (out.pointsByPlayer[id] || 0) + s;
    out.points += hp.total;
    out[`wave${wave}`] = chosen.map(c => ({ playerId: c.playerId, march: sortRows(c.rows), fromCity: c.fromCity, marchIndex: c.marchIndex, value: c.value }));
    out[`holds${wave}`] = holds;
    out[`required${wave}`] = req;
    out[`value${wave}`] = eff;
    out[`leader${wave}`] = leader;
    if (!holds) warnings.push(`HQ wave ${wave} (Viking King) is not fully covered: ${fmtShort(eff)} of ${fmtShort(req)} value with ${chosen.length} march(es).`);
  }
  return out;
}

// ---------------------------------------------------------------- public API
/**
 * optimize(players, event, opts?) -> Allocation
 * opts: { now?: ms (createdAt), trigger?: 'auto'|'manual',
 *         personal?: true (default: honour maximizePersonal when it costs < 0.5% alliance points) | false | 'force' (always honour) }
 */
export function optimize(players, event, opts = {}) {
  const ctx = buildContext(players || [], event || {}, opts);
  const { level, a, P, byId } = ctx;
  const warnings = [];
  const simCache = new Map();
  const wantPersonal = opts.personal !== false && P.some(p => p.maxPersonal);
  let ev = solve(ctx, wantPersonal, simCache);
  if (wantPersonal && opts.personal !== 'force') {
    const neutral = solve(ctx, false, simCache);
    if (neutral.held > ev.held || (neutral.held === ev.held && neutral.points * 0.995 > ev.points)) { // alliance points always win
      warnings.push('Personal-points preferences were not applied: they would have cost alliance points.');
      ev = neutral;
    }
  }

  // ---- assemble
  const cityOut = new Map();
  for (const ce of ev.cities) {
    const C = ce.C;
    cityOut.set(C.c.id, {
      ownerId: C.c.id, ownerName: C.c.owner.name, online: C.c.owner.online,
      keepHome: ce.home, reinforcers: ce.reinf.map(m => ({ playerId: m.playerId, marchIndex: m.index, march: m.march })),
      value: ce.value, effectiveValue: ce.eff, required: C.c.reqHold, requiredSurvive: C.c.reqSurv,
      target: C.target, soleReinforcer: C.exclusive || null,
      holds: !!ce.sim.holds, survives: !!ce.sim.survives, brokenAt: ce.sim.brokenAt ?? null,
      knockedOutAt: ce.sim.knockedOutAt ?? null,
      expectedPoints: ce.pts.total, ownerPoints: ce.pts.owner, reinforcePoints: ce.pts.reinforce,
      pointsByPlayer: ce.pts.byPlayer, killShares: ce.shares,
    });
  }
  const cities = [...cityOut.values()];
  const hq = planHQ(ctx, ev, warnings);
  const hqByMarch = new Map(); // "player|index" -> [waves]
  for (const w of [10, 20]) for (const e of hq[`wave${w}`]) {
    const k = `${e.playerId}|${e.marchIndex}`;
    hqByMarch.set(k, [...(hqByMarch.get(k) || []), w]);
  }

  const playersOut = P.map(p => {
    const m = ev.mats.get(p.id);
    const marches = m.marches.map((mm, i) => ({
      index: i + 1, to: mm.to, troops: mm.rows, count: countOf(mm.rows), value: rowsValue(mm.rows),
      hqWaves: hqByMarch.get(`${p.id}|${i + 1}`) || [],
    }));
    const hqMarches = [];
    for (const w of [10, 20]) for (const e of hq[`wave${w}`]) if (e.playerId === p.id) {
      hqMarches.push({ to: 'HQ', wave: w, temporary: true, fromCity: e.fromCity, marchIndex: e.marchIndex, troops: e.march });
    }
    let pts = hq.pointsByPlayer[p.id] || 0;
    for (const c of cities) pts += c.pointsByPlayer[p.id] || 0;
    const notes = [];
    if (p.forcedHomeCount > 0) notes.push(`${fmtShort(p.forcedHomeCount)} troops exceed your ${p.queue} × ${fmtShort(p.size)} march capacity and stay home (they defend your city).`);
    if (p.total === 0) notes.push('No troops entered.');
    else if (p.queue === 0 || p.size === 0) notes.push('March queue or march size missing: all troops stay home.');
    if (p.maxPersonal) {
      const sole = cities.filter(c => c.soleReinforcer === p.id).map(c => c.ownerName);
      notes.push(sole.length ? `Personal points: you are the only reinforcer of ${sole.join(', ')}.` : 'Personal points: no city could be held by one of your marches alone.');
    }
    return {
      playerId: p.id, name: p.name, marches: [...marches, ...hqMarches], keepHome: m.keepHome,
      keepHomeCount: countOf(m.keepHome), expectedPoints: pts, notes,
    };
  });

  const held = cities.filter(c => c.holds).length, surviving = cities.filter(c => c.survives).length;
  if (held < cities.length) {
    warnings.push(`Only ${held}/${cities.length} cities kill 100% of every wave through wave ${a.throughWave} at difficulty ${level} (${surviving} survive under the 50% rule). Total alliance strength is not enough; the plan maximizes points.`);
    for (const c of cities.filter(c => !c.holds)) {
      warnings.push(`${c.ownerName}'s city: ${c.survives ? 'survives but misses 100% kills' : 'fails'} from wave ${c.brokenAt}${c.knockedOutAt ? `, knocked out at wave ${c.knockedOutAt}` : ''} (garrison ${fmtShort(c.effectiveValue)} of ${fmtShort(c.required)} needed).`);
    }
  }
  const unplanned = cities.filter(c => c.target === 'hold' && !c.holds);
  if (unplanned.length) warnings.push(`${unplanned.length} city/cities planned to hold failed the battle check after ${ev.rounds} repair round(s).`);

  const expectedAlliancePoints = cities.reduce((s, c) => s + c.expectedPoints, 0) + hq.points;
  return {
    eventId: event?.id ?? null,
    createdAt: opts.now ?? Date.now(),
    trigger: opts.trigger || 'manual',
    difficulty: level,
    assumptions: a,
    cities,
    hq: {
      wave10: hq.wave10, wave20: hq.wave20, holds10: hq.holds10, holds20: hq.holds20,
      required10: hq.required10, required20: hq.required20, value10: hq.value10, value20: hq.value20,
      leader10: hq.leader10, leader20: hq.leader20, points: hq.points, pointsByPlayer: hq.pointsByPlayer,
    },
    players: playersOut,
    totals: {
      expectedAlliancePoints, cityPoints: expectedAlliancePoints - hq.points, hqPoints: hq.points,
      citiesHeld: held, citiesSurviving: surviving, citiesTotal: cities.length, warnings,
      personalApplied: wantPersonal && !warnings.some(w => w.startsWith('Personal-points')),
    },
  };
}

/** Human-readable instructions for one player. */
export function explain(allocation, playerId) {
  const pl = allocation?.players?.find(p => p.playerId === playerId);
  if (!pl) return ['You are not in this plan.'];
  const nameOf = id => allocation.players.find(p => p.playerId === id)?.name || id;
  const lines = [];
  const cityMarches = pl.marches.filter(m => m.to !== 'HQ');
  if (!cityMarches.length) lines.push('No reinforcement marches for you in this plan.');
  for (const m of cityMarches) {
    lines.push(`Send march ${m.index} (${describeRows(m.troops)}) to ${nameOf(m.to)}'s city.`);
  }
  const kh = countOf(pl.keepHome || []);
  lines.push(kh > 0 ? `Keep ${fmtShort(kh)} troops home (${describeRows(pl.keepHome)}); they defend your own city.` : 'Keep 0 troops home: send everything out.');
  const hqs = pl.marches.filter(m => m.to === 'HQ').sort((x, y) => x.wave - y.wave || x.marchIndex - y.marchIndex);
  for (const h of hqs) {
    const from = nameOf(h.fromCity);
    if (h.wave === 10) lines.push(`Before wave 10 (after wave 9 fully ends): recall march ${h.marchIndex} from ${from}'s city and send it to the Alliance HQ for the Viking King. Send it back to ${from}'s city before wave 11 starts.`);
    else lines.push(`Before wave 20 (after wave 19 fully ends): recall march ${h.marchIndex} from ${from}'s city and send it to the Alliance HQ for the final Viking King (wave 20 is the last wave, no need to return).`);
  }
  const city = allocation.cities.find(c => c.ownerId === playerId);
  if (city) {
    const by = new Map();
    for (const r of city.reinforcers) by.set(r.playerId, (by.get(r.playerId) || 0) + countOf(r.march));
    const list = [...by.entries()].map(([id, n]) => `${nameOf(id)} (${fmtShort(n)})`);
    lines.push(list.length ? `Your city is reinforced by ${list.join(', ')}.` : 'Nobody reinforces your city.');
    lines.push(city.holds ? 'Your city is expected to destroy every wave through the last city wave (worst case).'
      : city.survives ? `Your city is expected to survive but not kill 100% from wave ${city.brokenAt} (worst case).`
        : `Your city is expected to fail from wave ${city.brokenAt} (worst case).`);
  }
  lines.push(`Expected points: ${fmtShort(pl.expectedPoints)}.`);
  for (const n of pl.notes || []) lines.push(n);
  return lines;
}
