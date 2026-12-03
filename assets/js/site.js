// Shared site script (tiny, optional). Loaded as an ES module on every page.
//
// ========================================================================
//  EDIT YOUR ALLIANCE NAME HERE — this is the single place to change it.
//    [data-alliance-name]    -> full name, e.g. "FAN #2532"
//    [data-alliance-short]   -> short name, e.g. "FAN" (header brand)
//    [data-alliance-number]  -> kingdom number, e.g. "#2532"
//    [data-alliance-tagline] -> tagline
//  (The HTML also contains the same text as a no-JS fallback.)
// ========================================================================
export const ALLIANCE_SHORT = 'FAN';
export const ALLIANCE_NUMBER = '#2532'; // kingdom / server number
export const ALLIANCE_NAME = `${ALLIANCE_SHORT} ${ALLIANCE_NUMBER}`;
export const ALLIANCE_TAGLINE = 'FANFICTION Alliance';

// Logo files live in assets/img/: fan-logo.jpg (512px square: brand mark,
// og:image), fan-banner.jpg (wide landing hero), favicon.png (64px) and
// apple-touch-icon.png (180px). Replace a file at the same path to update it.

const fill = (attr, value) => {
  for (const el of document.querySelectorAll(`[${attr}]`)) el.textContent = value;
};
fill('data-alliance-name', ALLIANCE_NAME);
fill('data-alliance-short', ALLIANCE_SHORT);
fill('data-alliance-number', ALLIANCE_NUMBER);
fill('data-alliance-tagline', ALLIANCE_TAGLINE);
fill('data-year', String(new Date().getFullYear()));
