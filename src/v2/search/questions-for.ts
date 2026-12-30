import { hitText } from 'src/search/internal/text-matching/hit-text';
import { MATCH } from '../rules/match';

/** The texts of a result page's top hits. */
export function topTexts(response: {
  search?: { hits?: { hits?: unknown[] } };
}): string[] {
  return (response.search?.hits?.hits ?? [])
    .slice(0, MATCH.topN)
    .map((h) => hitText((h as { _source?: unknown })._source));
}
