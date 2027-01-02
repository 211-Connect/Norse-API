import { reciprocalRankFusionScored } from './rank-fusion';

export const PLACE_RULES = [
  'points',
  'distance',
  'region_outline',
  'after_best',
  'tenant_pin',
  'name_match',
  'crisis_pin',
  'pin_too_far',
  'sort',
  'folded',
] as const;

export type PlaceRule = (typeof PLACE_RULES)[number];

export type RankListName =
  | 'browse'
  | 'keyword'
  | 'vector'
  | 'taxonomy'
  | 'need'
  | 'name_lift'
  | 'proximity';

export type RankListState = {
  name: RankListName;
  state: 'ok' | 'failed';
  weight?: number;
};

export type RankPart = {
  rank: number;
  of: number;
  weight: number;
  item_weight: number;
  points: number;
};

export type RankDistance = {
  miles?: number;
  relevance?: number;
  loss?: number;
  score?: number;
};

export type RankHit = {
  points?: number;
  points_place?: number;
  placed_by?: PlaceRule;
  distance?: RankDistance;
  lists?: Partial<Record<RankListName, RankPart>>;
};

const DEPLOYMENT_WITH_RANK_TRACE = 'dev';

export function rankTraceFor(
  debug: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): RankTrace | undefined {
  return debug === 'true' &&
    env.DEPLOYMENT_ENVIRONMENT?.trim() === DEPLOYMENT_WITH_RANK_TRACE
    ? new RankTrace()
    : undefined;
}

export class RankTrace {
  private readonly failed = new Set<RankListName>();
  private weights = new Map<RankListName, number>();
  private parts = new Map<string, RankHit['lists']>();
  private points = new Map<string, { points: number; points_place: number }>();
  private readonly keyOfDoc = new Map<string, string>();
  private readonly rules = new Map<string, PlaceRule>();
  private readonly distances = new Map<string, RankDistance>();
  private sorted = false;

  fusion(names: readonly RankListName[]): typeof reciprocalRankFusionScored {
    return (lists, k, weights, itemWeights, tieScores) => {
      const sizes = lists.map((list) => new Set(list).size);
      this.weights = new Map(names.map((name, i) => [name, weights?.[i] ?? 1]));
      this.parts = new Map();
      const scored = reciprocalRankFusionScored(
        lists,
        k,
        weights,
        itemWeights,
        tieScores,
        ({ id, list, ...vote }) =>
          this.parts.set(id, {
            ...this.parts.get(id),
            [names[list]]: { ...vote, of: sizes[list] },
          }),
      );
      this.points = new Map(
        scored.map(({ id, score }, i) => [
          id,
          { points: score, points_place: i + 1 },
        ]),
      );
      return scored;
    };
  }

  listFailed(name: RankListName): void {
    this.failed.add(name);
  }

  services(keyOfDoc: ReadonlyMap<string, string>): void {
    for (const [doc, key] of keyOfDoc) this.keyOfDoc.set(doc, key);
  }

  place(
    rule: PlaceRule,
    ids: readonly string[],
    keyOf: (id: string) => string = (id) => id,
  ): void {
    for (const id of ids) {
      const key = keyOf(id);
      if (key !== id) this.keyOfDoc.set(id, key);
      this.rules.set(key, rule);
    }
  }

  measure(key: string, distance: RankDistance): void {
    this.distances.set(key, { ...this.distances.get(key), ...distance });
  }

  sortReplacesPoints(): void {
    this.sorted = true;
  }

  lists(): RankListState[] {
    return [
      ...[...this.weights].map(([name, weight]) => ({
        name,
        state: 'ok' as const,
        weight,
      })),
      ...[...this.failed].map((name) => ({ name, state: 'failed' as const })),
    ];
  }

  hit(docId: string): RankHit {
    const key = this.keyOfDoc.get(docId) ?? docId;
    const points = this.points.get(key);
    const rule = this.sorted
      ? 'sort'
      : (this.rules.get(key) ?? (points && 'points'));
    const distance = this.distances.get(key);
    const lists = this.parts.get(key);
    return {
      ...points,
      ...(rule && { placed_by: rule }),
      ...(distance && { distance }),
      ...(lists && { lists }),
    };
  }
}
