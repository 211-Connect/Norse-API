import type { Request } from 'express';

import {
  AnalyticsRequestContext,
  readAnalyticsContext,
} from './analytics-context';

const SEARCH_ID = '01936f3c-8a5e-7b1c-9d2e-3f4a5b6c7d8e';
const PARENT_ID = '01936f3c-8a5e-7b1c-9d2e-3f4a5b6c7d8f';
const WEBSITE_ID = '3c1f9a2b-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const V4_UUID = '9b2f6c1e-3a4d-4e5f-8a6b-7c8d9e0f1a2b';

/** Every header Norse sends, plus the navigation headers. */
const NORSE_HEADERS: Record<string, string> = {
  'x-session-id': '9c1e4b7a2f3d4e8b9a1c6d5e0f7a2b3c',
  'x-surface': 'widget',
  'x-widget-id': 'yakima%20caf%C3%A9',
  'x-website-id': WEBSITE_ID,
  'x-utm-source': 'caf%C3%A9',
  'x-referrer-host': 'www.google.com',
  'x-bot-verdict': 'allow',
  'x-user-coords': '-120.5059,46.6021',
  'x-entry': 'topic_card',
  'x-search-id': SEARCH_ID,
  'x-rank': '3',
  'x-parent-request-id': PARENT_ID,
  'x-refinement-type': 'next_page',
};

function req(headers: Record<string, string>): Pick<Request, 'get'> {
  const lower = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]),
  );
  return { get: (name: string) => lower[name.toLowerCase()] } as Pick<
    Request,
    'get'
  >;
}

const read = (headers: Record<string, string>, trust = false) =>
  readAnalyticsContext(req(headers), trust);

