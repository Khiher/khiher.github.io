# Setup — Viking Vengeance planner

The site is plain static files (no build step), served by GitHub Pages from the repository
`khiher.github.io`. The Viking planner (`tools/vikings/`) stores data in **Firebase** (Firestore + Auth).
Until Firebase is configured it runs in **demo mode** (see the end of this file).

## 1. Create the Firebase project

1. Go to <https://console.firebase.google.com> → **Add project** (Google Analytics is not needed).
2. **Build → Firestore Database → Create database**. Pick a location near your alliance; start in
   **production mode** (the rules below replace the default ones).
3. **Build → Authentication → Get started → Sign-in method → Email/Password → Enable** (leave
   "Email link" off).
4. **Authentication → Settings → Authorized domains**: add `khiher.github.io` (and `localhost` is already there
   for local testing).

## 2. Create the admin user(s)

1. **Authentication → Users → Add user**: enter the officer's email and a strong password.
2. Copy the new user's **User UID** from the users table.
3. **Firestore → Data → Start collection**: collection id `admins`, document id = that UID, add any field
   (e.g. `name` (string) = `R5 Name`). Every document in `admins/` makes that user an admin.
   Repeat for each officer. (Admins cannot be added from the website on purpose.)

## 3. Connect the website

1. **Project settings (gear) → General → Your apps → Web (`</>`)** → register an app (no Hosting needed).
2. Copy the `firebaseConfig` object and paste it into `tools/vikings/js/config.js`:

   ```js
   export const FIREBASE_CONFIG = {
     apiKey: "AIza...",
     authDomain: "your-project.firebaseapp.com",
     projectId: "your-project",
     storageBucket: "your-project.appspot.com",
     messagingSenderId: "1234567890",
     appId: "1:1234567890:web:abcdef",
   };
   ```

   The web config is **not a secret** — it only identifies the project. Access control is done by the rules.
3. Commit and push. The demo-mode banner disappears once the config is set.

## 4. Deploy the security rules

The rules live in `firestore.rules`. Either:

- **Console:** Firestore → **Rules** tab → replace everything with the contents of `firestore.rules` → **Publish**; or
- **Firebase CLI:** `npm i -g firebase-tools`, `firebase login`, then from the repo root
  `firebase deploy --only firestore:rules --project <your-project-id>` (`firebase.json` points at the file).

What the rules allow:

| Path | Read | Write |
|---|---|---|
| `events/{id}` | everyone | admins |
| `events/{id}/players/{pid}` | everyone | anyone may **register** while the event is `open`; edit/delete needs the PIN proof (below) while `open`; admins always |
| `events/{id}/pins/{pid}` | admins only | written together with the player doc |
| `events/{id}/allocations/latest` | everyone | admins (and the GitHub Action, which uses a service account and bypasses rules) |
| `admins/{uid}` | that user | nobody (console only) |

Player docs are validated (field types, name ≤ 40 chars, ≤ 40 troop rows, counts are integers 0 … 99,999,999,
march queue 1–8, `profile` limited to `stats/heroes/heroGear/source/updatedAt`).

**PIN protection is soft.** Players have no accounts. Each entry has a 4-digit PIN; the site stores only
`SHA-256(eventId:name:pin)` in `pins/{playerId}`, which the public cannot read. Changing an entry requires
rewriting that pins doc with the matching hash in the same batch. This stops people from editing other entries by
accident or casually, but: a 4-digit PIN can be brute-forced by a script (10,000 tries; Firestore rules can't rate
limit), anyone can register entries under any name, and anyone who can read the browser's localStorage on a
player's device can act as that player. Officers can always fix or remove entries on the admin page. Don't let
players reuse a real PIN.

Note: if an admin renames a player, that player's name + PIN lookup stops working (the hash includes the name);
the admin can set a new PIN for them in the edit dialog.

## 5. Scheduled auto-optimization (GitHub Actions)

`.github/workflows/auto-optimize.yml` runs every 10 minutes and calls `scripts/auto-optimize.mjs`, which
optimizes every `open`/`locked` event from **60 minutes before its start** (until 2 h after) that has no plan yet,
publishes `allocations/latest` (trigger `auto`) and sets the event to `optimized`.

1. Firebase console → **Project settings → Service accounts → Generate new private key** → downloads a JSON file.
2. GitHub → repository `khiher.github.io` → **Settings → Secrets and variables → Actions → New repository secret**:
   name `FIREBASE_SERVICE_ACCOUNT`, value = the **entire** JSON file contents. Then delete the downloaded file.
3. **Actions** tab → enable workflows if asked. You can test with **Auto-optimize Viking Vengeance → Run workflow**
   (tick "dry run" to compute without writing).

Without the secret the job just prints a notice and succeeds.

Caveats:
- GitHub's cron is best-effort: runs are commonly **5–15 minutes late** (sometimes more), so the plan may appear
  around 45–55 minutes before the start rather than exactly at 60.
- GitHub disables scheduled workflows in repositories with no commits for 60 days — re-enable in the Actions tab.
- **Fallback:** if an admin has the admin page open at/after `startsAt − 60 min` and no plan exists, the page
  runs the optimizer in the browser and publishes it (trigger `auto`). Admins can also click **Run optimization
  now** → review → **Publish allocation** at any time (this replaces the current plan).

## 6. GitHub Pages

1. The repository must be named `khiher.github.io` (a user site).
2. **Settings → Pages → Build and deployment → Source: Deploy from a branch**, branch `main`, folder `/ (root)`.
3. The site appears at <https://khiher.github.io/>; the planner at `/tools/vikings/`, admin at `/tools/vikings/admin.html`.
   (`.nojekyll` is present so files are served as-is.)

## Running locally

```sh
cd Kingshot_Alliance_Helper
python3 -m http.server 8000
# open http://localhost:8000/tools/vikings/  and  http://localhost:8000/tools/vikings/admin.html
```

ES modules need a web server (opening the files with `file://` won't work).

Tests (Node 24, no dependencies): `node test/troops.test.js && node test/store.test.js`.

## Demo mode

When `FIREBASE_CONFIG` in `tools/vikings/js/config.js` is `null` the planner keeps everything in the browser's
`localStorage`. A banner says **"Demo mode — data is only stored in this browser"**; nobody else sees the data.
The admin password in demo mode is **`admin`** (there is no email). Use it to try the whole flow: create an
event, register a few players (or import JSON on the admin page), run and publish the optimization, and view
the assignments on the player page. Clear the site's storage in the browser to reset.
