// Admin page: sign in, create/edit events, manage players, run + publish the optimizer.
// Also the client-side fallback auto-run: while an admin has this page open, from startsAt - 60 min
// (until startsAt + 2 h) an event without an allocation is optimized and published automatically.
import {
  MODE, adminSignIn, adminSignOut, currentAdmin, listEvents, getEvent, createEvent, updateEvent, deleteEvent,
  listPlayers, upsertPlayer, removePlayer, saveAllocation, getAllocation, onEventChange, hashPin, pickActiveEvent,
  profileSummary, DEFAULT_ASSUMPTIONS, EVENT_STATUSES, AUTO_RUN_LEAD_MS, AUTO_RUN_WINDOW_MS,
} from './store.js';
import { VV } from '../data/vv-levels.js';
import {
  esc, $, fmtDateTime, fmtCountdown, toLocalInput, fromLocalInput, statusBadge, demoBanner, toast, openModal,
  download, loadOptimizer, loadGarrison, disclosure, disclosureState,
} from './ui-common.js';
import { mountGuide } from './ui-guide.js';
import { mountPlayerForm } from './ui-player-form.js';
import { renderSummary, renderAllocationTable, renderHq } from './ui-allocation.js';
import { totalsByType, formatShort, formatCount, describeRows } from './troops.js';

const app = $('#app');
const state = {
  admin: null, events: [], event: null, players: [], allocation: null,
  preview: null, running: false, autoTried: new Set(), unsub: null, editingNew: false,
  sample: null, // { eventId, title, expect } of the last sample dataset loaded (testing aid)
};

boot().catch(err => {
  console.error(err);
  app.innerHTML = `<div class="alert alert-error">Could not load the admin page: ${esc(err?.message || err)}</div>`;
});

async function boot() {
  app.innerHTML = '<p><span class="spinner"></span> Loading…</p>';
  state.admin = await currentAdmin();
  if (!state.admin) return renderSignIn();
  await loadEvents();
  renderShell();
  setInterval(checkAutoRun, 30_000);
  setInterval(() => { const el = $('[data-autorun]'); if (el) el.innerHTML = autoRunText(); }, 1000);
  checkAutoRun();
}

// ------------------------------------------------------------------ sign in

function renderSignIn() {
  app.innerHTML = `${demoBanner()}
    <form class="card stack-sm container-narrow" style="margin-inline:auto;max-width:440px" autocomplete="on">
      <h1 class="card-title">Admin sign in</h1>
      ${MODE === 'demo'
        ? '<p class="help">Demo mode: the password is <code>admin</code>.</p>'
        : `<div class="form-row"><label for="a-email">Email</label><input id="a-email" name="email" type="email" required autocomplete="username"></div>`}
      <div class="form-row"><label for="a-pass">Password</label><input id="a-pass" name="password" type="password" required autocomplete="current-password"></div>
      <div class="alert alert-error" data-err hidden></div>
      <button class="btn btn-primary" type="submit">Sign in</button>
    </form>`;
  const f = app.querySelector('form');
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(f);
    const err = f.querySelector('[data-err]');
    err.hidden = true;
    try {
      state.admin = await adminSignIn(String(fd.get('email') || ''), String(fd.get('password') || ''));
      boot();
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });
}

// ------------------------------------------------------------------ data

async function loadEvents(selectId) {
  state.events = await listEvents();
  const qid = selectId || new URLSearchParams(location.search).get('event') || state.event?.id;
  const ev = (qid && state.events.find(e => e.id === qid)) || pickActiveEvent(state.events);
  await selectEvent(ev || null);
}

async function selectEvent(ev) {
  if (state.unsub) { state.unsub(); state.unsub = null; }
  state.event = ev;
  state.preview = null;
  state.players = ev ? await listPlayers(ev.id) : [];
  state.allocation = ev ? await getAllocation(ev.id) : null;
  if (ev) {
    state.unsub = onEventChange(ev.id, snap => {
      if (!state.event || state.event.id !== ev.id) return;
      if (snap.event) state.event = snap.event;
      state.players = snap.players || [];
      state.allocation = snap.allocation || null;
      renderPlayers();
      renderOptimize();
      renderEventBar();
    });
  }
}

// ------------------------------------------------------------------ layout

