// Vendored from FairretCantCode.github.io (ui-simplify @ a0e30fc), js/ocr-report.js. Only import paths changed
// (db.js now comes from ../kingshot-sim/). Do not edit by hand; re-copy from upstream instead.
// Screenshot pixels -> structured report. No DOM: the browser and the node tests run this same
// code and only pass in different OCR engines.
//
// Every value is a cell: { value, status: 'ok' | 'review' | 'missing', confidence, why }.
// Nothing is guessed: 'missing' cells have value null, and 'review' cells need confirming.
import { TYPES } from '../kingshot-sim/db.js';
import { STAT_KEYS, statRowOrder } from './ocr-order.js';
import { BADGE_REFS } from './badge-refs.js';
import { HERO_REFS } from './hero-refs.js';
import { matchHero } from './hero-match.js';
import { inkMap, resize, toPGM } from './ocr-image.js';
import { crossCheckDigits, readCell } from './ocr-cells.js';
import {
  classifyBadge, findGear, findPortraits, findStatGrid, findTiles, findTroopStrips, GEAR_SLOTS, hasBadge,
  heroLevelCell, looksLikeWidget, masteryCell, masteryInk, plusCell, portraitInner, readStars, statCells, troopCells,
} from './ocr-layout.js';

const MIN_YELLOW_TEXT = 9.5; // px. JPEG stores colour at half resolution, so this is stricter than for white text.
export const SIDES = ['left', 'right'];
const missing = (why) => ({ value: null, status: 'missing', confidence: 0, why });
const flag = (cell, why) => ({ ...cell, status: cell.value == null ? 'missing' : 'review', why: [cell.why, why].filter(Boolean).join(', ') });

// ---------------- row labels ----------------
const TYPE_WORDS = { inf: ['infantry'], cav: ['cavalry'], arc: ['archer', 'archers'] };
const STAT_WORDS = { atk: ['attack'], def: ['defense', 'defence'], let: ['lethality'], hp: ['health'] };
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}
// Closest word, only if it's close (at most 2 wrong letters) and clearly better than the rest.
function closest(token, words) {
  const r = Object.entries(words).map(([k, list]) => [k, Math.min(...list.map(w => editDistance(token, w)))]).sort((a, b) => a[1] - b[1]);
  return r[0][1] <= 2 && r[1][1] - r[0][1] >= 2 ? r[0][0] : null;
}
export function parseLabel(text) {
  const tokens = String(text ?? '').toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(w => w.length >= 4);
  let type = null, stat = null;
  for (const t of tokens) {
    if (!type && (type = closest(t, TYPE_WORDS))) continue;
    if (!stat) stat = closest(t, STAT_WORDS);
  }
  return type && stat ? { type, stat } : null;
}

// Assigns rows by their LABEL. The game's row order is only a cross-check: if a label doesn't fit
// the offset most rows agree on, the row is flagged. An unreadable label is never filled in from
// its position here (see readByOrder for tables where almost none can be read). rows = [{k, label: {type, stat} | null}] in grid order.
export function assignStatRows(rows) {
  const order = statRowOrder(TYPES);
  const idx = r => order.findIndex(o => o.type === r.label.type && o.stat === r.label.stat);
  const labelled = rows.filter(r => r.label), votes = {}, count = {};
  for (const r of labelled) {
    const off = r.k - idx(r), key = `${r.label.type}.${r.label.stat}`;
    votes[off] = (votes[off] || 0) + 1;
    count[key] = (count[key] || 0) + 1;
  }
  const ranked = Object.entries(votes).sort((a, b) => b[1] - a[1]);
  const off = ranked.length && (ranked.length === 1 || ranked[0][1] > ranked[1][1]) ? +ranked[0][0] : null;
  return rows.map(r => {
    if (!r.label) return { ...r, conflict: '', expected: off == null ? null : order[r.k - off] || null };
    let conflict = '';
    if (count[`${r.label.type}.${r.label.stat}`] > 1) conflict = 'this label was read on more than one row';
    else if (off == null && labelled.length > 1) conflict = 'the row order is unclear';
    else if (off != null && r.k - off !== idx(r)) conflict = 'the label and the row position disagree';
    return { ...r, conflict };
  });
}

