// Vendored from FairretCantCode.github.io (ui-simplify @ a0e30fc), js/ocr.js. Only import paths changed
// (db.js now comes from ../kingshot-sim/). Do not edit by hand; re-copy from upstream instead.
// Browser side of screenshot reading: decodes the image, runs Tesseract.js and uses the shared
// pipeline (ocr-report.js). parseReport() below is the old text parser, kept for other layouts.
import { readReport } from './ocr-report.js';
import { crop as cropImage, resize } from './ocr-image.js';

export const TESSERACT_VERSION = '5.1.1';
const TESSERACT_URL = `https://cdn.jsdelivr.net/npm/tesseract.js@${TESSERACT_VERSION}/dist/tesseract.min.js`;
const MAX_PIXELS = 12e6; // larger images are scaled down before reading

let loading;
function loadTesseract() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  loading ||= new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = TESSERACT_URL;
    s.onload = () => res(window.Tesseract);
    s.onerror = () => { loading = null; s.remove(); rej(new Error('Could not load the OCR engine (check your internet connection).')); };
    document.head.appendChild(s);
  });
  return loading;
}

// Wraps a Tesseract worker as ocr(bytes, {psm, chars}) -> {text, confidence}. wrap() turns the
// image bytes into what this platform's worker accepts (a Blob in the browser, a Buffer in node).
// Calls run one at a time, so a cell never uses another cell's settings.
export async function makeOcr(worker, wrap = (bytes) => new Blob([bytes])) {
  await worker.setParameters({ user_defined_dpi: '300' });
  let last = '', queue = Promise.resolve();
  return (bytes, { psm = '7', chars = '' } = {}) => {
    const job = queue.then(async () => {
      const key = `${psm}|${chars}`;
      if (key !== last) { last = ''; await worker.setParameters({ tessedit_pageseg_mode: psm, tessedit_char_whitelist: chars }); last = key; }
      const { data } = await worker.recognize(wrap(bytes));
      return { text: data.text, confidence: data.confidence };
    });
    queue = job.catch(() => {});
    return job;
  };
}

// One worker per page, shared by that page's running uploads. It stops when the last one finishes
// and when the page closes. Pages share nothing, so rally.html and garrison.html can both read
// screenshots at the same time.
let shared = null, users = 0, abort = null;
export function releaseWorker() {
  const old = shared, stop = abort;
  shared = null; abort = null;
  old?.then(e => e.worker.terminate()).catch(() => {});
  stop?.reject(new Error('Reading was interrupted. Please upload the screenshot again.'));
}
// 'pagehide' also runs when the browser keeps the page for the Back button, so waiting jobs are
// ended with an error rather than left hanging on a stopped worker.
if (typeof window !== 'undefined') window.addEventListener('pagehide', releaseWorker);

export async function withWorker(fn) {
  users++;
  if (!abort) {
    abort = {};
    abort.promise = new Promise((_, reject) => { abort.reject = reject; });
    abort.promise.catch(() => {});
  }
  const stopped = abort.promise;
  try {
    shared ||= loadTesseract().then(T => T.createWorker('eng', 1)).then(async worker => ({ worker, ocr: await makeOcr(worker) }));
    const mine = shared;
    let engine;
    try { engine = await Promise.race([mine, stopped]); } catch (e) { if (shared === mine) shared = null; throw e; }
    // If the page is closing, pending OCR calls must fail too, or the job would never end.
    const ocr = (...a) => Promise.race([engine.ocr(...a), stopped]);
    return await Promise.race([fn(ocr), stopped]);
  } finally {
    if (--users === 0) releaseWorker();
  }
}

// Image file -> {data, width, height} RGBA. The only step that needs a browser canvas.
export async function decodeImage(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('This file could not be opened as an image.'); }
  try {
    const k = Math.min(1, Math.sqrt(MAX_PIXELS / (bmp.width * bmp.height)));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k)); c.height = Math.max(1, Math.round(bmp.height * k));
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const { data, width, height } = g.getImageData(0, 0, c.width, c.height);
    return { data, width, height };
  } finally { bmp.close?.(); }
}

// Old way (for layouts the new reader doesn't know): the whole image as grayscale text.
async function readText(img, crop, ocr) {
  const half = Math.floor(img.width / 2);
  const part = crop === 'full' ? img : cropImage(img, crop === 'right' ? half : 0, 0, half, img.height);
  const k = Math.min(2, 3000 / part.width, Math.sqrt(MAX_PIXELS / (part.width * part.height)));
  const up = resize(part, part.width * k, part.height * k), n = up.width * up.height;
  const head = new TextEncoder().encode(`P5\n${up.width} ${up.height}\n255\n`), out = new Uint8Array(head.length + n);
  out.set(head);
  for (let i = 0; i < n; i++) {
    const y = 0.2126 * up.data[i * 4] + 0.7152 * up.data[i * 4 + 1] + 0.0722 * up.data[i * 4 + 2];
    out[head.length + i] = Math.max(0, Math.min(255, (y - 127.5) * 1.4 + 127.5));
  }
  return (await ocr(out, { psm: '3', chars: '' })).text;
}

