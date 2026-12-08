import { of } from 'rxjs';
import {
  AreaMatchDeprecationInterceptor,
  sendsAreaMatch,
} from './area-match-deprecation.interceptor';

describe('AreaMatchDeprecationInterceptor', () => {
  it.each([
    [{ query: { area_match: 'serving' } }, true],
    [{ query: { region: 'county:53077' } }, false],
    [
      { query: {}, body: { defaultQueryConfig: { areaMatch: 'located' } } },
      true,
    ],
    [{ query: {}, body: { defaultQueryConfig: { areaMatch: null } } }, false],
    [{ query: {}, body: { defaultQueryConfig: null } }, false],
    [{}, false],
  ])('%j sends area_match: %s', (request, expected) => {
    expect(sendsAreaMatch(request as any)).toBe(expected);
  });

  it('sets Deprecation: true only when area_match is sent', () => {
    const interceptor = new AreaMatchDeprecationInterceptor();
    const run = (query: Record<string, unknown>) => {
      const setHeader = jest.fn();
      const context = {
        getType: () => 'http',
        switchToHttp: () => ({
          getRequest: () => ({ query }),
          getResponse: () => ({ setHeader }),
        }),
      } as any;
      interceptor.intercept(context, { handle: () => of(null) });
      return setHeader;
    };
    expect(run({ area_match: 'located' })).toHaveBeenCalledWith(
      'Deprecation',
      'true',
    );
    expect(run({})).not.toHaveBeenCalled();
  });
});
