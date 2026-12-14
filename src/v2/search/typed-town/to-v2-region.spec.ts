import type { RegionSummaryDto } from 'src/region/internal';
import { toV2Region } from './to-v2-region';

const summary = {
  id: 'place:5367000',
  type: 'place',
  name: 'Spokane',
  state: 'WA',
  centroid: { lat: 47.66, lng: -117.43 },
  slug: 'spokane',
} as RegionSummaryDto;

describe('toV2Region', () => {
  it('copies exactly id, type, name, state and centroid', () => {
    expect(Object.keys(toV2Region(summary))).toEqual([
      'id',
      'type',
      'name',
      'state',
      'centroid',
    ]);
  });

  it('has no centroid key when the summary has none', () => {
    const { centroid, ...rest } = summary;
    void centroid;
    expect(Object.keys(toV2Region(rest as RegionSummaryDto))).toEqual([
      'id',
      'type',
      'name',
      'state',
    ]);
  });
});
