// node test/optimizer.test.js
import assert from 'node:assert';
import { optimize, explain } from '../tools/vikings/js/optimizer.js';
import { playerPoints, cityPotential, cityWaveTable, expectedCityPoints, hqPoints } from '../tools/vikings/js/points.js';
import { simulateCity, requiredValue, effectiveValue } from '../tools/vikings/js/garrison.js';
import { SAMPLE_PLAYERS, sampleEvent } from './fixtures/players-sample.js';

const rowKey = r => `${r.type}|${r.tier}|${r.tg || 0}`;
const count = rows => rows.reduce((s, r) => s + r.count, 0);
const byKey = rows => { const m = new Map(); for (const r of rows) m.set(rowKey(r), (m.get(rowKey(r)) || 0) + r.count); return m; };
const strip = al => JSON.stringify({ ...al, createdAt: 0 });

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };

// ---------------------------------------------------------------- points.js
test('points: potential and wave tables', () => {
  const on = cityWaveTable(1, { online: true }), off = cityWaveTable(1, { online: false });
  assert.strictEqual(on.length, 18);           // waves 1..19 minus King wave 10
  assert.strictEqual(off.length, 15);          // minus Hero waves 7/14/17
  const pot = cityPotential(1, { online: true });
  assert.strictEqual(pot.total, on.reduce((s, w) => s + w.self_def + w.reinforce, 0));
  const perWave = on.map(w => ({ wave: w.wave, killFrac: 1 }));
  const r = expectedCityPoints({ perWave, online: true, ownerId: 'o', shares: { a: 0.6, b: 0.2 } }, 1);
  assert.ok(Math.abs(r.owner - pot.self) < 1e-6);
  assert.ok(Math.abs(r.reinforce - pot.reinforce * 0.8) < 1e-6);
  assert.ok(Math.abs(r.byPlayer.a - pot.reinforce * 0.6) < 1e-6);
  const offR = expectedCityPoints({ perWave, online: false, ownerId: 'o' }, 1); // Hero waves never count offline
  assert.ok(Math.abs(offR.total - cityPotential(1, { online: false }).total) < 1e-6);
  const hq = hqPoints(1, 10, { shares: { a: 3, b: 1 } });
  assert.strictEqual(hq.total, 138000);
  assert.strictEqual(hq.byPlayer.a, 103500);
});

// ---------------------------------------------------------------- constraints
function checkConstraints(players, al) {
  const P = new Map(players.map(p => [p.id, p]));
  const cityIds = new Set(al.cities.map(c => c.ownerId));
  assert.strictEqual(al.cities.length, players.length);
  for (const po of al.players) {
    const p = P.get(po.playerId);
    const city = po.marches.filter(m => m.to !== 'HQ');
    assert.ok(city.length <= p.marchQueue, `${p.name}: ${city.length} marches > queue ${p.marchQueue}`);
    for (const m of city) {
      assert.ok(count(m.troops) <= p.marchSize, `${p.name}: march ${count(m.troops)} > size ${p.marchSize}`);
      assert.ok(count(m.troops) > 0, `${p.name}: empty march`);
      assert.notStrictEqual(m.to, p.id, `${p.name} reinforces own city`);
      assert.ok(cityIds.has(m.to));
    }
    // conservation, per troop row: marches + home == owned
    const sent = byKey([...city.flatMap(m => m.troops), ...po.keepHome]);
    const own = byKey(p.troops);
    assert.deepStrictEqual([...sent.entries()].sort(), [...own.entries()].sort(), `${p.name}: troops not conserved`);
  }
  for (const c of al.cities) {
    const p = P.get(c.ownerId);
    const reinf = c.reinforcers.reduce((s, r) => s + count(r.march), 0);
    if (p.cityCap) assert.ok(reinf <= p.cityCap, `${p.name}: cityCap ${p.cityCap} exceeded (${reinf})`);
    for (const r of c.reinforcers) assert.notStrictEqual(r.playerId, c.ownerId);
    if (c.soleReinforcer) assert.ok(c.reinforcers.every(r => r.playerId === c.soleReinforcer));
    // city view == player view
    for (const r of c.reinforcers) {
      const pm = al.players.find(x => x.playerId === r.playerId).marches.find(m => m.index === r.marchIndex && m.to !== 'HQ');
      assert.ok(pm && pm.to === c.ownerId);
      assert.deepStrictEqual(pm.troops, r.march);
    }
  }
  for (const w of [10, 20]) {
    const list = al.hq[`wave${w}`];
    assert.ok(list.length <= al.assumptions.hqMarches);
    for (const e of list) {
      assert.ok(P.get(e.playerId).hqEligible !== false, 'HQ march from ineligible player');
      const src = al.players.find(x => x.playerId === e.playerId).marches.find(m => m.index === e.marchIndex && m.to !== 'HQ');
      assert.ok(src && src.to === e.fromCity);
      assert.ok(count(e.march) <= count(src.troops));
    }
  }
  // points add up
  const sum = al.players.reduce((s, p) => s + playerPoints(al, p.playerId), 0);
  assert.ok(Math.abs(sum - al.totals.expectedAlliancePoints) < 1e-6 * Math.max(1, sum), 'player points != alliance points');
  assert.strictEqual(al.totals.citiesHeld, al.cities.filter(c => c.holds).length);
  assert.strictEqual(al.totals.citiesSurviving, al.cities.filter(c => c.survives).length);
}

