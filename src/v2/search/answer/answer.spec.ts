import Ajv from 'ajv';
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { dirname, join } from 'path';
import {
  isMarkedNotStorable,
  markNotStorable,
} from '../../../common/interceptors/cdn-cache-control.interceptor';
import {
  SPOKANE,
  oldAnswer,
  oldHit,
  typedOfferedAnswer,
  typedUsedAnswer,
} from '../../../common/testing/v2-old-answer';
import { toSwitchDayAnswer } from './index';

const hit = (n: number, extra: Record<string, unknown> = {}) =>
  oldHit(n, extra);

const plainHit = (n: number) =>
  oldHit(n, { group_total: undefined, distance_miles: 1.5 });

const internal = (over: Record<string, unknown> = {}) =>
  oldAnswer({
    search: {
      ...oldAnswer().search,
      hits: {
        total: { value: 40, relation: 'eq' },
        max_score: null,
        hits: [plainHit(1), oldHit(2, { crisis_pin: true, folded: true })],
      },
    },
    nearby: undefined,
    corrected_query: undefined,
    pins: undefined,
    need_tabs: undefined,
    intent: {
      query: null,
      needs: [],
      urgency: { value: 'U-3', source: 'default', state: 'ask' },
    },
    clarification: { rules_version: 'r1', questions: [] },
    ...over,
  });

const typedSeattle = () =>
  typedUsedAnswer({ clarification: { rules_version: 'r1', questions: [] } });

const typedUnsure = () =>
  typedOfferedAnswer({ clarification: { rules_version: 'r1', questions: [] } });

