import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import 'reflect-metadata';
import { Controller, Module, Provider, Type } from '@nestjs/common';
import { DECORATORS } from '@nestjs/swagger/dist/constants';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { apiVersioningOptions } from 'src/common/versioning/api-version';
import { TenantConfigService } from 'src/cms-config/tenant-config.service';
import { UsageMetricsService } from 'src/metrics/usage-metrics.service';
import { V2NeedsController } from 'src/v2/search/v2-needs.controller';
import { V2SearchController } from 'src/v2/search/v2-search.controller';
import { V2SearchService } from 'src/v2/search/v2-search.service';
import { SearchEventService } from 'src/analytics/v2/events/search-event.service';

// The runtime controller carries @ApiExcludeController() so the main Swagger
// document (and the frontend SDK built from it) stays free of the draft v2
// shapes. This documentation controller is never mounted by AppModule. It
// inherits the routes and DTO metadata and switches the exclusion off for this
// standalone document only.
// `@ApiExcludeController(false)` cannot do this: the decorator appends to the
// inherited list and Swagger reads the first entry, which stays `true`. The
// subclass therefore sets its own metadata entry directly.
@Controller('search')
class DocumentedV2SearchController extends V2SearchController {}
@Controller('needs')
class DocumentedV2NeedsController extends V2NeedsController {}
for (const documented of [
  DocumentedV2SearchController,
  DocumentedV2NeedsController,
]) {
  Reflect.defineMetadata(
    DECORATORS.API_EXCLUDE_CONTROLLER,
    [false],
    documented,
  );
}

// Swagger reads metadata only. Empty stand-ins replace the services (the guards need ConfigService and an empty tenant-config stand-in),
// so no Redis, Elasticsearch, ML broker or secret is needed.
const stub = (provide: Type<unknown>): Provider => ({
  provide,
  useValue: {},
});

@Module({
  imports: [ConfigModule],
  controllers: [DocumentedV2SearchController, DocumentedV2NeedsController],
  providers: [
    stub(V2SearchService),
    stub(UsageMetricsService),
    stub(TenantConfigService),
    stub(SearchEventService),
  ],
})
class V2SearchDocumentationModule {}

const INTEGER_PARAMETERS = new Set(['page', 'limit', 'distance', 'age']);

// The shared v1 DTO describes `relevance_cutoff` for v1 (hybrid only, a fixed
// fraction). On v2 the cut uses the dynamic ladder only (ADR 0039 Decision 77).
const V2_PARAMETER_DESCRIPTIONS: Record<string, string> = {
  relevance_cutoff:
    '`on` trims low-relevance results; `off` returns the full matched set; `loose` is the list All where the tenant has two lists, else as `on`. Absent: `on`, unless the tenant setting `cutoff_window` is `off`, then `off`. On a fused search the cut keeps scores of at least 0.2 of the top score (keyword score plus 100 x cosine over the fused top 100) and never fewer than the top 20; the cut then looks at 100 results at most, and `matched_before_cutoff` is at most 100. A search that cannot be cut this way uses the dynamic ladder only (0.2 of the top score, tightened stepwise up to 0.5 when more than 1,000 results would survive). There is no `relevance_cutoff_fraction` parameter (ADR 0039 Decision 77). The fused cut does not add the need or taxonomy boost; the ladder does (Decision 58). When a cutoff applies, `hits.total` reports the kept count and `relevance_cutoff.matched_before_cutoff` keeps the original.',
};

const V2_DESCRIPTION = [
  'Draft contract of `/v2/search`, generated from the code. The main Swagger document leaves it out until the v2 ADR (ISS-2493) is accepted.',
  '',
  'Confirmed by David, 2026-11-18 (ADR 0039 Decisions 77-81):',
  '- `relevance_cutoff` uses the dynamic ladder only; there is no `relevance_cutoff_fraction` parameter.',
  '- Classification always runs; there is no `classify` parameter. `clarify` (`auto` or `never`) stays.',
  '- The need boost is on by default.',
  '- For v2 tenants, Norse-API writes tenant scorecard overrides to `sune_scorecard`.',
  "- Payload has a tenant boolean `enableV2Api` (pushed to Redis) and a search engine option `v2`, refused unless `enableV2Api` is on. Both choose the search Norse's own pages use.",
  '',
  'Changed 2026-11-25 (replaces the per-tenant gate on `/v2/search` of Decisions 81 and 91): `enableV2Api` does not gate the API. One deployment switch, `V2_SEARCH_ENABLED`, turns the route on for every tenant a key may read.',
  '',
  'Added 2026-12-22: `clarify=step` returns only the next question.',
  'Added 2026-12-23: `relevance_cutoff=loose` (the list All) for a tenant with `cutoff_window` on `evidence`.',
].join('\n');

