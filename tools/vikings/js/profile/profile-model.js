// PlayerProfile data rules (see docs/CONTRACTS.md). Pure functions, no DOM: runs in the browser
// and in Node tests. profile-ui.js re-exports the public ones.
//
// Also turns a screenshot report (lib/kingshot-ocr readReport() result) into profile values plus
// "flags": cells that were read with low confidence or need the player's attention.
import { TYPES, TYPE_NAMES, STAT_KEYS, STAT_NAMES } from '../../../../lib/kingshot-sim/db.js';
import { HERO_DB, WIDGETS, MAX_WIDGET } from '../../../../lib/kingshot-sim/heroes-data.js';
import { assumedSkillLevels } from '../../../../lib/kingshot-ocr/skill-rule.js';
import { autoTop, statsByOrder } from '../../../../lib/kingshot-ocr/ocr-order.js';

export { TYPES, TYPE_NAMES, STAT_KEYS, STAT_NAMES };
export const STAT_MIN = 0;
export const STAT_MAX = 2000;
export const MAX_STARS = 5;
export const MAX_SKILL = 5;
export const SIDES = ['left', 'right'];

const finite = v => typeof v === 'number' && Number.isFinite(v);
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const zeroStats = () => Object.fromEntries(STAT_KEYS.map(k => [k, 0]));

/** Heroes of one troop class, legendary first, then epic, then rare (then by name). */
const RARITY_ORDER = { legendary: 0, epic: 1, rare: 2 };
export function heroesOfClass(cls, heroes = HERO_DB) {
  return Object.entries(heroes)
    .filter(([, h]) => h.cls === cls)
    .sort(([a, x], [b, y]) => (RARITY_ORDER[x.rarity] ?? 9) - (RARITY_ORDER[y.rarity] ?? 9) || a.localeCompare(b))
    .map(([name, h]) => ({ name, rarity: h.rarity, skills: Math.min(3, h.skills?.length || 0), widget: Object.hasOwn(WIDGETS, name) }));
}
/** Number of Expedition skills the sim counts for this hero (legendary 3, others 2; 0 if unknown). */
export const skillCount = (name, heroes = HERO_DB) => (name && heroes[name] ? Math.min(3, heroes[name].skills?.length || 0) : 0);
/** Only legendary heroes with an exclusive widget use a widget level in the sim. */
export const hasWidget = name => !!name && Object.hasOwn(WIDGETS, name);

export function emptyProfile() {
  return {
    stats: Object.fromEntries(TYPES.map(t => [t, zeroStats()])),
    heroes: Object.fromEntries(TYPES.map(t => [t, null])),
    source: 'manual',
    updatedAt: 0,
  };
}

/** A hero slot with defaults: skills at 5 (the contract's default), widget 0 for widget heroes. */
export function newHeroSlot(name) {
  const slot = { hero: name, lv: [5, 5, 5] };
  if (hasWidget(name)) slot.widget = 0;
  return slot;
}

/** Deep copy with every field present (missing stats -> 0, missing heroes -> null). Drops unknown keys. */
export function normalizeProfile(p) {
  const out = emptyProfile();
  if (!p || typeof p !== 'object') return out;
  for (const t of TYPES) for (const k of STAT_KEYS) {
    const v = p.stats?.[t]?.[k];
    if (finite(+v) && v !== '' && v != null) out.stats[t][k] = +v;
  }
  for (const t of TYPES) {
    const h = p.heroes?.[t];
    if (!h || !h.hero) continue;
    const slot = { hero: String(h.hero), lv: [0, 1, 2].map(i => (Array.isArray(h.lv) && h.lv[i] != null ? +h.lv[i] : 5)) };
    if (h.widget != null && h.widget !== '') slot.widget = +h.widget;
    if (h.stars != null && h.stars !== '') slot.stars = +h.stars;
    out.heroes[t] = slot;
  }
  if (p.heroGear && typeof p.heroGear === 'object') {
    out.heroGear = Object.fromEntries(TYPES.map(t => [t, Object.fromEntries(STAT_KEYS.map(k => [k, finite(+p.heroGear?.[t]?.[k]) ? +p.heroGear[t][k] : 0]))]));
  }
  out.source = p.source === 'ocr' ? 'ocr' : 'manual';
  out.updatedAt = finite(p.updatedAt) ? p.updatedAt : 0;
  return out;
}

/** True when nothing was entered: all stats 0 and no heroes. */
export function isEmptyProfile(p) {
  if (!p) return true;
  return TYPES.every(t => STAT_KEYS.every(k => !(+p.stats?.[t]?.[k])) && !p.heroes?.[t]?.hero);
}

