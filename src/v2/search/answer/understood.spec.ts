import { V2SearchResponseDto } from '../dto/v2-search-response.dto';
import { toLocation } from './location';
import { toUnderstood } from './understood';

const urgency = { value: 'U-3', source: 'default', state: 'ask' } as const;

const spokane = {
  id: 'place:5367000',
  type: 'place',
  name: 'Spokane',
  state: 'WA',
  centroid: { lat: 47.65, lng: -117.42 },
};
const seattle = {
  id: 'place:5363000',
  type: 'place',
  name: 'Seattle',
  state: 'WA',
  centroid: { lat: 47.6, lng: -122.33 },
};

const answer = (over: Record<string, unknown> = {}) =>
  ({
    intent: { query: 'food', needs: [], urgency },
    ...over,
  }) as unknown as V2SearchResponseDto;

describe('toUnderstood', () => {
  it('renames need value to code and drops the urgency copy on each need', () => {
    const out = toUnderstood(
      answer({
        intent: {
          query: 'food',
          taxonomy: [{ value: 'BD-1800', source: 'caller' }],
          needs: [
            {
              value: 'N-FOO-01',
              source: 'inferred',
              state: 'use',
              confidence: 0.9,
              description: 'Get food',
              urgency,
            },
            { value: 'N-HOU-02', source: 'caller', state: 'ask', urgency },
          ],
          urgency,
        },
      }),
    );
    expect(out).toEqual({
      query: 'food',
      taxonomy: [{ value: 'BD-1800', source: 'caller' }],
      needs: [
        {
          code: 'N-FOO-01',
          source: 'inferred',
          state: 'use',
          confidence: 0.9,
          description: 'Get food',
        },
        { code: 'N-HOU-02', source: 'caller', state: 'ask' },
      ],
      urgency,
    });
  });

  it('keeps a null query and leaves out an absent taxonomy', () => {
    const out = toUnderstood(
      answer({ intent: { query: null, needs: [], urgency } }),
    );
    expect(out.query).toBeNull();
    expect(out).not.toHaveProperty('taxonomy');
  });
});

describe('toLocation', () => {
  it('food in Seattle from a saved Spokane place: source typed_in_query, the typed place wins', () => {
    const out = toLocation(
      answer({
        resolved_location: {
          regions: [seattle],
          distance: 0,
          radius_match: 'any',
          unlocated: 'exclude',
        },
        location_used: {
          source: 'query',
          region: seattle,
          matched_text: 'Seattle',
        },
      }),
      { region: [spokane.id] },
    );
    expect(out).toEqual({
      name: 'Seattle',
      source: 'typed_in_query',
      lat: 47.6,
      lng: -122.33,
      areas: [{ type: 'place', id: 'place:5363000' }],
    });
  });

  it('a sent region gives source region with the name of the first region', () => {
    const out = toLocation(
      answer({
        resolved_location: {
          regions: [spokane, seattle],
          distance: 0,
          radius_match: 'any',
          unlocated: 'exclude',
        },
        location_used: { source: 'request' },
      }),
      { region: [spokane.id, seattle.id] },
    );
    expect(out).toEqual({
      name: 'Spokane',
      source: 'region',
      lat: 47.65,
      lng: -117.42,
      areas: [
        { type: 'place', id: 'place:5367000' },
        { type: 'place', id: 'place:5363000' },
      ],
    });
  });

  it('one sent region gives one area', () => {
    const out = toLocation(
      answer({
        resolved_location: {
          regions: [spokane],
          distance: 0,
          radius_match: 'any',
          unlocated: 'exclude',
        },
        location_used: { source: 'request' },
      }),
      { region: [spokane.id] },
    );
    expect(out.areas).toEqual([{ type: 'place', id: 'place:5367000' }]);
  });

  it('sent coords give source coords with an empty name and no areas', () => {
    expect(toLocation(answer(), { coords: [-88.1, 41.8] })).toEqual({
      name: '',
      source: 'coords',
      lat: 41.8,
      lng: -88.1,
      areas: [],
    });
  });

  it('with no place the block is still there: name empty, point null, areas empty', () => {
    expect(toLocation(answer(), {})).toEqual({
      name: '',
      source: 'none',
      lat: null,
      lng: null,
      areas: [],
    });
  });

  it('a region without a centroid has a null point', () => {
    const { centroid: _c, ...bare } = spokane;
    void _c;
    const out = toLocation(
      answer({
        resolved_location: {
          regions: [bare],
          distance: 0,
          radius_match: 'any',
          unlocated: 'exclude',
        },
      }),
      { region: [spokane.id] },
    );
    expect(out).toMatchObject({ source: 'region', lat: null, lng: null });
  });

  it('carries the offered place as note and nothing else changes', () => {
    const note = {
      type: 'offer',
      reason: 'several_places',
      options: [{ region: seattle, matched_text: 'Seattle' }],
    };
    const out = toLocation(
      answer({ location_used: { source: 'none' }, location_note: note }),
      {},
    );
    expect(out).toMatchObject({ source: 'none', name: '', note });
  });

  it('coords beat a region centroid for the point when both are sent', () => {
    const out = toLocation(
      answer({
        resolved_location: {
          regions: [spokane],
          distance: 0,
          radius_match: 'any',
          unlocated: 'exclude',
        },
      }),
      { region: [spokane.id], coords: [-117.0, 47.0] },
    );
    expect(out).toMatchObject({
      source: 'region',
      name: 'Spokane',
      lat: 47.0,
      lng: -117.0,
    });
  });

  it('a state region keeps its type in areas', () => {
    const out = toLocation(
      answer({
        resolved_location: {
          regions: [
            { id: 'state:WA', type: 'state', name: 'Washington', state: 'WA' },
          ],
          distance: 0,
          radius_match: 'located',
          unlocated: 'none',
        },
      }),
      { region: ['state:WA'] },
    );
    expect(out.areas).toEqual([{ type: 'state', id: 'state:WA' }]);
  });
});
