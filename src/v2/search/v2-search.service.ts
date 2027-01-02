import {
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Span } from '@opentelemetry/api';
import { TenantConfigService } from 'src/cms-config/tenant-config.service';
import { SearchConfigCache } from 'src/cms-config/types/search-config-cache';
import { envFlag } from 'src/common/config/configuration';
import {
  listAlreadyDecided,
  noteDegraded,
  readBesideList,
  runReportingLoss,
  runTrackingDegraded,
} from 'src/common/degraded/degraded-scope';
import { HeadersDto } from 'src/common/dto/headers.dto';
import {
  isMarkedNotStorable,
  markNotStorable,
} from 'src/common/interceptors/cdn-cache-control.interceptor';
import { withSpan } from 'src/common/tracing/with-span';
import { MetricsService } from 'src/metrics/metrics.service';
import {
  RegionReachService,
  RegionService,
  RegionSummaryDto,
} from 'src/region/internal';
import { SearchResourcesBodyDto } from 'src/search/dto/search-body.dto';
import { SearchPinsResponseDto } from 'src/search/dto/search-pins-response.dto';
import {
  type EarlyRetrieval,
  HybridSearchResult,
  HybridSearchService,
} from 'src/search/hybrid-search.service';
import {
  DEFAULT_RADIUS_MATCH,
  DEFAULT_UNLOCATED,
} from 'src/search/internal/area/area-match';
import { resolveArea } from 'src/search/internal/area/resolve-area';
import {
  ListGoneError,
  type DecidedList,
} from 'src/search/internal/ranking/decided-list';
import { MAIN_SEAT, TabBatch } from 'src/search/tab-batch';
import * as rules from '../rules';
import type { Decision } from '../rules/types';
import { answerCacheKey, type AnswerCacheRequest } from './answer-cache-key';
import { answerOf, type Found } from './answer-of';
import { toV2PinsResponse } from './answer/pins';
import { throwCallerError } from './caller-error';
import type { CrisisPins } from './crisis-pins';
import { CRISIS_POOL } from './crisis-pool';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import {
  V2SearchHitDto,
  V2SearchPinsResponseDto,
  V2InternalAnswerDto,
} from './dto/v2-search-response.dto';
import {
  ALL_RESULTS_TAB,
  asksTabs,
  NeedTabDef,
  NeedTabRead,
  NeedTabRun,
  newTabsOf,
  savedTabsOf,
  tabCallOf,
  tabsToShow,
} from './need-tabs';
import { nameReadFailed, questionsFor } from './questions-for';
import { RequestLists } from './request-lists';
import {
  eligibilityOf,
  eligibilityReadOf,
  fusionOf,
  HybridCall,
  nameReadingsOf,
  planOf,
  listFromCutoffParameter,
  type SearchPlan,
  stillHolds,
  whereOf,
  withTown,
} from './search-plan';
import {
  countedTotal,
  isPartial,
  type Shown,
  shownList,
  shownNoMatch,
} from './shown';
import { tenantCutoffWindow } from './tenant-settings';
import { TypedTownService } from './typed-town/typed-town.service';
import { holdsAddress } from './understanding/typed-text';
import {
  type Understanding,
  UnderstandingService,
} from './understanding/understanding.service';
import { SavedList, V2AnswerCache } from './v2-answer-cache';
import { storeRefusal, StoreRefusal } from './store-rule';
import type { RankTrace } from '../../search/internal/ranking/rank-trace';
import { languageOf, type V2Request } from './v2-request';

const totalLogger = new Logger('V2SearchService');

export const PAGE_NOT_READ_TEXT =
  'This page could not be read completely. Try again.';

/** An incomplete list: page 1 and an emergency answer say so, a later page fails. */
function incompleteAnswer(
  answer: V2InternalAnswerDto,
  page: number,
  asksEmergency: boolean,
): V2InternalAnswerDto {
  if (page > 1 && !asksEmergency) {
    throw new ServiceUnavailableException(PAGE_NOT_READ_TEXT);
  }
  return Object.assign({}, answer, { partial: true as const });
}

