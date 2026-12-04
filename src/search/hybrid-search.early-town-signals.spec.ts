import { EarlyRetrieval, HybridSearchService } from './hybrid-search.service';

const early = (stage: unknown): EarlyRetrieval => ({
  stage:
    stage instanceof Error ? Promise.reject(stage) : Promise.resolve(stage),
});

const signals = (e: EarlyRetrieval) =>
  HybridSearchService.prototype.earlyTownSignals.call({}, e);

const rarity = {
  words: {},
  splits: [],
  typoClauses: true,
  unknown: [],
  docs: { transit: 40 },
};

describe('HybridSearchService.earlyTownSignals', () => {
  it('has no word counts when the stage rejects', async () => {
    expect(await signals(early(new Error('down')))).toEqual({
      wordDocs: null,
    });
  });

  it('returns the word counts of the stage', async () => {
    expect(await signals(early({ wordRarity: rarity }))).toEqual({
      wordDocs: { transit: 40 },
    });
  });

  it('has no word counts when the stage has none', async () => {
    expect(await signals(early({ wordRarity: null }))).toEqual({
      wordDocs: null,
    });
  });
});
