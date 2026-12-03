// PlayerProfile rules + screenshot report -> profile (tools/vikings/js/profile).
//
// Optional end-to-end part: real battle-report screenshots -> lib/kingshot-ocr (vendored reader) ->
// real Tesseract.js. Needs packages and private screenshots that aren't in this repo:
//   (in a directory OUTSIDE the repo) npm i --save-exact tesseract.js@5.1.1 sharp@0.34.4
//   OCR_NODE_MODULES=<that dir>/node_modules KINGSHOT_OCR_FIXTURES=<folder with truth.json + images> node test/profile.test.js
// truth.json format: the rally calculator's test_human/ocr-new/truth.json. Without both variables
// that part is SKIPPED (printed), and the rest still runs. Nothing is uploaded; the first run downloads
// Tesseract's English data into OCR_NODE_MODULES/.. .
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emptyProfile, validateProfile, profileSummary } from '../tools/vikings/js/profile/profile-ui.js';
import {
  applyReportSide, heroesOfClass, isEmptyProfile, newHeroSlot, normalizeProfile, sidesWithData, skillCount, hasWidget,
} from '../tools/vikings/js/profile/profile-model.js';
import { HERO_DB } from '../lib/kingshot-sim/heroes-data.js';

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };

const full = () => {
  const p = emptyProfile();
  p.stats.inf = { atk: 313.6, def: 309.6, let: 269, hp: 284 };
  p.stats.cav.atk = 338.9;
  p.heroes.inf = { hero: 'Helga', lv: [5, 5, 4], widget: 6, stars: 5 };
  p.heroes.cav = { hero: 'Jabel', lv: [5, 5, 5] };
  p.heroes.arc = { hero: 'Amane', lv: [3, 2, 5] };
  return p;
};

await test('emptyProfile has the contract shape and is valid', () => {
  const p = emptyProfile();
  assert.deepEqual(Object.keys(p.stats), ['inf', 'cav', 'arc']);
  for (const t of ['inf', 'cav', 'arc']) {
    assert.deepEqual(p.stats[t], { atk: 0, def: 0, let: 0, hp: 0 });
    assert.equal(p.heroes[t], null);
  }
  assert.equal(p.source, 'manual');
  assert.equal(typeof p.updatedAt, 'number');
  assert.deepEqual(validateProfile(p), { ok: true, errors: [] });
  assert.ok(isEmptyProfile(p));
  assert.notEqual(emptyProfile().stats, emptyProfile().stats, 'fresh objects each call');
});

await test('validateProfile accepts a full profile', () => {
  assert.deepEqual(validateProfile(full()), { ok: true, errors: [] });
  const p = full(); p.heroGear = { inf: { atk: 10, def: 0, let: 0, hp: 0 } };
  assert.ok(validateProfile(p).ok);
});

await test('validateProfile rejects bad stats', () => {
  for (const bad of [-1, 2000.1, NaN, Infinity, '50', null]) {
    const p = emptyProfile(); p.stats.arc.hp = bad;
    const r = validateProfile(p);
    assert.equal(r.ok, false, `stat ${bad}`);
    assert.match(r.errors[0], /Archer Health/);
  }
  const p = emptyProfile(); p.stats.inf.atk = 2000; p.stats.cav.let = 0;
  assert.ok(validateProfile(p).ok, 'bounds are inclusive');
  const q = emptyProfile(); delete q.stats.cav;
  assert.equal(validateProfile(q).ok, false);
});

await test('validateProfile rejects unknown heroes, wrong class and bad levels', () => {
  const cases = [
    [h => { h.heroes.inf.hero = 'Nobody'; }, /not a known hero/],
    [h => { h.heroes.inf = { hero: 'Jabel', lv: [5, 5, 5] }; }, /not a infantry hero|not a infantry/],
    [h => { h.heroes.inf.lv = [5, 6, 5]; }, /skill 2 level/],
    [h => { h.heroes.inf.lv = [0, 5, 5]; }, /skill 1 level/],
    [h => { h.heroes.inf.lv = 'x'; }, /skill levels/],
    [h => { h.heroes.inf.stars = 6; }, /stars/],
    [h => { h.heroes.inf.widget = 11; }, /widget/],
    [h => { h.heroes.arc.widget = 3; }, /has no widget/],
    [h => { h.heroes.cav = { lv: [5, 5, 5] }; }, /choose a hero/],
    [h => { h.source = 'x'; }, /Source/],
    [h => { h.heroGear = { inf: { atk: -5 } }; }, /gear Attack/],
  ];
  for (const [mut, rx] of cases) {
    const p = full(); mut(p);
    const r = validateProfile(p);
    assert.equal(r.ok, false, String(rx));
    assert.ok(r.errors.some(e => rx.test(e)), `${rx} in ${r.errors}`);
  }
  assert.equal(validateProfile(null).ok, false);
  assert.equal(validateProfile([]).ok, false);
});

