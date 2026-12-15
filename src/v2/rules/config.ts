import { ELIGIBILITY_CUTOFFS } from './eligibility-settings';
import { Hotline } from './types';

export const RULES_VERSION = 'rules-2026-12-14.1';

const TIER1_USE = 0.8;
const NEED_ASK = 0.12;

export const CUTOFFS = {
  emergency: { popup: 0.65, soft: 0.217 }, // Argus hard-negative retrain (argus-hn-notok-s0-floor4-2026-11-18) tuned cutoffs
  urgency: { drop: 0.8, use: 0.93 }, // score < drop -> drop; drop <= s < use -> ask; s >= use -> use
  // Search reads the same gates: Tier 2 boosts from `use`, Tier 1 from `tier1Use`.
  // Tier 2: s >= use -> use; ask <= s < use -> ask; else drop. Tier 1 is never `ask`: s >= tier1Use -> use; else drop.
  needs: { use: 0.97, tier1Use: TIER1_USE, ask: NEED_ASK },
  options: { primaryMin: NEED_ASK, alwaysShow: 2, fallbackShow: 4 },
  // tier2Max: a Tier 2 score from here makes the AREA clear.
  // kindClearMin (D1 = option D, Lucas 2026-11-23): a Tier 2 score from here makes the
  // KIND clear (results show, no blocking question); below needs.use the area also
  // asks a quiet 'medium' question. When the hits do not hold the query words (match
  // 'none') such a score makes neither area nor kind clear.
  area: { tier1Min: TIER1_USE, tier2Max: 0.5, kindClearMin: 0.45 },
  eligibility: ELIGIBILITY_CUTOFFS,
  needTags: { label: 0.9, vote: 0.7, midVoteFactor: 1.0 },
  nx: { label: 0.07 },
  start: { modelAreasMin: 0.3 },
  // Signal D, measured 2026-11-17 (weak-match-2026-11-17/results.md); Lucas 2026-11-18: ship.
  // Weak match: keyword top score < keywordBelow, best need score < needBelow
  // and vector top score < vectorBelow.
  weakMatch: { keywordBelow: 1, needBelow: 0.9, vectorBelow: 0.55 },
  // The spread question (L0 spread): an area is in play from this score; the
  // question is asked for a query of 1 to this many topic words (`coverageTokens`).
  spread: { areaInPlayMin: 0.05, maxContentWords: 2 },
  maxNeedQuestions: 1,
  optionsPerQuestion: 3,
};

export const DEFAULT_HOTLINES: Hotline[] = [
  { label: 'Crisis line', number: '988' },
  { label: 'Emergency', number: '911' },
];
export const DEFAULT_TOP_AREAS = ['N-HOU', 'N-FOD', 'N-MON'];

export const STEMS = {
  emergency: 'Are you in danger right now?',
  urgencyAsk: 'How soon do you need help?',
  urgencyConfirm: 'Does this look right?',
  start: 'What do you need most?',
  noMatch: 'What do you need help with?',
  area: 'What kind of help with {area}?',
  notice:
    'These results may not match what you typed. Pick what you need below, or try different words.',
  spread: "Which kind of '{word}' do you mean?",
  broaden: 'Need other {area} help too?',
  broadenAreas: 'Need help with anything else?',
  // The label of PHONE_LINE; localizeClarification translates it by this text.
  phoneLine: 'Call 211',
};

/** Shown with no results and in rule R5 (Lucas 2026-11-23). */
export const PHONE_LINE: Hotline = { label: STEMS.phoneLine, number: '211' };

export const LABELS = {
  urgency: {
    'U-1': 'Today',
    'U-2': 'This week',
    'U-3': 'Later',
    'U-4': 'Planning ahead',
  } as Record<string, string>,
  // Answers to STEMS.emergency, for the red popup and the orange soft card
  // alike (Lucas 2026-11-13, question 24, option B2). Same urgency codes.
  emergency: {
    yes: "Yes, I'm in danger right now",
    safeToday: "No, I'm safe, but I need help today",
    safeSoon: "No, I'm safe, I need help soon (within a week)",
  },
};

export interface EligibilityDemoteConfig {
  /** Share of a service's vote removed per unmet restriction clause. */
  step: number;
  /** Least share of the vote a demoted service keeps. */
  floor: number;
}

/**
 * Launch placeholders (Lucas 2026-12-03): Lucas picks the final values after
 * a measurement on real labels. Until then 0.6 and 0.1 stay as they are.
 */
export const ELIGIBILITY_DEMOTE: EligibilityDemoteConfig = {
  step: 0.6,
  floor: 0.1,
};
