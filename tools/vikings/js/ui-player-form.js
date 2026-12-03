// Player registration / edit form, shared by the player page and the admin "edit player" dialog.
import { esc, h, disclosure } from './ui-common.js';
import { mountTroopEditor } from './ui-troops.js';
import { sanitizePlayer, validatePlayer, isValidPin, profileSummary } from './store.js';
import { parseCount, formatCount, formatShort } from './troops.js';

const GROUP_TITLES = { basics: '1. Basics', troops: '2. Troops', stats: '3. Stats &amp; heroes (screenshot)', prefs: '4. Preferences' };
const GROUP_ORDER = ['basics', 'troops', 'stats', 'prefs'];

/**
 * mountPlayerForm(container, {
 *   player?: Player,           // existing entry to edit (omit for a new registration)
 *   admin?: boolean,           // admin editing on behalf of someone: PIN optional
 *   submitLabel?: string,
 *   onSubmit: async ({ player, pin }) => void,   // throw to show an error; pin is '' when left blank
 *   onCancel?: () => void,
 * })
 */
export function mountPlayerForm(container, { player = null, admin = false, submitLabel, onSubmit, onCancel } = {}) {
  const p = player || { name: '', marchQueue: 4, marchSize: 0, troops: [], online: true, maximizePersonal: false, hqEligible: true, cityCap: 0, notes: '', profile: null };
  const editing = !!player?.id;
  let profile = p.profile || null;
  const pinHelp = admin
    ? 'Optional: set a 4-digit PIN so the player can edit this entry themselves.'
    : editing
      ? 'Only needed if you change your name or want a new PIN. Leave blank to keep your PIN.'
      : 'Choose 4 digits. With your name + PIN you can edit your entry from any device. Don\'t reuse a real PIN.';

  container.innerHTML = '';
  // The form is split into collapsible groups (<details class="disclosure">); each summary line shows
  // a live status (✓ / counts). The first incomplete group opens by default.
  const group = (key, title, body, next) => disclosure({
    title, meta: `<span data-meta="${key}"></span>`, attrs: `data-group="${key}"`,
    body: `${body}${next ? `<div class="row row-end"><button type="button" class="btn btn-secondary btn-sm" data-next="${next}">Next: ${GROUP_TITLES[next].replace(/^\d\.\s*/, '')} →</button></div>` : ''}`,
  });
  const form = h(`<form class="player-form stack-sm" novalidate autocomplete="off">
    ${group('basics', GROUP_TITLES.basics, `<div class="form-grid">
      <div class="form-row">
        <label for="pf-name">In-game name</label>
        <input id="pf-name" name="name" required maxlength="40" value="${esc(p.name)}" autocomplete="nickname">
      </div>
      <div class="form-row">
        <label for="pf-pin">${editing || admin ? 'PIN (optional)' : '4-digit PIN'}</label>
        <input id="pf-pin" name="pin" inputmode="numeric" pattern="\\d{4}" maxlength="4" ${editing || admin ? '' : 'required'} autocomplete="off" placeholder="••••">
        <p class="help">${esc(pinHelp)}</p>
      </div>
      <div class="form-row">
        <label for="pf-queue">March queue</label>
        <select id="pf-queue" name="marchQueue">${[1, 2, 3, 4, 5, 6].map(n => `<option value="${n}"${n === p.marchQueue ? ' selected' : ''}>${n} march${n > 1 ? 'es' : ''}</option>`).join('')}</select>
        <p class="help">How many marches you can send at the same time (max 6).</p>
      </div>
      <div class="form-row">
        <label for="pf-size">March size (troops per march)</label>
        <input id="pf-size" name="marchSize" inputmode="decimal" required value="${p.marchSize ? esc(formatCount(p.marchSize)) : ''}" placeholder="e.g. 120k">
        <p class="help">Your max deploy capacity per march.</p>
      </div>
    </div>`, 'troops')}
    ${group('troops', GROUP_TITLES.troops, `<p class="help">One row per troop type + tier (+ TrueGold level for T10/T11). Enter the troops you actually have.</p>
      <!-- TODO(OCR): optional hook — read troop counts from a screenshot of the troops screen and call
           troopEditor.setRows(rows). Not implemented; see readTroopsFromScreenshot() below. -->
      <div data-troops></div>`, 'stats')}
    ${group('stats', GROUP_TITLES.stats, `<p class="help">Optional but recommended: your city's garrison uses your stat bonuses and Guard Station heroes. Troop counts on the screenshot are ignored.</p>
      <div data-profile><span class="spinner" aria-hidden="true"></span> <span class="muted small">Loading…</span></div>`, 'prefs')}
    ${group('prefs', GROUP_TITLES.prefs, `<div class="stack-sm">
        <label class="check"><input type="checkbox" name="online"${p.online ? ' checked' : ''}> I'll be online during the event</label>
        <p class="help">Hero waves 7, 14 and 17 only attack members who are online.</p>
        <label class="check"><input type="checkbox" name="maximizePersonal"${p.maximizePersonal ? ' checked' : ''}> Prioritize my personal points (prefer being sole garrison of other cities)</label>
        <p class="help">Reinforcers split points by kill share, so being the only reinforcer of a city earns you more — the planner tries to give you such spots when it costs the alliance nothing.</p>
        <label class="check"><input type="checkbox" name="hqEligible"${p.hqEligible !== false ? ' checked' : ''}> I can send a march to the alliance HQ (King waves 10 &amp; 20)</label>
      </div>
      ${disclosure({ variant: 'flush', title: 'Advanced', meta: `<span data-meta="advanced"></span>`, open: !!p.cityCap, attrs: 'data-group="advanced"', body: `<div class="form-row">
        <label for="pf-cap">City reinforcement capacity (optional)</label>
        <input id="pf-cap" name="cityCap" inputmode="decimal" value="${p.cityCap ? esc(formatCount(p.cityCap)) : ''}" placeholder="leave blank if unsure">
        <p class="help">Max reinforcement troops your city accepts (Embassy). Blank = unlimited.</p>
      </div>` })}`)}
    ${admin ? `<div class="form-row"><label for="pf-notes">Notes</label><textarea id="pf-notes" name="notes" rows="2" maxlength="500">${esc(p.notes || '')}</textarea></div>` : ''}
    <div class="alert alert-error" data-error hidden></div>
    <div class="row" style="margin-top:var(--space-4)">
      <button type="submit" class="btn btn-primary">${esc(submitLabel || (editing ? 'Save changes' : 'Register'))}</button>
      ${onCancel ? '<button type="button" class="btn btn-ghost" data-cancel>Cancel</button>' : ''}
    </div>
  </form>`);
  container.appendChild(form);

  const groupEl = key => form.querySelector(`details[data-group="${key}"]`);
  const troopEditor = mountTroopEditor(form.querySelector('[data-troops]'), { rows: p.troops || [], onChange: () => updateSummaries() });
  const errBox = form.querySelector('[data-error]');
  const showErr = msg => { errBox.hidden = !msg; errBox.textContent = msg || ''; if (msg) errBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };

  /** Per-group completeness + summary text (HTML, escaped). */
  function groupStatus() {
    const name = form.elements.name.value.trim();
    const pin = form.elements.pin.value.trim();
    const size = parseCount(form.elements.marchSize.value);
    const pinOk = isValidPin(pin) || ((editing || admin) && !pin);
    const sizeOk = Number.isFinite(size) && size > 0;
    const basicsOk = !!name && pinOk && sizeOk;
    const missing = [!name && 'name', !pinOk && 'PIN', !sizeOk && 'march size'].filter(Boolean);
    const rows = troopEditor.getRows();
    const total = rows.reduce((s, r) => s + r.count, 0);
    const cap = parseCount(form.elements.cityCap.value);
    const capTxt = form.elements.cityCap.value.trim() ? (Number.isFinite(cap) ? `cap ${formatShort(cap)}` : 'cap?') : 'no cap';
    const ok = '<span class="text-ok" aria-label="complete">✓</span>';
    return {
      basics: { done: basicsOk, html: basicsOk ? `${ok} ${esc(name)} · ${esc(form.elements.marchQueue.value)} × ${esc(formatShort(size))}` : `needs ${esc(missing.join(', '))}` },
      troops: { done: rows.length > 0, html: rows.length ? `${ok} ${rows.length} row${rows.length > 1 ? 's' : ''} · ${esc(formatShort(total))}` : 'no troops yet' },
      stats: { done: !!profile, html: profile ? `${ok} ${esc(profileSummary(profile))}` : 'optional · not added' },
      prefs: { done: true, html: esc([form.elements.online.checked ? 'online' : 'offline', form.elements.maximizePersonal.checked ? 'personal points' : 'alliance first', form.elements.hqEligible.checked ? 'HQ ✓' : 'no HQ', capTxt].join(' · ')) },
      advanced: { done: true, html: esc(capTxt) },
    };
  }
  function updateSummaries() {
    const st = groupStatus();
    for (const [k, v] of Object.entries(st)) {
      const el = form.querySelector(`[data-meta="${k}"]`);
      if (el) el.innerHTML = v.html;
    }
    return st;
  }
  form.addEventListener('input', () => updateSummaries());
  form.addEventListener('change', () => updateSummaries());
  // open the first incomplete group (none when everything is filled in, e.g. editing)
  {
    const st = updateSummaries();
    const first = GROUP_ORDER.find(k => !st[k].done);
    if (first) groupEl(first).open = true;
  }
  form.addEventListener('click', e => {
    const btn = e.target.closest('[data-next]');
    if (!btn) return;
    btn.closest('details').open = false;
    const nxt = groupEl(btn.dataset.next);
    nxt.open = true;
    const sum = nxt.querySelector('summary');
    sum.scrollIntoView({ block: 'start', behavior: 'smooth' });
    sum.focus({ preventScroll: true });
  });

  // Stats & heroes: self-contained component from another module; optional.
  const profHost = form.querySelector('[data-profile]');
  import('./profile/profile-ui.js')
    .then(mod => {
      profHost.innerHTML = '';
      mod.mountProfileEditor(profHost, { value: profile, onChange: v => { profile = v; updateSummaries(); }, esc });
    })
    .catch(err => {
      console.warn('[vikings] profile-ui.js not available', err);
      profHost.innerHTML = `<p class="muted small">Stats upload unavailable right now — you can register without it.${profile ? ` Saved profile kept: ${esc(profileSummary(profile))}.` : ''}</p>`;
    });

  form.querySelector('[data-cancel]')?.addEventListener('click', () => onCancel());

  form.addEventListener('submit', async e => {
    e.preventDefault();
    showErr('');
    const fd = new FormData(form);
    const pin = String(fd.get('pin') || '').trim();
    const errs = [...troopEditor.validate()];
    const marchSize = parseCount(fd.get('marchSize'));
    if (!Number.isFinite(marchSize) || marchSize <= 0) errs.push('Enter your march size (e.g. 120k).');
    const capRaw = String(fd.get('cityCap') || '').trim();
    const cityCap = capRaw ? parseCount(capRaw) : 0;
    if (!Number.isFinite(cityCap)) errs.push('City reinforcement capacity is not a number.');
    if (pin && !isValidPin(pin)) errs.push('PIN must be exactly 4 digits.');
    if (!pin && !editing && !admin) errs.push('Choose a 4-digit PIN.');
    const draft = sanitizePlayer({
      ...p,
      name: fd.get('name'),
      marchQueue: Number(fd.get('marchQueue')),
      marchSize: Number.isFinite(marchSize) ? marchSize : 0,
      cityCap: Number.isFinite(cityCap) ? cityCap : 0,
      online: fd.get('online') === 'on',
      maximizePersonal: fd.get('maximizePersonal') === 'on',
      hqEligible: fd.get('hqEligible') === 'on',
      notes: admin ? fd.get('notes') : p.notes,
      troops: troopEditor.getRows(),
      profile,
    });
    for (const m of validatePlayer(draft)) if (!errs.includes(m)) errs.push(m);
    if (errs.length) {
      const st = groupStatus();
      for (const k of GROUP_ORDER) if (!st[k].done && k !== 'stats') groupEl(k).open = true;
      if (!Number.isFinite(cityCap)) { groupEl('prefs').open = true; groupEl('advanced').open = true; }
      return showErr([...new Set(errs)].join(' '));
    }
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      await onSubmit({ player: { ...draft, id: p.id || '' }, pin });
    } catch (err) {
      showErr(err?.message || String(err));
    } finally {
      btn.disabled = false;
    }
  });

  return { form, troopEditor };
}

/**
 * TODO(OCR): optional — parse a screenshot of the in-game troops screen into TroopRow[].
 * Intentionally not implemented (OCR is out of scope). If added, wire a file input in the
 * "Your troops" fieldset above and call troopEditor.setRows(await readTroopsFromScreenshot(file)).
 */
export async function readTroopsFromScreenshot(_file) {
  throw new Error('Troop screenshot reading is not implemented yet.');
}