await test('profileSummary', () => {
  assert.equal(profileSummary(null), 'No stats or heroes yet');
  assert.equal(profileSummary(emptyProfile()), 'No stats or heroes yet');
  assert.equal(profileSummary(full()), 'Stats ✓ · Helga / Jabel / Amane');
  const p = emptyProfile(); p.stats.inf.atk = 10;
  assert.equal(profileSummary(p), 'Stats ✓ · No heroes');
  const q = emptyProfile(); q.heroes.cav = newHeroSlot('Chenko');
  assert.equal(profileSummary(q), 'No stats · — / Chenko / —');
});

await test('hero helpers follow the sim catalog', () => {
  const inf = heroesOfClass('inf');
  assert.ok(inf.length > 3 && inf.every(h => HERO_DB[h.name].cls === 'inf'));
  assert.equal(inf[0].rarity, 'legendary');
  assert.equal(skillCount('Helga'), 3);
  assert.equal(skillCount('Chenko'), 2);
  assert.ok(hasWidget('Helga') && !hasWidget('Chenko'));
  assert.deepEqual(newHeroSlot('Helga'), { hero: 'Helga', lv: [5, 5, 5], widget: 0 });
  assert.deepEqual(newHeroSlot('Chenko'), { hero: 'Chenko', lv: [5, 5, 5] });
});

await test('normalizeProfile fills gaps and coerces numbers', () => {
  const p = normalizeProfile({ stats: { inf: { atk: '12.5' } }, heroes: { arc: { hero: 'Saul', lv: [4] } }, source: 'ocr', junk: 1 });
  assert.equal(p.stats.inf.atk, 12.5);
  assert.equal(p.stats.cav.hp, 0);
  assert.deepEqual(p.heroes.arc, { hero: 'Saul', lv: [4, 5, 5] });
  assert.equal(p.source, 'ocr');
  assert.ok(!('junk' in p));
});

// A synthetic readReport() result (same shape as lib/kingshot-ocr/ocr-report.js).
const cell = (value, status = 'ok', why = '') => ({ value, status, confidence: status === 'ok' ? 95 : 40, why });
const side = () => ({ stats: { inf: {}, cav: {}, arc: {} }, troops: {}, level: {}, tg: {}, heroes: {} });
function fakeReport() {
  const left = side(), right = side();
  const vals = { inf: [313.6, 309.6, 269, 284], cav: [338.9, 334.4, 233.7, 235.7], arc: [365.5, 360.5, 253.9, 259.4] };
  for (const [t, v] of Object.entries(vals)) ['atk', 'def', 'let', 'hp'].forEach((k, i) => { left.stats[t][k] = cell(v[i]); right.stats[t][k] = cell(v[i] + 1); });
  left.stats.cav.let = cell(233.7, 'review', 'a digit is unclear');
  left.stats.arc.hp = cell(null, 'missing', 'not read');
  left.troops = { inf: cell(397569), cav: cell(1), arc: cell(2) };
  const hero = (name, stars, widget, st = 'ok') => ({ cls: HERO_DB[name].cls, hero: { value: name, status: 'ok', candidates: [{ name, score: 0.9 }] }, stars: cell(stars, st), level: cell(75), widget: cell(widget), gear: {} });
  left.heroes.inf = hero('Helga', 5, 6);
  left.heroes.arc = hero('Marlin', 3, 3, 'review');
  left.heroes.cav = { cls: 'cav', hero: { value: null, status: 'missing', candidates: [{ name: 'Jabel', score: 0.7 }, { name: 'Amane', score: 0.65 }, { name: 'Chenko', score: 0.6 }] }, stars: cell(4), level: cell(75), widget: cell(2), gear: {} };
  return { found: { stats: true, troops: true, heroes: true }, sides: { left, right }, warnings: [], order: null };
}

await test('applyReportSide fills stats and heroes, flags low confidence, ignores troops', () => {
  const r = fakeReport();
  assert.deepEqual(sidesWithData(r), ['left', 'right']);
  const out = applyReportSide(emptyProfile(), r, 'left');
  const p = out.profile;
  assert.equal(p.stats.inf.atk, 313.6);
  assert.equal(p.stats.cav.let, 233.7);
  assert.equal(p.stats.arc.hp, 0, 'missing cell keeps the old value');
  assert.ok(out.flags['stats.cav.let'] && out.flags['stats.arc.hp']);
  assert.ok(!out.flags['stats.inf.atk']);
  assert.deepEqual(p.heroes.inf, { hero: 'Helga', lv: [5, 5, 5], widget: 6, stars: 5 });
  assert.match(out.flags['heroes.inf.lv'], /^assumed/);
  assert.equal(p.heroes.arc.stars, 3);
  assert.ok(out.flags['heroes.arc.stars']);
  assert.match(out.flags['heroes.arc.lv'], /set them/, 'below 4 stars nothing is assumed');
  assert.equal(p.heroes.cav, null, 'unrecognized hero is not guessed');
  assert.match(out.flags['heroes.cav.hero'], /maybe Jabel, Chenko\)/);
  assert.equal(p.source, 'ocr');
  assert.ok(!('troops' in p));
  assert.ok(validateProfile(p).ok);
  const right = applyReportSide(emptyProfile(), r, 'right').profile;
  assert.equal(right.stats.inf.atk, 314.6);
});

