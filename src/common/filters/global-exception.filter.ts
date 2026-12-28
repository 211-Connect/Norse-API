import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { apiErrorsOf, ApiErrorItem } from 'src/common/errors/api-error';
import { requestPathForLog } from 'src/common/lib/request-path';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);
  private readonly securityLogger = new Logger('SecurityMonitor');

  private detectSuspiciousPatterns(url: string): boolean {
    const suspiciousPatterns = [
      /(\bSELECT\b|\bUNION\b|\bINSERT\b|\bUPDATE\b|\bDELETE\b|\bDROP\b)/i,
      /(\bCAST\b.*\bAS\b|\bEXEC\b|\bEXECUTE\b)/i,
      /(--|\/\*|\*\/|;)/,
      /(\bOR\b.*=.*|\bAND\b.*=.*)/i,
      /(\|\|.*\(.*\))/,
    ];

    return suspiciousPatterns.some((pattern) => pattern.test(url));
  }

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse();
    const req = ctx.getRequest();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const message =
      exception instanceof HttpException
        ? ((exception.getResponse() as any)?.message ?? exception.message)
        : 'Internal server error';

    const url = req?.originalUrl || '';
    const path = req ? requestPathForLog(req) : '';
    if (this.detectSuspiciousPatterns(url)) {
      this.securityLogger.warn(
        `Potential injection attempt detected: ${req?.method} ${path} - Status: ${status}`,
        {
          tenant: req?.tenantId,
          method: req?.method,
          userAgent: req?.headers?.['user-agent'],
          urlLength: url.length,
        },
      );
    }

    if (status >= 500) {
      this.logger.error(
        `${req?.method} ${path} - ${status} - ${message}`,
        exception instanceof Error ? exception.stack : exception,
      );
    } else if (
      status === 404 &&
      req?.method === 'GET' &&
      // ISS-2496: `/resource/...` or `/v1/resource/...`.
      /^(\/v\d+)?\/resource\//.test(req.originalUrl)
    ) {
      this.logger.debug(`${req?.method} ${path} - ${status} - ${message}`);
    } else {
      this.logger.warn(`${req?.method} ${path} - ${status} - ${message}`);
    }

    const errors: ApiErrorItem[] =
      apiErrorsOf(exception) ??
      [message].flat().map((text) => ({
        parameter: null,
        code: (HttpStatus[status] ?? 'error').toLowerCase(),
        message: String(text),
      }));

    const payload = {
      status,
      message,
      errors,
      path: req?.originalUrl,
      method: req?.method,
      tenant: req?.tenantId,
    };

    res.status(status).json(payload);
  }
}