// Old parser's result -> the same shape readReport() returns. Every value is marked for review,
// because this path has no pixel checks and a wrong number can look right.
export function fromText(parsed, crop = 'full') {
  const cell = (v) => ({ value: v, status: 'review', confidence: 0, why: 'read by the old text reader, so check this number' });
  const side = (p) => ({
    stats: Object.fromEntries(Object.entries(p?.stats || { inf: {}, cav: {}, arc: {} }).map(([t, o]) => [t, Object.fromEntries(Object.entries(o).map(([k, v]) => [k, cell(v)]))])),
    troops: Object.fromEntries(Object.entries(p?.troops || {}).map(([t, v]) => [t, cell(v)])),
    level: {}, tg: {}, heroes: {},
  });
  const [a, b] = parsed.sides;
  const sides = crop === 'right' ? { left: side(null), right: side(a) } : { left: side(a), right: side(crop === 'left' ? null : b) };
  const any = (s) => Object.values(s.stats).some(o => Object.keys(o).length) || Object.keys(s.troops).length > 0;
  return { found: { stats: parsed.found > 0, troops: any(sides.left) || any(sides.right), heroes: false }, sides, warnings: ['Layout not recognized, so this used the old text reader. Check every number.'], fallback: true };
}

// "Left half" and "right half" still read the whole screenshot when the new reader knows the
// layout (the labels are in the middle), then keep only that side.
export function keepSide(report, crop) {
  if (crop === 'full') return report;
  const other = crop === 'left' ? 'right' : 'left';
  const order = report.order && { rows: report.order.rows.map(r => ({ ...r, [other]: null })) };
  return { ...report, order, sides: { ...report.sides, [other]: { stats: { inf: {}, cav: {}, arc: {} }, troops: {}, level: {}, tg: {}, heroes: {} } } };
}

// Reads one screenshot file. -> a readReport() result.
export async function readFile(file, { crop = 'full', heroes = {}, ocr, onProgress } = {}) {
  const img = await decodeImage(file);
  const report = await readReport(img, ocr, { heroes, onProgress });
  if (report.found.stats || report.found.troops || report.found.heroes) return keepSide(report, crop);
  return fromText(parseReport(await readText(img, crop, ocr)), crop);
}

const TYPE_RX = [
  ['inf', /infan\w*/i],
  ['cav', /caval\w*/i],
  ['arc', /arch\w*|marksm\w*/i],
];
const STAT_RX = [
  ['atk', /attack|atk/i],
  ['let', /lethal\w*/i],
  ['def', /defen[cs]e|def\b/i],
  ['hp', /health|hp\b/i],
];
const PCT_RX = /([+-]?\d[\d,]*(?:\.\d+)?)\s*%/g;
const INT_RX = /(?<![\d.%])(\d{1,3}(?:[,.\s]\d{3})+|\d{3,})(?![\d%]|\.\d)/g;

const num = s => parseFloat(String(s).replace(/,/g, ''));
const emptySide = () => ({
  stats: { inf: {}, cav: {}, arc: {} },
  troops: {},
});

// Battle reports usually show both sides in two columns, so a line with two values
// is read as [left side, right side].
export function parseReport(text) {
  const sides = [emptySide(), emptySide()];
  let ctxType = null;
  let found = 0;
  const lines = text.split(/\n+/).map(l => l.replace(/[|]/g, ' ').trim()).filter(Boolean);

  for (const line of lines) {
    const type = TYPE_RX.find(([, rx]) => rx.test(line))?.[0];
    const stat = STAT_RX.find(([, rx]) => rx.test(line))?.[0];
    const pcts = [...line.matchAll(PCT_RX)].map(m => num(m[1]));
    if (type && !stat && pcts.length === 0) ctxType = type;
    const t = type || ctxType;

    if (t && stat && pcts.length) {
      pcts.slice(0, 2).forEach((v, i) => { sides[i].stats[t][stat] = v; });
      found++;
      continue;
    }
    if (type && !stat && pcts.length === 0) {
      const ints = [...line.matchAll(INT_RX)].map(m => num(m[1].replace(/[.\s]/g, ''))).filter(v => v >= 10);
      if (ints.length) {
        ints.slice(0, 2).forEach((v, i) => { sides[i].troops[type] ??= v; });
        found++;
      }
    }
  }
  const hasRight = Object.values(sides[1].stats).some(o => Object.keys(o).length) || Object.keys(sides[1].troops).length;
  return { sides: hasRight ? sides : [sides[0]], found, lines: lines.length };
}