// Reads a table's values without knowing which stat each row is. The grid also has guessed rows
// above and below the table, so this only uses the rows that were seen, plus neighbours where both
// values can be read (their text may not be green or red). rows = [{k, seen, cells, label}]
// -> { rows: [{left, right, label}] } from top to bottom, or null if it isn't clearly a stat table.
export async function readByOrder(rows, read, size = statRowOrder(TYPES).length) {
  let first = rows.findIndex(r => r.seen), last = rows.findLastIndex(r => r.seen);
  if (first < 0 || last - first + 1 > size) return null;
  const done = new Map();
  const get = async i => {
    if (!done.has(i)) done.set(i, { left: await read(rows[i].cells.left), right: await read(rows[i].cells.right), label: rows[i].label });
    return done.get(i);
  };
  const extra = async i => {
    if (last - first + 1 >= size || !rows[i]) return false;
    const r = await get(i);
    return r.left.value != null && r.right.value != null;
  };
  for (let i = first; i <= last; i++) await get(i);
  while (await extra(first - 1)) first--;
  while (await extra(last + 1)) last++;
  if (rows[last].k - rows[first].k !== last - first) return null; // a row is missing in between
  const list = rows.slice(first, last + 1).map((_, i) => done.get(first + i));
  const values = list.flatMap(r => [r.left, r.right]).filter(c => c.value != null).length;
  return list.length >= 4 && values >= list.length ? { rows: list } : null;
}

// ---------------- sections ----------------
// -> false, true (read by label) or { rows } (read by order)
async function readStats(img, ocr, sides, warnings, step) {
  const grid = findStatGrid(img);
  if (!grid) return false;
  const rows = [];
  for (const row of grid.rows) {
    const cells = statCells(img, grid, row);
    if (!cells.label) continue;
    const up = resize(cells.label, cells.label.width * 36 / grid.textH, cells.label.height * 36 / grid.textH);
    const m = inkMap(up);
    const text = m.contrast < 30 ? '' : (await ocr(toPGM(m), { psm: '7', chars: '' })).text;
    rows.push({ ...row, cells, label: parseLabel(text) });
    step(1);
  }
  const done = assignStatRows(rows);
  // Almost no readable labels: probably another language. A few can be read by chance, because
  // some words are nearly the same as in English.
  if (done.filter(r => r.label).length * 4 <= rows.filter(r => r.seen).length) {
    const order = await readByOrder(rows, async cell => {
      step(1);
      return readCell(ocr, cell, { kind: 'pct', textH: grid.textH, world: true });
    });
    if (order) return order;
  }
  if (!done.some(r => r.label)) return false;
  for (const r of done) {
    if (!r.label) {
      if (r.seen) warnings.push(`A stat row was found, but its label couldn't be read, so its values were left out${r.expected ? ' (check for a blank stat)' : ''}.`);
      continue;
    }
    const { type, stat } = r.label;
    for (const side of SIDES) {
      let cell = await readCell(ocr, r.cells[side], { kind: 'pct', textH: grid.textH });
      if (r.conflict) cell = flag(cell, r.conflict);
      const old = sides[side].stats[type][stat];
      // Two rows with the same label: keep both out unless they agree. Either way it's flagged.
      sides[side].stats[type][stat] = old && old.value !== cell.value ? { ...missing(`${r.conflict}, with different values`) } : cell;
      step(1);
    }
  }
  return true;
}

async function readTroops(img, ocr, sides, warnings, tiles, step, world) {
  for (const strip of findTroopStrips(img, tiles)) {
    const got = [];
    for (let s = 0; s < 2; s++) {
      if (!strip.sides[s]) continue;
      const list = [];
      for (const t of strip.sides[s]) { list.push(await readCell(ocr, troopCells(img, t).count, { world, kind: 'count', textH: 0.175 * t.size })); step(1); }
      got.push({ s, list });
    }
    // Governor gear also sits in rows of six, so the numbers underneath decide. Most must be readable.
    const all = got.flatMap(g => g.list), read = all.filter(c => c.value != null).length;
    if (!all.length || read < Math.ceil(all.length / 2)) continue;
    for (const { s, list } of got) {
      if (strip.sides[s].some((t, i) => t.inferred && list[i].value == null)) {
        warnings.push(`The ${SIDES[s]} side doesn't clearly show three troop types, so its troops were left out (the type order would be a guess).`);
        continue;
      }
      const side = sides[SIDES[s]];
      for (let i = 0; i < 3; i++) {
        const type = TYPES[i], t = strip.sides[s][i], c = troopCells(img, t);
        side.troops[type] = list[i];
        side.level[type] = await readCell(ocr, c.level, { world, kind: 'level', textH: 0.125 * t.size, colour: 'white', alt: 'core' });
        side.tg[type] = await readBadge(ocr, img, t, c.badge);
        step(2);
      }
    }
    for (let s = 0; s < 2; s++) if (!strip.sides[s]) warnings.push(`The ${SIDES[s]} side doesn't show three troop types, so its troops were left out (the type order would be a guess).`);
    return true;
  }
  return false;
}

