// Worst-case Viking Vengeance garrison math (tools/vikings/js/garrison.js).
import assert from 'node:assert';
import * as G from '../tools/vikings/js/garrison.js';

const thirds = (n, tier = 'T10', tg = 0) => ['inf', 'cav', 'arc'].map(type => ({ type, tier, tg, count: n }));
const NOMARGIN = { safetyMargin: 1 };
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('ok -', name); };

test('Viking tier = upper end, splits cover the required candidates', () => {
  assert.strictEqual(G.vikingTier('T8-T9'), 'T9');
  assert.strictEqual(G.vikingTier('T4'), 'T4');
  const c = G.vikingWaveSide(10, 19);
  assert.ok(c.length >= 10);
  for (const x of c) {
    assert.strictEqual(x.troops.inf + x.troops.cav + x.troops.arc, 473725);
    assert.strictEqual(x.tiers.inf, 'T9');
  }
});

test('cityWaves skips HQ waves; Hero waves only when online is assumed', () => {
  const all = G.cityWaves(10, { throughWave: 19, assumeAllOnline: true }).map(w => w.wave);
  assert.deepStrictEqual(all, [1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  const off = G.cityWaves(10, { throughWave: 19, assumeAllOnline: false }).map(w => w.wave);
  assert.ok(!off.includes(7) && !off.includes(14) && !off.includes(17) && !off.includes(10));
});

test('troopValue: T10-TG0 = 1, T11 > T10 > T6, TG raises value, type-independent', () => {
  assert.strictEqual(G.troopValue('inf', 'T10', 0), 1);
  assert.strictEqual(G.troopValue('arc', 'T10', 0), 1);
  assert.ok(G.troopValue('cav', 'T11', 0) > G.troopValue('cav', 'T10', 0));
  assert.ok(G.troopValue('cav', 'T10', 0) > G.troopValue('cav', 'T6', 0));
  assert.ok(G.troopValue('inf', 'T10', 3) > G.troopValue('inf', 'T10', 0));
  assert.strictEqual(G.rowsValue(thirds(100)), 300);
  // table entries reproduce from the engine
  for (const [t, g] of [[9, 0], [10, 5]]) {
    const cal = G.calibrateTierValue(t, g, 10);
    assert.ok(Math.abs(cal / G.troopValue('inf', `T${t}`, g) - 1) < 0.01, `T${t} TG${g}: ${cal}`);
  }
});

test('requiredValue is monotonic in difficulty', () => {
  let prev = 0;
  for (let L = 1; L <= 20; L++) {
    const r = G.requiredValue(L);
    assert.ok(r > prev, `level ${L}: ${r} <= ${prev}`);
    prev = r;
  }
});

test('garrison of requiredValue holds, 0.8x fails', () => {
  for (const L of [3, 12, 20]) {
    const need = G.requiredValue(L);                     // includes 1.10 margin
    const per = Math.ceil(need / 3);
    assert.ok(G.simulateCity(thirds(per), L).holds, `L${L} full`);
    assert.ok(!G.simulateCity(thirds(Math.floor(per * 0.8)), L).holds, `L${L} 0.8x`);
    const k = G.requiredValueForMix(L, thirds(1), NOMARGIN).k;  // just-holds scale, no margin
    assert.ok(G.simulateCity(thirds(k), L).holds);
    assert.ok(!G.simulateCity(thirds(k * 0.99), L).holds);
  }
});

test('tiny garrison breaks early and gets knocked out after 2 survival failures', () => {
  const r = G.simulateCity(thirds(50), 10);
  assert.ok(!r.holds && !r.survives);
  assert.ok(r.brokenAt <= 3, `brokenAt ${r.brokenAt}`);
  assert.ok(r.knockedOutAt != null && r.survivalFailures === 2);
  assert.ok(r.perWave.length < 18);
  for (const w of r.perWave) assert.ok(w.killFrac >= 0 && w.killFrac <= 1 && typeof w.survived === 'boolean');
});

test('losses accumulate across waves (no replenishment)', () => {
  const per = Math.ceil(G.requiredValue(10) / 3);
  const r = G.simulateCity(thirds(per), 10);
  let prev = per * 3;
  for (const w of r.perWave) {
    assert.strictEqual(w.defStart, prev);
    assert.ok(w.defLeft < w.defStart, `wave ${w.wave} lost nothing`);
    assert.ok(w.killFrac === 1 && w.met && w.survived);
    prev = w.defLeft;
  }
  const left = r.remaining.reduce((s, x) => s + x.count, 0);
  assert.ok(Math.abs(left - prev) <= 3);
  assert.ok(left < per * 3 * 0.5, 'the last waves eat most of the garrison');
});

test('kill50 target needs less than kill100; under-garrisoned city reports partial kills', () => {
  assert.ok(G.requiredValue(10, { targetRule: 'kill50' }) < G.requiredValue(10));
  const half = Math.ceil(G.requiredValue(10) / 3 * 0.5);
  const r = G.simulateCity(thirds(half), 10);
  assert.ok(!r.holds);
  assert.ok(r.perWave.some(w => w.killFrac > 0 && w.killFrac < 1));
});

test('owner profile: strong stats/heroes lower the requirement; unknown heroes are no-ops', () => {
  const st = v => ({ atk: v, def: v, let: v, hp: v });
  const strong = { stats: { inf: st(150), cav: st(150), arc: st(150) },
    heroes: { inf: { hero: 'Helga', lv: [5, 5, 5], widget: 10 }, cav: { hero: 'Jabel', lv: [5, 5, 5] }, arc: null } };
  const statsOnly = { stats: strong.stats };
  const base = G.requiredValue(10);
  const s1 = G.requiredValue(10, {}, statsOnly), s2 = G.requiredValue(10, {}, strong);
  assert.ok(s1 < base && s2 < s1, `${base} ${s1} ${s2}`);
  const unknown = { heroes: { inf: { hero: 'NotAHero', lv: [5] }, cav: { hero: '' }, arc: null }, stats: {} };
  assert.doesNotThrow(() => G.simulateCity(thirds(1000), 10, {}, unknown));
  assert.strictEqual(G.requiredValue(10, {}, unknown), base);
  assert.strictEqual(G.requiredValue(10, { useOwnerProfile: false }, strong), base);
  assert.ok(G.hqRequiredValue(10, 20, {}, strong) < G.hqRequiredValue(10, 20));
  assert.notStrictEqual(G.profileKey(strong), G.profileKey(statsOnly));
});

test('HQ requirement: only King waves', () => {
  assert.throws(() => G.hqRequiredValue(10, 19));
  assert.ok(G.hqRequiredValue(10, 20) > G.hqRequiredValue(10, 10));
});

test('killShare sums to 1 and favours bigger / stronger rows', () => {
  const rows = [{ type: 'inf', tier: 'T10', tg: 0, count: 1000 }, { type: 'inf', tier: 'T9', tg: 0, count: 1000 },
    { type: 'arc', tier: 'T10', tg: 0, count: 3000 }, { type: 'cav', tier: 'T10', tg: 0, count: 0 }];
  const s = G.killShare(rows);
  assert.ok(Math.abs(s.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.ok(s[0] > s[1] && s[3] === 0);
});

test('additive approximation vs engine on mixed-tier garrisons', () => {
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const tiers = [[7, 0], [8, 0], [9, 0], [10, 0], [10, 3], [10, 5], [11, 0]];
  const L = 15, ref = G.requiredValue(L, NOMARGIN);
  const eRaw = [], eEff = [];
  for (let i = 0; i < 12; i++) {
    const rows = [];
    for (let j = 0; j < 6; j++) {
      const [t, g] = tiers[Math.floor(rnd() * tiers.length)];
      rows.push({ type: ['inf', 'cav', 'arc'][j % 3], tier: `T${t}`, tg: g, count: Math.round(2000 + rnd() * 40000) });
    }
    const need = G.requiredValueForMix(L, rows, NOMARGIN).value;   // engine: value at which this mix just holds
    eRaw.push(need / ref - 1);
    eEff.push(need / G.compositionFactor(rows) / ref - 1);
  }
  const maxAbs = a => Math.max(...a.map(Math.abs));
  console.log(`   mixed-tier garrisons: rowsValue error max ${(maxAbs(eRaw) * 100).toFixed(1)}%, effectiveValue error max ${(maxAbs(eEff) * 100).toFixed(1)}%`);
  assert.ok(maxAbs(eEff) < 0.15);
});

test('performance: requiredValue for a fresh level/profile < 2 s', () => {
  G.clearCaches();
  const t = performance.now();
  G.requiredValue(20, { vikingStatPct: 7 }, { stats: { inf: { atk: 33 } } });
  const dt = performance.now() - t;
  console.log(`   requiredValue(20) cold: ${dt.toFixed(0)} ms`);
  assert.ok(dt < 2000);
});

console.log(`\n${passed} tests passed\n`);
console.log('Worst case, default assumptions (safetyMargin 1.10, kill100, no heroes, 0% stats), T10-TG0-equivalent troops (balanced thirds):');
console.log('level | city waves 1-19 | HQ wave 10 | HQ wave 20 | worst splits w15-19');
for (const L of [1, 5, 10, 15, 20]) {
  const need = G.requiredValue(L);
  const r = G.simulateCity(thirds(Math.ceil(need / 3)), L);
  const splits = r.perWave.filter(w => w.wave >= 15).map(w => w.worstSplit).join(',');
  console.log(`${String(L).padStart(5)} | ${Math.round(need).toLocaleString('en-US').padStart(15)} | ${Math.round(G.hqRequiredValue(L, 10)).toLocaleString('en-US').padStart(10)} | ${Math.round(G.hqRequiredValue(L, 20)).toLocaleString('en-US').padStart(10)} | ${splits}`);
}