/** A later page that Elasticsearch did not answer fails like one read in part. */
function throwPageError(error: unknown, page: number): never {
  if (page === 1 || error instanceof HttpException) throw error;
  const { message, stack } = error as Error;
  totalLogger.error(`v2 page ${page} not read: ${message}`, stack);
  throw new ServiceUnavailableException(PAGE_NOT_READ_TEXT);
}

const isTextList = (query: V2SearchQueryDto): boolean =>
  !!listFromCutoffParameter(query) && !!query.query.trim();

/** One request form for the saved answer and lists, so every route finds them. */
const cacheRequestOf = (
  args: Pick<AnswerCacheRequest, 'headers' | 'query' | 'body'>,
  cutoffWindow: boolean,
): AnswerCacheRequest => {
  const { town, ...withoutTown } = args.query;
  return {
    ...args,
    query: withoutTown as V2SearchQueryDto,
    cutoffWindow,
    crisisPool: CRISIS_POOL,
    town: town === 'off' ? 'off' : 'auto',
  };
};

export interface SelectedRegions {
  regions: ReadonlyMap<string, RegionSummaryDto>;
  lookupFailed: boolean;
}

/** What the questions need counted. `clarify=never` asks nothing, so it counts nothing (ADR 0039 decision 26). */
function countsOf(
  { dto }: V2Request,
  decision: Decision,
): Pick<
  HybridCall,
  'countCodes' | 'countUrgent' | 'nullCountsWithoutNeedTags'
> {
  const asks = dto.clarify !== 'never';
  return {
    ...(asks &&
      decision.count_codes.length > 0 && { countCodes: decision.count_codes }),
    ...(asks && rules.wantsUrgencyCount(decision) && { countUrgent: true }),
    nullCountsWithoutNeedTags: true,
  };
}

/** Weak match (ISS-2796): the judges trust nothing, and no crisis service fills the list. */
const foundNothing = (
  { answeredNeeds, weakUnder }: SearchPlan,
  { judges, crisisPinned }: HybridSearchResult,
): boolean =>
  rules.isWeakMatch(judges, weakUnder) &&
  (answeredNeeds || !crisisPinned?.length);

/** Keeps the new lists of this answer, so the next page and the map show the same ones. A list that crisis services lead is never kept. */
function keepLists(
  lists: RequestLists,
  { crisisPins }: SearchPlan,
  { town }: Understanding,
  { main, weak }: ListReads,
  tabs: NeedTabsRead | undefined,
): void {
  if (crisisPins) return;
  const applied =
    town.kind === 'apply' && !holdsAddress(town) ? town : undefined;
  const keep = (tab: string, list: DecidedList) =>
    lists.keep(tab, { list, weak, town: applied });
  if (main.decided) keep(ALL_RESULTS_TAB, main.decided);
  if (tabs && !tabs.failed && tabs.listComplete) {
    for (const [tab, list] of tabs.decided) keep(tab, list);
  }
}

/** The page, or the one tab that is open, was not read in full. */
const lostWhatIsShown = ({ request, shown, tabs }: Found): boolean =>
  shown.partial ||
  (request.dto.need_tab !== undefined && tabs?.failed === true);

/**
 * A shared cache may store only band none with no emergency question (ADR 0039
 * Decision 28), and never an answer that lost a read or holds a street address. The controller's TTL
 * covers the rest.
 */
function sharedCacheRefusal({
  request,
  understood,
  plan,
  shown,
  main,
  tabs,
}: Found): StoreRefusal | undefined {
  const { town, decision } = understood;
  const lostRead =
    isMarkedNotStorable(request.settings) ||
    (town.kind !== 'apply' && town.failed) ||
    shown.partial ||
    shown.countsFailed ||
    nameReadFailed(plan, main.nameClaim) ||
    main.crisisPinsFailed ||
    main.pinsFailed ||
    tabs?.failed;
  return storeRefusal({
    uncacheable_decision: !decision.cacheable,
    lost_read: Boolean(lostRead),
    street_address: holdsAddress(town),
  });
}