function renderShell() {
  app.innerHTML = `${demoBanner()}
    <div class="row row-between"><h1 style="margin:0">Viking Vengeance admin</h1>
      <div class="row small"><span class="muted">Signed in as ${esc(state.admin.email || 'admin')}</span>
      <button class="btn btn-ghost btn-sm" data-signout>Sign out</button></div></div>
    <section id="guide" style="margin-top:var(--space-4)"></section>
    <section id="evbar" style="margin-top:var(--space-4)"></section>
    <section id="evedit" style="margin-top:var(--space-4)"></section>
    <section id="opt" style="margin-top:var(--space-5)"></section>
    <section id="players" style="margin-top:var(--space-5)"></section>`;
  app.querySelector('[data-signout]').addEventListener('click', async () => { await adminSignOut(); location.reload(); });
  mountGuide($('#guide'), 'admin');
  renderAll();
}

function renderAll() {
  renderEventBar();
  renderEventEditor();
  renderOptimize();
  renderPlayers();
}

function renderEventBar() {
  const el = $('#evbar');
  if (!el) return;
  const opts = state.events.map(e => `<option value="${esc(e.id)}"${e.id === state.event?.id ? ' selected' : ''}>${esc(e.title)} · ${esc(new Date(e.startsAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))} (${esc(e.status)})</option>`).join('');
  el.innerHTML = `<div class="card row">
    <label for="evsel" class="small muted">Event</label>
    <select id="evsel" class="grow" ${state.events.length ? '' : 'disabled'}>${opts || '<option>No events yet</option>'}</select>
    ${state.event ? statusBadge(state.event.status) : ''}
    <button class="btn btn-primary btn-sm" data-new>+ New event</button>
    ${state.event ? `<a class="btn btn-ghost btn-sm" href="./?event=${encodeURIComponent(state.event.id)}">Player view</a>` : ''}
  </div>`;
  el.querySelector('#evsel').addEventListener('change', async e => {
    await selectEvent(state.events.find(x => x.id === e.target.value));
    state.editingNew = false;
    renderAll();
  });
  el.querySelector('[data-new]').addEventListener('click', () => { state.editingNew = true; renderEventEditor(); });
}

// ------------------------------------------------------------------ event editor

function defaultEvent() {
  const start = new Date(Date.now() + 24 * 3600e3);
  start.setMinutes(0, 0, 0);
  return {
    title: `Viking Vengeance — ${start.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`,
    difficulty: state.events[0]?.difficulty || 10,
    startsAt: start.getTime(), status: 'open', assumptions: { ...DEFAULT_ASSUMPTIONS },
  };
}

