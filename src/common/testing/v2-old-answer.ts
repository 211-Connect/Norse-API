import type { V2SearchResponseDto } from '../../v2/search/dto/v2-search-response.dto';

export type OldAnswer = V2SearchResponseDto & {
  partial?: true;
  relevance_cutoff?: unknown;
};

export const SEATTLE = {
  id: 'place:5363000',
  type: 'place',
  name: 'Seattle',
  state: 'WA',
  centroid: { lat: 47.6, lng: -122.33 },
} as const;

export const SPOKANE = {
  id: 'place:5367000',
  type: 'place',
  name: 'Spokane',
  state: 'WA',
  centroid: { lat: 47.66, lng: -117.43 },
} as const;

export const TACOMA = {
  id: 'place:5370000',
  type: 'place',
  name: 'Tacoma',
  state: 'WA',
  centroid: { lat: 47.25, lng: -122.44 },
} as const;

export const oldSource = (n: number) => ({
  id: `id-${n}`,
  service_at_location_id: `sal-${n}`,
  service_id: `svc-${n}`,
  service_area_id: `area-${n}`,
  tenant_id: `tenant-${n}`,
  name: `Service ${n}`,
  description: `Description ${n}`,
  summary: `Summary ${n}`,
  phone: `555-010${n}`,
  url: `https://example.org/${n}`,
  email: `help${n}@example.org`,
  schedule: `Weekdays ${n}`,
  priority: n,
  pinned: true,
  attribution: `211 source ${n}`,
  minimum_age: 18,
  maximum_age: 64,
  service: {
    name: `Own service name ${n}`,
    alert: `Alert ${n}`,
    alert_start_date: '2026-09-08',
    alternate_name: `Other service name ${n}`,
    description: `Own service description ${n}`,
    summary: `Service summary ${n}`,
    eligibility: `Eligibility ${n}`,
    application_process: `Call ${n}`,
  },
  location: {
    name: `Location ${n}`,
    alternate_name: `Other location name ${n}`,
    description: `Location description ${n}`,
    summary: `Location summary ${n}`,
    point: { type: 'Point', coordinates: [-117.4, 47.65] },
    physical_address: {
      address_1: `${n} Main St`,
      address_2: `Suite ${n}`,
      city: 'Spokane',
      state: 'WA',
      postal_code: '99201',
      country: 'US',
      type: 'physical',
    },
  },
  organization: {
    id: `org-${n}`,
    name: `Organization ${n}`,
    alternate_name: `Other organization name ${n}`,
    description: `Organization description ${n}`,
    summary: `Organization summary ${n}`,
  },
  taxonomies: [
    {
      code: 'BD-1800',
      name: 'Food',
      description: 'Food programs',
      old_codes: ['BD-180'],
      use_references: ['Meals'],
      see_also_references: [{ code: 'BD-5000', name: 'Pantries' }],
    },
  ],
  taxonomy_names: { 'BD-1800': { en: 'Food' } },
  facets: { county: ['Spokane'] },
  attribute_values: { wheelchair: `yes ${n}` },
});

export const oldHit = (n: number, extra: Record<string, unknown> = {}) => ({
  _index: 'hybrid_search_resources_en_v1',
  _id: `id-${n}`,
  _score: n + 0.5,
  sort: [n, `id-${n}`],
  matched_needs: ['N-HOU-02'],
  also_at_count: 1,
  group_key: 'g1',
  group_size: 2,
  group_total: 3,
  distance_miles: 1.5,
  _source: oldSource(n),
  ...extra,
});

export const oldAnswer = (over: Record<string, unknown> = {}): OldAnswer =>
  ({
    search: {
      took: 12,
      timed_out: false,
      _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
      hits: {
        total: { value: 40, relation: 'eq' },
        max_score: 2.5,
        hits: [oldHit(1), oldHit(2, { crisis_pin: true, folded: true })],
      },
    },
    relevance_cutoff: { matched_before_cutoff: 60 },
    facets: [
      {
        key: 'county',
        name: { en: 'County', locale: 'County' },
        values: [{ en: 'Spokane', locale: 'Spokane', doc_count: 4 }],
      },
    ],
    grouped_by: 'location',
    weak_match: false,
    nearby: 'some',
    corrected_query: 'food pantry',
    pins: [
      {
        id: 'id-1',
        lat: 47.65,
        lng: -117.4,
        name: 'Service 1',
        service_at_location_id: 'sal-1',
        group_key: 'g1',
        needs: ['N-HOU'],
      },
    ],
    need_tabs: [
      {
        key: 'all_results',
        count: 40,
        areas: ['N-HOU'],
        ids: ['id-1'],
        default: true,
        facets: [],
      },
    ],
    intent: {
      query: 'food pantry',
      taxonomy: [{ value: 'BD-1800', source: 'caller' }],
      needs: [
        {
          value: 'N-FOD-02',
          source: 'inferred',
          state: 'use',
          confidence: 0.9,
          description: 'You need food.',
          urgency: { value: 'U-1', source: 'caller', state: 'use' },
        },
      ],
      urgency: { value: 'U-3', source: 'default', state: 'ask' },
    },
    clarification: {
      rules_version: 'r1',
      questions: [
        {
          kind: 'area',
          about: 'N-FOD',
          type: 'need',
          placement: 'before_results',
          stem: 'Which kind of food help?',
          options: [
            {
              label: 'Food Pantry',
              parameter: 'needs',
              value: 'N-FOD-02',
              results_count: 3,
            },
          ],
          multi_select: true,
          allow_other: true,
          none_of_these: true,
        },
      ],
      notice: { kind: 'may_not_match', text: 'These may not match.' },
      phone_line: { label: '211', number: '211' },
    },
    model_version: 'm1',
    rules_version: 'r1',
    ...over,
  }) as unknown as OldAnswer;

const area = {
  distance: 5,
  radius_match: 'any',
  unlocated: 'exclude',
};

export const typedUsedAnswer = (over: Record<string, unknown> = {}) =>
  oldAnswer({
    resolved_location: { regions: [SEATTLE], ...area },
    location_used: {
      source: 'query',
      region: SEATTLE,
      matched_text: 'Seattle',
    },
    ...over,
  });

export const typedOfferedAnswer = (over: Record<string, unknown> = {}) =>
  oldAnswer({
    resolved_location: { regions: [SPOKANE], ...area },
    location_used: { source: 'request' },
    location_note: {
      type: 'offer',
      reason: 'weak_match',
      options: [{ region: SEATTLE, matched_text: 'Seattle' }],
    },
    ...over,
  });

export const selectedUsedAnswer = (over: Record<string, unknown> = {}) =>
  oldAnswer({
    resolved_location: { regions: [SPOKANE], ...area },
    location_used: { source: 'request', town_lookup_failed: true },
    ...over,
  });
