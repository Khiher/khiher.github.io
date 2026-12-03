// Local (demo) backend of store.js, with a fake localStorage.
import assert from 'node:assert';
import {
  createLocalBackend, setBackend, hashPin, findPlayerByNamePin, getActiveEvent, pickActiveEvent,
  getMine, rememberMine, forgetMine, sanitizePlayer, profileSummary, StoreError, DEFAULT_ASSUMPTIONS,
} from '../tools/vikings/js/store.js';

class FakeStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

const storage = new FakeStorage();
const b = createLocalBackend({ storage, listenWindow: false });
setBackend(b);
const rejects = (p, code) => assert.rejects(p, e => e instanceof StoreError && e.code === code);

// --- pin hashing
const h1 = await hashPin('ev1', 'Ragnar', '1234');
assert.match(h1, /^[0-9a-f]{64}$/);
assert.strictEqual(h1, await hashPin('ev1', '  ragnar ', '1234'), 'name is normalized');
assert.notStrictEqual(h1, await hashPin('ev2', 'Ragnar', '1234'), 'event id salts the hash');
assert.notStrictEqual(h1, await hashPin('ev1', 'Ragnar', '1235'));
// known vector: sha256("ev1:ragnar:1234")
const { createHash } = await import('node:crypto');
assert.strictEqual(h1, createHash('sha256').update('ev1:ragnar:1234').digest('hex'));

// --- admin auth
assert.strictEqual(await b.isAdmin(), false);
await rejects(b.createEvent({ title: 'x' }), 'permission-denied');
await rejects(b.adminSignIn('', 'nope'), 'permission-denied');
await b.adminSignIn('', 'admin');
assert.strictEqual(await b.isAdmin(), true);
assert.ok(await b.currentAdmin());

// --- event CRUD
const now = Date.now();
const ev = await b.createEvent({ title: 'VV test', difficulty: 7, startsAt: now + 3 * 3600e3, status: 'open' });
assert.ok(ev.id);
assert.strictEqual(ev.difficulty, 7);
assert.deepStrictEqual(ev.assumptions, { ...DEFAULT_ASSUMPTIONS });
const ev2 = await b.updateEvent(ev.id, { difficulty: 25, assumptions: { safetyMargin: 1.3 } });
assert.strictEqual(ev2.difficulty, 20, 'difficulty clamped');
assert.strictEqual(ev2.assumptions.safetyMargin, 1.3);
assert.strictEqual(ev2.assumptions.throughWave, 19, 'other assumptions kept');
const old = await b.createEvent({ title: 'old', startsAt: now - 30 * 86400e3, status: 'done' });
assert.strictEqual((await b.listEvents()).length, 2);
assert.strictEqual((await getActiveEvent()).id, ev.id);
assert.strictEqual(pickActiveEvent([]), null);

// --- live updates
const seen = [];
const unsub = b.onEventChange(ev.id, s => seen.push(s));
await new Promise(r => setTimeout(r, 0));
assert.strictEqual(seen.length, 1);
assert.strictEqual(seen[0].event.id, ev.id);

// --- players as a non-admin
await b.adminSignOut();
const troops = [{ type: 'inf', tier: 'T10', tg: 2, count: '100k' }, { type: 'inf', tier: 'T10', tg: 2, count: 50000 }, { type: 'arc', tier: 'T9', count: '1.2m' }];
await rejects(b.upsertPlayer(ev.id, { name: 'Ragnar', marchQueue: 4, marchSize: 90000, troops }), 'invalid'); // no PIN
const pin = await hashPin(ev.id, 'Ragnar', '1234');
const p = await b.upsertPlayer(ev.id, { name: 'Ragnar', marchQueue: 4, marchSize: 90000, troops, online: true,
  profile: { stats: { inf: { atk: 120, def: 110 } }, heroes: { inf: { hero: 'Amadeus', lv: [5, 5, 5] } }, source: 'ocr', junk: 1 } }, { newPinHash: pin });
