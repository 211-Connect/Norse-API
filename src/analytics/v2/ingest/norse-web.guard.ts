import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

import { trustContextHeadersWithoutGateway } from '../analytics.config';
import { readAnalyticsContext } from '../context/analytics-context';

/**
 * Lets through only Norse's own key (gateway consumer `norse-web`), or any
 * caller when the dev switch is on. Sets `req.analyticsContext`.
 */
@Injectable()
export class NorseWebGuard implements CanActivate {
  private readonly logger = new Logger(NorseWebGuard.name);
  private readonly trustWithoutGateway: boolean;

  constructor(config: ConfigService) {
    this.trustWithoutGateway =
      trustContextHeadersWithoutGateway(config).trusted;
    if (this.trustWithoutGateway) {
      this.logger.warn(
        'ANALYTICS_TRUST_CONTEXT_HEADERS is on: POST /analytics/v2/events accepts events from any caller. Development only.',
      );
    }
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    const { context: analyticsContext } = readAnalyticsContext(
      req,
      this.trustWithoutGateway,
    );
    if (!analyticsContext.trusted) {
      throw new ForbiddenException('norse_web_only');
    }
    req.analyticsContext = analyticsContext;
    return true;
  }
}
