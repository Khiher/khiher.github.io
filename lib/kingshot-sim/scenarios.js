// What a candidate is tested against. Each scenario connects the engine to one objective:
//   role             which side the candidate plays ('rally' | 'garrison')
//   evaluate(P)      expected-value result for prepared side P: { key, r, success, ... }
//   chance(P, o)     Monte Carlo: { key, success, draw, ... } (o: { runs, seed, pause })
//   foeTotal         largest opposing army, to bound the size scan
//   fights           fights per evaluation (for progress)
// Opponents are prepared once, up front, and never changed by a search.
import { simulate, monteCarlo } from './engine.js';
import { runChain, chainMonteCarlo } from './chain.js';
import {
  rallyKey, rallyChanceKey, threatKey, threatSummary, threatChance, threatChanceKey,
  chainHold, chainHoldKey, chainChanceKey,
} from './objectives.js';

const sum = n => n.inf + n.cav + n.arc;

// Rally vs one prepared garrison.
export function rallyScenario(garrison, opts = {}) {
  return {
    role: 'rally', kind: 'rally', fights: 1, foeTotal: sum(garrison.troops),
    evaluate(P) {
      const r = simulate(P, garrison, opts);
      return { key: rallyKey(r), r, success: r.winner === 'attacker' };
    },
    async chance(P, { runs, seed }) {
      const mc = monteCarlo(P, garrison, runs, { ...opts, seed });
      return { key: rallyChanceKey(mc), success: mc.winRate, draw: mc.drawRate, mc, runs };
    },
  };
}

// Garrison vs one or more possible rallies, each hitting the full garrison.
// threats: [{ name, weight, P }]
export function threatScenario(threats, opts = {}) {
  const weights = threats.map(t => t.weight);
  return {
    role: 'garrison', kind: 'threats', fights: threats.length, threats,
    foeTotal: Math.max(0, ...threats.map(t => sum(t.P.troops))),
    evaluate(P) {
      const results = threats.map(t => simulate(t.P, P, opts));
      const summary = threatSummary(results, weights);
      return { key: threatKey(results, weights), results, summary, r: results[summary.worst], success: summary.allHeld };
    },
    async chance(P, { runs, seed, pause }) {
      const mcs = [];
      for (const t of threats) {
        mcs.push(monteCarlo(t.P, P, runs, { ...opts, seed }));
        await pause?.();
      }
      const c = threatChance(mcs, threats.map(t => ({ own: sum(P.troops), foe: sum(t.P.troops) })), weights);
      return { key: threatChanceKey(c), success: c.worstHold, draw: c.worstDraw, ...c, mcs, runs };
    },
  };
}

// Garrison vs successive rallies. waves: prepareWaves() output, cap: garrison capacity for reinforcements.
export function wavesScenario(waves, cap, opts = {}) {
  const chainFor = P => ({ D0: P, cap, W: waves });
  return {
    role: 'garrison', kind: 'waves', fights: waves.length, waves,
    foeTotal: Math.max(0, ...waves.map(w => sum(w.A.troops))),
    evaluate(P) {
      const chain = runChain(chainFor(P), opts);
      const hold = chainHold(chain);
      const last = hold.fail?.index ?? chain.waves.findLastIndex(w => w.r);
      return { key: chainHoldKey(chain), chain, hold, r: chain.waves[last]?.r || null, success: hold.allHeld };
    },
    async chance(P, { runs, seed }) {
      const mc = chainMonteCarlo(chainFor(P), runs, { ...opts, seed });
      return { key: chainChanceKey(mc), success: mc.holdAll, draw: mc.drawByWave.at(-1) ?? 0, mc, runs };
    },
  };
}
