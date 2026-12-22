import Ajv from 'ajv';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import {
  isMarkedNotStorable,
  markNotStorable,
} from '../../../common/interceptors/cdn-cache-control.interceptor';
import { V2SearchResponseDto } from '../dto/v2-search-response.dto';
import { toSwitchDayAnswer } from './index';

const hit = (n: number, extra: Record<string, unknown> = {}) => ({
  _index: 'hybrid_search_resources_en_v1',
  _id: `id-${n}`,
  _score: null,
  sort: [1, `id-${n}`],
  matched_needs: ['N-HOU-02'],
  also_at_count: 1,
  group_key: 'g1',
  group_size: 2,
  distance_miles: 1.5,
  _source: {
    id: `id-${n}`,
    name: `Service ${n}`,
    description: null,
    phone: '555-0100',
    url: null,
    email: null,
    schedule: null,
    service: {
      name: `Service ${n}`,
      eligibility: null,
      application_process: 'Call',
    },
    organization: { name: 'Org' },
    location: {
      point: { type: 'Point', coordinates: [-117.4, 47.65] },
      physical_address: {
        address_1: '1 Main St',
        address_2: null,
        city: 'Spokane',
        state: 'WA',
        postal_code: '99201',
      },
    },
  },
  ...extra,
});

const internal = (over: Record<string, unknown> = {}) =>
  ({
    search: {
      took: 12,
      timed_out: false,
      _shards: { total: 1, successful: 1, skipped: 0, failed: 0 },
      hits: {
        total: { value: 40, relation: 'eq' },
        max_score: null,
        hits: [hit(1), hit(2, { crisis_pin: true, folded: true })],
      },
    },
    relevance_cutoff: { kept: 40 },
    facets: [],
    grouped_by: 'location',
    weak_match: false,
    intent: {
      query: null,
      needs: [],
      urgency: { value: 'U-3', source: 'default', state: 'ask' },
    },
    clarification: { rules_version: 'r1', questions: [] },
    model_version: 'm',
    rules_version: 'r1',
    ...over,
  }) as unknown as V2SearchResponseDto;

const seattle = {
  id: 'place:5363000',
  type: 'place',
  name: 'Seattle',
  state: 'WA',
  centroid: { lat: 47.6, lng: -122.33 },
};

const typedSeattle = () =>
  internal({
    intent: {
      query: 'food in Seattle',
      needs: [
        {
          value: 'N-FOO-01',
          source: 'inferred',
          state: 'use',
          urgency: { value: 'U-3', source: 'default', state: 'ask' },
        },
      ],
      urgency: { value: 'U-3', source: 'default', state: 'ask' },
    },
    resolved_location: {
      regions: [seattle],
      distance: 0,
      radius_match: 'any',
      unlocated: 'exclude',
    },
    location_used: {
      source: 'query',
      region: seattle,
      matched_text: 'Seattle',
    },
  });

const allNotices = () =>
  internal({
    partial: true,
    weak_match: true,
    nearby: 'none',
    need_tabs_failed: true,
    location_used: { source: 'none', town_lookup_failed: true },
  });

const textFields = [
  'id',
  'service_name',
  'organization_name',
  'phone',
  'url',
  'email',
  'schedule',
  'description',
  'eligibility',
  'application_process',
  'address',
];

