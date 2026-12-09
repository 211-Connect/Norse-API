import { Injectable, Logger, NestMiddleware } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NextFunction, Request, Response } from 'express';

import { readAnalyticsContext } from './analytics-context';

/**
 * Sets `req.analyticsContext` (ISS-2921) on the search and resource routes.
 * Never rejects a request: a header that fails its check becomes null and is
 * logged at debug level.
 */
@Injectable()
export class AnalyticsContextMiddleware implements NestMiddleware {
  private readonly logger = new Logger(AnalyticsContextMiddleware.name);
  private readonly trustWithoutGateway: boolean;

  constructor(config: ConfigService) {
    const requested =
      config.get<boolean>('analytics.trustContextHeaders') ?? false;
    // Deployed images run with NODE_ENV=production and always sit behind the
    // gateway, so the switch only works in local development.
    const development = process.env.NODE_ENV === 'development';
    this.trustWithoutGateway = requested && development;
    if (this.trustWithoutGateway) {
      this.logger.warn(
        'ANALYTICS_TRUST_CONTEXT_HEADERS is on: Norse context headers are trusted from any caller. Development only.',
      );
    } else if (requested) {
      this.logger.warn(
        'ANALYTICS_TRUST_CONTEXT_HEADERS is ignored: it works only with NODE_ENV=development.',
      );
    }
  }

  use(req: Request, _res: Response, next: NextFunction): void {
    const { context, invalid } = readAnalyticsContext(
      req,
      this.trustWithoutGateway,
    );
    req.analyticsContext = context;
    if (invalid.length) {
      this.logger.debug(
        `Analytics context headers ignored (invalid): ${invalid.join(', ')}`,
      );
    }
    next();
  }
}
