import {
  SEATTLE,
  SPOKANE,
  TACOMA,
} from '../../../common/testing/v2-old-answer';
import { RegionSummaryDto } from '../../../region/internal';
import { PlaceRequest, toLocation } from './location';

type Answer = Parameters<typeof toLocation>[0];

const PORTLAND: RegionSummaryDto = {
  id: 'place:4159000',
  type: 'place',
  name: 'Portland',
  state: 'OR',
};

const known = (...regions: RegionSummaryDto[]) =>
  new Map(regions.map((r) => [r.id, r]));

const sent = (...regions: RegionSummaryDto[]): PlaceRequest => ({
  region: regions.map((r) => r.id),
  regions: known(...regions),
});

const typedClear: Answer = {
  location_used: { source: 'query', region: SEATTLE, matched_text: 'Seattle' },
};

const offered = (
  reason: 'weak_match' | 'several_places' | 'replaced',
  ...regions: RegionSummaryDto[]
): Answer => ({
  location_used: { source: 'request' },
  location_note: {
    type: 'offer',
    reason,
    options: regions.map((region) => ({
      region: region as never,
      matched_text: region.name,
    })),
  },
});

const namesAndUse = (places: { name: string; used: boolean }[]) =>
  places.map(({ name, used }) => [name, used]);

describe('toLocation', () => {
  it('names a replaced place apart from the offers, which an older client reads', () => {
    const out = toLocation(offered('replaced', SEATTLE), sent(SPOKANE));
    expect(out.typed).toEqual([]);
    expect(out.replaced).toMatchObject({ name: 'Seattle, WA', used: false });
    expect(out.selected[0].used).toBe(true);
  });

  it('only picked: the selected region is used', () => {
    expect(toLocation({}, sent(SPOKANE))).toEqual({
      typed: [],
      selected: [
        {
          name: 'Spokane, WA',
          id: SPOKANE.id,
          type: 'place',
          lat: 47.66,
          lng: -117.43,
          used: true,
        },
      ],
    });
  });

  it('typed clear: the typed place is used, the selected one is not', () => {
    const out = toLocation(typedClear, sent(SPOKANE));
    expect(namesAndUse(out.typed)).toEqual([['Seattle, WA', true]]);
    expect(namesAndUse(out.selected)).toEqual([['Spokane, WA', false]]);
  });

  it('typed unsure with a selected region: the selected one is used', () => {
    const out = toLocation(offered('weak_match', SEATTLE), sent(SPOKANE));
    expect(namesAndUse(out.typed)).toEqual([['Seattle, WA', false]]);
    expect(namesAndUse(out.selected)).toEqual([['Spokane, WA', true]]);
  });

  it('typed unsure with nothing selected: nothing is used', () => {
    const out = toLocation(offered('weak_match', SEATTLE), {});
    expect(namesAndUse(out.typed)).toEqual([['Seattle, WA', false]]);
    expect(out.selected).toEqual([]);
  });

  const ADDRESS = {
    id: '',
    type: 'address' as const,
    name: '402 South 4th Avenue, Yakima',
    state: 'WA',
    centroid: { lat: 46.59, lng: -120.51 },
  };

  it('a typed address is a place of type address with its point', () => {
    const answer: Answer = {
      location_used: { source: 'query', region: ADDRESS, matched_text: 'x' },
    };
    expect(toLocation(answer, sent(SPOKANE)).typed).toEqual([
      {
        name: '402 South 4th Avenue, Yakima, WA',
        id: '',
        type: 'address',
        lat: 46.59,
        lng: -120.51,
        used: true,
      },
    ]);
  });

  it('an address that is not sure stands beside the used town', () => {
    const out = toLocation(
      {
        ...typedClear,
        location_note: offered('weak_match', ADDRESS as never).location_note,
      },
      {},
    );
    expect(namesAndUse(out.typed)).toEqual([
      ['Seattle, WA', true],
      ['402 South 4th Avenue, Yakima, WA', false],
    ]);
  });

  it('two typed places are both offered', () => {
    const out = toLocation(offered('several_places', SEATTLE, TACOMA), {});
    expect(namesAndUse(out.typed)).toEqual([
      ['Seattle, WA', false],
      ['Tacoma, WA', false],
    ]);
  });

  it('several regions come back in request order', () => {
    const out = toLocation({}, sent(TACOMA, PORTLAND));
    expect(namesAndUse(out.selected)).toEqual([
      ['Tacoma, WA', true],
      ['Portland, OR', true],
    ]);
  });

  it('coords only', () => {
    expect(toLocation({}, { coords: [-88.1, 41.8] }).selected).toEqual([
      { name: '', id: '', type: '', lat: 41.8, lng: -88.1, used: true },
    ]);
  });

  it('region and coords: only the region', () => {
    const out = toLocation({}, { ...sent(SPOKANE), coords: [-88.1, 41.8] });
    expect(out.selected.map((p) => p.id)).toEqual([SPOKANE.id]);
  });

  it('nothing sent and nothing typed', () => {
    expect(toLocation({}, {})).toEqual({ typed: [], selected: [] });
  });

  it.each<[string, RegionSummaryDto, string]>([
    [
      'a state region',
      { id: 'state:WA', type: 'state', name: 'Washington', state: 'WA' },
      'Washington',
    ],
    [
      'a name that already holds the state',
      { id: 'county:1', type: 'county', name: 'King County, WA', state: 'WA' },
      'King County, WA',
    ],
  ])('never names the state twice: %s', (_case, region, name) => {
    expect(toLocation({}, sent(region)).selected[0].name).toBe(name);
  });

  it('a region without a centroid has no point', () => {
    expect(toLocation({}, sent(PORTLAND)).selected[0]).toMatchObject({
      lat: null,
      lng: null,
    });
  });

  it('an unknown region id keeps the id as sent', () => {
    expect(
      toLocation({}, { region: ['zip:00000'], regions: new Map() }).selected,
    ).toEqual([
      {
        name: '',
        id: 'zip:00000',
        type: '',
        lat: null,
        lng: null,
        used: true,
      },
    ]);
  });
});