describe('toSwitchDayAnswer', () => {
  it('maps crisis_more to the flat result shape', () => {
    const out = toSwitchDayAnswer(internal({ crisis_more: [hit(9)] }), {
      debug: false,
    });
    expect(out.crisis_more).toHaveLength(1);
    expect(out.crisis_more?.[0]).toMatchObject({
      id: 'id-9',
      service_name: 'Service 9',
    });
    expect(out.crisis_more?.[0]).not.toHaveProperty('_source');
  });

  it('uses the hit _id as the result id, the same id need_tabs ids carry', () => {
    const h = hit(3);
    (h._source as Record<string, unknown>).id = 'other';
    const out = toSwitchDayAnswer(
      internal({ search: { hits: { total: 1, hits: [h] } } }),
      { debug: false },
    );
    expect(out.results[0].id).toBe('id-3');
  });

  it('leaves out a non-finite distance_miles', () => {
    const out = toSwitchDayAnswer(
      internal({
        search: {
          hits: { total: 1, hits: [hit(4, { distance_miles: NaN })] },
        },
      }),
      { debug: false },
    );
    expect(out.results[0]).not.toHaveProperty('distance_miles');
  });

  it('gives total_items and flat results[] from the hits', () => {
    const out = toSwitchDayAnswer(internal(), { debug: false });
    expect(out.total_items).toBe(40);
    expect(out.results).toHaveLength(2);
    expect(out.results[0]).toMatchObject({
      id: 'id-1',
      service_name: 'Service 1',
      organization_name: 'Org',
      phone: '555-0100',
      application_process: 'Call',
      address: '1 Main St, Spokane, WA 99201',
      lat: 47.65,
      lng: -117.4,
      distance_miles: 1.5,
      matched_needs: ['N-HOU-02'],
      group_key: 'g1',
      group_size: 2,
    });
    expect(out.results[1]).toMatchObject({ crisis_pin: true, folded: true });
    expect(out).not.toHaveProperty('search');
    expect(out.results[0]).not.toHaveProperty('also_at_count');
    expect(out.results[0]).not.toHaveProperty('_source');
  });

  it('sends every text field of every result as a string, never null', () => {
    const out = toSwitchDayAnswer(internal(), { debug: false });
    for (const r of out.results) {
      for (const f of textFields) {
        expect(typeof (r as unknown as Record<string, unknown>)[f]).toBe(
          'string',
        );
      }
    }
    expect(out.results[0].email).toBe('');
    expect(out.results[0].eligibility).toBe('');
  });

  it('keeps a result with no source or no point whole', () => {
    const bare = { _index: 'i', _id: 'x', _source: { id: 'x' } };
    const out = toSwitchDayAnswer(
      internal({
        search: {
          ...internal().search,
          hits: { total: 1, hits: [bare] },
        },
      }),
      { debug: false },
    );
    expect(out.total_items).toBe(1);
    expect(out.results[0]).toMatchObject({
      id: 'x',
      address: '',
      lat: null,
      lng: null,
    });
  });

  it('has no debug block without debug=true', () => {
    const out = toSwitchDayAnswer(internal(), { debug: false });
    expect(out).not.toHaveProperty('debug');
    for (const key of ['took', 'timed_out', '_shards', 'relevance_cutoff']) {
      expect(JSON.stringify(out)).not.toContain(`"${key}"`);
    }
  });

  it('has the debug block with debug=true', () => {
    const out = toSwitchDayAnswer(internal(), { debug: true });
    expect(out.debug).toMatchObject({
      took: 12,
      timed_out: false,
      relevance_cutoff: { kept: 40 },
    });
    expect(out.debug?._shards).toEqual({
      total: 1,
      successful: 1,
      skipped: 0,
      failed: 0,
    });
    expect(out.debug?.hits).toEqual([
      {
        id: 'id-1',
        index: 'hybrid_search_resources_en_v1',
        score: null,
        sort: [1, 'id-1'],
      },
      {
        id: 'id-2',
        index: 'hybrid_search_resources_en_v1',
        score: null,
        sort: [1, 'id-2'],
      },
    ]);
  });

  it('adds the partial notice whenever the answer is partial, with or without debug', () => {
    const partial = internal({ partial: true });
    for (const debug of [false, true]) {
      const out = toSwitchDayAnswer(partial, { debug });
      expect(out.notices).toEqual([
        { code: 'partial_results', text: expect.any(String) },
      ]);
      expect(out).not.toHaveProperty('partial');
    }
  });

  it('has no notices on a complete answer', () => {
    expect(toSwitchDayAnswer(internal(), { debug: false })).not.toHaveProperty(
      'notices',
    );
  });

  it('drops clarification.rules_version and keeps the top-level one', () => {
    const out = toSwitchDayAnswer(internal(), { debug: false });
    expect(out.clarification).not.toHaveProperty('rules_version');
    expect(out.clarification.questions).toEqual([]);
    expect(out.rules_version).toBe('r1');
  });

  it('keeps the not-storable mark of the answer it maps', () => {
    expect(
      isMarkedNotStorable(toSwitchDayAnswer(internal(), { debug: false })),
    ).toBe(false);
    expect(
      isMarkedNotStorable(
        toSwitchDayAnswer(markNotStorable(internal()), { debug: false }),
      ),
    ).toBe(true);
  });

  it('does not change the answer it maps (the cache holds it)', () => {
    const answer = internal({ partial: true });
    const before = JSON.stringify(answer);
    toSwitchDayAnswer(answer, { debug: true });
    expect(JSON.stringify(answer)).toBe(before);
  });

  it('has a need_names entry for every need code in the answer', () => {
    const out = toSwitchDayAnswer(
      internal({
        search: {
          ...internal().search,
          hits: {
            total: 1,
            hits: [hit(1, { matched_needs: ['N-HOU-02', 'N-FOD'] })],
          },
        },
        intent: {
          query: null,
          needs: [{ value: 'N-LEG-01', source: 'caller', state: 'use' }],
          urgency: { value: 'U-3', source: 'default', state: 'ask' },
        },
      }),
      { debug: false, locale: 'en' },
    );
    expect(out.need_names).toEqual({
      'N-HOU-02': 'Keeping My Home',
      'N-FOD': 'Food & Water',
      'N-LEG-01': expect.any(String),
    });
  });

  it('leaves out need_names when the answer holds no need code', () => {
    const answer = internal({
      search: {
        ...internal().search,
        hits: { total: 1, hits: [hit(1, { matched_needs: undefined })] },
      },
    });
    expect(toSwitchDayAnswer(answer, { debug: false })).not.toHaveProperty(
      'need_names',
    );
  });

  it('keeps the largest default page under 64 kB', () => {
    const hits = Array.from({ length: 25 }, (_, i) =>
      hit(i, {
        _source: {
          ...hit(i)._source,
          description: 'd'.repeat(600),
          schedule: 's'.repeat(200),
        },
      }),
    );
    const out = toSwitchDayAnswer(
      internal({
        search: { ...internal().search, hits: { total: 25, hits } },
      }),
      { debug: false },
    );
    expect(Object.keys(out.need_names ?? {}).length).toBeGreaterThan(0);
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThan(64 * 1024);
  });
});

