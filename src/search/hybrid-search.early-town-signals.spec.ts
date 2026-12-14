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

describe('HybridSearchService.townWordSignals', () => {
  const run = (self: object, text = 'food in Tacoma') =>
    HybridSearchService.prototype.townWordSignals.call(self, {
      headers: { 'x-tenant-id': 't1', 'accept-language': 'en' },
      query: { query: text },
      rankingVersion: 'v2',
    } as never);

  it('returns the cached word counts without starting the early stage', async () => {
    const getWordRarity = jest.fn().mockResolvedValue(rarity);
    const self = {
      resolveHybridIndex: jest.fn().mockResolvedValue('idx'),
      getWordRarity,
    };
    expect(await run(self)).toEqual({ wordDocs: { transit: 40 } });
    expect(getWordRarity).toHaveBeenCalledWith(
      'idx',
      't1',
      'en',
      'food in Tacoma',
      expect.any(String),
    );
  });

  it('has no word counts when the read fails', async () => {
    const self = {
      resolveHybridIndex: jest.fn().mockRejectedValue(new Error('down')),
      getWordRarity: jest.fn(),
    };
    expect(await run(self)).toEqual({ wordDocs: null });
  });
});
