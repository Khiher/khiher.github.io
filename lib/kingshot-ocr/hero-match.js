// Vendored from FairretCantCode.github.io (ui-simplify @ a0e30fc), js/hero-match.js. Only import paths changed
// (db.js now comes from ../kingshot-sim/). Do not edit by hand; re-copy from upstream instead.
// Hero identity from a report portrait. Pure functions (no DOM).
//
// The report shows the same square avatar as the public hero databases, partly covered by the
// class badge, "Lv. NN" (top) and the stars (bottom). Only the uncovered band in the middle is
// compared, as a 12x6 grid of average colours. Cells where the reference is transparent are
// skipped, because the report draws a coloured background there.
import { crop, resize } from './ocr-image.js';

export const GRID = { w: 12, h: 6, u0: 0.04, u1: 0.96, v0: 0.30, v1: 0.72 };
// Set from synthetic tests on the public avatars (scripts/eval_heroes.mjs), not the private screenshots.
export const MATCH = { minScore: 0.80, minMargin: 0.12 };

// Average colour per grid cell -> array of w*h*3 values (0..255). `portrait` is the inner square.
export function describePortrait(portrait, dx = 0, dy = 0) {
  const { width: W, height: H } = portrait;
  const band = crop(portrait, (GRID.u0 + dx) * W, (GRID.v0 + dy) * H, (GRID.u1 - GRID.u0) * W, (GRID.v1 - GRID.v0) * H);
  if (!band) return null;
  const s = resize(band, GRID.w, GRID.h), out = [];
  for (let i = 0; i < GRID.w * GRID.h; i++) out.push(s.data[i * 4], s.data[i * 4 + 1], s.data[i * 4 + 2]);
  return out;
}

// Correlation over the reference's opaque cells, with each colour channel centred separately so
// brightness shifts don't matter. ref = {d: "hex nibbles", m: "0/1 mask"}.
export function similarity(desc, ref) {
  const x = [[], [], []], y = [[], [], []];
  for (let i = 0; i < ref.m.length; i++) {
    if (ref.m[i] !== '1') continue;
    for (let c = 0; c < 3; c++) { x[c].push(desc[i * 3 + c]); y[c].push(parseInt(ref.d[i * 3 + c], 16) * 17); }
  }
  if (x[0].length < GRID.w * GRID.h * 0.4) return -1;
  let ab = 0, aa = 0, bb = 0;
  for (let c = 0; c < 3; c++) {
    const n = x[c].length, mx = x[c].reduce((s, v) => s + v, 0) / n, my = y[c].reduce((s, v) => s + v, 0) / n;
    for (let k = 0; k < n; k++) { const p = x[c][k] - mx, q = y[c][k] - my; ab += p * q; aa += p * p; bb += q * q; }
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : -1;
}

// Ranks heroes of the detected class. Without a class, returns suggestions but never preselects.
// -> { hero: name | null, margin, candidates: [{name, score}], reason }
export function matchHero(portrait, refs, { cls = null, heroes = {}, top = 3 } = {}) {
  if (!portrait) return { hero: null, margin: 0, candidates: [], reason: 'portrait not found' };
  const descs = [];
  for (const dx of [-0.02, 0, 0.02]) for (const dy of [-0.02, 0, 0.02]) descs.push(describePortrait(portrait, dx, dy));
  const all = Object.keys(refs).filter(n => !cls || heroes[n]?.cls === cls)
    .map(name => ({ name, score: +Math.max(...descs.filter(Boolean).map(d => similarity(d, refs[name]))).toFixed(3) }))
    .sort((a, b) => b.score - a.score);
  const [a, b] = all;
  const margin = a ? +(a.score - (b?.score ?? 0)).toFixed(3) : 0;
  const reason = !a ? 'no references for this class' : !cls ? 'class badge not recognized'
    : a.score < MATCH.minScore ? 'no reference is close enough (possibly a hero missing from the list)'
      : margin < MATCH.minMargin ? 'two heroes look too similar' : '';
  return { hero: reason ? null : a.name, margin, candidates: all.slice(0, top), reason };
}