// state: 'badge' (number read) | 'absent' (confidently no badge) | 'unread' (a badge is there, but
// its number is unclear) | 'unknown' (the corner isn't visible). Only 'absent' means "no TG".
async function readBadge(ocr, img, t, region) {
  const has = hasBadge(img, t);
  if (has == null) return { ...missing('the badge corner is cut off or unclear'), state: 'unknown' };
  if (!has) return { value: null, status: 'ok', confidence: 100, why: '', state: 'absent' };
  const cell = await readCell(ocr, region, { kind: 'digit', textH: 0.125 * t.size, colour: 'core', alt: 'white', psm: '10' });
  if (cell.value == null || cell.value < 1 || cell.value > 8) return { ...missing('a TrueGold badge is there, but its number couldn’t be read'), state: 'unread' };
  return { ...cell, state: cell.status === 'ok' ? 'badge' : 'unread' };
}

// Hero levels are white, or yellow when the level comes from the Drill Camp. Yellow is only tried
// when the white read isn't clear and there's enough yellow in the cell. It has to pass the same
// checks, and two different values are always flagged.
export function pickLevel(white, yellow, textH) {
  if (white.status === 'ok' || yellow?.value == null) return white;
  if (white.value != null && white.value !== yellow.value) return flag(yellow.status === 'ok' ? yellow : white, 'the white and yellow reads disagree');
  return textH < MIN_YELLOW_TEXT ? flag(yellow, 'the text is too small to read safely') : yellow;
}
async function readHeroLevel(ocr, cell, textH) {
  const white = await readCell(ocr, cell, { kind: 'lv', textH, colour: 'white', alt: 'core' });
  if (white.status === 'ok' || !cell || masteryInk(cell) < 0.05) return white;
  return pickLevel(white, await readCell(ocr, cell, { kind: 'lv', textH, colour: 'yellow' }), textH);
}

async function readHeroes(img, ocr, sides, warnings, tiles, heroes, step) {
  const portraits = findPortraits(img);
  if (!portraits.length) return false;
  let any = false;
  for (const p of portraits) {
    const badge = classifyBadge(img, p, BADGE_REFS);
    const gearBox = findGear(img, p, tiles);
    const side = gearBox.side || (p.x + p.size / 2 < img.width / 2 ? 'left' : 'right');
    if (!badge.cls) { warnings.push(`A hero on the ${side} side was left out because its class badge couldn't be recognized.`); continue; }
    const inner = portraitInner(img, p);
    const level = await readHeroLevel(ocr, heroLevelCell(img, p), 0.145 * p.size);
    const st = readStars(img, p);
    const widgetSure = gearBox.slots.widget ? looksLikeWidget(img, gearBox.slots.widget) : false;
    const gear = {};
    let widget = missing('widget not found (no widget, or not visible)');
    for (const slot of GEAR_SLOTS.flat()) {
      const t = gearBox.slots[slot];
      if (!t) { if (slot !== 'widget') gear[slot] = { plus: missing('gear not found'), mastery: missing('gear not found') }; continue; }
      let plus = await readCell(ocr, plusCell(img, t), { kind: 'plus', textH: 0.175 * t.size, colour: 'core', alt: 'white', anchor: 'right' });
      if (!widgetSure) plus = flag(plus, 'the widget icon wasn’t recognized, so the slots may have shifted');
      if (slot === 'widget') {
        widget = plus.value != null && plus.value > 10 ? missing('a widget can’t be above +10') : plus;
        step(1);
        continue;
      }
      const cell = masteryCell(img, t), yellow = masteryInk(cell);
      // No yellow text at all means there is no mastery label. Some yellow that can't be read is flagged.
      // On a small image the yellow can be lost to compression, so "no label" isn't certain there.
      const mastery = yellow < 0.012 && 0.175 * t.size < MIN_YELLOW_TEXT ? missing('too small to tell whether there is a mastery label')
        : yellow < 0.012 ? { value: null, status: 'ok', confidence: 100, why: 'no mastery label', state: 'none' }
        : await readCell(ocr, cell, { kind: 'lv', textH: 0.175 * t.size, colour: 'yellow', anchor: 'right' });
      gear[slot] = { plus, mastery };
      step(2);
    }
    const id = matchHero(inner, HERO_REFS, { cls: badge.cls, heroes });
    const hero = {
      cls: badge.cls, badge, level,
      hero: { value: id.hero, status: id.hero ? 'ok' : 'missing', confidence: Math.round((id.candidates[0]?.score || 0) * 100), why: id.hero ? '' : `Unknown: pick a hero (${id.reason})`, candidates: id.candidates, margin: id.margin },
      stars: { value: st.stars, status: st.status, confidence: st.status === 'ok' ? 100 : 40, why: st.why, sub: st.sub },
      widget, gear,
    };
    if (sides[side].heroes[badge.cls]) {
      warnings.push(`Two ${side} heroes have the same class badge (${badge.cls}), so both were left out.`);
      sides[side].heroes[badge.cls] = { conflict: true };
    } else sides[side].heroes[badge.cls] = hero;
    any = true;
  }
  for (const s of SIDES) for (const t of TYPES) if (sides[s].heroes[t]?.conflict) delete sides[s].heroes[t];
  return any;
}

