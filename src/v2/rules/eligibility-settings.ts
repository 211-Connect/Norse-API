export const PARENT_CREDIT = 0.7;
export const SIBLING_CREDIT = 0.35;

export const CHILD_ONLY_MAX = 18;
export const OLDER_MIN = 50;

export const FALLBACK_CUTOFF = 0.5;
export const HEAD_DEV_THRESHOLDS: Readonly<Record<string, number>> = {
  'E-VET': 0.5546,
  'E-VET-01': 0.6597,
  'E-VET-02': 0.7312,
  'E-DIS': 0.5733,
  'E-DIS-01': 0.9958,
  'E-DIS-02': 0.9736,
  'E-DIS-03': 0.3446,
  'E-DIS-05:hiv': 0.7491,
  'E-DIS-05:cancer': 0.6496,
  'E-ID-02': 0.3158,
  'AGE-CHILD': 0.9931,
  'AGE-OLDER': 0.573,
  'AGE-YOUTH': 0.785,
};

export interface EligibilityCutoffs {
  fallback: number;
  byCode: Readonly<Record<string, number>>;
}

export const ELIGIBILITY_CUTOFFS: EligibilityCutoffs = {
  fallback: FALLBACK_CUTOFF,
  byCode: HEAD_DEV_THRESHOLDS,
};
