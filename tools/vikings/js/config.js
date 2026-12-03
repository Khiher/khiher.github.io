// Site configuration for the Viking Vengeance planner.
//
// FIREBASE_CONFIG: paste the web app config object from
//   Firebase console -> Project settings -> Your apps -> Web app -> "SDK setup and configuration" -> Config
// e.g. { apiKey: "...", authDomain: "xxx.firebaseapp.com", projectId: "xxx", storageBucket: "...",
//        messagingSenderId: "...", appId: "..." }
// The web config is not a secret (security comes from firestore.rules). See docs/SETUP.md.
// While it is null the planner runs in DEMO MODE: everything is stored in this browser's localStorage only.
const firebaseConfig = {
  apiKey: "AIzaSyAPHu-47SXkY7bCVDsllXfZcQhVBM0KqIo",
  authDomain: "fan-planner.firebaseapp.com",
  projectId: "fan-planner",
  storageBucket: "fan-planner.firebasestorage.app",
  messagingSenderId: "491376523580",
  appId: "1:491376523580:web:d6589319a143e02dc30639"
};

// Node-safe fallback only. The pages import ALLIANCE_NAME from assets/js/site.js (the single place to edit it);
// it can't be re-exported here because site.js touches `document` on import (config.js is also used by Node tests).
export const ALLIANCE_NAME = 'FAN #2532';

// Firebase JS SDK version loaded from the gstatic CDN (ES modules, no build step).
export const FIREBASE_SDK_VERSION = '10.14.1';