/** The map sends the distance of an area with its query too; the list leaves it to the area. */
const withAreaDistance = (where: HybridCall): HybridCall =>
  where.area
    ? {
        ...where,
        query: { ...where.query, distance: where.area.distance },
      }
    : where;

/** The map shows one tab at most. Its services come from the whole list, so the needs of that list go along. */
function openTabOf(
  dto: V2SearchQueryDto,
  { where, lifts }: SearchPlan,
): Partial<HybridCall> {
  if (dto.need_tab === undefined) return {};
  const [open] = tabsToShow(dto, lifts.needScores ?? []);
  if (!open) return {};
  return {
    ...tabCallOf(open),
    listNeeds: {
      needScores: lifts.needScores,
      selectedNeeds: where.selectedNeeds,
    },
  };
}

/** What a list and its need tabs give: the tabs run beside the list, so their read may still be open. */
type ListReads = {
  main: HybridSearchResult;
  weak: boolean;
  tabs: Promise<NeedTabsRead | undefined>;
};

type NeedTabsRead = NeedTabRun & { listComplete: boolean };

@Injectable()
export class V2SearchService {
  constructor(
    private readonly understanding: UnderstandingService,
    private readonly hybridSearch: HybridSearchService,
    private readonly tenantConfig: TenantConfigService,
    private readonly regionService: RegionService,
    private readonly regionReach: RegionReachService,
    private readonly configService: ConfigService,
    private readonly answerCache: V2AnswerCache,
    private readonly metrics: MetricsService,
    private readonly typedTown: TypedTownService,
  ) {}

  /** One `v2.search` span over the whole pipeline; each step is a child. */
  search(args: {
    headers: HeadersDto;
    query: V2SearchQueryDto;
    body?: SearchResourcesBodyDto;
    rankTrace?: RankTrace;
  }): Promise<V2InternalAnswerDto> {
    return withSpan('v2.search', async (span) => {
      const settings = await this.settingsOf(args.headers);
      const query = this.withCutoffDefault(args.query, settings);
      const result = await this.savedOrNewAnswer(
        { ...args, query },
        settings,
        span,
      );
      return isMarkedNotStorable(settings) ? markNotStorable(result) : result;
    });
  }

  private async savedOrNewAnswer(
    args: Parameters<V2SearchService['search']>[0],
    settings: SearchConfigCache,
    span: Span,
  ): Promise<V2InternalAnswerDto> {
    const cacheRequest = cacheRequestOf(args, tenantCutoffWindow(settings));
    const key = answerCacheKey(cacheRequest);
    const stored = args.rankTrace
      ? undefined
      : await this.answerCache.read(key, args.query.query);
    span.setAttribute('v2.answer_cache_hit', stored !== undefined);
    if (stored) return stored;
    const answerOn = (lists: RequestLists) =>
      this.answerOnLists(args, settings, span, key, lists);
    const lists = new RequestLists(
      this.answerCache,
      cacheRequest,
      args.rankTrace !== undefined,
    );
    return answerOn(lists).catch((error: unknown) => {
      if (!(error instanceof ListGoneError)) throw error;
      span.setAttribute('v2.list_gone', true);
      return answerOn(lists.decidedAgain());
    });
  }

