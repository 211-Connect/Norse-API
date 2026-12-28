import { markNotStorable } from '../../../common/interceptors/cdn-cache-control.interceptor';
import { isMarkedNotStorable } from '../../../common/interceptors/cdn-cache-control.interceptor';
import {
  toResponsePins,
  toPinsResponse,
} from '../../../search/internal/search-pins';
import { toV2PinsResponse } from './pins';

const hits = {
  hits: {
    total: { value: 1, relation: 'eq' },
    hits: [
      {
        _id: 'a',
        _source: {
          service_id: 'svc-1',
          service_at_location_id: 'sal-1',
          name: 'Food Bank',
          sune_needs: ['N-FOO'],
          location: {
            point: { lat: 41.8, lon: -88.1 },
            physical_address: { city: 'Aurora' },
          },
        },
      },
    ],
  },
} as never;

describe('toV2PinsResponse (api-sw-pins)', () => {
  const v1 = toPinsResponse(hits, undefined, true);
  const v2 = toV2PinsResponse(v1);

  it('gives lat and lng, as the pins in the search answer do', () => {
    const inAnswer = toResponsePins(hits)[0];
    expect(v2.pins[0].lat).toBe(inAnswer.lat);
    expect(v2.pins[0].lng).toBe(inAnswer.lng);
    expect(v2.pins[0]).toMatchObject({ lat: 41.8, lng: -88.1 });
  });

  it('has no coordinates pair', () => {
    expect(v2.pins[0]).not.toHaveProperty('coordinates');
  });

  it('keeps every other field and the totals', () => {
    expect(v2).toEqual({
      total: 1,
      truncated: false,
      pins: [
        {
          id: 'a',
          service_id: 'svc-1',
          service_at_location_id: 'sal-1',
          name: 'Food Bank',
          physical_address: { city: 'Aurora' },
          lat: 41.8,
          lng: -88.1,
        },
      ],
    });
  });

  it('keeps group_key when present and omits it otherwise', () => {
    const keyed = toV2PinsResponse(
      toPinsResponse(hits, new Map([['a', 'g1']]), true),
    );
    expect(keyed.pins[0].group_key).toBe('g1');
    expect(v2.pins[0]).not.toHaveProperty('group_key');
  });

  it('keeps the not-storable mark', () => {
    expect(
      isMarkedNotStorable(toV2PinsResponse(markNotStorable({ ...v1 }))),
    ).toBe(true);
    expect(isMarkedNotStorable(v2)).toBe(false);
  });
});
