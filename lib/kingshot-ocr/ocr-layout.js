// Vendored from FairretCantCode.github.io (ui-simplify @ a0e30fc), js/ocr-layout.js. Only import paths changed
// (db.js now comes from ../kingshot-sim/). Do not edit by hand; re-copy from upstream instead.
// Finds the report sections from their structure alone: no OCR, no fixed pixel positions.
// Everything is measured relative to the shapes it finds, so scrolling, scaling, cropping and
// padding don't matter. Pure functions on RGBA images.
import { components, crop, maskOf, median, resize } from './ocr-image.js';
import { TYPES } from '../kingshot-sim/db.js';

const chroma = (r, g, b) => Math.max(r, g, b) - Math.min(r, g, b);
const isGreen = (r, g, b) => g - Math.max(r, b) > 40;
const isRed = (r, g, b) => r - Math.max(g, b) > 95 && Math.abs(g - b) < 70;

// Joins same-line glyphs into text runs.
function textRuns(comps) {
  const seeds = [...comps].sort((a, b) => b.h - a.h), runs = [];
  for (const c of seeds) {
    let hit = null;
    for (const r of runs) {
      const H = r.H, gap = Math.max(r.x0 - c.x1, c.x0 - r.x1);
      if (gap < 0.8 * H && c.cy > r.y0 - 0.2 * H && c.cy < r.y1 + 0.2 * H && c.h <= 1.3 * H) { hit = r; break; }
    }
    if (hit) {
      hit.n++; hit.x0 = Math.min(hit.x0, c.x0); hit.x1 = Math.max(hit.x1, c.x1);
      if (c.h > 0.7 * hit.H) { hit.y0 = Math.min(hit.y0, c.y0); hit.y1 = Math.max(hit.y1, c.y1); }
    } else runs.push({ x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1, H: c.h, n: 1 });
  }
  // Runs that started from different glyphs of the same word are joined here.
  for (let changed = true; changed;) {
    changed = false;
    outer: for (let i = 0; i < runs.length; i++) for (let j = i + 1; j < runs.length; j++) {
      const a = runs[i], b = runs[j], H = Math.max(a.H, b.H);
      if (Math.max(a.x0 - b.x1, b.x0 - a.x1) < 0.8 * H && Math.abs((a.y0 + a.y1) - (b.y0 + b.y1)) < 0.8 * H) {
        runs[i] = { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y0: Math.min(a.y0, b.y0), y1: Math.max(a.y1, b.y1), H, n: a.n + b.n };
        runs.splice(j, 1); changed = true; break outer;
      }
    }
  }
  return runs;
}

