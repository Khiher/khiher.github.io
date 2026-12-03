// "How it works" guides for the player and admin pages. All copy lives here so it's easy to edit.
// The copy is static, trusted HTML (no user input). Each guide is open on the first visit on this
// device and collapsed afterwards (remembered in localStorage).
import { disclosure } from './ui-common.js';

const SEEN_PREFIX = 'kah.vikings.guideSeen.';

// ------------------------------------------------------------------ player copy

const PLAYER_STEPS = [
  '<strong>Register</strong> with your in-game name and a 4-digit PIN. Name + PIN let you edit your entry later from any device.',
  '<strong>Enter your march queue</strong> (how many marches you can send at once, max 6) and <strong>troops per march</strong> (your deploy capacity).',
  '<strong>Add one row per troop tier</strong> you own: type, tier, TrueGold level (T10+) and count. Counts like <span class="mono">250k</span> or <span class="mono">1.2m</span> work.',
  '<strong>Upload your battle-report screenshots</strong>: the <em>Stat Bonuses</em> page and the <em>Hero Comparison</em> page. Troop counts on them are ignored.',
  '<strong>Tick the boxes</strong>: whether you\'ll be online during the event, and whether to prioritize your personal points.',
  '<strong>Come back about 1 hour before the event</strong>. The march plan is made then, and your instructions show at the top of this page.',
];

const PLAYER_DURING = [
  'Send your marches exactly as listed: which troops go to whose city.',
  'Don\'t heal troops during the event. The plan assumes the wounded stay wounded.',
  'If you have an HQ march: recall it after wave 9 (and again after wave 19) and send it to the alliance HQ for the King wave.',
  'Send your HQ march back to its city before wave 11 starts.',
];

const PLAYER_FAQ = [
  ['Why should I send all my troops away?',
    'Troops that defend your own city earn no points; troops reinforcing other cities earn reinforce points for every wave they fight. Your city is defended by the marches other members send you, so the alliance scores most when everyone sends everything out.'],
  ['What does "prioritize personal points" do?',
    'Points in a city are split by kill share, so being the only reinforcer of a city earns you more. With this ticked, the planner prefers to give you such spots, but only when it costs the alliance nothing.'],
  ['What if my city falls?',
    'A city that fails two waves is knocked out and gets no more waves. Your marches still reinforce other cities, so keep them where the plan says. The plan is sized for the worst case, so this should be rare.'],
  ['Why do you need my stats screenshot?',
    'In Kingshot the city owner\'s stat bonuses and Guard Station heroes apply to every troop defending that city. Your screenshot tells the planner how strong your city\'s garrison really is, so it can send you the right amount of help.'],
];

// ------------------------------------------------------------------ admin copy

const ADMIN_STEPS = [
  '<strong>Create the event</strong>: title and start time (your local time).',
  '<strong>Choose the difficulty</strong> (1–20). The form shows how many troops each city needs at that level.',
  '<strong>Share the planner link</strong> (the "Player view" button) in alliance chat so members register.',
  '<strong>Lock the roster</strong> when registration should stop (Event settings → Status: locked).',
  '<strong>The plan runs automatically 60 minutes before the start</strong> (GitHub Action, or this page if it\'s open). Or press <em>Run optimization now</em>.',
  '<strong>Preview, then publish</strong>. Players see their instructions as soon as the plan is published.',
];

const ADMIN_ASSUMPTIONS = 'The plan assumes the <strong>worst case</strong>: the worst infantry/cavalry/archer mix of Vikings in every wave, no healing between waves (losses carry over), reinforcers\' heroes don\'t count, and every city gets the Hero waves. Each city\'s owner\'s screenshot stats and Guard Station heroes apply to the whole garrison. The safety margin adds extra troops on top.';

const ADMIN_BADGES = [
  ['<span class="badge badge-ok">Holds 100%</span>', 'destroys every wave completely (maximum points).'],
  ['<span class="badge badge-warn">Survives</span>', 'some waves are not fully destroyed, but at least 50% are killed each time, so the city stays in.'],
  ['<span class="badge badge-bad">Falls at wave N</span>', 'the city fails two waves and is knocked out at wave N.'],
];

// ------------------------------------------------------------------ rendering

function firstVisit(which) {
  try {
    const k = SEEN_PREFIX + which;
    if (localStorage.getItem(k)) return false;
    localStorage.setItem(k, '1');
    return true;
  } catch { return false; }
}

const steps = list => `<ol class="guide-steps">${list.map(s => `<li>${s}</li>`).join('')}</ol>`;

export function renderPlayerGuide({ open = false } = {}) {
  const body = `${steps(PLAYER_STEPS)}
    <div class="stack-sm">
      <h3 style="margin:0;font-size:1rem">During the event</h3>
      <ul class="guide-checklist small">${PLAYER_DURING.map(s => `<li>${s}</li>`).join('')}</ul>
    </div>`;
  return disclosure({ key: 'guide-player', variant: 'card', open, title: 'How it works', meta: '6 steps · 2 minutes', body });
}

export function renderPlayerFaq() {
  const items = PLAYER_FAQ.map(([q, a], i) => disclosure({ key: `faq-${i}`, variant: 'flush', title: q, body: `<p class="small muted">${a}</p>` })).join('');
  return disclosure({ key: 'guide-faq', variant: 'card', title: 'FAQ', meta: `${PLAYER_FAQ.length} questions`, body: `<div>${items}</div>` });
}

export function renderAdminGuide({ open = false } = {}) {
  const body = `${steps(ADMIN_STEPS)}
    <div class="stack-sm">
      <h3 style="margin:0;font-size:1rem">What "worst case" means</h3>
      <p class="small muted" style="margin:0">${ADMIN_ASSUMPTIONS}</p>
    </div>
    <div class="stack-sm">
      <h3 style="margin:0;font-size:1rem">City badges</h3>
      <ul class="small" style="margin:0;padding-left:0;list-style:none;display:flex;flex-direction:column;gap:6px">
        ${ADMIN_BADGES.map(([b, t]) => `<li>${b} ${t}</li>`).join('')}
      </ul>
    </div>`;
  return disclosure({ key: 'guide-admin', variant: 'card', open, title: 'Admin guide', meta: 'create → share → lock → run → publish', body });
}

/** Render a guide into `host`, open only on this device's first visit. which: 'player' | 'admin'. */
export function mountGuide(host, which) {
  if (!host) return;
  const open = firstVisit(which);
  host.innerHTML = which === 'admin'
    ? renderAdminGuide({ open })
    : `<div class="stack-sm">${renderPlayerGuide({ open })}${renderPlayerFaq()}</div>`;
}
