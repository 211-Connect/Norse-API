import type { HybridSearchOptions } from '../hybrid-search.service';
import { crisisScopeOf, needMemberFilter, scopeOf } from './search-scope';

const call = (
  query: Record<string, unknown>,
  over: Partial<HybridSearchOptions> = {},
) =>
  ({
    headers: { 'x-tenant-id': 't1', 'accept-language': 'en' },
    query: { query: 'food', relevance_cutoff: 'on', filters: {}, ...query },
    ...over,
  }) as unknown as HybridSearchOptions;

const panel = { filters: { cost: ['free'] } };
const tab = { memberNeeds: [['N-FOD']] };
const member = needMemberFilter(['N-FOD']);

describe('scopeOf', () => {
  it('a decided list is judged without the panel and the tab; the page keeps both', () => {
    const { list, wide, narrow, judged } = scopeOf(call(panel, tab), 'i');
    expect(list).toBe('best');
    expect(judged).toBe(wide);
    expect(wide).toEqual([{ term: { tenant_id: 't1' } }]);
    expect(narrow).toHaveLength(3);
    expect(narrow).toEqual(expect.arrayContaining([...wide, member]));
  });

  it.each([
    ['no text', { query: '' }],
    ['cutoff off', { relevance_cutoff: 'off' }],
  ])(
    '%s: no decided list, so the judges look where the page looks',
    (_n, q) => {
      const { list, wide, narrow, judged } = scopeOf(
        call({ ...panel, ...q }, tab),
        'i',
      );
      expect(list).toBeUndefined();
      expect(judged).toBe(narrow);
      expect(wide).toEqual([{ term: { tenant_id: 't1' } }, member]);
      expect(narrow).toHaveLength(3);
    },
  );

  it('panel filters do not move a search to another shard copy', () => {
    expect(scopeOf(call(panel), 'i').preference).toBe(
      scopeOf(call({}), 'i').preference,
    );
  });
});

describe('crisisScopeOf', () => {
  const near = { coords: [-93.1, 44.9], distance: 10 };

  it('leaves the point out of the filters and asks for the served area apart', () => {
    const { filters, served } = crisisScopeOf(call(near));
    expect(filters).toEqual(crisisScopeOf(call({})).filters);
    expect(JSON.stringify(served)).toContain('service_area');
  });

  it('a Region search has no served area', () => {
    const area = { regionIds: ['r1'] } as HybridSearchOptions['area'];
    expect(crisisScopeOf(call(near, { area })).served).toBeUndefined();
  });
});