function renderEventEditor() {
  const el = $('#evedit');
  const isNew = state.editingNew || !state.event;
  const ev = isNew ? defaultEvent() : state.event;
  const a = { ...DEFAULT_ASSUMPTIONS, ...(ev.assumptions || {}) };
  const sel = (name, values, cur, labels = values) => `<select name="${name}" id="e-${name}">${values.map((v, i) => `<option value="${esc(v)}"${String(v) === String(cur) ? ' selected' : ''}>${esc(labels[i])}</option>`).join('')}</select>`;
  const custom = Object.keys(DEFAULT_ASSUMPTIONS).some(k => String(DEFAULT_ASSUMPTIONS[k]) !== String(a[k]));
  const evMeta = isNew ? '' : `difficulty ${esc(ev.difficulty)} · ${esc(new Date(ev.startsAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}`;
  const assumptionsMeta = `${custom ? '<span class="text-warn">custom</span>' : 'worst case'} · through wave ${esc(a.throughWave)} · ×${esc(a.safetyMargin)} · HQ ${esc(a.hqMarches)}`;
  const discKey = isNew ? '' : `evedit-${ev.id}`;
  const isOpen = isNew || (discKey && disclosureState(discKey)) || false;
  el.innerHTML = `<details class="disclosure disclosure-card"${discKey ? ` data-disc="${esc(discKey)}"` : ''}${isOpen ? ' open' : ''}>
    <summary><span class="disclosure-title">${isNew ? 'Create a new event' : 'Event settings'}</span>${isNew ? '' : `<span class="disclosure-meta">${evMeta}</span>`}</summary>
    <div class="disclosure-body">
    <form class="stack" novalidate>
      <div class="form-grid">
        <div class="form-row"><label for="e-title">Title</label><input id="e-title" name="title" maxlength="120" value="${esc(ev.title)}"></div>
        <div class="form-row"><label for="e-startsAt">Start (your local time)</label>
          <input id="e-startsAt" name="startsAt" type="datetime-local" value="${esc(toLocalInput(ev.startsAt))}" required>
          <p class="help">Auto-optimization runs 60 minutes before this.</p></div>
        <div class="form-row"><label for="e-difficulty">Difficulty</label>${sel('difficulty', Array.from({ length: 20 }, (_, i) => i + 1), ev.difficulty)}
          <div class="help" data-diffinfo></div></div>
        <div class="form-row"><label for="e-status">Status</label>${sel('status', EVENT_STATUSES, ev.status, ['open — players can register/edit', 'locked — roster frozen', 'optimized — plan published', 'done — finished'])}</div>
      </div>
      <details class="disclosure" data-disc="assumptions"${disclosureState('assumptions') ? ' open' : ''}>
        <summary><span class="disclosure-title">Assumptions</span><span class="disclosure-meta">${assumptionsMeta}</span></summary>
        <div class="disclosure-body">
        <p class="help" style="margin:0">Worst case by default: the worst Viking troop mix each wave, no healing, no reinforcer heroes. Change only if you know why.</p>
        <div class="form-grid form-grid-3">
          <div class="form-row"><label for="e-throughWave">Survive through wave</label><input id="e-throughWave" name="throughWave" type="number" min="1" max="20" value="${esc(a.throughWave)}"></div>
          <div class="form-row"><label for="e-safetyMargin">Safety margin (×)</label><input id="e-safetyMargin" name="safetyMargin" type="number" min="0.5" max="5" step="0.05" value="${esc(a.safetyMargin)}"></div>
          <div class="form-row"><label for="e-hqMarches">HQ max marches</label><input id="e-hqMarches" name="hqMarches" type="number" min="1" max="50" value="${esc(a.hqMarches)}"></div>
          <div class="form-row"><label for="e-vikingStatPct">Viking stat bonus %</label><input id="e-vikingStatPct" name="vikingStatPct" type="number" step="1" value="${esc(a.vikingStatPct)}"></div>
          <div class="form-row"><label for="e-defenderStatPct">Defender stat bonus %</label><input id="e-defenderStatPct" name="defenderStatPct" type="number" step="1" value="${esc(a.defenderStatPct)}"><p class="help">Only for players without a stats profile.</p></div>
          <div class="form-row"><label for="e-targetRule">Planning target</label>${sel('targetRule', ['kill100', 'kill50'], a.targetRule, ['Destroy 100% of every wave (max points)', 'Kill ≥50% of every wave'])}</div>
          <div class="form-row"><label for="e-successRule">Survival rule</label>${sel('successRule', ['kill50', 'win'], a.successRule, ['≥50% killed (game rule)', 'Garrison must win outright'])}</div>
        </div>
        <label class="check"><input type="checkbox" name="assumeAllOnline"${a.assumeAllOnline ? ' checked' : ''}> Assume every city is hit by Hero waves (7/14/17), even offline members</label>
        <label class="check"><input type="checkbox" name="useOwnerProfile"${a.useOwnerProfile ? ' checked' : ''}> Use the city owner's stats &amp; Guard Station heroes (from their screenshot) for their city</label>
        </div>
      </details>
      <div class="row">
        <button class="btn btn-primary" type="submit">${isNew ? 'Create event' : 'Save event'}</button>
        ${isNew && state.event ? '<button class="btn btn-ghost" type="button" data-cancel>Cancel</button>' : ''}
        ${!isNew ? '<button class="btn btn-danger btn-sm" type="button" data-delete style="margin-left:auto">Delete event</button>' : ''}
      </div>
    </form></div></details>`;
  const f = el.querySelector('form');
  const diffInfo = f.querySelector('[data-diffinfo]');
  const updateInfo = () => showDifficultyInfo(diffInfo, Number(f.elements.difficulty.value), readAssumptions(f));
  f.elements.difficulty.addEventListener('change', updateInfo);
  ['throughWave', 'safetyMargin', 'vikingStatPct', 'defenderStatPct', 'targetRule', 'successRule', 'assumeAllOnline'].forEach(n => f.elements[n].addEventListener('change', updateInfo));
  updateInfo();
  f.querySelector('[data-cancel]')?.addEventListener('click', () => { state.editingNew = false; renderEventEditor(); });
  f.querySelector('[data-delete]')?.addEventListener('click', async () => {
    if (!confirm(`Delete "${ev.title}" with its ${state.players.length} players and plan? This cannot be undone.`)) return;
    try { await deleteEvent(ev.id); toast('Event deleted.'); state.event = null; await loadEvents(); renderAll(); } catch (e) { toast(e.message, 'error', 6000); }
  });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const startsAt = fromLocalInput(f.elements.startsAt.value);
    if (!Number.isFinite(startsAt)) return toast('Pick a start date and time.', 'error');
    const data = { title: f.elements.title.value.trim() || defaultEvent().title, difficulty: Number(f.elements.difficulty.value), startsAt, status: f.elements.status.value, assumptions: readAssumptions(f) };
    try {
      const saved = isNew ? await createEvent(data) : await updateEvent(ev.id, data);
      toast(isNew ? 'Event created.' : 'Event saved.');
      state.editingNew = false;
      await loadEvents(saved.id);
      renderAll();
      checkAutoRun();
    } catch (ex) { toast(ex.message, 'error', 6000); }
  });
}

