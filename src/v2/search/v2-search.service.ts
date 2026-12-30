import { MetricsService } from 'src/metrics/metrics.service';
import {
  HttpException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Span } from '@opentelemetry/api';
import { withSpan, withSpanSync } from 'src/common/tracing/with-span';
import { HeadersDto } from 'src/common/dto/headers.dto';
import { SearchResourcesQueryDto } from 'src/search/dto/search-query.dto';
import {
  EarlyTownSignals,
  HybridSearchResult,
  HybridSearchService,
  NeedScore,
} from 'src/search/hybrid-search.service';
import { MAIN_PARTY, TabBatch } from 'src/search/tab-batch';
import * as rules from '../rules';
import { Match, matchOf } from '../rules/match';
import {
  namedOrganization,
  nameWords,
} from 'src/search/internal/name-match/name-match';
import { needDescription } from '../rules/need-text';
import { toContractClarification } from '../rules/contract';
import {
  floorOnlyEmergency,
  isFullV2Locale,
  localizeClarification,
} from '../rules/localize';
import { isTier1, isTier2, NX, withParents } from '../rules/sune';
import {
  AiClassificationSetting,
  FinalizeInput,
  EmergencySignal,
  RulesRequest,
  RulesSignals,
} from '../rules/types';
import { SearchResourcesBodyDto } from 'src/search/dto/search-body.dto';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import {
  V2SearchHitDto,
  V2SearchResponseDto,
  V2SearchPinsResponseDto,
} from './dto/v2-search-response.dto';
import type { PlaceName } from './typed-town/detect';
import { TenantConfigService } from 'src/cms-config/tenant-config.service';
import { SearchConfigCache } from 'src/cms-config/types/search-config-cache';
import { SearchClassificationClient } from './search-classification.client';
import { contentWords } from 'src/search/internal/text-matching/word-rarity';
import { modelText } from './model-text';
import { applyCorrections } from 'src/search/internal/text-matching/word-rarity';
import {
  crisisPinsFor,
  crisisPinsForEmptyList,
  type CrisisPins,
} from './crisis-pins';
import { marksOf } from './needs-marks';
import { CRISIS_POOL } from './crisis-pool';
import { envFlag } from 'src/common/config/configuration';
import {
  RegionReachService,
  RegionService,
  RegionSummaryDto,
} from 'src/region/internal';
import { SearchPinsResponseDto } from '../../search/dto/search-pins-response.dto';
import { toV2PinsResponse } from './answer/pins';
import { resolveArea } from 'src/search/internal/area/resolve-area';
import {
  DEFAULT_RADIUS_MATCH,
  DEFAULT_UNLOCATED,
} from 'src/search/internal/area/area-match';
import {
  noteDegraded,
  readBesideList,
  runTrackingDegraded,
  listAlreadyDecided,
  runReportingLoss,
} from 'src/common/degraded/degraded-scope';
import { answerCacheKey, type AnswerCacheRequest } from './answer-cache-key';
import { TownRun, TypedTownService } from './typed-town/typed-town.service';
import { classifyOutcomeOf } from './classify-outcome';
import { EligibilitySignal } from './eligibility-signal';
import { SavedList, V2AnswerCache } from './v2-answer-cache';
import { RequestLists } from './request-lists';
import type { DecidedList } from '../../search/internal/ranking/decided-list';
import {
  isMarkedNotStorable,
  markNotStorable,
} from 'src/common/interceptors/cdn-cache-control.interceptor';
import {
  cutWholeCharacters,
  TownOutcome,
  townRunOfSavedList,
  isPlaceAlone,
  isPlaceOnly,
  rankingText,
  modelInputText,
  CLASSIFY_MAX_TEXT_LENGTH,
  hasContentWord,
} from './understanding/typed-text';
import {
  moreUrgent,
  withoutPlaceGuess,
  safeForEmergency,
} from './understanding/danger';
import { throwCallerError } from './caller-error';
import {
  tenantAiClassification,
  tenantCutoffWindow,
  tenantHotlines,
} from './tenant-settings';
import {
  ALL_RESULTS_TAB,
  NeedTabDef,
  NeedTabRead,
  NeedTabRun,
  needTabDefs,
  needFilterOf,
  hasUnansweredArea,
  needTabsReply,
  savedTabsOf,
  newTabsOf,
} from './need-tabs';
import {
  HybridCall,
  resultListOf,
  oneCutoffOf,
  fusionOf,
  urgencyBoostOf,
  ELIGIBILITY_FAILED_CAUSES,
  eligibilityOf,
  withTown,
} from './search-plan';
import { countedTotal, isPartial, emptyResults } from './shown';
import { topTexts } from './questions-for';
import { locationFields } from './answer-of';

const totalLogger = new Logger('V2SearchService');

// Signals when there is no typed text: nothing to classify. `emergency: null`
// means the check did not run (same as the rules engine's own specs).
const NO_TEXT_SIGNALS: RulesSignals = {
  needs: { status: 'ok', scores: {} },
  emergency: null,
};

export const PAGE_NOT_READ_TEXT =
  'This page could not be read completely. Try again.';

