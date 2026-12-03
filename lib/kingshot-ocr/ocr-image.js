// Vendored from FairretCantCode.github.io (ui-simplify @ a0e30fc), js/ocr-image.js. Only import paths changed
// (db.js now comes from ../kingshot-sim/). Do not edit by hand; re-copy from upstream instead.
// Pure pixel helpers for reading screenshots. They work on plain {data, width, height} RGBA
// images, with no canvas or DOM, so node tests and the browser run exactly the same code.

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const median = (a) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// Copy a rectangle, clipped to the image. Returns null if nothing is left.
export function crop(img, x, y, w, h) {
  const x0 = clamp(Math.round(x), 0, img.width), y0 = clamp(Math.round(y), 0, img.height);
  const x1 = clamp(Math.round(x + w), 0, img.width), y1 = clamp(Math.round(y + h), 0, img.height);
  if (x1 - x0 < 2 || y1 - y0 < 2) return null;
  const out = new Uint8ClampedArray((x1 - x0) * (y1 - y0) * 4);
  for (let yy = y0; yy < y1; yy++) {
    out.set(img.data.subarray((yy * img.width + x0) * 4, (yy * img.width + x1) * 4), (yy - y0) * (x1 - x0) * 4);
  }
  return { data: out, width: x1 - x0, height: y1 - y0, x: x0, y: y0 };
}

const cubic = (t) => { t = Math.abs(t); return t <= 1 ? 1.5 * t ** 3 - 2.5 * t ** 2 + 1 : t < 2 ? -0.5 * t ** 3 + 2.5 * t ** 2 - 4 * t + 2 : 0; };
function weights(src, dst) {
  const r = src / dst, f = Math.max(1, r), out = [];
  for (let i = 0; i < dst; i++) {
    const c = (i + 0.5) * r - 0.5, idx = [], w = [];
    let sum = 0;
    for (let k = Math.ceil(c - 2 * f); k <= Math.floor(c + 2 * f); k++) {
      const v = cubic((k - c) / f);
      if (v) { idx.push(clamp(k, 0, src - 1)); w.push(v); sum += v; }
    }
    out.push([idx, w.map(v => v / sum)]);
  }
  return out;
}
// Separable Catmull-Rom resize (widened when shrinking, so it also antialiases).
export function resize(img, dw, dh) {
  dw = Math.max(1, Math.round(dw)); dh = Math.max(1, Math.round(dh));
  const { data, width: sw, height: sh } = img;
  const tmp = new Float32Array(dw * sh * 4), out = new Uint8ClampedArray(dw * dh * 4);
  weights(sw, dw).forEach(([idx, w], x) => {
    for (let y = 0; y < sh; y++) for (let k = 0; k < idx.length; k++) {
      const s = (y * sw + idx[k]) * 4, d = (y * dw + x) * 4;
      for (let c = 0; c < 4; c++) tmp[d + c] += data[s + c] * w[k];
    }
  });
  const row = new Float32Array(dw * 4);
  weights(sh, dh).forEach(([idx, w], y) => {
    row.fill(0);
    for (let k = 0; k < idx.length; k++) { const s = idx[k] * dw * 4; for (let i = 0; i < row.length; i++) row[i] += tmp[s + i] * w[k]; }
    for (let i = 0; i < row.length; i++) out[y * dw * 4 + i] = row[i];
  });
  return { data: out, width: dw, height: dh };
}

// Boolean mask from a per-pixel test.
export function maskOf(img, test) {
  const n = img.width * img.height, m = new Uint8Array(n), d = img.data;
  for (let i = 0; i < n; i++) m[i] = test(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]) ? 1 : 0;
  return m;
}

// 8-connected components as {x0, y0, x1, y1 (inclusive), w, h, area, cx, cy, id}.
export function components(mask, w, h, labels = null) {
  const seen = labels || new Int32Array(w * h), out = [], stack = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const id = out.length + 1;
    let x0 = w, y0 = h, x1 = 0, y1 = 0, area = 0;
    seen[start] = id; stack.push(start);
    while (stack.length) {
      const p = stack.pop(), x = p % w, y = (p - x) / w;
      area++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
          const q = yy * w + xx;
          if (mask[q] && !seen[q]) { seen[q] = id; stack.push(q); }
        }
      }
    }
    out.push({ id, x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1, area, cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 });
  }
  return out;
}

