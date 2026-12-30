import { BadRequestException } from '@nestjs/common';
import { getIndexName } from './lib/utils';
import { languageIndexSuffix, SUPPORTED_LANGUAGES } from './locales';
import {
  PLATFORM_LOCALES,
  resolveLocale,
} from '../metrics/usage-metrics.service';

const indexFor = (header: string) =>
  getIndexName(
    { 'x-tenant-id': 't', 'accept-language': header },
    'resources',
  ).replace('t-resources_', '');

const spellings = (code: string) => [
  code,
  code.toUpperCase(),
  code.replace('-', '_'),
  `${code},en;q=0.5`,
];

describe('one language rule for search and metrics', () => {
  it.each(SUPPORTED_LANGUAGES.flatMap(spellings))(
    '%s names the same language in both indexes and the metric',
    (header) => {
      const suffix = languageIndexSuffix(header);

      expect(indexFor(header)).toBe(suffix);
      expect(resolveLocale(header)).toBe(suffix.split('_')[0]);
    },
  );

  it.each(['*', '_all', 'e*'])(
    'getIndexName refuses %p instead of naming an index pattern',
    (header) => {
      expect(() => indexFor(header)).toThrow(BadRequestException);
    },
  );
});

it('the metric knows every supported language and the CMS-only ones', () => {
  expect([...PLATFORM_LOCALES].sort()).toEqual(
    [
      ...new Set(SUPPORTED_LANGUAGES.map((code) => code.split('-')[0])),
      'fi',
      'km',
      'lo',
      'mww',
      'or',
    ].sort(),
  );
});
