import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

/**
 * Until Norse-API keys carry per-route permissions (ISS-3025), a gateway caller of the lineage
 * routes must be on LINEAGE_ALLOWED_CALLERS (gateway external ids, comma-separated): the routes
 * expose staging ids, source tables and raw source values. A request with no gateway identity
 * reached Norse-API directly and already passed InternalApiGuard. An empty list refuses every
 * gateway caller (fails closed).
 */
@Injectable()
export class LineageCallerGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    const principal = request.gatewayPrincipal;
    if (!principal) return true;
    const allowed = this.config.get<string[]>('lineage.allowedCallers') ?? [];
    if (allowed.includes(principal.externalId)) return true;
    throw new ForbiddenException('This caller may not read lineage');
  }
}
