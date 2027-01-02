import { Injectable, Logger } from '@nestjs/common';
import type { HeadersDto } from 'src/common/dto/headers.dto';
import {
  noteDegraded,
  readBesideList,
} from 'src/common/degraded/degraded-scope';
import { withSpan, withSpanSync } from 'src/common/tracing/with-span';
import {
  EarlyRetrieval,
  EarlyTownSignals,
  HybridSearchService,
  NeedScore,
} from 'src/search/hybrid-search.service';
import {
  applyCorrections,
  contentWords,
} from 'src/search/internal/text-matching/word-rarity';
import { TaxonomyService } from 'src/taxonomy/taxonomy.service';
import * as rules from '../../rules';
import { floorOnlyEmergency, isFullV2Locale } from '../../rules/localize';
import { isTier1, isTier2, withParents } from '../../rules/sune';
import type {
  AiClassificationSetting,
  Decision,
  EmergencySignal,
  RulesRequest,
  RulesSignals,
} from '../../rules/types';
import { classifyOutcomeOf } from '../classify-outcome';
import type { EligibilitySignal } from '../eligibility-signal';
import { modelText } from '../model-text';
import { marksOf } from '../needs-marks';
import { SearchClassificationClient } from '../search-classification.client';
import { tenantAiClassification, tenantHotlines } from '../tenant-settings';
import type { PlaceName } from '../typed-town/detect';
import { TownRun, TypedTownService } from '../typed-town/typed-town.service';
import { languageOf, type V2Request } from '../v2-request';
import { moreUrgent, safeForEmergency, withoutPlaceGuess } from './danger';
import {
  addressWordsOnly,
  CLASSIFY_MAX_TEXT_LENGTH,
  cutWholeCharacters,
  hasContentWord,
  isPlaceAlone,
  isPlaceOnly,
  modelInputText,
  rankingText,
  replacedByPickedPlace,
  townRunOfSavedList,
  type TownOutcome,
} from './typed-text';

// Signals when there is no typed text: nothing to classify. `emergency: null`
// means the check did not run (same as the rules engine's own specs).
const NO_TEXT_SIGNALS: RulesSignals = {
  needs: { status: 'ok', scores: {} },
  emergency: null,
};

/** What the model and the rules say about one text. */
export type Decided = {
  signals: RulesSignals;
  rulesRequest: RulesRequest;
  decision: Decision;
  needScores: NeedScore[];
  modelVersion: string | null;
  aiClassification: AiClassificationSetting;
  tenantContext: rules.TenantContext;
  eligibility: EligibilitySignal;
};

/** What the person means. */
export type Understanding = Decided & {
  /** The typed text with its spelling corrected. */
  searched: string;
  /** The words that rank services: `searched` without the typed place, blank for a place alone. */
  ranked: string;
  town: TownOutcome;
  /** The text is a place and nothing else, so the search lists that area. */
  placeOnly: boolean;
};

type TextToRead = {
  text: string;
  modelInput?: string;
  placeAlone?: boolean;
  typedEmergency?: EmergencySignal | null;
};

@Injectable()
export class UnderstandingService {
  private readonly logger = new Logger(UnderstandingService.name);

  constructor(
    private readonly classifier: SearchClassificationClient,
    private readonly hybridSearch: HybridSearchService,
    private readonly typedTown: TypedTownService,
    private readonly taxonomy: TaxonomyService,
  ) {}

  /** Corrects and classifies the text, finds its town, and reads danger before the town may be used. */
  async understand(
    request: V2Request,
    started?: EarlyRetrieval,
  ): Promise<Understanding> {
    const { dto, savedList } = request;
    const lang = languageOf(request);
    const townRun = this.townRunOf(request, started);
    const { decided, searched } = await this.classifyCorrected(
      request,
      townRun,
      this.spellingOf(request, started),
    );
    const band = decided.decision.emergency_band;
    const town = safeForEmergency(
      await townRun.outcome,
      band,
      decided.rulesRequest,
    );
    if (!savedList && isPlaceOnly(dto.query, town, band, lang)) {
      return {
        ...(await this.classifyAndDecide(request, { text: '' })),
        searched: dto.query,
        ranked: '',
        town,
        placeOnly: true,
      };
    }
    return {
      ...decided,
      searched,
      ranked: rankingText(searched, town, lang),
      town,
      placeOnly: false,
    };
  }

