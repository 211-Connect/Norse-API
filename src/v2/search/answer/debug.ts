import { V2SearchResponseDto } from '../dto/v2-search-response.dto';
import { V2DebugDto } from './answer.dto';

/** Elasticsearch internals. The answer carries them only when the request sends `debug=true`. */
export function toDebug(
  answer: V2SearchResponseDto,
  relevanceCutoff: unknown,
): V2DebugDto {
  const { took, timed_out, _shards, hits } = answer.search;
  return {
    took,
    timed_out,
    _shards: _shards as unknown as Record<string, unknown>,
    max_score: hits.max_score ?? null,
    ...(relevanceCutoff !== undefined && { relevance_cutoff: relevanceCutoff }),
    hits: hits.hits.map((h) => ({
      id: h._source?.id ?? h._id ?? '',
      index: h._index,
      score: h._score ?? null,
      sort: h.sort ?? null,
    })),
  };
}