/**
 * -> { ok, errors: [string] }. Errors are human-readable and name the field.
 * Bounds: stats 0..2000 %, heroes known to the sim and of the slot's class (or null),
 * skill levels 1..5, stars 0..5, widget 0..10 (widget heroes only).
 */
export function validateProfile(p, heroes = HERO_DB) {
  const errors = [];
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { ok: false, errors: ['Profile is missing.'] };
  if (!p.stats || typeof p.stats !== 'object') errors.push('Stats are missing.');
  else {
    for (const t of TYPES) for (const k of STAT_KEYS) {
      const v = p.stats[t]?.[k], label = `${TYPE_NAMES[t]} ${STAT_NAMES[k]}`;
      if (!finite(v)) errors.push(`${label} must be a number.`);
      else if (v < STAT_MIN || v > STAT_MAX) errors.push(`${label} must be between ${STAT_MIN} and ${STAT_MAX} %.`);
    }
  }
  if (!p.heroes || typeof p.heroes !== 'object') errors.push('Heroes are missing.');
  else {
    for (const t of TYPES) {
      const h = p.heroes[t], label = `${TYPE_NAMES[t]} hero`;
      if (h == null) continue;
      if (typeof h !== 'object' || typeof h.hero !== 'string' || !h.hero) { errors.push(`${label}: choose a hero or none.`); continue; }
      const known = Object.hasOwn(heroes, h.hero) ? heroes[h.hero] : null;
      if (!known) { errors.push(`${label}: "${h.hero}" is not a known hero.`); continue; }
      if (known.cls !== t) errors.push(`${label}: ${h.hero} is not a ${TYPE_NAMES[t].toLowerCase()} hero.`);
      if (!Array.isArray(h.lv) || h.lv.length < 1 || h.lv.length > 3) errors.push(`${label}: skill levels are missing.`);
      else h.lv.forEach((l, i) => { if (!isInt(l, 1, MAX_SKILL)) errors.push(`${label}: skill ${i + 1} level must be 1 to ${MAX_SKILL}.`); });
      if (h.stars != null && !isInt(h.stars, 0, MAX_STARS)) errors.push(`${label}: stars must be 0 to ${MAX_STARS}.`);
      if (h.widget != null) {
        if (!isInt(h.widget, 0, MAX_WIDGET)) errors.push(`${label}: widget level must be 0 to ${MAX_WIDGET}.`);
        else if (h.widget > 0 && !hasWidget(h.hero)) errors.push(`${label}: ${h.hero} has no widget.`);
      }
    }
  }
  if (p.heroGear != null) {
    if (typeof p.heroGear !== 'object') errors.push('Hero gear must be an object.');
    else for (const t of TYPES) for (const k of STAT_KEYS) {
      const v = p.heroGear[t]?.[k];
      if (v != null && (!finite(v) || v < STAT_MIN || v > STAT_MAX)) errors.push(`${TYPE_NAMES[t]} gear ${STAT_NAMES[k]} must be between ${STAT_MIN} and ${STAT_MAX} %.`);
    }
  }
  if (p.source != null && p.source !== 'ocr' && p.source !== 'manual') errors.push('Source must be "ocr" or "manual".');
  if (p.updatedAt != null && !finite(p.updatedAt)) errors.push('updatedAt must be a timestamp.');
  return { ok: errors.length === 0, errors };
}

/** Short one-line text, e.g. "Stats ✓ · Helga / Jabel / Marlin" (infantry / cavalry / archer). */
export function profileSummary(profile) {
  if (!profile || isEmptyProfile(profile)) return 'No stats or heroes yet';
  const hasStats = TYPES.some(t => STAT_KEYS.some(k => +profile.stats?.[t]?.[k] > 0));
  const names = TYPES.map(t => profile.heroes?.[t]?.hero || '—');
  const parts = [hasStats ? 'Stats ✓' : 'No stats'];
  parts.push(names.every(n => n === '—') ? 'No heroes' : names.join(' / '));
  return parts.join(' · ');
}

// ---------------- screenshot report -> profile ----------------

/** Which sides of a report have anything we use (stats or heroes). */
export function sidesWithData(report) {
  if (!report?.sides) return [];
  return SIDES.filter(s => {
    const S = report.sides[s];
    if (!S) return false;
    const stats = TYPES.some(t => STAT_KEYS.some(k => S.stats?.[t]?.[k]?.value != null));
    const order = report.order?.rows?.some(r => r[s]?.value != null);
    const heroes = TYPES.some(t => S.heroes?.[t]);
    return stats || order || heroes;
  });
}

