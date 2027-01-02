import {
  contentKeyOf,
  countFoldEntries,
  planFoldPage,
  pickShown,
  publicGroupKey,
  serviceKeyOf,
  toServiceItemWeights,
  toServiceList,
} from './service-dedupe';

describe('serviceKeyOf', () => {
  it('uses a non-empty string service_id', () => {
    expect(serviceKeyOf('doc-1', { service_id: 'svc-1' })).toBe('svc-1');
  });

  it.each([
    ['no source', undefined],
    ['null source', null],
    ['no service_id', { name: 'x' }],
    ['empty service_id', { service_id: '' }],
    ['numeric service_id', { service_id: 7 }],
  ])('falls back to the doc id with %s', (_label, source) => {
    expect(serviceKeyOf('doc-1', source)).toBe('doc-1');
  });
});

describe('toServiceList', () => {
  it('maps ids to keys and keeps the first occurrence in order', () => {
    const keys = new Map([
      ['a', 'S'],
      ['b', 'S'],
      ['c', 'T'],
    ]);
    expect(toServiceList(['a', 'c', 'b'], keys)).toEqual(['S', 'T']);
  });

  it('uses the id when no key is known', () => {
    expect(toServiceList(['x', 'a'], new Map([['a', 'S']]))).toEqual([
      'x',
      'S',
    ]);
  });
});

describe('toServiceItemWeights', () => {
  it('gives a key the weight of its first-occurring doc', () => {
    const keys = new Map([
      ['a', 'S'],
      ['b', 'S'],
    ]);
    const weights = new Map([
      ['a', 2],
      ['b', 5],
      ['c', 3],
    ]);
    const result = toServiceItemWeights(['a', 'b', 'c'], keys, weights);
    expect(result?.get('S')).toBe(2);
    expect(result?.get('c')).toBe(3);
  });

  it('returns undefined without weights', () => {
    expect(toServiceItemWeights(['a'], new Map())).toBeUndefined();
  });
});

describe('pickShown', () => {
  const docRank = new Map([
    ['a', 3],
    ['b', 1],
  ]);

  it('picks the nearest copy that has a map point', () => {
    expect(
      pickShown({
        key: 'S',
        locationsNearestFirst: ['b', 'a'],
        docRank,
        seenLocations: ['a', 'b'],
      }),
    ).toBe('b');
  });

  it('picks the best fused seen copy when no copy has a point', () => {
    expect(pickShown({ key: 'S', docRank, seenLocations: ['a', 'b'] })).toBe(
      'b',
    );
  });

  it('picks the first seen copy when none has a rank', () => {
    expect(
      pickShown({ key: 'S', docRank: new Map(), seenLocations: ['z', 'y'] }),
    ).toBe('z');
  });

  it('returns the key when nothing is known', () => {
    expect(pickShown({ key: 'S', docRank, seenLocations: [] })).toBe('S');
  });
});

describe('contentKeyOf', () => {
  const doc = (name: string, org: string, summary: string) => ({
    service: { name },
    organization: { name: org },
    summary,
  });

  it('gives no content key without a summary, so look-alike organizations stay apart', () => {
    expect(
      contentKeyOf(doc('Housing', 'Families in Crisis', '')),
    ).toBeUndefined();
    expect(
      contentKeyOf(doc('Housing', 'Families in Transition', '')),
    ).toBeUndefined();
  });

  it('gives one key to location copies of the same service', () => {
    expect(
      contentKeyOf(doc('Food Bank', 'Sea Mar in Grays Harbor', 'Free food.')),
    ).toBe(
      contentKeyOf(doc('food bank', 'Sea Mar in North Sound', 'Free  food!')),
    );
  });

  it('ignores case, punctuation, ampersands and org stop words', () => {
    expect(contentKeyOf(doc('Rent & Aid', 'The Hope Center, Inc.', 'x'))).toBe(
      contentKeyOf(doc('rent and aid', 'Hope Center', 'x')),
    );
  });

  it('separates different summaries, services and orgs', () => {
    const base = contentKeyOf(doc('Food Bank', 'Org A', 'Free food.'));
    expect(
      contentKeyOf(doc('Food Bank', 'Org A', 'Food for seniors.')),
    ).not.toBe(base);
    expect(contentKeyOf(doc('Pantry', 'Org A', 'Free food.'))).not.toBe(base);
    expect(contentKeyOf(doc('Food Bank', 'Org B', 'Free food.'))).not.toBe(
      base,
    );
  });

  it('reads the summary from service.summary when the top level has none', () => {
    expect(
      contentKeyOf({
        service: { name: 'A', summary: 'S' },
        organization: { name: 'O' },
      }),
    ).toBe(contentKeyOf(doc('A', 'O', 'S')));
  });

  it.each([
    ['no source', undefined],
    ['no service name', { organization: { name: 'O' } }],
    ['no org name', { service: { name: 'A' } }],
  ])('has no key with %s', (_label, source) => {
    expect(contentKeyOf(source)).toBeUndefined();
  });
});

