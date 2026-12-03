// Player profile editor: stat bonuses + garrison (Guard Station) heroes, typed in or read from
// battle-report screenshots with the rally calculator's reader (lib/kingshot-ocr, Tesseract.js
// loaded from a CDN only when a screenshot is uploaded). Images are read on the device.
//
//   const ed = mountProfileEditor(container, { value, onChange, esc });
//   ed.getValue()  // -> PlayerProfile | null (null = nothing entered)
//   ed.destroy()
//
// onChange(profile|null) runs after every change that leaves the profile valid (validateProfile).
// While a field is invalid the error is shown inline and onChange is not called; getValue()
// returns the last valid value.
import {
  TYPES, TYPE_NAMES, STAT_KEYS, STAT_NAMES, STAT_MIN, STAT_MAX, MAX_STARS, MAX_SKILL,
  emptyProfile, validateProfile, profileSummary, normalizeProfile, isEmptyProfile,
  heroesOfClass, skillCount, hasWidget, newHeroSlot, applyReportSide, sidesWithData,
} from './profile-model.js';
import { HERO_DB, MAX_WIDGET } from '../../../../lib/kingshot-sim/heroes-data.js';

export { emptyProfile, validateProfile, profileSummary };

const OCR_URL = new URL('../../../../lib/kingshot-ocr/ocr.js', import.meta.url).href;
const SIDE_NAMES = { left: 'Left side', right: 'Right side' };
const defaultEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let uid = 0;
const STYLE_ID = 'profile-editor-style';
function addStyle() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const s = document.createElement('style');
  s.id = STYLE_ID;
  s.textContent = `
.pe-drop{border:2px dashed var(--border-strong);border-radius:var(--radius);padding:var(--space-4,1rem);text-align:center;cursor:pointer;background:var(--surface)}
.pe-drop:focus-visible,.pe-drop.pe-hover{border-color:var(--gold);outline:none;background:var(--gold-soft)}
.pe-stats input{width:5.5rem;min-width:0}
.pe-stats td,.pe-stats th{white-space:nowrap}
.pe-hero{border:1px solid var(--border);border-radius:var(--radius-sm);padding:var(--space-3,.75rem)}
.pe-hero select,.pe-hero input{max-width:100%}
.pe-skills{display:flex;gap:.5rem;flex-wrap:wrap}
.pe-skills label{display:flex;flex-direction:column;font-size:.85rem}
.pe-heroes{display:grid;gap:var(--space-3,.75rem);grid-template-columns:repeat(auto-fit,minmax(15rem,1fr))}
.pe-progress{width:100%}
@media (max-width:640px){.pe-stats input{width:4.2rem;padding-left:.35rem;padding-right:.35rem}.pe-stats td,.pe-stats th{padding:.3rem .25rem}.pe-stats th{font-size:.75rem}}
`;
  document.head.appendChild(s);
}

/**
 * @param {HTMLElement} container
 * @param {{value?: object|null, onChange?: (p: object|null) => void, esc?: (s: string) => string}} opts
 */
