import {
  EVIDENCE_LINES,
  EVIDENCE_MARKS,
  evidenceQuery,
  EvidenceRow,
  keptByEvidence,
  toEvidenceRows,
} from './evidence';

const row = (id: string, evidence: number, key = id): EvidenceRow => ({
  id,
  key,
  evidence,
  source: undefined,
});

describe('keptByEvidence', () => {
  const rows = [row('a', 1), row('b', 0.97), row('c', 0.9), row('d', 0.85)];

  it('keeps the services at or above the line, in the fused order', () => {
    expect(
      keptByEvidence({ order: ['d', 'c', 'b', 'a'], rows, line: 0.96 }),
    ).toEqual(['b', 'a']);
  });

  it('puts services that no ranked list holds after it, best evidence first', () => {
    expect(keptByEvidence({ order: ['c'], rows, line: 0.88 })).toEqual([
      'c',
      'a',
      'b',
    ]);
  });

  it('reads a service by its best location', () => {
    expect(
      keptByEvidence({
        order: ['S'],
        rows: [row('s1', 0.5, 'S'), row('s2', 0.99, 'S')],
        line: 0.96,
      }),
    ).toEqual(['S']);
  });

  it('the All line holds every service of the Best line', () => {
    const order = ['d', 'c', 'b', 'a'];
    const best = keptByEvidence({ order, rows, line: EVIDENCE_LINES.best });
    const all = keptByEvidence({ order, rows, line: EVIDENCE_LINES.all });
    expect(all).toEqual(expect.arrayContaining(best));
    expect(all.length).toBeGreaterThan(best.length);
  });

  it('stops at the limit', () => {
    expect(
      keptByEvidence({ order: ['a', 'b'], rows, line: 0.88, limit: 2 }),
    ).toEqual(['a', 'b']);
  });
});

describe('evidenceQuery', () => {
  const args = {
    filters: [{ term: { tenant_id: 't' } }],
    queryVector: [0.1],
    topCloseness: 0.7,
    line: EVIDENCE_LINES.best,
    lexical: [{ match: { name: 'food' } }],
    topicCodes: ['BD-1800'],
    needCodes: ['N-FOD-01'],
    held: [{ ids: { values: ['x'] } }],
  };
  const shouldOf = (query: any) => query.script_score.query.bool.should;

  it('adds the marks to the share of the best closeness', () => {
    const query = evidenceQuery(args) as any;
    expect(query.script_score.query.bool.filter).toEqual(args.filters);
    expect(query.script_score.script.params).toEqual({ qv: [0.1], top: 0.7 });
    expect(
      shouldOf(query).map((c: any) => [
        c.constant_score._name,
        c.constant_score.boost,
      ]),
    ).toEqual([
      ['need', EVIDENCE_MARKS.need],
      ['topic', EVIDENCE_MARKS.topic],
      ['word', EVIDENCE_MARKS.word],
      ['held', EVIDENCE_MARKS.held],
    ]);
  });

  it('leaves out a mark that no judge can give', () => {
    const query = evidenceQuery({
      ...args,
      lexical: [],
      topicCodes: [],
      needCodes: [],
      held: [],
    });
    expect(shouldOf(query)).toEqual([]);
  });

  it('reads below the line, so the other locations of a kept service come along', () => {
    const query = evidenceQuery(args) as any;
    expect(query.script_score.min_score).toBeLessThan(args.line);
  });
});

describe('toEvidenceRows', () => {
  const hit = (score: number, matched: string[], weight?: number) => ({
    _id: 'a',
    _score: score,
    matched_queries: matched,
    _source: {
      service_id: 'S',
      ...(weight !== undefined && {
        sune_need_weights: { 'N-FOD-01': weight },
      }),
    },
  });
  const read = (hits: any[]) =>
    toEvidenceRows(
      hits,
      (source: any) => (source.sune_need_weights?.['N-FOD-01'] ?? 0) >= 0.9,
    );

  it('keeps the need mark of a tag at label weight', () => {
    expect(read([hit(1.1, ['need'], 0.95)])[0]).toMatchObject({
      id: 'a',
      key: 'S',
      evidence: 1.1,
    });
  });

  it('takes the need mark back from a weaker tag', () => {
    expect(read([hit(1.1, ['need'], 0.7)])[0].evidence).toBeCloseTo(
      1.1 - EVIDENCE_MARKS.need,
    );
  });
});
