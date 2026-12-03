// Player page: event info + countdown, registration, roster, published plan ("your assignments").
import {
  getActiveEvent, getEvent, onEventChange, upsertPlayer, removePlayer, hashPin, normName,
  getMine, rememberMine, forgetMine, findPlayerByNamePin, profileSummary, AUTO_RUN_LEAD_MS, MODE,
} from './store.js';
import { ALLIANCE_NAME } from '../../../assets/js/site.js';
import { esc, $, fmtDateTime, fmtCountdown, statusBadge, demoBanner, toast, loadOptimizer, disclosure } from './ui-common.js';
import { mountGuide } from './ui-guide.js';
import { mountPlayerForm } from './ui-player-form.js';
import { renderAssignments, renderAllocationTable, renderHq, renderSummary, citiesSurviving } from './ui-allocation.js';
import { totalsByType, formatShort, formatCount, describeRows } from './troops.js';

const app = $('#app');
const state = { event: null, players: [], allocation: null, meMode: 'auto', lookupId: null, explain: null };

boot().catch(err => {
  console.error(err);
  app.innerHTML = `<div class="alert alert-error">Could not load the planner: ${esc(err?.message || err)}</div>`;
});

async function boot() {
  app.innerHTML = '<p><span class="spinner"></span> Loading…</p>';
  const opt = await loadOptimizer();
  state.explain = opt?.explain || null;

  const qid = new URLSearchParams(location.search).get('event');
  const ev = qid ? await getEvent(qid) : await getActiveEvent();
  if (!ev) {
    app.innerHTML = `${demoBanner()}
      <h1>Viking Vengeance planner</h1>
      <div class="card"><p>No Viking Vengeance event has been set up yet. An officer creates it on the
      <a href="admin.html">admin page</a>${MODE === 'demo' ? ' (demo password: <code>admin</code>)' : ''}.</p></div>
      <section id="guide" style="margin-top:var(--space-5)"></section>`;
    mountGuide($('#guide'), 'player');
    return;
  }
  state.event = ev;
  document.title = `${ev.title} — ${ALLIANCE_NAME}`;
  app.innerHTML = `${demoBanner()}
    <section id="ev-head" class="stack-sm"></section>
    <section id="guide" style="margin-top:var(--space-4)"></section>
    <section id="plan" class="stack" style="margin-top:var(--space-5)"></section>
    <section id="me" class="stack" style="margin-top:var(--space-5)"></section>
    <section id="roster" class="stack-sm" style="margin-top:var(--space-5)"></section>`;
  mountGuide($('#guide'), 'player');
  renderAll();
  onEventChange(ev.id, snap => {
    if (snap.event) state.event = snap.event;
    state.players = snap.players || [];
    state.allocation = snap.allocation || null;
    renderAll();
  });
  setInterval(() => {
    const el = $('[data-countdown]');
    if (el && state.event) el.textContent = fmtCountdown(state.event.startsAt);
  }, 1000);
}

const myId = () => getMine(state.event.id)?.playerId || null;
const myPlayer = () => state.players.find(p => p.id === myId()) || null;

function renderAll() {
  renderHead();
  renderPlan();
  if (state.meMode !== 'form' && state.meMode !== 'find') renderMe();
  renderRoster();
}

function renderHead() {
  const ev = state.event;
  const autoAt = ev.startsAt - AUTO_RUN_LEAD_MS;
  $('#ev-head').innerHTML = `
    <div class="row row-between"><h1 style="margin:0">${esc(ev.title)}</h1>${statusBadge(ev.status)}</div>
    <div class="stat-grid">
      <div class="stat"><div class="stat-label">Difficulty</div><div class="stat-value">${esc(ev.difficulty)}</div></div>
      <div class="stat"><div class="stat-label">Starts (your time)</div><div class="stat-value" style="font-size:1.05rem">${esc(fmtDateTime(ev.startsAt))}</div></div>
      <div class="stat"><div class="stat-label">Countdown</div><div class="stat-value" data-countdown>${esc(fmtCountdown(ev.startsAt))}</div></div>
      <div class="stat"><div class="stat-label">Registered</div><div class="stat-value">${state.players.length}</div></div>
    </div>
    ${state.allocation ? '' : `<p class="muted small">The march plan is made automatically about one hour before the start (${esc(fmtDateTime(autoAt))}). Register before then${ev.status === 'open' ? '' : ' — registration is currently closed'}.</p>`}`;
}

