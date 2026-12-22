import { BadRequestException } from '@nestjs/common';

export interface ApiErrorItem {
  parameter: string | null;
  code: string;
  message: string;
}

export class ParameterBadRequestException extends BadRequestException {
  constructor(message: string | string[], errors: ApiErrorItem[]) {
    super({ statusCode: 400, message, error: 'Bad Request', errors });
  }

  static unsupported(parameter: string, message: string) {
    return new ParameterBadRequestException(message, [
      { parameter, code: 'unsupported_value', message },
    ]);
  }
}

export function apiErrorsOf(exception: unknown): ApiErrorItem[] | undefined {
  const body = (exception as { getResponse?: () => unknown })?.getResponse?.();
  const errors = (body as { errors?: unknown } | undefined)?.errors;
  return Array.isArray(errors) ? (errors as ApiErrorItem[]) : undefined;
}
