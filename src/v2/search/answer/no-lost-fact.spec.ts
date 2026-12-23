import 'reflect-metadata';
import {
  OldAnswer,
  SPOKANE,
  oldAnswer,
  oldHit,
  selectedUsedAnswer,
  typedOfferedAnswer,
  typedUsedAnswer,
} from '../../../common/testing/v2-old-answer';
import {
  OrganizationDto,
  ResolvedLocationDto,
  ServiceDto,
} from '../../../search/dto/search-response.dto';
import {
  V2IntentDto,
  V2IntentNeedDto,
  V2LocationDto,
  V2LocationUsedDto,
  V2PhysicalAddressDto,
  V2RegionDto,
  V2SearchBodyDto,
  V2SearchHitDto,
  V2SearchResponseDto,
  V2SearchSourceDto,
} from '../dto/v2-search-response.dto';
import { toSwitchDayAnswer } from './index';

type Node = Record<string, any>;
type Out = ReturnType<typeof toSwitchDayAnswer>;

const scenarios: [string, OldAnswer, string[] | undefined][] = [
  [
    'typed place used, another region selected',
    typedUsedAnswer({
      partial: true,
      weak_match: true,
      nearby: 'none',
      need_tabs_failed: true,
      list: 'best',
      crisis_more: [oldHit(9)],
    }),
    [SPOKANE.id],
  ],
  ['typed place only offered', typedOfferedAnswer(), [SPOKANE.id]],
  ['selected region used', selectedUsedAnswer(), [SPOKANE.id]],
];

const hitsOf = (a: Node): Node[] => [
  ...a.search.hits.hits,
  ...(a.crisis_more ?? []),
];

const INSTANCES: [
  { name: string; prototype: object },
  (a: Node) => unknown[],
][] = [
  [V2SearchResponseDto, (a) => [a]],
  [V2SearchBodyDto, (a) => [a.search]],
  [V2SearchHitDto, hitsOf],
  [V2SearchSourceDto, (a) => hitsOf(a).map((h) => h._source)],
  [V2LocationDto, (a) => hitsOf(a).map((h) => h._source.location)],
  [
    V2PhysicalAddressDto,
    (a) => hitsOf(a).map((h) => h._source.location.physical_address),
  ],
  [ServiceDto, (a) => hitsOf(a).map((h) => h._source.service)],
  [OrganizationDto, (a) => hitsOf(a).map((h) => h._source.organization)],
  [V2IntentDto, (a) => [a.intent]],
  [V2IntentNeedDto, (a) => a.intent.needs],
  [V2LocationUsedDto, (a) => [a.location_used]],
  [V2RegionDto, (a) => a.resolved_location.regions],
  [ResolvedLocationDto, (a) => [a.resolved_location]],
];

const propertiesOf = (dto: { prototype: object }): string[] =>
  (
    Reflect.getMetadata(
      'swagger/apiModelPropertiesArray',
      dto.prototype,
    ) as string[]
  ).map((name) => name.slice(1));

const leavesOf = (node: unknown, path = ''): [string, unknown][] =>
  node && typeof node === 'object'
    ? Object.entries(node).flatMap(([key, value]) =>
        leavesOf(value, path ? `${path}.${key}` : key),
      )
    : [[path, node]];

const match = (
  pattern: string,
  path: string,
): { indices: string[]; rest: string } | undefined => {
  const wanted = pattern.split('.');
  const got = path.split('.');
  const indices: string[] = [];
  for (const [i, segment] of wanted.entries()) {
    if (segment === '*' && /^\d+$/.test(got[i] ?? '')) indices.push(got[i]);
    else if (segment !== got[i]) return undefined;
  }
  return { indices, rest: got.slice(wanted.length).join('.') };
};

const fill = (target: string, indices: string[]): string => {
  const left = [...indices];
  return target.replace(/\*/g, () => left.shift() ?? '*');
};

const at = (node: unknown, path: string): unknown =>
  path.split('.').reduce((n, key) => (n as Node | undefined)?.[key], node);

const HITS = ['search.hits.hits.*', 'crisis_more.*'];
const eachHit = <T>(entries: Record<string, T>): Record<string, T> =>
  Object.fromEntries(
    HITS.flatMap((hit) =>
      Object.entries(entries).map(([k, v]) => [`${hit}.${k}`, v]),
    ),
  );