assert.ok(p.id);
assert.deepStrictEqual(p.troops, [{ type: 'inf', tier: 'T10', tg: 2, count: 150000 }, { type: 'arc', tier: 'T9', tg: 0, count: 1200000 }]);
assert.strictEqual(p.hqEligible, true);
assert.strictEqual(p.profile.stats.inf.atk, 120);
assert.strictEqual(p.profile.stats.cav.hp, 0);
assert.strictEqual(p.profile.junk, undefined);
assert.strictEqual(profileSummary(p.profile), 'Stats ✓ · Heroes: Amadeus');
assert.strictEqual(sanitizePlayer({ name: 'x' }).profile, null);
assert.ok(!JSON.stringify(storage.m.get('kah.vikings.demo.v1')).includes('"1234"'), 'PIN itself never stored');
assert.ok(seen.length >= 2, 'live update fired on write');

// edit requires the pin
await rejects(b.upsertPlayer(ev.id, { ...p, marchQueue: 5 }), 'permission-denied');
await rejects(b.upsertPlayer(ev.id, { ...p, marchQueue: 5 }, { pinHash: await hashPin(ev.id, 'Ragnar', '0000') }), 'permission-denied');
const p2 = await b.upsertPlayer(ev.id, { ...p, marchQueue: 5 }, { pinHash: pin });
assert.strictEqual(p2.marchQueue, 5);
assert.strictEqual((await b.listPlayers(ev.id)).length, 1);
assert.ok(!('pinHash' in (await b.listPlayers(ev.id))[0]), 'player docs carry no pin hash');

// find by name + pin
const found = await findPlayerByNamePin(ev.id, ' RAGNAR', '1234');
assert.strictEqual(found.player.id, p.id);
assert.strictEqual(found.pinHash, pin);
assert.strictEqual(await findPlayerByNamePin(ev.id, 'Ragnar', '9999'), null);
assert.strictEqual(await findPlayerByNamePin(ev.id, 'Nobody', '1234'), null);

// device memory
rememberMine(ev.id, { playerId: p.id, pinHash: pin }, storage);
assert.deepStrictEqual(getMine(ev.id, storage), { playerId: p.id, pinHash: pin });
forgetMine(ev.id, storage);
assert.strictEqual(getMine(ev.id, storage), null);

// second player, removal with pin
const pinB = await hashPin(ev.id, 'Bjorn', '4321');
const pb = await b.upsertPlayer(ev.id, { name: 'Bjorn', marchQueue: 2, marchSize: 50000, troops: [{ type: 'cav', tier: 'T8', count: 1000 }] }, { newPinHash: pinB });
await rejects(b.removePlayer(ev.id, pb.id, { pinHash: pin }), 'permission-denied');
await b.removePlayer(ev.id, pb.id, { pinHash: pinB });
assert.strictEqual((await b.listPlayers(ev.id)).length, 1);

// closed registration
await b.adminSignIn('', 'admin');
await b.updateEvent(ev.id, { status: 'locked' });
await b.adminSignOut();
await rejects(b.upsertPlayer(ev.id, { ...p, marchQueue: 6 }, { pinHash: pin }), 'closed');
await rejects(b.upsertPlayer(ev.id, { name: 'Late', marchSize: 1, troops: [{ type: 'inf', tier: 'T1', count: 1 }] }, { newPinHash: pin }), 'closed');

// --- allocations (admin only)
const alloc = { eventId: ev.id, createdAt: now, trigger: 'manual', difficulty: 7, cities: [{ ownerId: p.id, reinforcers: [], holds: true, brokenAt: null }],
  hq: { wave10: [], wave20: [] }, players: [{ playerId: p.id, marches: [[1, 2]], notes: ['x'] }], totals: { citiesHeld: 1, citiesTotal: 1, warnings: [] } };
await rejects(b.saveAllocation(ev.id, alloc), 'permission-denied');
assert.strictEqual(await b.getAllocation(ev.id), null);
await b.adminSignIn('', 'admin');
// admin may edit any player without PIN, also when locked
const p3 = await b.upsertPlayer(ev.id, { ...p, notes: 'by admin' });
assert.strictEqual(p3.notes, 'by admin');
await b.saveAllocation(ev.id, alloc);
assert.deepStrictEqual(await b.getAllocation(ev.id), alloc, 'allocation round-trips exactly (incl. nested arrays)');

// --- delete
unsub();
await b.deleteEvent(old.id);
await b.deleteEvent(ev.id);
assert.strictEqual((await b.listEvents()).length, 0);
assert.strictEqual(await b.getAllocation(ev.id), null);
assert.deepStrictEqual(await b.listPlayers(ev.id), []);

console.log('ok: store tests passed');
