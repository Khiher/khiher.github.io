// Rendering of an Allocation (optimizer output, see docs/CONTRACTS.md). Returns HTML strings; all names escaped.
import { esc, cityBadge } from './ui-common.js';
import { describeRows, totalTroops, formatCount, formatShort } from './troops.js';

export const nameMap = players => new Map((players || []).map(p => [p.id, p.name]));
const nm = (names, id) => (id === 'HQ' ? 'Alliance HQ' : names.get(id) || `(removed player ${String(id).slice(0, 6)})`);
const pts = n => (Number.isFinite(n) ? formatCount(n) : '—');

export function citiesSurviving(alloc) {
  if (Number.isFinite(alloc?.totals?.citiesSurviving)) return alloc.totals.citiesSurviving;
  return (alloc?.cities || []).filter(c => c.holds || c.survives).length;
}

/** Fallback instructions when optimizer.explain() isn't available. */
export function fallbackExplain(alloc, playerId, players) {
  const names = nameMap(players);
  const me = (alloc?.players || []).find(p => p.playerId === playerId);
  if (!me) return ['You are not part of this plan (registered after it was made?). Ask an officer.'];
  const lines = [];
  (me.marches || []).forEach((m, i) => {
    lines.push(`March ${i + 1}: send ${describeRows(m.troops)} (${formatCount(totalTroops(m.troops))} troops) to ${m.to === 'HQ' ? 'the alliance HQ' : `${nm(names, m.to)}'s city`}.`);
  });
  if (!(me.marches || []).length) lines.push('No outgoing marches for you.');
  if ((me.keepHome || []).length) lines.push(`Keep at home: ${describeRows(me.keepHome)}.`);
  for (const n of me.notes || []) lines.push(n);
  if (Number.isFinite(me.expectedPoints)) lines.push(`Expected personal points: ${formatCount(me.expectedPoints)}.`);
  return lines;
}

export function explainLines(alloc, playerId, players, explainFn) {
  if (explainFn) {
    try {
      const out = explainFn(alloc, playerId);
      if (Array.isArray(out) && out.length) return out;
    } catch (e) { console.warn('[vikings] explain() failed', e); }
  }
  return fallbackExplain(alloc, playerId, players);
}

export function renderAssignments(alloc, playerId, players, explainFn, { title = 'Your assignments' } = {}) {
  const lines = explainLines(alloc, playerId, players, explainFn);
  return `<div class="card stack-sm" style="border-color:var(--gold)">
    <h3 class="card-title text-gold">${esc(title)}</h3>
    <ol class="assignments" style="margin:0;padding-left:1.3em;font-size:1.05rem;line-height:1.55">
      ${lines.map(l => `<li>${esc(l)}</li>`).join('')}
    </ol>
  </div>`;
}

export function renderSummary(alloc) {
  const t = alloc?.totals || {};
  const total = t.citiesTotal ?? (alloc?.cities || []).length;
  const hq = alloc?.hq || {};
  const hqTxt = w => (hq[`holds${w}`] == null ? '—' : hq[`holds${w}`] ? '<span class="text-ok">holds</span>' : '<span class="text-bad">falls</span>');
  const warnings = t.warnings || [];
  return `<div class="stack-sm">
    <div class="stat-grid">
      <div class="stat"><div class="stat-label">Cities fully held (100% kills)</div><div class="stat-value">${esc(t.citiesHeld ?? '—')} / ${esc(total)}</div></div>
      <div class="stat"><div class="stat-label">Cities surviving</div><div class="stat-value">${esc(citiesSurviving(alloc))} / ${esc(total)}</div><div class="stat-sub">≥50% killed every wave</div></div>
      <div class="stat"><div class="stat-label">Expected alliance points</div><div class="stat-value">${esc(Number.isFinite(t.expectedAlliancePoints) ? formatShort(t.expectedAlliancePoints) : '—')}</div></div>
      <div class="stat"><div class="stat-label">HQ wave 10 / 20</div><div class="stat-value" style="font-size:1.1rem">${hqTxt(10)} / ${hqTxt(20)}</div></div>
    </div>
    ${warnings.length ? `<div class="alert alert-warn"><strong>Warnings</strong><ul style="margin:4px 0 0;padding-left:1.2em">${warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></div>` : ''}
    <p class="small muted">Plan made ${esc(alloc?.createdAt ? new Date(alloc.createdAt).toLocaleString() : '—')} (${esc(alloc?.trigger === 'auto' ? 'automatic run' : 'run by an officer')}), difficulty ${esc(alloc?.difficulty ?? '—')}.</p>
  </div>`;
}

export function renderAllocationTable(alloc, players, { highlight } = {}) {
  const names = nameMap(players);
  const cities = [...(alloc?.cities || [])].sort((a, b) => nm(names, a.ownerId).localeCompare(nm(names, b.ownerId)));
  if (!cities.length) return '<p class="muted">No cities in this plan.</p>';
  const rows = cities.map(c => {
    const reinf = (c.reinforcers || []).map(r => `<li${r.playerId === highlight ? ' class="text-gold"' : ''}><strong>${esc(nm(names, r.playerId))}</strong> — ${esc(formatShort(totalTroops(r.march)))} <span class="muted small">(${esc(describeRows(r.march))})</span></li>`).join('');
    const home = (c.keepHome || []).length ? `<div class="small muted">Owner keeps home: ${esc(describeRows(c.keepHome))}</div>` : '';
    return `<tr${c.ownerId === highlight ? ' style="background:var(--gold-soft)"' : ''}>
      <td><strong>${esc(nm(names, c.ownerId))}</strong><div>${cityBadge(c)}</div></td>
      <td>${reinf ? `<ul style="margin:0;padding-left:1.1em">${reinf}</ul>` : '<span class="muted">none</span>'}${home}</td>
      <td class="num">${esc(Number.isFinite(c.value) ? formatShort(c.value) : '—')}<div class="small muted">need ${esc(Number.isFinite(c.required) ? formatShort(c.required) : '—')}</div></td>
      <td class="num">${esc(pts(c.expectedPoints))}</td>
    </tr>`;
  }).join('');
  return `<div class="table-wrap"><table class="table table-compact">
    <thead><tr><th>City</th><th>Reinforcers (troops)</th><th class="num">Value</th><th class="num">Exp. points</th></tr></thead>
    <tbody>${rows}</tbody></table></div>
    <p class="help">Value = defensive strength in T10-equivalent troops; "need" = what the worst-case model requires.</p>`;
}

export function renderHq(alloc, players, { highlight } = {}) {
  const names = nameMap(players);
  const hq = alloc?.hq || {};
  const team = (w) => {
    const list = hq[`wave${w}`] || [];
    const held = hq[`holds${w}`];
    return `<div class="card stack-sm">
      <div class="card-header"><h4 class="card-title">King wave ${w}</h4>${held == null ? '' : held ? '<span class="badge badge-ok">Holds</span>' : '<span class="badge badge-bad">Falls</span>'}</div>
      ${list.length ? `<ol style="margin:0;padding-left:1.3em">${list.map(m => `<li${m.playerId === highlight ? ' class="text-gold"' : ''}><strong>${esc(nm(names, m.playerId))}</strong> — ${esc(formatShort(totalTroops(m.march)))} <span class="muted small">(${esc(describeRows(m.march))})</span></li>`).join('')}</ol>` : '<p class="muted">No HQ marches assigned.</p>'}
      <p class="small muted">${list.length} march${list.length === 1 ? '' : 'es'} · ${esc(formatShort(list.reduce((s, m) => s + totalTroops(m.march), 0)))} troops</p>
    </div>`;
  };
  return `<div class="card-grid">${team(10)}${team(20)}</div>`;
}