export function mountProfileEditor(container, { value = null, onChange = () => {}, esc = defaultEsc } = {}) {
  addStyle();
  const id = `pe${++uid}`;
  const st = {
    profile: normalizeProfile(value),
    flags: {},           // path -> why (low confidence / needs attention)
    errors: {},          // path -> message (invalid input)
    validation: [],      // validateProfile() errors of the current profile
    reports: [],         // readReport() results kept so the side can be changed afterwards
    side: null,          // 'left' | 'right' once known
    needSide: false,
    notes: [],
    busy: false, progress: 0, status: '', error: '',
    dead: false,
  };
  let lastValid = value && !isEmptyProfile(value) ? normalizeProfile(value) : null;

  const flagged = path => Object.hasOwn(st.flags, path);
  const invalid = path => Object.hasOwn(st.errors, path) || (flagged(path) && !/^assumed/.test(st.flags[path]));
  const aria = path => (invalid(path) ? 'aria-invalid="true"' : '');
  const why = path => st.errors[path] || st.flags[path] || '';
  const opt = (v, label, cur) => `<option value="${esc(v)}"${String(cur ?? '') === String(v) ? ' selected' : ''}>${esc(label)}</option>`;
  const range = (lo, hi) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);

  function statsHtml() {
    return `<div class="table-wrap"><table class="table table-compact pe-stats">
      <caption class="sr-only">Stat bonuses in percent</caption>
      <thead><tr><th scope="col">Troop</th>${STAT_KEYS.map(k => `<th scope="col" class="num">${esc(STAT_NAMES[k])} %</th>`).join('')}</tr></thead>
      <tbody>${TYPES.map(t => `<tr><th scope="row">${esc(TYPE_NAMES[t])}</th>${STAT_KEYS.map(k => {
        const path = `stats.${t}.${k}`, w = why(path);
        return `<td class="num"><input type="number" inputmode="decimal" step="0.1" min="${STAT_MIN}" max="${STAT_MAX}" data-path="${path}"
          value="${esc(st.profile.stats[t][k])}" aria-label="${esc(`${TYPE_NAMES[t]} ${STAT_NAMES[k]} %`)}" ${aria(path)}${w ? ` title="${esc(w)}"` : ''}></td>`;
      }).join('')}</tr>`).join('')}</tbody></table></div>`;
  }

  function heroHtml(t) {
    const h = st.profile.heroes[t], name = h?.hero || '';
    const list = heroesOfClass(t);
    const groups = ['legendary', 'epic', 'rare'].map(r => {
      const items = list.filter(x => x.rarity === r);
      return items.length ? `<optgroup label="${esc(r[0].toUpperCase() + r.slice(1))}">${items.map(x => opt(x.name, x.name, name)).join('')}</optgroup>` : '';
    }).join('');
    const known = name && Object.hasOwn(HERO_DB, name) && HERO_DB[name].cls === t;
    const unknownOpt = name && !known ? opt(name, `${name} (unknown)`, name) : '';
    const fid = `${id}-${t}`;
    let body = '';
    if (h) {
      const n = Math.max(1, skillCount(name) || 3);
      body = `
        <div class="pe-skills" role="group" aria-label="${esc(`${name} skill levels`)}">
          ${range(0, n - 1).map(i => `<label>Skill ${i + 1}<select data-path="heroes.${t}.lv.${i}" ${aria(`heroes.${t}.lv`)}>${range(1, MAX_SKILL).map(l => opt(l, l, h.lv[i])).join('')}</select></label>`).join('')}
          <label>Stars<select data-path="heroes.${t}.stars" ${aria(`heroes.${t}.stars`)}>${opt('', '?', h.stars)}${range(0, MAX_STARS).map(s => opt(s, `${s}★`, h.stars)).join('')}</select></label>
          ${hasWidget(name) ? `<label>Widget<select data-path="heroes.${t}.widget" ${aria(`heroes.${t}.widget`)}>${range(0, MAX_WIDGET).map(w => opt(w, w ? `Lv ${w}` : 'none', h.widget ?? 0)).join('')}</select></label>` : ''}
        </div>
        ${['lv', 'stars', 'widget'].map(k => why(`heroes.${t}.${k}`)).filter(Boolean).map(w => `<p class="help">${esc(w)}</p>`).join('')}`;
    }
    return `<div class="pe-hero stack-sm">
      <label for="${fid}">${esc(TYPE_NAMES[t])} hero</label>
      <select id="${fid}" data-path="heroes.${t}.hero" ${name && !known ? 'aria-invalid="true"' : aria(`heroes.${t}.hero`)}>${opt('', '— none —', name)}${unknownOpt}${groups}</select>
      ${why(`heroes.${t}.hero`) ? `<p class="field-error">${esc(why(`heroes.${t}.hero`))}</p>` : ''}
      ${body}</div>`;
  }

  function uploadHtml() {
    const sides = st.reports.length ? [...new Set(st.reports.flatMap(r => sidesWithData(r)))] : [];
    return `<div class="stack-sm">
      <p class="help">Open a battle report where you defended (your city or a garrison you led) and screenshot the <b>Stat Bonuses</b> page; for your heroes, also screenshot the <b>Hero Comparison</b> page. You can add both. Images are read on this device and never uploaded.</p>
      <div class="pe-drop" role="button" tabindex="0" data-drop aria-describedby="${id}-drophelp" ${st.busy ? 'aria-disabled="true"' : ''}>
        <b>Upload battle report screenshot</b><br><span class="small muted" id="${id}-drophelp">Tap to choose, drop, or paste an image</span>
        <input type="file" accept="image/*" multiple hidden data-file>
      </div>
      ${st.busy ? `<div role="status"><span class="small">${esc(st.status)}</span><progress class="pe-progress" max="100" value="${Math.round(st.progress * 100)}"></progress></div>` : ''}
      ${st.error ? `<div class="alert alert-error" role="alert">${esc(st.error)}</div>` : ''}
      ${st.reports.length && sides.length > 1 || st.needSide ? `<fieldset class="stack-sm"><legend>Which side of the report is you?</legend>
        <div class="row">${['left', 'right'].map(s => `<label class="check"><input type="radio" name="${id}-side" value="${s}" data-side ${st.side === s ? 'checked' : ''}> ${esc(SIDE_NAMES[s])}${sidePreview(s)}</label>`).join('')}</div>
        ${st.needSide ? '<p class="help">The report shows two players. Choose your side to fill in the values.</p>' : ''}</fieldset>` : ''}
      ${st.notes.map(n => `<div class="alert alert-warn">${esc(n)}</div>`).join('')}
      ${Object.keys(st.flags).some(p => !/^assumed/.test(st.flags[p])) ? '<p class="help">Fields outlined in red were read with low confidence or not read: compare them with your screenshot and fix them. Editing a field clears its mark.</p>' : ''}
    </div>`;
  }

  // A hint for picking a side: the first heroes / infantry attack read on that side.
  function sidePreview(side) {
    const bits = [];
    for (const r of st.reports) {
      const S = r.sides?.[side];
      if (!S) continue;
      const atk = S.stats?.inf?.atk?.value;
      if (atk != null && !bits.some(b => b.startsWith('Inf'))) bits.push(`Inf atk ${atk}%`);
      const names = TYPES.map(t => S.heroes?.[t]?.hero?.value).filter(Boolean);
      if (names.length && !bits.some(b => !b.startsWith('Inf'))) bits.push(names.join('/'));
    }
    return bits.length ? ` <span class="small muted">(${esc(bits.join(', '))})</span>` : '';
  }

  function render() {
    if (st.dead) return;
    const errs = allErrors();
    container.innerHTML = `<div class="stack pe-root" data-pe="${id}">
      <section class="stack-sm" aria-labelledby="${id}-up"><h3 id="${id}-up" class="card-title">From a screenshot (optional)</h3>${uploadHtml()}</section>
      <section class="stack-sm" aria-labelledby="${id}-st"><h3 id="${id}-st" class="card-title">Stat bonuses</h3>
        <p class="help">The totals from the report’s Stat Bonuses table (they already include hero stats and gear).</p>
        ${statsHtml()}</section>
      <section class="stack-sm" aria-labelledby="${id}-he"><h3 id="${id}-he" class="card-title">Garrison heroes</h3>
        <p class="help">Your Guard Station heroes, who lead your city’s garrison. Skill levels aren’t on screenshots, so check them.</p>
        <div class="pe-heroes">${TYPES.map(heroHtml).join('')}</div></section>
      <div class="alert alert-info small">Troop counts on the report aren’t used; enter your full troops below.</div>
      ${errs.length ? `<div class="alert alert-error" role="alert" data-errors><ul>${errs.map(e => `<li>${esc(e)}</li>`).join('')}</ul></div>` : ''}
      <p class="small muted" data-summary>${esc(profileSummary(currentValue()))}</p>
    </div>`;
  }

  function currentValue() {
    return isEmptyProfile(st.profile) ? null : { ...normalizeProfile(st.profile), source: st.profile.source, updatedAt: st.profile.updatedAt };
  }

  // Validates and, if valid, reports the change.
  function commit() {
    st.profile.updatedAt = Date.now();
    const v = currentValue();
    const res = v ? validateProfile(v) : { ok: true, errors: [] };
    st.validation = res.errors;
    renderErrors();
    if (res.ok) {
      lastValid = v;
      try { onChange(v); } catch (e) { console.error(e); }
    }
    const sum = container.querySelector('[data-summary]');
    if (sum) sum.textContent = profileSummary(v);
    return res;
  }

  function setInputState(el, path) {
    if (invalid(path)) el.setAttribute('aria-invalid', 'true'); else el.removeAttribute('aria-invalid');
    if (why(path)) el.title = why(path); else el.removeAttribute('title');
  }

  function onInput(e) {
    const el = e.target, path = el.dataset?.path;
    if (!path || !path.startsWith('stats.')) return;
    const [, t, k] = path.split('.');
    delete st.flags[path];
    const raw = el.value.trim();
    const n = raw === '' ? 0 : Number(raw);
    if (!Number.isFinite(n) || n < STAT_MIN || n > STAT_MAX || (raw !== '' && el.validity && el.validity.badInput)) {
      st.errors[path] = `${TYPE_NAMES[t]} ${STAT_NAMES[k]} must be between ${STAT_MIN} and ${STAT_MAX} %.`;
      setInputState(el, path);
      renderErrors();
      return;
    }
    delete st.errors[path];
    st.profile.stats[t][k] = n;
    setInputState(el, path);
    renderErrors();
    commit();
  }

  const allErrors = () => [...new Set([...Object.values(st.errors), ...st.validation])];
  function renderErrors() {
    const root = container.querySelector('.pe-root');
    if (!root) return;
    let box = root.querySelector('[data-errors]');
    const errs = allErrors();
    if (!errs.length) { box?.remove(); return; }
    if (!box) {
      box = document.createElement('div');
      box.className = 'alert alert-error'; box.setAttribute('role', 'alert'); box.dataset.errors = '';
      root.querySelector('[data-summary]').before(box);
    }
    box.innerHTML = `<ul>${errs.map(x => `<li>${esc(x)}</li>`).join('')}</ul>`;
  }

  function onChangeEvt(e) {
    const el = e.target;
    if (el.matches('[data-file]')) { const files = [...el.files]; el.value = ''; readFiles(files); return; }
    if (el.matches('[data-side]')) { chooseSide(el.value); return; }
    const path = el.dataset?.path;
    if (!path || !path.startsWith('heroes.')) return;
    const [, t, key, idx] = path.split('.');
    if (key === 'hero') {
      const name = el.value;
      for (const k of ['hero', 'stars', 'widget', 'lv']) delete st.flags[`heroes.${t}.${k}`];
      st.profile.heroes[t] = name ? (st.profile.heroes[t]?.hero === name ? st.profile.heroes[t] : newHeroSlot(name)) : null;
      commit(); render();
      container.querySelector(`#${id}-${t}`)?.focus();
      return;
    }
    const h = st.profile.heroes[t];
    if (!h) return;
    if (key === 'lv') { h.lv[+idx] = +el.value; delete st.flags[`heroes.${t}.lv`]; }
    else if (key === 'stars') { if (el.value === '') delete h.stars; else h.stars = +el.value; delete st.flags[`heroes.${t}.stars`]; }
    else if (key === 'widget') { h.widget = +el.value; delete st.flags[`heroes.${t}.widget`]; }
    // Refresh this hero's marks and notes without losing focus elsewhere.
    container.querySelectorAll(`[data-path^="heroes.${t}."]`).forEach(x => {
      const k = x.dataset.path.split('.')[2];
      setInputState(x, `heroes.${t}.${k}`);
    });
    const card = el.closest('.pe-hero');
    card?.querySelectorAll('p.help').forEach(p => p.remove());
    commit();
  }

  function onClick(e) {
    const drop = e.target.closest?.('[data-drop]');
    if (drop && !e.target.matches('input') && !st.busy) drop.querySelector('[data-file]').click();
  }
  function onKey(e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[data-drop]')) { e.preventDefault(); if (!st.busy) e.target.querySelector('[data-file]').click(); }
  }
  const images = list => [...(list || [])].filter(f => f.type?.startsWith('image/'));
  function onDragOver(e) { const d = e.target.closest?.('[data-drop]'); if (d) { e.preventDefault(); d.classList.add('pe-hover'); } }
  function onDragLeave(e) { e.target.closest?.('[data-drop]')?.classList.remove('pe-hover'); }
  function onDrop(e) {
    const d = e.target.closest?.('[data-drop]');
    if (!d) return;
    e.preventDefault(); d.classList.remove('pe-hover');
    readFiles(images(e.dataTransfer?.files));
  }
  // Paste anywhere on the page while focus is in this editor or on nothing in particular.
  function onPaste(e) {
    if (!container.isConnected) return;
    const a = document.activeElement;
    if (a && a !== document.body && !container.contains(a)) return;
    const imgs = images(e.clipboardData?.files);
    if (!imgs.length) return;
    e.preventDefault();
    readFiles(imgs);
  }

  async function readFiles(files) {
    if (!files.length || st.busy) return;
    st.busy = true; st.error = ''; st.progress = 0; st.status = 'Loading the screenshot reader (the first time can take a few seconds)…';
    render();
    let ocrMod;
    try {
      ocrMod = await import(OCR_URL);
      await ocrMod.withWorker(async ocr => {
        for (let i = 0; i < files.length; i++) {
          if (st.dead) return;
          st.status = `Reading screenshot ${i + 1} of ${files.length}…`;
          const tick = p => {
            st.progress = (i + p) / files.length;
            const bar = container.querySelector('.pe-progress');
            if (bar) bar.value = Math.round(st.progress * 100);
          };
          tick(0); render();
          const report = await ocrMod.readFile(files[i], { heroes: HERO_DB, ocr, onProgress: tick });
          if (st.dead) return;
          addReport(report);
        }
      });
    } catch (err) {
      st.error = err?.message || 'The screenshot could not be read. You can type the values in.';
    } finally {
      st.busy = false;
      if (!st.dead) { render(); }
    }
  }

  function addReport(report) {
    if (report.fallback) {
      st.notes = ['This screenshot’s layout wasn’t recognized, so nothing was filled in. Use the Stat Bonuses or Hero Comparison page of a battle report, or type the values in.'];
      return;
    }
    const sides = sidesWithData(report);
    if (!sides.length) { st.notes = ['Nothing usable was found in that screenshot. Try a sharper one, or type the values in.']; return; }
    st.reports.push(report);
    if (sides.length === 1 && !st.side) st.side = sides[0];
    if (!st.side) { st.needSide = true; return; }
    applyReports(st.reports.length - 1);
  }

  // Re-applies stored reports from index `from` onwards with the chosen side.
  function applyReports(from = 0) {
    let { profile, flags } = st;
    const notes = [];
    let used = 0;
    for (const r of st.reports.slice(from)) {
      const out = applyReportSide(profile, r, st.side, { flags });
      profile = out.profile; flags = out.flags; notes.push(...out.notes);
      used += out.used.stats + out.used.heroes;
      if (!sidesWithData(r).includes(st.side)) notes.push(`That screenshot has nothing on the ${st.side} side. Check which side you are.`);
    }
    for (const path of Object.keys(flags)) delete st.errors[path];
    st.profile = profile; st.flags = flags; st.notes = notes; st.needSide = false;
    if (!used && !notes.length) st.notes = ['Nothing usable was found on your side of that screenshot.'];
    commit();
  }

  function chooseSide(side) {
    if (side !== 'left' && side !== 'right') return;
    const first = st.side == null;
    st.side = side;
    if (first) applyReports(0);
    else { st.flags = {}; applyReports(0); } // switching side: values from the reports are replaced by the other side's
    render();
  }

  container.addEventListener('input', onInput);
  container.addEventListener('change', onChangeEvt);
  container.addEventListener('click', onClick);
  container.addEventListener('keydown', onKey);
  container.addEventListener('dragover', onDragOver);
  container.addEventListener('dragleave', onDragLeave);
  container.addEventListener('drop', onDrop);
  document.addEventListener('paste', onPaste);
  { const v = currentValue(); st.validation = v ? validateProfile(v).errors : []; }
  render();

  return {
    getValue: () => (lastValid ? JSON.parse(JSON.stringify(lastValid)) : null),
    destroy() {
      st.dead = true;
      container.removeEventListener('input', onInput);
      container.removeEventListener('change', onChangeEvt);
      container.removeEventListener('click', onClick);
      container.removeEventListener('keydown', onKey);
      container.removeEventListener('dragover', onDragOver);
      container.removeEventListener('dragleave', onDragLeave);
      container.removeEventListener('drop', onDrop);
      document.removeEventListener('paste', onPaste);
      container.innerHTML = '';
    },
  };
}
