// Vendored from FairretCantCode.github.io (ui-simplify @ a0e30fc), js/ocr-cells.js. Only import paths changed
// (db.js now comes from ../kingshot-sim/). Do not edit by hand; re-copy from upstream instead.
// Reads one small text cell (a percentage, troop count, level or "+N"). Pure functions, plus
// readCell(), which gets its OCR engine passed in.
//
// OCR alone is never trusted. A value is only 'ok' when several differently processed copies of
// the cell agree AND the glyph shapes in the pixels agree with the text: the number of digits, the
// decimal point's position and the sign. That catches lost points ("5706"), lost digits, and a "%"
// read as an extra digit ("380.47").
import { brightInk, components, harden, inkMap, keepInk, median, resize, toPGM } from './ocr-image.js';

export const CELL_KINDS = {
  //        characters the OCR may return        strict format                              -> [sign, int, frac]
  pct:   { chars: '+-0123456789.%', rx: /^([+-]?)(\d{1,4})\.(\d)%?$/ },
  count: { chars: '0123456789,', rx: /^()(\d{1,3}(?:,\d{3})*)()$/ },
  level: { chars: 'Lv.0123456789', rx: /^()[Ll]?[Vv]?\.?(\d{1,2})\.(\d)$/ },
  lv:    { chars: 'Lv.0123456789', rx: /^()[Ll]?[Vv]?\.*(\d{1,3})()$/ },
  plus:  { chars: '+0123456789', rx: /^(\+?)(\d{1,3})()$/ },
  digit: { chars: '0123456789', rx: /^()(\d{1,2})()$/ },
};
// Kinds whose shape can be checked against the pixels.
const SIGNED = new Set(['pct', 'plus']);

// Strict parse. Anything that isn't exactly the expected format returns null (no "fixing" digits).
export function parseCell(text, kind) {
  // Specks next to "Lv. N" labels often read as extra dots. A dot at either end is never part of one.
  let s = String(text ?? '').replace(/\s+/g, '');
  if (kind === 'level' || kind === 'lv') s = s.replace(/^\.+|\.+$/g, '');
  const m = s.match(CELL_KINDS[kind].rx);
  if (!m) return null;
  const int = m[2].replace(/,/g, ''), frac = m[3];
  if (int.length > 1 && int[0] === '0') return null;
  return { value: +(`${m[1] === '-' ? '-' : ''}${int}${frac ? `.${frac}` : ''}`), sign: m[1], int, frac, key: `${int}.${frac}` };
}