function readAssumptions(f) {
  return {
    throughWave: Number(f.elements.throughWave.value), safetyMargin: Number(f.elements.safetyMargin.value), hqMarches: Number(f.elements.hqMarches.value),
    vikingStatPct: Number(f.elements.vikingStatPct.value), defenderStatPct: Number(f.elements.defenderStatPct.value),
    targetRule: f.elements.targetRule.value, successRule: f.elements.successRule.value,
    assumeAllOnline: f.elements.assumeAllOnline.checked, useOwnerProfile: f.elements.useOwnerProfile.checked,
  };
}

let infoSeq = 0;
function showDifficultyInfo(el, difficulty, assumptions) {
  const lvl = VV.levels[difficulty - 1];
  const w19 = lvl?.waves.find(w => w.wave === 19);
  const w20 = lvl?.waves.find(w => w.wave === 20);
  const base = w19 ? `Wave 19: <strong>${esc(formatCount(w19.troops))}</strong> Vikings (${esc(w19.troop_tier)})${w20 ? ` · King wave 20: ${esc(formatCount(w20.troops))} (${esc(w20.troop_tier)})` : ''}` : 'No wave data.';
  el.innerHTML = `${base}<br><span data-req><span class="spinner" aria-hidden="true"></span> computing per-city requirement…</span>`;
  const seq = ++infoSeq;
  setTimeout(async () => {
    const g = await loadGarrison();
    if (seq !== infoSeq) return;
    const req = el.querySelector('[data-req]');
    if (!req) return;
    if (!g?.requiredValue) { req.textContent = 'Per-city requirement unavailable (garrison.js not loaded).'; return; }
    try {
      const v = g.requiredValue(difficulty, assumptions);
      if (seq === infoSeq) req.innerHTML = `Each city needs ≈ <strong>${esc(formatShort(v))}</strong> T10-equivalent troops (through wave ${esc(assumptions.throughWave)}, incl. safety margin).`;
    } catch (e) { req.textContent = `Requirement: ${e.message}`; }
  }, 30);
}

// ------------------------------------------------------------------ optimization

function autoRunText() {
  const ev = state.event;
  if (!ev) return '';
  const at = ev.startsAt - AUTO_RUN_LEAD_MS;
  if (state.allocation) return `Plan published ${esc(new Date(state.allocation.createdAt).toLocaleString())} (${esc(state.allocation.trigger)}).`;
  const now = Date.now();
  if (now < at) return `Auto-run scheduled for <strong>${esc(fmtDateTime(at))}</strong> (in ${esc(fmtCountdown(at, now))}). GitHub's scheduler may run it 5–15 min late; keeping this page open also triggers it.`;
  if (now < ev.startsAt + AUTO_RUN_WINDOW_MS) return 'Auto-run window is open — the plan will be generated now if none exists.';
  return 'Auto-run window has passed.';
}