  private async answerOnLists(
    args: Parameters<V2SearchService['search']>[0],
    settings: SearchConfigCache,
    span: Span,
    key: string,
    lists: RequestLists,
  ): Promise<V2InternalAnswerDto> {
    const request: V2Request = {
      headers: args.headers,
      dto: args.query,
      body: args.body,
      settings,
      rankTrace: args.rankTrace,
      savedList: isTextList(args.query)
        ? await lists.read(ALL_RESULTS_TAB)
        : undefined,
    };
    span.setAttribute('v2.saved_list_hit', request.savedList !== undefined);
    const page = args.query.page ?? 1;
    const { result, degraded, listComplete } = await runTrackingDegraded(() => {
      if (isMarkedNotStorable(settings)) noteDegraded();
      return this.newAnswer(request, lists, span);
    }).catch((error: unknown) => throwPageError(error, page));
    span.setAttribute('v2.list_complete', listComplete);
    const asksEmergency = result.clarification.questions.some(
      (q) => q.type === 'emergency',
    );
    if (!args.rankTrace) {
      void lists.save({ complete: listComplete, asksEmergency });
    }
    if (!listComplete) {
      return markNotStorable(incompleteAnswer(result, page, asksEmergency));
    }
    const refusal = storeRefusal({
      lost_read: degraded,
      asks_emergency: asksEmergency,
      rank_trace: args.rankTrace !== undefined,
    });
    if (refusal) {
      span.setAttribute('v2.store_refusal', refusal);
      return markNotStorable(result);
    }
    if (!lists.usedSavedList() && !isMarkedNotStorable(result)) {
      void this.answerCache.write(key, result);
    }
    return result;
  }

  private async newAnswer(
    asked: V2Request,
    lists: RequestLists,
    span: Span,
  ): Promise<V2InternalAnswerDto> {
    const started = this.startJudges(asked);
    const settings = await this.settingsOf(asked.headers);
    const request = { ...asked, settings };
    const understood = await this.understanding.understand(request, started);
    const plan = await this.planFor(request, understood, {
      outlines: this.showsRegionDistance(),
    });
    this.reportSignals(request, understood, plan, span);
    const read = await this.readLists(
      request,
      understood,
      plan,
      lists,
      stillHolds(request, understood) ? started : undefined,
    );
    span.setAttribute('v2.crisis_pins', read.main.crisisPinned?.length ?? 0);
    const shown = await this.shownOf(request, understood, plan, read);
    const tabs = await read.tabs;
    keepLists(lists, plan, understood, read, tabs);
    const found = { request, understood, plan, shown, main: read.main, tabs };
    if (lostWhatIsShown(found)) noteDegraded();
    const clarification = questionsFor(found, span);
    const answer = answerOf(found, clarification);
    const refusal = sharedCacheRefusal(found);
    if (!refusal) return answer;
    span.setAttribute('v2.store_refusal', refusal);
    return markNotStorable(answer);
  }

  /**
   * Map pins for a v2 search: the same membership as `search`, one lat and lng
   * pair, as the pins in the answer.
   */
  async pins(args: {
    headers: HeadersDto;
    query: V2SearchQueryDto;
  }): Promise<V2SearchPinsResponseDto> {
    const { result, degraded } = await runTrackingDegraded(() =>
      this.newPins(args),
    );
    const pins = toV2PinsResponse(result);
    return degraded ? markNotStorable(pins) : pins;
  }

  private async newPins({
    headers,
    query,
  }: {
    headers: HeadersDto;
    query: V2SearchQueryDto;
  }): Promise<SearchPinsResponseDto> {
    const settings = await this.settingsOf(headers);
    const dto = this.withCutoffDefault(query, settings);
    const savedList = await this.savedListOf(headers, dto, settings);
    const request: V2Request = { headers, dto, settings, savedList };
    const understood = await this.understanding.understand(request);
    const plan = await this.planFor(request, understood, { outlines: false });
    const pins = await this.hybridSearch
      .searchPins({
        ...withAreaDistance(plan.where),
        ...plan.lifts,
        ...openTabOf(dto, plan),
        ...(await this.mapRulesOf(request, understood, plan)),
      })
      .catch((error: unknown) => throwCallerError(error, headers));
    return isMarkedNotStorable(settings) ? markNotStorable(pins) : pins;
  }

  private settingsOf(headers: HeadersDto): Promise<SearchConfigCache> {
    return withSpan('v2.tenant_config', () =>
      this.tenantConfig.getSearchConfig(headers['x-tenant-id']),
    );
  }

