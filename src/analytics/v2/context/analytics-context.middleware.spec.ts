import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type { Request, Response } from 'express';

import { AnalyticsContextMiddleware } from './analytics-context.middleware';

describe('AnalyticsContextMiddleware', () => {
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  const build = async (trustContextHeaders?: boolean) => {
    const moduleRef = await Test.createTestingModule({
      providers: [
        AnalyticsContextMiddleware,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) =>
              key === 'analytics.trustContextHeaders'
                ? trustContextHeaders
                : undefined,
            ),
          },
        },
      ],
    }).compile();
    return moduleRef.get(AnalyticsContextMiddleware);
  };

  const run = (
    middleware: AnalyticsContextMiddleware,
    headers: Record<string, string>,
  ) => {
    const lower = Object.fromEntries(
      Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
    );
    const request = {
      get: (name: string) => lower[name.toLowerCase()],
    } as Request;
    const next = jest.fn();
    middleware.use(request, {} as Response, next);
    expect(next).toHaveBeenCalledTimes(1);
    return request.analyticsContext;
  };

  it('sets req.analyticsContext and never blocks', async () => {
    const middleware = await build();
    expect(
      run(middleware, {
        'x-connect211-consumer': 'norse-web',
        'x-rank': 'bad',
      }),
    ).toMatchObject({ trusted: true, surface: 'website', rank: null });
  });

  it('the dev switch works with NODE_ENV=development', async () => {
    process.env.NODE_ENV = 'development';
    const middleware = await build(true);
    expect(run(middleware, { 'x-surface': 'widget' })).toMatchObject({
      trusted: true,
      surface: 'widget',
    });
  });

  it.each([['production'], ['test'], [undefined]])(
    'the dev switch is ignored with NODE_ENV=%s',
    async (nodeEnv) => {
      if (nodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = nodeEnv;
      }
      const middleware = await build(true);
      expect(run(middleware, { 'x-surface': 'widget' })).toMatchObject({
        trusted: false,
        surface: 'api',
      });
    },
  );
});
