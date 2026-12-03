// Viking Vengeance points model (see docs/CONTRACTS.md "Points model").
//
//  - Owner of a city earns self_def × min(1, killFrac) for each wave that hits the city.
//  - The alliance's reinforcers in that city share reinforce × killFrac by kill share; the owner's own
//    troops kept at home take kill share too but earn no reinforce points.
//  - Hero waves (target 'online': 7/14/17) only hit online members → 0 points for an offline city.
//  - King waves (10/20, target 'hq') hit the alliance HQ only; participants split the full wave
//    reinforce score by kill share.
//  - A city that fails survival twice is knocked out: no more waves, no more points (simulateCity's
//    perWave stops at the knockout wave, so missing waves simply score 0).
//
// Pure functions, no DOM; usable in the browser and in Node.
import { VV } from '../data/vv-levels.js';

export function levelWaves(level) {
  const L = VV.levels[level - 1];
  if (!L) throw new Error(`Unknown Viking Vengeance level ${level}`);
  return L.waves;
}

/** Waves that hit a member city: [{wave, troops, self_def, reinforce, target_kind}] in order. */
export function cityWaveTable(level, { online = true, throughWave = 19 } = {}) {
  return levelWaves(level)
    .filter(w => w.wave <= throughWave && (w.target_kind === 'all' || (w.target_kind === 'online' && online)))
    .map(w => ({ wave: w.wave, troops: w.troops, self_def: w.self_def, reinforce: w.reinforce, target_kind: w.target_kind }));
}

/** King waves (HQ): [{wave, troops, reinforce}] */
export function hqWaveTable(level) {
  return levelWaves(level).filter(w => w.target_kind === 'hq')
    .map(w => ({ wave: w.wave, troops: w.troops, reinforce: w.reinforce }));
}

/** Max points a city can produce if every wave is fully destroyed: {self, reinforce, total}. */
export function cityPotential(level, { online = true, throughWave = 19 } = {}) {
  let self = 0, reinforce = 0;
  for (const w of cityWaveTable(level, { online, throughWave })) { self += w.self_def; reinforce += w.reinforce; }
  return { self, reinforce, total: self + reinforce };
}

/** Full per-level table (all waves), handy for UI: [{wave, label, target_kind, troops, self_def, reinforce}] */
export function pointsTable(level) {
  const meta = new Map((VV.waves_meta || []).map(m => [m.wave, m]));
  return levelWaves(level).map(w => ({
    wave: w.wave, label: meta.get(w.wave)?.label || '', target_kind: w.target_kind,
    troops: w.troops, self_def: w.self_def, reinforce: w.reinforce,
  }));
}

/**
 * Expected points of one city.
 * cityResult = simulateCity(...) result plus:
 *   online: bool                     owner online (Hero waves count only then)
 *   ownerId?: string
 *   shares?: { [playerId]: number }  kill share of each reinforcer (0..1, of the whole garrison);
 *                                    1 - Σshares is the owner's home troops' share (earns no reinforce points)
 *   reinforcerShare?: number         alternative to shares: total reinforcers' kill share (default 1)
 * -> { total, owner, reinforce, byPlayer: {id: pts}, perWave: [{wave, killFrac, owner, reinforce}] }
 */
export function expectedCityPoints(cityResult, level) {
  const online = cityResult.online !== false;
  const meta = new Map(levelWaves(level).map(w => [w.wave, w]));
  const shares = cityResult.shares || null;
  let rShare = cityResult.reinforcerShare;
  if (shares) rShare = Object.values(shares).reduce((s, x) => s + x, 0);
  if (rShare == null) rShare = 1;
  rShare = Math.max(0, Math.min(1, rShare));
  let owner = 0, reinforce = 0;
  const perWave = [];
  for (const pw of cityResult.perWave || []) {
    const w = meta.get(pw.wave);
    if (!w || w.target_kind === 'hq') continue;
    if (w.target_kind === 'online' && !online) continue; // Hero wave never hits an offline city
    const kf = Math.max(0, Math.min(1, pw.killFrac ?? (pw.met || pw.survived ? 1 : 0)));
    const o = w.self_def * kf, r = w.reinforce * kf * rShare;
    owner += o; reinforce += r;
    perWave.push({ wave: pw.wave, killFrac: kf, owner: o, reinforce: r });
  }
  const byPlayer = {};
  if (cityResult.ownerId != null) byPlayer[cityResult.ownerId] = owner;
  if (shares && rShare > 0) {
    for (const [id, s] of Object.entries(shares)) byPlayer[id] = (byPlayer[id] || 0) + reinforce * (s / rShare);
  }
  return { total: owner + reinforce, owner, reinforce, byPlayer, perWave };
}

/**
 * HQ (King) wave points: full reinforce score × killFrac, split by kill share.
 * opts = { killFrac (default 1), shares: {playerId: frac} }
 * -> { total, byPlayer }
 */
export function hqPoints(level, wave, { killFrac = 1, shares = {} } = {}) {
  const w = levelWaves(level).find(x => x.wave === wave);
  if (!w || w.target_kind !== 'hq') return { total: 0, byPlayer: {} };
  const total = w.reinforce * Math.max(0, Math.min(1, killFrac));
  const sum = Object.values(shares).reduce((s, x) => s + x, 0) || 1;
  const byPlayer = {};
  for (const [id, s] of Object.entries(shares)) byPlayer[id] = total * s / sum;
  return { total, byPlayer };
}

/**
 * A player's expected points in an Allocation (city owner points + reinforce shares + HQ shares).
 * Uses the per-city/HQ breakdown the optimizer stores (cities[].pointsByPlayer, hq.pointsByPlayer);
 * falls back to players[].expectedPoints.
 */
export function playerPoints(allocation, playerId) {
  if (!allocation) return 0;
  const cities = allocation.cities || [];
  if (cities.some(c => c.pointsByPlayer)) {
    let s = 0;
    for (const c of cities) s += c.pointsByPlayer?.[playerId] || 0;
    s += allocation.hq?.pointsByPlayer?.[playerId] || 0;
    return s;
  }
  return allocation.players?.find(p => p.playerId === playerId)?.expectedPoints || 0;
}
