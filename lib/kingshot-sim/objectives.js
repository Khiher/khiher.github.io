// What "better" means for each job. Pure functions: no engine calls, no state, no randomness.
//
// Every ranking is a list of numbers (a "key") compared left to right, bigger is better.
// A key never mixes goals into one weighted number, so a lower goal can't outvote a higher one.
//
// How a fight ends (engine: r.winner)
//   'attacker'  the rally has troops left, the garrison has none   → rally WIN
//   'defender'  the garrison has troops left, the rally has none   → garrison HOLD
//   'draw'      both hit zero in the same round                    → neither (shown separately)
//   'timeout'   the simulator's round limit                        → neither
//
// RALLY (break one garrison)
//   1. win
//   2. if it wins: fewest own losses
//      if it doesn't: most garrison destroyed, then fewest own losses
//   A draw isn't a win. It ranks above losses only because it destroyed the whole garrison.
//
// GARRISON vs one or several possible rallies (each one hits the full garrison)
//   1. worst case:   holds against every rally?
//   2. average:      weighted share of rallies it holds against
//   3. worst case:   lowest margin over all rallies
//   4. average:      weighted average margin
//   margin = (own troops left / own start) - (attackers left / attackers start), from -1 to 1:
//   a hold gives the share of the garrison still standing, a loss gives minus the share of the
//   rally still alive, and a draw gives 0. Worst case comes before average on survival, and
//   again on margin. Survival comes first because if one rally can't be stopped, its margin
//   shouldn't decide how the garrison does against the others. Worst margins less than
//   MARGIN_TIE apart count as equal so the average can decide: smaller gaps are within model
//   noise. With one rally this is: hold, then most troops left, else fewest attackers left.
//   ("Heavier attacker losses" can't separate two holds: a held fight always wipes the whole
//   rally. It only matters when the garrison falls, where it is the same as fewest left.)
//
// GARRISON vs successive rallies (survivors carry over)
//   1. waves survived before the first one that isn't a clean hold
//   2. troops left at the end (0 unless every wave was held)
//   3. fewest attackers alive (as a share) in the wave that ended the streak

export const MARGIN_TIE = 0.005;    // expected mode: half a percentage point
export const CHANCE_STEP = 0.05;    // Monte Carlo chances are compared in 5-point steps
export const WAVE_STEP = 0.05;      // Monte Carlo average waves survived, in 0.05-wave steps

const sum = n => n.inf + n.cav + n.arc;
const step = (v, s) => Math.round(v / s + 1e-9);
const floorStep = (v, s) => Math.floor(v / s + 1e-9);

export function compareKeys(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (b[i] ?? 0) - (a[i] ?? 0);
    if (d) return d; // > 0 when b is better, so list.sort(compareKeys) puts the best first
  }
  return 0;
}

// One fight from one side's point of view. role: 'rally' (engine side 0) or 'garrison' (side 1).
export function fightView(r, role) {
  const me = role === 'garrison' ? 1 : 0, foe = 1 - me;
  const good = role === 'garrison' ? 'defender' : 'attacker';
  const bad = role === 'garrison' ? 'attacker' : 'defender';
  return {
    result: r.winner === good ? 'success' : r.winner === bad ? 'failure' : r.winner,
    success: r.winner === good,
    ownStart: sum(r.start[me]), ownLeft: sum(r.remaining[me]), ownLost: r.lost[me],
    foeStart: sum(r.start[foe]), foeLeft: sum(r.remaining[foe]), foeLost: r.lost[foe],
  };
}

// ---------- rally ----------
export function rallyKey(r) {
  const v = fightView(r, 'rally');
  return v.success ? [1, -v.ownLost, 0] : [0, v.foeLost, -v.ownLost];
}

// mc: { winRate, avgLost: [rally, garrison] }
export function rallyChanceKey(mc) {
  const chance = step(mc.winRate, CHANCE_STEP);
  return chance > 0 ? [chance, -mc.avgLost[0], mc.avgLost[1]] : [0, mc.avgLost[1], -mc.avgLost[0]];
}