  /** The town a saved list was decided in, else the town the text names (`none` for `town=off` or no text; the words of a street stay known, so they never rank). */
  private townRunOf(request: V2Request, started?: EarlyRetrieval): TownRun {
    const { headers, dto, savedList } = request;
    if (savedList?.town) return townRunOfSavedList(savedList.town);
    const none = Promise.resolve<TownOutcome>({ kind: 'none' });
    if (dto.query.trim().length === 0) {
      const places = Promise.resolve([]);
      return { quick: places, places, outcome: none };
    }
    const run = this.typedTown.begin(
      dto.query,
      headers['x-tenant-id'],
      languageOf(request),
      this.townSignals(request, started),
      { region: dto.region, coords: dto.coords },
    );
    if (dto.town !== 'off') return run;
    const picked = Boolean(dto.region?.length || dto.coords);
    return {
      ...run,
      outcome: run.outcome.then(
        picked ? replacedByPickedPlace : addressWordsOnly,
      ),
    };
  }

  /** The word counts that tell a typed town from a common word. */
  private townSignals(
    { headers, dto }: V2Request,
    started?: EarlyRetrieval,
  ): Promise<EarlyTownSignals> {
    return started
      ? this.hybridSearch.earlyTownSignals(started)
      : this.hybridSearch.townWordSignals({
          headers,
          query: { query: modelText(dto.query) },
        });
  }

  private spellingOf(
    { headers, dto }: V2Request,
    started?: EarlyRetrieval,
  ): Promise<Record<string, string>> {
    if (dto.autocorrect === 'off' || dto.query.trim().length === 0) {
      return Promise.resolve({});
    }
    return this.hybridSearch.spellingOf(headers, modelText(dto.query), started);
  }

  /**
   * Classifies the typed text without its possible places. When the confirmed
   * places read the text another way ("home", "hurt" are no place), classifies
   * it that way. After `town=off` with no picked Region the person may mean the
   * words, so they can show danger. When the index spells a word another way,
   * classifies the corrected text too and searches that.
   */
  private async classifyCorrected(
    request: V2Request,
    typedTown: TownRun,
    spelling: Promise<Record<string, string>>,
  ): Promise<{ decided: Decided; searched: string }> {
    const quick = await typedTown.quick;
    const { dto } = request;
    const typedText = dto.query;
    const lang = languageOf(request);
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
      this.classifyAndDecide(request, {
        text,
        ...readOf(text, places),
        typedEmergency,
      });
    const [first, corrections, places] = await Promise.all([
      decide(typedText, quick),
      spelling,
      typedTown.places,
    ]);
    const guessed = readOf(typedText, quick);
    const confirmed = readOf(typedText, places);
    const typed =
      guessed.modelInput === confirmed.modelInput &&
      guessed.placeAlone === confirmed.placeAlone
        ? first
        : await decide(typedText, places);
    const searched = applyCorrections(typedText, corrections);
    if (searched === typedText) return { decided: typed, searched };
    const corrected = await decide(searched, places, typed.signals.emergency);
    const usable = classifyOutcomeOf(corrected.signals) === 'ok';
    return { decided: usable ? corrected : typed, searched };
  }