const allNotices = () =>
  internal({
    partial: true,
    weak_match: true,
    nearby: 'none',
    need_tabs_failed: true,
    location_used: { source: 'none', town_lookup_failed: true },
    corrected_query: 'food pantry',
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
  'summary',
  'attribution',
  'tenant_id',
  'service_id',
  'service_at_location_id',
  'service_area_id',
  'service_alert',
  'service_alert_start_date',
  'service_alternate_name',
  'service_own_name',
  'service_description',
  'service_summary',
  'location_name',
  'location_alternate_name',
  'location_description',
  'location_summary',
  'organization_id',
  'organization_alternate_name',
  'organization_description',
  'organization_summary',
];

describe('toSwitchDayAnswer', () => {
  it('keeps an internal field that nobody published out of the answer', () => {
    const options = { debug: true };
    const out = toSwitchDayAnswer(
      internal({ eligibility_signal: { status: 'ok', codes: ['VETERAN'] } }),
      options,
    );
    expect(out).not.toHaveProperty('eligibility_signal');
    expect(out).toEqual(toSwitchDayAnswer(internal(), options));
  });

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
      organization_name: 'Organization 1',
      phone: '555-0101',
      application_process: 'Call 1',
      address: {
        address_1: '1 Main St',
        address_2: 'Suite 1',
        city: 'Spokane',
        state: 'WA',
        postal_code: '99201',
        country: 'US',
        type: 'physical',
      },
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
  });

  it('sends an empty string, list, object or null for what is unknown', () => {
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
      address: {
        address_1: '',
        address_2: '',
        city: '',
        state: '',
        postal_code: '',
        country: '',
        type: '',
      },
      lat: null,
      lng: null,
      taxonomies: [],
      taxonomy_names: {},
      facets: {},
      attribute_values: {},
      priority: null,
      minimum_age: null,
      maximum_age: null,
      pinned: false,
    });
    for (const f of textFields.filter((name) => name !== 'id')) {
      expect((out.results[0] as unknown as Record<string, unknown>)[f]).toBe(
        '',
      );
    }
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
      relevance_cutoff: { matched_before_cutoff: 60 },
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
        score: 1.5,
        sort: [1, 'id-1'],
      },
      {
        id: 'id-2',
        index: 'hybrid_search_resources_en_v1',
        score: 2.5,
        sort: [2, 'id-2'],
      },
    ]);
  });

  it('adds the place facts of an area search to debug, and nothing without debug=true', () => {
    const answer = typedOfferedAnswer();
    expect(toSwitchDayAnswer(answer, { debug: true }).debug).toMatchObject({
      distance: 5,
      radius_match: 'any',
      unlocated: 'exclude',
      matched_text: ['Seattle'],
      offer_reason: 'weak_match',
    });
    expect(toSwitchDayAnswer(answer, { debug: false })).not.toHaveProperty(
      'debug',
    );
  });

  it('has no area or offer in debug without a place', () => {
    const { debug } = toSwitchDayAnswer(internal(), { debug: true });
    expect(debug?.matched_text).toEqual([]);
    expect(debug).not.toHaveProperty('distance');
    expect(debug).not.toHaveProperty('offer_reason');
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

  it('has no clarification block: questions and rules_version are at the top', () => {
    const out = toSwitchDayAnswer(internal(), { debug: false });
    expect(out).not.toHaveProperty('clarification');
    expect(out.questions).toEqual([]);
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
  const withEveryQuestion = () =>
    internal({
      weak_match: true,
      clarification: {
        rules_version: 'r1',
        questions: [
          ['emergency', '', 'emergency', 'popup'],
          ['emergency', '', 'emergency', 'with_results'],
          ['urgency_ask', '', 'urgency', 'with_results'],
          ['urgency_confirm', '', 'urgency', 'with_results'],
          ['start', '', 'need', 'before_results'],
          ['start', '', 'need', 'with_results'],
          ['spread', '', 'need', 'before_results'],
          ['spread', '', 'need', 'with_results'],
          ['no_match', '', 'need', 'before_results'],
          ['no_match', '', 'need', 'with_results'],
          ['area', 'N-FOD', 'need', 'before_results'],
          ['area', 'N-FOD', 'need', 'with_results'],
          ['broaden', 'N-FOD', 'need', 'with_results'],
          ['broaden', '', 'need', 'with_results'],
        ].map(([kind, about, type, placement]) => ({
          ...askedQuestion,
          kind,
          about,
          type,
          placement,
          stem: `${kind} ${placement}`,
        })),
        notice: { kind: 'may_not_match', text: 'These may not match.' },
        phone_line: { label: 'Call 211', number: '211' },
      },
    });
  const withQuestion = (question: object) =>
    internal({ clarification: { rules_version: 'r1', questions: [question] } });

  it('an answer with a question is valid: no id', () => {
    const out = toSwitchDayAnswer(withQuestion(askedQuestion), {
      debug: false,
    });
    expect(out.questions[0]).not.toHaveProperty('id');
    expect(validate(out)).toBe(true);
  });

  it.each(['kind', 'about', 'level', 'stem', 'options'])(
    'a question without %s is not valid',
    (field) => {
      const out = toSwitchDayAnswer(withQuestion(askedQuestion), {
        debug: false,
      });
      const { [field]: _gone, ...rest } = out.questions[0] as unknown as Record<
        string,
        unknown
      >;
      void _gone;
      expect(validate({ ...out, questions: [rest] })).toBe(false);
    },
  );

  it('an answer without questions is not valid', () => {
    const { questions: _gone, ...rest } = toSwitchDayAnswer(internal(), {
      debug: false,
    });
    void _gone;
    expect(validate(rest)).toBe(false);
  });

  it.each([
    ['complete', internal(), false],
    ['partial with debug', internal({ partial: true }), true],
    ['typed place', typedSeattle(), false],
    ['typed unsure', typedUnsure(), false],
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
    ['typed-unsure', typedUnsure(), false],
    ['all-notices', allNotices(), false],
    ['questions', withEveryQuestion(), false],
  ])(
    'matches the saved switch-day-answer.%s.json fixture',
    (name, answer, debug) => {
      const file = join(
        __dirname,
        '__fixtures__',
        `switch-day-answer.${name}.json`,
      );
      const place = name.startsWith('typed')
        ? { region: [SPOKANE.id], regions: new Map([[SPOKANE.id, SPOKANE]]) }
        : undefined;
      const actual = `${JSON.stringify(toSwitchDayAnswer(answer, { debug, place }), null, 2)}\n`;
      if (process.env.UPDATE_FIXTURES === '1') {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, actual);
      }
      expect(actual).toBe(readFileSync(file, 'utf8'));
    },
  );
});
