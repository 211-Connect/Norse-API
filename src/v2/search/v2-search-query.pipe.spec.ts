import { BadRequestException } from '@nestjs/common';
import * as qs from 'qs';
import { V2SearchQueryDto } from './dto/v2-search-query.dto';
import { V2SearchQueryPipe } from './v2-search-query.pipe';

const pipe = new V2SearchQueryPipe();
const run = (queryString: string): Promise<unknown> =>
  Promise.resolve().then(() =>
    pipe.transform(qs.parse(queryString), {
      type: 'query',
      metatype: V2SearchQueryDto,
    }),
  );
const messages = async (queryString: string): Promise<string[]> => {
  try {
    await run(queryString);
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    const body = (e as BadRequestException).getResponse() as {
      message: string[];
    };
    return body.message;
  }
  throw new Error('expected a 400');
};

const BASE = 'tenant_id=7c5a0e1e-0000-4000-8000-000000000000&locale=en';

describe('V2SearchQueryPipe (api-edge-small-fixes)', () => {
  it('l1-l2: a lowercase need code says codes are upper case', async () => {
    const msgs = await messages(`${BASE}&needs=n-fod-01`);
    expect(msgs.join(' ')).toContain('n-fod-01');
    expect(msgs.join(' ')).toContain('upper case');
    expect(msgs.join(' ')).toContain('N-FOD-01');
  });

  it('l1-l2: an unknown code with no upper-case form gets no hint', async () => {
    const msgs = await messages(`${BASE}&needs=zzz`);
    expect(msgs.join(' ')).not.toContain('upper case');
  });

  it('e9/s4: sort lists its allowed values', async () => {
    const msgs = await messages(`${BASE}&sort=nearest`);
    expect(msgs.join(' ')).toContain('relevance, distance, name, organization');
  });

  it('e9/s4: geo_type lists its allowed values', async () => {
    const msgs = await messages(`${BASE}&geo_type=x`);
    expect(msgs.join(' ')).toContain('boundary, proximity');
  });

  it('g3/g6: list params may repeat', async () => {
    await expect(
      run(`${BASE}&needs=N-FOD-01&needs=N-HOU-01&query=food`),
    ).resolves.toBeDefined();
  });

  it('n5: limit=abc gives one message', async () => {
    expect(await messages(`${BASE}&limit=abc`)).toHaveLength(1);
  });

  it('unknown param gives a 400 naming it', async () => {
    const msgs = await messages(`${BASE}&bogus=1`);
    expect(msgs.join(' ')).toContain('bogus');
  });

  it.each([
    'query=food',
    'needs=N-FOD-01',
    'passed_needs=N-FOD-01',
    'urgency=U-1',
    'clarify=never',
    'location=Seattle',
    'coords=-122.3,47.6',
    'distance=10',
    'town=off',
    'taxonomy=BH-1800',
    'page=2',
    'sort=distance',
    'limit=50',
    'region=county:53077',
    'filters[languages]=Spanish',
    'group_by=location',
  ])('Norse request param %s still passes', async (param) => {
    await expect(run(`${BASE}&${param}`)).resolves.toBeDefined();
  });
});

describe('V2SearchQueryPipe errors[] (api-sw-errors)', () => {
  const errorsOf = async (queryString: string) => {
    try {
      await run(queryString);
    } catch (e) {
      return (e as BadRequestException).getResponse() as {
        errors: { parameter: string; code: string; message: string }[];
        message: string[];
      };
    }
    throw new Error('expected a 400');
  };

  it('an invalid value names its parameter and says invalid_value', async () => {
    const body = await errorsOf(`${BASE}&limit=abc`);
    expect(body.errors).toHaveLength(1);
    expect(body.errors[0]).toMatchObject({
      parameter: 'limit',
      code: 'invalid_value',
    });
    expect(body.errors[0].message).toBe(body.message[0]);
  });

  it('an unknown parameter says unknown_parameter', async () => {
    const body = await errorsOf(`${BASE}&bogus=1`);
    expect(body.errors[0]).toMatchObject({
      parameter: 'bogus',
      code: 'unknown_parameter',
    });
  });

  it('old message array is unchanged beside errors[]', async () => {
    const body = await errorsOf(`${BASE}&sort=nearest`);
    expect(body.message.join(' ')).toContain(
      'relevance, distance, name, organization',
    );
    expect(body.errors[0].parameter).toBe('sort');
  });

  describe('lat and lng (api-sw-latlng)', () => {
    const coordsOf = async (queryString: string) =>
      ((await run(`${BASE}&${queryString}`)) as V2SearchQueryDto).coords;

    it('lat and lng give the same coords as the old coords', async () => {
      expect(await coordsOf('lat=41.8&lng=-88.1')).toEqual([-88.1, 41.8]);
      expect(await coordsOf('coords=-88.1,41.8')).toEqual([-88.1, 41.8]);
    });

    it('coords and lat/lng with the same values are accepted', async () => {
      expect(await coordsOf('coords=-88.1,41.8&lat=41.80&lng=-88.1')).toEqual([
        -88.1, 41.8,
      ]);
    });

    it('coords and lat/lng with different values give a 400 that names lat', async () => {
      const msgs = await messages(`${BASE}&coords=-88.1,41.8&lat=40&lng=-88.1`);
      expect(String(msgs)).toContain('coords and lat were both sent');
    });

    it.each(['lat=91&lng=0', 'lat=-91&lng=0', 'lat=0&lng=181', 'lat=41.8'])(
      '%s is a 400',
      async (qs) => {
        await messages(`${BASE}&${qs}`);
      },
    );

    it.each(['abc,def', '1,2,3', '-87.6', 'Infinity,0', '200,100', ',5'])(
      'coords=%s is a 400',
      async (coords) => {
        await messages(`${BASE}&coords=${coords}`);
      },
    );
  });
});

describe('faults that stay after the switch (findings 11 and 14)', () => {
  const queryOf = async (query: string) =>
    (
      (await run(
        `${BASE}&query=${encodeURIComponent(query)}`,
      )) as V2SearchQueryDto
    ).query;
  const errorsOf = async (queryString: string) => {
    try {
      await run(queryString);
    } catch (e) {
      return (
        (e as BadRequestException).getResponse() as {
          errors: { parameter: string }[];
        }
      ).errors.map((error) => error.parameter);
    }
    throw new Error('expected a 400');
  };

  it.each([
    ['y.w.c.a.', 'ywca'],
    ['the Y.W.C.A of Lake', 'the YWCA of Lake'],
    ['food in St. Paul', 'food in St. Paul'],
    ['rent 1.5 months', 'rent 1.5 months'],
  ])('search text %s is read as %s', async (sent, read) => {
    expect(await queryOf(sent)).toBe(read);
  });

  it.each([
    ['passed_needs=n-fod-02', 'passed_needs'],
    ['coords=abc,47.6', 'coords'],
    ['lat=abc&lng=-122.3', 'lat'],
    ['not_needed=n-fod-02', 'not_needed'],
  ])('the error for %s names %s', async (sent, named) => {
    expect(await errorsOf(`${BASE}&${sent}`)).toContain(named);
  });
});