// Ink strength (0..255) of flat-coloured text on a flat background. Both colours are estimated
// from the region, so green, red, brown and grey text all work. Pixels that aren't on the line
// between the two colours (arrows, borders, other colours) are suppressed.
export function inkMap(img) {
  const { data: d, width: w, height: h } = img, n = w * h;
  const bg = [0, 1, 2].map(c => { const a = new Array(n); for (let i = 0; i < n; i++) a[i] = d[i * 4 + c]; return median(a); });
  const dist = new Float32Array(n);
  for (let i = 0; i < n; i++) dist[i] = Math.hypot(d[i * 4] - bg[0], d[i * 4 + 1] - bg[1], d[i * 4 + 2] - bg[2]);
  // Text colour: average over the strongest 3% of pixels in the middle of the region.
  const mid = [];
  for (let y = Math.floor(h * 0.2); y < h * 0.8; y++) for (let x = Math.floor(w * 0.2); x < w * 0.8; x++) mid.push(y * w + x);
  mid.sort((a, b) => dist[b] - dist[a]);
  const top = mid.slice(0, Math.max(4, Math.round(mid.length * 0.03)));
  const fg = [0, 1, 2].map(c => top.reduce((s, i) => s + d[i * 4 + c], 0) / top.length);
  const v = fg.map((x, c) => x - bg[c]), len2 = v[0] ** 2 + v[1] ** 2 + v[2] ** 2;
  const ink = new Uint8ClampedArray(n);
  if (len2 < 900) return { ink, width: w, height: h, contrast: Math.sqrt(len2), fg, bg };
  for (let i = 0; i < n; i++) {
    const p = [d[i * 4] - bg[0], d[i * 4 + 1] - bg[1], d[i * 4 + 2] - bg[2]];
    const t = (p[0] * v[0] + p[1] * v[1] + p[2] * v[2]) / len2;
    const off = Math.hypot(p[0] - t * v[0], p[1] - t * v[1], p[2] - t * v[2]) / Math.sqrt(len2);
    ink[i] = 255 * clamp(t - Math.max(0, off - 0.25), 0, 1);
  }
  return { ink, width: w, height: h, contrast: Math.sqrt(len2), fg, bg };
}

// Ink strength for bright outlined text over artwork: 'white', 'core' (only nearly pure white, which
// drops grey artwork) or 'yellow' (the gear mastery label).
export function brightInk(img, colour = 'white') {
  const { data: d, width: w, height: h } = img, ink = new Uint8ClampedArray(w * h);
  for (let i = 0; i < w * h; i++) {
    const r = d[i * 4], g = d[i * 4 + 1], b = d[i * 4 + 2];
    const v = colour === 'yellow'
      ? Math.min((Math.min(r, g) - 150) / 80, (Math.min(r, g) - b - 30) / 60, (g - r + 50) / 30)
      : colour === 'core' ? (Math.min(r, g, b) - 185) / 60 : (Math.min(r, g, b) - 130) / 100;
    ink[i] = 255 * clamp(v, 0, 1);
  }
  return { ink, width: w, height: h };
}

// Black-on-white binary PGM bytes with a white margin. Tesseract reads PGM directly, so the
// browser (as a Blob) and node (as a Buffer) pass it exactly the same bytes.
export function toPGM({ ink, width: w, height: h }, pad = 12) {
  const W = w + 2 * pad, H = h + 2 * pad;
  const head = new TextEncoder().encode(`P5\n${W} ${H}\n255\n`);
  const out = new Uint8Array(head.length + W * H).fill(255);
  out.set(head);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[head.length + (y + pad) * W + x + pad] = 255 - ink[y * w + x];
  return out;
}
export const harden = (m, t = 128) => ({ ...m, ink: m.ink.map(v => (v >= t ? 255 : 0)) });

// Keep only the listed components of a thresholded ink map (plus soft edges next to them).
export function keepInk(m, keep, labels) {
  const ids = new Set(keep.map(c => c.id)), { width: w, height: h } = m, out = new Uint8ClampedArray(m.ink.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let near = false;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(h - 1, y + 1) && !near; yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(w - 1, x + 1); xx++) {
      if (ids.has(labels[yy * w + xx])) { near = true; break; }
    }
    if (near) out[y * w + x] = m.ink[y * w + x];
  }
  return { ...m, ink: out };
}
