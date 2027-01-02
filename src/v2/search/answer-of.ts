import type { HybridSearchResult } from 'src/search/hybrid-search.service';
import { namedOrganization } from 'src/search/internal/name-match/name-match';
import type { ContractClarification } from '../rules/contract';
import { needDescription } from '../rules/need-text';
import type { V2SearchQueryDto } from './dto/v2-search-query.dto';
import type {
  V2LocationNoteDto,
  V2SearchHitDto,
  V2InternalAnswerDto,
} from './dto/v2-search-response.dto';
import {
  ALL_RESULTS_TAB,
  hasUnansweredArea,
  needTabsReply,
  pickedNeedsOf,
  type NeedTabRun,
} from './need-tabs';
import type { SearchPlan } from './search-plan';
import type { Shown } from './shown';
import type { TownMatch } from './typed-town/detect';
import { toV2Region } from './typed-town/to-v2-region';
import type { TownOutcome } from './understanding/typed-text';
import type { Understanding } from './understanding/understanding.service';
import type { V2Request } from './v2-request';

const locationNote = (
  reason: V2LocationNoteDto['reason'],
  options: readonly TownMatch[],
): V2LocationNoteDto => ({
  type: 'offer',
  reason,
  options: options.map((option) => ({
    ...option,
    region: toV2Region(option.region),
  })),
});

function locationFields(
  dto: V2SearchQueryDto,
  town: TownOutcome,
): Pick<V2InternalAnswerDto, 'location_used' | 'location_note'> {
  if (town.kind === 'apply') {
    const { region, matched_text, offers } = town;
    return {
      location_used: {
        source: 'query',
        region: toV2Region(region),
        matched_text,
      },
      ...(offers && { location_note: locationNote('weak_match', offers) }),
    };
  }
  const location_used: V2InternalAnswerDto['location_used'] = {
    source: dto.region?.length || dto.coords ? 'request' : 'none',
    ...(town.failed && { town_lookup_failed: true as const }),
  };
  return {
    location_used,
    ...(town.kind === 'offer' && {
      location_note: locationNote(town.reason, town.options),
    }),
  };
}

function intentOf(
  { dto }: V2Request,
  { decision, tenantContext }: Understanding,
): V2InternalAnswerDto['intent'] {
  const { value, source, state } = decision.urgency;
  const urgency = { value, source, state };
  return {
    query: dto.query.trim().length > 0 ? dto.query : null,
    ...(dto.taxonomy &&
      dto.taxonomy.length > 0 && {
        taxonomy: dto.taxonomy.map((code) => ({
          value: code,
          source: 'caller' as const,
        })),
      }),
    needs: decision.needs.map((n) => ({
      value: n.code,
      source: n.source,
      state: n.state,
      ...(n.confidence !== undefined && { confidence: n.confidence }),
      ...needDescription(n.code, { locale: tenantContext.locale }),
      urgency: { ...urgency },
    })),
    urgency,
  };
}

/** The need tabs, with the cards of every tab in one list of hits. */
function tabFields(
  { dto }: V2Request,
  { decision, rulesRequest }: Understanding,
  { page, counts }: Shown,
  tabs: NeedTabRun | undefined,
): Pick<V2InternalAnswerDto, 'need_tabs' | 'need_tabs_failed'> &
  Partial<Pick<V2InternalAnswerDto, 'search'>> {
  if (!tabs) return {};
  const { hits, need_tabs } = needTabsReply(
    page.search.hits.hits as V2SearchHitDto[],
    tabs.tabs,
    dto.need_tab === undefined || dto.need_tab === ALL_RESULTS_TAB
      ? { count: counts.total, facets: page.facets }
      : undefined,
    hasUnansweredArea(decision.needs, [
      ...pickedNeedsOf(dto),
      ...(rulesRequest.passed_needs ?? []),
    ]),
  );
  return {
    ...(need_tabs.length > 0 && {
      need_tabs,
      search: { ...page.search, hits: { ...page.search.hits, hits } },
    }),
    ...(tabs.failed && { need_tabs_failed: true as const }),
  };
}

/** All that one search found. */
export type Found = {
  request: V2Request;
  understood: Understanding;
  plan: SearchPlan;
  shown: Shown;
  /** The first read of the list, with what the answer does not show. */
  main: HybridSearchResult;
  tabs: NeedTabRun | undefined;
};

export function answerOf(
  { request, understood, plan, shown, main, tabs }: Found,
  clarification: ContractClarification,
): V2InternalAnswerDto {
  const { dto } = request;
  const { searched, placeOnly } = understood;
  const namedOrg =
    dto.organization_name || placeOnly
      ? undefined
      : namedOrganization(searched, main.nameClaim);
  return {
    ...shown.page,
    grouped_by: shown.groupedBy ?? 'location',
    ...(shown.pins && { pins: shown.pins }),
    ...tabFields(request, understood, shown, tabs),
    weak_match: shown.weak,
    ...(namedOrg && { named_organization: namedOrg }),
    ...(shown.partial && { partial: true as const }),
    ...(understood.aiClassification === 'off' && {
      optional_questions_off: true as const,
    }),
    ...(shown.crisisMore &&
      (dto.page ?? 1) === 1 && {
        crisis_more: shown.crisisMore as V2InternalAnswerDto['crisis_more'],
      }),
    ...(plan.resolved && { resolved_location: plan.resolved }),
    ...locationFields(dto, understood.town),
    ...(searched !== dto.query && { corrected_query: searched }),
    intent: intentOf(request, understood),
    // No top-level emergency block (ADR 0039 Decision 54): the emergency
    // lives only in the emergency question inside `clarification`.
    clarification,
    model_version: understood.modelVersion,
    rules_version: understood.decision.rules_version,
  };
}