// Finds the Stat Bonuses grid. -> { rows: [{y, seen}], pitch, textH, xL, xR } or null
// Rows are evenly spaced, so gaps where the coloured text was missed are filled in, and the grid is
// extended up and down: the label in each row decides whether it really is a stat row.
export function findStatGrid(img) {
  const maxH = img.width * 0.06;
  const runs = textRuns(components(maskOf(img, (r, g, b) => isGreen(r, g, b) || isRed(r, g, b)), img.width, img.height)
    .filter(c => c.h < maxH && c.w < maxH * 2 && c.area >= 2))
    .filter(r => r.n >= 3 && r.H >= 5 && (r.x1 - r.x0) / r.H > 2.8 && (r.x1 - r.x0) / r.H < 11)
    .map(r => ({ ...r, cx: (r.x0 + r.x1) / 2, cy: (r.y0 + r.y1) / 2 }));
  const pairs = [];
  for (const a of runs) for (const b of runs) {
    if (b.cx - a.cx < 8 * a.H || Math.abs(a.cy - b.cy) > 0.5 * a.H || a.H / b.H > 1.5 || b.H / a.H > 1.5) continue;
    pairs.push({ xL: a.cx, xR: b.cx, y: (a.cy + b.cy) / 2, H: (a.H + b.H) / 2 });
  }
  // Keep the largest set of pairs that share the same columns.
  let best = [];
  for (const p of pairs) {
    const same = pairs.filter(q => Math.abs(q.xL - p.xL) < 1.2 * p.H && Math.abs(q.xR - p.xR) < 1.2 * p.H);
    if (same.length > best.length) best = same;
  }
  best = best.sort((a, b) => a.y - b.y).filter((p, i, a) => !i || p.y - a[i - 1].y > p.H);
  if (best.length < 2) return null;
  const textH = median(best.map(p => p.H));
  const diffs = best.slice(1).map((p, i) => p.y - best[i].y);
  const base = Math.min(...diffs.filter(d => d > 1.8 * textH));
  if (!Number.isFinite(base) || base > 8 * textH) return null;
  const pitch = median(diffs.map(d => d / Math.max(1, Math.round(d / base))));
  const y0 = best[0].y, idx = best.map(p => Math.round((p.y - y0) / pitch));
  const off = median(best.map((p, i) => p.y - idx[i] * pitch));
  const rows = [];
  for (let k = -11; k <= idx[idx.length - 1] + 11; k++) {
    const y = off + k * pitch;
    if (y - textH < 0 || y + textH > img.height) continue;
    rows.push({ y, seen: idx.includes(k), k });
  }
  return { rows, pitch, textH, xL: median(best.map(p => p.xL)), xR: median(best.map(p => p.xR)) };
}
export function statCells(img, g, row) {
  const h = 0.62 * g.pitch, half = Math.min(1.45 * g.pitch, (g.xR - g.xL) * 0.24);
  const top = row.y - h / 2;
  return {
    left: crop(img, g.xL - half, top, 2 * half, h),
    right: crop(img, g.xR - half, top, 2 * half, h),
    label: crop(img, g.xL + half, top, g.xR - g.xL - 2 * half, h),
  };
}

// Keeps one box per place when the same shape is found at several thresholds (earlier ones win).
function unique(list) {
  const out = [];
  for (const c of list) if (!out.some(o => Math.abs(o.x0 - c.x0) < 0.2 * c.w && Math.abs(o.y0 - c.y0) < 0.2 * c.h && Math.abs(o.w / c.w - 1) < 0.35)) out.push(c);
  return out;
}

// Solid, roughly square coloured tiles (troop icons, gear). JPEG smears thin frames, so several
// saturation thresholds are tried. The shape rules throw out tiles that merged or broke apart.
export function findTiles(img) {
  const min = Math.max(12, img.width * 0.04);
  return unique([70, 55, 90, 110].flatMap(t => components(maskOf(img, (r, g, b) => chroma(r, g, b) > t && Math.max(r, g, b) > 140), img.width, img.height)
    .filter(c => c.w >= min && c.h >= min && c.w / c.h > 0.82 && c.w / c.h < 1.22 && c.w < img.width * 0.3)));
}