const DROPPED: Record<string, string> = {
  'search.hits.total.relation': 'total_items is the count',
  ...eachHit({
    also_at_count: 'group_size carries it',
    '_source.id': 'same as _id',
    '_source.location.point.type': 'lat and lng carry the point',
  }),
  'crisis_more.*._index': 'debug.hits lists the ranked results only',
  'crisis_more.*._score': 'debug.hits lists the ranked results only',
  'crisis_more.*.sort.*': 'debug.hits lists the ranked results only',
  'clarification.rules_version': 'same as the top-level rules_version',
};

const noticed = (code: string, value: unknown, out: Out) =>
  expect((out.notices ?? []).some((n) => n.code === code)).toBe(value);

const ASSERTED: Record<string, (value: unknown, out: Out) => void> = {
  weak_match: (v, out) => noticed('weak_match', v, out),
  nearby: (v, out) => noticed('no_nearby_results', v === 'none', out),
  need_tabs_failed: (v, out) => noticed('need_tabs_failed', v, out),
  'location_used.town_lookup_failed': (v, out) =>
    noticed('town_lookup_failed', v, out),
  list: (v, out) =>
    at(out, 'relevance_cutoff') === (v === 'all' ? 'loose' : 'on'),
  'location_used.source': (v, out) => {
    const { typed, selected } = out.location;
    const used = v === 'query' ? typed : selected;
    expect(used.map((p) => p.used)).toContain(true);
  },
  'location_note.type': (_v, out) =>
    expect(out.location.typed.map((p) => p.used)).not.toContain(true),
  partial: (v, out) => noticed('partial_results', v, out),
  'clarification.questions.*.type': (_v, out) =>
    expect(out.questions[0].kind).toBe('narrow'),
  'clarification.questions.*.kind': (_v, out) =>
    expect(out.questions[0].kind).toBe('narrow'),
  'clarification.questions.*.placement': (_v, out) =>
    expect(out.questions[0].level).toBe(2),
  'clarification.notice.kind': (v, out) => noticed(String(v), true, out),
  'clarification.notice.text': (v, out) =>
    expect(out.notices?.map((n) => n.text)).toContain(v),
};

const placeMoves = (from: string, to: string): [string, string][] => [
  [`${from}.id`, `${to}.id`],
  [`${from}.type`, `${to}.type`],
  [`${from}.centroid.lat`, `${to}.lat`],
  [`${from}.centroid.lng`, `${to}.lng`],
];

const placeNames = (
  from: string,
  to: string,
): Record<string, [string, (v: unknown) => unknown]> => ({
  [`${from}.name`]: [`${to}.name`, (v) => expect.stringContaining(String(v))],
  [`${from}.state`]: [`${to}.name`, (v) => expect.stringContaining(`, ${v}`)],
});

const HIT_MOVES: [string, string][] = [
  ['_id', 'id'],
  ['_source.name', 'service_name'],
  ['_source.organization.name', 'organization_name'],
  ['_source.service.eligibility', 'eligibility'],
  ['_source.service.application_process', 'application_process'],
  ['_source.service.name', 'service_own_name'],
  ...[
    'alert',
    'alert_start_date',
    'alternate_name',
    'description',
    'summary',
  ].map((f): [string, string] => [`_source.service.${f}`, `service_${f}`]),
  ['_source.location.physical_address', 'address'],
  ['_source.location.point.coordinates.0', 'lng'],
  ['_source.location.point.coordinates.1', 'lat'],
  ...['name', 'alternate_name', 'description', 'summary'].map(
    (f): [string, string] => [`_source.location.${f}`, `location_${f}`],
  ),
  ...['id', 'alternate_name', 'description', 'summary'].map(
    (f): [string, string] => [`_source.organization.${f}`, `organization_${f}`],
  ),
  ['_source', ''],
];

