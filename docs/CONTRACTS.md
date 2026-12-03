# Module contracts (shared by all contributors)

Static site, no build step, plain ES modules that run in both the browser and Node 24.
`package.json` is `{"type":"module"}`. Tests are plain `node test/<name>.test.js` scripts using `node:assert`.

## Layout

| Path | Owner | Purpose |
|---|---|---|
| `index.html`, `tools/index.html`, `assets/**`, `404.html` | site shell | Landing page, tool gallery, shared CSS |
| `lib/kingshot-sim/*` | (vendored, read-only) | Combat engine copied from FairretCantCode.github.io (`ui-simplify` @ a0e30fc). Do not edit; wrap it instead. |
| `tools/vikings/data/vv-levels.js` | (data, read-only) | `export const VV = {notes, waves_meta, levels:[{level, waves:[{wave, troops, self_def, reinforce, target_kind:'all'\|'online'\|'hq', troop_tier:'T8-T9', ...}]}]}` for difficulty 1–20 |
| `tools/vikings/js/garrison.js` | engine | Worst-case Viking-vs-city/HQ math |
| `tools/vikings/js/points.js` | optimizer | Event points model |
| `tools/vikings/js/optimizer.js` | optimizer | Assignment of marches → cities |
| `tools/vikings/js/store.js` | app | Persistence (Firebase Firestore, or localStorage demo mode) |
| `tools/vikings/js/player-app.js`, `admin-app.js`, `ui-*.js` | app | Pages |
| `scripts/auto-optimize.mjs`, `.github/workflows/auto-optimize.yml` | app | Runs the optimizer 1 hour before the event |

## Shared data shapes

```js
// Troop row entered by a player (one per type+tier they own)
TroopRow = { type: 'inf'|'cav'|'arc', tier: 'T1'..'T11', tg: 0..8, count: number }

Player = {
  id: string,              // stable id (Firestore doc id)
  name: string,            // in-game name
  marchQueue: 1..6,        // number of marches they can send simultaneously (6 is the in-game max)
  marchSize: number,       // max troops per march (from their game "deploy capacity")
  troops: TroopRow[],
  maximizePersonal: bool,  // "prioritize my personal points": prefers being sole garrison of other cities
  online: bool,            // expects to be online during the event (Hero waves 7/14/17 only hit online members)
  cityCap?: number,        // max reinforcement troops their city accepts (Embassy capacity); 0/undefined = unlimited
  hqEligible?: bool,       // willing to send a march to the HQ for King waves 10/20 (default true)
  profile?: PlayerProfile, // stats + heroes read from a battle-report screenshot (or typed in)
  notes?: string,
  updatedAt: number,       // ms epoch
}

VikingEvent = {
  id: string,
  title: string,
  difficulty: 1..20,
  startsAt: number,        // ms epoch (event start). Optimizer auto-runs at startsAt - 60 min.
  status: 'open'|'locked'|'optimized'|'done',
  assumptions: Assumptions,
  createdAt: number,
}

PlayerProfile = {         // same shapes as the rally calculator's side object (lib/kingshot-sim)
  stats: { inf:{atk,def,let,hp}, cav:{...}, arc:{...} },   // battle-report % totals (statMode 'report')
  heroes: { inf:{hero:'Name', lv:[5,5,5], widget?:n, stars?:n} | null, cav:..., arc:... }, // Guard Station / garrison leaders
  heroGear?: { inf:{atk,def,let,hp}, ... },
  source: 'ocr'|'manual', updatedAt: number,
}
// How profiles are used in garrison math (Kingshot: the garrison LEADER's stats + heroes apply to every troop in the city):
//  - a city's garrison uses the CITY OWNER's profile.stats and profile.heroes (Guard Station heroes) when
//    assumptions.useOwnerProfile is true (default true). Missing profile → 0% stats, no heroes.
//  - reinforcers' heroes are NEVER counted (worst case: no joiner heroes), reinforcers' stats don't apply in the owner's city.
//  - HQ waves: assume the strongest HQ participant's profile leads only if assumptions.useOwnerProfile; else 0%.
//  - troop counts on the screenshot are ignored (not the player's total).

Assumptions = {            // all worst-case by default
  throughWave: 19,         // a city must survive waves 1..throughWave targeting it
  vikingStatPct: 0,        // % atk/def/let/hp bonus assumed for Vikings
  safetyMargin: 1.10,      // multiply required troops by this
  assumeAllOnline: true,   // treat every city as hit by Hero waves too
  targetRule: 'kill100',   // planning target: destroy 100% of every wave (max points). Used for required garrison sizes.
  successRule: 'kill50',   // survival rule (game): >=50% killed counts as defended; 2 failures = knocked out
  hqMarches: 15,           // max reinforcement marches the HQ accepts
  useOwnerProfile: true,   // apply city owner's screenshot stats + Guard Station heroes to that city's garrison
  defenderStatPct: 0,      // only used for players with no profile
}

Allocation = {             // optimizer output, stored with the event
  eventId, createdAt, trigger: 'auto'|'manual', difficulty, assumptions,
  cities: [{ ownerId, keepHome: TroopRow[], reinforcers: [{ playerId, march: TroopRow[] }],
             value, required, holds: bool, brokenAt: wave|null, expectedPoints: number }],
  hq: { wave10: [{playerId, march: TroopRow[]}], wave20: [...] , holds10: bool, holds20: bool },
  players: [{ playerId, marches: [{ to: ownerId|'HQ', troops: TroopRow[] }], keepHome: TroopRow[],
              expectedPoints: number, notes: string[] }],
  totals: { expectedAlliancePoints, citiesHeld, citiesTotal, warnings: string[] },
}
```