await test('applyReportSide: stats by row order (other language)', () => {
  const r = fakeReport();
  const order = ['inf', 'cav', 'arc'].flatMap(t => ['atk', 'def', 'let', 'hp'].map(k => ({ left: r.sides.left.stats[t][k].value == null ? cell(1) : cell(r.sides.left.stats[t][k].value), right: cell(5), label: null })));
  const rep = { found: { stats: true, troops: false, heroes: false }, sides: { left: side(), right: side() }, warnings: [], order: { rows: order } };
  const out = applyReportSide(emptyProfile(), rep, 'left');
  assert.equal(out.profile.stats.inf.atk, 313.6);
  assert.ok(out.flags['stats.inf.atk'], 'row-order values are flagged');
  assert.match(out.notes[0], /row order/);
  const cut = { ...rep, order: { rows: order.slice(2) } };
  const o2 = applyReportSide(emptyProfile(), cut, 'left');
  assert.equal(o2.profile.stats.inf.atk, 0);
  assert.match(o2.notes[0], /left out/);
});

await test('profile-ui.js imports in Node without touching the DOM or loading Tesseract', async () => {
  const m = await import('../tools/vikings/js/profile/profile-ui.js');
  assert.equal(typeof m.mountProfileEditor, 'function');
  assert.equal(typeof globalThis.Tesseract, 'undefined');
});

// ---------------- optional end-to-end ----------------
async function endToEnd() {
  const mods = process.env.OCR_NODE_MODULES, dir = process.env.KINGSHOT_OCR_FIXTURES;
  if (!mods || !dir) return console.log('SKIPPED end-to-end OCR test: set OCR_NODE_MODULES and KINGSHOT_OCR_FIXTURES (see the top of this file)');
  if (!existsSync(join(resolve(dir), 'truth.json'))) return console.log(`SKIPPED end-to-end OCR test: no truth.json in ${dir}`);
  const req = createRequire(join(resolve(mods), 'x.js'));
  let sharp, tess;
  try { sharp = req('sharp'); tess = req('tesseract.js'); } catch (e) { return console.log(`SKIPPED end-to-end OCR test: ${e.message}`); }
  const { readReport } = await import('../lib/kingshot-ocr/ocr-report.js');
  const { makeOcr, TESSERACT_VERSION } = await import('../lib/kingshot-ocr/ocr.js');
  const version = JSON.parse(readFileSync(join(resolve(mods), 'tesseract.js/package.json'), 'utf8')).version;
  assert.equal(version, TESSERACT_VERSION, 'node tesseract.js must match the browser version');
  const truth = JSON.parse(readFileSync(join(resolve(dir), 'truth.json'), 'utf8'));
  const worker = await tess.createWorker('eng', 1, { cachePath: resolve(mods, '..') });
  try {
    const ocr = await makeOcr(worker, b => Buffer.from(b));
    let files = 0;
    for (const [file, T] of Object.entries(truth)) {
      if (file.startsWith('_') || !existsSync(join(resolve(dir), file))) continue;
      const { data, info } = await sharp(join(resolve(dir), file)).flatten({ background: '#fff' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const report = await readReport({ data: new Uint8ClampedArray(data), width: info.width, height: info.height }, ocr, { heroes: HERO_DB });
      for (const s of ['left', 'right']) {
        const p = applyReportSide(emptyProfile(), report, s).profile;
        assert.ok(validateProfile(p).ok, `${file} ${s}: valid profile`);
        if (Array.isArray(T[s])) {
          // Hero Comparison page: every named hero that was recognized must be right.
          for (const h of T[s]) {
            if (!h.hero) continue;
            const got = p.heroes[h.cls];
            if (got) { assert.equal(got.hero, h.hero, `${file} ${s} ${h.cls} hero`); if (got.widget != null && h.widget != null) assert.ok(Math.abs(got.widget - h.widget) <= 1, `${file} ${s} widget`); }
          }
        } else if (T[s]?.stats) {
          // Stat table: every clean read must equal the truth.
          ['inf', 'cav', 'arc'].forEach(t => ['atk', 'def', 'let', 'hp'].forEach((k, i) => {
            const c = report.order ? null : report.sides[s].stats[t][k];
            if (c?.status === 'ok') assert.equal(c.value, T[s].stats[t][i], `${file} ${s} ${t} ${k}`);
          }));
        }
      }
      files++;
    }
    assert.ok(files > 0, 'no screenshot from truth.json was found');
    console.log(`ok - end-to-end OCR via lib/kingshot-ocr on ${files} screenshot(s)`);
    n++;
  } finally { await worker.terminate(); }
}
await endToEnd();
console.log(`${n} passed`);