const emptySide = () => ({
  stats: Object.fromEntries(TYPES.map(t => [t, {}])), troops: {}, level: {}, tg: {}, heroes: {},
});

// Governor gear on a hero page looks like a row of troops, and the gems under it can read as small
// numbers. On a hero page without a stats table, a troop row only counts with a clear level
// (always like "8.4"), or three clear counts on one side.
export function dropFalseTroops(found, sides, warnings) {
  if (!found.troops || !found.heroes || found.stats) return false;
  const clear = c => c?.status === 'ok' && c.value != null;
  const real = SIDES.some(s => TYPES.some(t => clear(sides[s].level[t])) || TYPES.every(t => clear(sides[s].troops[t])));
  if (real) return false;
  found.troops = false;
  for (const s of SIDES) Object.assign(sides[s], { troops: {}, level: {}, tg: {} });
  for (let i = warnings.length - 1; i >= 0; i--) if (/three troop types/.test(warnings[i])) warnings.splice(i, 1);
  return true;
}

// ocr(bytes, {psm, chars}) -> {text, confidence}
// -> { found: {stats, troops, heroes}, sides: {left, right}, warnings: [], order }
// order = null, or { rows } when the stat names couldn't be read. Those stats aren't in `sides`:
// the review fills them in, or asks first if rows are cut off (see ocr-order.js).
export async function readReport(img, ocr, { heroes = {}, onProgress } = {}) {
  const sides = { left: emptySide(), right: emptySide() }, warnings = [];
  let n = 0;
  const step = (k) => { n += k; onProgress?.(Math.min(0.98, 1 - Math.exp(-n / 40))); };
  const tiles = findTiles(img);
  const stats = await readStats(img, ocr, sides, warnings, step), order = stats?.rows ? stats : null;
  const found = {
    stats: !!stats,
    troops: await readTroops(img, ocr, sides, warnings, tiles, step, !!order),
    heroes: await readHeroes(img, ocr, sides, warnings, tiles, heroes, step),
  };
  // Digit check, one font style at a time.
  const all = SIDES.map(s => sides[s]);
  crossCheckDigits(all.flatMap(s => TYPES.flatMap(t => STAT_KEYS.map(k => s.stats[t][k]).filter(Boolean))));
  if (order) crossCheckDigits(order.rows.flatMap(r => [r.left, r.right]));
  crossCheckDigits(all.flatMap(s => TYPES.map(t => s.troops[t]).filter(Boolean)));
  crossCheckDigits(all.flatMap(s => TYPES.map(t => s.level[t]).filter(Boolean)));
  const heroList = all.flatMap(s => Object.values(s.heroes));
  crossCheckDigits(heroList.map(h => h.level));
  crossCheckDigits(heroList.flatMap(h => [h.widget, ...Object.values(h.gear).map(g => g.plus)]));
  crossCheckDigits(heroList.flatMap(h => Object.values(h.gear).map(g => g.mastery)));
  dropFalseTroops(found, sides, warnings);
  onProgress?.(1);
  return { found, sides, warnings, order };
}
