import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import { URGENCY } from 'src/common/urgency-codes';

type MarkInput = Pick<
  V2SearchQueryDto,
  'needs' | 'not_needed' | 'unanswered' | 'urgency' | 'crisis'
>;

export type CrisisAnswer = 'no' | 'unanswered';

export interface NeedsMarks {
  needs: string[];
  notNeeded: string[];
  unanswered: string[];
  crisis: 'yes' | CrisisAnswer | undefined;
  urgency: V2SearchQueryDto['urgency'];
}

/** The answer state of a request: one place that reads it. */
export function marksOf(dto: MarkInput): NeedsMarks {
  const { crisis } = dto;
  return {
    needs: dto.needs ?? [],
    notNeeded: dto.not_needed ?? [],
    unanswered: dto.unanswered ?? [],
    crisis,
    urgency: crisis === 'yes' ? URGENCY.dangerNow : dto.urgency,
  };
}