// ---------- garrison vs a list of possible rallies ----------
export function holdMargin(r) {
  const v = fightView(r, 'garrison');
  return (v.ownStart ? v.ownLeft / v.ownStart : 0) - (v.foeStart ? v.foeLeft / v.foeStart : 0);
}

// Blank or invalid weight = 1. Weights only shape the averages, never the worst case.
export function cleanWeights(weights, n) {
  const w = Array.from({ length: n }, (_, i) => {
    const v = weights?.[i];
    return v === '' || v == null || !Number.isFinite(+v) || +v < 0 ? 1 : +v;
  });
  return w.some(v => v > 0) ? w : w.map(() => 1);
}
export function weightedMean(values, weights) {
  const w = cleanWeights(weights, values.length);
  const tot = w.reduce((a, b) => a + b, 0) || 1;
  return values.reduce((a, v, i) => a + v * w[i], 0) / tot;
}

// Summary of one garrison against every possible rally. worst = index of the hardest rally.
export function threatSummary(results, weights) {
  const held = results.map(r => r.winner === 'defender');
  const margins = results.map(holdMargin);
  const order = margins.map((m, i) => i).sort((a, b) => (held[a] - held[b]) || (margins[a] - margins[b]));
  return {
    held, margins, heldCount: held.filter(Boolean).length, total: results.length,
    allHeld: results.length > 0 && held.every(Boolean),
    heldShare: weightedMean(held.map(Number), weights),
    worst: order[0] ?? -1, worstMargin: Math.min(...margins), avgMargin: weightedMean(margins, weights),
  };
}
export function threatKey(results, weights) {
  const s = threatSummary(results, weights);
  return [+s.allHeld, s.heldShare, floorStep(s.worstMargin, MARGIN_TIE), s.avgMargin, s.worstMargin];
}

// Expected-value label for one garrison. "holds all" needs a clean hold against every rally.
// Rallies that beat it, draws and unfinished fights are named separately.
export function threatVerdict(results, names) {
  const named = w => names.filter((_, i) => results[i].winner === w);
  const held = results.filter(r => r.winner === 'defender').length, total = results.length;
  const success = total > 0 && held === total;
  const one = { defender: 'holds', attacker: 'falls', draw: 'draw', timeout: 'no result' };
  return {
    success, held, total,
    label: total === 1 ? one[results[0].winner] : success ? 'holds all' : `holds ${held} of ${total}`,
    beatenBy: named('attacker'), draws: named('draw'), noResult: named('timeout'),
  };
}

// mcs: one monteCarlo() result per rally, starts: [{ own, foe }] troop totals per rally.
export function threatChance(mcs, starts, weights) {
  const hold = mcs.map(m => m.holdRate);
  const margins = mcs.map((m, i) => m.avgLeft[1] / (starts[i].own || 1) - m.avgLeft[0] / (starts[i].foe || 1));
  const worst = hold.map((h, i) => i).sort((a, b) => (hold[a] - hold[b]) || (margins[a] - margins[b]))[0] ?? -1;
  return {
    hold, worst, worstHold: Math.min(...hold), avgHold: weightedMean(hold, weights),
    worstDraw: Math.max(...mcs.map(m => m.drawRate)),
    worstMargin: Math.min(...margins), avgMargin: weightedMean(margins, weights),
  };
}
export function threatChanceKey(c) {
  return [step(c.worstHold, CHANCE_STEP), step(c.avgHold, CHANCE_STEP),
    floorStep(c.worstMargin, MARGIN_TIE), c.avgMargin, c.worstMargin];
}

