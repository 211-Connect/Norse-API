import { V2SearchQueryDto } from './dto/v2-search-query.dto';

type MarkInput = Pick<
  V2SearchQueryDto,
  'needs' | 'not_needed' | 'passed_needs' | 'unanswered' | 'urgency' | 'crisis'
>;

export type CrisisAnswer = 'no' | 'unanswered';

export interface NeedsMarks {
  needs: string[];
  notNeeded: string[];
  unanswered: string[];
  crisis: 'yes' | CrisisAnswer | undefined;
  urgency: V2SearchQueryDto['urgency'];
}

/** The answer state of a request: one place that reads the new keys and the old aliases (passed_needs, crisis=declined). */
export function marksOf(dto: MarkInput): NeedsMarks {
  const crisis = dto.crisis === 'declined' ? 'no' : dto.crisis;
  return {
    needs: dto.needs ?? [],
    notNeeded: [
      ...new Set([...(dto.not_needed ?? []), ...(dto.passed_needs ?? [])]),
    ],
    unanswered: dto.unanswered ?? [],
    crisis,
    urgency: crisis === 'yes' ? 'U-0' : dto.urgency,
  };
}
