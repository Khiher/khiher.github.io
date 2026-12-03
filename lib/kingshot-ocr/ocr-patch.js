// Vendored from FairretCantCode.github.io (ui-simplify @ a0e30fc), js/ocr-patch.js. Only import paths changed
// (db.js now comes from ../kingshot-sim/). Do not edit by hand; re-copy from upstream instead.
// Screenshot report -> editable draft -> patch -> side. Pure functions (no DOM).
//
// Patch (only confirmed values; every key is optional):
//   { stats:  { inf: {atk, def, let, hp}, cav, arc },     percentages
//     troops: { inf, cav, arc },                          counts
//     level:  { inf: 8.4, ... },                          displayed (average) level, NOT a tier id
//     tg:     { inf: 2 | null, ... },                     null = confidently no badge. A missing key = unknown
//     heroes: { inf: { hero, stars, level, widget, skills: [l1, l2, l3], skillsAssumed, gear }, ... } }
import { TYPES, TYPE_NAMES } from '../kingshot-sim/db.js';
import { heroesInDisplayOrder, STAT_KEYS, STAT_NAMES } from './ocr-order.js';
import { assumedSkillLevels } from './skill-rule.js';

export const PARTS = ['stats', 'troops', 'level', 'heroes'];
const field = (cell) => ({
  value: cell?.value ?? null, status: cell?.status || 'missing', why: cell?.why || '', confidence: cell?.confidence ?? 0, confirmed: false,
});
// A value may be used if it was read cleanly, or if the user confirmed or typed it.
export const usable = (f) => !!f && f.value != null && f.value !== '' && (f.status === 'ok' || f.confirmed);

// One detected side -> the draft shown in the review. Draft fields are edited in place.
export function makeDraft(side) {
  const d = { stats: {}, troops: {}, level: {}, tg: {}, heroes: {} };
  for (const t of TYPES) {
    d.stats[t] = Object.fromEntries(STAT_KEYS.map(k => [k, field(side.stats?.[t]?.[k])]));
    d.troops[t] = field(side.troops?.[t]);
    d.level[t] = field(side.level?.[t]);
    // TrueGold: 'none' = confidently no badge, 1-8 = badge number, null = unknown (never "none").
    const tg = side.tg?.[t], f = field(tg);
    if (tg?.state === 'absent') { f.value = 'none'; f.status = 'ok'; } else if (tg?.state !== 'badge') f.status = f.value == null ? 'missing' : 'review';
    d.tg[t] = { ...f, state: tg?.state || 'unknown' };
    const h = side.heroes?.[t];
    if (h) {
      d.heroes[t] = {
        hero: field(h.hero), candidates: h.hero?.candidates || [], stars: field(h.stars), sub: h.stars?.sub ?? null,
        level: field(h.level), widget: field(h.widget),
        skills: [null, null, null], // what the user typed; null = use the assumed level
        gear: h.gear || {},
      };
    }
  }
  return d;
}

// Puts one side's stats in its draft (see statsByOrder), replacing any that were there.
export function setDraftStats(d, stats) {
  for (const t of TYPES) d.stats[t] = Object.fromEntries(STAT_KEYS.map(k => [k, field(stats?.[t]?.[k])]));
}

// Skill levels for a hero draft: what the user typed, or the sourced assumption. Both the hero
// and the stars must be usable before anything is assumed.
export function heroSkills(h, heroes) {
  const known = usable(h.hero) && Object.hasOwn(heroes, h.hero.value) ? heroes[h.hero.value] : null;
  const rule = assumedSkillLevels({ stars: usable(h.stars) ? h.stars.value : null, rarity: known?.rarity });
  const levels = [0, 1, 2].map(i => h.skills[i] ?? rule.levels[i]);
  return { levels, assumed: [0, 1, 2].map(i => h.skills[i] == null && rule.levels[i] != null), rule };
}

// Which parts of a draft have something to apply.
export function availableParts(d) {
  return {
    stats: TYPES.some(t => STAT_KEYS.some(k => usable(d.stats[t][k]))),
    troops: TYPES.some(t => usable(d.troops[t])),
    level: TYPES.some(t => usable(d.level[t])),
    heroes: TYPES.some(t => d.heroes[t] && usable(d.heroes[t].hero)),
  };
}

// parts = {stats, troops, level, heroes} booleans
export function buildPatch(draft, parts, heroes) {
  const patch = {};
  if (parts.stats) {
    for (const t of TYPES) for (const k of STAT_KEYS) if (usable(draft.stats[t][k])) ((patch.stats ||= {})[t] ||= {})[k] = draft.stats[t][k].value;
  }
  if (parts.troops) for (const t of TYPES) if (usable(draft.troops[t])) (patch.troops ||= {})[t] = draft.troops[t].value;
  if (parts.level) {
    for (const t of TYPES) {
      if (!usable(draft.level[t])) continue;
      (patch.level ||= {})[t] = draft.level[t].value;
      if (usable(draft.tg[t])) (patch.tg ||= {})[t] = draft.tg[t].value === 'none' ? null : draft.tg[t].value;
    }
  }
  if (parts.heroes) {
    for (const t of TYPES) {
      const h = draft.heroes[t];
      if (!h || !usable(h.hero)) continue;
      const s = heroSkills(h, heroes), out = { hero: h.hero.value, gear: h.gear };
      for (const k of ['stars', 'level', 'widget']) if (usable(h[k])) out[k] = h[k].value;
      if (s.levels.some(l => l != null)) { out.skills = s.levels; out.skillsAssumed = s.assumed.some(Boolean); }
      (patch.heroes ||= {})[t] = out;
    }
  }
  return patch;
}

