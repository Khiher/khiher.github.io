// Persistence for the Viking Vengeance planner — one async API, two backends:
//
//  * Firebase (Firestore + Firebase Auth email/password) — used when config.js has a FIREBASE_CONFIG.
//    Layout:  events/{eventId}                      VikingEvent (without id)
//             events/{eventId}/players/{playerId}   Player (public, no secrets)
//             events/{eventId}/pins/{playerId}      { pinHash, proof, ts }  (NOT readable by the public)
//             events/{eventId}/allocations/latest   { eventId, createdAt, trigger, data: JSON string of Allocation }
//             admins/{uid}                          any doc => that user is an admin
//  * Demo mode (localStorage) — when FIREBASE_CONFIG is null. Admin password is "admin". Data stays in this browser.
//
// Players have no accounts. A player's id is generated client-side and remembered on the device
// (getMine/rememberMine). They can also re-find their entry by in-game name + 4-digit PIN: we store
// SHA-256(eventId:name:pin) in the non-public pins doc, never the PIN.
// Edits by a player must prove the PIN: the write batch also rewrites pins/{id} with `proof` equal to the
// stored hash, and firestore.rules only accept the player write if that pins write happened in the same
// batch (ts == request.time). See firestore.rules + docs/SETUP.md for the (soft) limits of this scheme.
//
// Allocations are stored JSON-encoded (Firestore rejects undefined values and nested arrays; JSON keeps the
// optimizer output exactly as produced).

import { FIREBASE_CONFIG, FIREBASE_SDK_VERSION } from './config.js';
import { mergeRows, MAX_ROWS, MAX_COUNT, MAX_MARCHES } from './troops.js';

export const MODE = FIREBASE_CONFIG ? 'firebase' : 'demo';
export const EVENT_STATUSES = ['open', 'locked', 'optimized', 'done'];
export const DEFAULT_ASSUMPTIONS = Object.freeze({
  throughWave: 19,
  vikingStatPct: 0,
  defenderStatPct: 0,
  safetyMargin: 1.10,
  assumeAllOnline: true,
  targetRule: 'kill100',
  successRule: 'kill50',
  hqMarches: 15,
  useOwnerProfile: true,
});
export const AUTO_RUN_LEAD_MS = 60 * 60 * 1000;   // optimizer auto-runs at startsAt - 60 min
export const AUTO_RUN_WINDOW_MS = 2 * 60 * 60 * 1000; // ... until startsAt + 2 h

export class StoreError extends Error {
  constructor(code, message) { super(message); this.code = code; this.name = 'StoreError'; }
}

// ---------------------------------------------------------------- pure helpers

export const normName = s => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** SHA-256 hex of `${eventId}:${normalized name}:${pin}`. Works in browsers and Node (globalThis.crypto.subtle). */
export async function hashPin(eventId, name, pin) {
  const data = new TextEncoder().encode(`${eventId}:${normName(name)}:${String(pin).trim()}`);
  const buf = await globalThis.crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export const isValidPin = pin => /^\d{4}$/.test(String(pin ?? '').trim());

export function newId(len = 20) {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(len));
  return [...bytes].map(b => abc[b % abc.length]).join('');
}

const intIn = (v, lo, hi, dflt) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

/** Clean a Player object into exactly the stored shape (no undefined values). */
export function sanitizePlayer(p, now = Date.now()) {
  return {
    id: String(p.id || ''),
    name: String(p.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 40),
    marchQueue: intIn(p.marchQueue, 1, MAX_MARCHES, 1),
    marchSize: intIn(p.marchSize, 0, MAX_COUNT - 1, 0),
    troops: mergeRows(p.troops || []).slice(0, MAX_ROWS),
    online: !!p.online,
    maximizePersonal: !!p.maximizePersonal,
    cityCap: intIn(p.cityCap, 0, MAX_COUNT - 1, 0),
    hqEligible: p.hqEligible !== false,
    profile: sanitizeProfile(p.profile),
    notes: String(p.notes ?? '').slice(0, 500),
    updatedAt: now,
  };
}