describe('serviceKeyOf with a content key', () => {
  it('prefers the content key over service_id', () => {
    const source = {
      service_id: 'svc-1',
      service: { name: 'A' },
      organization: { name: 'O' },
      summary: 'Helps.',
    };
    expect(contentKeyOf(source)).toBeDefined();
    expect(serviceKeyOf('doc-1', source)).toBe(contentKeyOf(source));
  });
});

describe('contentKeyOf with description', () => {
  const source = (extra: Record<string, unknown>) => ({
    organization: { name: 'Helpers Inc' },
    ...extra,
    service: { name: 'Food Help', ...(extra.service as object) },
  });

  it('uses the description when the summary is empty', () => {
    const withDescription = contentKeyOf(
      source({ service: { description: 'Free meals' } }),
    );
    expect(withDescription).toMatch(/^c:/);
    const other = contentKeyOf(
      source({ service: { description: 'Free rides' } }),
    );
    expect(other).not.toBe(withDescription);
  });

  it('lets the summary win over the description', () => {
    const a = contentKeyOf(
      source({ summary: 'Hot meals', service: { description: 'One' } }),
    );
    const b = contentKeyOf(
      source({ summary: 'Hot meals', service: { description: 'Two' } }),
    );
    expect(a).toBeDefined();
    expect(a).toBe(b);
  });

  it('stays undefined with no summary and no description', () => {
    expect(contentKeyOf(source({}))).toBeUndefined();
  });

  it('stays undefined with an empty name or organization', () => {
    expect(
      contentKeyOf({
        service: { name: '', description: 'x' },
        organization: { name: 'Org' },
      }),
    ).toBeUndefined();
    expect(
      contentKeyOf({
        service: { name: 'N', description: 'x' },
        organization: { name: '' },
      }),
    ).toBeUndefined();
  });
});

describe('publicGroupKey', () => {
  it('is 12 hex characters and stable', () => {
    expect(publicGroupKey('t1', 'k')).toMatch(/^[0-9a-f]{12}$/);
    expect(publicGroupKey('t1', 'k')).toBe(publicGroupKey('t1', 'k'));
  });

  it('differs between tenants for the same key', () => {
    expect(publicGroupKey('t1', 'k')).not.toBe(publicGroupKey('t2', 'k'));
  });
});