function renderOptimize() {
  const el = $('#opt');
  if (!el) return;
  const ev = state.event;
  if (!ev) { el.innerHTML = ''; return; }
  const pv = state.preview;
  el.innerHTML = `<div class="card stack">
    <div class="card-header"><h2 class="card-title">Optimization</h2>
      <button class="btn btn-primary" data-run ${state.running || !state.players.length ? 'disabled' : ''}>${state.running ? '<span class="spinner"></span> Optimizing…' : 'Run optimization now'}</button></div>
    <p class="small" data-autorun>${autoRunText()}</p>
    ${!state.players.length ? '<p class="muted">Add players first.</p>' : ''}
    ${pv ? `<div class="stack" style="border:1px dashed var(--gold);border-radius:var(--radius);padding:var(--space-3)">
        <div class="row row-between"><h3 style="margin:0">Preview (not published)</h3>
          <div class="row"><button class="btn btn-primary" data-publish>Publish allocation</button><button class="btn btn-ghost" data-discard>Discard</button></div></div>
        ${renderSummary(pv)}
        ${sampleExpectHtml()}
        ${detailsBlock(pv, 'preview')}
      </div>` : ''}
    ${state.allocation ? `<div class="stack"><h3 style="margin:0">Published plan</h3>${renderSummary(state.allocation)}
        ${pv ? '' : sampleExpectHtml()}
        ${detailsBlock(state.allocation, 'published')}</div>` : ''}
    ${!pv && !state.allocation ? sampleExpectHtml() : ''}
  </div>`;
  el.querySelector('[data-run]')?.addEventListener('click', async () => {
    try { state.preview = await runOptimizer('manual'); toast('Optimization finished — review and publish.', 'info'); } catch (e) { toast(e.message, 'error', 8000); }
    renderOptimize();
  });
  el.querySelector('[data-discard]')?.addEventListener('click', () => { state.preview = null; renderOptimize(); });
  el.querySelector('[data-publish]')?.addEventListener('click', async () => {
    try {
      await publish(state.preview, 'manual');
      state.preview = null;
      toast('Allocation published — players can see their assignments.');
      renderAll();
    } catch (e) { toast(e.message, 'error', 8000); }
  });
}

/** Collapsed "Cities & HQ teams" section; the summary line keeps the key numbers visible. */
function detailsBlock(alloc, which) {
  const cities = alloc.cities || [];
  const held = cities.filter(c => c.holds).length;
  const falls = cities.filter(c => !c.holds && !c.survives).length;
  const hq = alloc.hq || {};
  const hqTxt = w => (hq[`holds${w}`] == null ? '—' : hq[`holds${w}`] ? '<span class="text-ok">✓</span>' : '<span class="text-bad">✗</span>');
  const meta = `${held}/${cities.length} hold 100%${falls ? ` · <span class="text-bad">${falls} fall</span>` : ''} · HQ W10 ${hqTxt(10)} W20 ${hqTxt(20)}`;
  return disclosure({ key: `alloc-${which}`, title: 'Cities &amp; HQ teams', meta, body: `${renderAllocationTable(alloc, state.players)}${renderHq(alloc, state.players)}` });
}

/** What the loaded sample dataset expects, to compare against the plan (testing aid). */
function sampleExpectHtml() {
  const smp = state.sample;
  if (!smp || smp.eventId !== state.event?.id || smp.expect == null || smp.expect === '') return '';
  const e = smp.expect;
  let body;
  if (typeof e === 'string') body = `<p style="margin:0;white-space:pre-line">${esc(e)}</p>`;
  else if (Array.isArray(e)) body = `<ul style="margin:0;padding-left:1.2em">${e.map(x => `<li>${esc(typeof x === 'string' ? x : JSON.stringify(x))}</li>`).join('')}</ul>`;
  else body = `<ul style="margin:0;padding-left:1.2em">${Object.entries(e).map(([k, v]) => `<li><strong>${esc(k)}</strong>: ${esc(typeof v === 'string' ? v : JSON.stringify(v))}</li>`).join('')}</ul>`;
  return `<div class="alert alert-info small stack-sm"><strong>Sample “${esc(smp.title)}” expects:</strong>${body}</div>`;
}

/** Runs optimize() after letting the UI paint a spinner. Resolves with a complete Allocation. */
async function runOptimizer(trigger) {
  const ev = state.event;
  const mod = await loadOptimizer();
  if (!mod?.optimize) throw new Error('optimizer.js is not available yet.');
  state.running = true;
  renderOptimize();
  await new Promise(r => setTimeout(r, 50)); // let the spinner paint (optimize() is synchronous)
  try {
    const players = await listPlayers(ev.id);
    const t0 = performance.now();
    const result = mod.optimize(players, ev);
    console.info(`[vikings] optimize: ${players.length} players in ${Math.round(performance.now() - t0)} ms`);
    return {
      ...result,
      eventId: ev.id, createdAt: Date.now(), trigger,
      difficulty: result.difficulty ?? ev.difficulty, assumptions: result.assumptions ?? ev.assumptions,
    };
  } finally {
    state.running = false;
  }
}

