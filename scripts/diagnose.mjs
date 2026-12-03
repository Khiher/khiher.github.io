#!/usr/bin/env node
// Viking Vengeance optimizer diagnostics (Node 24, no dependencies).
//
//   node scripts/diagnose.mjs [file|all] [--difficulty N] [--json] [--quick]
//
//   file          a sample in tools/vikings/data/samples (e.g. balanced-30 or balanced-30.json) or any path
//                 to a JSON file with the same shape; default: all (every sample in index.json)
//   --difficulty  override the sample's difficulty
//   --json        machine-readable output (one object per sample)
//   --quick       skip the extra runs (difficulty sweep and neutral personal-points run)
//
// Runs optimize() on the sample, then re-checks the result independently (troop conservation, march
// limits, cityCap, HQ rules, re-simulation of every city with simulateCity, points sums, determinism,
// personal-points tie-break, monotonicity over difficulty) and prints a readable report with
// ✅ / ⚠️ / ❌ checks. Exit code 1 if any hard check fails.
//
// Also importable (test/samples.test.js): loadIndex, loadSample, validateSample, diagnose, formatReport.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { optimize, fmtShort } from '../tools/vikings/js/optimizer.js';
import { simulateCity, killShare, troopValue, effectiveValue } from '../tools/vikings/js/garrison.js';
import { expectedCityPoints } from '../tools/vikings/js/points.js';
import { MAX_MARCHES } from '../tools/vikings/js/troops.js';
import { HERO_DB } from '../lib/kingshot-sim/heroes-data.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SAMPLES_DIR = path.join(ROOT, 'tools/vikings/data/samples');
const TYPES = ['inf', 'cav', 'arc'];
const STAT_KEYS = ['atk', 'def', 'let', 'hp'];
const LADDER = [1, 5, 10, 15, 20];
const DEFAULT_A = { throughWave: 19, safetyMargin: 1.10, assumeAllOnline: true, targetRule: 'kill100', successRule: 'kill50', hqMarches: 15, useOwnerProfile: true, vikingStatPct: 0, defenderStatPct: 0 };

// ---------------------------------------------------------------- loading
export function loadIndex() {
  return JSON.parse(fs.readFileSync(path.join(SAMPLES_DIR, 'index.json'), 'utf8'));
}
export function resolveSample(arg) {
  const cands = [arg, path.join(SAMPLES_DIR, arg), path.join(SAMPLES_DIR, `${arg}.json`)];
  for (const c of cands) if (fs.existsSync(c) && fs.statSync(c).isFile()) return path.resolve(c);
  throw new Error(`Sample not found: ${arg}`);
}
export function loadSample(fileOrName) {
  const file = resolveSample(fileOrName);
  const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { file, name: path.basename(file, '.json'), doc };
}

// ---------------------------------------------------------------- validation of the sample itself
const tierNum = t => { const m = /^T(\d+)$/i.exec(String(t)); return m ? +m[1] : 0; };
/** -> { errors: string[], warnings: string[] } (store.js sanitizePlayer-style rules) */
export function validateSample(doc) {
  const errors = [], warnings = [];
  if (!doc || typeof doc !== 'object') return { errors: ['not an object'], warnings };
  for (const k of ['title', 'description', 'expect']) if (typeof doc[k] !== 'string' || !doc[k]) errors.push(`missing "${k}"`);
  if (!Number.isInteger(doc.difficulty) || doc.difficulty < 1 || doc.difficulty > 20) errors.push('difficulty must be an integer 1–20');
  if (doc.assumptions != null && (typeof doc.assumptions !== 'object' || Array.isArray(doc.assumptions))) errors.push('assumptions must be an object');
  if (!Array.isArray(doc.players) || !doc.players.length) { errors.push('players must be a non-empty array'); return { errors, warnings }; }
  const ids = new Set();
  for (const p of doc.players) {
    const who = `player ${p?.id ?? '?'} (${p?.name ?? '?'})`;
    if (!p || typeof p.id !== 'string' || !p.id) { errors.push(`${who}: id must be a non-empty string`); continue; }
    if (ids.has(p.id)) errors.push(`${who}: duplicate id`);
    ids.add(p.id);
    if (typeof p.name !== 'string' || !p.name.trim()) errors.push(`${who}: name required`);
    if (!Number.isInteger(p.marchQueue) || p.marchQueue < 1) errors.push(`${who}: marchQueue must be an integer ≥ 1`);
    else if (p.marchQueue > MAX_MARCHES) warnings.push(`${who}: marchQueue ${p.marchQueue} > ${MAX_MARCHES} (store clamps it to ${MAX_MARCHES})`);
    if (!Number.isInteger(p.marchSize) || p.marchSize < 0) errors.push(`${who}: marchSize must be an integer ≥ 0`);
    else if (p.marchSize === 0) warnings.push(`${who}: marchSize 0 (cannot send any march)`);
    if (!Array.isArray(p.troops)) errors.push(`${who}: troops must be an array`);
    else {
      if (!p.troops.length) warnings.push(`${who}: no troop rows`);
      for (const r of p.troops) {
        const t = tierNum(r?.tier);
        if (!TYPES.includes(r?.type)) errors.push(`${who}: bad troop type ${r?.type}`);
        if (t < 1 || t > 11) errors.push(`${who}: bad tier ${r?.tier}`);
        if (!Number.isInteger(r?.tg) || r.tg < 0 || r.tg > 8) errors.push(`${who}: bad tg ${r?.tg}`);
        else if (t < 10 && r.tg !== 0) warnings.push(`${who}: TG${r.tg} on ${r.tier} (TrueGold only exists for T10+; ignored)`);
        if (!Number.isInteger(r?.count) || r.count < 0 || r.count >= 1e8) errors.push(`${who}: bad count ${r?.count}`);
      }
    }
    for (const k of ['maximizePersonal', 'online']) if (typeof p[k] !== 'boolean') errors.push(`${who}: ${k} must be boolean`);
    if (p.cityCap != null && !(Number.isInteger(p.cityCap) && p.cityCap >= 0)) errors.push(`${who}: cityCap must be an integer ≥ 0`);
    if (p.hqEligible != null && typeof p.hqEligible !== 'boolean') errors.push(`${who}: hqEligible must be boolean`);
    if (p.profile != null) {
      const pr = p.profile;
      for (const t of TYPES) {
        const s = pr.stats?.[t];
        if (!s || STAT_KEYS.some(k => !Number.isFinite(s[k]))) errors.push(`${who}: profile.stats.${t} needs numeric atk/def/let/hp`);
        const h = pr.heroes?.[t];
        if (h === undefined) errors.push(`${who}: profile.heroes.${t} missing (use null)`);
        else if (h !== null) {
          const db = HERO_DB[h.hero];
          if (!db) errors.push(`${who}: unknown hero "${h.hero}"`);
          else if (db.cls !== t) errors.push(`${who}: hero ${h.hero} is ${db.cls}, used as ${t}`);
          if (!Array.isArray(h.lv) || h.lv.length > 3 || h.lv.some(v => !Number.isInteger(v) || v < 0 || v > 5)) errors.push(`${who}: hero ${h.hero} lv must be up to 3 integers 0–5`);
        }
      }
    }
  }
  return { errors, warnings };
}

