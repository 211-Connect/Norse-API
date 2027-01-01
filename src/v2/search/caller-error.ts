import { ParameterBadRequestException } from '../../common/errors/api-error';
import type { HeadersDto } from 'src/common/dto/headers.dto';

const TOO_COMPLEX_TYPE = 'too_complex_to_determinize_exception';

/** Elasticsearch said the index does not exist (`hybrid_search_resources_<lang>`). */
function isIndexNotFound(error: unknown): boolean {
  const body = (error as { meta?: { body?: { error?: { type?: unknown } } } })
    ?.meta?.body;
  return body?.error?.type === 'index_not_found_exception';
}

/**
 * Elasticsearch refused to build the query because the text is too large: a
 * prefix longer than index.max_regex_length (1000), or a prefix automaton with
 * more than 1000 states (non-ASCII text reaches it under 1000 characters).
 */
function isQueryTooLarge(error: unknown): boolean {
  const err = (
    error as {
      meta?: {
        body?: {
          error?: {
            root_cause?: { type?: unknown; reason?: unknown }[];
            caused_by?: { type?: unknown };
          };
        };
      };
    }
  )?.meta?.body?.error;
  const causes = err?.root_cause;
  if (err?.caused_by?.type === TOO_COMPLEX_TYPE) return true;
  if (!Array.isArray(causes)) return false;
  return causes.some(
    (c) =>
      c?.type === TOO_COMPLEX_TYPE ||
      // Message match kept on purpose: Elasticsearch gives the prefix-length
      // and automaton-size errors only the generic `query_shard_exception`
      // type, which also covers unrelated query errors. No narrower type exists.
      (typeof c?.reason === 'string' &&
        (c.reason.includes('automaton is too large') ||
          c.reason.includes('has exceeded the allowed maximum'))),
  );
}

/**
 * An Elasticsearch failure that the caller caused becomes a 400: an unknown
 * language has no index, and a too-large query text cannot be built. Any other
 * error is rethrown unchanged.
 */
export function throwCallerError(error: unknown, headers: HeadersDto): never {
  if (isIndexNotFound(error)) {
    const message = `no search index for accept-language ${headers['accept-language']}`;
    throw ParameterBadRequestException.naming(
      'locale',
      'unsupported_value',
      message,
    );
  }
  if (isQueryTooLarge(error)) {
    const message = 'query is too long for search';
    throw new ParameterBadRequestException(message, [
      { parameter: 'query', code: 'too_long', message },
    ]);
  }
  throw error;
}
