import { applyDecorators } from '@nestjs/common';
import { ApiResponse, ApiSecurity, DocumentBuilder } from '@nestjs/swagger';

export const GATEWAY_SERVERS = [
  { url: 'https://services.c211.io/norse-api', description: 'Production' },
  { url: 'https://dev-services.c211.io/norse-api', description: 'Development' },
];

const API_KEY_SCHEME = 'X-API-Key';

export const GATEWAY_UNAVAILABLE =
  'The gateway answers 503 with an empty body when it cannot check the key. Norse-API answers 503 `permissions_unavailable` when it cannot read the permissions of the key.';

export const ApiGatewayAccess = () =>
  applyDecorators(
    ApiSecurity(API_KEY_SCHEME),
    ApiResponse({
      status: 401,
      description:
        'The `X-API-Key` header is absent, or the key is unknown, disabled or expired. The gateway answers with an empty body.',
    }),
    ApiResponse({
      status: 403,
      description:
        'The key has no permission to call Norse-API (empty body), or no permission for the tenant (body with `message` `tenant_scope_denied`). A `GET` needs the read permission of the tenant, a `POST` the write permission.',
    }),
    ApiResponse({
      status: 429,
      description:
        'The key is over its rate limit or usage limit. The gateway answers with an empty body and no `Retry-After` header.',
    }),
    ApiResponse({ status: 503, description: GATEWAY_UNAVAILABLE }),
  );

export const withGatewayAccess = (builder: DocumentBuilder) =>
  GATEWAY_SERVERS.reduce(
    (config, { url, description }) => config.addServer(url, description),
    builder,
  ).addApiKey(
    {
      type: 'apiKey',
      in: 'header',
      name: API_KEY_SCHEME,
      description:
        'The API key of the caller. Send it on every request to the gateway. The gateway checks it and does not pass it on.',
    },
    API_KEY_SCHEME,
  );
