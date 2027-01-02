import { join } from 'path';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import {
  BROAD_STREET,
  checkRecord,
  CRISIS_LINE,
  DANGER,
  FOOD,
  headers,
  LEADER_DOCS,
  MAYBE_DANGER,
  NAMED,
  NO_IDEA,
  Outside,
  PINNED,
  recordCall,
  SPOKANE,
  UNSURE_MEANING_DOCS,
  WEAK_DOCS,
} from 'src/search/testing/search-record';
import { KEPT_TOP_COUNT } from 'src/search/internal/relevance-cutoff/fused-cut';
import { V2SearchService } from './v2-search.service';

const FOLDER = join(__dirname, '__fixtures__', 'search-record');
const PICKS = { needs: [FOOD, 'N-HOU'], tabs: 'need' };
const NEAR = { coords: [-122, 47], distance: 25 };

const JUDGES = [
  'hybrid_rrf_keyword',
  'hybrid_rrf_vector',
  'hybrid_rrf_taxonomy',
  'hybrid_rrf_need',
];

type Case = Outside & {
  name: string;
  query: Record<string, unknown>;
  /** Shows that the case takes the path of its name. */
  shows?: (answer: any) => boolean;
};

const idsOf = (answer: any): string[] =>
  answer.search.hits.hits.map((hit: any) => hit._id);

const SEARCHES: Case[] = [
  {
    name: 'food near spokane',
    query: { query: 'food near spokane', town: 'auto' },
    shows: (a) => a.location_used.source === 'query',
  },
  {
    name: 'danger',
    query: { query: 'i want to hurt myself' },
    reads: DANGER,
    shows: (a) => idsOf(a)[0] === CRISIS_LINE.id,
  },
  {
    name: 'picked needs with tabs',
    query: PICKS,
    shows: (a) => a.need_tabs.length === 4,
  },
  {
    name: 'cutoff off',
    query: { relevance_cutoff: 'off' },
    shows: (a) => a.relevance_cutoff === undefined,
  },
  {
    name: 'no text',
    query: { query: '' },
    shows: (a) => a.intent.query === null,
  },
  { name: 'sort by name', query: { sort: 'name' } },
  {
    name: 'a filter',
    query: { filters: { languages: ['Spanish'] } },
    shows: (a) => idsOf(a).every((id) => id.startsWith('food')),
  },
  {
    name: 'a region',
    query: { region: [SPOKANE.id], sort: 'distance' },
    shows: (a) => a.resolved_location.regions[0].id === SPOKANE.id,
  },
  {
    name: 'a region with a distance',
    query: { region: [SPOKANE.id], distance: 25 },
    shows: (a) => a.resolved_location.distance === 25,
  },
  {
    name: 'a place alone with a pick',
    query: { query: 'spokane', town: 'auto', needs: [FOOD], urgency: 'U-1' },
    shows: (a) => a.weak_match === false && a.location_used.source === 'query',
  },
  {
    name: 'weak text',
    query: { query: 'qwerty' },
    reads: NO_IDEA,
    docs: WEAK_DOCS,
    shows: (a) => a.weak_match && idsOf(a).length === 0,
  },
  {
    name: 'weak text with a pick',
    query: { query: 'qwerty', needs: [FOOD] },
    reads: NO_IDEA,
    docs: WEAK_DOCS,
    shows: (a) => a.weak_match && idsOf(a).length > 0,
  },
  {
    name: 'the list All',
    query: { relevance_cutoff: 'loose' },
    shows: (a) => a.list.name === 'all' || a.list === 'all',
  },
  {
    name: 'a corrected spelling',
    query: { query: 'food shelff', autocorrect: 'auto' },
    spelling: { shelff: 'shelf' },
    shows: (a) => a.corrected_query === 'food shelf',
  },
  {
    name: 'weak text that may show danger',
    query: { query: 'qwerty' },
    reads: MAYBE_DANGER,
    docs: WEAK_DOCS,
    shows: (a) => a.weak_match && idsOf(a)[0] === CRISIS_LINE.id,
  },
  {
    name: 'danger with cutoff off',
    query: { query: 'i want to hurt myself', relevance_cutoff: 'off' },
    reads: DANGER,
    shows: (a) => idsOf(a)[0] === CRISIS_LINE.id,
  },
  { name: 'no text with a pick', query: { query: '', needs: [FOOD] } },
  {
    name: 'one need tab with a filter',
    query: { ...PICKS, need_tab: 'N-FOD', filters: { languages: ['Spanish'] } },
  },
  {
    name: 'by location with pins',
    query: { group_by: 'location', include_pins: 'true', ...NEAR },
    shows: (a) => a.pins.length > 0,
  },
];