  /**
   * Classify the text, then run the rules to decide the need boosts.
   * Classify never throws; a failure comes back as error signals.
   */
  private async classifyAndDecide(
    request: V2Request,
    {
      text,
      modelInput = text,
      placeAlone = false,
      typedEmergency = null,
    }: TextToRead,
  ): Promise<Decided> {
    const { headers, dto, settings } = request;
    const hasText = text.trim().length > 0;
    const marks = marksOf(dto);
    // Classify is always on for the request (Lucas 2026-11-18): only the tenant
    // setting can turn the need guess off. Full v2 features only for en and es
    // (Lucas 2026-11-20): any other locale runs with AI classification off (no
    // need or urgency guesses, no need questions) and shows the danger question
    // only on a keyword-floor hit. The list and the map pins both come through
    // here, so they follow the same rule.
    const lang = languageOf(request);
    const limitedLocale = !isFullV2Locale(lang);
    const aiClassification: AiClassificationSetting = limitedLocale
      ? 'off'
      : tenantAiClassification(settings);
    const classified = hasText
      ? await this.classify(modelInput, headers, aiClassification)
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
    const checked = {
      ...classifiedSignals,
      emergency: hasText
        ? classifiedSignals.emergency
        : await this.topicEmergency(dto.taxonomy, headers, aiClassification),
    };
    const signals = limitedLocale
      ? floorOnlyEmergency(checked)
      : {
          ...checked,
          emergency: moreUrgent(typedEmergency, checked.emergency),
        };

    const rulesRequest: RulesRequest = {
      has_text: hasText,
      has_content_word: hasContentWord(modelInput, lang),
      needs: marks.needs,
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
      hotlines: tenantHotlines(settings),
      locale: lang,
    };
    const decision = withSpanSync('v2.rules.decide', () =>
      rules.decide(rulesRequest, signals, tenantContext),
    );
    return {
      signals,
      rulesRequest,
      decision,
      needScores: needScoresOf(
        decision.boost_needs,
        withParents(marks.needs),
        classified?.scores ?? {},
      ),
      modelVersion: classified?.modelVersion ?? null,
      aiClassification,
      tenantContext,
      eligibility,
    };
  }

  /** A picked topic has no typed text: its name gets the danger check. */
  private async topicEmergency(
    codes: string[] | undefined,
    headers: HeadersDto,
    aiClassification: AiClassificationSetting,
  ): Promise<EmergencySignal | null> {
    if (!codes?.length) return null;
    return readBesideList('questions', async () => {
      try {
        const names = await this.taxonomy.namesOfCodes(headers, codes);
        if (names.length === 0) return null;
        const {
          signals: { emergency },
        } = await this.classifier.classify(
          cutWholeCharacters(names.join(', '), CLASSIFY_MAX_TEXT_LENGTH),
          headers['x-tenant-id'],
          aiClassification,
        );
        if (emergency?.status === 'error') noteDegraded();
        return emergency && { ...emergency, floor_hit: false };
      } catch (error) {
        noteDegraded();
        this.logger.warn(`Topic name read failed: ${String(error)}`);
        return { status: 'error' };
      }
    });
  }

  private classify(
    modelInput: string,
    headers: HeadersDto,
    aiClassification: AiClassificationSetting,
  ) {
    return withSpan('v2.classify', async (span) => {
      const result = await this.classifier.classify(
        cutWholeCharacters(modelText(modelInput), CLASSIFY_MAX_TEXT_LENGTH),
        headers['x-tenant-id'],
        aiClassification,
      );
      // Classify never throws; error signals mark a failed call.
      span.setAttribute(
        'v2.classify.failed',
        result.signals.emergency?.status === 'error',
      );
      return result;
    });
  }
}

/** The needs that lift services: a pick counts in full, a guess with its score. */
function needScoresOf(
  guesses: readonly string[],
  picks: readonly string[],
  scores: Readonly<Record<string, number>>,
): NeedScore[] {
  return [...new Set([...guesses, ...picks])].flatMap((code) => {
    const tier = isTier1(code) ? 'tier1' : isTier2(code) ? 'tier2' : null;
    const picked = picks.includes(code);
    const score = picked ? 1 : scores[code];
    if (!tier || typeof score !== 'number') return [];
    return [{ code, tier, score, ...(picked && { picked }) }];
  });
}