async function publish(alloc, trigger) {
  const ev = state.event;
  await saveAllocation(ev.id, { ...alloc, trigger });
  if (ev.status === 'open' || ev.status === 'locked') await updateEvent(ev.id, { status: 'optimized' });
  state.allocation = { ...alloc, trigger };
  state.event = (await getEvent(ev.id)) || ev;
  state.events = await listEvents();
}

/** Client-side fallback for the scheduled GitHub Action. */
async function checkAutoRun() {
  const ev = state.event;
  if (!state.admin || !ev || state.running || state.allocation) return;
  if (!['open', 'locked'].includes(ev.status)) return;
  const now = Date.now();
  if (now < ev.startsAt - AUTO_RUN_LEAD_MS || now >= ev.startsAt + AUTO_RUN_WINDOW_MS) return;
  if (state.autoTried.has(ev.id) || !state.players.length) return;
  state.autoTried.add(ev.id);
  try {
    if (await getAllocation(ev.id)) return; // someone else (GitHub Action / other admin) was faster
    const alloc = await runOptimizer('auto');
    if (await getAllocation(ev.id)) return;
    await publish(alloc, 'auto');
    toast('Auto-run: allocation generated and published.', 'ok', 8000);
    renderAll();
  } catch (e) {
    console.error(e);
    toast(`Auto-run failed: ${e.message}`, 'error', 8000);
    renderOptimize();
  }
}

// ------------------------------------------------------------------ players

function renderPlayers() {
  const el = $('#players');
  if (!el) return;
  const ev = state.event;
  if (!ev) { el.innerHTML = ''; return; }
  const list = [...state.players].sort((a, b) => a.name.localeCompare(b.name));
  const tot = list.reduce((s, p) => s + totalsByType(p.troops).total, 0);
  el.innerHTML = disclosure({ key: 'players', variant: 'card', open: true, title: 'Players', meta: esc(`${list.length} · ${formatShort(tot)} troops`), body: `
    <div class="row row-between">
      <button class="btn btn-primary btn-sm" data-add>+ Add player</button>
      <details class="disclosure-menu" style="margin-left:auto">
        <summary class="btn btn-secondary btn-sm">More</summary>
        <div class="disclosure-menu-panel">
          <button class="btn btn-ghost btn-sm" data-export-json>Export JSON</button>
          <button class="btn btn-ghost btn-sm" data-export-csv>Export CSV</button>
          <label class="btn btn-ghost btn-sm" style="cursor:pointer">Import JSON<input type="file" accept="application/json,.json" data-import hidden></label>
          <hr>
          <button class="btn btn-ghost btn-sm" data-sample>Load sample dataset <span class="badge badge-muted">for testing</span></button>
        </div>
      </details>
    </div>
    ${list.length ? `<div class="table-wrap"><table class="table table-compact">
      <thead><tr><th>Name</th><th class="num">Troops</th><th class="num">Marches</th><th>Flags</th><th>Stats</th><th>Updated</th><th></th></tr></thead>
      <tbody>${list.map(p => `<tr>
        <td><strong>${esc(p.name)}</strong>${p.notes ? `<div class="small muted">${esc(p.notes)}</div>` : ''}</td>
        <td class="num" title="${esc(describeRows(p.troops))}">${esc(formatShort(totalsByType(p.troops).total))}</td>
        <td class="num">${esc(p.marchQueue)} × ${esc(formatShort(p.marchSize))}</td>
        <td>${p.online ? '<span class="badge badge-ok">online</span>' : '<span class="badge badge-muted">offline</span>'}
          ${p.maximizePersonal ? '<span class="badge badge-warn">personal</span>' : ''}
          ${p.hqEligible === false ? '<span class="badge badge-muted">no HQ</span>' : ''}
          ${p.cityCap ? `<span class="badge badge-frost">cap ${esc(formatShort(p.cityCap))}</span>` : ''}</td>
        <td class="small muted">${esc(profileSummary(p.profile) || '—')}</td>
        <td class="small muted">${esc(p.updatedAt ? new Date(p.updatedAt).toLocaleString() : '')}</td>
        <td class="row" style="flex-wrap:nowrap"><button class="btn btn-ghost btn-sm" data-edit="${esc(p.id)}">Edit</button><button class="btn btn-ghost btn-sm text-bad" data-remove="${esc(p.id)}">Remove</button></td>
      </tr>`).join('')}</tbody></table></div>` : '<p class="muted">No players yet.</p>'}` });
  el.querySelector('[data-add]').addEventListener('click', () => editPlayer(null));
  el.querySelectorAll('[data-edit]').forEach(b => b.addEventListener('click', () => editPlayer(state.players.find(p => p.id === b.dataset.edit))));
  el.querySelectorAll('[data-remove]').forEach(b => b.addEventListener('click', async () => {
    const p = state.players.find(x => x.id === b.dataset.remove);
    if (!p || !confirm(`Remove ${p.name}?`)) return;
    try { await removePlayer(ev.id, p.id); state.players = state.players.filter(x => x.id !== p.id); renderPlayers(); toast(`${p.name} removed.`); } catch (e) { toast(e.message, 'error', 6000); }
  }));
  el.querySelector('[data-export-json]').addEventListener('click', () => {
    download(`${slug(ev.title)}-players.json`, JSON.stringify({ event: ev, players: list }, null, 2));
  });
  el.querySelector('[data-export-csv]').addEventListener('click', () => download(`${slug(ev.title)}-players.csv`, toCsv(list), 'text/csv'));
  el.querySelector('[data-sample]').addEventListener('click', e => { e.target.closest('details').open = false; loadSampleDialog(); });
  el.querySelector('[data-import]').addEventListener('change', async e => {
    const file = e.target.files[0];
    e.target.value = '';
    if (file) await importJson(file);
  });
}

