import type { RankTrace } from '../../../search/internal/ranking/rank-trace';
import { V2InternalAnswerDto } from '../dto/v2-search-response.dto';
import { V2DebugDto } from './answer.dto';

const placeDebug = ({
  resolved_location,
  location_used,
  location_note,
}: V2InternalAnswerDto) => ({
  ...(resolved_location && {
    distance: resolved_location.distance,
    radius_match: resolved_location.radius_match,
    unlocated: resolved_location.unlocated,
  }),
  matched_text: [
    ...(location_used?.source === 'query'
      ? [location_used.matched_text ?? '']
      : []),
    ...(location_note?.options ?? []).map((o) => o.matched_text),
  ],
  ...(location_note && { offer_reason: location_note.reason }),
});

const rankOf = (
  rankTrace: RankTrace,
  hit: V2InternalAnswerDto['search']['hits']['hits'][number],
) =>
  (hit as { folded?: boolean }).folded
    ? { placed_by: 'folded' as const }
    : rankTrace.hit(hit._id ?? '');

/** Elasticsearch and place-matching internals. The answer carries them only when the request sends `debug=true`. */
export function toDebug(
  answer: V2InternalAnswerDto,
  relevanceCutoff: unknown,
  rankTrace?: RankTrace,
): V2DebugDto {
  const { took, timed_out, _shards, hits } = answer.search;
  return {
    took,
    timed_out,
    _shards: _shards as unknown as Record<string, unknown>,
    max_score: hits.max_score ?? null,
    ...(relevanceCutoff !== undefined && { relevance_cutoff: relevanceCutoff }),
    ...(rankTrace && { lists: rankTrace.lists() }),
    hits: hits.hits.map((h) => ({
      id: h._source?.id ?? h._id ?? '',
      index: h._index,
      score: h._score ?? null,
      sort: h.sort ?? null,
      ...(rankTrace && rankOf(rankTrace, h)),
    })),
    ...placeDebug(answer),
  };
}
