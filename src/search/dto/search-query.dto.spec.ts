import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { SearchQueryApiDto } from './search-query.api.dto';
import { SearchResourcesQueryDto } from './search-query.dto';
import { ValidationError } from 'class-validator';
import { QUERY_TOO_LONG_MESSAGE } from '../internal/query-log';

const pageError = <T extends object>(
  raw: Record<string, unknown>,
  dtoClass: new () => T,
): ValidationError | undefined =>
  validateSync(plainToInstance(dtoClass, raw), {
    whitelist: true,
    forbidNonWhitelisted: true,
  }).find((error) => error.property === 'page');

describe('SearchResourcesQueryDto pagination window', () => {
  it('rejects the overflow page that crashed ES (page=998823722, limit=25)', () => {
    // Regression for the production 500: x_content_parse_exception
    // because (page - 1) * limit exceeded Elasticsearch's int32 `from` range.
    const error = pageError(
      { query: 'food', page: '998823722', limit: '25' },
      SearchResourcesQueryDto,
    );

    expect(error).toBeDefined();
    expect(error?.constraints).toHaveProperty(
      'isWithinMaxResultWindow',
      expect.stringContaining('maximum result window'),
    );
  });

  it('accepts the deepest reachable page (page * limit == 10000)', () => {
    expect(
      pageError(
        { query: 'food', page: 400, limit: 25 },
        SearchResourcesQueryDto,
      ),
    ).toBeUndefined();
    expect(
      pageError(
        { query: 'food', page: 33, limit: 300 },
        SearchResourcesQueryDto,
      ),
    ).toBeUndefined();
  });

  it('rejects page * limit beyond the window', () => {
    expect(
      pageError(
        { query: 'food', page: 401, limit: 25 },
        SearchResourcesQueryDto,
      ),
    ).toBeDefined();
    expect(
      pageError(
        { query: 'food', page: 34, limit: 300 },
        SearchResourcesQueryDto,
      ),
    ).toBeDefined();
  });

  it('applies the default limit of 25 when limit is omitted', () => {
    expect(
      pageError({ query: 'food', page: 400 }, SearchResourcesQueryDto),
    ).toBeUndefined();
    expect(
      pageError({ query: 'food', page: 401 }, SearchResourcesQueryDto),
    ).toBeDefined();
  });
});

describe('SearchQueryApiDto pagination window', () => {
  it('rejects an overflow page', () => {
    expect(
      pageError({ query: 'housing', page: 998823722 }, SearchQueryApiDto),
    ).toBeDefined();
  });

  it('accepts a page within the window', () => {
    expect(
      pageError({ query: 'housing', page: 400, limit: 25 }, SearchQueryApiDto),
    ).toBeUndefined();
  });
});

describe('SearchResourcesQueryDto query length', () => {
  const queryError = (query: unknown) =>
    validateSync(plainToInstance(SearchResourcesQueryDto, { query }), {
      whitelist: true,
      forbidNonWhitelisted: true,
    }).find((error) => error.property === 'query');

  it('accepts 500 characters and rejects 501 with a short-description message', () => {
    expect(queryError('a'.repeat(500))).toBeUndefined();
    const error = queryError('a'.repeat(501));
    expect(error).toBeDefined();
    expect(Object.values(error!.constraints ?? {}).join(' ')).toMatch(
      /500 characters.*short description of the need.*not a transcript/,
    );
  });

  it('counts UTF-16 units, like Elasticsearch', () => {
    expect(queryError('😀'.repeat(250))).toBeUndefined();
    expect(queryError('😀'.repeat(251))).toBeDefined();
  });

  it('leaves short array and AND/OR queries alone', () => {
    expect(queryError(['a'.repeat(100)])).toBeUndefined();
    expect(queryError({ OR: ['a', { AND: ['b', 'c'] }] })).toBeUndefined();
  });
});

