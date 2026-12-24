import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable } from 'rxjs';

/**
 * `area_match` (search query) and a printable directory's
 * `defaultQueryConfig.areaMatch` (request body) are accepted but ignored —
 * see docs/area-search.md. A request that sends either gets
 * `Deprecation: true` (RFC 9745), so callers can find and drop them.
 */
@Injectable()
export class AreaMatchDeprecationInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http') {
      const http = context.switchToHttp();
      if (sendsAreaMatch(http.getRequest<Request>())) {
        http.getResponse<Response>().setHeader('Deprecation', 'true');
      }
    }
    return next.handle();
  }
}

export function sendsAreaMatch(request: Partial<Request>): boolean {
  const query = request.query as Record<string, unknown> | undefined;
  if (query?.area_match !== undefined) return true;
  const body = request.body as
    { defaultQueryConfig?: { areaMatch?: unknown } | null } | undefined;
  const areaMatch = body?.defaultQueryConfig?.areaMatch;
  return areaMatch !== undefined && areaMatch !== null;
}
