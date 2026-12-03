// Realistic 25-player alliance for optimizer tests (deterministic, no randomness at import time).
//  - 5 whales: T10/T11 with TrueGold, ~1.2–3M troops, marchQueue 5–6, marchSize 150–200k, strong profiles
//  - 10 mid players: T8–T9 (some T10), ~300–800k troops, marchQueue 4–5, marchSize 60–120k
//  - 10 small players: T5–T7, ~50–200k troops, marchQueue 3–4, marchSize 30–50k
//  ~1/3 maximizePersonal, ~70% online. Most players have a battle-report profile (stats % + Guard
//  Station heroes); a few have none (worst case: 0% stats, no heroes).

const stats = (inf, cav, arc) => ({
  inf: { atk: inf[0], def: inf[1], let: inf[2], hp: inf[3] },
  cav: { atk: cav[0], def: cav[1], let: cav[2], hp: cav[3] },
  arc: { atk: arc[0], def: arc[1], let: arc[2], hp: arc[3] },
});
// scale a base report profile (inf atk 250 / def 280 / let 200 / hp 230 %) by f
const statsScaled = f => {
  const r = v => Math.round(v * f);
  return stats([r(250), r(280), r(200), r(230)], [r(240), r(260), r(210), r(220)], [r(255), r(250), r(220), r(215)]);
};
const heroes = (inf, cav, arc, lv = 5) => ({
  inf: inf ? { hero: inf, lv: [lv, lv, lv] } : null,
  cav: cav ? { hero: cav, lv: [lv, lv, lv] } : null,
  arc: arc ? { hero: arc, lv: [lv, lv, lv] } : null,
});
const profile = (f, h) => ({ stats: statsScaled(f), heroes: h, source: 'manual', updatedAt: 1764700000000 });

// troops split ~ 45% inf / 25% cav / 30% arc (close to the best garrison mix), tiers given as [tier, tg, share]
function troops(total, tiers, mix = [0.45, 0.25, 0.30]) {
  const rows = [];
  ['inf', 'cav', 'arc'].forEach((type, ti) => {
    for (const [tier, tg, share] of tiers) {
      const count = Math.round(total * mix[ti] * share);
      if (count > 0) rows.push({ type, tier, tg, count });
    }
  });
  return rows;
}

const P = (id, name, o) => ({
  id, name, marchQueue: o.q, marchSize: o.size, troops: o.troops, maximizePersonal: !!o.mp, online: o.on !== false,
  ...(o.cap ? { cityCap: o.cap } : {}), ...(o.hq === false ? { hqEligible: false } : {}),
  ...(o.profile ? { profile: o.profile } : {}), notes: '', updatedAt: 1764700000000,
});

