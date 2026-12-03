#!/usr/bin/env node
// Scheduled auto-run of the Viking Vengeance optimizer (GitHub Actions, every 10 min; see
// .github/workflows/auto-optimize.yml and docs/SETUP.md).
//
// For every event with status 'open' or 'locked' whose window  startsAt - 60 min <= now < startsAt + 2 h
// is open and that has no allocation yet: load its players, run optimize() from
// tools/vikings/js/optimizer.js (the same code the browser runs), write events/{id}/allocations/latest
// (trigger 'auto', JSON-encoded like store.js does) and set the event status to 'optimized'.
//
// Needs env FIREBASE_SERVICE_ACCOUNT = the service-account key JSON. Without it the script exits 0 with a notice.
// Flags: --dry-run (compute, don't write), --now=<ms epoch> (pretend time, for testing).

const LEAD_MS = 60 * 60 * 1000;
const WINDOW_MS = 2 * 60 * 60 * 1000;

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const nowArg = args.find(a => a.startsWith('--now='));
const now = nowArg ? Number(nowArg.slice(6)) : Date.now();

const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
if (!raw || !raw.trim()) {
  console.log('::notice::FIREBASE_SERVICE_ACCOUNT secret is not set — skipping auto-optimize (demo mode / not configured). See docs/SETUP.md.');
  process.exit(0);
}

let serviceAccount;
try {
  serviceAccount = JSON.parse(raw);
} catch {
  console.log('::error::FIREBASE_SERVICE_ACCOUNT is not valid JSON (paste the whole key file contents into the secret).');
  process.exit(1);
}

const { initializeApp, cert } = await import('firebase-admin/app');
const { getFirestore } = await import('firebase-admin/firestore');
const { optimize } = await import(new URL('../tools/vikings/js/optimizer.js', import.meta.url).href);

initializeApp({ credential: cert(serviceAccount) });
const db = getFirestore();

const inWindow = e => Number.isFinite(e.startsAt) && now >= e.startsAt - LEAD_MS && now < e.startsAt + WINDOW_MS;

const snap = await db.collection('events').where('status', 'in', ['open', 'locked']).get();
const due = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(inWindow);
console.log(`now=${new Date(now).toISOString()} — ${snap.size} open/locked event(s), ${due.length} in the auto-run window.`);

let failures = 0;
for (const ev of due) {
  const evRef = db.collection('events').doc(ev.id);
  const allocRef = evRef.collection('allocations').doc('latest');
  try {
    if ((await allocRef.get()).exists) { console.log(`[${ev.id}] "${ev.title}": allocation already exists — skip.`); continue; }
    const players = (await evRef.collection('players').get()).docs.map(d => ({ ...d.data(), id: d.id }));
    if (!players.length) { console.log(`[${ev.id}] "${ev.title}": no players — skip.`); continue; }
    const t0 = Date.now();
    const result = optimize(players, ev);
    const alloc = {
      ...result,
      eventId: ev.id, createdAt: Date.now(), trigger: 'auto',
      difficulty: result.difficulty ?? ev.difficulty, assumptions: result.assumptions ?? ev.assumptions,
    };
    const t = alloc.totals || {};
    console.log(`[${ev.id}] "${ev.title}": ${players.length} players optimized in ${Date.now() - t0} ms — held ${t.citiesHeld}/${t.citiesTotal}, surviving ${t.citiesSurviving ?? '?'}, points ${t.expectedAlliancePoints}.`);
    for (const w of t.warnings || []) console.log(`::warning::[${ev.id}] ${w}`);
    if (dryRun) { console.log('  --dry-run: not writing.'); continue; }
    const doc = { eventId: ev.id, createdAt: alloc.createdAt, trigger: 'auto', data: JSON.stringify(alloc) };
    await db.runTransaction(async tx => {
      if ((await tx.get(allocRef)).exists) throw Object.assign(new Error('allocation appeared meanwhile'), { benign: true });
      tx.create(allocRef, doc);
      tx.update(evRef, { status: 'optimized' });
    });
    console.log(`  published allocations/latest and set status 'optimized'.`);
  } catch (e) {
    if (e.benign) { console.log(`[${ev.id}] ${e.message} — skip.`); continue; }
    failures++;
    console.log(`::error::[${ev.id}] auto-optimize failed: ${e.stack || e.message}`);
  }
}
process.exit(failures ? 1 : 0);