const movesFor = (old: Node): [string, string][] => {
  const searched =
    old.location_used?.source === 'query'
      ? 'location.typed.*'
      : 'location.selected.*';
  return [
    ...HIT_MOVES.map(([from, to]): [string, string] => [
      `search.hits.hits.*.${from}`,
      `results.*${to && `.${to}`}`,
    ]),
    ...HIT_MOVES.map(([from, to]): [string, string] => [
      `crisis_more.*.${from}`,
      `crisis_more.*${to && `.${to}`}`,
    ]),
    ['search.hits.hits.*._index', 'debug.hits.*.index'],
    ['search.hits.hits.*._score', 'debug.hits.*.score'],
    ['search.hits.hits.*.sort', 'debug.hits.*.sort'],
    ['search.hits.hits.*', 'results.*'],
    ['search.hits.total.value', 'total_items'],
    ['search.hits.max_score', 'debug.max_score'],
    ['search.took', 'debug.took'],
    ['search.timed_out', 'debug.timed_out'],
    ['search._shards', 'debug._shards'],
    ['relevance_cutoff', 'debug.relevance_cutoff'],
    ['resolved_location.distance', 'debug.distance'],
    ['resolved_location.radius_match', 'debug.radius_match'],
    ['resolved_location.unlocated', 'debug.unlocated'],
    ...placeMoves('resolved_location.regions.*', searched),
    ...placeMoves('location_used.region', 'location.typed.0'),
    ...placeMoves('location_note.options.*.region', 'location.typed.*'),
    ['location_used.matched_text', 'debug.matched_text.0'],
    ['location_note.options.*.matched_text', 'debug.matched_text.*'],
    ['location_note.reason', 'debug.offer_reason'],
    ['clarification.questions.*.about', 'questions.*.about.code'],
    ['clarification.questions', 'questions'],
    ['clarification.phone_line', 'phone_line'],
  ];
};

const namesFor = (old: Node) => ({
  ...placeNames(
    'resolved_location.regions.*',
    old.location_used?.source === 'query'
      ? 'location.typed.*'
      : 'location.selected.*',
  ),
  ...placeNames('location_used.region', 'location.typed.0'),
  ...placeNames('location_note.options.*.region', 'location.typed.*'),
});

describe('no fact of the old answer is lost', () => {
  it.each(
    INSTANCES.map(([dto, pick]) => [(dto as { name: string }).name, dto, pick]),
  )('the old-answer builder sets every property of %s', (_name, dto, pick) => {
    const set = new Set(
      scenarios
        .flatMap(([, answer]) => (pick as (a: Node) => unknown[])(answer))
        .flatMap((node) => Object.keys((node ?? {}) as Node)),
    );
    expect(
      propertiesOf(dto as { prototype: object }).filter((p) => !set.has(p)),
    ).toEqual([]);
  });

  it.each(scenarios)('%s', (_name, old, region) => {
    const out = toSwitchDayAnswer(old, {
      debug: true,
      place: { region, regions: new Map([[SPOKANE.id, SPOKANE]]) },
    });
    const moves = movesFor(old);
    const names = namesFor(old);
    const lost: string[] = [];
    for (const [path, value] of leavesOf(old)) {
      const exact = (pattern: string) => match(pattern, path)?.rest === '';
      if (Object.keys(DROPPED).some(exact)) continue;
      const asserted = Object.keys(ASSERTED).find(exact);
      if (asserted) {
        ASSERTED[asserted](value, out);
        continue;
      }
      const named = Object.entries(names).find(([pattern]) => exact(pattern));
      if (named) {
        const [pattern, [target, expected]] = named;
        const to = fill(target, match(pattern, path)!.indices);
        if (at(out, to) === undefined) lost.push(path);
        else expect(at(out, to)).toEqual(expected(value));
        continue;
      }
      const move = moves.find(([pattern]) => match(pattern, path));
      let to = path;
      if (move) {
        const found = match(move[0], path)!;
        to = [fill(move[1], found.indices), found.rest]
          .filter(Boolean)
          .join('.');
      }
      if (!Object.is(at(out, to), value)) lost.push(`${path} -> ${to}`);
    }
    expect(lost).toEqual([]);
  });

  it('keeps the fixture scenarios honest: a plain answer has no places', () => {
    const out = toSwitchDayAnswer(oldAnswer(), { debug: false });
    expect(out.location).toEqual({ typed: [], selected: [] });
  });
});
