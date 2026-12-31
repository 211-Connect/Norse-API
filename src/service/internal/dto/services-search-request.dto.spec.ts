import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import {
  ServicesExclusionRuleDto,
  ServicesGeographyFilterDto,
} from './services-search-request.dto';

describe.each([
  ['ServicesGeographyFilterDto', ServicesGeographyFilterDto],
  ['ServicesExclusionRuleDto', ServicesExclusionRuleDto],
])('%s regionIds', (_name, dtoClass: new () => object) => {
  const regionError = (regionIds: string[]) =>
    validateSync(plainToInstance(dtoClass, { regionIds })).find(
      (error) => error.property === 'regionIds',
    );

  it('accepts a GNIS community beside the other Region ids', () => {
    expect(
      regionError(['county:53047', 'place:5363000', 'place:gnis:01522828']),
    ).toBeUndefined();
  });

  it('rejects a malformed GNIS id', () => {
    expect(regionError(['place:gnis:1522828'])?.constraints).toHaveProperty(
      'matches',
    );
  });
});
