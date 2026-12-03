// Vendored from FairretCantCode.github.io (ui-simplify @ a0e30fc), js/skill-rule.js. Only import paths changed
// (db.js now comes from ../kingshot-sim/). Do not edit by hand; re-copy from upstream instead.
// Expedition skill levels ASSUMED from hero stars. Screenshots never show skill levels, so nothing
// here is read from an image. Pure function; the UI always labels the result "assumed".
//
// Sourced for Kingshot (community guides, no official page, so confidence is "medium"):
//  - "Level 5 requires 4 stars": kingshotmastery.com/guides/bear-hunt
//  - 4 stars "unlocks the fifth level of a hero's skills":
//    kingshotguide.com/guides/hero-progression-investment-guide
//  - 4 stars "unlocks level-5 skills": kingshotcalculator.net/guides/hero-development-guide
//  - 5 is the maximum skill level: kingshotmastery.com/guides/kingshot-conquest-guide
//  - 3 Expedition skills for legendary (mythic) heroes, 2 for epic:
//    kingshotmastery.com/guides/hero-skills-and-builds
// The guides don't separate skills 1, 2 and 3 or legendary and epic, and don't mention hero level.
//
// NOT sourced for Kingshot: the caps below 4 stars. Guides for Whiteout Survival (a related game)
// give cap = stars + 1, and its Molly table has a lower cap for skill 3, so nothing is assumed there.
// The cap says what a hero CAN have, not what the player upgraded, so it is an upper limit.
export const SKILL_SLOTS = { legendary: 3, epic: 2 };

// -> { levels: [l1, l2, l3] (null = not assumed), assumed: boolean, confidence, reason }
export function assumedSkillLevels({ stars, rarity } = {}) {
  const none = (reason) => ({ levels: [null, null, null], assumed: false, confidence: 'none', reason });
  if (!Number.isInteger(stars) || stars < 0 || stars > 5) return none('stars unknown, so nothing is assumed');
  const n = SKILL_SLOTS[rarity];
  if (!n) return none('hero not chosen, or its rarity has no sourced rule, so nothing is assumed');
  if (stars < 4) return none(`${stars}★: no Kingshot source gives the skill cap below 4★, so enter the levels yourself`);
  return {
    levels: [0, 1, 2].map(i => (i < n ? 5 : null)),
    assumed: true,
    confidence: 'medium',
    reason: `assumed, not read: ${stars}★ allows skill level 5, the maximum (community guides). The real levels can be lower`,
  };
}