  /** Absent `relevance_cutoff`: the tenant setting (default on). An explicit value wins. */
  private withCutoffDefault(
    query: V2SearchQueryDto,
    searchConfig: SearchConfigCache,
  ): V2SearchQueryDto {
    if (query.relevance_cutoff) return query;
    return {
      ...query,
      relevance_cutoff: tenantCutoffWindow(searchConfig) ? 'on' : 'off',
    };
  }

  /** The list that `search` saved for the same request. */
  private async savedListOf(
    headers: HeadersDto,
    query: V2SearchQueryDto,
    settings: SearchConfigCache,
  ): Promise<SavedList | undefined> {
    if (!isTextList(query)) return undefined;
    const request = cacheRequestOf(
      { headers, query },
      tenantCutoffWindow(settings),
    );
    return new RequestLists(this.answerCache, request).read(ALL_RESULTS_TAB);
  }

  /**
   * Everything in retrieval that does not read the classify result starts now,
   * beside the classify call and the town lookup. A failure surfaces in the
   * search itself. An area is not known yet, so an area search starts nothing.
   */
  private startJudges(request: V2Request): EarlyRetrieval | undefined {
    const { dto, savedList } = request;
    if (!dto.query.trim() || dto.region || savedList) return undefined;
    return this.hybridSearch.startEarlyRetrieval({
      ...whereOf(request, dto, dto.query),
      ...nameReadingsOf(dto.query, dto.query, languageOf(request)),
    });
  }

  /** An unknown Region is a 400 here, before any search runs. */
  private async planFor(
    request: V2Request,
    understood: Understanding,
    { outlines }: { outlines: boolean },
  ): Promise<SearchPlan> {
    const query = withTown(request.dto, understood.town);
    const place = await resolveArea(
      query,
      this.regionService,
      this.regionReach,
      async () => request.settings,
      { unlocated: DEFAULT_UNLOCATED, outlines },
    );
    return planOf(request, understood, query, place);
  }

  private showsRegionDistance(): boolean {
    return envFlag(this.configService.get<string>('V2_REGION_DISTANCE'), true);
  }

  private reportSignals(
    request: V2Request,
    { aiClassification, decision, eligibility, town }: Understanding,
    { where, lifts }: SearchPlan,
    span: Span,
  ): void {
    const known = eligibility.status === 'ok';
    span.setAttributes({
      'v2.has_text': request.dto.query.trim().length > 0,
      'v2.count_codes': countsOf(request, decision).countCodes?.length ?? 0,
      'v2.ai_classification': aiClassification,
      'v2.boost_needs': lifts.needScores?.length ?? 0,
      'v2.urgency_boost': lifts.urgencyBoost?.code ?? 'none',
      'v2.selected_needs': where.selectedNeeds?.length ?? 0,
      'v2.typed_town': town.kind,
      'v2.eligibility.status': eligibility.status,
      'v2.eligibility.cause': known ? 'none' : eligibility.cause,
      'v2.eligibility.code_count': known ? eligibility.codes.length : 0,
    });
    this.metrics.recordEligibilitySignal(eligibilityReadOf(eligibility));
  }

  /** How eligibility, crisis services and a weak text change the order. */
  private async rankingRulesOf(
    { headers }: V2Request,
    { eligibility }: Understanding,
    plan: SearchPlan,
  ): Promise<Pick<HybridCall, 'eligibility' | 'crisisPins' | 'fusion'>> {
    const { where, crisisPins } = plan;
    return {
      ...eligibilityOf(eligibility),
      ...(crisisPins && {
        crisisPins: await this.inSearchedPlace(crisisPins, where, headers),
      }),
      fusion: fusionOf(plan),
    };
  }

