import { ValidationArguments } from 'class-validator';
import {
  PLACE_ID_PATTERN,
  REGION_ID_PATTERN,
  regionIdMessage,
} from './region.constants';

describe('Region id patterns', () => {
  it.each(['place:5363000', 'place:gnis:01522828'])('accept %s', (id) => {
    expect(REGION_ID_PATTERN.test(id)).toBe(true);
    expect(PLACE_ID_PATTERN.test(id)).toBe(true);
  });

  it.each([
    'place:gnis:1522828',
    'place:gnis:015228281',
    'place:gnis:',
    'place:abc',
    'place:01522828',
    'place:GNIS:01522828',
    'gnis:01522828',
    'xplace:gnis:01522828',
  ])('reject %s', (id) => {
    expect(REGION_ID_PATTERN.test(id)).toBe(false);
    expect(PLACE_ID_PATTERN.test(id)).toBe(false);
  });

  it.each(['state:WA', 'county:53047', 'zip:98833'])(
    'take %s as a Region but not a Place',
    (id) => {
      expect(REGION_ID_PATTERN.test(id)).toBe(true);
      expect(PLACE_ID_PATTERN.test(id)).toBe(false);
    },
  );
});

describe('regionIdMessage', () => {
  const args = (property: string, value: unknown) =>
    ({ property, value }) as ValidationArguments;

  it('names a single id', () => {
    expect(regionIdMessage(args('id', 'nope'))).toBe(
      'id must be state:XX, county:<5-digit FIPS>, place:<7-digit GEOID>, place:gnis:<8-digit GNIS id> or zip:<5 digits>',
    );
  });

  it('names each item of a list', () => {
    expect(regionIdMessage(args('regionIds', ['nope']))).toBe(
      'each value in regionIds must be state:XX, county:<5-digit FIPS>, place:<7-digit GEOID>, place:gnis:<8-digit GNIS id> or zip:<5 digits>',
    );
  });
});
