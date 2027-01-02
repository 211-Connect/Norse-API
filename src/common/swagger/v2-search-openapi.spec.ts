// `@arcjet/nest` ships ESM only; the guard decorator only needs the token.
jest.mock('@arcjet/nest', () => ({ ARCJET: 'ARCJET' }));

import { readFileSync } from 'fs';
import {
  V2_SEARCH_OPENAPI_PATH,
  createV2SearchOpenApi,
  serializeOpenApi,
} from './v2-search-openapi';

describe('v2 search OpenAPI', () => {
  it('names what a gateway client needs on the need list and can get from the pins', async () => {
    const doc = await createV2SearchOpenApi();
    const needs = doc.paths['/v2/needs'].get;
    expect(needs.parameters).toContainEqual(
      expect.objectContaining({
        in: 'header',
        name: 'x-tenant-id',
        required: true,
      }),
    );
    expect(JSON.stringify(needs.responses['400'])).toContain(
      'tenant_target_required',
    );
    const pins = JSON.stringify(
      doc.paths['/v2/search/pins'].get.responses['503'],
    );
    expect(pins).toContain('need list');
    expect(pins).toContain('permissions_unavailable');
  });

  it('holds the v2 search routes, their parameters and their errors', async () => {
    const doc = await createV2SearchOpenApi();
    expect(Object.keys(doc.paths).sort()).toEqual([
      '/v2/needs',
      '/v2/search',
      '/v2/search/pins',
    ]);
    expect(Object.keys(doc.paths['/v2/search']).sort()).toEqual([
      'get',
      'post',
    ]);
    expect(Object.keys(doc.paths['/v2/search/pins'])).toEqual(['get']);
    const get = doc.paths['/v2/search'].get;
    expect(Object.keys(get.responses)).toEqual(
      expect.arrayContaining(['200', '400', '404']),
    );
    // One global switch is the only reason for the 404; no tenant gate.
    for (const operation of [
      get,
      doc.paths['/v2/search'].post,
      doc.paths['/v2/search/pins'].get,
    ]) {
      expect(operation.responses['404']).toEqual({
        description:
          'The route looks absent: the `V2_SEARCH_ENABLED` flag is not `true`.',
      });
    }
    const names = get.parameters.map(
      (p: unknown) => (p as { name: string }).name,
    );
    expect(names).toEqual(
      expect.arrayContaining([
        'needs',
        'passed_needs',
        'urgency',
        'clarify',
        'tenant_id',
        'locale',
      ]),
    );
    // classify is always on: no request parameter (Lucas 2026-11-18).
    expect(names).not.toContain('classify');
    expect(names).not.toContain('relevance_cutoff_fraction');
    const cutoff = get.parameters.find(
      (p: unknown) => (p as { name: string }).name === 'relevance_cutoff',
    ) as { description: string };
    expect(cutoff.description).toContain('the list Best');
    expect(cutoff.description).not.toContain('query_type');
    expect(doc.info.description).toContain('enableV2Api');
    expect(get.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'limit',
          schema: expect.objectContaining({
            type: 'integer',
            minimum: 1,
            maximum: 300,
          }),
        }),
        expect.objectContaining({ name: 'tenant_id', required: true }),
        expect.objectContaining({ name: 'locale', required: true }),
      ]),
    );
  });

  it('does not promise 200 for a later page when classification or embedding fails', async () => {
    const doc = await createV2SearchOpenApi();
    for (const method of ['get', 'post']) {
      const ok = doc.paths['/v2/search'][method].responses['200'];
      expect((ok as { description: string }).description).toContain(
        'When the classification or the embedding fails, a later page answers 503, unless',
      );
    }
  });

  it('states the query cap, the strict locale and the nullable answer option', async () => {
    const doc = await createV2SearchOpenApi();
    const get = doc.paths['/v2/search'].get;
    const param = (name: string): any =>
      get.parameters.find((p: any) => p.name === name);
    expect(param('query').schema.maxLength).toBe(500);
    expect(param('locale').required).toBe(true);
    expect(param('locale').description).toContain('Exactly one');
    expect((get.responses['400'] as any).description).toContain(
      '500 characters',
    );
    const option = (doc.components.schemas.V2QuestionOptionDto as any)
      .properties;
    expect(option.parameter.nullable).toBe(true);
    expect(option.value.nullable).toBe(true);
  });

  it('types a place as a region type, an address, or empty for sent coords', async () => {
    const doc = await createV2SearchOpenApi();
    const place = (doc.components.schemas.V2PlaceDto as any).properties;
    expect(place.type.enum).toEqual([
      'place',
      'county',
      'zip',
      'state',
      'address',
      '',
    ]);
    const names = doc.paths['/v2/search'].get.parameters.map(
      (p: any) => p.name,
    );
    expect(names).not.toContain('questions');
  });

  it('names the servers, the API key and the gateway errors in the committed file', () => {
    const doc = JSON.parse(readFileSync(V2_SEARCH_OPENAPI_PATH, 'utf8'));
    expect(doc.servers.map((server: { url: string }) => server.url)).toEqual([
      'https://services.c211.io/norse-api',
      'https://dev-services.c211.io/norse-api',
    ]);
    expect(doc.components.securitySchemes['X-API-Key']).toEqual(
      expect.objectContaining({
        type: 'apiKey',
        in: 'header',
        name: 'X-API-Key',
      }),
    );
    const operations = Object.entries(doc.paths).flatMap(([path, item]) =>
      Object.entries(item as Record<string, any>).map(
        ([method, operation]) => ({ route: `${method} ${path}`, operation }),
      ),
    );
    expect(operations.length).toBeGreaterThan(0);
    for (const { route, operation } of operations) {
      expect({ route, security: operation.security }).toEqual({
        route,
        security: [{ 'X-API-Key': [] }],
      });
      expect({ route, statuses: Object.keys(operation.responses) }).toEqual({
        route,
        statuses: expect.arrayContaining(['401', '403', '429', '503']),
      });
    }
  });

  it('matches the committed file docs/openapi/v2-search.openapi.json', async () => {
    const doc = await createV2SearchOpenApi();
    expect(readFileSync(V2_SEARCH_OPENAPI_PATH, 'utf8')).toBe(
      serializeOpenApi(doc),
    );
  });
});
