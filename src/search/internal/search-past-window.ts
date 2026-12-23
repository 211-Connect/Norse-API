import {
  SearchRequest,
  SearchResponse,
  SortResults,
} from '@elastic/elasticsearch/lib/api/types';
import { isPartialElasticsearchResult } from 'src/common/degraded/degraded-scope';
import { ES_MAX_RESULT_WINDOW } from 'src/common/dto/es-result-window.validator';

type Search<TResponse> = (request: SearchRequest) => Promise<TResponse>;

/**
 * Reads `from` + `size` rows of a request even past Elasticsearch's result
 * window: finds the sort value of the row before `from` and continues after it.
 * Elasticsearch takes no `from` with `search_after`, so only the first jump can
 * read a single row. The sort must end in a unique field.
 */
export const searchPastWindow = async <TResponse extends SearchResponse<any>>(
  search: Search<TResponse>,
  request: SearchRequest,
): Promise<TResponse> => {
  const from = request.from ?? 0;
  if (from + (request.size ?? 0) <= ES_MAX_RESULT_WINDOW) {
    return search(request);
  }

  let after: SortResults | undefined;
  for (let skipped = 0; skipped < from;) {
    const size = Math.min(from - skipped, ES_MAX_RESULT_WINDOW);
    const response = await search({
      index: request.index,
      preference: request.preference,
      query: request.query,
      sort: request.sort,
      ...(after ? { size, search_after: after } : { from: size - 1, size: 1 }),
      _source: false,
      track_total_hits: false,
      filter_path: 'hits.hits.sort,timed_out,_shards.failed',
    } as SearchRequest);
    if (isPartialElasticsearchResult(response)) {
      throw new Error('A partial read gives no place to continue from');
    }
    const hits = response.hits?.hits ?? [];
    if (hits.length < (after ? size : 1)) {
      return search({ ...request, from: 0, size: 0 });
    }
    after = hits[hits.length - 1].sort;
    skipped += size;
  }

  return search({ ...request, from: 0, search_after: after });
};