function renderPlan() {
  const el = $('#plan');
  const alloc = state.allocation;
  if (!alloc) { el.innerHTML = ''; return; }
  const me = myId();
  const inPlan = me && (alloc.players || []).some(p => p.playerId === me);
  const options = [...state.players].sort((a, b) => a.name.localeCompare(b.name))
    .map(p => `<option value="${esc(p.id)}"${p.id === state.lookupId ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
  const t = alloc.totals || {};
  const total = t.citiesTotal ?? (alloc.cities || []).length;
  const hq = alloc.hq || {};
  const hqWord = w => (hq[`holds${w}`] == null ? '—' : hq[`holds${w}`] ? '<span class="text-ok">holds</span>' : '<span class="text-bad">falls</span>');
  const hqCount = w => (hq[`wave${w}`] || []).length;
  const myName = me && myPlayer() ? myPlayer().name : '';
  el.innerHTML = `
    <h2 style="margin:0">March plan</h2>
    ${me && myPlayer() ? (inPlan ? renderAssignments(alloc, me, state.players, state.explain) : '<div class="alert alert-info">You registered after this plan was made, so you have no assignment. Ask an officer to re-run it.</div>') : '<div class="alert alert-info">Pick your name under “Look up anyone\'s instructions” below, or find your entry further down to see your assignments here.</div>'}
    <div class="stack-sm">
      ${disclosure({ key: 'plan-lookup', title: 'Look up anyone\'s instructions', meta: esc(`${state.players.length} players`), open: !!state.lookupId,
        body: `<label for="lookup" class="sr-only">Player</label><select id="lookup"><option value="">— choose a name —</option>${options}</select><div data-lookup-out></div>` })}
      ${disclosure({ key: 'plan-full', title: 'Full plan (all cities)', meta: `${esc(t.citiesHeld ?? '—')}/${esc(total)} held · ${esc(citiesSurviving(alloc))}/${esc(total)} surviving${Number.isFinite(t.expectedAlliancePoints) ? ` · ${esc(formatShort(t.expectedAlliancePoints))} pts` : ''}`,
        body: `${renderSummary(alloc)}${renderAllocationTable(alloc, state.players, { highlight: me })}` })}
      ${disclosure({ key: 'plan-hq', title: 'HQ teams', meta: `W10 ${hqWord(10)} (${hqCount(10)}) · W20 ${hqWord(20)} (${hqCount(20)})${myName && [10, 20].some(w => (hq[`wave${w}`] || []).some(m => m.playerId === me)) ? ' · <span class="text-gold">you\'re in</span>' : ''}`,
        body: renderHq(alloc, state.players, { highlight: me }) })}
    </div>`;
  const out = el.querySelector('[data-lookup-out]');
  const showLookup = id => {
    state.lookupId = id || null;
    out.innerHTML = id ? renderAssignments(alloc, id, state.players, state.explain, { title: `Instructions for ${state.players.find(p => p.id === id)?.name || ''}` }) : '';
  };
  el.querySelector('#lookup').addEventListener('change', e => showLookup(e.target.value));
  if (state.lookupId) showLookup(state.lookupId);
}

function renderMe() {
  const el = $('#me');
  const ev = state.event;
  const me = myPlayer();
  const open = ev.status === 'open';
  if (me) {
    const t = totalsByType(me.troops);
    el.innerHTML = `<div class="card stack-sm" style="border-color:var(--ok)">
      <div class="card-header"><h2 class="card-title text-ok">You're registered</h2><span class="badge badge-ok">${esc(me.name)}</span></div>
      <dl class="small" style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0">
        <dt class="muted">Marches</dt><dd style="margin:0">${esc(me.marchQueue)} × ${esc(formatShort(me.marchSize))} troops</dd>
        <dt class="muted">Troops</dt><dd style="margin:0">${esc(formatCount(t.total))} — ${esc(describeRows(me.troops))}</dd>
        <dt class="muted">Online</dt><dd style="margin:0">${me.online ? 'Yes' : 'No'}</dd>
        <dt class="muted">Personal points</dt><dd style="margin:0">${me.maximizePersonal ? 'Prioritized' : 'Alliance first'}</dd>
        <dt class="muted">HQ marches</dt><dd style="margin:0">${me.hqEligible !== false ? 'Yes' : 'No'}</dd>
        ${me.cityCap ? `<dt class="muted">City capacity</dt><dd style="margin:0">${esc(formatCount(me.cityCap))}</dd>` : ''}
        <dt class="muted">Stats &amp; heroes</dt><dd style="margin:0">${esc(profileSummary(me.profile) || 'not added')}</dd>
      </dl>
      <div class="row">
        ${open ? '<button class="btn btn-secondary btn-sm" data-edit>Edit my entry</button><button class="btn btn-danger btn-sm" data-remove>Remove my entry</button>' : '<span class="small muted">Registration is closed; ask an officer for changes.</span>'}
        <button class="btn btn-ghost btn-sm" data-forget>This isn't me</button>
      </div>
    </div>`;
    el.querySelector('[data-edit]')?.addEventListener('click', () => showForm(me));
    el.querySelector('[data-remove]')?.addEventListener('click', async () => {
      if (!confirm(`Remove ${me.name} from this event?`)) return;
      try {
        await removePlayer(ev.id, me.id, { pinHash: getMine(ev.id)?.pinHash });
        forgetMine(ev.id);
        toast('Your entry was removed.');
        renderMe();
      } catch (e) { toast(e.message, 'error', 6000); }
    });
    el.querySelector('[data-forget]').addEventListener('click', () => { forgetMine(ev.id); renderMe(); renderPlan(); });
    return;
  }
  if (myId() && !state.players.length) { /* still loading */ }
  el.innerHTML = `<div class="card stack-sm">
    <h2 class="card-title">${open ? 'Register for this event' : 'Registration is closed'}</h2>
    <div data-form></div>
    <p class="small"><button class="btn btn-ghost btn-sm" data-find>Already registered (other device)? Find my entry with name + PIN</button></p>
  </div>`;
  if (open) mountForm(el.querySelector('[data-form]'), null);
  el.querySelector('[data-find]').addEventListener('click', showFind);
}

function showForm(player) {
  state.meMode = 'form';
  const el = $('#me');
  el.innerHTML = `<div class="card stack-sm"><h2 class="card-title">${player ? 'Edit my entry' : 'Register'}</h2><div data-form></div></div>`;
  mountForm(el.querySelector('[data-form]'), player, () => { state.meMode = 'auto'; renderMe(); });
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function mountForm(host, player, onCancel) {
  mountPlayerForm(host, {
    player,
    onCancel,
    onSubmit: async ({ player: draft, pin }) => {
      const ev = state.event;
      let saved;
      if (!draft.id) {
        const dup = state.players.find(p => normName(p.name) === normName(draft.name));
        if (dup && !confirm(`Someone named "${dup.name}" is already registered. If that's you, use "Find my entry" instead. Register another entry anyway?`)) return;
        const newPinHash = await hashPin(ev.id, draft.name, pin);
        saved = await upsertPlayer(ev.id, draft, { newPinHash });
        rememberMine(ev.id, { playerId: saved.id, pinHash: newPinHash });
      } else {
        const old = state.players.find(p => p.id === draft.id) || player;
        let proof = getMine(ev.id)?.pinHash || null;
        if (!proof && pin) proof = await hashPin(ev.id, old.name, pin);
        if (!proof) throw new Error('Enter your PIN to save changes.');
        const nameChanged = normName(old.name) !== normName(draft.name);
        if (nameChanged && !pin) throw new Error('Enter your PIN to change your name (the PIN is tied to your name).');
        const newPinHash = pin ? await hashPin(ev.id, draft.name, pin) : null;
        saved = await upsertPlayer(ev.id, draft, { pinHash: proof, newPinHash });
        rememberMine(ev.id, { playerId: saved.id, pinHash: newPinHash || proof });
      }
      upsertLocal(saved);
      state.meMode = 'auto';
      toast("Saved — you're registered!");
      renderAll();
      $('#me').scrollIntoView({ behavior: 'smooth', block: 'start' });
    },
  });
}