// ---------------------------------------------------------------- helpers
const rowKey = r => `${r.type}|${r.tier}|${r.tg || 0}`;
const countOf = rows => (rows || []).reduce((s, r) => s + (r.count || 0), 0);
/** Independent normalization of input rows (what the optimizer is allowed to see). */
function normRows(rows) {
  const m = new Map();
  for (const r of rows || []) {
    if (!r || !TYPES.includes(r.type)) continue;
    const t = tierNum(r.tier), c = Math.floor(+r.count || 0);
    if (t < 1 || t > 11 || !(c > 0)) continue;
    const tg = t >= 10 ? Math.max(0, Math.min(8, Math.trunc(+r.tg || 0))) : 0;
    const k = `${r.type}|T${t}|${tg}`;
    m.set(k, (m.get(k) || 0) + c);
  }
  return m;
}
function toMap(rows) {
  const m = new Map();
  for (const r of rows || []) if (r.count) m.set(rowKey(r), (m.get(rowKey(r)) || 0) + r.count);
  return m;
}
function mapDiff(a, b) {
  const out = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const d = (b.get(k) || 0) - (a.get(k) || 0);
    if (d) out.push(`${k} ${d > 0 ? '+' : ''}${d}`);
  }
  return out;
}
const rowsValueSafe = rows => (rows || []).reduce((s, r) => { try { return s + troopValue(r.type, r.tier, r.tg || 0) * r.count; } catch { return s; } }, 0);
const relDiff = (a, b) => Math.abs(a - b) / Math.max(1, Math.abs(a), Math.abs(b));
const stripAlloc = al => JSON.stringify({ ...al, createdAt: 0 });

function makeEvent(name, doc, difficulty) {
  return { id: `sample-${name}`, title: doc.title, difficulty, status: 'locked', startsAt: 0, createdAt: 0, assumptions: { ...(doc.assumptions || {}) } };
}
function timed(fn) { const t = performance.now(); const r = fn(); return [r, performance.now() - t]; }

// ---------------------------------------------------------------- checks
// check = { id, level: 'ok'|'warn'|'fail'|'info', hard, msg, details: [] }
function mk(id, hard) {
  return { id, level: 'ok', hard, msg: '', details: [] };
}
function finish(c, okMsg, problems, badLevel) {
  if (problems.length) { c.level = badLevel; c.details = problems; c.msg = `${problems.length} problem(s)`; } else c.msg = okMsg;
  return c;
}

