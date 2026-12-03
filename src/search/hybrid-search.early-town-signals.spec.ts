import { EarlyRetrieval, HybridSearchService } from './hybrid-search.service';

const hit = (
  org_id: string,
  org_name: string,
  alternate_names: string[] = [],
) => ({
  id: org_id,
  text: '',
  org_id,
  org_name,
  alternate_names,
  service_name: 'Service',
  taxonomy_names: [],
});

const early = (stage: unknown): EarlyRetrieval => ({
  stage:
    stage instanceof Error ? Promise.reject(stage) : Promise.resolve(stage),
});

const signals = (e: EarlyRetrieval, words: string[]) =>
  HybridSearchService.prototype.earlyTownSignals.call({}, e, words);

const rarity = {
  words: {},
  splits: [],
  typoClauses: true,
  unknown: [],
  docs: { transit: 40 },
};

describe('HybridSearchService.earlyTownSignals', () => {
  it('fails when the stage rejects', async () => {
    const out = await signals(early(new Error('down')), ['spokane', 'transit']);
    expect(out).toEqual({
      wordDocs: null,
      claim: { status: 'failed', orgNames: [] },
    });
  });

  it('fails when the keyword list rejects', async () => {
    const keyword = Promise.reject(new Error('es down'));
    const out = await signals(
      early({ wordRarity: rarity, earlyLists: { keyword } }),
      ['spokane', 'transit'],
    );
    expect(out.claim).toEqual({ status: 'failed', orgNames: [] });
    expect(out.wordDocs).toEqual({ transit: 40 });
  });

  it('is ok with no names when no name words are set', async () => {
    const out = await signals(early({ wordRarity: rarity }), []);
    expect(out).toEqual({
      wordDocs: { transit: 40 },
      claim: { status: 'ok', orgNames: [] },
    });
  });

  it('fails when the keyword list has no names', async () => {
    const out = await signals(
      early({
        wordRarity: rarity,
        earlyLists: { keyword: Promise.resolve(undefined) },
      }),
      ['spokane', 'transit'],
    );
    expect(out).toEqual({
      wordDocs: { transit: 40 },
      claim: { status: 'failed', orgNames: [] },
    });
  });

  it('fails when no keyword list ran', async () => {
    const out = await signals(early({ wordRarity: rarity }), [
      'spokane',
      'transit',
    ]);
    expect(out.claim.status).toBe('failed');
  });

  it('fails when the word counts are missing', async () => {
    const out = await signals(early({ wordRarity: null }), []);
    expect(out).toEqual({
      wordDocs: null,
      claim: { status: 'failed', orgNames: [] },
    });
  });

  it('returns the names of the claimed org', async () => {
    const names = {
      state: 'ok',
      hits: [
        hit('o1', 'Spokane Transit Authority', ['STA']),
        hit('o2', 'Catholic Charities'),
      ],
    };
    const out = await signals(
      early({
        wordRarity: rarity,
        earlyLists: { keyword: Promise.resolve({ names }) },
      }),
      ['spokane', 'transit'],
    );
    expect(out.claim).toEqual({
      status: 'ok',
      orgNames: ['Spokane Transit Authority', 'STA'],
    });
  });
});
