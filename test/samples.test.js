// node test/samples.test.js
// Every sample dataset in tools/vikings/data/samples loads, validates, optimizes without throwing and
// passes the hard sanity checks of scripts/diagnose.mjs (troop conservation, march limits, cityCap,
// HQ rules, points sums, re-simulation of holding cities, determinism).
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { loadIndex, loadSample, validateSample, diagnose, hardFailures, SAMPLES_DIR } from '../scripts/diagnose.mjs';
import { sanitizePlayer } from '../tools/vikings/js/store.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`ok - ${name}`); };
const t0 = performance.now();
const count = rows => rows.reduce((s, r) => s + r.count, 0);

const index = loadIndex();

test('index.json lists every sample file with matching metadata', () => {
  assert.ok(Array.isArray(index) && index.length >= 9);
  const files = fs.readdirSync(SAMPLES_DIR).filter(f => f.endsWith('.json') && f !== 'index.json').sort();
  assert.deepStrictEqual(index.map(e => e.file).sort(), files);
  for (const e of index) {
    assert.deepStrictEqual(Object.keys(e).sort(), ['description', 'difficulty', 'file', 'title']);
    const { doc } = loadSample(e.file);
    assert.strictEqual(doc.title, e.title, e.file);
    assert.strictEqual(doc.description, e.description, e.file);
    assert.strictEqual(doc.difficulty, e.difficulty, e.file);
  }
});

test('every sample player survives store.js sanitizePlayer unchanged (except the deliberate marchQueue 8)', () => {
  for (const e of index) {
    for (const p of loadSample(e.file).doc.players) {
      const c = sanitizePlayer(p, p.updatedAt);
      const where = `${e.file} ${p.id}`;
      for (const k of ['id', 'name', 'marchSize', 'online', 'maximizePersonal', 'notes']) assert.deepStrictEqual(c[k], p[k], `${where} ${k}`);
      assert.strictEqual(c.marchQueue, Math.min(6, p.marchQueue), `${where} marchQueue`);
      assert.strictEqual(c.cityCap, p.cityCap || 0, `${where} cityCap`);
      assert.strictEqual(c.hqEligible, p.hqEligible !== false, `${where} hqEligible`);
      assert.strictEqual(count(c.troops), count(p.troops), `${where} troops`);
      if (p.profile) {
        assert.deepStrictEqual(c.profile.stats, p.profile.stats, `${where} stats`);
        assert.deepStrictEqual(c.profile.heroes, p.profile.heroes, `${where} heroes`);
      } else assert.strictEqual(c.profile, null);
    }
  }
});

const reports = new Map();
for (const e of index) {
  test(`${e.file}: valid, optimizes, hard checks pass`, () => {
    const sample = loadSample(e.file);
    const v = validateSample(sample.doc);
    assert.deepStrictEqual(v.errors, [], `${e.file} validation errors`);
    const rep = diagnose(sample, { quick: true });
    const bad = hardFailures(rep);
    assert.deepStrictEqual(bad.map(c => `${c.id}: ${c.details.join(' | ')}`), [], `${e.file} hard check failures`);
    for (const id of ['conservation', 'march-limits', 'consistency', 'city-cap', 'hq', 'points-sum', 'resim', 'determinism']) {
      assert.ok(rep.checks.some(c => c.id === id && c.level === 'ok'), `${e.file}: check ${id} missing or not ok`);
    }
    assert.strictEqual(rep.alloc.cities.length, sample.doc.players.length);
    reports.set(sample.name, rep);
  });
}

test('edge-cases: odd inputs handled', () => {
  const rep = reports.get('edge-cases');
  const al = rep.alloc;
  const P = id => al.players.find(p => p.playerId === id);
  const cityMarches = id => P(id).marches.filter(m => !m.temporary);
  assert.strictEqual(cityMarches('e01').length, 0);                       // 0 troops
  assert.strictEqual(cityMarches('e02').length, 1);                       // marchQueue 1
  assert.ok(count(cityMarches('e02')[0].troops) <= 250000);
  assert.strictEqual(cityMarches('e03').length, 0);                       // marchSize 0
  assert.strictEqual(P('e03').keepHomeCount, count(rep.players.find(p => p.id === 'e03').troops));
  assert.ok(cityMarches('e08').length <= 6);                              // marchQueue 8 clamped
  const tove = al.cities.find(c => c.ownerId === 'e06');                  // cityCap 5000
  assert.ok(tove.reinforcers.reduce((s, r) => s + count(r.march), 0) <= 5000);
  for (const w of [10, 20]) assert.ok(!al.hq[`wave${w}`].some(e => e.playerId === 'e07')); // hqEligible false
  assert.strictEqual(P('e04').name, P('e05').name);                        // duplicate names...
  assert.notDeepStrictEqual(cityMarches('e04'), cityMarches('e05'));      // ...planned separately by id
});

test('hq-stress: at most 8 HQ marches, eligible players only', () => {
  const al = reports.get('hq-stress').alloc;
  const eligible = new Set(['h03', 'h04', 'h05', 'h06']);
  for (const w of [10, 20]) {
    assert.ok(al.hq[`wave${w}`].length <= 8);
    assert.ok(al.hq[`wave${w}`].every(e => eligible.has(e.playerId)));
  }
});

test('offline-mix: offline cities never score Hero waves and need less', () => {
  const rep = reports.get('offline-mix');
  assert.strictEqual(rep.assumptions.assumeAllOnline, false);
  assert.ok(rep.checks.find(c => c.id === 'city-points').level === 'ok');
  const noProf = rep.alloc.cities.filter(c => !rep.players.find(p => p.id === c.ownerId).profile);
  const on = noProf.filter(c => c.online), off = noProf.filter(c => !c.online);
  if (on.length && off.length) assert.ok(off[0].required < on[0].required);
});

const secs = (performance.now() - t0) / 1000;
console.log(`# ${passed} passed in ${secs.toFixed(1)} s`);
assert.ok(secs < 60, `samples test too slow: ${secs.toFixed(1)} s`);