/** Hard checks on one allocation (conservation, limits, cityCap, HQ, consistency). Pure, no extra runs. */
export function hardChecks(players, alloc) {
  const checks = [];
  const pIn = new Map(players.map(p => [String(p.id), p]));
  const pOut = new Map(alloc.players.map(p => [p.playerId, p]));
  const cities = new Map(alloc.cities.map(c => [c.ownerId, c]));
  const a = { ...DEFAULT_A, ...(alloc.assumptions || {}) };

  // conservation
  {
    const c = mk('conservation', true), probs = [];
    for (const [id, p] of pIn) {
      const o = pOut.get(id);
      if (!o) { probs.push(`${p.name} (${id}) missing from the plan`); continue; }
      const sent = o.marches.filter(m => !m.temporary).flatMap(m => m.troops);
      const d = mapDiff(normRows(p.troops), toMap([...sent, ...o.keepHome]));
      if (d.length) probs.push(`${p.name} (${id}): out − in = ${d.join(', ')}`);
    }
    for (const id of pOut.keys()) if (!pIn.has(id)) probs.push(`plan has unknown player ${id}`);
    for (const id of cities.keys()) if (!pIn.has(id)) probs.push(`plan has unknown city ${id}`);
    if (cities.size !== pIn.size) probs.push(`${cities.size} cities for ${pIn.size} players`);
    checks.push(finish(c, `every player's marches + keepHome == troops entered (${pIn.size} players)`, probs, 'fail'));
  }
  // march limits + self reinforcement + destination
  {
    const c = mk('march-limits', true), probs = [];
    for (const [id, p] of pIn) {
      const o = pOut.get(id); if (!o) continue;
      const ms = o.marches.filter(m => !m.temporary);
      const qmax = Math.min(Math.max(0, Math.floor(+p.marchQueue || 0)), MAX_MARCHES);
      if (ms.length > qmax) probs.push(`${p.name}: ${ms.length} marches > min(queue ${p.marchQueue}, ${MAX_MARCHES})`);
      const idx = new Set();
      for (const m of ms) {
        const n = countOf(m.troops);
        if (n > (+p.marchSize || 0)) probs.push(`${p.name}: march ${m.index} has ${n} troops > marchSize ${p.marchSize}`);
        if (n <= 0) probs.push(`${p.name}: march ${m.index} is empty`);
        if (m.to === id) probs.push(`${p.name}: march ${m.index} reinforces their own city`);
        if (!cities.has(m.to)) probs.push(`${p.name}: march ${m.index} goes to unknown city ${m.to}`);
        if (idx.has(m.index)) probs.push(`${p.name}: duplicate march index ${m.index}`);
        idx.add(m.index);
      }
    }
    checks.push(finish(c, `march count ≤ min(queue, ${MAX_MARCHES}), size ≤ marchSize, no self-reinforcement`, probs, 'fail'));
  }
  // city <-> player consistency
  {
    const c = mk('consistency', true), probs = [];
    for (const [id, city] of cities) {
      const o = pOut.get(id);
      if (o && mapDiff(toMap(o.keepHome), toMap(city.keepHome)).length) probs.push(`${city.ownerName}: city.keepHome != player.keepHome`);
      const fromPlayers = [];
      for (const po of alloc.players) for (const m of po.marches) if (!m.temporary && m.to === id) fromPlayers.push(`${po.playerId}#${m.index}:${countOf(m.troops)}`);
      const fromCity = city.reinforcers.map(r => `${r.playerId}#${r.marchIndex}:${countOf(r.march)}`);
      if (fromPlayers.sort().join() !== fromCity.sort().join()) probs.push(`${city.ownerName}: city.reinforcers != players' marches to it`);
    }
    checks.push(finish(c, 'cities[].reinforcers/keepHome match players[].marches/keepHome', probs, 'fail'));
  }
  // cityCap
  {
    const c = mk('city-cap', true), probs = [];
    let n = 0;
    for (const [id, p] of pIn) {
      if (!(+p.cityCap > 0)) continue;
      n++;
      const city = cities.get(id); if (!city) continue;
      const got = city.reinforcers.reduce((s, r) => s + countOf(r.march), 0);
      if (got > p.cityCap) probs.push(`${p.name}: ${got} reinforcement troops > cityCap ${p.cityCap}`);
    }
    checks.push(finish(c, n ? `cityCap respected (${n} capped cities)` : 'no capped cities', probs, 'fail'));
  }
  // HQ
  {
    const c = mk('hq', true), probs = [];
    const maxM = Math.max(0, Math.floor(+a.hqMarches || 15));
    for (const w of [10, 20]) {
      const list = alloc.hq[`wave${w}`] || [];
      if (list.length > maxM) probs.push(`wave ${w}: ${list.length} marches > hqMarches ${maxM}`);
      const seen = new Set();
      for (const e of list) {
        const p = pIn.get(e.playerId);
        if (!p) { probs.push(`wave ${w}: unknown player ${e.playerId}`); continue; }
        if (p.hqEligible === false) probs.push(`wave ${w}: ${p.name} is not HQ-eligible`);
        const k = `${e.playerId}#${e.marchIndex}`;
        if (seen.has(k)) probs.push(`wave ${w}: march ${k} used twice`);
        seen.add(k);
        const src = pOut.get(e.playerId)?.marches.find(m => !m.temporary && m.index === e.marchIndex);
        if (!src) { probs.push(`wave ${w}: ${p.name} march ${e.marchIndex} does not exist`); continue; }
        if (src.to !== e.fromCity) probs.push(`wave ${w}: ${p.name} march ${e.marchIndex} fromCity ${e.fromCity} != march destination ${src.to}`);
        const srcMap = toMap(src.troops);
        for (const [rk, n] of toMap(e.march)) if (n > (srcMap.get(rk) || 0)) probs.push(`wave ${w}: ${p.name} sends ${n} ${rk} to HQ but march ${e.marchIndex} only has ${srcMap.get(rk) || 0}`);
      }
    }
    checks.push(finish(c, `HQ ≤ ${maxM} marches per King wave, eligible players only, real (depleted) marches`, probs, 'fail'));
  }
  // points sums
  {
    const c = mk('points-sum', true), probs = [];
    const tot = alloc.totals.expectedAlliancePoints;
    const sumPlayers = alloc.players.reduce((s, p) => s + p.expectedPoints, 0);
    const sumParts = alloc.cities.reduce((s, x) => s + x.expectedPoints, 0) + (alloc.hq.points || 0);
    if (relDiff(sumPlayers, tot) > 1e-6) probs.push(`Σ players ${sumPlayers.toFixed(1)} != alliance total ${tot.toFixed(1)}`);
    if (relDiff(sumParts, tot) > 1e-6) probs.push(`Σ cities + HQ ${sumParts.toFixed(1)} != alliance total ${tot.toFixed(1)}`);
    for (const x of alloc.cities) {
      const s = Object.values(x.pointsByPlayer || {}).reduce((a2, b) => a2 + b, 0);
      if (relDiff(s, x.expectedPoints) > 1e-6) probs.push(`${x.ownerName}: Σ pointsByPlayer ${s.toFixed(1)} != city points ${x.expectedPoints.toFixed(1)}`);
    }
    checks.push(finish(c, `Σ player points = Σ cities + HQ = alliance total (${fmtShort(tot)})`, probs, 'fail'));
  }
  return checks;
}

