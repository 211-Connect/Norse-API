import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { ParameterBadRequestException } from '../../common/errors/api-error';
import { repeatedSingleValueErrors } from './v2-search-query.pipe';

/**
 * Counts repeats on the raw request query. The global `ValidationPipe` runs
 * before the route pipe and turns `coords=-120,47` into `[-120, 47]`, so a
 * count in the route pipe read one `coords` as sent 2 times.
 */
@Injectable()
export class V2RepeatedParamsGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { query } = context.switchToHttp().getRequest<Request>();
    const repeated = repeatedSingleValueErrors(query);
    if (repeated.length > 0) {
      throw new ParameterBadRequestException(
        repeated.map(({ message }) => message),
        repeated,
      );
    }
    return true;
  }
}
