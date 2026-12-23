import { contractClassFor } from './contract-class';
import { contractErrors } from './contract-errors';
import { fixture } from './testing/contract-fixtures';

/** The violations of a payload against the class contractClassFor picks for it. */
function errorsOf(payload: Record<string, unknown>): string[] {
  const cls = contractClassFor(payload);
  if (!cls) return ['no contract class'];
  return contractErrors(cls, payload);
}
const isValid = (payload: Record<string, unknown>) =>
  errorsOf(payload).length === 0;

const BROWSER_FIXTURES = [
  'resource_viewed.search-card',
  'phone_click.search-card',
  'favorite_add_to_list',
  'language_switch',
  'callout_click',
  'search_step.confirmed',
  'search_step.prediction-failed',
  'visit_link',
];

describe('browser events contract', () => {
  describe('header', () => {
    it.each(BROWSER_FIXTURES)(
      '%s needs sessionId, clientTs and locale',
      (name) => {
        for (const field of ['sessionId', 'clientTs', 'locale']) {
          const payload = fixture(name);
          delete payload[field];
          expect(isValid(payload)).toBe(false);
          expect(isValid({ ...fixture(name), [field]: null })).toBe(false);
        }
      },
    );

    it.each(BROWSER_FIXTURES)('%s has surface website only', (name) => {
      expect(isValid({ ...fixture(name), surface: 'api' })).toBe(false);
      expect(isValid({ ...fixture(name), surface: 'widget' })).toBe(false);
    });

    it('a malformed locale or clientTs', () => {
      const viewed = () => fixture('resource_viewed.search-card');
      for (const locale of [
        'EN',
        'es-MX',
        'es-mx',
        'zh-Hant',
        'e',
        'engl',
        'e1',
      ]) {
        expect(isValid({ ...viewed(), locale })).toBe(false);
      }
      // As Norse's analyticsLocale() gives it: a script is kept.
      for (const locale of ['en', 'yue', 'zh-hant', 'zh-hans']) {
        expect(isValid({ ...viewed(), locale })).toBe(true);
      }
      for (const clientTs of ['2027-01-07', '2027-02-30T10:00:00Z', 'now']) {
        expect(isValid({ ...viewed(), clientTs })).toBe(false);
      }
    });

    it('websiteId and userPlace may be null or left out', () => {
      const payload = fixture('resource_viewed.search-card');
      expect(isValid({ ...payload, websiteId: null, userPlace: null })).toBe(
        true,
      );
      delete payload.websiteId;
      delete payload.userPlace;
      expect(isValid(payload)).toBe(true);
    });

    it('visit_link carries no userPlace', () => {
      expect(
        isValid({ ...fixture('visit_link'), userPlace: { zip: '98902' } }),
      ).toBe(false);
    });

    it('userCoordinates, which Norse sends, is not stored', () => {
      expect(
        isValid({
          ...fixture('resource_viewed.search-card'),
          userCoordinates: [-120.51, 46.6],
        }),
      ).toBe(false);
    });
  });

  describe('resource interactions', () => {
    it('a rank needs its searchId', () => {
      const click = fixture('phone_click.search-card');
      expect(isValid({ ...click, searchId: null })).toBe(false);
      expect(isValid({ ...click, searchId: null, rank: null })).toBe(true);
      expect(isValid({ ...click, rank: null })).toBe(true);
    });

    it('resource_viewed needs an entry and has no placement', () => {
      const viewed = fixture('resource_viewed.search-card');
      expect(isValid({ ...viewed, entry: 'deep_link' })).toBe(false);
      expect(isValid({ ...viewed, entry: null })).toBe(false);
      expect(isValid({ ...viewed, placement: 'search_card' })).toBe(false);
      for (const entry of ['topic_card', 'shared', 'external', 'direct']) {
        expect(isValid({ ...viewed, entry })).toBe(true);
      }
    });

    it('a click needs a placement and has no entry', () => {
      const click = fixture('phone_click.search-card');
      expect(isValid({ ...click, placement: 'map' })).toBe(false);
      expect(isValid({ ...click, placement: null })).toBe(false);
      expect(isValid({ ...click, entry: 'search_card' })).toBe(false);
    });

    it('only favorite_add_to_list has a favoriteListId, and needs it', () => {
      expect(
        isValid({ ...fixture('phone_click.search-card'), favoriteListId: '1' }),
      ).toBe(false);
      const favorite = fixture('favorite_add_to_list');
      delete favorite.favoriteListId;
      expect(isValid(favorite)).toBe(false);
    });

    it('a missing serviceAtLocationId', () => {
      const click = fixture('phone_click.search-card');
      delete click.serviceAtLocationId;
      expect(isValid(click)).toBe(false);
    });
  });

  describe('ui events', () => {
    it('each event carries only its own field', () => {
      expect(
        isValid({ ...fixture('safe_exit_click'), destinationLanguage: 'es' }),
      ).toBe(false);
      expect(isValid({ ...fixture('callout_click'), title: 'Food' })).toBe(
        false,
      );
      expect(
        isValid({ ...fixture('alert_click'), serviceAtLocationId: 'sal-1' }),
      ).toBe(false);
    });

    it('language_switch needs a language like locale', () => {
      expect(
        isValid({ ...fixture('language_switch'), destinationLanguage: 'ES' }),
      ).toBe(false);
      expect(
        isValid({
          ...fixture('language_switch'),
          destinationLanguage: 'zh-hant',
        }),
      ).toBe(true);
      const payload = fixture('language_switch');
      delete payload.destinationLanguage;
      expect(isValid(payload)).toBe(false);
    });

    it('a title of at most 200 characters, never empty', () => {
      const alert = fixture('alert_click');
      expect(isValid({ ...alert, title: 'x'.repeat(200) })).toBe(true);
      expect(isValid({ ...alert, title: 'x'.repeat(201) })).toBe(false);
      expect(isValid({ ...alert, title: '' })).toBe(false);
    });
  });

  describe('search_step', () => {
    it.each([
      'search_step.options-shown',
      'search_step.confirmed',
      'search_step.skipped',
      'search_step.dismissed',
      'search_step.query-edited',
      'search_step.prediction-failed',
    ])('%s needs a flowId, a UUIDv7', (name) => {
      const step = fixture(name);
      expect(isValid({ ...step, flowId: undefined })).toBe(false);
      expect(isValid({ ...step, flowId: null })).toBe(false);
      expect(
        isValid({ ...step, flowId: '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e' }),
      ).toBe(false);
    });

    it('each step carries only its own fields', () => {
      expect(
        isValid({ ...fixture('search_step.query-edited'), toggles: 0 }),
      ).toBe(false);
      expect(
        isValid({
          ...fixture('search_step.skipped'),
          selectedCodes: ['N-FOD-01'],
        }),
      ).toBe(false);
      expect(
        isValid({
          ...fixture('search_step.prediction-failed'),
          scenario: 'clarify_low_info',
        }),
      ).toBe(false);
    });

    it('a confirmed step needs a selection', () => {
      expect(
        isValid({ ...fixture('search_step.confirmed'), selectedCodes: [] }),
      ).toBe(false);
    });

    it('a scenario, failure reason or step outside its list', () => {
      expect(
        isValid({ ...fixture('search_step.skipped'), scenario: 'search' }),
      ).toBe(false);
      expect(
        isValid({
          ...fixture('search_step.prediction-failed'),
          failureReason: 'empty',
        }),
      ).toBe(false);
      expect(
        isValid({ ...fixture('search_step.skipped'), step: 'question_shown' }),
      ).toBe(false);
    });

    it('negative or non-numeric counts and times', () => {
      const skipped = () => fixture('search_step.skipped');
      expect(isValid({ ...skipped(), toggles: -1 })).toBe(false);
      expect(isValid({ ...skipped(), toggles: 1.5 })).toBe(false);
      expect(isValid({ ...skipped(), secondsToAnswer: -0.1 })).toBe(false);
      expect(isValid({ ...skipped(), secondsToAnswer: '3' })).toBe(false);
      expect(
        isValid({ ...fixture('search_step.options-shown'), visibleOptions: 0 }),
      ).toBe(false);
    });

    it('too many codes', () => {
      const optionCodes = Array.from({ length: 51 }, (_, i) => `N-X-${i}`);
      expect(
        isValid({ ...fixture('search_step.options-shown'), optionCodes }),
      ).toBe(false);
    });
  });

  describe('values the database would refuse', () => {
    it('a clientTs before 1970, e.g. the year 0000', () => {
      const viewed = fixture('resource_viewed.search-card');
      expect(isValid({ ...viewed, clientTs: '0000-01-01T00:00:00Z' })).toBe(
        false,
      );
      expect(isValid({ ...viewed, clientTs: '1969-12-31T23:59:59Z' })).toBe(
        false,
      );
      expect(isValid({ ...viewed, clientTs: '1970-01-01T00:00:00Z' })).toBe(
        true,
      );
    });

    it('a rank past PostgreSQL integer', () => {
      const click = fixture('phone_click.search-card');
      expect(isValid({ ...click, rank: 2_147_483_647 })).toBe(true);
      expect(isValid({ ...click, rank: 2_147_483_648 })).toBe(false);
    });

    it('a secondsToAnswer past a day, or past PostgreSQL real', () => {
      const skipped = fixture('search_step.skipped');
      expect(isValid({ ...skipped, secondsToAnswer: 86_400 })).toBe(true);
      expect(isValid({ ...skipped, secondsToAnswer: 86_401 })).toBe(false);
      expect(isValid({ ...skipped, secondsToAnswer: 1e39 })).toBe(false);
    });

    it('a visitorHash with a 0x prefix', () => {
      const link = fixture('visit_link');
      expect(isValid({ ...link, visitorHash: `0x${'a'.repeat(62)}` })).toBe(
        false,
      );
    });
  });

  describe('visit_link', () => {
    it('a malformed visitorHash or keyVersion', () => {
      const link = () => fixture('visit_link');
      const hash = link().visitorHash as string;
      expect(isValid({ ...link(), visitorHash: hash.toUpperCase() })).toBe(
        false,
      );
      expect(isValid({ ...link(), visitorHash: hash.slice(1) })).toBe(false);
      expect(isValid({ ...link(), keyVersion: 0 })).toBe(false);
      expect(isValid({ ...link(), isNewVisitor: 'false' })).toBe(false);
    });

    it('the raw visitorId is never stored', () => {
      expect(
        isValid({
          ...fixture('visit_link'),
          visitorId: '0193f6c2-7b10-7a01-8c11-2a3b4c5d6e01',
        }),
      ).toBe(false);
    });
  });
});