/** Re-simulate every city independently; -> { checks, resim: Map(ownerId -> sim) } */
function resimChecks(players, alloc) {
  const a = { ...DEFAULT_A, ...(alloc.assumptions || {}) };
  const level = alloc.difficulty;
  const pIn = new Map(players.map(p => [String(p.id), p]));
  const resim = new Map();
  const cHold = mk('resim', true), probs = [];
  const cKill = mk('killfrac', false), kprobs = [];
  const cPts = mk('city-points', false), pprobs = [];
  for (const city of alloc.cities) {
    const p = pIn.get(city.ownerId);
    const tagged = [...city.keepHome.map(r => ({ r, who: null })), ...city.reinforcers.flatMap(m => m.march.map(r => ({ r, who: m.playerId })))];
    const rows = tagged.map(t => t.r);
    const aCity = { ...a, assumeAllOnline: !!(a.assumeAllOnline || p?.online) };
    const profile = a.useOwnerProfile !== false && p?.profile ? p.profile : undefined;
    const sim = rows.length ? simulateCity(rows, level, aCity, profile, { online: !!p?.online })
      : { holds: false, survives: false, brokenAt: 1, perWave: [] };
    resim.set(city.ownerId, sim);
    if (city.holds && !sim.holds) probs.push(`${city.ownerName}: plan says holds, re-simulation breaks at wave ${sim.brokenAt}`);
    else if (!!city.holds !== !!sim.holds || !!city.survives !== !!sim.survives || (city.brokenAt ?? null) !== (sim.brokenAt ?? null)) {
      probs.push(`${city.ownerName}: plan holds=${city.holds}/survives=${city.survives}/brokenAt=${city.brokenAt} vs re-sim ${sim.holds}/${sim.survives}/${sim.brokenAt}`);
    }
    if (sim.holds) {
      const low = (sim.perWave || []).filter(w => w.killFrac < 1 - 1e-9);
      if (low.length) kprobs.push(`${city.ownerName}: holds but killFrac < 1 on wave(s) ${low.map(w => `${w.wave} (${(w.killFrac * 100).toFixed(1)}%)`).join(', ')}`);
    }
    const ks = rows.length ? killShare(rows) : [];
    const shares = {};
    tagged.forEach((t, i) => { if (t.who) shares[t.who] = (shares[t.who] || 0) + ks[i]; });
    const pts = expectedCityPoints({ ...sim, online: !!p?.online, ownerId: city.ownerId, shares }, level);
    if (relDiff(pts.total, city.expectedPoints) > 1e-3) pprobs.push(`${city.ownerName}: plan ${fmtShort(city.expectedPoints)} vs recomputed ${fmtShort(pts.total)}`);
    // offline city must not earn Hero-wave points
    if (!p?.online) {
      const hero = pts.perWave.filter(w => [7, 14, 17].includes(w.wave));
      if (hero.length) pprobs.push(`${city.ownerName}: offline city scores Hero wave(s) ${hero.map(w => w.wave).join(',')}`);
    }
  }
  return {
    resim,
    checks: [
      finish(cHold, `every city re-simulated with simulateCity matches the plan (${alloc.cities.filter(c => c.holds).length} holding cities re-pass)`, probs, 'fail'),
      finish(cKill, 'holding cities kill 100% on every wave', kprobs, 'warn'),
      finish(cPts, 'city points recomputed from the re-simulation match the plan', pprobs, 'warn'),
    ],
  };
}