function editPlayer(player) {
  const ev = state.event;
  const m = openModal(player ? `Edit ${player.name}` : 'Add player', { wide: true });
  mountPlayerForm(m.body, {
    player, admin: true,
    submitLabel: player ? 'Save player' : 'Add player',
    onCancel: () => m.close(),
    onSubmit: async ({ player: draft, pin }) => {
      const newPinHash = pin ? await hashPin(ev.id, draft.name, pin) : null;
      const saved = await upsertPlayer(ev.id, draft, { newPinHash });
      const i = state.players.findIndex(p => p.id === saved.id);
      if (i >= 0) state.players[i] = saved; else state.players.push(saved);
      m.close();
      renderPlayers();
      renderOptimize();
      toast(`${saved.name} saved.`);
    },
  });
}

async function importJson(file) {
  const ev = state.event;
  let data;
  try { data = JSON.parse(await file.text()); } catch { return toast('That file is not valid JSON.', 'error'); }
  const players = Array.isArray(data) ? data : Array.isArray(data?.players) ? data.players : null;
  if (!players) return toast('Expected an array of players or { players: [...] }.', 'error', 6000);
  if (!confirm(`Import ${players.length} players into "${ev.title}"? Players with the same id are overwritten.`)) return;
  let ok = 0;
  const fails = [];
  for (const p of players) {
    try { await upsertPlayer(ev.id, { ...p, id: typeof p.id === 'string' ? p.id : '' }); ok++; } catch (e) { fails.push(`${p?.name || '?'}: ${e.message}`); }
  }
  state.players = await listPlayers(ev.id);
  renderPlayers();
  renderOptimize();
  toast(`Imported ${ok} player(s).${fails.length ? ` ${fails.length} failed — see console.` : ''}`, fails.length ? 'warn' : 'ok', 6000);
  if (fails.length) console.warn('[vikings] import failures', fails);
}

// ------------------------------------------------------------------ sample datasets (testing aid)

const SAMPLES_BASE = new URL('../data/samples/', import.meta.url);