  /**
   * The same rules for the map, and what it shows when the text finds nothing.
   * Known fault: with the cutoff off the map leaves out all of them but the
   * picks (Norse-API #578 repairs it).
   */
  private async mapRulesOf(
    request: V2Request,
    understood: Understanding,
    plan: SearchPlan,
  ): Promise<Partial<HybridCall>> {
    const { where, answeredNeeds, weakUnder, crisisPinsWhenEmpty } = plan;
    if (!where.list) {
      return { fusion: fusionOf({ ...plan, weakUnder: undefined }) };
    }
    return {
      ...(await this.rankingRulesOf(request, understood, plan)),
      ...(!answeredNeeds && { emptyUnder: weakUnder }),
      ...(crisisPinsWhenEmpty && {
        crisisPinsWhenEmpty: await this.inSearchedPlace(
          crisisPinsWhenEmpty,
          where,
          request.headers,
        ),
      }),
    };
  }

  /** Crisis services serve the place of the search, else the tenant's state. */
  private inSearchedPlace(
    pins: CrisisPins,
    { area, query }: HybridCall,
    headers: HeadersDto,
  ): CrisisPins | Promise<CrisisPins> {
    return area || query.coords ? pins : this.withTenantState(pins, headers);
  }

  /** A search with no place: a crisis pin must serve the tenant's state (Lucas 12-11). A failed or empty state read keeps today's pins and marks the response degraded. */
  private async withTenantState(
    crisisPins: CrisisPins,
    headers: HeadersDto,
  ): Promise<CrisisPins> {
    try {
      const { states } = await this.typedTown.tenantPlaces(
        headers['x-tenant-id'],
        headers['accept-language'] || 'en',
      );
      if (states.length === 0) return crisisPins;
      return {
        ...crisisPins,
        stateArea: {
          regionIds: states.map((state) => `state:${state}`),
          distance: 0,
          radiusMatch: DEFAULT_RADIUS_MATCH,
          unlocated: 'virtual',
        },
      };
    } catch (error) {
      noteDegraded();
      totalLogger.warn(`crisis state read failed: ${(error as Error).message}`);
      return crisisPins;
    }
  }

  /** Gets the list and its need tabs: saved ones as they are, new ones decided now. */
  private async readLists(
    request: V2Request,
    understood: Understanding,
    plan: SearchPlan,
    lists: RequestLists,
    early: EarlyRetrieval | undefined,
  ): Promise<ListReads> {
    const { headers, dto } = request;
    const hybridCall: HybridCall = {
      ...plan.where,
      ...plan.lifts,
      ...(await this.rankingRulesOf(request, understood, plan)),
      ...countsOf(request, understood.decision),
      ...(early && { early }),
      ...(lists.decidesAgain && { decidesAgain: true }),
    };
    const savedMain = plan.crisisPins ? undefined : request.savedList;
    const defs = tabsToShow(dto, understood.needScores);
    const saved = await savedTabsOf(lists, plan.crisisPins ? [] : defs);
    const newTabs = newTabsOf(defs, saved);
    if (savedMain && newTabs.length === 0) listAlreadyDecided();
    const { rankTrace } = request;
    const shownTab =
      dto.need_tab !== undefined && dto.need_tab !== ALL_RESULTS_TAB;
    const batch =
      newTabs.length > 0 && !savedMain
        ? this.hybridSearch.createTabBatch(newTabs.length + 1)
        : undefined;
    const mainRead = withSpan('v2.retrieval', () =>
      this.runSearch(
        {
          ...hybridCall,
          ...(batch && { batch: { batch, seat: MAIN_SEAT } }),
          ...(savedMain && { decided: savedMain.list }),
          ...(!shownTab && { rankTrace }),
        },
        headers,
      ),
    );
    const readTabs = async (): Promise<NeedTabsRead> => {
      const call = {
        hybridCall: { ...hybridCall, ...(shownTab && { rankTrace }) },
        headers,
        defs,
        saved,
      };
      const { result, listComplete } = await runReportingLoss(() =>
        savedMain && newTabs.length > 0
          ? this.runTabsOfSavedMain(call)
          : this.runNeedTabs({ ...call, batch }),
      );
      return { ...result, listComplete };
    };
    const tabs = asksTabs(dto)
      ? withSpan('v2.retrieval.need_tabs', () =>
          dto.need_tab === undefined
            ? readBesideList('need_tabs', readTabs)
            : readTabs(),
        )
      : Promise.resolve(undefined);
    tabs.catch(() => undefined);
    const main = await mainRead;
    return {
      main,
      weak: savedMain ? savedMain.weak : foundNothing(plan, main),
      tabs,
    };
  }