/** Heuristic waste / balance checks. */
function softChecks(players, alloc) {
  const checks = [];
  const nameOf = id => alloc.players.find(p => p.playerId === id)?.name || id;
  const pIn = new Map(players.map(p => [String(p.id), p]));
  const failing = alloc.cities.filter(c => !c.holds);
  // troops kept home that could have been sent
  {
    const c = mk('kept-home', false), probs = [];
    let total = 0;
    for (const o of alloc.players) {
      const p = pIn.get(o.playerId);
      const owned = countOf([...normRows(p.troops)].map(([, n]) => ({ count: n })));
      const q = Math.min(Math.max(0, Math.floor(+p.marchQueue || 0)), MAX_MARCHES);
      const sendable = Math.min(owned, q * Math.max(0, +p.marchSize || 0));
      const sent = countOf(o.marches.filter(m => !m.temporary).flatMap(m => m.troops));
      const idle = sendable - sent;
      if (idle > 0) {
        total += idle;
        const used = o.marches.filter(m => !m.temporary).length;
        probs.push(`${p.name}: ${fmtShort(idle)} sendable troops kept home (${used}/${q} marches used${+p.cityCap > 0 ? `, cityCap ${fmtShort(p.cityCap)} owner` : ''})`);
      }
    }
    const lvl = probs.length && failing.length ? 'warn' : probs.length ? 'info' : 'ok';
    c.level = lvl; c.details = probs;
    c.msg = probs.length ? `${fmtShort(total)} sendable troops kept home${failing.length ? ` while ${failing.length} city/cities fail` : ' (all cities hold)'}` : 'every sendable troop is sent out';
    checks.push(c);
  }
  // concentration / over-garrisoning
  {
    const c = mk('concentration', false), probs = [], notes = [];
    const val = alloc.cities.map(x => ({ x, r: x.reinforcers.reduce((s, m) => s + rowsValueSafe(m.march), 0) })).sort((p, q) => q.r - p.r);
    const tot = val.reduce((s, v) => s + v.r, 0);
    const top3 = val.slice(0, 3).reduce((s, v) => s + v.r, 0);
    const share = tot > 0 ? top3 / tot : 0;
    const fair = Math.min(1, 3 / Math.max(1, alloc.cities.length));
    if (tot > 0 && share > Math.max(0.5, 2.5 * fair)) notes.push(`top 3 cities get ${(share * 100).toFixed(0)}% of all reinforcement value (${val.slice(0, 3).map(v => v.x.ownerName).join(', ')})`);
    if (failing.length) {
      // a whole reinforcing march could leave and the city would still meet its requirement (effectiveValue estimate)
      for (const x of alloc.cities.filter(x => x.holds && x.required > 0 && x.reinforcers.length)) {
        const big = [...x.reinforcers].sort((p, q) => rowsValueSafe(q.march) - rowsValueSafe(p.march))[0];
        const rest = [...x.keepHome, ...x.reinforcers.filter(r => r !== big).flatMap(r => r.march)];
        const effRest = rest.length ? effectiveValue(rest) : 0;
        if (effRest >= x.required) probs.push(`${x.ownerName} holds at ${(x.effectiveValue / x.required * 100).toFixed(0)}% of its requirement; without ${nameOf(big.playerId)}'s march #${big.marchIndex} (${fmtShort(countOf(big.march))}) it would still have ${(effRest / x.required * 100).toFixed(0)}%, while ${failing.length} city/cities fail`);
      }
    }
    c.level = probs.length ? 'warn' : notes.length ? 'info' : 'ok'; c.details = [...probs, ...notes];
    c.msg = probs.length ? `${probs.length} over-garrisoned city/cities while others fail` : `top 3 cities = ${(share * 100).toFixed(0)}% of reinforcement value`;
    checks.push(c);
  }
  // empty cities: a city with no garrison at all earns 0, even a few thousand troops at home would score the early waves
  {
    const c = mk('empty-city', false), probs = [];
    for (const x of alloc.cities) {
      if (countOf(x.keepHome) > 0 || x.reinforcers.length) continue;
      const o = alloc.players.find(p => p.playerId === x.ownerId);
      const sent = countOf(o.marches.filter(m => !m.temporary).flatMap(m => m.troops));
      probs.push(`${x.ownerName}: no troops at all in the city (0 points)${sent > 0 ? `, while the owner sends ${fmtShort(sent)} troops away` : ''}`);
    }
    c.level = probs.length ? 'warn' : 'ok'; c.details = probs;
    c.msg = probs.length ? `${probs.length} empty city/cities` : 'every city has some garrison';
    checks.push(c);
  }
  // online priority when strength is short
  {
    const c = mk('online-priority', false), probs = [];
    const offHeld = alloc.cities.filter(x => !x.online && x.holds);
    const onFail = alloc.cities.filter(x => x.online && !x.holds);
    if (offHeld.length && onFail.length) probs.push(`${offHeld.length} offline city/cities hold while ${onFail.length} online city/cities fail (online: ${onFail.map(x => x.ownerName).join(', ')}). Can be correct when the offline ones are much cheaper; check the ratio.`);
    c.level = probs.length ? 'info' : 'ok'; c.details = probs;
    c.msg = probs.length ? 'offline cities held while online cities fail' : 'no online city fails while an offline city holds';
    checks.push(c);
  }
  return checks;
}

// ---------------------------------------------------------------- one sample
/**
 * diagnose(sample, { difficulty?, quick?, sweep?: number[], determinism?: true })
 * sample = loadSample() result. -> report object (alloc included as report.alloc).
 */