const ADDRESS_TEXT = {
  query: 'food 400 broad st spokane',
  town: 'auto',
};
const ADDRESS_WORDS = { from: 1, to: 4 };

const ADDRESSES: Case[] = [
  {
    name: 'a typed address',
    query: ADDRESS_TEXT,
    town: {
      kind: 'apply',
      region: BROAD_STREET,
      matched_text: '400 broad st spokane',
      address: ADDRESS_WORDS,
    },
    shows: (a) => a.location_used.region.type === 'address',
  },
  {
    name: 'a typed address with its own distance',
    query: { ...ADDRESS_TEXT, address_distance: 3 },
    town: {
      kind: 'apply',
      region: BROAD_STREET,
      matched_text: '400 broad st spokane',
      address: ADDRESS_WORDS,
    },
  },
  {
    name: 'an address that is not sure',
    query: ADDRESS_TEXT,
    town: {
      kind: 'apply',
      region: SPOKANE,
      matched_text: 'spokane',
      offers: [{ region: BROAD_STREET, matched_text: '400 broad st' }],
      address: ADDRESS_WORDS,
    },
    shows: (a) => a.location_note.options.length === 1,
  },
  {
    name: 'an address beside danger',
    query: { ...ADDRESS_TEXT, query: 'hurt myself 400 broad st spokane' },
    reads: DANGER,
    town: {
      kind: 'apply',
      region: SPOKANE,
      matched_text: 'spokane',
      offers: [{ region: BROAD_STREET, matched_text: '400 broad st' }],
      address: { from: 2, to: 5 },
    },
    shows: (a) => a.location_note.options.length === 2,
  },
  {
    name: 'a street alone that no map knows',
    query: { query: '400 broad st', town: 'auto' },
    town: { kind: 'none', address: { from: 0, to: 3 } },
    shows: (a) => a.location_used.source === 'none',
  },
  {
    name: 'an address that the person refused',
    query: { ...ADDRESS_TEXT, town: 'off' },
    town: {
      kind: 'apply',
      region: BROAD_STREET,
      matched_text: '400 broad st spokane',
      address: ADDRESS_WORDS,
    },
    shows: (a) => a.location_used.source === 'none',
  },
];

const ONLY_WORDS_SURE = { reads: NO_IDEA, docs: UNSURE_MEANING_DOCS };

const TYPED_WORDS: Case[] = [
  {
    name: 'only the words are sure',
    query: {},
    ...ONLY_WORDS_SURE,
    shows: (a) => a.weak_match === false && idsOf(a).length > 0,
  },
  {
    name: 'only the words are sure and something else is sent',
    query: { needs: ['N-X'] },
    ...ONLY_WORDS_SURE,
  },
  {
    name: 'only the words are sure and a need is picked',
    query: { needs: [FOOD] },
    ...ONLY_WORDS_SURE,
  },
  {
    name: 'only the words are sure with cutoff off',
    query: { relevance_cutoff: 'off' },
    ...ONLY_WORDS_SURE,
  },
];

const FAILURES: Case[] = [
  ...JUDGES.map((judge) => ({
    name: `${judge} down`,
    query: {},
    down: [judge],
  })),
  { name: 'every judge down', query: {}, down: JUDGES },
  { name: 'copies down', query: {}, down: ['hybrid_rrf_copies'] },
  {
    name: 'narrow read down',
    query: { filters: { languages: ['Spanish'] } },
    down: ['hybrid_facet_narrow'],
  },
  {
    name: 'crisis read down',
    query: { query: 'i want to hurt myself' },
    reads: DANGER,
    down: ['hybrid_rrf_crisis_p', 'hybrid_rrf_crisis'],
  },
  {
    name: 'every judge down with cutoff off',
    query: { relevance_cutoff: 'off' },
    down: JUDGES,
  },
  {
    name: 'every judge down with tabs',
    query: PICKS,
    down: JUDGES,
  },
];

