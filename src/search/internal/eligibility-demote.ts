export type EligibilityTrait =
  'veteran' | 'child' | 'older' | 'hiv' | 'cancer' | 'tribal' | 'disability';

export interface EligibilityFields {
  elig_status?: string;
  elig_restrictions?: string[];
  elig_need_implied?: string[];
  elig_age_min?: number;
  elig_age_max?: number;
}

export const ELIGIBILITY_SOURCE_FIELDS = [
  'elig_status',
  'elig_restrictions',
  'elig_need_implied',
  'elig_age_min',
  'elig_age_max',
] as const;

const TRAIT_WORDS: Record<EligibilityTrait, string[]> = {
  veteran: [
    'veteran',
    'veterans',
    'vet',
    'vets',
    'military',
    'service member',
    'service members',
    'army',
    'navy',
    'air force',
    'marine',
    'marines',
    'national guard',
    'active duty',
    'va',
    'veterano',
    'veterana',
    'veteranos',
    'militar',
    'militares',
    'ejercito',
    'fuerzas armadas',
  ],
  child: [
    'child',
    'children',
    'kid',
    'kids',
    'baby',
    'babies',
    'infant',
    'toddler',
    'son',
    'daughter',
    'teen',
    'teens',
    'teenager',
    'youth',
    'minor',
    'boy',
    'girl',
    'nino',
    'nina',
    'ninos',
    'hijo',
    'hija',
    'hijos',
    'bebe',
    'menor',
    'adolescente',
    'joven',
    'jovenes',
  ],
  older: [
    'senior',
    'seniors',
    'elderly',
    'elder',
    'older adult',
    'older adults',
    'aged',
    'retired',
    'retiree',
    'anciano',
    'anciana',
    'ancianos',
    'adulto mayor',
    'adultos mayores',
    'personas mayores',
    'tercera edad',
    'jubilado',
  ],
  hiv: ['hiv', 'aids', 'vih', 'sida'],
  cancer: [
    'cancer',
    'chemo',
    'chemotherapy',
    'oncology',
    'tumor',
    'quimioterapia',
  ],
  tribal: [
    'native',
    'native american',
    'american indian',
    'alaska native',
    'native hawaiian',
    'tribal',
    'tribe',
    'indigenous',
    'indigena',
    'nativo americano',
    'tribu',
  ],
  disability: [
    'disabled',
    'disability',
    'disabilities',
    'handicapped',
    'wheelchair',
    'blind',
    'deaf',
    'low vision',
    'hard of hearing',
    'developmental',
    'dda',
    'autism',
    'autistic',
    'discapacidad',
    'discapacitado',
    'silla de ruedas',
    'ciego',
    'sordo',
  ],
};

const escapeRegex = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const TRAIT_PATTERNS = (
  Object.entries(TRAIT_WORDS) as [EligibilityTrait, string[]][]
).map(
  ([trait, words]) =>
    [
      trait,
      new RegExp(
        `(?<![a-z0-9])(?:${words.map(escapeRegex).join('|')})(?![a-z0-9])`,
      ),
    ] as const,
);

const AGE_PATTERNS = [
  /(?<![a-z0-9])(\d{1,3})\s*-?\s*(?:years?|yrs?|yo|y\/o|anos)(?:\s*-?\s*old)?(?![a-z0-9])/g,
  /(?<![a-z0-9])(?:i am|i'm|im|age|aged|ages|age of|tengo)\s+(\d{1,3})(?![a-z0-9])/g,
];

const INFANT_AGE =
  /(?<![a-z0-9])\d{1,2}\s*-?\s*(?:months?|mos?|weeks?|meses|semanas)(?:\s*-?\s*old)?(?![a-z0-9])/;

export function normalizeQuery(query: string): string {
  return query
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^a-z0-9'/+ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function traitsNamedByQuery(query: string): Set<EligibilityTrait> {
  const q = normalizeQuery(query);
  return new Set(
    TRAIT_PATTERNS.filter(([, re]) => re.test(q)).map(([trait]) => trait),
  );
}

export function agesStatedInQuery(query: string): number[] {
  const q = normalizeQuery(query);
  const ages: number[] = [];
  if (INFANT_AGE.test(q)) ages.push(0);
  for (const re of AGE_PATTERNS) {
    for (const m of q.matchAll(re)) {
      const n = Number(m[1]);
      if (n >= 0 && n <= 120) ages.push(n);
    }
  }
  return [...new Set(ages)];
}

const FACET_TRAITS: [RegExp, EligibilityTrait][] = [
  [/^E-VET(-\d+)?$/, 'veteran'],
  [/^E-DIS-06$/, 'hiv'],
  [/^E-DIS-05:cancer$/, 'cancer'],
  [/^E-ID-02$/, 'tribal'],
  [/^E-DIS(-0[1-3])?$/, 'disability'],
];

const traitOfValue = (value: string): EligibilityTrait | undefined =>
  FACET_TRAITS.find(([re]) => re.test(value.trim()))?.[1];

const isAgeValue = (value: string): boolean =>
  /^E-AGE(-\d+)?$/.test(value.trim());

const finite = (n: unknown): n is number =>
  typeof n === 'number' && Number.isFinite(n);

function ageRestricted(fields: EligibilityFields): boolean {
  const { elig_age_min: min, elig_age_max: max } = fields;
  return (finite(max) && max < 18) || (finite(min) && min >= 50);
}

function ageMet(
  fields: EligibilityFields,
  named: Set<EligibilityTrait>,
  ages: number[],
): boolean {
  if (!ageRestricted(fields)) return true;
  const min = finite(fields.elig_age_min) ? fields.elig_age_min : 0;
  const max = finite(fields.elig_age_max) ? fields.elig_age_max : 120;
  if (ages.some((a) => a >= min && a <= max)) return true;
  if (max < 18 && named.has('child')) return true;
  if (min >= 50 && named.has('older')) return true;
  return false;
}

/**
 * True when the service serves only a group the query did not name. Unknown
 * stays safe: a status other than `labelled`, a missing field, a clause with a
 * value outside the v0 vocabulary, or a malformed field all return false.
 */
export function isRestrictedForQuery(
  fields: EligibilityFields | undefined,
  query: string,
): boolean {
  if (!fields || fields.elig_status !== 'labelled') return false;
  const named = traitsNamedByQuery(query);
  const ages = agesStatedInQuery(query);
  const implied = new Set(
    Array.isArray(fields.elig_need_implied) ? fields.elig_need_implied : [],
  );
  const clauses = Array.isArray(fields.elig_restrictions)
    ? fields.elig_restrictions.filter((c) => typeof c === 'string')
    : [];
  let ageInClause = false;
  for (const clause of clauses) {
    if (implied.has(clause)) continue;
    const values = clause
      .split('|')
      .map((v) => v.trim())
      .filter(Boolean);
    if (values.length === 0) continue;
    const known = values.every((v) => isAgeValue(v) || traitOfValue(v));
    if (!known) continue;
    let met = false;
    for (const v of values) {
      if (isAgeValue(v)) {
        ageInClause = true;
        if (ageMet(fields, named, ages)) met = true;
      } else if (named.has(traitOfValue(v) as EligibilityTrait)) met = true;
    }
    if (!met) return true;
  }
  if (!ageInClause && !ageMet(fields, named, ages)) return true;
  return false;
}