export function diagnose(sample, opts = {}) {
  const { name, doc } = sample;
  const players = doc.players;
  const difficulty = opts.difficulty ?? doc.difficulty;
  const event = makeEvent(name, doc, difficulty);
  const validation = validateSample(doc);
  const [alloc, ms] = timed(() => optimize(players, event, { now: 0, trigger: 'manual' }));
  const checks = [];
  {
    const c = mk('sample-valid', true);
    c.details = [...validation.errors, ...validation.warnings.map(w => `(note) ${w}`)];
    c.level = validation.errors.length ? 'fail' : validation.warnings.length ? 'info' : 'ok';
    c.msg = validation.errors.length ? `${validation.errors.length} invalid field(s)` : validation.warnings.length ? `valid, ${validation.warnings.length} deliberate oddity(ies)` : 'all players valid';
    checks.push(c);
  }
  checks.push(...hardChecks(players, alloc));
  const { checks: rc } = resimChecks(players, alloc);
  checks.push(...rc);
  checks.push(...softChecks(players, alloc));

  // determinism
  if (opts.determinism !== false) {
    const c = mk('determinism', true);
    const [again, ms2] = timed(() => optimize(players, event, { now: 0, trigger: 'manual' }));
    const reordered = optimize([...players].reverse(), event, { now: 0, trigger: 'manual' });
    const same = stripAlloc(again) === stripAlloc(alloc);
    const sameOrder = stripAlloc(reordered) === stripAlloc(alloc);
    c.level = same && sameOrder ? 'ok' : 'fail';
    c.msg = same && sameOrder ? `identical output on re-run and with players reversed (re-run ${ms2.toFixed(0)} ms)` : 'output differs';
    if (!same) c.details.push('second run with the same input differs');
    if (!sameOrder) c.details.push('run with the player list reversed differs');
    checks.push(c);
  }

  // personal-points tie-break
  let personal = null;
  const personalIds = players.filter(p => p.maximizePersonal).map(p => String(p.id));
  if (!opts.quick && personalIds.length) {
    const c = mk('personal', false);
    const neutral = optimize(players, event, { now: 0, trigger: 'manual', personal: false });
    const P = alloc.totals.expectedAlliancePoints, N = neutral.totals.expectedAlliancePoints;
    const pp = id => alloc.players.find(x => x.playerId === id)?.expectedPoints || 0;
    const pn = id => neutral.players.find(x => x.playerId === id)?.expectedPoints || 0;
    const perPlayer = personalIds.map(id => ({ id, name: players.find(p => String(p.id) === id).name, plan: pp(id), neutral: pn(id) }));
    const gainP = perPlayer.reduce((s, x) => s + x.plan - x.neutral, 0);
    personal = { applied: alloc.totals.personalApplied, plan: P, neutral: N, deltaPct: N > 0 ? (P - N) / N * 100 : 0, heldPlan: alloc.totals.citiesHeld, heldNeutral: neutral.totals.citiesHeld, perPlayer, personalGain: gainP };
    const probs = [];
    if (alloc.totals.citiesHeld < neutral.totals.citiesHeld) probs.push(`personal plan holds ${alloc.totals.citiesHeld} cities, neutral ${neutral.totals.citiesHeld}`);
    if (P < N * 0.995 - 1e-6) probs.push(`personal plan ${fmtShort(P)} < 99.5% of neutral ${fmtShort(N)} (contract violated)`);
    c.level = probs.length ? 'fail' : P < N - 1e-6 ? 'warn' : 'ok';
    if (c.level === 'warn') probs.push(`alliance points ${personal.deltaPct.toFixed(2)}% vs neutral (allowed up to −0.5%; README says "never costs")`);
    if (alloc.totals.personalApplied && gainP < -1e-6) { probs.push(`personal plan applied but personal players gain ${fmtShort(gainP)} in total vs neutral`); if (c.level === 'ok') c.level = 'warn'; }
    c.details = probs;
    c.msg = `${personal.applied ? 'applied' : 'not applied'}: alliance ${fmtShort(P)} vs neutral ${fmtShort(N)} (${personal.deltaPct >= 0 ? '+' : ''}${personal.deltaPct.toFixed(2)}%), personal players ${gainP >= 0 ? '+' : ''}${fmtShort(gainP)}`;
    checks.push(c);
  }

  // difficulty sweep / monotonicity
  let sweep = null;
  if (!opts.quick) {
    const levels = opts.sweep || (name === 'difficulty-ladder' ? LADDER : [...new Set([Math.max(1, difficulty - 4), difficulty, Math.min(20, difficulty + 4)])]);
    sweep = levels.map(d => {
      const [al, t] = d === difficulty ? [alloc, ms] : timed(() => optimize(players, makeEvent(name, doc, d), { now: 0 }));
      const bad = d === difficulty ? [] : hardChecks(players, al).filter(x => x.level === 'fail').map(x => x.id);
      return { difficulty: d, held: al.totals.citiesHeld, surviving: al.totals.citiesSurviving, total: al.totals.citiesTotal, points: al.totals.expectedAlliancePoints, hq10: al.hq.holds10, hq20: al.hq.holds20, ms: t, hardFails: bad };
    });
    const c = mk('monotonic', false), probs = [];
    for (let i = 1; i < sweep.length; i++) {
      const x = sweep[i - 1], y = sweep[i];
      if (y.held > x.held) probs.push(`difficulty ${y.difficulty} holds ${y.held} cities > ${x.held} at difficulty ${x.difficulty}`);
      if (y.surviving > x.surviving) probs.push(`difficulty ${y.difficulty}: ${y.surviving} surviving > ${x.surviving} at difficulty ${x.difficulty} (info)`);
      if ((y.hq10 && !x.hq10) || (y.hq20 && !x.hq20)) probs.push(`HQ holds at difficulty ${y.difficulty} but not at ${x.difficulty}`);
    }
    for (const s of sweep) if (s.hardFails.length) probs.push(`difficulty ${s.difficulty}: hard check(s) failed: ${s.hardFails.join(', ')}`);
    c.level = probs.some(p => !p.endsWith('(info)')) ? 'warn' : probs.length ? 'info' : 'ok';
    if (sweep.some(s => s.hardFails.length)) c.level = 'fail';
    c.hard = sweep.some(s => s.hardFails.length);
    c.details = probs;
    c.msg = `held over difficulty ${sweep.map(s => `${s.difficulty}:${s.held}`).join(' → ')}`;
    checks.push(c);
  }

  return { name, file: sample.file, title: doc.title, expect: doc.expect, difficulty, assumptions: alloc.assumptions, ms, alloc, checks, personal, sweep, players };
}

