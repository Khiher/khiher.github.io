import assert from 'node:assert';
import { parseCount, formatCount, formatShort, mergeRows, totalsByType, normalizeRow, tgApplies, rowLabel, describeRows } from '../tools/vikings/js/troops.js';

// parsing
assert.strictEqual(parseCount('1.2m'), 1200000);
assert.strictEqual(parseCount('1.2M'), 1200000);
assert.strictEqual(parseCount('250k'), 250000);
assert.strictEqual(parseCount(' 250 K '), 250000);
assert.strictEqual(parseCount('1,234'), 1234);
assert.strictEqual(parseCount('1,234,567'), 1234567);
assert.strictEqual(parseCount('12 345'), 12345);
assert.strictEqual(parseCount('0'), 0);
assert.strictEqual(parseCount(1500), 1500);
assert.strictEqual(parseCount('.5k'), 500);
assert.strictEqual(parseCount('2b'), 2e9);
assert.ok(Number.isNaN(parseCount('')));
assert.ok(Number.isNaN(parseCount('abc')));
assert.ok(Number.isNaN(parseCount('-5')));
assert.ok(Number.isNaN(parseCount('1.2.3')));
assert.ok(Number.isNaN(parseCount(null)));

// formatting
assert.strictEqual(formatCount(1234567), '1,234,567');
assert.strictEqual(formatShort(1250000), '1.25M');
assert.strictEqual(formatShort(250000), '250K');
assert.strictEqual(formatShort(999), '999');

// tg only for T10+
assert.strictEqual(tgApplies('T9'), false);
assert.strictEqual(tgApplies('T10'), true);
assert.deepStrictEqual(normalizeRow({ type: 'cav', tier: 'T9', tg: 5, count: '10k' }), { type: 'cav', tier: 'T9', tg: 0, count: 10000 });
assert.strictEqual(rowLabel({ type: 'arc', tier: 'T11', tg: 3 }), 'Archer T11 TG3');

// merging duplicates
const merged = mergeRows([
  { type: 'inf', tier: 'T10', tg: 3, count: 100000 },
  { type: 'inf', tier: 'T10', tg: 3, count: '50k' },
  { type: 'inf', tier: 'T10', tg: 4, count: 1 },
  { type: 'arc', tier: 'T9', tg: 2, count: 5 },   // tg ignored below T10 ...
  { type: 'arc', tier: 'T9', tg: 0, count: 5 },   // ... so these two merge
  { type: 'cav', tier: 'T8', tg: 0, count: 0 },   // zero dropped
]);
assert.deepStrictEqual(merged, [
  { type: 'inf', tier: 'T10', tg: 4, count: 1 },
  { type: 'inf', tier: 'T10', tg: 3, count: 150000 },
  { type: 'arc', tier: 'T9', tg: 0, count: 10 },
]);
assert.strictEqual(mergeRows([{ type: 'cav', tier: 'T8', count: 0 }], { keepZero: true }).length, 1);
assert.deepStrictEqual(totalsByType(merged), { inf: 150001, cav: 0, arc: 10, total: 150011 });
assert.match(describeRows(merged), /150K Infantry T10 TG3/);

console.log('ok: troops tests passed');
