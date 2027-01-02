export const RESULT_LISTS = ['best', 'all'] as const;
export type ResultList = (typeof RESULT_LISTS)[number];

/** How many rows every judge of a list search returns. */
export const JUDGE_ROWS = 1000;

/**
 * The only place where the lists differ. `line` is the least score a service
 * needs, `stopsAt` the most services. `uncut` serves a search the scores must
 * not cut: a judge failed, or a picked need with weak text.
 */
export const CUT_TABLE: Record<
  ResultList | 'uncut',
  { line: number; stopsAt: number }
> = {
  best: { line: 0.96, stopsAt: 500 },
  all: { line: 0.88, stopsAt: Infinity },
  uncut: { line: 0, stopsAt: 100 },
};

/** What a yes of each judge adds to the closeness in meaning. */
export const MARKS = { need: 0.15, topic: 0.1, word: 0.03 } as const;

/** The first services of the ranking stay in every list. */
export const KEPT_TOP_COUNT = 20;

export interface ListScores {
  scores: ReadonlyMap<string, number>;
  complete: boolean;
  floor: number;
}

export const scoredHits = (
  hits: { _id?: string | null; _score?: number | null }[],
  listSize: number,
  partial = false,
): ListScores => {
  const finite = hits.flatMap((h) =>
    typeof h._id === 'string' &&
    typeof h._score === 'number' &&
    Number.isFinite(h._score)
      ? [[h._id, h._score] as const]
      : [],
  );
  return {
    scores: new Map(finite),
    complete: !partial && hits.length < listSize,
    floor: finite.length > 0 ? Math.min(...finite.map(([, s]) => s)) : 0,
  };
};

/** Folds the locations of a list to services: a service has its best score. */
export const highestPerService = (
  list: ListScores,
  keys: ReadonlyMap<string, string>,
): ListScores => {
  const scores = new Map<string, number>();
  for (const [id, score] of list.scores) {
    const key = keys.get(id) ?? id;
    scores.set(key, Math.max(score, scores.get(key) ?? 0));
  }
  return { ...list, scores };
};

const scoreIn = (list: ListScores, id: string): number => {
  const score = list.scores.get(id);
  if (score !== undefined) return score;
  return list.complete ? 0 : list.floor;
};

/**
 * The score of each service: its closeness in meaning as a share of the best
 * one, plus the marks. A service that a full meaning list does not hold counts
 * with the lowest closeness of the list.
 */
export function serviceScores(args: {
  keys: readonly string[];
  closeness: ListScores;
  marked: Record<keyof typeof MARKS, ReadonlySet<string>>;
}): Map<string, number> {
  const { keys, closeness, marked } = args;
  const top = Math.max(0, ...closeness.scores.values()) || 1;
  const marks = Object.entries(MARKS) as [keyof typeof MARKS, number][];
  return new Map(
    keys.map((key) => [
      key,
      marks.reduce(
        (score, [name, worth]) => score + (marked[name].has(key) ? worth : 0),
        scoreIn(closeness, key) / top,
      ),
    ]),
  );
}

/** The services of one row of the table, in the order they came in. */
export function cutTo(
  row: keyof typeof CUT_TABLE,
  args: {
    order: readonly string[];
    scores: ReadonlyMap<string, number>;
    alwaysKeep: ReadonlySet<string>;
  },
): string[] {
  const { line, stopsAt } = CUT_TABLE[row];
  return args.order
    .filter(
      (key, i) =>
        i < KEPT_TOP_COUNT ||
        args.alwaysKeep.has(key) ||
        (args.scores.get(key) ?? 0) >= line,
    )
    .slice(0, stopsAt);
}

/** The lowest share of the best relevance that `kept` holds; 0 when nothing is cut. */
export function lowestShareKept(
  order: readonly string[],
  relevance: ReadonlyMap<string, number>,
  kept: ReadonlySet<string>,
): number {
  if (order.every((key) => kept.has(key))) return 0;
  const of = (key: string) => relevance.get(key) ?? 0;
  const top = Math.max(0, ...order.map(of)) || 1;
  return Math.min(
    1,
    ...order.filter((key) => kept.has(key)).map((key) => of(key) / top),
  );
}