// ---------- garrison vs successive rallies ----------
// Read a runChain() result as a defence. Counting stops at the first wave that isn't a clean
// hold: later waves meet a building that has already fallen, even if reinforcements arrive.
// Waves that send no troops are not attacks and aren't counted.
// foeLost only includes counted waves. hardest = the wave that ended the streak or, if every wave
// was held, the one that cost the largest share of the garrison at that point (-1 = none).
export function chainHold(c) {
  let held = 0, total = 0, fail = null, foeLost = 0, hardest = -1, worstShare = -1;
  c.waves.forEach((w, index) => {
    if (sum(w.sent) === 0) return;
    total++;
    if (fail) return;
    if (w.skipped) { fail = { index, kind: 'empty', foeLeft: sum(w.sent), foeShare: 1 }; return; }
    foeLost += w.r.lost[0];
    const share = w.r.lost[1] / (sum(w.r.start[1]) || 1);
    if (share > worstShare) { worstShare = share; hardest = index; }
    if (w.r.winner === 'defender') { held++; return; }
    const foeLeft = sum(w.r.remaining[0]);
    fail = { index, kind: w.r.winner === 'attacker' ? 'broken' : w.r.winner, foeLeft, foeShare: foeLeft / (sum(w.sent) || 1) };
  });
  return { held, total, fail, allHeld: total > 0 && !fail, left: fail ? 0 : sum(c.final), foeLost, hardest: fail ? fail.index : hardest };
}
export function chainHoldKey(c) {
  const h = chainHold(c);
  return [h.held, h.left, h.fail ? -h.fail.foeShare : 0];
}
// mc: chainMonteCarlo() result.
export function chainChanceKey(mc) {
  return [step(mc.avgWavesHeld, WAVE_STEP), mc.avgHoldLeft, -mc.avgFailFoeShare];
}

// ---------- rally chain (attacker, several waves) ----------
// state: { won, left, lostA }. left = garrison troops, won = the last fight was a clean win.
// A clean break comes first (fewest own losses), then the least garrison left. A draw leaves
// 0 garrison, so it ranks just below a clean break without counting as one.
export function rallyChainKey(s) {
  return s.won ? [1, -s.lostA, 0] : [0, -s.left, -s.lostA];
}

// ---------- smallest size that works ----------
// Winning isn't guaranteed to be monotonic in army size (armyMin and rounding change with it),
// so this scans sizes from `lo` to `hi` first, then bisects only inside the first
// fail → pass step.
//   size         smallest size found, and it was really tested
//   monotonic    no larger sampled size failed
//   reliableFrom every sampled size from here up to hi passed (null if hi itself fails)
//   failsAbove   sampled sizes above `size` that failed
// Pass/fail flips between two sampled sizes can be missed, so this is never a proof.
export function smallestPassing(ok, { lo = 100, hi, samples = 60, extra = [], tol } = {}) {
  lo = Math.max(1, Math.round(lo)); hi = Math.max(lo, Math.round(hi));
  const grid = new Set([lo, hi]);
  for (let i = 1; i < samples - 1; i++) grid.add(Math.round(lo * Math.pow(hi / lo, i / (samples - 1))));
  for (const x of extra) if (x >= lo && x <= hi) grid.add(Math.round(x));
  const sizes = [...grid].sort((a, b) => a - b);
  const pass = sizes.map(n => !!ok(n));
  const first = pass.indexOf(true);
  if (first < 0) return { size: null, monotonic: null, reliableFrom: null, failsAbove: [], lo, hi, tested: sizes.length };
  let tested = sizes.length;
  let good = sizes[first];
  if (first > 0) {
    let bad = sizes[first - 1];
    while (good - bad > Math.max(1, tol ?? Math.max(10, good * 0.002))) {
      const mid = Math.floor((bad + good) / 2);
      tested++;
      if (ok(mid)) good = mid; else bad = mid;
    }
  }
  const failsAbove = sizes.filter((n, i) => i > first && !pass[i]);
  const lastFail = pass.lastIndexOf(false);
  const reliableFrom = lastFail < first ? good : (lastFail === sizes.length - 1 ? null : sizes[lastFail + 1]);
  return { size: good, monotonic: !failsAbove.length, reliableFrom, failsAbove, lo, hi, tested };
}