describe('planFoldPage', () => {
  const many = (n: number, followers: number) =>
    Array.from({ length: n }, () => followers);

  it('reserves a quarter of the page as leaders and deals followers evenly', () => {
    const plan = planFoldPage({
      available: many(40, 10),
      limit: 25,
      cap: 3,
      page: 1,
    });
    expect(plan.start).toBe(0);
    expect(plan.count).toBe(7);
    expect(plan.takes).toEqual([3, 3, 3, 3, 2, 2, 2]);
  });

  it('keeps every pinned leader on page 1 when the limit is small', () => {
    const plan = planFoldPage({
      available: many(40, 10),
      limit: 8,
      cap: 3,
      page: 1,
      pinnedLeaders: 3,
    });
    expect(plan.start).toBe(0);
    expect(plan.count).toBe(3);
  });

  it('deals one follower to every leader before a second to any', () => {
    const plan = planFoldPage({
      available: many(40, 10),
      limit: 25,
      cap: 10,
      page: 1,
    });
    expect(plan.count).toBe(7);
    expect(plan.takes).toEqual([3, 3, 3, 3, 2, 2, 2]);
    expect(plan.count + plan.takes.reduce((a, b) => a + b, 0)).toBe(25);
  });

  it('respects the per-service cap', () => {
    const plan = planFoldPage({
      available: [1, 10, 0, 10, 10, 10, 10, 10],
      limit: 10,
      cap: 2,
      page: 1,
    });
    expect(Math.max(...plan.takes)).toBeLessThanOrEqual(2);
    expect(plan.takes[0]).toBe(1);
    expect(plan.takes[2]).toBe(0);
  });

  it('adds leaders when followers run out, up to the page size', () => {
    const plan = planFoldPage({
      available: many(40, 0),
      limit: 25,
      cap: 3,
      page: 1,
    });
    expect(plan.count).toBe(25);
    expect(plan.takes.every((take) => take === 0)).toBe(true);
  });

  it('starts page 2 right after the leaders of page 1', () => {
    const available = many(40, 10);
    const first = planFoldPage({ available, limit: 25, cap: 3, page: 1 });
    const second = planFoldPage({ available, limit: 25, cap: 3, page: 2 });
    expect(second.start).toBe(first.count);
  });

  it('ends short when the results run out', () => {
    const plan = planFoldPage({
      available: [1, 0],
      limit: 25,
      cap: 3,
      page: 1,
    });
    expect(plan.count).toBe(2);
    expect(plan.takes).toEqual([1, 0]);
  });

  it('limit 1 gives one leader and no follower', () => {
    const plan = planFoldPage({
      available: many(5, 10),
      limit: 1,
      cap: 3,
      page: 3,
    });
    expect(plan).toEqual({ start: 2, count: 1, takes: [0] });
  });

  it('with cap 0 counts services: every take is 0 and page 2 starts at the limit', () => {
    const available = many(40, 10);
    const first = planFoldPage({ available, limit: 10, cap: 0, page: 1 });
    const second = planFoldPage({ available, limit: 10, cap: 0, page: 2 });
    expect(first).toEqual({ start: 0, count: 10, takes: many(10, 0) });
    expect(second.start).toBe(10);
    expect(second.count).toBe(10);
    expect(second.takes.every((take) => take === 0)).toBe(true);
  });
});

describe('countFoldEntries', () => {
  const many = (n: number, followers: number) =>
    Array.from({ length: n }, () => followers);

  it('counts every leader and follower the pages deal', () => {
    const available = [...many(12, 5), 0, 2];
    const args = { available, limit: 10, cap: 3 };
    const total = countFoldEntries(args);
    const sum = (plan: ReturnType<typeof planFoldPage>) =>
      plan.count + plan.takes.reduce((a, b) => a + b, 0);
    let shown = 0;
    for (let page = 1; page <= 20; page++) {
      shown += sum(planFoldPage({ ...args, page }));
      if (shown >= total) break;
    }
    expect(shown).toBe(total);
  });

  it('makes pages = ceil(total / limit) with a full last page reachable and no empty page', () => {
    const limit = 10;
    const args = { available: many(23, 4), limit, cap: 3 };
    const total = countFoldEntries(args);
    const pages = Math.ceil(total / limit);
    const sizes = Array.from({ length: pages + 1 }, (_, i) => {
      const plan = planFoldPage({ ...args, page: i + 1 });
      return plan.count + plan.takes.reduce((a, b) => a + b, 0);
    });
    expect(sizes.slice(0, pages - 1).every((n) => n === limit)).toBe(true);
    expect(sizes[pages - 1]).toBeGreaterThan(0);
    expect(sizes[pages - 1]).toBe(total - limit * (pages - 1));
  });

  it('equals the service count when the cap is 0', () => {
    expect(
      countFoldEntries({ available: many(23, 4), limit: 10, cap: 0 }),
    ).toBe(23);
  });

  it('counts the pinned leaders on page 1', () => {
    const total = countFoldEntries({
      available: many(40, 10),
      limit: 8,
      cap: 3,
      pinnedLeaders: 3,
    });
    expect(total).toBeGreaterThan(40);
  });
});