/** An incomplete list: page 1 and an emergency answer say so, a later page fails. */
function incompleteAnswer(
  answer: V2SearchResponseDto,
  page: number,
  asksEmergency: boolean,
): V2SearchResponseDto {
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
  !!resultListOf(query) && !!query.query.trim();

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

const NO_TOWN_SIGNALS: EarlyTownSignals = { wordDocs: null };

export interface SelectedRegions {
  regions: ReadonlyMap<string, RegionSummaryDto>;
  lookupFailed: boolean;
}

@Injectable()
export class V2SearchService {
  private readonly logger = new Logger(V2SearchService.name);

  constructor(
    private readonly classifier: SearchClassificationClient,
    private readonly hybridSearch: HybridSearchService,
    private readonly tenantConfig: TenantConfigService,
    private readonly regionService: RegionService,
    private readonly regionReach: RegionReachService,
    private readonly configService: ConfigService,
    private readonly answerCache: V2AnswerCache,
    private readonly metrics: MetricsService,
    private readonly typedTown: TypedTownService,
  ) {}

  /** The town the query names (`none` for `town=off` or no text). */
  private townOf(
    dto: V2SearchQueryDto,
    headers: HeadersDto,
    signals: Promise<EarlyTownSignals>,
  ): TownRun {
    const none = Promise.resolve<TownOutcome>({ kind: 'none' });
    if (dto.query.trim().length === 0) {
      const places = Promise.resolve([]);
      return { quick: places, places, outcome: none };
    }
    const run = this.typedTown.begin(
      dto.query,
      headers['x-tenant-id'],
      headers['accept-language'] || 'en',
      signals,
    );
    return dto.town === 'off' ? { ...run, outcome: none } : run;
  }

  /** The town a saved list was decided in, else a new lookup. */
  private townRunOf(
    savedList: SavedList | undefined,
    dto: V2SearchQueryDto,
    headers: HeadersDto,
    signals: () => Promise<EarlyTownSignals>,
  ): TownRun {
    return savedList?.town
      ? townRunOfSavedList(savedList.town)
      : this.townOf(dto, headers, signals());
  }

  /** The word counts that tell a typed town from a common word, for a request with no early retrieval. */
  private townSignals(
    dto: V2SearchQueryDto,
    headers: HeadersDto,
  ): Promise<EarlyTownSignals> {
    if (dto.query.trim().length === 0) {
      return Promise.resolve(NO_TOWN_SIGNALS);
    }
    return this.hybridSearch.townWordSignals({
      headers,
      query: { query: modelText(dto.query) },
    });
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

  /** Weak match (ISS-2796): the text found nothing the judges trust. */
  private weakLimitsOf(
    decided: Pick<
      Awaited<ReturnType<typeof this.classifyAndDecide>>,
      'rulesRequest' | 'signals' | 'aiClassification'
    >,
    searched: string,
    lang: string,
  ) {
    return rules.weakLimitsOf({
      req: decided.rulesRequest,
      signals: decided.signals,
      ai: decided.aiClassification,
      has_content_word_raw: contentWords(searched, lang).length > 0,
    });
  }

  /**
   * What the list also reads to rank and cut: eligibility, crisis pins and the
   * weak match. With the lists Best and All the pins read the same, so they
   * hold exactly the services of the list.
   */
  private async listRankingOf(args: {
    decided: Awaited<ReturnType<typeof this.classifyAndDecide>>;
    searched: string;
    dto: V2SearchQueryDto;
    headers: HeadersDto;
    lang: string;
  }): Promise<
    Pick<
      HybridCall,
      | 'eligibility'
      | 'crisisPins'
      | 'crisisPinsWhenEmpty'
      | 'fusion'
      | 'emptyUnder'
    >
  > {
    const { decided, searched, dto, headers, lang } = args;
    const callerNeeds = dto.needs ?? [];
    const weakUnder = this.weakLimitsOf(decided, searched, lang);
    const pins = crisisPinsFor(
      decided.decision,
      decided.rulesRequest,
      CRISIS_POOL,
    );
    const pinsWhenEmpty = crisisPinsForEmptyList(decided.decision, CRISIS_POOL);
    const hasPlace = (dto.region?.length ?? 0) > 0 || dto.coords !== undefined;
    const inState = (crisisPins: CrisisPins) =>
      hasPlace ? crisisPins : this.withTenantState(crisisPins, headers);
    return {
      ...eligibilityOf(decided.eligibility),
      ...(pins && { crisisPins: await inState(pins) }),
      ...(pinsWhenEmpty && {
        crisisPinsWhenEmpty: await inState(pinsWhenEmpty),
      }),
      ...(callerNeeds.length > 0
        ? {
            fusion: fusionOf({
              picked: callerNeeds.some((code) => code !== NX),
              weakUnder,
            }),
          }
        : { emptyUnder: weakUnder }),
    };
  }

  /** Question rule v1: the words the keyword list may name an org by. The list and the pins use the same. */
  private orgWordsOf(text: string, headers: HeadersDto): string[] {
    return nameWords(contentWords(text, headers['accept-language'] || 'en'));
  }

  /** The words a name is read from: of the ranked text, and of the whole text when the ranked text lacks the typed place. */
  private nameReadingsOf(
    ranked: string,
    whole: string,
    headers: HeadersDto,
  ): Pick<HybridCall, 'nameWords' | 'nameWordsWithPlace'> {
    const words = this.orgWordsOf(ranked, headers);
    if (words.length === 0) return {};
    return {
      nameWords: words,
      ...(ranked !== whole && {
        nameWordsWithPlace: this.orgWordsOf(whole, headers),
      }),
    };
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
            needScores: def.scores,
            selectedNeeds: def.picks,
            memberNeeds: def.memberNeeds,
            memberStrong: true,
            countCodes: undefined,
            countUrgent: undefined,
            withPins: false,
            ...(saved.has(def.key)
              ? { decided: saved.get(def.key) }
              : batch && {
                  batch: { batch, party: newTabs.indexOf(def) + 1 },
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
          { ...hybridCall, batch: { batch, party: MAIN_PARTY } },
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

  /**
   * Map pins for a v2 search: the same membership as `search` (child taxonomy
   * codes, region, and for a text query the same kept set), one lat and lng
   * pair, as the pins in the answer. A text query classifies, so the need list matches `search`; an
   * empty query makes no classify call. The region is resolved by
   * `SearchService.searchPins`, the same `resolveArea` as `search`.
   */
  async pins(args: {
    headers: HeadersDto;
    query: V2SearchQueryDto;
  }): Promise<V2SearchPinsResponseDto> {
    const { result, degraded } = await runTrackingDegraded(() =>
      this.runPins(args),
    );
    const pins = toV2PinsResponse(result);
    return degraded ? markNotStorable(pins) : pins;
  }

  private async runPins({
    headers,
    query: dto,
  }: {
    headers: HeadersDto;
    query: V2SearchQueryDto;
  }): Promise<SearchPinsResponseDto> {
    // Read for an empty query too: the ranking below uses the same settings.
    const searchConfig = await this.tenantConfig.getSearchConfig(
      headers['x-tenant-id'],
    );
    const savedList = await this.savedListOf({ headers, dto, searchConfig });
    const townRun = this.townRunOf(savedList, dto, headers, () =>
      this.townSignals(dto, headers),
    );
    const townPending = townRun.outcome;
    const text = dto.query;
    let needScores: NeedScore[] | undefined;
    let urgencyBoost: HybridCall['urgencyBoost'];
    let decided: Awaited<ReturnType<typeof this.classifyAndDecide>> | undefined;
    let searched = text;
    if (text.trim().length > 0) {
      ({ decided, searched } = await this.classifyCorrected(
        { headers, dto, text, searchConfig, typedTown: townRun },
        this.spellingFor(dto, headers),
      ));
      needScores = decided.needScores;
      // The same urgency as the list, so the pins come from the same kept set.
      urgencyBoost = urgencyBoostOf(decided.decision, decided.signals);
    }
    const townOutcome = await townPending;
    const lang = headers['accept-language'] || 'en';
    const band = decided?.decision.emergency_band;
    const resolution = decided
      ? safeForEmergency(townOutcome, band, decided.rulesRequest)
      : townOutcome;
    const placeOnly = !savedList && isPlaceOnly(text, resolution, band, lang);
    if (placeOnly) {
      needScores = undefined;
      urgencyBoost = undefined;
    }
    const ranked = placeOnly ? '' : rankingText(searched, resolution, lang);
    const needFilter = needFilterOf(dto, needScores);
    const placed = withTown(
      this.withCutoffDefault(dto, searchConfig),
      resolution,
    );
    const list = ranked.trim() ? resultListOf(placed) : undefined;
    const listRanking =
      list && decided
        ? await this.listRankingOf({
            decided,
            searched,
            dto: placed,
            headers,
            lang,
          })
        : undefined;
    /* eslint-disable @typescript-eslint/no-unused-vars */
    const {
      needs,
      not_needed,
      unanswered,
      crisis,
      urgency,
      clarify,
      town,
      group_by,
      followers_per_service,
      autocorrect,
      include_pins,
      tabs,
      need_tab,
      ...v1Fields
    } = placed;
    /* eslint-enable @typescript-eslint/no-unused-vars */
    return this.areaOf(placed, searchConfig, { outlines: false })
      .then(({ area }) =>
        this.hybridSearch.searchPins({
          headers,
          query: {
            ...v1Fields,
            // The same text form as the list, so the pins keep the same set.
            ...(text.trim().length > 0 && { query: modelText(ranked) }),
            query_type: 'hybrid',
            ...oneCutoffOf(placed),
            ...(!ranked.trim() && { query: '', relevance_cutoff: 'off' }),
          } as SearchResourcesQueryDto,
          ...(area && { area }),
          groupBy: dto.group_by,
          ...(needScores && { needScores }),
          ...needFilter,
          ...(urgencyBoost && { urgencyBoost }),
          ...this.nameReadingsOf(ranked, searched, headers),
          ...(list && { list }),
          ...listRanking,
        }),
      )
      .then((pins) =>
        isMarkedNotStorable(searchConfig) ? markNotStorable(pins) : pins,
      )
      .catch((error: unknown) => throwCallerError(error, headers));
  }

  private areaOf(
    query: Parameters<typeof resolveArea>[0],
    searchConfig: SearchConfigCache,
    { outlines }: { outlines: boolean },
  ) {
    return resolveArea(
      query,
      this.regionService,
      this.regionReach,
      async () => searchConfig,
      { unlocated: DEFAULT_UNLOCATED, outlines },
    );
  }

  /** The list that `search` saved for the same request. */
  private async savedListOf({
    headers,
    dto,
    searchConfig,
  }: {
    headers: HeadersDto;
    dto: V2SearchQueryDto;
    searchConfig: SearchConfigCache;
  }): Promise<SavedList | undefined> {
    const query = this.withCutoffDefault(dto, searchConfig);
    if (!isTextList(query)) return undefined;
    const request = cacheRequestOf(
      { headers, query },
      tenantCutoffWindow(searchConfig),
    );
    return new RequestLists(this.answerCache, request).read(ALL_RESULTS_TAB);
  }

  private spellingFor(
    dto: V2SearchQueryDto,
    headers: HeadersDto,
    early?: Parameters<HybridSearchService['spellingOf']>[2],
  ): Promise<Record<string, string>> {
    if (dto.autocorrect === 'off' || dto.query.trim().length === 0) {
      return Promise.resolve({});
    }
    return this.hybridSearch.spellingOf(headers, modelText(dto.query), early);
  }

  /**
   * Classifies the typed text without its possible places. When the confirmed
   * places read the text another way ("home", "hurt" are no place), classifies
   * it that way. After `town=off` with no picked Region the person may mean the
   * words, so they can show danger. When the index spells a word another way,
   * classifies the corrected text too and searches that.
   */
  private async classifyCorrected(
    args: {
      headers: HeadersDto;
      dto: V2SearchQueryDto;
      text: string;
      searchConfig: SearchConfigCache;
      typedTown: TownRun;
    },
    spelling: Promise<Record<string, string>>,
  ) {
    const { typedTown, ...request } = args;
    const quick = await typedTown.quick;
    const lang = args.headers['accept-language'] || 'en';
    const { dto } = args;
    const placeRefused = dto.town === 'off' && !dto.region?.length;
    const readOf = (text: string, places: readonly PlaceName[]) => ({
      modelInput: modelInputText(text, places, lang),
      placeAlone: !placeRefused && isPlaceAlone(text, places, lang),
    });
    const decide = (
      text: string,
      places: readonly PlaceName[],
      typedEmergency?: EmergencySignal | null,
    ) =>
      this.classifyAndDecide({
        ...request,
        text,
        ...readOf(text, places),
        typedEmergency,
      });
    const [first, corrections, places] = await Promise.all([
      decide(args.text, quick),
      spelling,
      typedTown.places,
    ]);
    const guessed = readOf(args.text, quick);
    const confirmed = readOf(args.text, places);
    const typed =
      guessed.modelInput === confirmed.modelInput &&
      guessed.placeAlone === confirmed.placeAlone
        ? first
        : await decide(args.text, places);
    const searched = applyCorrections(args.text, corrections);
    if (searched === args.text) return { decided: typed, searched };
    const corrected = await decide(searched, places, typed.signals.emergency);
    const usable = classifyOutcomeOf(corrected.signals) === 'ok';
    return { decided: usable ? corrected : typed, searched };
  }

  /**
   * Classify the text, then run the rules to decide the need boosts. Shared by
   * `run` and `pins`, so the pins need list equals the search page need list.
   * Classify never throws; a failure comes back as error signals.
   */
  private async classifyAndDecide({
    headers,
    dto,
    text,
    modelInput = text,
    placeAlone = false,
    searchConfig,
    typedEmergency = null,
  }: {
    headers: HeadersDto;
    dto: V2SearchQueryDto;
    text: string;
    modelInput?: string;
    placeAlone?: boolean;
    searchConfig: SearchConfigCache;
    typedEmergency?: EmergencySignal | null;
  }) {
    const hasText = text.trim().length > 0;
    const marks = marksOf(dto);
    const callerNeeds = marks.needs;
    // Classify is always on for the request (Lucas 2026-11-18): only the tenant
    // setting can turn the need guess off. Full v2 features only for en and es
    // (Lucas 2026-11-20): any other locale runs with AI classification off (no
    // need or urgency guesses, no need questions) and shows the danger question
    // only on a keyword-floor hit. The list and the map pins both come through
    // here, so they follow the same rule.
    const lang = headers['accept-language'] || 'en';
    const limitedLocale = !isFullV2Locale(lang);
    const aiClassification: AiClassificationSetting = limitedLocale
      ? 'off'
      : tenantAiClassification(searchConfig);
    const classified = hasText
      ? await withSpan('v2.classify', async (classifySpan) => {
          const result = await this.classifier.classify(
            cutWholeCharacters(modelText(modelInput), CLASSIFY_MAX_TEXT_LENGTH),
            headers['x-tenant-id'],
            aiClassification,
          );
          // Classify never throws; error signals mark a failed call.
          classifySpan.setAttribute(
            'v2.classify.failed',
            result.signals.emergency?.status === 'error',
          );
          return result;
        })
      : null;
    const eligibility: EligibilitySignal = !classified
      ? { status: 'unknown', cause: 'no_text' }
      : aiClassification === 'off'
        ? { status: 'unknown', cause: 'ai_off' }
        : classified.eligibility;
    const read = classified?.signals ?? NO_TEXT_SIGNALS;
    const classifiedSignals = placeAlone
      ? { ...read, emergency: withoutPlaceGuess(read.emergency) }
      : read;
    if (classifyOutcomeOf(classifiedSignals) !== 'ok') noteDegraded();
    const signals = limitedLocale
      ? floorOnlyEmergency(classifiedSignals)
      : {
          ...classifiedSignals,
          emergency: moreUrgent(typedEmergency, classifiedSignals.emergency),
        };
    const scores = classified?.scores ?? {};

    const rulesRequest: RulesRequest = {
      has_text: hasText,
      has_content_word: hasContentWord(modelInput, lang),
      needs: callerNeeds,
      passed_needs: marks.notNeeded,
      taxonomy_picked: (dto.taxonomy?.length ?? 0) > 0,
      skipped_needs: marks.unanswered,
      urgency: marks.urgency,
      crisis_declined: marks.crisis === 'no',
      crisis_skipped: marks.crisis === 'unanswered',
      clarify: dto.clarify === 'never' ? 'never' : 'auto',
      query: hasText ? modelText(text) : undefined,
      content_words: contentWords(text, lang),
    };
    // One context for every rules call of the request (decide, weak match).
    const tenantContext: rules.TenantContext = {
      ai_classification: aiClassification,
      hotlines: tenantHotlines(searchConfig),
      locale: lang,
    };
    const decision = withSpanSync('v2.rules.decide', () =>
      rules.decide(rulesRequest, signals, tenantContext),
    );

    const needScores: NeedScore[] = [];
    const picks = withParents(callerNeeds);
    const boostCodes = [
      ...decision.boost_needs,
      ...picks.filter((c) => !decision.boost_needs.includes(c)),
    ];
    for (const code of boostCodes) {
      const tier = isTier1(code) ? 'tier1' : isTier2(code) ? 'tier2' : null;
      if (!tier) continue;
      const picked = picks.includes(code);
      const score = picked ? 1 : scores[code];
      if (typeof score !== 'number') continue;
      needScores.push({ code, tier, score, ...(picked && { picked }) });
    }
    return {
      signals,
      rulesRequest,
      decision,
      needScores,
      modelVersion: classified?.modelVersion ?? null,
      aiClassification,
      tenantContext,
      eligibility,
    };
  }

  /** The Regions the request sent, for `location.selected`. Read per request: the cached answer is shared. */
  async selectedRegions(
    answer: V2SearchResponseDto,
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
      this.logger.warn(`Selected Region lookup failed: ${String(error)}`);
      return { regions, lookupFailed: true };
    }
  }

  /** One `v2.search` span over the whole pipeline; each step is a child. */
  search(args: {
    headers: HeadersDto;
    query: V2SearchQueryDto;
    body?: SearchResourcesBodyDto;
  }): Promise<V2SearchResponseDto> {
    return withSpan('v2.search', async (span) => {
      const searchConfig = await this.tenantConfig.getSearchConfig(
        args.headers['x-tenant-id'],
      );
      const query = this.withCutoffDefault(args.query, searchConfig);
      const result = await this.runCached({ ...args, query }, span, {
        cutoffWindow: tenantCutoffWindow(searchConfig),
        configFailed: isMarkedNotStorable(searchConfig),
      });
      return isMarkedNotStorable(searchConfig)
        ? markNotStorable(result)
        : result;
    });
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

  private async runCached(
    args: Parameters<V2SearchService['search']>[0],
    span: Span,
    {
      cutoffWindow,
      configFailed,
    }: { cutoffWindow: boolean; configFailed: boolean },
  ): Promise<V2SearchResponseDto> {
    const request = cacheRequestOf(args, cutoffWindow);
    const key = answerCacheKey(request);
    const lists = new RequestLists(this.answerCache, request);
    const stored = await this.answerCache.read(key, args.query.query);
    span.setAttribute('v2.answer_cache_hit', stored !== undefined);
    if (stored) return stored;
    const savedList = isTextList(args.query)
      ? await lists.read(ALL_RESULTS_TAB)
      : undefined;
    span.setAttribute('v2.saved_list_hit', savedList !== undefined);
    const page = args.query.page ?? 1;
    const { result, degraded, listComplete } = await runTrackingDegraded(() => {
      if (configFailed) noteDegraded();
      return this.run(args, span, lists, savedList);
    }).catch((error: unknown) => throwPageError(error, page));
    span.setAttribute('v2.list_complete', listComplete);
    const asksEmergency = result.clarification.questions.some(
      (q) => q.type === 'emergency',
    );
    void lists.save({ complete: listComplete, asksEmergency });
    if (!listComplete) {
      return markNotStorable(incompleteAnswer(result, page, asksEmergency));
    }
    if (degraded || asksEmergency) return markNotStorable(result);
    if (!lists.usedSavedList() && !isMarkedNotStorable(result)) {
      void this.answerCache.write(key, result);
    }
    return result;
  }

  private async run(
    {
      headers,
      query: dto,
      body,
    }: {
      headers: HeadersDto;
      query: V2SearchQueryDto;
      body?: SearchResourcesBodyDto;
    },
    span: Span,
    lists: RequestLists,
    savedList: SavedList | undefined,
  ): Promise<V2SearchResponseDto> {
    // V2SearchQueryDto guarantees a string: an array or AND/OR object is a 400.
    const text = dto.query;
    const hasText = text.trim().length > 0;
    const lang = headers['accept-language'] || 'en';

    // Only caller-sent needs count as picks. N-X is not a pick. Needs never
    // filter (Lucas 2026-11-12).
    const callerNeeds = dto.needs ?? [];
    const selectedNeeds = withParents(callerNeeds.filter((c) => c !== 'N-X'));

    const retrievalOptionsFor = (
      query: V2SearchQueryDto,
      ranked = text,
      whole = ranked,
    ) => {
      /* eslint-disable @typescript-eslint/no-unused-vars */
      const {
        needs,
        not_needed,
        unanswered,
        crisis,
        urgency,
        clarify,
        town,
        group_by,
        followers_per_service,
        autocorrect,
        include_pins,
        tabs,
        need_tab,
        ...v1Fields
      } = query;
      /* eslint-enable @typescript-eslint/no-unused-vars */
      const list = ranked.trim() ? resultListOf(query) : undefined;
      return {
        headers,
        query: {
          ...v1Fields,
          // The keyword search and the embedding get the same text form as the
          // classifier: extra spaces and a trailing ? changed the top 10 of 15 of
          // 40 queries even after the models were normalized (ISS-2797, 2026-11-18).
          ...(hasText && { query: modelText(ranked) }),
          query_type: 'hybrid',
          ...oneCutoffOf(query),
          // A browse has nothing to trim, so it stays off.
          ...(!ranked.trim() && { query: '', relevance_cutoff: 'off' }),
        } as SearchResourcesQueryDto,
        ...(list && { list }),
        groupBy: group_by,
        ...(followers_per_service !== undefined && {
          followersPerService: followers_per_service,
        }),
        ...(include_pins === 'true' && { withPins: true }),
        ...(selectedNeeds.length > 0 && { selectedNeeds }),
        body,
        ...this.nameReadingsOf(ranked, whole, headers),
      };
    };
    // Everything in retrieval that does not read the classify result starts
    // now, in parallel with the tenant config read, classify and the typed
    // town lookup: the embedding, Redis reads, keyword and vector lists, stats
    // and taxonomy lookup. A failure surfaces inside searchHybrid, where the
    // catch below maps it. An area search resolves its Region after the tenant
    // config read, and the early stage builds its filters without it, so an
    // area search starts nothing early; a typed town that applies drops it.
    const requestOptions = retrievalOptionsFor(dto);
    const earlyStart =
      hasText && !dto.region && !savedList
        ? this.hybridSearch.startEarlyRetrieval(requestOptions)
        : undefined;
    const townRun = this.townRunOf(savedList, dto, headers, () =>
      earlyStart
        ? this.hybridSearch.earlyTownSignals(earlyStart)
        : this.townSignals(dto, headers),
    );
    const townPending = townRun.outcome;

    // `off`: one classify call still runs for the emergency check; the rules
    // engine drops its need and urgency guesses (question 14). getSearchConfig
    // never throws: a missing or unreadable value is an empty object (on).
    const searchConfig = await withSpan('v2.tenant_config', () =>
      this.tenantConfig.getSearchConfig(headers['x-tenant-id']),
    );
    const classifiedText = await this.classifyCorrected(
      { headers, dto, text, searchConfig, typedTown: townRun },
      this.spellingFor(dto, headers, earlyStart),
    );

    // An area search (`region`, PR #313): an unknown Region is a 400 before
    // the search runs. The tenant config read above gives the defaults.
    const townOutcome = await townPending;
    const band = classifiedText.decided.decision.emergency_band;
    const resolution = safeForEmergency(
      townOutcome,
      band,
      classifiedText.decided.rulesRequest,
    );
    const placeOnly = !savedList && isPlaceOnly(text, resolution, band, lang);
    const searched = placeOnly ? text : classifiedText.searched;
    const decided = placeOnly
      ? await this.classifyAndDecide({
          headers,
          dto,
          text: '',
          searchConfig,
        })
      : classifiedText.decided;
    const {
      signals,
      rulesRequest,
      decision,
      needScores,
      modelVersion,
      aiClassification,
      tenantContext,
      eligibility,
    } = decided;
    const corrected = searched !== text;

    const urgencyBoost = urgencyBoostOf(decision, signals);
    const crisisPins = crisisPinsFor(decision, rulesRequest, CRISIS_POOL);

    // clarify=never removes the counting cost (ADR 0039 decision 26).
    const countCodes = dto.clarify === 'never' ? [] : decision.count_codes;
    const countUrgent =
      dto.clarify !== 'never' && rules.wantsUrgencyCount(decision);

    const searchQuery = withTown(dto, resolution);
    const townApplied = resolution?.kind === 'apply';
    const restart = townApplied || corrected;
    const retrievalOptions = restart
      ? retrievalOptionsFor(
          searchQuery,
          placeOnly ? '' : rankingText(searched, resolution, lang),
          searched,
        )
      : requestOptions;
    const early = restart ? undefined : earlyStart;

    const orgWords = retrievalOptions.nameWords ?? [];

    const { area, resolved } = await this.areaOf(searchQuery, searchConfig, {
      outlines: envFlag(
        this.configService.get<string>('V2_REGION_DISTANCE'),
        true,
      ),
    });

    const inState = (pins: CrisisPins) =>
      !area && !searchQuery.coords ? this.withTenantState(pins, headers) : pins;
    const crisisPinsInState = crisisPins && (await inState(crisisPins));

    // The language picks the index. An unknown language has no index; that
    // was a 500 (break run 2026-11-14) and is a caller error.
    span.setAttributes({
      'v2.has_text': hasText,
      'v2.ai_classification': aiClassification,
      'v2.boost_needs': needScores.length,
      'v2.urgency_boost': urgencyBoost?.code ?? 'none',
      'v2.selected_needs': selectedNeeds.length,
      'v2.count_codes': countCodes.length,
      ...(resolution && { 'v2.typed_town': resolution.kind }),
    });

    span.setAttributes({
      'v2.eligibility.status': eligibility.status,
      'v2.eligibility.cause':
        eligibility.status === 'unknown' ? eligibility.cause : 'none',
      'v2.eligibility.code_count':
        eligibility.status === 'ok' ? eligibility.codes.length : 0,
    });

    this.metrics.recordEligibilitySignal(
      eligibility.status === 'ok'
        ? 'ok'
        : ELIGIBILITY_FAILED_CAUSES.has(eligibility.cause)
          ? 'error'
          : 'skipped',
    );

    const weakUnder = this.weakLimitsOf(decided, searched, lang);

    const hybridCall: HybridCall = {
      ...retrievalOptions,
      ...(early && { early }),
      // The area carries `distance`; ranking stays the same at every radius.
      ...(area && {
        area,
        query: { ...retrievalOptions.query, distance: 0 },
      }),
      needScores,
      ...(crisisPinsInState && { crisisPins: crisisPinsInState }),
      ...(urgencyBoost && { urgencyBoost }),
      ...(countCodes.length > 0 && { countCodes }),
      ...(countUrgent && { countUrgent }),
      ...eligibilityOf(eligibility),
      nullCountsWithoutNeedTags: true,
      fusion: fusionOf({
        picked: selectedNeeds.length > 0,
        weakUnder: callerNeeds.length > 0 ? weakUnder : undefined,
      }),
    };
    // The weak-match count call starts from this call minus the text-only
    // parts and every boost (ISS-2867).
    const {
      early: _early,
      urgencyBoost: _urgencyBoost,
      crisisPins: _crisisPins,
      nameWords: _nameWords,
      nameWordsWithPlace: _nameWordsWithPlace,
      eligibility: _eligibility,
      fusion: _fusion,
      ...withoutEarly
    } = hybridCall;
    void _early;
    void _urgencyBoost;
    void _crisisPins;
    void _nameWords;
    void _nameWordsWithPlace;
    void _eligibility;
    void _fusion;
    const tabsWanted =
      (dto.tabs === 'need' || dto.need_tab !== undefined) &&
      selectedNeeds.length > 0;
    const tabDefs = tabsWanted
      ? needTabDefs(selectedNeeds, callerNeeds, needScores).filter(
          (def) => dto.need_tab === undefined || def.key === dto.need_tab,
        )
      : [];
    const savedMain = crisisPins ? undefined : savedList;
    const savedTabs = await savedTabsOf(lists, crisisPins ? [] : tabDefs);
    const newTabs = newTabsOf(tabDefs, savedTabs);
    if (savedMain && newTabs.length === 0) listAlreadyDecided();
    const batch =
      newTabs.length > 0 && !savedMain
        ? this.hybridSearch.createTabBatch(newTabs.length + 1)
        : undefined;
    const firstPending = withSpan('v2.retrieval', () =>
      this.runSearch(
        {
          ...hybridCall,
          ...(batch && { batch: { batch, party: MAIN_PARTY } }),
          ...(savedMain && { decided: savedMain.list }),
        },
        headers,
      ),
    );
    const readTabs = async () => {
      const call = { hybridCall, headers, defs: tabDefs, saved: savedTabs };
      const { result, listComplete } = await runReportingLoss(() =>
        savedMain && newTabs.length > 0
          ? this.runTabsOfSavedMain(call)
          : this.runNeedTabs({ ...call, batch }),
      );
      return { ...result, listComplete };
    };
    const tabRunPending = tabsWanted
      ? withSpan('v2.retrieval.need_tabs', () =>
          dto.need_tab === undefined
            ? readBesideList('need_tabs', readTabs)
            : readTabs(),
        )
      : undefined;
    tabRunPending?.catch(() => undefined);
    const first = await firstPending;
    const {
      judges,
      needCounts: firstCounts,
      urgentCount: firstUrgent,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      totalCounted: _tc1,
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      serviceTotal: _st1,
      needCountsFailed,
      nameClaim,
      crisisPinned,
      crisisMore,
      crisisPinsFailed,
      groupedBy: firstGroupedBy,
      pins,
      pinsFailed,
      decided: firstDecided,
      ...firstResponse
    } = first;

    // Weak match (ISS-2796, Lucas 2026-11-18): the text found nothing the
    // judges trust. Not weak when the search returned no judges.
    span.setAttribute('v2.crisis_pins', crisisPinned?.length ?? 0);
    const weak = savedMain
      ? savedMain.weak
      : rules.isUnder(judges, weakUnder) &&
        !(crisisPinned?.length && callerNeeds.length === 0);

    // The fields below are what the response builder reads; each branch sets them.
    let response: Omit<
      HybridSearchResult,
      'needCounts' | 'judges' | 'totalCounted' | 'serviceTotal'
    > = firstResponse;
    let clarifyDecision = decision;
    let partial = isPartial(first);
    let shownPins = weak && callerNeeds.length === 0 ? pins && [] : pins;
    let countsFailed = needCountsFailed === true;
    let groupedBy = firstGroupedBy;
    let counts: rules.SearchCounts = {
      total: countedTotal(first),
      // by_code null means "not counted" (clarify=never, no codes asked, or
      // the count failed): every option is kept. An object means "counted";
      // the search fills 0 for each requested code the aggregation omits.
      by_code: firstCounts ?? null,
      urgent: firstUrgent ?? null,
    };

    if (weak && callerNeeds.length === 0) {
      // No pick yet: no results, and a no_match question. The counts come
      // from a text-free call over the question's need codes.
      clarifyDecision = rules.weakMatchDecision(
        decision,
        rulesRequest,
        tenantContext,
      );
      const pinsWhenEmpty = crisisPinsForEmptyList(decision, CRISIS_POOL);
      const crisisOnly = pinsWhenEmpty
        ? this.runCrisisOnly(
            {
              ...withoutEarly,
              ...eligibilityOf(eligibility),
              crisisPins: await inState(pinsWhenEmpty),
            },
            headers,
          )
        : undefined;
      response = emptyResults(firstResponse);
      groupedBy = undefined;
      counts = { total: 0, by_code: null };
      if (clarifyDecision.count_codes.length > 0) {
        const second = await withSpan('v2.retrieval.weak_counts', () =>
          readBesideList('need_counts', () =>
            this.runSearch(
              {
                ...withoutEarly,
                query: {
                  ...hybridCall.query,
                  query: '',
                  relevance_cutoff: 'off',
                  limit: 1,
                  page: 1,
                } as SearchResourcesQueryDto,
                needScores: [],
                selectedNeeds: undefined,
                withPins: false,
                countCodes: clarifyDecision.count_codes,
              },
              headers,
            ),
          ),
        );
        countsFailed ||= second.needCountsFailed === true || isPartial(second);
        counts = {
          total: countedTotal(second),
          by_code: second.needCounts ?? null,
        };
      }
      const crisisList = await crisisOnly;
      if (crisisList) {
        response = { ...response, search: crisisList.search };
        groupedBy = crisisList.groupedBy;
        shownPins = pins && crisisList.pins;
        partial ||= isPartial(crisisList);
      }
    }

    const tabRun = tabRunPending ? await tabRunPending : undefined;
    if (dto.need_tab !== undefined && tabRun?.failed) noteDegraded();
    if (!crisisPins) {
      const town = resolution?.kind === 'apply' ? resolution : undefined;
      const keep = (tab: string, list: DecidedList) =>
        lists.keep(tab, { list, weak, town });
      if (firstDecided) keep(ALL_RESULTS_TAB, firstDecided);
      if (tabRun && !tabRun.failed && tabRun.listComplete) {
        for (const [tab, list] of tabRun.decided) keep(tab, list);
      }
    }
    const tabReply =
      tabRun &&
      needTabsReply(
        response.search.hits.hits as V2SearchHitDto[],
        tabRun.tabs,
        dto.need_tab === undefined || dto.need_tab === ALL_RESULTS_TAB
          ? { count: counts.total, facets: response.facets }
          : undefined,
        hasUnansweredArea(decision.needs, [
          ...selectedNeeds,
          ...(rulesRequest.passed_needs ?? []),
        ]),
      );

    // Question rule v1: what the returned hits say about the query. Only the
    // first relevance page is the top of the kept set; on any other page or
    // sort the words held say nothing (only a name counts). A limited locale
    // gets no need question, so no notice either.
    const topPage =
      (dto.page ?? 1) === 1 &&
      (dto.sort ?? 'relevance') === 'relevance' &&
      isFullV2Locale(lang);
    let match: Match | undefined;
    // Read for every answer, also a pick after a weak match: the failed list
    // decided that it was weak.
    const nameFailed = orgWords.length > 0 && nameClaim?.status !== 'ok';
    // No text (browse): no match; finalize reads it as `spread`.
    // A pick after a weak match: the picks lead, so the page says nothing about the text.
    const weakPick = weak && callerNeeds.length > 0;
    if (hasText && !placeOnly && !weakPick) {
      match = matchOf({
        words: rulesRequest.content_words ?? [],
        texts: topPage ? topTexts(response) : [],
        named: (nameClaim?.org_ids.length ?? 0) > 0,
      });
      span.setAttributes({
        'v2.match': match,
        'v2.match.name':
          orgWords.length === 0
            ? 'skipped'
            : nameFailed
              ? 'failed'
              : nameClaim!.veto
                ? `veto_${nameClaim!.veto}`
                : nameClaim!.org_ids.length > 0
                  ? 'named'
                  : 'none',
      });
    }
    const finalizeInput: FinalizeInput = {
      counts,
      ...(match && { match }),
      // The pick has its own results: not the no-results rule.
      weak: weak && !weakPick,
    };
    span.setAttribute(
      'v2.grid_rule',
      rules.gridRule(clarifyDecision, finalizeInput),
    );
    // English passes through unchanged; es vi ru ko am zh-hans get a string table.
    const localized = withSpanSync('v2.rules.finalize', () =>
      localizeClarification(
        rules.finalize(clarifyDecision, finalizeInput),
        lang,
      ),
    );
    // Question contract v2 (on): the engine's own measures stay in the trace,
    // not in the response.
    span.setAttribute(
      'v2.questions',
      localized.questions
        .map((q) =>
          [q.id, q.importance, q.reason, q.value, q.uncertainty].join('|'),
        )
        .join(','),
    );
    const clarification = toContractClarification(localized);

    const requestUrgency = {
      value: decision.urgency.value,
      source: decision.urgency.source,
      state: decision.urgency.state,
    };
    const namedOrg =
      dto.organization_name || placeOnly
        ? undefined
        : namedOrganization(searched, nameClaim);
    const result: V2SearchResponseDto = {
      ...response,
      grouped_by: groupedBy ?? 'location',
      ...(shownPins && { pins: shownPins }),
      ...(tabReply &&
        tabReply.need_tabs.length > 0 && {
          need_tabs: tabReply.need_tabs,
          search: {
            ...response.search,
            hits: { ...response.search.hits, hits: tabReply.hits },
          },
        }),
      ...(tabRun?.failed && { need_tabs_failed: true as const }),
      weak_match: weak,
      ...(namedOrg && { named_organization: namedOrg }),
      ...(partial && { partial: true as const }),
      ...(aiClassification === 'off' && {
        optional_questions_off: true as const,
      }),
      ...(crisisMore &&
        !(weak && callerNeeds.length === 0) &&
        (dto.page ?? 1) === 1 && {
          crisis_more: crisisMore as V2SearchResponseDto['crisis_more'],
        }),
      ...(resolved && { resolved_location: resolved }),
      ...locationFields(dto, resolution),
      ...(corrected && { corrected_query: searched }),
      intent: {
        query: hasText ? text : null,
        ...(dto.taxonomy &&
          dto.taxonomy.length > 0 && {
            taxonomy: dto.taxonomy.map((value) => ({
              value,
              source: 'caller' as const,
            })),
          }),
        needs: decision.needs.map((n) => ({
          value: n.code,
          source: n.source,
          state: n.state,
          ...(n.confidence !== undefined && { confidence: n.confidence }),
          ...needDescription(n.code, { locale: tenantContext.locale }),
          urgency: { ...requestUrgency },
        })),
        urgency: requestUrgency,
      },
      // No top-level emergency block (ADR 0039 Decision 54): the emergency
      // lives only in the emergency question inside `clarification`.
      clarification,
      model_version: modelVersion,
      rules_version: decision.rules_version,
    };
    // A shared cache may store only band none with no emergency question
    // (ADR 0039 Decision 28); the controller's TTL covers the rest.
    // Never cache a degraded result: a failed tenant config read (default
    // settings), a failed name match, or a page or count read that
    // Elasticsearch cut short (the match and the options come from it).
    if (partial) noteDegraded();
    const degraded =
      isMarkedNotStorable(searchConfig) ||
      nameFailed ||
      partial ||
      countsFailed ||
      crisisPinsFailed === true ||
      pinsFailed === true ||
      tabRun?.failed === true ||
      resolution?.failed === true;
    return decision.cacheable && !degraded ? result : markNotStorable(result);
  }
}
