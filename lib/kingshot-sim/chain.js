// Successive / double rallies: each wave fights whatever the previous wave left behind.
// Used for both jobs: breaking a garrison over several waves, and holding one against them.
//
// Model
//  - The defender keeps its stats, leader trio and joiner skills for every wave; only its troops
//    shrink. (Dead troops can't fight; a double rally lands before the defender can heal.)
//  - armyMin is fixed at the start of *each* fight, so a weakened garrison also lowers the
//    army factor of the next rally hitting it.
//  - Optional reinforcements arrive before a wave and are capped by the garrison capacity.
//  - A wave that arrives after the garrison is already empty takes no losses.
//  - Roles come from the slot: the defender is always 'garrison', every wave is always 'rally'.
import { TYPES } from './db.js';
import { prepareSide, simulate, runRng } from './engine.js';
import { chainHold } from './objectives.js';
import { fightSide } from './roles.js';

const total = n => n.inf + n.cav + n.arc;
const num = v => +v || 0;
export const troopNums = n => ({ inf: num(n?.inf), cav: num(n?.cav), arc: num(n?.arc) });
export const chainCap = defender => (+defender.cap > 0 ? +defender.cap : Infinity);

export function prepareWaves(waves, heroes) {
  return waves.map(w => ({
    name: w.name,
    // w.mix (optional): tier mix saved by the optimizer / search for this wave's troops.
    A: prepareSide(fightSide(w.side, 'rally'), heroes, troopNums(w.troops), w.mix || undefined),
    reinforce: troopNums(w.reinforceTroops),
  }));
}

export function prepareChain({ defender, waves, heroes }) {
  return { D0: prepareSide(fightSide(defender, 'garrison'), heroes), cap: chainCap(defender), W: prepareWaves(waves, heroes) };
}

export function addReinforcements(d, r, cap) {
  const want = total(r);
  if (!want) return { troops: d, added: 0 };
  const room = Math.max(0, cap - total(d));
  const f = want <= room ? 1 : room / want;
  const out = { ...d };
  let added = 0;
  for (const t of TYPES) { const a = Math.floor(r[t] * f); out[t] += a; added += a; }
  return { troops: out, added };
}

// One pass through the chain. mode: 'expected' | 'mc'.
// brokenAt = first wave after which the garrison is empty, and brokenBy says how:
// 'attacker' (a clean rally win) or 'draw' (both sides wiped, which isn't a win).
export function runChain(prep, opts = {}) {
  const { D0, cap, W } = prep;
  let d = { ...D0.troops };
  const waves = [];
  let brokenAt = null, brokenBy = null;
  W.forEach((w, i) => {
    const rf = i > 0 ? addReinforcements(d, w.reinforce, cap) : { troops: d, added: 0 };
    d = rf.troops;
    const defStart = { ...d };
    const sent = { ...w.A.troops };
    if (total(d) === 0 || total(sent) === 0) {
      waves.push({ name: w.name, skipped: true, reason: total(d) === 0 ? 'garrison already empty' : 'no troops sent', sent, defStart, defLeft: { ...d }, reinforced: rf.added });
      return;
    }
    const r = simulate(w.A, { ...D0, troops: d }, opts);
    d = { ...r.remaining[1] };
    if (brokenAt == null && total(d) === 0) { brokenAt = i; brokenBy = r.winner; }
    waves.push({ name: w.name, r, sent, defStart, defLeft: { ...d }, reinforced: rf.added, armyMin: Math.min(total(sent), total(defStart)) });
  });
  const lostA = waves.reduce((a, w) => a + (w.r ? w.r.lost[0] : 0), 0);
  const lostD = waves.reduce((a, w) => a + (w.r ? w.r.lost[1] : 0), 0);
  return { waves, final: d, brokenAt, brokenBy, lostA, lostD, defStartTotal: total(D0.troops) };
}

// `runs` random chains. Set opts.seed for reproducible results. Cumulative chances by wave k:
//   breakByWave  garrison empty by then, for any reason (= winByWave + drawByWave)
//   winByWave    first emptied by a clean rally win
//   drawByWave   first emptied by a draw (neither a win nor a hold)
//   holdByWave   every attack so far was a clean hold (draws and timeouts are never holds)
export function chainMonteCarlo(prep, runs = 300, opts = {}) {
  const { seed, ...simOpts } = opts;
  const n = prep.W.length;
  const win = new Array(n).fill(0), draw = new Array(n).fill(0), hold = new Array(n).fill(0);
  let lostA = 0, lostD = 0, wavesHeld = 0, holdLeft = 0, failShare = 0, holdAll = 0;
  for (let i = 0; i < runs; i++) {
    const c = runChain(prep, { ...simOpts, ...(seed != null ? { rng: runRng(seed, i) } : {}), mode: 'mc' });
    if (c.brokenAt != null) {
      const list = c.brokenBy === 'draw' ? draw : win;
      for (let k = c.brokenAt; k < n; k++) list[k]++;
    }
    const h = chainHold(c);
    for (let k = 0; k < (h.fail ? h.fail.index : n); k++) hold[k]++;
    if (h.allHeld) holdAll++;
    wavesHeld += h.held; holdLeft += h.left; failShare += h.fail ? h.fail.foeShare : 0;
    lostA += c.lostA; lostD += c.lostD;
  }
  const rate = list => list.map(v => v / runs);
  return {
    breakByWave: win.map((v, k) => (v + draw[k]) / runs), winByWave: rate(win), drawByWave: rate(draw), holdByWave: rate(hold),
    holdAll: holdAll / runs, avgWavesHeld: wavesHeld / runs, avgHoldLeft: holdLeft / runs, avgFailFoeShare: failShare / runs,
    avgLostA: lostA / runs, avgLostD: lostD / runs, runs,
  };
}

// Defender troops left after wave k (expected mode), for searching the next wave's rally.
export function remainingAfter(prep, k, opts = {}) {
  const c = runChain({ ...prep, W: prep.W.slice(0, k + 1) }, opts);
  return c.final;
}