// ---------------------------------------------------------------- formatting
const ICON = { ok: '✅', warn: '⚠️ ', fail: '❌', info: 'ℹ️ ' };
function table(head, rows, align) {
  const all = [head, ...rows].map(r => r.map(x => String(x)));
  const w = head.map((_, i) => Math.max(...all.map(r => [...r[i]].length)));
  const pad = (s, i) => (align?.[i] === 'r' ? s.padStart(w[i] + s.length - [...s].length) : s.padEnd(w[i] + s.length - [...s].length));
  const line = r => '  ' + r.map(pad).join('  ');
  return [line(all[0]), '  ' + w.map(x => '-'.repeat(x)).join('  '), ...all.slice(1).map(line)].join('\n');
}
export function formatReport(rep) {
  const { alloc, players } = rep;
  const nameOf = id => alloc.players.find(p => p.playerId === id)?.name || id;
  const T = alloc.totals;
  const out = [];
  out.push('='.repeat(100));
  out.push(`${rep.name}: ${rep.title}`);
  out.push(`difficulty ${rep.difficulty} · ${players.length} players · optimize ${rep.ms.toFixed(0)} ms · assumptions: ${Object.entries(rep.assumptions).filter(([k, v]) => DEFAULT_A[k] !== v).map(([k, v]) => `${k}=${v}`).join(', ') || 'defaults'}`);
  out.push(`expect: ${rep.expect}`);
  out.push('');
  out.push(`Cities held ${T.citiesHeld}/${T.citiesTotal} · surviving ${T.citiesSurviving}/${T.citiesTotal} · alliance points ${fmtShort(T.expectedAlliancePoints)} (cities ${fmtShort(T.cityPoints)}, HQ ${fmtShort(T.hqPoints)}) · personal applied: ${T.personalApplied}`);
  out.push('');
  out.push('Cities');
  const P = new Map(players.map(p => [String(p.id), p]));
  out.push(table(['owner', 'on', 'prof', 'target', 'required', 'effective', '%', 'reinf', 'marches', 'keepHome', 'holds', 'surv', 'broken', 'KO', 'points', 'sole'],
    alloc.cities.map(c => [c.ownerName.slice(0, 22), c.online ? 'Y' : '-', P.get(c.ownerId)?.profile ? 'Y' : '-', c.target, fmtShort(c.required), fmtShort(c.effectiveValue),
      c.required > 0 ? `${(c.effectiveValue / c.required * 100).toFixed(0)}` : '-', new Set(c.reinforcers.map(r => r.playerId)).size, c.reinforcers.length,
      fmtShort(countOf(c.keepHome)), c.holds ? 'Y' : '-', c.survives ? 'Y' : '-', c.brokenAt ?? '', c.knockedOutAt ?? '', fmtShort(c.expectedPoints), c.soleReinforcer ? nameOf(c.soleReinforcer).slice(0, 14) : '']),
    [, , , , 'r', 'r', 'r', 'r', 'r', 'r', , , 'r', 'r', 'r']));
  out.push('');
  out.push('Players');
  out.push(table(['player', 'queue', 'mSize', 'owned', 'sent', 'home', 'marches', 'HQ', 'points', 'pers', 'sole of'],
    alloc.players.map(o => {
      const p = P.get(o.playerId);
      const city = o.marches.filter(m => !m.temporary);
      const owned = countOf(p.troops);
      const sole = alloc.cities.filter(c => c.soleReinforcer === o.playerId).map(c => c.ownerName.slice(0, 12));
      const hq = o.marches.filter(m => m.temporary).map(m => `w${m.wave}`).join(',');
      return [o.name.slice(0, 22), p.marchQueue, fmtShort(p.marchSize), fmtShort(owned), fmtShort(countOf(city.flatMap(m => m.troops))), fmtShort(o.keepHomeCount),
        `${city.length}/${Math.min(p.marchQueue, MAX_MARCHES)}`, hq, fmtShort(o.expectedPoints), p.maximizePersonal ? 'P' : '', sole.join(', ')];
    }),
    [, 'r', 'r', 'r', 'r', 'r', 'r', , 'r']));
  out.push('');
  for (const w of [10, 20]) {
    const list = alloc.hq[`wave${w}`];
    out.push(`HQ wave ${w}: ${alloc.hq[`holds${w}`] ? 'holds' : 'NOT covered'} · ${fmtShort(alloc.hq[`value${w}`])} of ${fmtShort(alloc.hq[`required${w}`])} needed · ${list.length} march(es) · leader ${alloc.hq[`leader${w}`] ? nameOf(alloc.hq[`leader${w}`]) : '(none: 0% stats)'}`);
    if (list.length) out.push('  ' + list.map(e => `${nameOf(e.playerId).slice(0, 16)}#${e.marchIndex}(${fmtShort(countOf(e.march))})`).join(', '));
  }
  if (rep.personal) {
    out.push('');
    out.push(`Personal points: ${rep.personal.applied ? 'applied' : 'NOT applied'} · alliance ${fmtShort(rep.personal.plan)} vs neutral ${fmtShort(rep.personal.neutral)} (${rep.personal.deltaPct.toFixed(2)}%) · held ${rep.personal.heldPlan} vs ${rep.personal.heldNeutral}`);
    out.push('  ' + rep.personal.perPlayer.map(x => `${x.name.slice(0, 16)} ${fmtShort(x.plan)} (neutral ${fmtShort(x.neutral)})`).join(' · '));
  }
  if (rep.sweep) {
    out.push('');
    out.push('Difficulty sweep');
    out.push(table(['difficulty', 'held', 'surviving', 'points', 'HQ10', 'HQ20', 'ms'],
      rep.sweep.map(s => [s.difficulty, `${s.held}/${s.total}`, `${s.surviving}/${s.total}`, fmtShort(s.points), s.hq10 ? 'Y' : '-', s.hq20 ? 'Y' : '-', s.ms.toFixed(0)]), ['r', 'r', 'r', 'r', , , 'r']));
  }
  out.push('');
  out.push(`Optimizer warnings (${T.warnings.length})`);
  for (const w of T.warnings.slice(0, 12)) out.push(`  - ${w}`);
  if (T.warnings.length > 12) out.push(`  … ${T.warnings.length - 12} more`);
  out.push('');
  out.push('Sanity checks');
  for (const c of rep.checks) {
    out.push(`  ${ICON[c.level]} ${c.id.padEnd(16)} ${c.msg}`);
    for (const d of c.details.slice(0, 8)) out.push(`       · ${d}`);
    if (c.details.length > 8) out.push(`       · … ${c.details.length - 8} more`);
  }
  return out.join('\n');
}
export const hardFailures = rep => rep.checks.filter(c => c.hard && c.level === 'fail');