const STAT_KEYS = ['atk', 'def', 'let', 'hp'];
const finiteOr0 = v => (Number.isFinite(Number(v)) ? Math.max(-1000, Math.min(100000, Number(v))) : 0);
const statBlock = s => Object.fromEntries(STAT_KEYS.map(k => [k, finiteOr0(s?.[k])]));
function heroEntry(h) {
  if (!h || typeof h !== 'object' || !h.hero) return null;
  const out = { hero: String(h.hero).slice(0, 40), lv: (Array.isArray(h.lv) ? h.lv : []).slice(0, 3).map(v => intIn(v, 0, 99, 0)) };
  if (h.widget != null && h.widget !== '') out.widget = intIn(h.widget, 0, 99, 0);
  if (h.stars != null && h.stars !== '') out.stars = intIn(h.stars, 0, 99, 0);
  return out;
}
/** PlayerProfile (docs/CONTRACTS.md) reduced to its documented, bounded shape; null when absent. */
export function sanitizeProfile(pr) {
  if (!pr || typeof pr !== 'object') return null;
  const out = {
    stats: Object.fromEntries(['inf', 'cav', 'arc'].map(t => [t, statBlock(pr.stats?.[t])])),
    heroes: Object.fromEntries(['inf', 'cav', 'arc'].map(t => [t, heroEntry(pr.heroes?.[t])])),
    source: pr.source === 'ocr' ? 'ocr' : 'manual',
    updatedAt: Number(pr.updatedAt) || Date.now(),
  };
  if (pr.heroGear && typeof pr.heroGear === 'object') {
    out.heroGear = Object.fromEntries(['inf', 'cav', 'arc'].map(t => [t, statBlock(pr.heroGear[t])]));
  }
  return out;
}

/** "Stats ✓ · Heroes: A/B/C" style summary ('' when no profile). */
export function profileSummary(pr) {
  if (!pr) return '';
  const hasStats = ['inf', 'cav', 'arc'].some(t => STAT_KEYS.some(k => Number(pr.stats?.[t]?.[k]) > 0));
  const heroes = ['inf', 'cav', 'arc'].map(t => pr.heroes?.[t]?.hero).filter(Boolean);
  const parts = [hasStats ? 'Stats \u2713' : 'No stats'];
  if (heroes.length) parts.push(`Heroes: ${heroes.join('/')}`);
  return parts.join(' \u00b7 ');
}

/** Validation problems for a (sanitized) player; empty array = ok. */
export function validatePlayer(p) {
  const errs = [];
  if (!p.name) errs.push('In-game name is required.');
  if (!(p.marchSize > 0)) errs.push('March size must be greater than 0.');
  if (!p.troops.length) errs.push('Add at least one troop row with a count.');
  return errs;
}

export function sanitizeEvent(e, now = Date.now()) {
  const out = {
    title: String(e.title ?? '').trim().slice(0, 120) || 'Viking Vengeance',
    difficulty: intIn(e.difficulty, 1, 20, 1),
    startsAt: Number(e.startsAt) || now,
    status: EVENT_STATUSES.includes(e.status) ? e.status : 'open',
    assumptions: sanitizeAssumptions(e.assumptions),
    createdAt: Number(e.createdAt) || now,
  };
  return out;
}

export function sanitizeAssumptions(a = {}) {
  const d = DEFAULT_ASSUMPTIONS;
  const num = (v, dflt) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : dflt);
  return {
    throughWave: intIn(a.throughWave, 1, 20, d.throughWave),
    vikingStatPct: num(a.vikingStatPct, d.vikingStatPct),
    defenderStatPct: num(a.defenderStatPct, d.defenderStatPct),
    safetyMargin: Math.max(0.5, Math.min(5, num(a.safetyMargin, d.safetyMargin))),
    assumeAllOnline: a.assumeAllOnline == null ? d.assumeAllOnline : !!a.assumeAllOnline,
    targetRule: ['kill100', 'kill50'].includes(a.targetRule) ? a.targetRule : d.targetRule,
    successRule: ['kill50', 'win'].includes(a.successRule) ? a.successRule : d.successRule,
    hqMarches: intIn(a.hqMarches, 1, 50, d.hqMarches),
    useOwnerProfile: a.useOwnerProfile == null ? d.useOwnerProfile : !!a.useOwnerProfile,
  };
}

