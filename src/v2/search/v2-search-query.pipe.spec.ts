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

  it('g3/g6: a repeated single-value param says send it once', async () => {
    expect(await messages(`${BASE}&urgency=U-1&urgency=U-2`)).toContain(
      'urgency was sent 2 times; send it once',
    );
    expect(await messages(`${BASE}&limit=1&limit=5`)).toContain(
      'limit was sent 2 times; send it once',
    );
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