/**
 * Three annotations come from the shared v1 query DTO, which also feeds the main
 * Swagger document and the frontend SDK, so they cannot change there:
 * - `page`, `limit`, `distance` and `age` read as `number`, while the server
 *   validates integers (`@IsInt`).
 * - `taxonomy` puts `oneOf` beside `schema`, which OpenAPI does not allow.
 * - `relevance_cutoff` carries the v1 text; v2 has its own (V2_PARAMETER_DESCRIPTIONS).
 * This pass corrects them in the v2 document only.
 */
function refineQueryParameters(document: OpenAPIObject): OpenAPIObject {
  for (const pathItem of Object.values(document.paths)) {
    for (const operation of Object.values(pathItem) as {
      parameters?: Array<Record<string, any>>;
    }[]) {
      for (const parameter of operation.parameters ?? []) {
        if (parameter.in !== 'query') continue;
        if (V2_PARAMETER_DESCRIPTIONS[parameter.name]) {
          parameter.description = V2_PARAMETER_DESCRIPTIONS[parameter.name];
        }
        if (INTEGER_PARAMETERS.has(parameter.name)) {
          parameter.schema = { ...parameter.schema, type: 'integer' };
        }
        if (parameter.oneOf) {
          parameter.schema = {
            oneOf: parameter.oneOf,
            default: parameter.schema?.default,
          };
          delete parameter.oneOf;
        }
      }
    }
  }
  return document;
}

const ANSWER_FIXTURE_DIR = join(
  __dirname,
  '../../v2/search/answer/__fixtures__',
);

const ANSWER_EXAMPLES: Record<string, { file: string; summary: string }> = {
  default: {
    file: 'switch-day-answer.default',
    summary: 'A plain search: results, intent, location, questions',
  },
  typed_place: {
    file: 'switch-day-answer.typed-place',
    summary: 'A place typed in the query sets the area',
  },
  typed_unsure: {
    file: 'switch-day-answer.typed-unsure',
    summary: 'A typed place only offered; the selected region is used',
  },
  debug_and_partial: {
    file: 'switch-day-answer.debug-partial',
    summary: 'debug=true, and a partial_results notice',
  },
  all_notices: {
    file: 'switch-day-answer.all-notices',
    summary: 'Every notice code at once',
  },
};

const NEEDS_EXAMPLE = {
  needs: [
    {
      code: 'N-HOU',
      name: 'Housing',
      needs: [{ code: 'N-HOU-02', name: 'Keeping My Home' }],
    },
  ],
};

/**
 * The answer examples are the saved answers the contract test feeds through
 * the mapper (src/v2/search/answer/__fixtures__), so an example cannot drift
 * from the code. Every answer is a JSON object at the root.
 */
function addExamples(document: OpenAPIObject): OpenAPIObject {
  const examples = Object.fromEntries(
    Object.entries(ANSWER_EXAMPLES).map(([name, { file, summary }]) => [
      name,
      {
        summary,
        value: JSON.parse(
          readFileSync(join(ANSWER_FIXTURE_DIR, `${file}.json`), 'utf8'),
        ),
      },
    ]),
  );
  const ok = (path: string, method: string) =>
    (document.paths[path] as any)[method].responses['200'].content[
      'application/json'
    ];
  ok('/v2/search', 'get').examples = examples;
  ok('/v2/search', 'post').examples = examples;
  ok('/v2/needs', 'get').example = NEEDS_EXAMPLE;
  return document;
}

/** Generate a standalone v2 search contract without external services or HTTP exposure. */
export async function createV2SearchOpenApi(): Promise<OpenAPIObject> {
  const app = await NestFactory.create(V2SearchDocumentationModule, {
    logger: false,
  });
  try {
    app.enableVersioning(apiVersioningOptions);
    const config = new DocumentBuilder()
      .setTitle('Norse API: v2 search (draft)')
      .setDescription(V2_DESCRIPTION)
      .setVersion('2.0.0-draft')
      .build();
    return addExamples(
      refineQueryParameters(SwaggerModule.createDocument(app, config)),
    );
  } finally {
    await app.close();
  }
}

export const V2_SEARCH_OPENAPI_PATH = join(
  __dirname,
  '../../../docs/openapi/v2-search.openapi.json',
);

export function serializeOpenApi(document: OpenAPIObject): string {
  return `${JSON.stringify(document, null, 2)}\n`;
}

if (require.main === module) {
  createV2SearchOpenApi()
    .then((document) =>
      writeFileSync(V2_SEARCH_OPENAPI_PATH, serializeOpenApi(document)),
    )
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
}