/** Pick the event players should see: the next/current non-done event, else the most recent one. */
export function pickActiveEvent(events, now = Date.now()) {
  if (!events?.length) return null;
  const live = events.filter(e => e.status !== 'done');
  const upcoming = live.filter(e => e.startsAt + AUTO_RUN_WINDOW_MS >= now).sort((a, b) => a.startsAt - b.startsAt);
  if (upcoming.length) return upcoming[0];
  if (live.length) return [...live].sort((a, b) => b.startsAt - a.startsAt)[0];
  return [...events].sort((a, b) => b.startsAt - a.startsAt)[0];
}

export const encodeAllocation = (eventId, alloc) => ({
  eventId, createdAt: Number(alloc.createdAt) || Date.now(), trigger: alloc.trigger === 'auto' ? 'auto' : 'manual',
  data: JSON.stringify(alloc),
});
export function decodeAllocation(doc) {
  if (!doc) return null;
  if (typeof doc.data === 'string') {
    try { return JSON.parse(doc.data); } catch { return null; }
  }
  return doc;
}

// ---------------------------------------------------------------- device memory ("this is me")

const MINE_KEY = 'kah.vikings.mine';
const ls = () => (typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null);

/** { playerId, pinHash } remembered on this device for an event, or null. */
export function getMine(eventId, storage = ls()) {
  if (!storage) return null;
  try { return JSON.parse(storage.getItem(MINE_KEY) || '{}')[eventId] || null; } catch { return null; }
}
export function rememberMine(eventId, entry, storage = ls()) {
  if (!storage) return;
  let all = {};
  try { all = JSON.parse(storage.getItem(MINE_KEY) || '{}'); } catch { /* reset */ }
  all[eventId] = { playerId: entry.playerId, pinHash: entry.pinHash || null };
  storage.setItem(MINE_KEY, JSON.stringify(all));
}
export function forgetMine(eventId, storage = ls()) {
  if (!storage) return;
  let all = {};
  try { all = JSON.parse(storage.getItem(MINE_KEY) || '{}'); } catch { /* reset */ }
  delete all[eventId];
  storage.setItem(MINE_KEY, JSON.stringify(all));
}

// ---------------------------------------------------------------- local (demo) backend

const LOCAL_KEY = 'kah.vikings.demo.v1';
const LOCAL_ADMIN_KEY = 'kah.vikings.demo.admin';

