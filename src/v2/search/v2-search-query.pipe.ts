import {
  ArgumentMetadata,
  PipeTransform,
  ValidationPipe,
} from '@nestjs/common';
import { ValidationError } from 'class-validator';
import {
  ApiErrorItem,
  ParameterBadRequestException,
} from '../../common/errors/api-error';
import { withCoords, V2SearchQueryDto } from './dto/v2-search-query.dto';
import {
  isEmptyValue,
  namedAsSent,
  translateOldNames,
} from './old-request-names';

export const V2_LIST_QUERY_PARAMS: readonly string[] = [
  'needs',
  'not_needed',
  'unanswered',
  'passed_needs',
  'taxonomy',
  'region',
];

const REJECTED_WHEN_EMPTY: readonly string[] = ['organization_name'];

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

const withoutEmptyValues = (query: unknown): unknown =>
  typeof query === 'object' && query !== null
    ? Object.fromEntries(
        Object.entries(query).filter(
          ([key, value]) =>
            REJECTED_WHEN_EMPTY.includes(key) || !isEmptyValue(value),
        ),
      )
    : query;

export function repeatedSingleValueErrors(
  query: unknown,
  listParams: readonly string[] = V2_LIST_QUERY_PARAMS,
): ApiErrorItem[] {
  if (typeof query !== 'object' || query === null) return [];
  return Object.entries(query)
    .filter(([key, value]) => Array.isArray(value) && !listParams.includes(key))
    .map(([key, value]) => ({
      parameter: key,
      code: 'repeated',
      message: `${key} was sent ${(value as unknown[]).length} times; send it once`,
    }));
}

const CONSTRAINT_CODES: Record<string, string> = {
  whitelistValidation: 'unknown_parameter',
  isNotEmpty: 'missing',
  isDefined: 'missing',
  isQueryWithinMaxLength: 'too_long',
  maxLength: 'too_long',
};

const codeOf = (constraint: string): string =>
  CONSTRAINT_CODES[constraint] ?? 'invalid_value';

export function validationErrorItems(
  errors: ValidationError[],
  parent = '',
): ApiErrorItem[] {
  return errors.flatMap((error) => {
    const parameter = parent ? `${parent}.${error.property}` : error.property;
    const own = Object.entries(error.constraints ?? {}).map(
      ([constraint, message]) => ({
        parameter,
        code: codeOf(constraint),
        message,
      }),
    );
    return [...own, ...validationErrorItems(error.children ?? [], parameter)];
  });
}

const strictValidationPipe = (): ValidationPipe =>
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
    stopAtFirstError: true,
    exceptionFactory: (errors) => {
      const items = validationErrorItems(errors);
      return new ParameterBadRequestException(
        items.map((item) => item.message),
        items,
      );
    },
  });

export const v2SearchBodyPipe = strictValidationPipe();

export class V2SearchQueryPipe implements PipeTransform {
  private readonly validation = strictValidationPipe();

  async transform(
    value: unknown,
    metadata: ArgumentMetadata,
  ): Promise<unknown> {
    const sent = withoutEmptyValues(withoutUrlOnlyParams(value));
    const parsed: unknown = await this.validation
      .transform(translateOldNames(sent), metadata)
      .catch((error: unknown) => {
        throw namedAsSent(error, sent);
      });
    return parsed instanceof V2SearchQueryDto ? withCoords(parsed) : parsed;
  }
}
