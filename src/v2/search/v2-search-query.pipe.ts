import {
  ArgumentMetadata,
  BadRequestException,
  PipeTransform,
  ValidationPipe,
} from '@nestjs/common';

export const V2_LIST_QUERY_PARAMS: readonly string[] = [
  'needs',
  'passed_needs',
  'taxonomy',
  'region',
];

export const V2_URL_ONLY_QUERY_PARAMS: readonly string[] = [
  'tenant_id',
  'locale',
  'location',
];

const withoutUrlOnlyParams = (query: unknown): unknown =>
  typeof query === 'object' && query !== null
    ? Object.fromEntries(
        Object.entries(query).filter(
          ([key]) => !V2_URL_ONLY_QUERY_PARAMS.includes(key),
        ),
      )
    : query;

export function repeatedSingleValueMessages(
  query: unknown,
  listParams: readonly string[] = V2_LIST_QUERY_PARAMS,
): string[] {
  if (typeof query !== 'object' || query === null) return [];
  return Object.entries(query)
    .filter(([key, value]) => Array.isArray(value) && !listParams.includes(key))
    .map(
      ([key, value]) =>
        `${key} was sent ${(value as unknown[]).length} times; send it once`,
    );
}

export class V2SearchQueryPipe implements PipeTransform {
  private readonly validation = new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    stopAtFirstError: true,
  });

  transform(value: unknown, metadata: ArgumentMetadata): Promise<unknown> {
    const repeated = repeatedSingleValueMessages(value);
    if (repeated.length > 0) {
      throw new BadRequestException({
        statusCode: 400,
        message: repeated,
        error: 'Bad Request',
      });
    }
    return this.validation.transform(withoutUrlOnlyParams(value), metadata);
  }
}
