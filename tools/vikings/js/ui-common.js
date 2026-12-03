// Small DOM/format helpers shared by player-app.js and admin-app.js.
// RULE: every user-entered string goes through esc() before it is put into innerHTML.

import { MODE } from './store.js';

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
export const esc = v => String(v ?? '').replace(/[&<>"'`]/g, c => ESC[c]);

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** Create an element from an HTML string (first element). */
export function h(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export function fmtDateTime(ms) {
  if (!Number.isFinite(ms)) return '—';
  return new Date(ms).toLocaleString(undefined, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' });
}

/** "2d 3h 04m" / "12m 05s" until target; "started 5m ago" when past. */
export function fmtCountdown(target, now = Date.now()) {
  let d = target - now;
  const past = d < 0;
  d = Math.abs(d);
  const s = Math.floor(d / 1000) % 60, m = Math.floor(d / 60000) % 60, hr = Math.floor(d / 3600000) % 24, days = Math.floor(d / 86400000);
  const p2 = n => String(n).padStart(2, '0');
  const txt = days ? `${days}d ${hr}h ${p2(m)}m` : hr ? `${hr}h ${p2(m)}m ${p2(s)}s` : `${m}m ${p2(s)}s`;
  return past ? `started ${txt} ago` : txt;
}

/** ms epoch -> value for <input type="datetime-local"> in the viewer's local time. */
export function toLocalInput(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
export const fromLocalInput = v => (v ? new Date(v).getTime() : NaN);

const STATUS_BADGE = { open: ['badge-ok', 'Registration open'], locked: ['badge-warn', 'Locked'], optimized: ['badge-frost', 'Plan published'], done: ['badge-muted', 'Finished'] };
export function statusBadge(status) {
  const [cls, label] = STATUS_BADGE[status] || ['badge-muted', status];
  return `<span class="badge ${cls}">${esc(label)}</span>`;
}

/** Per-city badge: green "Holds 100%", amber "Survives", red "Falls at wave N". */
export function cityBadge(city) {
  if (!city) return '';
  if (city.holds) return '<span class="badge badge-ok">Holds 100%</span>';
  if (city.survives === true)return `<span class="badge badge-warn" title="Not every wave fully destroyed${city.brokenAt ? ` (from wave ${esc(city.brokenAt)})` : ''}, but at least 50% killed each wave">Survives</span>`;
  const w = city.knockedOutAt ?? city.failedAt ?? city.brokenAt;
  return `<span class="badge badge-bad">${w != null ? `Falls at wave ${esc(w)}` : 'Falls'}</span>`;
}

export function demoBanner() {
  if (MODE !== 'demo') return '';
  return `<div class="alert alert-warn" role="status"><strong>Demo mode — data is only stored in this browser.</strong>
    Nobody else can see entries made here. An admin needs to add the Firebase config (see docs/SETUP.md) for the real shared planner.</div>`;
}

let toastHost = null;
export function toast(msg, kind = 'ok', ms = 3500) {
  if (!toastHost) {
    toastHost = h('<div aria-live="polite" style="position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:1000;display:flex;flex-direction:column;gap:8px;max-width:min(92vw,520px)"></div>');
    document.body.appendChild(toastHost);
  }
  const el = h(`<div class="alert alert-${kind === 'error' ? 'error' : kind === 'warn' ? 'warn' : kind === 'info' ? 'info' : 'ok'}" style="box-shadow:var(--shadow-lg);margin:0">${esc(msg)}</div>`);
  toastHost.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/** Modal dialog using the shared .modal classes. Returns { el, body, close }. */
export function openModal(title, { wide = false, onClose } = {}) {
  const el = h(`<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="modal-dialog" ${wide ? 'style="max-width:min(960px,96vw)"' : ''}>
      <div class="modal-header"><h3 style="margin:0">${esc(title)}</h3>
        <button type="button" class="btn btn-ghost btn-sm" data-close aria-label="Close">✕</button></div>
      <div class="modal-body"></div>
    </div></div>`);
  const close = () => { el.remove(); document.removeEventListener('keydown', onKey); onClose && onClose(); };
  const onKey = e => { if (e.key === 'Escape') close(); };
  el.addEventListener('click', e => { if (e.target === el || e.target.closest('[data-close]')) close(); });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(el);
  return { el, body: el.querySelector('.modal-body'), close };
}

export function download(filename, text, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---- optional sibling modules (written by other contributors). Pages keep working if they are missing.
let optimizerP = null;
export function loadOptimizer() {
  optimizerP ||= import('./optimizer.js').catch(e => { console.warn('[vikings] optimizer.js not available', e); return null; });
  return optimizerP;
}
let garrisonP = null;
export function loadGarrison() {
  garrisonP ||= import('./garrison.js').catch(e => { console.warn('[vikings] garrison.js not available', e); return null; });
  return garrisonP;
}

// ---- collapsible sections (<details class="disclosure">, styled in site.css)
// Open/closed state chosen by the user is remembered per `key` for this page view, so live
// re-renders (Firestore snapshots) don't snap sections shut.
const discState = new Map();
if (typeof document !== 'undefined') {
  // Only user clicks/keys on a summary are recorded (a summary's Enter/Space also fires 'click');
  // the 'toggle' event would also fire for sections rendered open, which isn't a user choice.
  document.addEventListener('click', e => {
    const s = e.target.closest?.('summary');
    const d = s?.parentElement;
    if (d instanceof HTMLDetailsElement && d.dataset.disc && s === d.querySelector(':scope > summary')) {
      discState.set(d.dataset.disc, !d.open); // state after the default action runs
    }
  });
  // close "More ▾" menus when clicking elsewhere or pressing Escape
  document.addEventListener('click', e => {
    document.querySelectorAll('details.disclosure-menu[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; });
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('details.disclosure-menu[open]').forEach(d => { d.open = false; d.querySelector('summary')?.focus(); });
  });
}

/** Was this disclosure toggled by the user during this page view? (true/false, or undefined) */
export const disclosureState = key => discState.get(key);
export const setDisclosureState = (key, open) => discState.set(key, !!open);

/**
 * HTML for a collapsible section. `title`, `meta` and `body` are HTML strings — escape user text first.
 * variant: '' | 'card' | 'flush'. A remembered user choice for `key` overrides `open`.
 */
export function disclosure({ key = '', title, meta = '', body = '', open = false, variant = '', attrs = '' }) {
  const isOpen = key && discState.has(key) ? discState.get(key) : open;
  const cls = `disclosure${variant ? ` disclosure-${variant}` : ''}`;
  return `<details class="${cls}"${key ? ` data-disc="${esc(key)}"` : ''}${isOpen ? ' open' : ''} ${attrs}>
    <summary><span class="disclosure-title">${title}</span>${meta ? `<span class="disclosure-meta">${meta}</span>` : ''}</summary>
    <div class="disclosure-body">${body}</div>
  </details>`;
}
