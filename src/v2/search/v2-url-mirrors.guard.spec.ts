import { ExecutionContext } from '@nestjs/common';
import { V2UrlMirrorsGuard } from './v2-url-mirrors.guard';

const contextFor = (query: Record<string, string>) =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ query }) }),
  }) as unknown as ExecutionContext;

const bodyOf = (query: Record<string, string>) => {
  try {
    new V2UrlMirrorsGuard().canActivate(contextFor(query));
  } catch (e) {
    return (e as { getResponse: () => any }).getResponse();
  }
  throw new Error('expected a 400');
};

const TENANT = '7c5a0e1e-0000-4000-8000-000000000000';

describe('V2UrlMirrorsGuard errors[] (api-sw-errors)', () => {
  it('a missing locale names locale with code missing; message stays a string', () => {
    const body = bodyOf({ tenant_id: TENANT });
    expect(typeof body.message).toBe('string');
    expect(body.errors).toEqual([
      { parameter: 'locale', code: 'missing', message: body.message },
    ]);
  });

  it('a missing tenant_id names tenant_id', () => {
    expect(bodyOf({ locale: 'en' }).errors[0]).toMatchObject({
      parameter: 'tenant_id',
      code: 'missing',
    });
  });

  it('a tenant_id that is not a UUID says invalid_value', () => {
    const body = bodyOf({ tenant_id: 'abc', locale: 'en' });
    expect(body.errors).toEqual([
      {
        parameter: 'tenant_id',
        code: 'invalid_value',
        message: 'tenant_id query parameter must be a UUID.',
      },
    ]);
  });
});