function upsertLocal(p) {
  const i = state.players.findIndex(x => x.id === p.id);
  if (i >= 0) state.players[i] = p; else state.players.push(p);
}

function showFind() {
  state.meMode = 'find';
  const el = $('#me');
  el.innerHTML = `<form class="card stack-sm" data-findform autocomplete="off">
    <h2 class="card-title">Find my entry</h2>
    <div class="form-grid">
      <div class="form-row"><label for="f-name">In-game name</label><input id="f-name" name="name" required maxlength="40"></div>
      <div class="form-row"><label for="f-pin">PIN</label><input id="f-pin" name="pin" inputmode="numeric" maxlength="4" required></div>
    </div>
    <div class="alert alert-error" data-err hidden></div>
    <div class="row"><button class="btn btn-primary" type="submit">Find</button><button class="btn btn-ghost" type="button" data-cancel>Cancel</button></div>
  </form>`;
  const f = el.querySelector('form');
  f.querySelector('[data-cancel]').addEventListener('click', () => { state.meMode = 'auto'; renderMe(); });
  f.addEventListener('submit', async e => {
    e.preventDefault();
    const err = f.querySelector('[data-err]');
    err.hidden = true;
    const fd = new FormData(f);
    const btn = f.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      const res = await findPlayerByNamePin(state.event.id, fd.get('name'), fd.get('pin'));
      if (!res) { err.textContent = 'No entry with that name and PIN.'; err.hidden = false; return; }
      rememberMine(state.event.id, { playerId: res.player.id, pinHash: res.pinHash });
      upsertLocal(res.player);
      state.meMode = 'auto';
      toast(`Welcome back, ${res.player.name}!`);
      renderAll();
    } catch (ex) {
      err.textContent = ex.message; err.hidden = false;
    } finally { btn.disabled = false; }
  });
}

