import type { Request } from 'express';

import type { AnalyticsRequestContext } from '../context/analytics-context';
import { isNorseJob } from './norse-job';

function request(
  context: Partial<AnalyticsRequestContext> | undefined,
  surfaceHeader?: string,
): Request {
  return {
    analyticsContext: context,
    get: (name: string) => (name === 'x-surface' ? surfaceHeader : undefined),
  } as unknown as Request;
}

describe('isNorseJob', () => {
  it("is true for Norse's key without x-surface", () => {
    expect(isNorseJob(request({ trusted: true }))).toBe(true);
  });

  it('is false for a visitor on Norse (x-surface sent)', () => {
    expect(isNorseJob(request({ trusted: true }, 'website'))).toBe(false);
  });

  it('is false for a partner call or a request without a context', () => {
    expect(isNorseJob(request({ trusted: false }))).toBe(false);
    expect(isNorseJob(request(undefined))).toBe(false);
  });
});