// Cells that need attention, in the in-game order. -> [{label, why}]
export function issues(draft) {
  const out = [], check = (label, f) => { if (f && !usable(f)) out.push({ label, why: f.why || (f.value == null ? 'not found' : 'needs confirming') }); };
  const seen = (f) => f.value != null || f.why;
  for (const t of TYPES) for (const k of STAT_KEYS) if (seen(draft.stats[t][k])) check(`${TYPE_NAMES[t]} ${STAT_NAMES[k]}`, draft.stats[t][k]);
  for (const t of TYPES) if (seen(draft.troops[t])) check(`${TYPE_NAMES[t]} troop count`, draft.troops[t]);
  for (const t of TYPES) {
    if (seen(draft.level[t])) check(`${TYPE_NAMES[t]} troop level`, draft.level[t]);
    if (seen(draft.level[t]) || draft.tg[t].why) check(`${TYPE_NAMES[t]} TrueGold badge`, draft.tg[t]);
  }
  for (const { type, hero } of heroesInDisplayOrder(draft.heroes, TYPES)) {
    if (!hero) continue;
    for (const [k, label] of [['hero', 'hero'], ['level', 'hero level'], ['stars', 'stars'], ['widget', 'widget level']]) check(`${TYPE_NAMES[type]} ${label}`, hero[k]);
  }
  return out;
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

// Applies a patch to a side, in place. Missing or invalid values never overwrite anything, and
// side.role, side.widgetInReport and unknown fields are left alone.
// resolveLevel({level, tg}) -> {ok: true, id, ...} | {ok: false, reason} (from db.js after the merge).
// -> { applied: [text], skipped: [text] }
export function applyPatch(side, patch, { heroes = {}, resolveLevel = null } = {}) {
  const applied = [], skipped = [];
  let n = 0;
  for (const t of TYPES) for (const k of STAT_KEYS) {
    const v = patch.stats?.[t]?.[k];
    if (finite(v)) { (side.stats[t] ||= {})[k] = v; n++; }
  }
  if (n) {
    applied.push(`${n} stats`);
    // Report totals already include hero stats and gear, so they must not be added again.
    if (side.statMode !== 'report') { side.statMode = 'report'; applied.push('bonuses set to "battle-report totals"'); }
  }
  const counts = TYPES.filter(t => Number.isInteger(patch.troops?.[t]) && patch.troops[t] >= 0);
  for (const t of counts) (side.leaderTroops ||= {})[t] = patch.troops[t];
  if (counts.length) applied.push(`${counts.length} troop counts`);

  for (const t of TYPES) {
    const level = patch.level?.[t];
    if (!finite(level)) continue;
    if (!resolveLevel) { skipped.push(`${TYPE_NAMES[t]} level (not supported by this version yet)`); continue; }
    if (!Object.hasOwn(patch.tg || {}, t)) { skipped.push(`${TYPE_NAMES[t]} level: set the TrueGold badge first`); continue; }
    const r = resolveLevel({ level, tg: patch.tg[t] });
    if (!r?.ok) { skipped.push(`${TYPE_NAMES[t]} level: ${r?.reason || 'not supported'}`); continue; }
    (side.tiers ||= {})[t] = r.id;
    // An army-wide average would be overridden by per-player tiers, so clear them for this type.
    if (side.leaderTiers) delete side.leaderTiers[t];
    for (const j of side.joiners || []) if (j.tiers) delete j.tiers[t];
    applied.push(`${TYPE_NAMES[t]} level ${level}${r.note ? ` (${r.note})` : ''}`);
  }

  for (const t of TYPES) {
    const p = patch.heroes?.[t];
    if (!p) continue;
    if (!Object.hasOwn(heroes, p.hero) || heroes[p.hero].cls !== t) { skipped.push(`${TYPE_NAMES[t]} hero: not a known ${TYPE_NAMES[t].toLowerCase()} hero`); continue; }
    const old = (side.leaders ||= {})[t] || {}, changed = old.hero !== p.hero;
    const L = { ...old, hero: p.hero, lv: [...(old.lv || [5, 5, 5])] };
    let skills = 0;
    (p.skills || []).forEach((l, i) => { if (Number.isInteger(l) && l >= 0 && l <= 5) { L.lv[i] = l; skills++; } });
    const widget = Number.isInteger(p.widget) && p.widget >= 0 && p.widget <= 10;
    if (widget) L.widget = p.widget;
    side.leaders[t] = L;
    if (side.leaderPreset && side.leaderPreset !== 'none') { side.leaderPreset = 'none'; applied.push('leader preset turned off'); }
    applied.push(`${p.hero}${p.skillsAssumed ? ' (assumed skill levels)' : ''}${widget ? `, widget ${p.widget}` : ''}`);
    // Anything unknown is kept as it was. If the hero changed, those values belonged to another hero.
    if (changed && !skills) skipped.push(`${p.hero}'s skill levels are unknown, so they still show ${L.lv.join('/')}. Please check them`);
    if (changed && !widget && old.widget != null) skipped.push(`${p.hero}'s widget level is unknown, so it still shows ${old.widget}. Please check it`);
  }
  return { applied, skipped };
}
