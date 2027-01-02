import { HybridSearchService } from './hybrid-search.service';
import { FOOD, headers, World } from './testing/search-record';

const query = {
  query: 'food shelf',
  page: 1,
  limit: 5,
  filters: {},
  taxonomy: [],
  distance: 0,
  relevance_cutoff: 'on',
} as any;

const pinsOf = async (down: string[] = []) => {
  const module = await new World({ down }).module();
  const needScores = [{ code: FOOD, tier: 'tier2' as const, score: 0.99 }];
  return module.get(HybridSearchService).searchPins({
    headers,
    query,
    needScores,
    selectedNeeds: [FOOD],
    openTab: { memberNeeds: [[FOOD]], memberStrong: true },
  });
};

describe('HybridSearchService.searchPins', () => {
  it('pins of a need tab carry the id of their service', async () => {
    const { pins } = await pinsOf();
    expect(pins.length).toBeGreaterThan(0);
    expect(pins.every((pin) => pin.service_id)).toBe(true);
  });

  it('a need tab with a failed need list is a 503, not an empty map', async () => {
    await expect(pinsOf(['hybrid_rrf_need'])).rejects.toThrow(
      'the need list could not be read',
    );
  });
});
