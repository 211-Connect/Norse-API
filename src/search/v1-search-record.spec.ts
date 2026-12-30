import { join } from 'path';
import { SearchService } from './search.service';
import {
  checkRecord,
  headers,
  Outside,
  FOOD_SERVICES,
  recordCall,
  SPOKANE,
  UNMEASURED,
} from './testing/search-record';

const FOLDER = join(__dirname, '__fixtures__', 'v1-search-record');
const NEAR = { coords: [-122, 47], distance: 25 };
const SPANISH = { filters: { languages: ['Spanish'] } };

const LONG_TAIL = [
  ...FOOD_SERVICES,
  ...Array.from({ length: 40 }, (_, i) => ({
    id: `tail${i}`,
    service: `tail${i}`,
    closeness: 0.01,
    word: 0.01,
    facets: { languages: ['Spanish'] },
  })),
];

const CASES: Record<string, { query: object } & Outside> = {
  text: { query: {} },
  'text near a point': { query: NEAR },
  'cutoff on': { query: { relevance_cutoff: 'on' }, docs: LONG_TAIL },
  'cutoff on with a filter near a point': {
    query: { relevance_cutoff: 'on', ...SPANISH, ...NEAR },
    docs: LONG_TAIL,
  },
  'cutoff on, probe down': {
    query: { relevance_cutoff: 'on' },
    down: [UNMEASURED],
    docs: LONG_TAIL,
  },
  'no text': { query: { query: '' } },
  'no text with cutoff on': { query: { query: '', relevance_cutoff: 'on' } },
  'no text by distance': { query: { query: '', sort: 'distance', ...NEAR } },
  'sort by name': { query: { sort: 'name' } },
  'sort by organization': { query: { sort: 'organization' } },
  'sort by distance': { query: { sort: 'distance', ...NEAR } },
  'a filter': { query: SPANISH },
  'a taxonomy': { query: { taxonomy: ['BD-1800'] } },
  'near a point by proximity': { query: { ...NEAR, geo_type: 'proximity' } },
  'a region': { query: { region: [SPOKANE.id] } },
  'page 2': { query: { page: 2 } },
  'search read down': { query: {}, down: ['hybrid_search', 'hybrid_pins'] },
  'topics down': { query: {}, down: ['taxonomy_knn'] },
};

describe('v1 hybrid search record: requests, answer and stored values', () => {
  it.each(Object.entries(CASES))('%s', async (name, { query, ...outside }) => {
    const request = {
      headers,
      query: {
        query: 'food shelf',
        query_type: 'hybrid',
        page: 1,
        limit: 5,
        filters: {},
        taxonomy: [],
        distance: 0,
        ...query,
      } as any,
    };
    const list = await recordCall(outside, (module) =>
      module.get(SearchService).searchResources(request),
    );
    const map = await recordCall(outside, (module) =>
      module.get(SearchService).searchPins(request),
    );
    checkRecord(FOLDER, `${name} list`, list);
    checkRecord(FOLDER, `${name} map`, map);
  });
});