export const SAMPLE_PLAYERS = [
  // ---- whales
  P('p01', 'Ragnar', { q: 6, size: 200000, mp: true, troops: troops(3000000, [['T11', 2, 0.5], ['T10', 5, 0.4], ['T9', 0, 0.1]]), profile: profile(1.5, heroes('Amadeus', 'Jabel', 'Saul')) }),
  P('p02', 'Freya', { q: 6, size: 190000, mp: true, troops: troops(2400000, [['T11', 0, 0.3], ['T10', 4, 0.6], ['T9', 0, 0.1]]), profile: profile(1.4, heroes('Zoe', 'Hilde', 'Marlin')) }),
  P('p03', 'Bjorn', { q: 5, size: 180000, troops: troops(2000000, [['T10', 3, 0.7], ['T9', 0, 0.3]]), profile: profile(1.3, heroes('Helga', 'Jabel', 'Saul')) }),
  P('p04', 'Astrid', { q: 6, size: 170000, mp: true, on: false, troops: troops(1600000, [['T10', 2, 0.6], ['T9', 0, 0.4]]), profile: profile(1.25, heroes('Eric', 'Petra', 'Jaeger')) }),
  P('p05', 'Ivar', { q: 5, size: 150000, troops: troops(1200000, [['T10', 0, 0.5], ['T9', 0, 0.5]]), cap: 900000, profile: profile(1.2, heroes('Amadeus', 'Chenko', 'Amane')) }),
  // ---- mid
  P('p06', 'Sigrid', { q: 5, size: 120000, mp: true, troops: troops(800000, [['T10', 0, 0.3], ['T9', 0, 0.7]]), profile: profile(1.0, heroes('Howard', 'Chenko', 'Amane')) }),
  P('p07', 'Leif', { q: 5, size: 110000, troops: troops(700000, [['T9', 0, 0.8], ['T8', 0, 0.2]]), profile: profile(1.0, heroes('Howard', 'Gordon', 'Quinn')) }),
  P('p08', 'Ingrid', { q: 4, size: 100000, mp: true, on: false, troops: troops(650000, [['T9', 0, 0.6], ['T8', 0, 0.4]]), profile: profile(0.9, heroes('Howard', 'Chenko', 'Yeonwoo')) }),
  P('p09', 'Erik', { q: 4, size: 100000, troops: troops(600000, [['T9', 0, 0.5], ['T8', 0, 0.5]]), profile: profile(0.9, heroes('Amadeus', null, 'Amane')) }),
  P('p10', 'Gunnar', { q: 5, size: 90000, on: false, troops: troops(550000, [['T9', 0, 0.4], ['T8', 0, 0.6]]), profile: profile(0.85, heroes('Howard', 'Chenko', null)) }),
  P('p11', 'Helga', { q: 4, size: 90000, mp: true, troops: troops(500000, [['T9', 0, 0.5], ['T8', 0, 0.5]]), profile: profile(0.8, heroes('Howard', 'Chenko', 'Amane')) }),
  P('p12', 'Olaf', { q: 4, size: 80000, troops: troops(450000, [['T8', 0, 1]]), hq: false, profile: profile(0.8, heroes('Howard', 'Gordon', 'Quinn')) }),
  P('p13', 'Solveig', { q: 4, size: 80000, on: false, troops: troops(400000, [['T8', 0, 0.7], ['T7', 0, 0.3]]), profile: profile(0.7, heroes(null, 'Chenko', 'Amane')) }),
  P('p14', 'Torvald', { q: 4, size: 70000, troops: troops(350000, [['T9', 0, 0.3], ['T8', 0, 0.7]]) }), // no profile
  P('p15', 'Runa', { q: 4, size: 60000, mp: true, troops: troops(300000, [['T8', 0, 1]]), profile: profile(0.7, heroes('Howard', null, 'Yeonwoo')) }),
  // ---- small
  P('p16', 'Knut', { q: 4, size: 50000, troops: troops(200000, [['T7', 0, 1]]), profile: profile(0.5, heroes('Howard', null, null, 3)) }),
  P('p17', 'Dagny', { q: 4, size: 50000, mp: true, on: false, troops: troops(180000, [['T7', 0, 0.6], ['T6', 0, 0.4]]), profile: profile(0.45, heroes(null, 'Chenko', null, 3)) }),
  P('p18', 'Halvar', { q: 3, size: 45000, troops: troops(160000, [['T7', 0, 0.5], ['T6', 0, 0.5]]), profile: profile(0.45, null) }),
  P('p19', 'Ylva', { q: 3, size: 40000, troops: troops(150000, [['T6', 0, 1]]), cap: 300000 }), // no profile
  P('p20', 'Arne', { q: 3, size: 40000, on: false, troops: troops(130000, [['T6', 0, 0.6], ['T5', 0, 0.4]]), profile: profile(0.4, heroes('Howard', null, null, 2)) }),
  P('p21', 'Thyra', { q: 3, size: 35000, troops: troops(110000, [['T6', 0, 0.5], ['T5', 0, 0.5]]), profile: profile(0.35, null) }),
  P('p22', 'Ulf', { q: 3, size: 35000, mp: true, troops: troops(90000, [['T5', 0, 1]]), profile: profile(0.3, null) }),
  P('p23', 'Kari', { q: 3, size: 30000, on: false, troops: troops(80000, [['T6', 0, 0.3], ['T5', 0, 0.7]]) }), // no profile
  P('p24', 'Embla', { q: 3, size: 30000, troops: troops(60000, [['T5', 0, 1]]), profile: profile(0.3, heroes(null, null, 'Yeonwoo', 2)) }),
  P('p25', 'Sten', { q: 3, size: 30000, troops: troops(50000, [['T5', 0, 1]]), profile: profile(0.25, null) }),
];

export const sampleEvent = (difficulty, assumptions = {}) => ({
  id: `test-d${difficulty}`, title: `Test difficulty ${difficulty}`, difficulty,
  startsAt: 1764800000000, status: 'locked', createdAt: 1764700000000,
  assumptions: { throughWave: 19, vikingStatPct: 0, defenderStatPct: 0, safetyMargin: 1.10, assumeAllOnline: true,
    targetRule: 'kill100', successRule: 'kill50', hqMarches: 15, useOwnerProfile: true, ...assumptions },
});