function summaryJson(rep) {
  const { alloc } = rep;
  return {
    name: rep.name, difficulty: rep.difficulty, ms: Math.round(rep.ms),
    citiesHeld: alloc.totals.citiesHeld, citiesSurviving: alloc.totals.citiesSurviving, citiesTotal: alloc.totals.citiesTotal,
    alliancePoints: alloc.totals.expectedAlliancePoints, cityPoints: alloc.totals.cityPoints, hqPoints: alloc.totals.hqPoints,
    hq: { holds10: alloc.hq.holds10, holds20: alloc.hq.holds20, marches10: alloc.hq.wave10.length, marches20: alloc.hq.wave20.length },
    warnings: alloc.totals.warnings,
    checks: rep.checks.map(({ id, level, hard, msg, details }) => ({ id, level, hard, msg, details })),
    personal: rep.personal, sweep: rep.sweep,
    cities: alloc.cities.map(c => ({ ownerId: c.ownerId, ownerName: c.ownerName, online: c.online, target: c.target, required: c.required, effectiveValue: c.effectiveValue,
      reinforcers: c.reinforcers.length, keepHome: countOf(c.keepHome), holds: c.holds, survives: c.survives, brokenAt: c.brokenAt, points: c.expectedPoints })),
    players: alloc.players.map(p => ({ playerId: p.playerId, name: p.name, marches: p.marches.filter(m => !m.temporary).length, sent: countOf(p.marches.filter(m => !m.temporary).flatMap(m => m.troops)), keepHome: p.keepHomeCount, points: p.expectedPoints })),
  };
}

// ---------------------------------------------------------------- CLI
async function main(argv) {
  const args = argv.slice(2);
  const json = args.includes('--json');
  const quick = args.includes('--quick');
  const di = args.indexOf('--difficulty');
  const difficulty = di >= 0 ? Math.max(1, Math.min(20, Math.round(+args[di + 1]))) : undefined;
  if (di >= 0 && !Number.isFinite(difficulty)) throw new Error('--difficulty needs a number 1–20');
  const pos = args.filter((a, i) => !a.startsWith('--') && !(di >= 0 && i === di + 1));
  const target = pos[0] || 'all';
  const files = target === 'all' ? loadIndex().map(e => e.file) : [target];
  const reports = [];
  let failed = 0;
  const t0 = performance.now();
  for (const f of files) {
    const sample = loadSample(f);
    const rep = diagnose(sample, { difficulty, quick });
    reports.push(rep);
    if (hardFailures(rep).length) failed++;
    if (!json) console.log(formatReport(rep) + '\n');
  }
  if (json) console.log(JSON.stringify(reports.map(summaryJson), null, 2));
  else if (reports.length > 1) {
    console.log('='.repeat(100));
    console.log('Summary');
    console.log(table(['sample', 'diff', 'held', 'surv', 'points', 'HQ10/20', 'ms', '❌', '⚠️'],
      reports.map(r => [r.name, r.difficulty, `${r.alloc.totals.citiesHeld}/${r.alloc.totals.citiesTotal}`, `${r.alloc.totals.citiesSurviving}/${r.alloc.totals.citiesTotal}`,
        fmtShort(r.alloc.totals.expectedAlliancePoints), `${r.alloc.hq.holds10 ? 'Y' : '-'}/${r.alloc.hq.holds20 ? 'Y' : '-'}`, r.ms.toFixed(0),
        r.checks.filter(c => c.level === 'fail').length, r.checks.filter(c => c.level === 'warn').length]), [, 'r', 'r', 'r', 'r', , 'r', 'r', 'r']));
    console.log(`total ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv).then(code => { process.exitCode = code; }, err => { console.error(err.stack || err); process.exitCode = 2; });
}