describe('SearchResourcesQueryDto query length cap', () => {
  const queryError = (query: unknown) =>
    validateSync(plainToInstance(SearchResourcesQueryDto, { query }), {
      whitelist: true,
      forbidNonWhitelisted: true,
    }).find((error) => error.property === 'query');

  // The search joins an array with ',' (SearchService) so the cap counts the
  // same joined text: every string in the query, joined with ','.
  it('rejects an array query over the cap', () => {
    const error = queryError(['a'.repeat(300), 'b'.repeat(300)]);
    expect(error?.constraints).toHaveProperty(
      'isQueryWithinMaxLength',
      QUERY_TOO_LONG_MESSAGE,
    );
  });

  it('rejects an {OR: [...]} query over the cap, nested strings included', () => {
    const error = queryError({
      OR: ['a'.repeat(300), { AND: ['b'.repeat(300)] }],
    });
    expect(error?.constraints).toHaveProperty(
      'isQueryWithinMaxLength',
      QUERY_TOO_LONG_MESSAGE,
    );
  });

  it('accepts an array just under the cap (joined length 500)', () => {
    expect(queryError(['a'.repeat(250), 'b'.repeat(249)])).toBeUndefined();
  });

  it('accepts an {OR: [...]} just under the cap (joined length 500)', () => {
    expect(
      queryError({ OR: ['a'.repeat(250), { AND: ['b'.repeat(249)] }] }),
    ).toBeUndefined();
  });

  it('rejects an array one over the cap (joined length 501)', () => {
    expect(queryError(['a'.repeat(250), 'b'.repeat(250)])).toBeDefined();
  });
});

describe('SearchResourcesQueryDto default sort (v1)', () => {
  it('is relevance when the URL states none, even with coordinates; Norse sends distance itself', () => {
    const dto = plainToInstance(SearchResourcesQueryDto, {
      query: 'food',
      coords: '-93.1,44.9',
    });
    expect(dto.sort).toBe('relevance');
  });

  it.each(['relevance', 'distance', 'name', 'organization'])(
    'accepts sort=%s',
    (sort) => {
      const errors = validateSync(
        plainToInstance(SearchResourcesQueryDto, { query: 'food', sort }),
        { whitelist: true, forbidNonWhitelisted: true },
      );
      expect(errors.find((e) => e.property === 'sort')).toBeUndefined();
    },
  );

  it('names the allowed sort and geo_type values in the message', () => {
    const errors = validateSync(
      plainToInstance(SearchResourcesQueryDto, {
        query: 'food',
        sort: 'nearest',
        geo_type: 'x',
      }),
    );
    const text = JSON.stringify(errors);
    expect(text).toContain('relevance, distance, name, organization');
    expect(text).toContain('boundary, proximity');
  });

  it('rejects an unknown sort', () => {
    const errors = validateSync(
      plainToInstance(SearchResourcesQueryDto, {
        query: 'food',
        sort: 'bogus',
      }),
      { whitelist: true, forbidNonWhitelisted: true },
    );
    expect(errors.find((e) => e.property === 'sort')).toBeDefined();
  });
});

describe.each([
  ['SearchResourcesQueryDto', SearchResourcesQueryDto],
  ['SearchQueryApiDto', SearchQueryApiDto],
])('%s region', (_name, dtoClass: new () => object) => {
  const regionError = (region: string) =>
    validateSync(plainToInstance(dtoClass, { query: 'food', region })).find(
      (error) => error.property === 'region',
    );

  it('accepts a GNIS community beside the other Region ids', () => {
    expect(
      regionError('place:gnis:01522828,place:5363000,county:53047'),
    ).toBeUndefined();
  });

  it('rejects a malformed GNIS id', () => {
    expect(regionError('place:gnis:1522828')?.constraints).toHaveProperty(
      'matches',
    );
  });
});

describe('SearchResourcesQueryDto query_label', () => {
  it.each([
    ['Food Pantries', 'Food Pantries'],
    [['a', 'b'], undefined],
    [{ a: 'b' }, undefined],
    [undefined, undefined],
    ['a'.repeat(5000), 'a'.repeat(5000)],
  ])('never fails the search: %p', (query_label, expected) => {
    const dto = plainToInstance(SearchResourcesQueryDto, {
      query: 'BD-1800',
      query_type: 'taxonomy',
      query_label,
    });
    expect(validateSync(dto, { whitelist: true })).toEqual([]);
    expect(dto.query_label).toBe(expected);
  });
});