## Points model (points.js)

From community guides (kingshotguide.org, kingshotmastery, kingshotalmanach; to be checked in-game):
- Wave succeeds if >= 50% of the Vikings are killed. A city that fails twice is knocked out (no more waves, no more points there).
- Owner earns `self_def * min(1, killFrac)` for each wave hitting their city (whoever makes the kills).
- Each reinforcer earns `reinforce * (their share of the kills in that city)`. The owner's own troops at home take kill share
  but earn no reinforce points, so troops kept home lower alliance points.
- Hero waves 7/14/17 only hit online members; reinforcing an offline city earns 0 on those waves.
- King waves 10/20 hit the HQ (max 15 marches); only reinforce points (full wave score), split by kill share.
- Losses are wounded (no healing during the event) → no replenishment between waves.
```

## garrison.js (engine)

```js
export function vikingWaveSide(level, wave, opts?) // -> array of candidate Viking army compositions {troops:{inf,cav,arc}, tiers:{...}} (worst-case splits)
export function cityWaves(level, {throughWave, assumeAllOnline}) // -> wave objects that hit a member city, in order
export function simulateCity(defRows, level, assumptions) // defRows: TroopRow[] (all troops garrisoned in the city, owner + reinforcers)
   // -> { holds: bool, brokenAt: wave|null, perWave:[{wave, worstSplit, defLost, defLeft}], remaining: TroopRow[] }
   // Troops are NOT replenished between waves (losses accumulate). Worst-case Viking split per wave.
export function troopValue(type, tier, tg) // -> number, defensive worth of one troop normalized so 1 T10-TG0 = 1.0 (blended inf/cav/arc mix)
export function rowsValue(rows)            // -> sum of troopValue*count
export function requiredValue(level, assumptions) // -> min total "value" a city garrison needs to hold through throughWave (includes safetyMargin)
export function hqRequiredValue(level, wave, assumptions) // -> value needed to beat the HQ (King) wave 10 or 20
```

`troopValue`/`requiredValue` are a fast additive approximation used by the optimizer; final allocations are always
re-checked with `simulateCity`.
