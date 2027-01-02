export const URGENCY = {
  dangerNow: 'U-0',
  today: 'U-1',
  thisWeek: 'U-2',
  later: 'U-3',
  planningAhead: 'U-4',
  notSaid: 'U-X',
} as const;

export type UrgencyCode = (typeof URGENCY)[keyof typeof URGENCY];

export type ModelUrgencyLevel = Exclude<
  UrgencyCode,
  typeof URGENCY.dangerNow | typeof URGENCY.notSaid
>;

export const MODEL_URGENCY_LEVELS: readonly ModelUrgencyLevel[] = [
  URGENCY.today,
  URGENCY.thisWeek,
  URGENCY.later,
  URGENCY.planningAhead,
];