describe('readAnalyticsContext', () => {
  it('norse-web: reads every header', () => {
    const { context, invalid } = read({
      ...NORSE_HEADERS,
      'x-connect211-consumer': 'norse-web',
    });
    expect(invalid).toEqual([]);
    expect(context).toEqual<AnalyticsRequestContext>({
      consumerId: 'norse-web',
      trusted: true,
      surface: 'widget',
      widgetId: 'yakima café',
      sessionId: '9c1e4b7a2f3d4e8b9a1c6d5e0f7a2b3c',
      websiteId: WEBSITE_ID,
      utmSource: 'café',
      referrerHost: 'www.google.com',
      botVerdict: 'allow',
      userCoords: [-120.51, 46.6],
      entry: 'topic_card',
      searchId: SEARCH_ID,
      rank: 3,
      parentRequestId: PARENT_ID,
      refinementType: 'next_page',
    });
  });

  it('a partner sending the same headers is recorded as api with its own consumer', () => {
    const { context } = read({
      ...NORSE_HEADERS,
      'x-connect211-consumer': 'org-care-coord-app',
    });
    expect(context).toMatchObject({
      consumerId: 'org-care-coord-app',
      trusted: false,
      surface: 'api',
      widgetId: null,
      sessionId: null,
      websiteId: null,
      utmSource: null,
      referrerHost: null,
      botVerdict: null,
      userCoords: null,
      entry: null,
    });
  });

  it('a partner keeps its navigation headers (x-search-id on a resource call)', () => {
    const { context } = read({
      ...NORSE_HEADERS,
      'x-connect211-consumer': 'org-care-coord-app',
    });
    expect(context).toMatchObject({
      searchId: SEARCH_ID,
      rank: 3,
      parentRequestId: PARENT_ID,
      refinementType: 'next_page',
    });
  });

  it('no gateway consumer: api, Norse headers ignored', () => {
    const { context } = read(NORSE_HEADERS);
    expect(context).toMatchObject({
      consumerId: null,
      trusted: false,
      surface: 'api',
      sessionId: null,
    });
  });

  it('the consumer must be exactly norse-web', () => {
    for (const consumer of ['Norse-Web', 'norse-web-2', 'norse']) {
      const { context } = read({
        ...NORSE_HEADERS,
        'x-connect211-consumer': consumer,
      });
      expect(context.trusted).toBe(false);
    }
  });

  it('dev switch: trusts Norse headers without the gateway', () => {
    const { context } = read(NORSE_HEADERS, true);
    expect(context).toMatchObject({
      consumerId: null,
      trusted: true,
      surface: 'widget',
      sessionId: '9c1e4b7a2f3d4e8b9a1c6d5e0f7a2b3c',
    });
  });

  it('norse-web with no headers: website, everything else null', () => {
    const { context, invalid } = read({ 'x-connect211-consumer': 'norse-web' });
    expect(invalid).toEqual([]);
    expect(context).toEqual<AnalyticsRequestContext>({
      consumerId: 'norse-web',
      trusted: true,
      surface: 'website',
      widgetId: null,
      sessionId: null,
      websiteId: null,
      utmSource: null,
      referrerHost: null,
      botVerdict: null,
      userCoords: null,
      entry: null,
      searchId: null,
      rank: null,
      parentRequestId: null,
      refinementType: null,
    });
  });

  describe('invalid values become null and are listed', () => {
    const cases: [string, string][] = [
      ['x-surface', 'api'],
      ['x-surface', 'app'],
      ['x-session-id', 'x'.repeat(129)],
      ['x-widget-id', '%E0%A4%A'],
      ['x-widget-id', 'x'.repeat(129)],
      ['x-widget-id', 'a%00b'],
      ['x-website-id', 'not-a-uuid'],
      ['x-utm-source', '%E0%A4%A'],
      ['x-utm-source', encodeURIComponent('x'.repeat(101))],
      ['x-utm-source', 'a%00b'],
      ['x-referrer-host', 'https://www.google.com/search'],
      ['x-referrer-host', 'google.com:443'],
      ['x-referrer-host', 'bad host'],
      ['x-referrer-host', '[::1]'],
      ['x-referrer-host', '192.168.0.1'],
      ['x-referrer-host', '10.0.0.5'],
      ['x-referrer-host', 'x'.repeat(254)],
      ['x-bot-verdict', 'maybe'],
      ['x-user-coords', '46.6,-200'],
      ['x-user-coords', '-120.5'],
      ['x-user-coords', '-120.5, 46.6'],
      ['x-user-coords', '1e2,3'],
      ['x-search-id', V4_UUID],
      ['x-search-id', 'abc'],
      ['x-parent-request-id', V4_UUID],
      ['x-rank', '0'],
      ['x-rank', '-1'],
      ['x-rank', '1.5'],
      ['x-rank', '3abc'],
      ['x-rank', '2147483648'],
      ['x-refinement-type', 'sort'],
      ['x-entry', 'search'],
      ['x-entry', 'Search_Card'],
    ];
    it.each(cases)('%s: %s', (name, value) => {
      const { context, invalid } = read({
        'x-connect211-consumer': 'norse-web',
        [name]: value,
      });
      expect(invalid).toEqual([name]);
      if (name === 'x-surface') {
        expect(context.surface).toBe('website');
      } else {
        const values = Object.values(context);
        expect(values).not.toContain(value);
      }
    });
  });

  it('reads every entry point', () => {
    for (const entry of ['search_card', 'topic_card', 'deep_link']) {
      const { context } = read({
        'x-connect211-consumer': 'norse-web',
        'x-entry': entry,
      });
      expect(context.entry).toBe(entry);
    }
  });

  it('decodes utm_source the way Norse encodes it', () => {
    for (const value of ['sms', 'café', '50%off', ' spaced ', 'a b\r\nc']) {
      const { context } = read({
        'x-connect211-consumer': 'norse-web',
        'x-utm-source': encodeURIComponent(value),
      });
      expect(context.utmSource).toBe(value.trim());
    }
  });

  it('lower-cases ids and hosts; rank at the int4 limit passes', () => {
    const { context } = read({
      'x-connect211-consumer': 'norse-web',
      'x-search-id': SEARCH_ID.toUpperCase(),
      'x-website-id': WEBSITE_ID.toUpperCase(),
      'x-referrer-host': 'WWW.My_Site.COM',
      'x-rank': '2147483647',
    });
    expect(context).toMatchObject({
      searchId: SEARCH_ID,
      websiteId: WEBSITE_ID,
      referrerHost: 'www.my_site.com',
      rank: 2147483647,
    });
  });

  it('an empty or blank header is missing, not invalid', () => {
    const { context, invalid } = read({
      'x-connect211-consumer': 'norse-web',
      'x-session-id': '   ',
      'x-rank': '',
    });
    expect(invalid).toEqual([]);
    expect(context.sessionId).toBeNull();
    expect(context.rank).toBeNull();
  });
});
