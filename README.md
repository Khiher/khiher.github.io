# FAN #2532 — Alliance Planning Hub

Static site for the **FAN (FANFICTION)** alliance in Kingshot, hosted on GitHub Pages at
<https://khiher.github.io>. Fan-made; not affiliated with Kingshot or Century Games.

- `index.html`: landing page
- `tools/`: "The Library", a gallery of planning tools
- `tools/vikings/`: **Viking Vengeance Planner**, where players register and read their march plan
- `tools/vikings/admin.html`: officer console for creating the event, picking the difficulty, managing players and running or publishing the plan

## How the Viking planner works

1. **Admin creates the event:** sets the start time and difficulty (1–20), with worst-case assumptions as defaults.
2. **Players register:**
   - their march queue, troops per march, and every troop row (type, tier T1–T11, TrueGold level, count);
   - whether they'll be online, and the "prioritize my personal points" option;
   - a battle-report screenshot, which is read automatically for stat bonuses and Guard Station heroes (troop counts on it are ignored).
3. **The plan is made 60 minutes before the start:** a GitHub Action does it automatically, an admin page left open does it too, and admins can also run it manually.
4. **The optimizer** (`tools/vikings/js/optimizer.js`):
   - sizes each city's garrison to **destroy 100% of every wave through wave 19**, worst case:
     - losses carry over between waves with no healing;
     - the worst Viking infantry/cavalry/archer split is used for each wave;
     - reinforcers' heroes don't count;
     - the city owner's screenshot stats and heroes apply to the whole garrison;
   - maximizes alliance points: everyone sends all marches out (troops kept home take kill share but earn no reinforce points);
   - fills the HQ for King waves 10 and 20 (15 marches);
   - uses the personal-points preference only to break ties, so it never costs the alliance points.
5. **Players open the planner** and see step-by-step instructions: which march goes to whose city, and the HQ recall and return timing.

Wave data for all 20 difficulties comes from kingshotdata.com (`tools/vikings/data/vv-levels.js`).
The battle engine and screenshot reader are copied from the rally calculator (FairretCantCode.github.io,
`lib/kingshot-sim`, `lib/kingshot-ocr`). Points rules come from community guides and should be checked in-game; see `docs/CONTRACTS.md`.

## Setup

See **[docs/SETUP.md](docs/SETUP.md)** for Firebase (database plus admin login), the GitHub secret for the auto-run, and GitHub Pages.
Without Firebase config the planner runs in **demo mode**: data stays in your browser and the demo admin password is `admin`.

## Run locally

```bash
python3 -m http.server 8800
```

Open <http://localhost:8800>.

## Tests

```bash
for t in test/*.test.js; do node "$t" || break; done
```

Requires Node 24+.

## Branding

- **Name:** edit the alliance name and tagline in `assets/js/site.js`.
- **Logo:** stored as `assets/img/fan-logo.jpg` (square), `fan-banner.jpg` (hero) and `favicon.png` / `apple-touch-icon.png`.