const SIDE_STEP = 3.5; // from a tile to the same type's tile on the other side, in tile pitches
// Rows of three or six equal tiles that could be the troop strip. Governor gear looks the same, so
// the caller must also find a troop count under each tile. Returns candidates from top to bottom:
// [{ pitch, size, sides: [[tile x3] | null, [tile x3] | null] }]. Badges stick out of a tile's top
// right corner, so tiles are anchored at their left and bottom edges.
export function findTroopStrips(img, tiles = findTiles(img)) {
  const out = [], used = new Set();
  for (const t of [...tiles].sort((a, b) => a.y1 - b.y1)) {
    if (used.has(t)) continue;
    const row = tiles.filter(u => Math.abs(u.y1 - t.y1) < 0.08 * t.w && Math.abs(u.w / t.w - 1) < 0.2).sort((a, b) => a.x0 - b.x0);
    row.forEach(u => used.add(u));
    const groups = [];
    for (let i = 0; i < row.length; i++) {
      const g = groups[groups.length - 1], gap = i ? row[i].x0 - row[i - 1].x0 : Infinity;
      if (g && gap < 1.3 * t.w && gap > 0.95 * t.w) g.push(row[i]); else groups.push([row[i]]);
    }
    const three = groups.filter(g => g.length === 3);
    if (!three.length || three.length > 2 || (three.length === 2 && groups.length > 2)) continue;
    const pitch = median(three.flatMap(g => [g[1].x0 - g[0].x0, g[2].x0 - g[1].x0]));
    const size = pitch * 0.885;
    const slots = (g) => g.map(c => ({ x: c.x0, y: c.y1 + 1 - size, size }));
    if (three.length === 2) { out.push({ pitch, size, sides: three.map(slots) }); continue; }
    // One side has a missing or broken tile. The two sides are always the same distance apart, so
    // look for that side's other tiles there. Missing ones are marked 'inferred', and the caller
    // only uses them if a troop count can be read underneath.
    const full = three[0], rest = row.filter(u => !full.includes(u));
    const other = (dir) => {
      const list = slots(full).map(s => {
        const x = s.x + dir * SIDE_STEP * pitch, t = rest.find(u => Math.abs(u.x0 - x) < 0.08 * pitch);
        return t ? { x: t.x0, y: t.y1 + 1 - size, size } : { ...s, x, inferred: true };
      });
      return list.some(s => !s.inferred) ? list : null;
    };
    const right = other(1), left = right ? null : other(-1);
    const isLeft = right ? true : left ? false : (full[0].x0 + full[2].x1) / 2 < img.width / 2;
    out.push({ pitch, size, sides: isLeft ? [slots(full), right] : [left, slots(full)] });
  }
  return out;
}
export function troopCells(img, t) {
  const s = t.size;
  return {
    count: crop(img, t.x - 0.06 * s, t.y + 1.0 * s, 1.12 * s, 0.3 * s),
    level: crop(img, t.x + 0.08 * s, t.y + 0.74 * s, 0.84 * s, 0.22 * s),
    badge: crop(img, t.x + 0.76 * s, t.y - 0.07 * s, 0.28 * s, 0.31 * s),
  };
}
// Is there a gold badge on the tile's top right corner? It reaches above the tile, where a tile
// without a badge shows plain background. -> true | false | null (off the screenshot, or unclear)
export function hasBadge(img, t) {
  const s = t.size, strip = crop(img, t.x + 0.8 * s, t.y - 0.055 * s, 0.18 * s, 0.035 * s);
  if (!strip || t.y - 0.055 * s < 0) return null;
  let n = 0;
  for (let i = 0; i < strip.data.length; i += 4) if (Math.max(strip.data[i], strip.data[i + 1], strip.data[i + 2]) < 175 || chroma(strip.data[i], strip.data[i + 1], strip.data[i + 2]) > 75) n++;
  const share = n / (strip.data.length / 4);
  return share > 0.35 ? true : share < 0.15 ? false : null; // in between: can't tell
}

// Hero portraits: square white frames with a class badge in the top left corner. The badge check
// rules out the players' own avatars, which have the same kind of frame.
export function findPortraits(img) {
  const min = Math.max(24, img.width * 0.07);
  return unique([238, 243, 232].flatMap(t => components(maskOf(img, (r, g, b) => Math.min(r, g, b) > t), img.width, img.height)
    .filter(c => c.w >= min && c.w < img.width * 0.35 && c.w / c.h > 0.92 && c.w / c.h < 1.09 && c.area / (c.w * c.h) < 0.4)))
    .map(c => ({ x: c.x0, y: c.y0, size: (c.w + c.h) / 2 }))
    .filter(p => badgeBlue(img, p) > 0.35)
    .sort((a, b) => a.y - b.y || a.x - b.x);
}
function badgeBlue(img, p) {
  const b = crop(img, p.x + 0.02 * p.size, p.y + 0.06 * p.size, 0.25 * p.size, 0.2 * p.size);
  if (!b) return 0;
  let n = 0;
  for (let i = 0; i < b.data.length; i += 4) if (b.data[i + 2] - b.data[i] > 30 && b.data[i + 2] > 80) n++;
  return n / (b.data.length / 4);
}
export const portraitInner = (img, p) => crop(img, p.x + 0.06 * p.size, p.y + 0.06 * p.size, 0.885 * p.size, 0.885 * p.size);
export const heroLevelCell = (img, p) => crop(img, p.x + 0.29 * p.size, p.y + 0.09 * p.size, 0.63 * p.size, 0.24 * p.size);