/**
 * Applies one side of a readReport() result onto a profile.
 * Troop counts, troop levels, TrueGold badges, hero level and gear +N are ignored on purpose
 * (counts aren't the player's total; gear and hero stats are already inside the report's stat totals).
 * -> { profile, flags: {path: why}, notes: [string], used: {stats: n, heroes: n} }
 * flags paths: 'stats.inf.atk', 'heroes.inf.hero', 'heroes.inf.stars', 'heroes.inf.widget', 'heroes.inf.lv'
 */
export function applyReportSide(profile, report, side, { heroes = HERO_DB, flags = {} } = {}) {
  const p = normalizeProfile(profile), f = { ...flags }, notes = [];
  const used = { stats: 0, heroes: 0 };
  const S = report?.sides?.[side];
  if (!S) return { profile: p, flags: f, notes, used };

  let stats = S.stats;
  if (report.order) {
    // Stat names couldn't be read (another game language): fill by row order only if the whole table is there.
    const top = autoTop(report.order, TYPES);
    if (top === '') {
      notes.push('The stat names couldn’t be read and some rows are cut off, so the stats were left out. Type them in, or try a screenshot showing the whole Stat Bonuses table.');
      stats = null;
    } else {
      stats = statsByOrder(report.order, side, top, TYPES);
      notes.push('The stat names couldn’t be read, so the 12 stats were filled in by row order. Compare them with your screenshot.');
      for (const t of TYPES) for (const k of STAT_KEYS) if (stats[t]?.[k]?.value != null) stats[t][k] = { ...stats[t][k], status: 'review', why: stats[t][k].why || 'filled in by row order' };
    }
  }
  if (stats && report.found?.stats !== false) {
    for (const t of TYPES) for (const k of STAT_KEYS) {
      const c = stats[t]?.[k], path = `stats.${t}.${k}`;
      if (!c) continue;
      if (c.value == null) { f[path] = c.why || 'not read from the screenshot'; continue; }
      const v = Math.max(STAT_MIN, Math.min(STAT_MAX, +c.value));
      p.stats[t][k] = v; used.stats++;
      if (c.status !== 'ok' || v !== +c.value) f[path] = c.why || 'check this value'; else delete f[path];
    }
  }

  for (const t of TYPES) {
    const h = S.heroes?.[t];
    if (!h) continue;
    const name = h.hero?.value;
    const base = `heroes.${t}`;
    if (!name || !Object.hasOwn(heroes, name) || heroes[name].cls !== t) {
      const cands = (h.hero?.candidates || []).map(c => c.name).filter(n => heroes[n]?.cls === t).slice(0, 3);
      f[`${base}.hero`] = `The ${TYPE_NAMES[t].toLowerCase()} hero couldn’t be recognized${cands.length ? ` (maybe ${cands.join(', ')})` : ''}. Pick it below.`;
      continue;
    }
    used.heroes++;
    const old = p.heroes[t];
    const slot = old?.hero === name ? { ...old, lv: [...old.lv] } : newHeroSlot(name);
    delete f[`${base}.hero`];
    if (h.stars?.value != null && isInt(h.stars.value, 0, MAX_STARS)) {
      slot.stars = h.stars.value;
      if (h.stars.status !== 'ok') f[`${base}.stars`] = h.stars.why || 'check the stars'; else delete f[`${base}.stars`];
    } else f[`${base}.stars`] = 'stars not read';
    if (hasWidget(name)) {
      const w = h.widget?.value;
      if (w != null && isInt(w, 0, MAX_WIDGET)) {
        slot.widget = w;
        if (h.widget.status !== 'ok') f[`${base}.widget`] = h.widget.why || 'check the widget level'; else delete f[`${base}.widget`];
      } else f[`${base}.widget`] = 'widget level not read (0 if you have no widget)';
    } else delete slot.widget;
    // Skill levels are never on a screenshot. 4★+ allows level 5 (community guides): assume it, but say so.
    const rule = assumedSkillLevels({ stars: slot.stars, rarity: heroes[name].rarity });
    if (rule.assumed) {
      slot.lv = slot.lv.map((l, i) => rule.levels[i] ?? l);
      f[`${base}.lv`] = 'assumed from stars, not read: lower them if your skills aren’t maxed';
    } else f[`${base}.lv`] = 'skill levels aren’t on the screenshot: set them';
    p.heroes[t] = slot;
  }

  if (used.stats || used.heroes) { p.source = 'ocr'; }
  return { profile: p, flags: f, notes, used };
}
