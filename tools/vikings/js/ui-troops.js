// Troop entry editor: rows of [type][tier][TG][count]. Duplicate type+tier+TG rows are merged.
import { TROOP_TYPES, TIERS, TG_LEVELS, MAX_ROWS, tgApplies, parseCount, mergeRows, totalsByType, formatCount, formatShort, rowKey, normalizeRow } from './troops.js';
import { esc, h } from './ui-common.js';

/**
 * mountTroopEditor(container, { rows, onChange }) -> { getRows(), setRows(rows), validate() -> string[] }
 * getRows() returns merged, normalized rows (count > 0 only).
 */
export function mountTroopEditor(container, { rows = [], onChange } = {}) {
  // working rows keep raw count text while typing
  let work = (rows.length ? mergeRows(rows) : [{ type: 'inf', tier: 'T10', tg: 0, count: 0 }])
    .map(r => ({ ...r, text: r.count ? formatCount(r.count) : '' }));

  container.innerHTML = '';
  const root = h(`<div class="troop-editor stack-sm">
    <div class="troop-rows stack-sm"></div>
    <div class="row">
      <button type="button" class="btn btn-secondary btn-sm" data-add>+ Add row</button>
      <span class="help">Counts accept <span class="mono">250k</span>, <span class="mono">1.2m</span>, <span class="mono">1,234</span>. Same type + tier + TG rows are merged.</span>
    </div>
    <div class="troop-totals small muted" aria-live="polite"></div>
    <p class="field-error small" data-err hidden></p>
  </div>`);
  container.appendChild(root);
  const list = root.querySelector('.troop-rows');
  const totalsEl = root.querySelector('.troop-totals');
  const errEl = root.querySelector('[data-err]');

  const opt = (v, label, sel) => `<option value="${esc(v)}"${sel ? ' selected' : ''}>${esc(label)}</option>`;

  function rowHtml(r, i) {
    const tgOk = tgApplies(r.tier);
    return `<div class="row troop-row" data-i="${i}" style="gap:6px;align-items:flex-end">
      <label class="sr-only" for="tt${i}">Troop type</label>
      <select id="tt${i}" data-f="type" style="flex:1 1 7.5rem;min-width:6.5rem">${TROOP_TYPES.map(t => opt(t.key, t.label, t.key === r.type)).join('')}</select>
      <label class="sr-only" for="ti${i}">Tier</label>
      <select id="ti${i}" data-f="tier" style="flex:0 1 4.8rem">${TIERS.map(t => opt(t, t, t === r.tier)).join('')}</select>
      <label class="sr-only" for="tg${i}">TrueGold level</label>
      <select id="tg${i}" data-f="tg" style="flex:0 1 5rem" ${tgOk ? '' : 'disabled title="TrueGold only applies to T10 and above"'}>${TG_LEVELS.map(g => opt(g, `TG${g}`, tgOk && g === r.tg)).join('')}</select>
      <label class="sr-only" for="tc${i}">Count</label>
      <input id="tc${i}" data-f="count" inputmode="decimal" autocomplete="off" placeholder="e.g. 250k" value="${esc(r.text)}" style="flex:1 1 7rem;min-width:6rem">
      <button type="button" class="btn btn-ghost btn-sm" data-del aria-label="Remove row">✕</button>
    </div>`;
  }

  function renderRows() {
    list.innerHTML = work.map(rowHtml).join('');
    renderTotals();
  }

  function current() {
    return work.map(r => ({ type: r.type, tier: r.tier, tg: r.tg, count: parseCount(r.text) }));
  }

  function renderTotals() {
    const valid = current().filter(r => Number.isFinite(r.count));
    const t = totalsByType(valid);
    totalsEl.innerHTML = `Total: <strong>${esc(formatCount(t.total))}</strong>
      · Infantry ${esc(formatShort(t.inf))} · Cavalry ${esc(formatShort(t.cav))} · Archer ${esc(formatShort(t.arc))}`;
    const bad = work.filter(r => String(r.text || '').trim() && !Number.isFinite(parseCount(r.text)));
    errEl.hidden = !bad.length;
    errEl.textContent = bad.length ? 'Some counts could not be read — use numbers like 250000, 250k or 1.2m.' : '';
  }

  /** Merge rows that now share type+tier+tg (after a select changed). */
  function mergeDuplicates() {
    const seen = new Map();
    const out = [];
    let merged = false;
    for (const r of work) {
      const k = rowKey(normalizeRow({ ...r, count: 0 }));
      if (seen.has(k)) {
        const tgt = seen.get(k);
        const sum = (parseCount(tgt.text) || 0) + (parseCount(r.text) || 0);
        tgt.text = sum ? formatCount(sum) : '';
        merged = true;
      } else { seen.set(k, r); out.push(r); }
    }
    work = out;
    return merged;
  }

  const changed = () => onChange && onChange(api.getRows());

  list.addEventListener('change', e => {
    const rowEl = e.target.closest('.troop-row');
    if (!rowEl) return;
    const r = work[Number(rowEl.dataset.i)];
    const f = e.target.dataset.f;
    if (f === 'type') r.type = e.target.value;
    if (f === 'tier') { r.tier = e.target.value; if (!tgApplies(r.tier)) r.tg = 0; }
    if (f === 'tg') r.tg = Number(e.target.value);
    if (f === 'count') {
      const n = parseCount(r.text);
      if (Number.isFinite(n) && r.text.trim()) { r.text = formatCount(n); e.target.value = r.text; }
    }
    if (f !== 'count') {
      mergeDuplicates();
      renderRows();
    } else renderTotals();
    changed();
  });
  list.addEventListener('input', e => {
    if (e.target.dataset.f !== 'count') return;
    const rowEl = e.target.closest('.troop-row');
    work[Number(rowEl.dataset.i)].text = e.target.value;
    renderTotals();
  });
  list.addEventListener('click', e => {
    const del = e.target.closest('[data-del]');
    if (!del) return;
    work.splice(Number(del.closest('.troop-row').dataset.i), 1);
    if (!work.length) work.push({ type: 'inf', tier: 'T10', tg: 0, text: '' });
    renderRows();
    changed();
  });
  root.querySelector('[data-add]').addEventListener('click', () => {
    if (work.length >= MAX_ROWS) return;
    // suggest the next unused combination
    const last = work[work.length - 1] || { type: 'inf', tier: 'T10', tg: 0 };
    const used = new Set(work.map(r => rowKey(normalizeRow({ ...r, count: 0 }))));
    let next = null;
    for (const t of [last.type, ...TROOP_TYPES.map(x => x.key)]) {
      if (!used.has(rowKey({ type: t, tier: last.tier, tg: last.tg }))) { next = { type: t, tier: last.tier, tg: last.tg }; break; }
    }
    next ||= { type: last.type, tier: TIERS[Math.max(0, TIERS.indexOf(last.tier) - 1)], tg: 0 };
    work.push({ ...next, text: '' });
    mergeDuplicates();
    renderRows();
    const inputs = list.querySelectorAll('[data-f="count"]');
    inputs[inputs.length - 1]?.focus();
  });

  const api = {
    getRows: () => mergeRows(current().map(r => ({ ...r, count: Number.isFinite(r.count) ? r.count : 0 }))),
    setRows(rs) { work = mergeRows(rs).map(r => ({ ...r, text: formatCount(r.count) })); if (!work.length) work.push({ type: 'inf', tier: 'T10', tg: 0, text: '' }); renderRows(); },
    validate() {
      const errs = [];
      work.forEach(r => { if (r.text.trim() && !Number.isFinite(parseCount(r.text))) errs.push(`Can't read count "${r.text}"`); });
      if (!api.getRows().length) errs.push('Add at least one troop row with a count.');
      return errs;
    },
  };
  renderRows();
  return api;
}