const queryOf = (given: Case, page = 1) =>
  Object.assign(new V2SearchQueryDto(), {
    query: 'food shelf',
    page,
    limit: 5,
    filters: {},
    distance: 0,
    taxonomy: [],
    clarify: 'auto',
    group_by: 'service',
    autocorrect: 'off',
    town: 'off',
    relevance_cutoff: 'on',
    ...given.query,
  });

const recordOf = (
  given: Case,
  route: 'search' | 'pins',
  page = 1,
  saved?: ReadonlyMap<string, string>,
) =>
  recordCall(
    given,
    (module) =>
      module
        .get(V2SearchService)
        [route]({ headers, query: queryOf(given, page) }),
    saved,
  );

describe('v2 search record: requests, answer and stored lists', () => {
  it.each(
    [...SEARCHES, ...ADDRESSES, ...TYPED_WORDS, ...FAILURES].map((given) => [
      given.name,
      given,
    ]),
  )('%s', async (name, given) => {
    const list = await recordOf(given as Case, 'search');
    const { shows } = given as Case;
    if (shows) expect(shows(list.answer)).toBe(true);
    checkRecord(FOLDER, `${name as string} list`, list);
    checkRecord(
      FOLDER,
      `${name as string} map`,
      await recordOf(given as Case, 'pins'),
    );
  });

  it('page 2 of a saved list', async () => {
    const given = { name: 'page 2', query: {} };
    const { saved } = await recordOf(given, 'search');
    checkRecord(
      FOLDER,
      'page 2 of a saved list',
      await recordOf(given, 'search', 2, new Map(Object.entries(saved))),
    );
  });
});

describe('v2 search record: a saved list that left the index', () => {
  it('is decided again', async () => {
    const given = { name: 'gone', query: PICKS };
    const { saved } = await recordOf(given, 'search');
    const gone = Object.entries(saved).map(
      ([key, value]) => [key, value.replace(/food(\d)/g, 'gone$1')] as const,
    );
    checkRecord(
      FOLDER,
      'a saved list that left the index',
      await recordOf(given, 'search', 1, new Map(gone)),
    );
  });
});

describe('v2 search: the order of the leaders', () => {
  const leading = async (given: Omit<Case, 'name'>) => {
    const { answer } = await recordOf(
      { name: 'leaders', docs: LEADER_DOCS, ...given },
      'search',
    );
    return idsOf(answer);
  };

  it.each(['relevance', 'name', 'organization'])(
    'crisis services come first with sort=%s',
    async (sort) => {
      const ids = await leading({
        query: { query: 'harbor house', sort },
        reads: DANGER,
      });
      expect(ids[0]).toBe(CRISIS_LINE.id);
    },
  );

  it('a named organization comes after crisis services and before a pinned service', async () => {
    const query = { query: 'harbor house' };
    expect((await leading({ query, reads: DANGER })).slice(0, 3)).toEqual([
      CRISIS_LINE.id,
      NAMED.id,
      PINNED.id,
    ]);
    expect((await leading({ query })).slice(0, 2)).toEqual([
      NAMED.id,
      PINNED.id,
    ]);
  });

  it('a pinned service leads by relevance only', async () => {
    expect((await leading({ query: {} }))[0]).toBe(PINNED.id);
    expect((await leading({ query: { sort: 'name' } }))[0]).not.toBe(PINNED.id);
  });

  it('a far pinned service waits behind the Best services that pass the filter, not behind the rest of All', async () => {
    const near = (id: string, language: string, more = {}) => ({
      id,
      service: id,
      closeness: 0.8,
      word: 3,
      meters: 1000,
      facets: { languages: [language] },
      ...more,
    });
    const { answer } = await recordOf(
      {
        name: 'far pin',
        docs: [
          near('best', 'Spanish'),
          ...Array.from({ length: KEPT_TOP_COUNT }, (_, i) =>
            near(`other${i}`, 'English'),
          ),
          near(PINNED.id, 'Spanish', { pinned: true, meters: 200_000 }),
          near('more1', 'Spanish', { closeness: 0.73, word: 0 }),
          near('more2', 'Spanish', { closeness: 0.72, word: 0 }),
        ],
        query: {
          ...NEAR,
          relevance_cutoff: 'loose',
          filters: { languages: ['Spanish'] },
        },
      },
      'search',
    );
    expect(idsOf(answer)).toEqual(['best', PINNED.id, 'more1', 'more2']);
  });
});