// Class badge: how white each cell of a 12x12 grid over the badge is, compared with the public
// class icons. -> { cls: type | null, score, margin }
export const BADGE_BOX = { x: 0.005, y: 0.01, w: 0.292, h: 0.32 };
export function badgeGrid(box) {
  const s = resize(box, 12, 12);
  return Array.from({ length: 144 }, (_, i) => Math.min(s.data[i * 4], s.data[i * 4 + 1], s.data[i * 4 + 2]));
}
const ncc = (a, b, use) => {
  const n = use.length, ma = use.reduce((s, i) => s + a[i], 0) / n, mb = use.reduce((s, i) => s + b[i], 0) / n;
  let ab = 0, aa = 0, bb = 0;
  for (const i of use) { const x = a[i] - ma, y = b[i] - mb; ab += x * y; aa += x * x; bb += y * y; }
  return aa && bb ? ab / Math.sqrt(aa * bb) : -1;
};
// Only the middle of the badge is compared: the corners show the portrait behind it.
const CORE = Array.from({ length: 144 }, (_, i) => i).filter(i => { const x = i % 12, y = Math.floor(i / 12); return x >= 2 && x <= 9 && y >= 2 && y <= 9; });
export function classifyBadge(img, p, refs) {
  const score = Object.fromEntries(TYPES.map(t => [t, -1]));
  for (const dx of [-0.02, 0, 0.02]) for (const dy of [-0.02, 0, 0.02]) for (const k of [0.94, 1, 1.06]) {
    const w = BADGE_BOX.w * k, h = BADGE_BOX.h * k;
    const box = crop(img, p.x + (BADGE_BOX.x + dx) * p.size, p.y + (BADGE_BOX.y + dy) * p.size, w * p.size, h * p.size);
    if (!box) continue;
    const g = badgeGrid(box);
    for (const t of TYPES) score[t] = Math.max(score[t], ncc(g, [...refs[t]].map(c => parseInt(c, 16) * 17), CORE));
  }
  const r = TYPES.map(t => [t, score[t]]).sort((a, b) => b[1] - a[1]);
  const margin = r[0][1] - r[1][1];
  return { cls: r[0][1] > 0.6 && margin > 0.15 ? r[0][0] : null, score: +r[0][1].toFixed(3), margin: +margin.toFixed(3) };
}

export const MIN_STAR_PORTRAIT = 84; // px. Below this a star segment is only a pixel or two wide.
export const MIN_SUB_PORTRAIT = 100; // px. Below this, compression can hide a single filled segment.
// Stars: five, six segments each. Finds the best star row, then measures each segment.
// -> { stars, sub, status, why }. sub (filled sixths of the next star) is null unless it's clear.
export function readStars(img, p) {
  const at = (x, y) => { const X = Math.round(x), Y = Math.round(y); if (X < 0 || Y < 0 || X >= img.width || Y >= img.height) return [0, 0, 0]; const i = (Y * img.width + X) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2]]; };
  // Filled segments are pale yellow (high green); empty ones are orange-brown (low green).
  const petal = (cx, cy, k) => { const a = k * Math.PI / 3; let s = 0; for (const r of [0.029, 0.038, 0.047]) s += at(cx + r * p.size * Math.sin(a), cy - r * p.size * Math.cos(a))[1]; return s / 3; };
  let best = null;
  for (let dx = -0.03; dx <= 0.0301; dx += 0.005) for (let dy = -0.04; dy <= 0.0401; dy += 0.005) {
    const stars = [0, 1, 2, 3, 4].map(s => {
      const cx = p.x + (0.157 + 0.1698 * s + dx) * p.size, cy = p.y + (0.833 + dy) * p.size;
      return [0, 1, 2, 3, 4, 5].map(k => petal(cx, cy, k));
    });
    const total = stars.flat().reduce((s, v) => s + Math.min(v, 235), 0);
    if (!best || total > best.total) best = { total, stars };
  }
  return countStars(best.stars.map(s => s.map(g => (g > 195 ? 1 : g < 165 ? 0 : 0.5))), p.size);
}