export function createLocalBackend({ storage = ls(), adminPassword = 'admin', now = () => Date.now(), listenWindow = true } = {}) {
  if (!storage) throw new Error('createLocalBackend needs a storage (localStorage-like) object');
  const subs = new Set(); // { eventId, cb }

  const load = () => {
    let db;
    try { db = JSON.parse(storage.getItem(LOCAL_KEY) || 'null'); } catch { db = null; }
    db = db || {};
    db.events ||= {}; db.players ||= {}; db.pins ||= {}; db.allocations ||= {};
    return db;
  };
  const save = (db, eventId) => {
    storage.setItem(LOCAL_KEY, JSON.stringify(db));
    notify(eventId);
  };
  const isAdminSync = () => storage.getItem(LOCAL_ADMIN_KEY) === '1';
  const requireAdmin = () => { if (!isAdminSync()) throw new StoreError('permission-denied', 'Admin sign-in required.'); };
  const snapshot = (db, eventId) => ({
    event: db.events[eventId] ? { id: eventId, ...db.events[eventId] } : null,
    players: Object.values(db.players[eventId] || {}),
    allocation: decodeAllocation(db.allocations[eventId]),
  });
  const notify = eventId => {
    if (!subs.size) return;
    const db = load();
    for (const s of subs) if (eventId == null || s.eventId === eventId) {
      try { s.cb(snapshot(db, s.eventId)); } catch (e) { console.error(e); }
    }
  };
  if (listenWindow && typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('storage', ev => { if (ev.key === LOCAL_KEY) notify(null); });
  }
  const eventOr404 = (db, id) => {
    const e = db.events[id];
    if (!e) throw new StoreError('not-found', 'Event not found.');
    return e;
  };

  return {
    mode: 'demo',
    async listEvents() {
      const db = load();
      return Object.entries(db.events).map(([id, e]) => ({ id, ...e })).sort((a, b) => b.startsAt - a.startsAt);
    },
    async getEvent(id) {
      const e = load().events[id];
      return e ? { id, ...e } : null;
    },
    async createEvent(e) {
      requireAdmin();
      const db = load();
      const id = e.id || newId();
      db.events[id] = sanitizeEvent(e, now());
      save(db, id);
      return { id, ...db.events[id] };
    },
    async updateEvent(id, patch) {
      requireAdmin();
      const db = load();
      const cur = eventOr404(db, id);
      const { id: _ignored, ...rest } = patch || {};
      db.events[id] = sanitizeEvent({ ...cur, ...rest, assumptions: { ...cur.assumptions, ...(rest.assumptions || {}) } }, now());
      save(db, id);
      return { id, ...db.events[id] };
    },
    async deleteEvent(id) {
      requireAdmin();
      const db = load();
      delete db.events[id]; delete db.players[id]; delete db.pins[id]; delete db.allocations[id];
      save(db, id);
    },
    async listPlayers(eventId) {
      return Object.values(load().players[eventId] || {}).sort((a, b) => a.name.localeCompare(b.name));
    },
    async getPlayer(eventId, playerId) {
      return load().players[eventId]?.[playerId] || null;
    },
    async upsertPlayer(eventId, player, { pinHash = null, newPinHash = null } = {}) {
      const db = load();
      const ev = eventOr404(db, eventId);
      const admin = isAdminSync();
      const players = (db.players[eventId] ||= {});
      const pins = (db.pins[eventId] ||= {});
      const existing = player.id ? players[player.id] : null;
      if (!admin && ev.status !== 'open') throw new StoreError('closed', 'Registration for this event is closed.');
      if (existing) {
        if (!admin && (!pinHash || pins[player.id] !== pinHash)) throw new StoreError('permission-denied', 'Wrong PIN for this entry.');
      } else if (!admin && !(newPinHash || pinHash)) {
        throw new StoreError('invalid', 'A PIN is required to register.');
      }
      const id = existing ? player.id : (player.id || newId());
      const clean = sanitizePlayer({ ...player, id }, now());
      const errs = validatePlayer(clean);
      if (errs.length) throw new StoreError('invalid', errs.join(' '));
      players[id] = clean;
      const nh = newPinHash || (!existing ? pinHash : null);
      if (nh) pins[id] = nh;
      save(db, eventId);
      return clean;
    },
    async removePlayer(eventId, playerId, { pinHash = null } = {}) {
      const db = load();
      const ev = eventOr404(db, eventId);
      const admin = isAdminSync();
      if (!admin) {
        if (ev.status !== 'open') throw new StoreError('closed', 'Registration for this event is closed.');
        if (!pinHash || db.pins[eventId]?.[playerId] !== pinHash) throw new StoreError('permission-denied', 'Wrong PIN for this entry.');
      }
      if (db.players[eventId]) delete db.players[eventId][playerId];
      if (db.pins[eventId]) delete db.pins[eventId][playerId];
      save(db, eventId);
    },
    async verifyPin(eventId, playerId, pinHash) {
      return !!pinHash && load().pins[eventId]?.[playerId] === pinHash;
    },
    async saveAllocation(eventId, alloc) {
      requireAdmin();
      const db = load();
      eventOr404(db, eventId);
      db.allocations[eventId] = encodeAllocation(eventId, alloc);
      save(db, eventId);
    },
    async getAllocation(eventId) {
      return decodeAllocation(load().allocations[eventId]);
    },
    onEventChange(eventId, cb) {
      const s = { eventId, cb };
      subs.add(s);
      Promise.resolve().then(() => { if (subs.has(s)) cb(snapshot(load(), eventId)); });
      return () => subs.delete(s);
    },
    async adminSignIn(_email, password) {
      if (password !== adminPassword) throw new StoreError('permission-denied', 'Wrong password (demo mode password is "admin").');
      storage.setItem(LOCAL_ADMIN_KEY, '1');
      return { uid: 'demo-admin', email: 'demo@local' };
    },
    async adminSignOut() { storage.removeItem(LOCAL_ADMIN_KEY); },
    async currentAdmin() { return isAdminSync() ? { uid: 'demo-admin', email: 'demo@local' } : null; },
    async isAdmin() { return isAdminSync(); },
  };
}