const results = {};
const summary = [];
for (const d of [1, 5, 10, 15, 20]) {
  const t0 = performance.now();
  const al = optimize(SAMPLE_PLAYERS, sampleEvent(d), { now: 1, trigger: 'manual' });
  const ms = performance.now() - t0;
  results[d] = al;
  test(`constraints at difficulty ${d}`, () => checkConstraints(SAMPLE_PLAYERS, al));
  summary.push({ d, held: al.totals.citiesHeld, surv: al.totals.citiesSurviving, total: al.totals.citiesTotal,
    pts: al.totals.expectedAlliancePoints, hq: `${al.hq.holds10 ? 'Y' : 'N'}/${al.hq.holds20 ? 'Y' : 'N'}`, ms, warnings: al.totals.warnings.length });
}

test('determinism (same input, shuffled input order)', () => {
  const a = optimize(SAMPLE_PLAYERS, sampleEvent(10), { now: 1 });
  const shuffled = [...SAMPLE_PLAYERS].reverse().map(p => ({ ...p, troops: [...p.troops].reverse() }));
  const b = optimize(shuffled, sampleEvent(10), { now: 1 });
  assert.strictEqual(strip(a), strip(results[10]));
  assert.strictEqual(strip(b), strip(a));
});

test('difficulty 1: every city holds, nobody keeps troops home beyond march capacity', () => {
  const al = results[1];
  assert.strictEqual(al.totals.citiesHeld, al.totals.citiesTotal);
  assert.ok(al.hq.holds10 && al.hq.holds20);
  for (const po of al.players) {
    const p = SAMPLE_PLAYERS.find(x => x.id === po.playerId);
    const forced = Math.max(0, count(p.troops) - p.marchQueue * p.marchSize);
    assert.strictEqual(po.keepHomeCount, forced, `${p.name} keeps ${po.keepHomeCount} home, forced ${forced}`);
  }
  assert.strictEqual(al.hq.wave10.length, 15);
});

test('held cities pass an independent simulateCity check', () => {
  for (const d of [1, 10, 20]) {
    const al = results[d];
    for (const c of al.cities) {
      const p = SAMPLE_PLAYERS.find(x => x.id === c.ownerId);
      const rows = [...c.keepHome, ...c.reinforcers.flatMap(r => r.march)];
      const a = { ...al.assumptions, assumeAllOnline: al.assumptions.assumeAllOnline || p.online };
      const sim = simulateCity(rows, d, a, p.profile, { online: p.online });
      assert.strictEqual(sim.holds, c.holds, `d${d} ${p.name}`);
    }
  }
});

test('maximizePersonal players are sole reinforcer of >= 1 city when feasible', () => {
  const al = results[1];
  assert.ok(al.totals.personalApplied);
  for (const p of SAMPLE_PLAYERS.filter(x => x.maximizePersonal)) {
    const sole = al.cities.filter(c => c.soleReinforcer === p.id);
    // feasible: some other city needs reinforcement (beyond its owner's home troops), but less than
    // one full march of p
    const march = al.players.find(x => x.playerId === p.id).marches.filter(m => m.to !== 'HQ').map(m => m.troops);
    const best = Math.max(...march.map(effectiveValue));
    const feasible = al.cities.some(c => {
      const need = c.required - effectiveValue(c.keepHome);
      return c.ownerId !== p.id && need > 0 && need <= best * 0.9;
    });
    if (feasible) assert.ok(sole.length >= 1, `${p.name} is not sole reinforcer anywhere`);
  }
});

test('personal preferences cost < 1% alliance points', () => {
  const neutralPlayers = SAMPLE_PLAYERS.map(p => ({ ...p, maximizePersonal: false }));
  for (const d of [1, 10, 15, 20]) {
    const n = optimize(neutralPlayers, sampleEvent(d), { now: 1 });
    assert.ok(results[d].totals.expectedAlliancePoints >= 0.99 * n.totals.expectedAlliancePoints, `d${d}`);
    assert.ok(results[d].totals.citiesHeld >= n.totals.citiesHeld, `d${d} held`);
  }
});

