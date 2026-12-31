import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PrintableDirectoryDefaultQueryConfigDto } from './printable-directory-default-query-config.dto';

describe('PrintableDirectoryDefaultQueryConfigDto regionId', () => {
  const regionError = (id: string) =>
    validateSync(
      plainToInstance(PrintableDirectoryDefaultQueryConfigDto, {
        regionId: id,
      }),
    ).find((error) => error.property === 'regionId');

  it.each(['county:53077', 'place:5363000', 'place:gnis:01522828'])(
    'accepts %s',
    (id) => {
      expect(regionError(id)).toBeUndefined();
    },
  );

  it('rejects a malformed GNIS id', () => {
    expect(regionError('place:gnis:1522828')?.constraints).toHaveProperty(
      'matches',
    );
  });
});
