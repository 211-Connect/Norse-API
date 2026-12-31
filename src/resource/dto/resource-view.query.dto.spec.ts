import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PrintableDirectoryPreviewQueryDto } from 'src/printable-directory/dto';
import { ResourceViewQueryDto } from './resource-view.query.dto';

describe.each([ResourceViewQueryDto, PrintableDirectoryPreviewQueryDto])(
  '%p view',
  (Dto) => {
    const errors = (query: object) =>
      validateSync(plainToInstance(Dto, query) as object);

    it.each([{}, { view: 'list' }, { view: 'full' }])('accepts %j', (query) => {
      expect(errors(query)).toHaveLength(0);
    });

    it('refuses an unknown view', () => {
      expect(errors({ view: 'everything' })).toHaveLength(1);
    });
  },
);
