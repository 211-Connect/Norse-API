import type { Span } from '@opentelemetry/api';
import { withSpanSync } from 'src/common/tracing/with-span';
import type { HybridSearchResult } from 'src/search/hybrid-search.service';
import { hitText } from 'src/search/internal/text-matching/hit-text';
import * as rules from '../rules';
import {
  toContractClarification,
  type ContractClarification,
} from '../rules/contract';
import { isFullV2Locale, localizeClarification } from '../rules/localize';
import { MATCH, matchOf, type Match } from '../rules/match';
import type { FinalizeInput } from '../rules/types';
import type { Found } from './answer-of';
import type { SearchPlan } from './search-plan';
import type { Shown } from './shown';
import type { Understanding } from './understanding/understanding.service';
import { languageOf, type V2Request } from './v2-request';

type NameClaim = HybridSearchResult['nameClaim'];

/** The texts of a result page's top hits. */
export function topTexts(response: {
  search?: { hits?: { hits?: unknown[] } };
}): string[] {
  return (response.search?.hits?.hits ?? [])
    .slice(0, MATCH.topN)
    .map((h) => hitText((h as { _source?: unknown })._source));
}

/** The words asked for a name, and the read of names did not answer. */
export const nameReadFailed = (
  { lifts }: SearchPlan,
  claim: NameClaim,
): boolean => lifts.nameWords !== undefined && claim?.status !== 'ok';

function nameTraceOf(plan: SearchPlan, claim: NameClaim): string {
  if (!plan.lifts.nameWords) return 'skipped';
  if (nameReadFailed(plan, claim)) return 'failed';
  if (claim!.veto) return `veto_${claim!.veto}`;
  return claim!.org_ids.length > 0 ? 'named' : 'none';
}

/** Only the first page by relevance is the top of the list. A limited locale gets no need question, so it needs no texts. */
const isTopPage = (request: V2Request): boolean =>
  (request.dto.page ?? 1) === 1 &&
  (request.dto.sort ?? 'relevance') === 'relevance' &&
  isFullV2Locale(languageOf(request));

/** What the hits say about the words of the text. Picks that lead a weak text say nothing about it. */
function wordMatchOf(
  request: V2Request,
  { rulesRequest }: Understanding,
  { page, weak, noMatch }: Shown,
  claim: NameClaim,
): Match | undefined {
  if (!rulesRequest.has_text || (weak && !noMatch)) return undefined;
  return matchOf({
    words: rulesRequest.content_words ?? [],
    texts: isTopPage(request) ? topTexts(page) : [],
    named: (claim?.org_ids.length ?? 0) > 0,
  });
}

/** Chooses the questions from what the text means and what the search found. */
export function questionsFor(
  { request, understood, plan, shown, main }: Found,
  span: Span,
): ContractClarification {
  const match = wordMatchOf(request, understood, shown, main.nameClaim);
  const found: FinalizeInput = {
    counts: shown.counts,
    ...(match && { match }),
    weak: shown.noMatch,
  };
  // English passes through unchanged; es vi ru ko am zh-hans get a string table.
  const localized = withSpanSync('v2.rules.finalize', () =>
    localizeClarification(
      rules.finalize(shown.decision, found),
      languageOf(request),
    ),
  );
  // Question contract v2 (on): the engine's own measures stay in the trace,
  // not in the response.
  if (match) {
    span.setAttributes({
      'v2.match': match,
      'v2.match.name': nameTraceOf(plan, main.nameClaim),
    });
  }
  span.setAttribute('v2.grid_rule', rules.gridRule(shown.decision, found));
  span.setAttribute(
    'v2.questions',
    localized.questions
      .map((q) =>
        [q.id, q.importance, q.reason, q.value, q.uncertainty].join('|'),
      )
      .join(','),
  );
  return toContractClarification(localized);
}
