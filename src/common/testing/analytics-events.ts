export const INGEST_TEST_TENANT = 'bad518d2-c4f3-4e41-9692-17b48f2f384e';

/**
 * A valid cache-hit search as Norse posts it (SearchCacheHitInputDto),
 * without the server-owned ts and consumerId.
 */
export function cacheHitSearchEvent(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    event: 'search',
    eventId: '01a2ee42-cddc-7dde-a1dd-0ba00ab4946b',
    eventVersion: 1,
    searchId: '01a2ee42-cddc-7dde-a1dd-0ba00ab4946b',
    sessionId: '7b20e1d94c5a4f0e8d3b2a1c9e8f7d6a',
    tenantId: INGEST_TEST_TENANT,
    surface: 'website',
    servedFrom: 'norse_cache',
    resultsFromSearchId: '01a2ee3d-4f9c-7b65-86e8-a67220e5cf56',
    page: 1,
    limit: 25,
    apiVersion: 'v1',
    engine: 'classic',
    modelVersion: null,
    rulesVersion: null,
    queryType: 'text',
    query: 'food pantry',
    locale: 'es',
    limitedLocale: null,
    request: null,
    needs: [],
    urgency: null,
    questions: [],
    filters: null,
    weakMatch: null,
    results: ['sal-1', 'sal-2'],
    resultCount: 2,
    coordinates: [-120.5059, 46.6021],
    distance: 10,
    ...overrides,
  };
}