test('too-high difficulty: warnings, held cities still hold', () => {
  const al = results[20];
  assert.ok(al.totals.citiesHeld < al.totals.citiesTotal);
  assert.ok(al.totals.warnings.length > 0);
  assert.ok(al.totals.warnings.some(w => /Only \d+\/25 cities/.test(w)));
  assert.ok(al.totals.citiesHeld > 0);
  // online cities are worth more: they should be preferred when holding is scarce
  const heldOnline = al.cities.filter(c => c.holds && c.online).length / Math.max(1, al.cities.filter(c => c.online).length);
  const heldOffline = al.cities.filter(c => c.holds && !c.online).length / Math.max(1, al.cities.filter(c => !c.online).length);
  assert.ok(heldOnline >= heldOffline * 0.8, `online ${heldOnline} offline ${heldOffline}`);
});

test('profiles reduce required reinforcement', () => {
  const a = sampleEvent(10).assumptions;
  for (const p of SAMPLE_PLAYERS.filter(x => x.profile)) assert.ok(requiredValue(10, a, p.profile) < requiredValue(10, a));
  const withP = optimize(SAMPLE_PLAYERS, sampleEvent(10), { now: 1 });
  const noP = optimize(SAMPLE_PLAYERS, sampleEvent(10, { useOwnerProfile: false }), { now: 1 });
  const req = al => al.cities.reduce((s, c) => s + Math.max(0, c.required - effectiveValue(c.keepHome)), 0);
  assert.ok(req(withP) < req(noP) * 0.8, `${req(withP)} vs ${req(noP)}`);
  assert.ok(withP.totals.citiesHeld >= noP.totals.citiesHeld);
});

test('explain() gives instructions incl. HQ hand-off', () => {
  const al = results[1];
  const hqPlayer = al.hq.wave10[0].playerId;
  const lines = explain(al, hqPlayer);
  assert.ok(lines.some(l => /^Send march \d+ \(.+\) to .+'s city\.$/.test(l)));
  assert.ok(lines.some(l => /^Keep /.test(l)));
  assert.ok(lines.some(l => /wave 10/.test(l) && /before wave 11/.test(l)));
  assert.ok(explain(al, 'nobody')[0].includes('not in this plan'));
  const small = explain(al, 'p25');
  assert.ok(small.some(l => l === 'Keep 0 troops home: send everything out.'));
});

test('edge cases: empty alliance, single player, no troops', () => {
  const e = optimize([], sampleEvent(1), { now: 1 });
  assert.strictEqual(e.cities.length, 0);
  const one = optimize([SAMPLE_PLAYERS[0]], sampleEvent(1), { now: 1 });
  checkConstraints([SAMPLE_PLAYERS[0]], one);
  const z = [{ ...SAMPLE_PLAYERS[5], troops: [] }, SAMPLE_PLAYERS[6], { ...SAMPLE_PLAYERS[7], marchQueue: 0 }];
  checkConstraints(z, optimize(z, sampleEvent(3), { now: 1 }));
});

test('60 players run in < 3 s', () => {
  const bump = (prof, k) => prof && ({ ...prof, stats: Object.fromEntries(Object.entries(prof.stats).map(([t, s]) => [t, Object.fromEntries(Object.entries(s).map(([kk, v]) => [kk, v + k]))])) });
  const P60 = Array.from({ length: 60 }, (_, i) => {
    const b = SAMPLE_PLAYERS[i % 25];
    return { ...b, id: `x${String(i).padStart(2, '0')}`, name: `${b.name}${i}`, profile: bump(b.profile, Math.floor(i / 25) * 7 + 3) };
  });
  const t0 = performance.now();
  const al = optimize(P60, sampleEvent(12), { now: 1 });
  const ms = performance.now() - t0;
  checkConstraints(P60, al);
  console.log(`   60 players (distinct profiles, cold caches): ${ms.toFixed(0)} ms, held ${al.totals.citiesHeld}/60`);
  assert.ok(ms < 3000, `${ms} ms`);
});

console.log('\ndifficulty | held/total | surviving | expected alliance pts | HQ 10/20 | warnings | time');
for (const s of summary) {
  console.log(`${String(s.d).padStart(10)} | ${`${s.held}/${s.total}`.padStart(10)} | ${String(s.surv).padStart(9)} | ${Math.round(s.pts).toLocaleString('en-US').padStart(21)} | ${s.hq.padStart(8)} | ${String(s.warnings).padStart(8)} | ${s.ms.toFixed(0)} ms`);
}
console.log(`\n${passed} tests passed`);