  private async shownOf(
    request: V2Request,
    understood: Understanding,
    plan: SearchPlan,
    { main, weak }: ListReads,
  ): Promise<Shown> {
    const list = shownList(main, understood.decision, weak);
    return weak && !plan.answeredNeeds
      ? this.withoutMatch(request, understood, plan, list)
      : list;
  }

  /** The text found nothing and no need is picked: a no_match question, with crisis services when the danger question stands beside it. */
  private async withoutMatch(
    request: V2Request,
    { decision, rulesRequest, tenantContext, eligibility }: Understanding,
    plan: SearchPlan,
    list: Shown,
  ): Promise<Shown> {
    const noMatch = rules.weakMatchDecision(
      decision,
      rulesRequest,
      tenantContext,
    );
    const { headers } = request;
    const { where, lifts, crisisPinsWhenEmpty } = plan;
    const crisis = crisisPinsWhenEmpty
      ? this.runCrisisOnly(
          {
            ...where,
            needScores: lifts.needScores,
            ...eligibilityOf(eligibility),
            crisisPins: await this.inSearchedPlace(
              crisisPinsWhenEmpty,
              where,
              headers,
            ),
          },
          headers,
        )
      : undefined;
    const counted =
      noMatch.count_codes.length > 0
        ? await this.countWithoutText(
            where,
            {
              ...countsOf(request, decision),
              countCodes: noMatch.count_codes,
            },
            headers,
          )
        : undefined;
    return shownNoMatch(list, noMatch, await crisis, counted);
  }

  /** The services of each need in the searched place, whatever the text says. */
  private countWithoutText(
    where: HybridCall,
    counts: ReturnType<typeof countsOf>,
    headers: HeadersDto,
  ): Promise<HybridSearchResult> {
    return withSpan('v2.retrieval.weak_counts', () =>
      readBesideList('need_counts', () =>
        this.runSearch(
          {
            ...where,
            query: {
              ...where.query,
              query: '',
              relevance_cutoff: 'off',
              limit: 1,
              page: 1,
            },
            needScores: [],
            withPins: false,
            ...counts,
          },
          headers,
        ),
      ),
    );
  }

  /**
   * One hybrid search. The language picks the index; an unknown language has
   * no index. That was a 500 (break run 2026-11-14) and is a caller error.
   */
  private runSearch(
    call: HybridCall,
    headers: HeadersDto,
  ): Promise<HybridSearchResult> {
    return this.hybridSearch
      .searchHybrid(call)
      .catch((error: unknown) => throwCallerError(error, headers));
  }

  /** The crisis services alone, as one list. A failed read leaves the list empty: the danger question still answers. */
  private async runCrisisOnly(
    call: HybridCall,
    headers: HeadersDto,
  ): Promise<HybridSearchResult | undefined> {
    try {
      return await withSpan('v2.retrieval.crisis_only', () =>
        this.runSearch(
          {
            ...call,
            query: { ...call.query, relevance_cutoff: 'on' },
            list: 'best',
            countCodes: undefined,
            countUrgent: undefined,
          },
          headers,
        ),
      );
    } catch (error) {
      noteDegraded();
      totalLogger.warn(
        `crisis services for an empty list failed: ${(error as Error).message}`,
      );
      return undefined;
    }
  }

