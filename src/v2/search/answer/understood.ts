import { V2SearchResponseDto } from '../dto/v2-search-response.dto';
import { V2UnderstoodDto } from './answer.dto';

export function toUnderstood(
  answer: Pick<V2SearchResponseDto, 'intent'>,
): V2UnderstoodDto {
  const { query, taxonomy, needs, urgency } = answer.intent;
  return {
    query,
    ...(taxonomy && { taxonomy }),
    needs: needs.map(({ value, urgency: _perNeed, ...rest }) => {
      void _perNeed;
      return { code: value, ...rest };
    }),
    urgency,
  };
}
