import type { NamedOrganization } from '../../../search/internal/name-match/name-match';
import { oldNameNotices, OldRequestName } from '../old-request-names';
import type { V2NoticeDto } from '../dto/v2-search-response.dto';
import { V2AnswerNoticeDto } from './answer.dto';

export const PARTIAL_RESULTS_TEXT =
  'Some results could not be read in time. The list or its counts may be incomplete. Try again.';

export const NOTICE_TEXT = {
  weak_match:
    'The text found no good match. Without `needs` there are no results, except crisis services beside an emergency question; with `needs` the results are ranked without the text.',
  no_nearby_results:
    'No service in the results is within 25 miles of the search point.',
  need_tabs_failed:
    'One or more need tabs could not be read and are left out. A missing tab does not mean it is empty.',
  town_lookup_failed:
    'The typed place could not be looked up. The search ran without it.',
  group_size_unknown:
    'The other locations of some services could not be read. A missing `group_size` never means one location.',
  organization_named:
    'The text names an organization. Send `organization_name` to list only its services.',
} as const;

type Hit = { group_key?: unknown; group_size?: unknown } & {
  folded?: unknown;
  crisis_pin?: unknown;
};

export type NoticeSource = {
  partial?: true;
  weak_match?: boolean;
  nearby?: 'some' | 'none';
  need_tabs_failed?: true;
  corrected_query?: string;
  named_organization?: NamedOrganization;
  grouped_by?: string;
  location_used?: { town_lookup_failed?: true };
  search?: { hits?: { hits?: unknown[] } };
  clarification?: { notice?: V2NoticeDto };
};

const hasUnknownGroupSize = (answer: NoticeSource): boolean =>
  answer.grouped_by === 'service' &&
  ((answer.search?.hits?.hits ?? []) as Hit[]).some(
    (hit) =>
      hit.group_key !== undefined &&
      !hit.folded &&
      !hit.crisis_pin &&
      hit.group_size === undefined,
  );

/** Things the caller should know about this answer, from its own state. Always sent, never behind `debug`. */
export function noticesOf(
  answer: NoticeSource,
  oldNames: OldRequestName[] = [],
): V2AnswerNoticeDto[] {
  const doubt = answer.clarification?.notice;
  const codes: [boolean, string, string][] = [
    [answer.partial === true, 'partial_results', PARTIAL_RESULTS_TEXT],
    [answer.weak_match === true, 'weak_match', NOTICE_TEXT.weak_match],
    [
      answer.nearby === 'none',
      'no_nearby_results',
      NOTICE_TEXT.no_nearby_results,
    ],
    [
      answer.need_tabs_failed === true,
      'need_tabs_failed',
      NOTICE_TEXT.need_tabs_failed,
    ],
    [
      answer.location_used?.town_lookup_failed === true,
      'town_lookup_failed',
      NOTICE_TEXT.town_lookup_failed,
    ],
    [
      !!answer.corrected_query,
      'corrected_query',
      `Showing results for ${answer.corrected_query}.`,
    ],
    [
      hasUnknownGroupSize(answer),
      'group_size_unknown',
      NOTICE_TEXT.group_size_unknown,
    ],
  ];
  return [
    ...codes
      .filter(([applies]) => applies)
      .map(([, code, text]) => ({ code, text })),
    ...(doubt ? [{ code: doubt.kind, text: doubt.text }] : []),
    ...(answer.named_organization
      ? [
          {
            code: 'organization_named',
            text: NOTICE_TEXT.organization_named,
            ...answer.named_organization,
          },
        ]
      : []),
    ...oldNameNotices(oldNames),
  ];
}
