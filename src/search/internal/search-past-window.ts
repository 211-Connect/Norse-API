import {
  SearchRequest,
  SearchResponse,
  SortResults,
} from '@elastic/elasticsearch/lib/api/types';
import { ES_MAX_RESULT_WINDOW } from 'src/common/dto/es-result-window.validator';

type Search<TResponse> = (request: SearchRequest) => Promise<TResponse>;

/**
 * Reads `from` + `size` rows of a request even past Elasticsearch's result
 * window: reads the sort values of the rows before `from` and continues after
 * the last one. The sort must end in a unique field.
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
    const { hits } = await search({
      index: request.index,
      preference: request.preference,
      query: request.query,
      sort: request.sort,
      size,
      _source: false,
      track_total_hits: false,
      ...(after && { search_after: after }),
    });
    if (hits.hits.length < size) {
      return search({ ...request, from: 0, size: 0 });
    }
    after = hits.hits[hits.hits.length - 1].sort;
    skipped += size;
  }

  return search({ ...request, from: 0, search_after: after });
};