describe('contract: the answer matches the OpenAPI document', () => {
  const doc = JSON.parse(
    readFileSync(
      join(__dirname, '../../../../docs/openapi/v2-search.openapi.json'),
      'utf8',
    ),
  );
  const withoutBareNullable = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(withoutBareNullable);
    if (node && typeof node === 'object') {
      const { nullable, allOf, ...others } = node as Record<string, unknown>;
      if (nullable === true && Array.isArray(allOf) && !('type' in node)) {
        return {
          anyOf: [withoutBareNullable({ ...others, allOf }), { type: 'null' }],
        };
      }
      const entries = Object.entries(node).filter(
        ([key]) => key !== 'nullable' || 'type' in node,
      );
      return Object.fromEntries(
        entries.map(([key, value]) => [key, withoutBareNullable(value)]),
      );
    }
    return node;
  };
  const ajv = new Ajv({ strict: false, allErrors: true });
  ajv.addSchema({ $id: 'doc', ...(withoutBareNullable(doc) as object) });
  const validate = ajv.compile({
    $ref: 'doc#/components/schemas/V2SearchAnswerDto',
  });

  const askedQuestion = {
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
  };
  const withQuestion = (question: object) =>
    internal({ clarification: { rules_version: 'r1', questions: [question] } });

  it('an answer with a question is valid: kind and about, no id', () => {
    const out = toSwitchDayAnswer(withQuestion(askedQuestion), {
      debug: false,
    });
    expect(out.clarification.questions[0]).not.toHaveProperty('id');
    expect(validate(out)).toBe(true);
  });

  it.each(['kind', 'about'])('a question without %s is not valid', (field) => {
    const { [field]: _gone, ...rest } = askedQuestion as Record<
      string,
      unknown
    >;
    void _gone;
    const out = toSwitchDayAnswer(withQuestion(rest), { debug: false });
    expect(validate(out)).toBe(false);
  });

  it.each([
    ['complete', internal(), false],
    ['partial with debug', internal({ partial: true }), true],
    ['typed place', typedSeattle(), false],
    ['with every notice', allNotices(), false],
  ])('%s answer is valid', (_name, answer, debug) => {
    const out = toSwitchDayAnswer(answer, { debug });
    expect({ valid: validate(out), errors: validate.errors }).toEqual({
      valid: true,
      errors: null,
    });
  });

  it.each([
    ['default', internal(), false],
    ['debug-partial', internal({ partial: true }), true],
    ['typed-place', typedSeattle(), false],
    ['all-notices', allNotices(), false],
  ])(
    'matches the saved switch-day-answer.%s.json fixture',
    (name, answer, debug) => {
      const file = join(
        __dirname,
        '__fixtures__',
        `switch-day-answer.${name}.json`,
      );
      const place =
        name === 'typed-place' ? { region: ['place:5367000'] } : undefined;
      const actual = `${JSON.stringify(toSwitchDayAnswer(answer, { debug, place }), null, 2)}\n`;
      if (process.env.UPDATE_FIXTURES === '1') {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, actual);
      }
      expect(actual).toBe(readFileSync(file, 'utf8'));
    },
  );
});