// ---------------------------------------------------------------- Firebase backend

export async function createFirebaseBackend(config, sdkVersion = FIREBASE_SDK_VERSION) {
  const base = `https://www.gstatic.com/firebasejs/${sdkVersion}`;
  const [appMod, fs, au] = await Promise.all([
    import(`${base}/firebase-app.js`),
    import(`${base}/firebase-firestore.js`),
    import(`${base}/firebase-auth.js`),
  ]);
  const app = appMod.initializeApp(config);
  const db = fs.getFirestore(app);
  const auth = au.getAuth(app);
  if (auth.authStateReady) await auth.authStateReady();

  const evRef = id => fs.doc(db, 'events', id);
  const plRef = (e, p) => fs.doc(db, 'events', e, 'players', p);
  const pinRef = (e, p) => fs.doc(db, 'events', e, 'pins', p);
  const alRef = e => fs.doc(db, 'events', e, 'allocations', 'latest');

  let adminCache = { uid: null, value: false };
  async function isAdmin() {
    const u = auth.currentUser;
    if (!u) return false;
    if (adminCache.uid === u.uid) return adminCache.value;
    let value = false;
    try { value = (await fs.getDoc(fs.doc(db, 'admins', u.uid))).exists(); } catch { value = false; }
    adminCache = { uid: u.uid, value };
    return value;
  }
  // Reads (events, players, plans) are public in firestore.rules, so a denied read means the rules
  // were never published; say that instead of blaming the PIN.
  const RULES_MSG = 'The planner database is refusing to load data. Officers: publish firestore.rules in the Firebase console (Firestore → Rules), see docs/SETUP.md.';
  const wrap = async (fn, { read = false } = {}) => {
    try { return await fn(); } catch (e) {
      if (e instanceof StoreError) throw e;
      if (e?.code === 'permission-denied' && read) throw new StoreError('permission-denied', RULES_MSG);
      if (e?.code === 'permission-denied') throw new StoreError('permission-denied', 'Not allowed (wrong PIN, registration closed, or not an admin).');
      throw new StoreError(e?.code || 'error', e?.message || String(e));
    }
  };
  const pinWrite = (newHash, proof) => ({ pinHash: newHash, proof, ts: fs.serverTimestamp() });

  return {
    mode: 'firebase',
    async listEvents() {
      return wrap(async () => {
        const snap = await fs.getDocs(fs.collection(db, 'events'));
        return snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => b.startsAt - a.startsAt);
      }, { read: true });
    },
    async getEvent(id) {
      return wrap(async () => { const d = await fs.getDoc(evRef(id)); return d.exists() ? { id, ...d.data() } : null; }, { read: true });
    },
    async createEvent(e) {
      return wrap(async () => {
        const id = e.id || newId();
        const data = sanitizeEvent(e);
        await fs.setDoc(evRef(id), data);
        return { id, ...data };
      });
    },
    async updateEvent(id, patch) {
      return wrap(async () => {
        const cur = await fs.getDoc(evRef(id));
        if (!cur.exists()) throw new StoreError('not-found', 'Event not found.');
        const c = cur.data();
        const { id: _ignored, ...rest } = patch || {};
        const data = sanitizeEvent({ ...c, ...rest, assumptions: { ...c.assumptions, ...(rest.assumptions || {}) } });
        await fs.setDoc(evRef(id), data);
        return { id, ...data };
      });
    },
    async deleteEvent(id) {
      return wrap(async () => {
        // Client SDK has no recursive delete: remove subcollection docs first (admin only).
        for (const sub of ['players', 'pins', 'allocations']) {
          const snap = await fs.getDocs(fs.collection(db, 'events', id, sub));
          let batch = fs.writeBatch(db), n = 0;
          for (const d of snap.docs) {
            batch.delete(d.ref);
            if (++n % 400 === 0) { await batch.commit(); batch = fs.writeBatch(db); }
          }
          await batch.commit();
        }
        await fs.deleteDoc(evRef(id));
      });
    },
    async listPlayers(eventId) {
      return wrap(async () => {
        const snap = await fs.getDocs(fs.collection(db, 'events', eventId, 'players'));
        return snap.docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => a.name.localeCompare(b.name));
      }, { read: true });
    },
    async getPlayer(eventId, playerId) {
      return wrap(async () => { const d = await fs.getDoc(plRef(eventId, playerId)); return d.exists() ? { ...d.data(), id: d.id } : null; }, { read: true });
    },
    async upsertPlayer(eventId, player, { pinHash = null, newPinHash = null } = {}) {
      return wrap(async () => {
        const admin = await isAdmin();
        let existing = false;
        if (player.id) existing = (await fs.getDoc(plRef(eventId, player.id))).exists();
        const id = existing ? player.id : (player.id || newId());
        const clean = sanitizePlayer({ ...player, id });
        const errs = validatePlayer(clean);
        if (errs.length) throw new StoreError('invalid', errs.join(' '));
        const batch = fs.writeBatch(db);
        if (admin) {
          batch.set(plRef(eventId, id), clean);
          const nh = newPinHash || (!existing ? pinHash : null);
          if (nh) batch.set(pinRef(eventId, id), pinWrite(nh, nh));
        } else if (existing) {
          if (!pinHash) throw new StoreError('permission-denied', 'PIN required to edit this entry.');
          batch.set(pinRef(eventId, id), pinWrite(newPinHash || pinHash, pinHash));
          batch.set(plRef(eventId, id), clean);
        } else {
          const h = newPinHash || pinHash;
          if (!h) throw new StoreError('invalid', 'A PIN is required to register.');
          batch.set(pinRef(eventId, id), pinWrite(h, h));
          batch.set(plRef(eventId, id), clean);
        }
        await batch.commit();
        return clean;
      });
    },
    async removePlayer(eventId, playerId, { pinHash = null } = {}) {
      return wrap(async () => {
        const batch = fs.writeBatch(db);
        if (await isAdmin()) {
          batch.delete(plRef(eventId, playerId));
          batch.delete(pinRef(eventId, playerId));
        } else {
          if (!pinHash) throw new StoreError('permission-denied', 'PIN required.');
          batch.set(pinRef(eventId, playerId), pinWrite(pinHash, pinHash));
          batch.delete(plRef(eventId, playerId));
        }
        await batch.commit();
      });
    },
    async verifyPin(eventId, playerId, pinHash) {
      // The pins doc is unreadable; a no-op rewrite only succeeds when proof == stored hash.
      if (!pinHash) return false;
      try { await fs.setDoc(pinRef(eventId, playerId), pinWrite(pinHash, pinHash)); return true; } catch { return false; }
    },
    async saveAllocation(eventId, alloc) {
      return wrap(() => fs.setDoc(alRef(eventId), encodeAllocation(eventId, alloc)));
    },
    async getAllocation(eventId) {
      return wrap(async () => { const d = await fs.getDoc(alRef(eventId)); return d.exists() ? decodeAllocation(d.data()) : null; }, { read: true });
    },
    onEventChange(eventId, cb) {
      const state = { event: undefined, players: undefined, allocation: undefined };
      const emit = () => {
        if (state.event === undefined || state.players === undefined || state.allocation === undefined) return;
        cb({ ...state });
      };
      const err = e => console.warn('[store] live update error', e);
      const unsubs = [
        fs.onSnapshot(evRef(eventId), d => { state.event = d.exists() ? { id: d.id, ...d.data() } : null; emit(); }, err),
        fs.onSnapshot(fs.collection(db, 'events', eventId, 'players'), s => {
          state.players = s.docs.map(d => ({ ...d.data(), id: d.id })).sort((a, b) => a.name.localeCompare(b.name)); emit();
        }, err),
        fs.onSnapshot(alRef(eventId), d => { state.allocation = d.exists() ? decodeAllocation(d.data()) : null; emit(); }, err),
      ];
      return () => unsubs.forEach(u => u());
    },
    async adminSignIn(email, password) {
      return wrap(async () => {
        const cred = await au.signInWithEmailAndPassword(auth, email, password);
        adminCache = { uid: null, value: false };
        if (!(await isAdmin())) {
          throw new StoreError('not-admin', `Signed in as ${cred.user.email}, but this account is not in admins/{uid}. UID: ${cred.user.uid}`);
        }
        return { uid: cred.user.uid, email: cred.user.email };
      });
    },
    async adminSignOut() { adminCache = { uid: null, value: false }; await au.signOut(auth); },
    async currentAdmin() {
      const u = auth.currentUser;
      return u && (await isAdmin()) ? { uid: u.uid, email: u.email } : null;
    },
    isAdmin,
  };
}

