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
import { isEmptyValue, translateOldNames } from './old-request-names';

export const V2_LIST_QUERY_PARAMS: readonly string[] = [
  'needs',
  'not_needed',
  'unanswered',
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

const withoutEmptyValues = (query: unknown): unknown =>
  typeof query === 'object' && query !== null
    ? Object.fromEntries(
        Object.entries(query).filter(([, value]) => !isEmptyValue(value)),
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

const MISSING_CONSTRAINTS = ['isNotEmpty', 'isDefined'];

function codeOf(constraint: string): string {
  if (constraint === 'whitelistValidation') return 'unknown_parameter';
  if (MISSING_CONSTRAINTS.includes(constraint)) return 'missing';
  return 'invalid_value';
}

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

export class V2SearchQueryPipe implements PipeTransform {
  private readonly validation = new ValidationPipe({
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

  async transform(
    value: unknown,
    metadata: ArgumentMetadata,
  ): Promise<unknown> {
    const parsed: unknown = await this.validation.transform(
      translateOldNames(withoutEmptyValues(withoutUrlOnlyParams(value))),
      metadata,
    );
    return parsed instanceof V2SearchQueryDto ? withCoords(parsed) : parsed;
  }
}