async function fetchJson(url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function loadSampleDialog() {
  const ev = state.event;
  if (!ev) return;
  const m = openModal('Load sample dataset (for testing)');
  m.body.innerHTML = '<p><span class="spinner"></span> Loading sample list…</p>';
  let index;
  try {
    index = await fetchJson(new URL('index.json', SAMPLES_BASE));
    if (!Array.isArray(index) || !index.length) throw new Error('empty list');
  } catch (e) {
    m.body.innerHTML = `<div class="alert alert-warn">No sample datasets found (<span class="mono">data/samples/index.json</span>: ${esc(e.message)}).</div>`;
    return;
  }
  index = index.filter(x => x && typeof x.file === 'string');
  m.body.innerHTML = `<form class="stack-sm" novalidate>
    <p class="help" style="margin:0">Fills the current event with made-up players so you can test the optimizer. Works in demo and live mode — don't use it on a real event.</p>
    <div class="form-row"><label for="smp-sel">Dataset</label>
      <select id="smp-sel">${index.map((x, i) => `<option value="${i}">${esc(x.title || x.file)}${x.difficulty ? ` · difficulty ${esc(x.difficulty)}` : ''}</option>`).join('')}</select>
      <p class="help" data-desc></p></div>
    <p class="small" data-count><span class="spinner"></span></p>
    <label class="check"><input type="checkbox" name="replace"> Replace existing players (removes the ${state.players.length} current player${state.players.length === 1 ? '' : 's'})</label>
    <label class="check"><input type="checkbox" name="settings" checked> Also set the event's difficulty &amp; assumptions to the sample's</label>
    <div class="alert alert-error" data-err hidden></div>
    <div class="row"><button class="btn btn-primary" type="submit" disabled>Load players</button><button class="btn btn-ghost" type="button" data-close>Cancel</button></div>
  </form>`;
  const f = m.body.querySelector('form');
  const sel = f.querySelector('#smp-sel');
  const btn = f.querySelector('[type=submit]');
  const err = f.querySelector('[data-err]');
  let data = null, seq = 0;
  const pick = async () => {
    const meta = index[Number(sel.value)];
    f.querySelector('[data-desc]').textContent = meta.description || '';
    const countEl = f.querySelector('[data-count]');
    countEl.innerHTML = '<span class="spinner"></span> Loading…';
    btn.disabled = true; err.hidden = true; data = null;
    const my = ++seq;
    try {
      const d = await fetchJson(new URL(meta.file, SAMPLES_BASE));
      if (my !== seq) return;
      if (!Array.isArray(d?.players)) throw new Error('file has no players array');
      data = d;
      countEl.textContent = `This adds ${d.players.length} players to “${ev.title}”.`;
      btn.disabled = false;
    } catch (e) {
      if (my !== seq) return;
      countEl.textContent = '';
      err.textContent = `Could not load ${meta.file}: ${e.message}`; err.hidden = false;
    }
  };
  sel.addEventListener('change', pick);
  pick();
  f.addEventListener('submit', async e => {
    e.preventDefault();
    if (!data) return;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Loading…';
    try {
      if (f.elements.replace.checked) {
        for (const p of await listPlayers(ev.id)) await removePlayer(ev.id, p.id);
      }
      let ok = 0;
      const fails = [];
      for (const p of data.players) {
        try { await upsertPlayer(ev.id, { ...p, id: typeof p.id === 'string' ? p.id : '' }); ok++; } catch (ex) { fails.push(`${p?.name || '?'}: ${ex.message}`); }
      }
      if (f.elements.settings.checked && (data.difficulty || data.assumptions)) {
        const patch = {};
        if (data.difficulty) patch.difficulty = Number(data.difficulty);
        if (data.assumptions) patch.assumptions = { ...DEFAULT_ASSUMPTIONS, ...data.assumptions };
        await updateEvent(ev.id, patch);
      }
      state.sample = { eventId: ev.id, title: data.title || index[Number(sel.value)].title || 'sample', expect: data.expect ?? null };
      m.close();
      await loadEvents(ev.id);
      renderAll();
      toast(`Loaded ${ok} sample player(s).${fails.length ? ` ${fails.length} failed — see console.` : ''}`, fails.length ? 'warn' : 'ok', 6000);
      if (fails.length) console.warn('[vikings] sample load failures', fails);
    } catch (ex) {
      err.textContent = ex.message; err.hidden = false;
      btn.disabled = false; btn.textContent = 'Load players';
    }
  });
}

const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'event';

function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(players) {
  const head = ['name', 'marchQueue', 'marchSize', 'online', 'maximizePersonal', 'hqEligible', 'cityCap', 'infantry', 'cavalry', 'archer', 'total', 'troops', 'profile', 'notes', 'updatedAt'];
  const rows = players.map(p => {
    const t = totalsByType(p.troops);
    return [p.name, p.marchQueue, p.marchSize, p.online, p.maximizePersonal, p.hqEligible !== false, p.cityCap || '', t.inf, t.cav, t.arc, t.total,
      describeRows(p.troops), profileSummary(p.profile), p.notes || '', p.updatedAt ? new Date(p.updatedAt).toISOString() : ''];
  });
  return [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
}

