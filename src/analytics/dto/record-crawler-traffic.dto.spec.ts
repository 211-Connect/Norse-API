import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { CrawlerTrafficBucketDto } from './record-crawler-traffic.dto';

function errorsOf(overrides: Record<string, unknown>): string[] {
  const bucket = plainToInstance(CrawlerTrafficBucketDto, {
    hour: '2026-12-10T11:00:00.000Z',
    crawler: 'AHREFS_CRAWLER',
    outcome: 'blocked',
    classification: 'seo',
    count: 1,
    ...overrides,
  });
  return validateSync(bucket).map((error) => error.property);
}

describe('CrawlerTrafficBucketDto', () => {
  it.each([
    'AHREFS_CRAWLER',
    '',
    'CATEGORY:SEARCH_ENGINE',
    'Some-New.Bot',
    'x'.repeat(64),
  ])('accepts the crawler name %j', (crawler) => {
    expect(errorsOf({ crawler })).toEqual([]);
  });

  it.each(['Some Bot', 'BOT\n', 'BOTÉ', 'x'.repeat(65)])(
    'rejects the crawler name %j',
    (crawler) => {
      expect(errorsOf({ crawler })).toEqual(['crawler']);
    },
  );

  it('rejects the retired shed outcome', () => {
    expect(errorsOf({ outcome: 'shed' })).toEqual(['outcome']);
  });
});