// fill: five stars of six segments, each 1 (filled), 0 (empty) or 0.5 (unclear).
export function countStars(fill, size = Infinity) {
  const full = fill.map(f => f.filter(v => v === 1).length);
  const unsure = fill.flat().filter(v => v === 0.5).length;
  let stars = 0;
  while (stars < 5 && full[stars] === 6) stars++;
  const next = stars < 5 ? full[stars] : 0, beyond = fill.slice(stars + 1).flat().filter(v => v === 1).length;
  const row = fill.map(f => f.map(v => (v === 0.5 ? '?' : v)).join('')).join(' ');
  const strong = full.filter(n => n >= 5).length; // used when a few segments are unclear
  if (beyond) return { stars: null, sub: null, status: 'missing', why: 'the star pattern is unclear', row };
  if (unsure > 4) return { stars: strong || null, sub: null, status: strong ? 'review' : 'missing', why: 'some star segments are unclear', row };
  // A star only counts as "not full" if a segment is clearly empty. Otherwise it could be full.
  if (stars < 5 && !fill[stars].includes(0)) return { stars, sub: null, status: 'review', why: 'the next star may be full', row };
  if (size < MIN_STAR_PORTRAIT) return { stars, sub: null, status: 'review', why: 'the stars are too small to read safely', row };
  const nextUnsure = stars < 5 && fill[stars].includes(0.5);
  return { stars, sub: stars === 5 ? 0 : nextUnsure || size < MIN_SUB_PORTRAIT ? null : next, status: 'ok', why: '', row };
}

// Gear tiles next to a portrait. In the report, the left side lists widget, helmet, gloves / chest,
// boots going away from the portrait. The right side is mirrored, so slots are numbered by their
// distance from the portrait, which works for both sides.
const COLS = [0.0, 0.697, 1.39]; // steps between tile columns, in portrait widths
export const GEAR_SLOTS = [['widget', 'helmet', 'gloves'], ['chest', 'boots']];
export function findGear(img, p, tiles) {
  const tileSize = 0.64 * p.size, near = (x, y) => tiles.filter(t => t.w > 0.5 * p.size && t.w < 0.8 * p.size && Math.abs(t.x0 - x) < 0.14 * p.size && Math.abs(t.y0 - y) < 0.14 * p.size)[0];
  const layout = (side) => {
    const found = {};
    GEAR_SLOTS.forEach((cols, r) => cols.forEach((slot, c) => {
      const x = side === 'left' ? p.x + (1.155 + COLS[c]) * p.size : p.x - (0.8 + COLS[c]) * p.size;
      const t = near(x, p.y + (-0.05 + 0.69 * r) * p.size);
      if (t) found[slot] = { x: t.x0, y: t.y0, size: (t.w + t.h) / 2 };
    }));
    return found;
  };
  const L = layout('left'), R = layout('right');
  const nl = Object.keys(L).length, nr = Object.keys(R).length;
  if (nl === nr) return { side: null, slots: {}, tileSize };
  return nl > nr ? { side: 'left', slots: L, tileSize } : { side: 'right', slots: R, tileSize };
}
// The widget tile has a darker orange frame than armour. If the first tile doesn't, the slots may
// have shifted (a hero without a widget). -> true | false
export function looksLikeWidget(img, t) {
  const rim = crop(img, t.x + 0.3 * t.size, t.y + 0.94 * t.size, 0.4 * t.size, 0.04 * t.size);
  if (!rim) return false;
  const g = [], b = [];
  for (let i = 0; i < rim.data.length; i += 4) { g.push(rim.data[i + 1]); b.push(rim.data[i + 2]); }
  return median(b) < 80 && median(g) < 172;
}
export const plusCell = (img, t) => crop(img, t.x + 0.4 * t.size, t.y + 0.06 * t.size, 0.58 * t.size, 0.28 * t.size);
export const masteryCell = (img, t) => crop(img, t.x + 0.26 * t.size, t.y + 0.68 * t.size, 0.72 * t.size, 0.29 * t.size);
// How much mastery-yellow there is in the label's area. Tells "no label" apart from "unreadable".
export function masteryInk(cell) {
  let n = 0;
  for (let i = 0; i < cell.data.length; i += 4) {
    const [r, g, b] = [cell.data[i], cell.data[i + 1], cell.data[i + 2]];
    if (g > 200 && r > 185 && g > r - 25 && g - b > 70) n++;
  }
  return n / (cell.data.length / 4);
}