// ---------------------------------------------------------------- module-level API (used by both pages)

let backendPromise = null;
/** Override the backend (tests). */
export function setBackend(b) { backendPromise = Promise.resolve(b); }
export function backend() {
  if (!backendPromise) {
    backendPromise = FIREBASE_CONFIG ? createFirebaseBackend(FIREBASE_CONFIG) : Promise.resolve(createLocalBackend());
  }
  return backendPromise;
}
// Firestore retries forever when the database is missing or unreachable, which would leave the pages on
// "Loading…". Give up after a while with a message that says what to check.
export const CALL_TIMEOUT_MS = 20000;
const NO_TIMEOUT = new Set(['onEventChange', 'adminSignOut']);
function withTimeout(promise, name) {
  if (!FIREBASE_CONFIG || NO_TIMEOUT.has(name) || !(promise instanceof Promise)) return promise;
  let t;
  const timer = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error(
      `The planner database did not respond (${name}). Check your internet connection. ` +
      'Officers: make sure the Firestore database is created in the Firebase console (docs/SETUP.md, step 1).')), CALL_TIMEOUT_MS);
  });
  return Promise.race([promise, timer]).finally(() => clearTimeout(t));
}
const call = name => async (...args) => withTimeout((await backend())[name](...args), name);

export const listEvents = call('listEvents');
export const getEvent = call('getEvent');
export const createEvent = call('createEvent');
export const updateEvent = call('updateEvent');
export const deleteEvent = call('deleteEvent');
export const listPlayers = call('listPlayers');
export const getPlayer = call('getPlayer');
/** upsertPlayer(eventId, player, { pinHash?, newPinHash? }) -> saved Player. Omit player.id to register a new one. */
export const upsertPlayer = call('upsertPlayer');
/** removePlayer(eventId, playerId, { pinHash? }) — pinHash required unless admin. */
export const removePlayer = call('removePlayer');
export const verifyPin = call('verifyPin');
export const saveAllocation = call('saveAllocation');
export const getAllocation = call('getAllocation');
export const adminSignIn = call('adminSignIn');
export const adminSignOut = call('adminSignOut');
export const currentAdmin = call('currentAdmin');
export const isAdmin = call('isAdmin');

export async function getActiveEvent(now = Date.now()) {
  return pickActiveEvent(await listEvents(), now);
}

/** Live updates: cb({ event, players, allocation }). Returns an unsubscribe function (sync). */
export function onEventChange(eventId, cb) {
  let unsub = null, cancelled = false;
  backend().then(b => { if (!cancelled) unsub = b.onEventChange(eventId, cb); });
  return () => { cancelled = true; if (unsub) unsub(); };
}

/** Find a player by in-game name + PIN. -> { player, pinHash } or null. */
export async function findPlayerByNamePin(eventId, name, pin) {
  const pinHash = await hashPin(eventId, name, pin);
  const candidates = (await listPlayers(eventId)).filter(p => normName(p.name) === normName(name));
  for (const p of candidates) {
    if (await verifyPin(eventId, p.id, pinHash)) return { player: p, pinHash };
  }
  return null;
}
