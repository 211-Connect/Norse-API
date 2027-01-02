import type { SearchResponse as EsSearchResponse } from '@elastic/elasticsearch/lib/api/types';
import type { SearchSource } from '../dto/search-response.dto';
import { SearchUtilsService } from '../search-utils.service';
import { stripEnrichment } from './enrichment-fields';

/** The number of matches, or null when Elasticsearch sent none that can be read. */
export const totalOf = (raw: unknown): number | null => {
  const total =
    typeof raw === 'number'
      ? raw
      : (raw as { value?: unknown } | null | undefined)?.value;
  return typeof total === 'number' && Number.isFinite(total) ? total : null;
};

export const runFactsOf = ({
  took,
  timed_out,
  _shards,
}: Pick<EsSearchResponse, 'took' | 'timed_out' | '_shards'>) => ({
  took,
  timed_out,
  _shards: {
    total: _shards.total,
    successful: _shards.successful,
    skipped: _shards.skipped ?? 0,
    failed: _shards.failed,
  },
});

/** The document as a caller may see it, its facets in one language. */
export const publicSourceOf = (
  source: SearchSource | undefined,
  lang: string,
): SearchSource =>
  stripEnrichment({
    ...source,
    facets: SearchUtilsService.normalizeDocFacets(source, lang),
  });
