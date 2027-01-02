import type { NeedScore } from 'src/search/hybrid-search.service';
import type { DecidedList } from 'src/search/internal/ranking/decided-list';
import { NX, withParents } from '../rules/sune';
import type { V2SearchQueryDto } from './dto/v2-search-query.dto';
import type {
  V2NeedTabDto,
  V2SearchHitDto,
  V2InternalAnswerDto,
} from './dto/v2-search-response.dto';
import type { RequestLists } from './request-lists';

/** The need area of a code: its first two parts (N-LEG-02 is in N-LEG). */
const topNeedOf = (code: string): string =>
  code.split('-').slice(0, 2).join('-');

export const ALL_RESULTS_TAB = 'all_results';

const ALL_NEEDS_TAB = 'all_needs';

export type NeedTabDef = {
  key: string;
  areas: string[];
  coversAll: boolean;
  memberNeeds: string[][];
  picks: string[];
  scores: NeedScore[];
};

export type NeedTabRead = Pick<NeedTabDef, 'key' | 'areas' | 'coversAll'> & {
  count: number | null;
  facets: V2InternalAnswerDto['facets'];
  hits: V2SearchHitDto[];
};

export type NeedTabRun = {
  tabs: NeedTabRead[];
  failed: boolean;
  decided: [tab: string, list: DecidedList][];
};

const needTabDefs = (
  selectedNeeds: string[],
  sentNeeds: string[],
  needScores: NeedScore[],
): NeedTabDef[] => {
  const areas = [...new Set(selectedNeeds.map(topNeedOf))];
  const picksIn = (area: string) =>
    selectedNeeds.filter((code) => topNeedOf(code) === area);
  const sentIn = (area: string) =>
    sentNeeds.filter((code) => topNeedOf(code) === area);
  return [
    ...(areas.length > 1
      ? [
          {
            key: ALL_NEEDS_TAB,
            areas,
            coversAll: true,
            memberNeeds: areas.map(sentIn),
            picks: selectedNeeds,
            scores: needScores,
          },
        ]
      : []),
    ...areas.map((area) => ({
      key: area,
      areas: [area],
      coversAll: areas.length === 1,
      memberNeeds: [sentIn(area)],
      picks: picksIn(area),
      scores: needScores.filter((n) => topNeedOf(n.code) === area),
    })),
  ];
};

/** The needs that the person picked, with their areas. N-X ("something else") is no pick. */
export const pickedNeedsOf = ({ needs = [] }: V2SearchQueryDto): string[] =>
  withParents(needs.filter((code) => code !== NX));

export const asksTabs = (dto: V2SearchQueryDto): boolean =>
  (dto.tabs === 'need' || dto.need_tab !== undefined) &&
  pickedNeedsOf(dto).length > 0;

/** The need tabs that the request asks for: all of them, or the one that is open. */
export const tabsToShow = (
  dto: V2SearchQueryDto,
  needScores: NeedScore[],
): NeedTabDef[] =>
  asksTabs(dto)
    ? needTabDefs(pickedNeedsOf(dto), dto.needs ?? [], needScores).filter(
        ({ key }) => dto.need_tab === undefined || key === dto.need_tab,
      )
    : [];

/** What a search changes to show one tab: only its members, ranked by its own needs. */
export const tabCallOf = ({ scores, picks, memberNeeds }: NeedTabDef) => ({
  needScores: scores,
  selectedNeeds: picks,
  memberNeeds,
  memberStrong: true,
});

/** A likely area the person has neither picked nor denied (Lucas 2026-12-14). */
export const hasUnansweredArea = (
  needs: { code: string; state: string }[],
  answered: string[],
): boolean => {
  const answeredAreas = new Set(answered.map(topNeedOf));
  return needs.some(
    (n) =>
      n.state === 'use' &&
      n.code !== NX &&
      !answeredAreas.has(topNeedOf(n.code)),
  );
};

export const needTabsReply = (
  main: V2SearchHitDto[],
  tabs: NeedTabRead[],
  all: Pick<NeedTabRead, 'count' | 'facets'> | undefined,
  waiting: boolean,
): { need_tabs: V2NeedTabDto[]; hits: V2SearchHitDto[] } => {
  const cards = new Map<string, V2SearchHitDto>(
    main.map((hit) => [hit._id, hit]),
  );
  for (const hit of tabs.flatMap((tab) => tab.hits)) {
    const held = cards.get(hit._id);
    cards.set(
      hit._id,
      held
        ? {
            ...held,
            ...(held.matched_needs && {
              matched_needs: [
                ...new Set([
                  ...held.matched_needs,
                  ...(hit.matched_needs ?? []),
                ]),
              ],
            }),
          }
        : hit,
    );
  }
  const opens = (tab: NeedTabRead) => (!waiting || !all) && tab.coversAll;
  return {
    hits: [...cards.values()],
    need_tabs: [
      ...(all
        ? [
            {
              key: ALL_RESULTS_TAB,
              areas: [],
              count: all.count,
              facets: all.facets,
              ids: main.map((hit) => hit._id),
              default: !tabs.some(opens),
            },
          ]
        : []),
      ...tabs.map((tab) => ({
        key: tab.key,
        areas: tab.areas,
        count: tab.count,
        facets: tab.facets,
        ids: tab.hits.map((hit) => hit._id),
        default: opens(tab),
      })),
    ],
  };
};

export const savedTabsOf = async (
  lists: RequestLists,
  defs: NeedTabDef[],
): Promise<Map<string, DecidedList>> => {
  const reads = await Promise.all(
    defs.map(async ({ key }) => ({ key, saved: await lists.read(key) })),
  );
  return new Map(
    reads.flatMap(({ key, saved }) =>
      saved ? [[key, saved.list] as const] : [],
    ),
  );
};

export const newTabsOf = (
  defs: NeedTabDef[],
  saved: ReadonlyMap<string, DecidedList>,
): NeedTabDef[] => defs.filter(({ key }) => !saved.has(key));