function renderRoster() {
  const el = $('#roster');
  const list = [...state.players].sort((a, b) => a.name.localeCompare(b.name));
  const me = myId();
  const total = list.reduce((s, p) => s + totalsByType(p.troops).total, 0);
  el.innerHTML = disclosure({
    key: 'roster', variant: 'card', open: !state.allocation && list.length <= 10,
    title: 'Registered players', meta: esc(`${list.length} · ${formatShort(total)} troops`),
    body: `${list.length ? `<div class="table-wrap"><table class="table table-compact">
      <thead><tr><th>Name</th><th class="num">Troops</th><th class="num">Marches</th><th>Flags</th><th>Stats</th></tr></thead>
      <tbody>${list.map(p => `<tr${p.id === me ? ' style="background:var(--gold-soft)"' : ''}>
        <td><strong>${esc(p.name)}</strong>${p.id === me ? ' <span class="badge badge-frost">you</span>' : ''}</td>
        <td class="num">${esc(formatShort(totalsByType(p.troops).total))}</td>
        <td class="num">${esc(p.marchQueue)} × ${esc(formatShort(p.marchSize))}</td>
        <td>${p.online ? '<span class="badge badge-ok">online</span>' : '<span class="badge badge-muted">offline</span>'}
            ${p.maximizePersonal ? '<span class="badge badge-warn">personal</span>' : ''}</td>
        <td class="small muted">${esc(profileSummary(p.profile) || '—')}</td>
      </tr>`).join('')}</tbody></table></div>` : '<p class="muted">Nobody has registered yet.</p>'}`,
  });
}
