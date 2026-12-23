import { V2SearchResponseDto } from '../dto/v2-search-response.dto';
import { toSwitchDayAnswer } from './index';
import { NOTICE_TEXT, noticesOf } from './notices';

const leader = (extra: Record<string, unknown> = {}) => ({
  _id: 'a',
  group_key: 'g1',
  ...extra,
});

const answer = (over: Record<string, unknown> = {}) =>
  ({
    search: {
      took: 1,
      timed_out: false,
      _shards: {},
      hits: { total: { value: 0, relation: 'eq' }, max_score: null, hits: [] },
    },
    facets: [],
    grouped_by: 'location',
    weak_match: false,
    intent: { query: null, needs: [], urgency: {} },
    clarification: { rules_version: 'r', questions: [] },
    ...over,
  }) as unknown as Parameters<typeof noticesOf>[0];

const codes = (over: Record<string, unknown>) =>
  noticesOf(answer(over)).map((n) => n.code);

describe('noticesOf', () => {
  it('says nothing about a complete answer', () => {
    expect(noticesOf(answer())).toEqual([]);
  });

  it.each([
    ['partial_results', { partial: true }],
    ['weak_match', { weak_match: true }],
    ['no_nearby_results', { nearby: 'none' }],
    ['need_tabs_failed', { need_tabs_failed: true }],
    [
      'town_lookup_failed',
      { location_used: { source: 'none', town_lookup_failed: true } },
    ],
  ])('gives %s for its own state', (code, over) => {
    expect(codes(over)).toEqual([code]);
  });

  it('gives corrected_query with the text that was searched', () => {
    expect(noticesOf(answer({ corrected_query: 'rent' }))).toEqual([
      { code: 'corrected_query', text: 'Showing results for rent.' },
    ]);
  });

  it('gives group_size_unknown for a service leader with no group_size', () => {
    const hits = [leader(), leader({ _id: 'b', group_size: 2 })];
    const out = codes({
      grouped_by: 'service',
      search: { hits: { total: 2, hits } },
    });
    expect(out).toEqual(['group_size_unknown']);
  });

  it.each([
    ['a folded follower', leader({ folded: true })],
    ['a crisis pin', leader({ crisis_pin: true })],
    ['a hit with no group', { _id: 'x' }],
  ])('does not give group_size_unknown for %s', (_n, hit) => {
    expect(
      codes({ grouped_by: 'service', search: { hits: { hits: [hit] } } }),
    ).toEqual([]);
  });

  it('does not give group_size_unknown on a location search', () => {
    expect(codes({ search: { hits: { hits: [leader()] } } })).toEqual([]);
  });

  it('says nothing when nearby is some', () => {
    expect(codes({ nearby: 'some' })).toEqual([]);
  });

  it('gives every notice that applies, each with text', () => {
    const out = noticesOf(
      answer({ partial: true, weak_match: true, need_tabs_failed: true }),
    );
    expect(out.map((n) => n.code)).toEqual([
      'partial_results',
      'weak_match',
      'need_tabs_failed',
    ]);
    out.forEach((n) => expect(n.text.length).toBeGreaterThan(10));
  });
});

describe('the old flags leave the answer', () => {
  const full = answer({
    weak_match: true,
    nearby: 'none',
    need_tabs_failed: true,
    location_used: { source: 'none', town_lookup_failed: true },
  }) as unknown as V2SearchResponseDto;

  it('has no weak_match, nearby or need_tabs_failed field', () => {
    const out = toSwitchDayAnswer(full, {
      debug: false,
    }) as unknown as Record<string, unknown>;
    for (const key of ['weak_match', 'nearby', 'need_tabs_failed']) {
      expect(out).not.toHaveProperty(key);
    }
    expect(out.notices).toHaveLength(4);
  });

  it('has no location_used field: location and notices carry it', () => {
    expect(toSwitchDayAnswer(full, { debug: false })).not.toHaveProperty(
      'location_used',
    );
  });
});

describe('noticesOf: a named organization', () => {
  const named_organization = {
    organization_name: 'salvation army',
    words: 'Salvaton Army',
  };

  it('carries the value to filter by and the words of the text', () => {
    expect(noticesOf(answer({ named_organization }))).toEqual([
      {
        code: 'organization_named',
        text: NOTICE_TEXT.organization_named,
        ...named_organization,
      },
    ]);
  });

  it('the answer holds it only as a notice', () => {
    const out = toSwitchDayAnswer(
      answer({ named_organization }) as unknown as V2SearchResponseDto,
      { debug: false },
    );
    expect(out.notices?.map((n) => n.code)).toEqual(['organization_named']);
    expect(out).not.toHaveProperty('named_organization');
  });
});