// Other languages can write 313,6% and 397.569, 397 569 or 397'569. This wraps the OCR engine so it
// returns them in the English format, and the same strict checks still apply. Only used when the
// stat names couldn't be read: English reports never need it.
export function worldNumbers(ocr) {
  const fix = {
    pct: t => t.replace(/,/g, '.'),
    level: t => t.replace(/,/g, '.'),
    count: t => t.trim().replace(/(\d)[.'’\s](?=\d{3}(?!\d))/g, '$1,'),
  };
  return kind => async (bytes, o) => {
    const extra = { pct: ',', level: ',', count: ".'" }[kind] || '';
    const r = await ocr(bytes, { ...o, chars: o.chars === CELL_KINDS[kind].chars ? o.chars + extra : o.chars });
    return { ...r, text: fix[kind] ? fix[kind](String(r.text ?? '')) : r.text };
  };
}

// Sanity limits per kind. Out-of-range values are flagged, never clamped.
export function plausible(value, kind) {
  if (kind === 'pct') return value >= -100 && value < 5000;
  if (kind === 'count') return value >= 0 && value < 1e8;
  if (kind === 'level') return value >= 1 && value <= 12;
  return value >= 0 && value <= 200;
}

// Picks the text line out of thresholded ink: drops specks, border bits and unrelated shapes, then
// keeps the run of glyphs nearest the region's anchor ('centre' or 'right').
export function textLine(comps, w, h, anchor = 'centre') {
  const inner = comps.filter(c => c.area >= 3 && !((c.y0 === 0 || c.y1 === h - 1) && c.h > h * 0.3) && c.h < h * 0.95 && c.w < w * 0.8);
  const tallest = inner.filter(c => c.h >= h * 0.2 && c.h / c.w > 0.55 && c.h / c.w < 8);
  if (!tallest.length) return null;
  // The digit height is the one most shapes share (the taller one on a tie), so specks don't count.
  const votes = tallest.map(c => [tallest.filter(o => Math.abs(o.h / c.h - 1) < 0.15).length, c.h]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  const H = votes[0][1];
  const tall = tallest.filter(c => c.h > 0.72 * H && c.h < 1.35 * H);
  if (!tall.length) return null;
  const top = median(tall.map(c => c.y0)), base = median(tall.map(c => c.y1));
  const on = inner.filter(c => c.cy > top - 0.2 * H && c.y1 < base + 0.45 * H && c.y0 > top - 0.3 * H).sort((a, b) => a.x0 - b.x0);
  const runs = [];
  for (const c of on) {
    const run = runs[runs.length - 1];
    if (run && c.x0 - Math.max(...run.map(k => k.x1)) < 0.75 * H) run.push(c); else runs.push([c]);
  }
  const good = runs.filter(r => r.some(c => c.h > 0.72 * H));
  if (!good.length) return null;
  const dist = r => (anchor === 'right' ? w - Math.max(...r.map(c => c.x1)) : Math.abs((r[0].x0 + Math.max(...r.map(c => c.x1))) / 2 - w / 2));
  const run = good.sort((a, b) => dist(a) - dist(b))[0];
  return { run, H, top, base };
}

// What the pixels alone say about a number: glyph counts, the decimal point and the sign.
// `unsure` means glyphs touch, so they can't be counted. comma: the decimal point can be a comma,
// which can be taller than a point. Its tail goes below the line, unlike any digit or "%".
export function cellShape(line, kind, { comma = false } = {}) {
  if (!line) return null;
  const { run, H, base } = line;
  let tall = run.filter(c => c.h > 0.72 * H);
  // Some fonts have a "+" almost as tall as the digits. Unlike a digit, it's as wide as it is tall.
  if (SIGNED.has(kind) && tall.length > 1 && tall[0] === run[0] && tall[0].h < 0.93 * H && tall[0].w / tall[0].h > 0.88) tall = tall.slice(1);
  // Touching digits make one wide shape. Troop counts split it by the usual digit width, but only
  // when the width is close to a whole number of digits. Otherwise the count is unsure.
  const wide = tall.filter(c => c.w > 1.15 * H), unit = median(tall.filter(c => c.w <= 1.15 * H && c.w > 0.5 * H).map(c => c.w));
  let extra = 0, unsure = false;
  for (const c of wide) {
    const k = c.w / unit, r = Math.round(k);
    if (kind === 'count' && Number.isFinite(k) && Math.abs(k - r) < 0.25) extra += r - 1; else unsure = true;
  }
  const isComma = c => comma && c.h < 0.65 * H && c.w < 0.5 * H && c.y1 > base + 0.08 * H && c.y0 > base - 0.4 * H;
  const isDot = c => (c.h < 0.42 * H && c.w < 0.45 * H && c.y1 > base - 0.22 * H && c.y0 > base - 0.5 * H) || isComma(c);
  const dots = run.filter(isDot).filter(c => tall.some(t => t.cx < c.cx) && tall.some(t => t.cx > c.cx));
  let sign = '';
  if (SIGNED.has(kind) && tall.length) {
    const first = run.find(c => c.cx < tall[0].x0 && c.w > 0.28 * H && c.h <= 0.93 * H);
    if (first) sign = kind === 'pct' && first.h < 0.3 * H ? '-' : '+';
  }
  if (kind === 'pct') {
    const dot = dots[0];
    if (!dot) return { unsure, int: null, frac: null, sign, digits: [], tail: [] };
    const before = tall.filter(c => c.cx < dot.cx), after = tall.filter(c => c.cx > dot.cx);
    const digits = [...before, ...after.slice(0, 1)];
    // Everything right of the single decimal digit is the "%".
    const edge = after[0] ? after[0].x1 : dot.x1;
    // Compression can join two narrow digits ("71") into one shape that isn't wide enough for the
    // check above. No single digit in a percentage is wider than it is tall.
    if (digits.some(c => c.w > 1.02 * H)) unsure = true;
    return { unsure, int: before.length, frac: after.length >= 2 ? 1 : null, sign, digits, tail: run.filter(c => c.x0 > edge) };
  }
  if (kind === 'level' || kind === 'lv') {
    const lastDot = dots[dots.length - 1], firstDot = dots[0];
    if (kind === 'level') {
      if (!lastDot) return { unsure, int: null, frac: null, sign, digits: [], tail: [] };
      const frac = tall.filter(c => c.cx > lastDot.cx);
      const int = dots.length > 1 ? tall.filter(c => c.cx > firstDot.cx && c.cx < lastDot.cx) : [];
      return { unsure, int: int.length || null, frac: frac.length, sign, digits: [...int, ...frac], tail: int.length ? run.filter(c => c.x1 <= firstDot.x1) : [] };
    }
    const digits = firstDot ? tall.filter(c => c.cx > firstDot.cx) : [];
    // Artwork behind the dot can leave bits between it and the number, so drop everything before the number.
    return { unsure, int: digits.length || null, frac: 0, sign, digits, tail: digits.length ? run.filter(c => c.cx < digits[0].x0) : [] };
  }
  return { unsure, int: tall.length + extra, frac: 0, sign, digits: extra ? [] : tall, tail: kind === 'plus' && tall.length ? run.filter(c => c.x1 < tall[0].x0) : [] };
}

// Does a parsed value agree with the pixel shape? -> 'match' | 'mismatch' | 'unknown'
export function shapeAgrees(parsed, shape, kind) {
  if (!parsed || !shape || shape.unsure || shape.int == null || shape.frac == null) return 'unknown';
  if (shape.int !== parsed.int.length || shape.frac !== parsed.frac.length) return 'mismatch';
  if (kind === 'pct' && !shape.sign && !parsed.sign) return 'unknown';
  return 'match';
}

// Combines several reads of one cell. reads = [{text, confidence}] -> {value, status, confidence, why}
// status: 'ok' (safe to apply) | 'review' (value shown, needs confirming) | 'missing' (blank)
// flat: the text is on a plain background, where the glyph count is reliable. Over artwork, a
// reading that doesn't fit the glyph count still counts as a disagreement.
export function combineReads(reads, shape, kind, { flat = true } = {}) {
  const valid = reads.map(r => ({ ...r, p: parseCell(r.text, kind) })).filter(r => r.p);
  if (!valid.length) return { value: null, status: 'missing', confidence: 0, why: 'could not be read' };
  const votes = {};
  for (const r of valid) (votes[r.p.key] ||= []).push(r);
  // "+3804" with the point clearly visible in the pixels backs up a complete "+380.4" read. It can
  // only add a vote to a value another read gave in full; it never creates one.
  if (shape && !shape.unsure && shape.frac === 1) {
    for (const r of reads) {
      const bare = String(r.text).replace(/[^0-9]/g, '');
      if (parseCell(r.text, kind) || /\d\.+\d/.test(r.text)) continue;
      for (const v of Object.values(votes)) {
        if (bare === v[0].p.int + v[0].p.frac && shapeAgrees(v[0].p, shape, kind) === 'match') { v.push({ ...r, p: { ...v[0].p, sign: '' } }); break; }
      }
    }
  }
  // Readings whose digit count contradicts the pixels aren't rivals to two or more that match.
  const all = Object.values(votes).sort((a, b) => b.length - a.length);
  const fitting = all.filter(v => shapeAgrees(v[0].p, shape, kind) === 'match');
  const ranked = flat && fitting.length === 1 && fitting[0].length >= 2 ? fitting : all;
  // If the pixels clearly support only one of the readings, prefer it, but still flag the conflict.
  const pick = ranked.find(v => shapeAgrees(v[0].p, shape, kind) === 'match') || ranked[0];
  const p = (pick.find(r => r.p.sign) || pick[0]).p;
  const fit = shapeAgrees(p, shape, kind);
  const confidence = Math.round(pick.reduce((s, r) => s + r.confidence, 0) / pick.length);
  // Thresholding can wear away the thin upright of a "+", so a flat sign shape alone doesn't make a
  // value negative. It needs a read that says "-" too. One without the other is flagged.
  const minus = pick.some(r => r.p.sign === '-'), plus = pick.some(r => r.p.sign === '+');
  const negative = kind === 'pct' && minus && !plus;
  const value = negative ? -Math.abs(p.value) : p.value;
  const why = [];
  if (fit === 'mismatch') why.push('the digits or decimal point don’t match the image');
  if (fit === 'unknown') why.push('the characters couldn’t be counted in the image');
  if (pick.length < 2) why.push('only one read gave this value');
  if (ranked.length > 1) why.push('reads disagree');
  // Text over artwork gets low confidence even when it's right. At least three agreeing reads that
  // also match the pixels make up for that, but not for very low confidence.
  if (confidence < (pick.length >= 3 && fit === 'match' ? 25 : 60)) why.push('low OCR confidence');
  if (negative) why.push('negative value');
  else if (kind === 'pct' && (minus || (shape?.sign === '-' && !plus))) why.push('the + or − sign is unclear');
  if (!plausible(value, kind)) why.push('unusual value');
  if (fit === 'mismatch' && pick.length < 2) return { value: null, status: 'missing', confidence, why: why.join(', ') };
  return { value, status: why.length ? 'review' : 'ok', confidence, why: why.join(', ') };
}

export const MIN_ART_TEXT = 8.6; // px, digit height in the screenshot
const GLYPH = { w: 10, h: 14 };
// Normalised glyph bitmaps, used by the cross-cell check below.
function glyphs(m, digits) {
  return digits.map(c => {
    const px = new Uint8ClampedArray(c.w * c.h * 4);
    for (let y = 0; y < c.h; y++) for (let x = 0; x < c.w; x++) px[(y * c.w + x) * 4] = m.ink[(c.y0 + y) * m.width + c.x0 + x];
    const s = resize({ data: px, width: c.w, height: c.h }, GLYPH.w, GLYPH.h);
    return { aspect: c.w / c.h, v: Array.from({ length: GLYPH.w * GLYPH.h }, (_, i) => s.data[i * 4] / 255) };
  });
}

// Every digit in a screenshot uses the same font. After all cells are read, compare each glyph
// with the average of the OTHER glyphs read as the same digit. One that clearly looks more like a
// different digit (a 3 read as 8) is flagged. This never changes a value.
export function crossCheckDigits(cells) {
  const all = [];
  for (const cell of cells) {
    const str = cell.value == null || !cell.glyphs ? null : `${cell.parsed?.int ?? ''}${cell.parsed?.frac ?? ''}`;
    if (!str || str.length !== cell.glyphs.length) continue;
    cell.glyphs.forEach((g, i) => all.push({ cell, g, d: str[i] }));
  }
  const dist = (a, set) => {
    const n = set.length; let s = 0;
    for (let i = 0; i < a.v.length; i++) { let m = 0; for (const x of set) m += x.g.v[i]; s += (a.v[i] - m / n) ** 2; }
    const asp = set.reduce((t, x) => t + x.g.aspect, 0) / n;
    return Math.sqrt(s / a.v.length) + Math.abs(a.aspect - asp) * 0.5;
  };
  for (const x of all) {
    const own = all.filter(y => y !== x && y.d === x.d);
    if (own.length < 2) continue;
    const mine = dist(x.g, own);
    for (const d of new Set(all.map(y => y.d))) {
      if (d === x.d) continue;
      const other = all.filter(y => y.d === d);
      if (other.length < 2) continue;
      if (dist(x.g, other) < mine * 0.8) {
        x.cell.status = 'review';
        const why = `a digit read as ${x.d} looks more like ${d}`;
        if (!x.cell.why.includes(why)) x.cell.why = [x.cell.why, why].filter(Boolean).join(', ');
      }
    }
  }
  return cells;
}

// Reads one cell. region: RGBA crop. textH: expected digit height in the region, in pixels.
// ocr(bytes, {psm, chars}) -> {text, confidence}. world: allow other languages' number formats.
export async function readCell(ocr, region, { kind, textH, colour = 'flat', alt = null, anchor = 'centre', psm = '7', world = false }) {
  if (world) ocr = worldNumbers(ocr)(kind);
  if (!region) return { value: null, status: 'missing', confidence: 0, why: 'outside the screenshot', reads: [] };
  const chars = CELL_KINDS[kind].chars, prepared = [];
  const flat = colour === 'flat';
  const prep = (target, t = 110, ink = colour) => {
    const k = target / textH;
    const up = resize(region, region.width * k, region.height * k);
    const m = ink === 'flat' ? inkMap(up) : brightInk(up, ink);
    const labels = new Int32Array(m.width * m.height);
    const comps = components(m.ink.map(v => (v >= t ? 1 : 0)), m.width, m.height, labels);
    const line = textLine(comps, m.width, m.height, anchor);
    const shape = cellShape(line, kind, { comma: world });
    const out = { m, labels, line, shape };
    prepared.push(out);
    return out;
  };
  // Crop to the kept glyphs so stray artwork never reaches the OCR engine. The "tail" shapes (the
  // "%", "Lv." or "+") are dropped in some reads so they can't be read as extra digits.
  const image = (p, dropTail, hard, only = null) => {
    const keep = only || (dropTail && p.shape?.tail.length ? p.line.run.filter(c => !p.shape.tail.includes(c)) : p.line.run);
    let k = keepInk(p.m, keep, p.labels);
    if (hard) k = harden(k, 120);
    const x0 = Math.max(0, Math.min(...keep.map(c => c.x0)) - 2), x1 = Math.min(k.width, Math.max(...keep.map(c => c.x1)) + 3);
    const y0 = Math.max(0, Math.min(...keep.map(c => c.y0)) - 2), y1 = Math.min(k.height, Math.max(...keep.map(c => c.y1)) + 3);
    const w = x1 - x0, h = y1 - y0, ink = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) ink.set(k.ink.subarray((y0 + y) * k.width + x0, (y0 + y) * k.width + x1), y * w);
    return toPGM({ ink, width: w, height: h }, 14);
  };
  const reads = [];
  const run = async (p, dropTail, hard) => { if (p.line) reads.push(await ocr(image(p, dropTail, hard), { psm: dropTail && p.shape?.digits.length === 1 && kind !== 'pct' ? '10' : psm, chars })); };
  // Reads the digits on each side of a decimal point seen in the pixels as two separate images, for
  // when the OCR keeps dropping the point or running into the "%". Still needs another read to agree.
  const runSplit = async (p) => {
    const s = p.shape;
    if (!s || s.unsure || s.frac !== 1 || !s.int || s.digits.length !== s.int + 1) return;
    const part = async (list) => ocr(image(p, false, false, list), { psm: list.length === 1 ? '10' : '7', chars: '0123456789' });
    const l = await part(s.digits.slice(0, s.int)), r = await part(s.digits.slice(s.int));
    const [x, y] = [l, r].map(q => q.text.trim());
    if (/^\d+$/.test(x) && /^\d$/.test(y)) reads.push({ text: `${kind === 'pct' ? s.sign : ''}${x}.${y}`, confidence: Math.min(l.confidence, r.confidence) });
  };
  const a = prep(36);
  await run(a, false, false);
  await run(a, true, true);
  // When the glyphs couldn't be counted, try again with a stricter threshold and a larger scale.
  let shape = a.shape, shapeSrc = a;
  // Text over artwork also retries when the artwork was counted as glyphs.
  const bad = s => !s || s.unsure || s.int == null || s.frac == null;
  const parsedA = reads.map(r => parseCell(r.text, kind)).filter(Boolean);
  if (bad(shape) || (!flat && !parsedA.some(p => shapeAgrees(p, shape, kind) === 'match'))) {
    const tries = [[36, 150], [48, 170], [48, 90], [60, 190], [72, 215]].map(x => [...x, colour]);
    if (alt) tries.unshift([48, 128, alt]);
    for (const [target, t, ink] of tries) {
      const b = prep(target, t, ink);
      if (!bad(b.shape)) { shape = b.shape; shapeSrc = b; break; }
    }
  }
  let res = combineReads(reads, shape, kind, { flat });
  if (res.status !== 'ok') {
    const b = prep(48, 128, alt || colour);
    await run(b, true, false);
    await run(shapeSrc, true, false);
    await runSplit(shapeSrc);
    res = combineReads(reads, shape, kind, { flat });
    // One odd read among four that otherwise agree, backed by the pixel shape, isn't a conflict.
    const parsed = reads.map(r => parseCell(r.text, kind)).filter(Boolean);
    const same = parsed.filter(p => p.key === `${Math.abs(res.value ?? NaN)}`.replace(/^(\d+)$/, '$1.') || p.value === res.value).length;
    if (flat && res.why === 'reads disagree' && same >= 3) res = { ...res, status: 'ok', why: '' };
  }
  // Gear labels are right-aligned, so a gap after the last digit means a digit may have been lost.
  if (anchor === 'right' && res.value != null && shapeSrc.line) {
    const end = Math.max(...shapeSrc.line.run.map(c => c.x1));
    if (shapeSrc.m.width - end > 0.65 * shapeSrc.line.H) res = { ...res, status: 'review', why: [res.why, 'the last digit may be missing'].filter(Boolean).join(', ') };
  }
  // Too few source pixels to tell similar digits apart over artwork (a "7" can look like a "4").
  if (!flat && textH < MIN_ART_TEXT && res.value != null) res = { ...res, status: 'review', why: [res.why, 'the text is too small to read safely'].filter(Boolean).join(', ') };
  const best = res.value == null ? null : reads.map(r => parseCell(r.text, kind)).find(p => p && Math.abs(p.value) === Math.abs(res.value));
  const usable = shape && !shape.unsure ? shape.digits : null;
  return { ...res, parsed: best || null, glyphs: usable && shapeSrc.m ? glyphs(shapeSrc.m, usable) : null, shape: shape && { int: shape.int, frac: shape.frac, sign: shape.sign, unsure: shape.unsure }, reads: reads.map(r => r.text.trim()) };
}