  /**
   * Need tabs (`tabs=need`): each tab is the same search again with only that
   * tab's need list, its members filtered by the area's picked codes. A tab
   * that fails is dropped and the answer is not stored (never read as empty).
   */
  private async runNeedTabs(args: {
    hybridCall: HybridCall;
    headers: HeadersDto;
    defs: NeedTabDef[];
    batch: TabBatch | undefined;
    saved: ReadonlyMap<string, DecidedList>;
  }): Promise<NeedTabRun> {
    const { hybridCall, headers, defs, batch, saved } = args;
    const newTabs = newTabsOf(defs, saved);
    const { crisisPins: _crisisPins, ...shared } = hybridCall;
    void _crisisPins;
    const runs = await Promise.allSettled(
      defs.map((def) =>
        this.runSearch(
          {
            ...shared,
            ...tabCallOf(def),
            countCodes: undefined,
            countUrgent: undefined,
            withPins: false,
            ...(saved.has(def.key)
              ? { decided: saved.get(def.key) }
              : batch && {
                  batch: { batch, seat: newTabs.indexOf(def) + 1 },
                }),
          },
          headers,
        ),
      ),
    );
    const tabs: NeedTabRead[] = [];
    let failed = false;
    const decided: [string, DecidedList][] = [];
    runs.forEach((run, i) => {
      if (run.status === 'rejected' && run.reason instanceof ListGoneError) {
        throw run.reason;
      }
      if (
        run.status === 'rejected' ||
        isPartial(run.value) ||
        run.value.needListFailed
      ) {
        failed = true;
        return;
      }
      if (run.value.decided) decided.push([defs[i].key, run.value.decided]);
      const hits = run.value.search.hits.hits as V2SearchHitDto[];
      const count = countedTotal(run.value);
      if (hits.length === 0 && !(count !== null && count > 0)) return;
      tabs.push({
        key: defs[i].key,
        areas: defs[i].areas,
        coversAll: defs[i].coversAll,
        count,
        facets: run.value.facets as NeedTabRead['facets'],
        hits,
      });
    });
    return { tabs, failed, decided };
  }

  /**
   * New tabs of a saved main list. A tab keeps the cut of the whole list, so
   * the whole list is decided beside them, and only for them.
   */
  private async runTabsOfSavedMain(
    args: Omit<Parameters<typeof this.runNeedTabs>[0], 'batch'>,
  ): Promise<NeedTabRun> {
    const { headers, defs, saved } = args;
    const batch = this.hybridSearch.createTabBatch(
      newTabsOf(defs, saved).length + 1,
    );
    const hybridCall: HybridCall = {
      ...args.hybridCall,
      early: this.hybridSearch.startEarlyRetrieval(args.hybridCall),
      countCodes: undefined,
      countUrgent: undefined,
      withPins: false,
    };
    const [mainDecided, run] = await Promise.all([
      runReportingLoss(() =>
        this.runSearch(
          { ...hybridCall, batch: { batch, seat: MAIN_SEAT } },
          headers,
        ),
      ).then(
        ({ listComplete }) => listComplete,
        () => false,
      ),
      this.runNeedTabs({ ...args, hybridCall, batch }),
    ]);
    return mainDecided ? run : { tabs: [], failed: true, decided: [] };
  }

  /** The Regions the request sent, for `location.selected`. Read per request: the cached answer is shared. */
  async selectedRegions(
    answer: V2InternalAnswerDto,
    ids: readonly string[] | undefined,
  ): Promise<SelectedRegions> {
    const known = new Map<string, RegionSummaryDto>(
      (answer.resolved_location?.regions ?? []).map((r) => [r.id, r]),
    );
    const regions = new Map<string, RegionSummaryDto>();
    const missing: string[] = [];
    for (const id of ids ?? []) {
      const region = known.get(id);
      if (region) regions.set(id, region);
      else missing.push(id);
    }
    if (missing.length === 0) return { regions, lookupFailed: false };
    try {
      const found = await this.regionService.findSummaries(missing);
      return { regions: new Map([...regions, ...found]), lookupFailed: false };
    } catch (error) {
      totalLogger.warn(`Selected Region lookup failed: ${String(error)}`);
      return { regions, lookupFailed: true };
    }
  }
}
