import Ajv from 'ajv';
import { readFileSync } from 'fs';
import { join } from 'path';
import { needCatalog, needNamesOf } from './need-names';
import { SUNE_TIER1, SUNE_TIER2 } from '../../rules/sune-v1-needs';

describe('needNamesOf', () => {
  const answer = {
    results: [{ matched_needs: ['N-HOU-02'] }],
    crisis_more: [{ matched_needs: ['N-FOD-01'] }],
    intent: { needs: [{ value: 'N-LEG' }] },
    need_tabs: [{ key: 'N-HOU', areas: ['N-HOU'], ids: ['N-HOU-99x'] }],
    pins: [{ id: 'p', needs: ['N-HLT', 'N-HLT-01'] }],
    clarification: {
      questions: [{ options: [{ parameter: 'needs', value: 'N-MON' }] }],
    },
  };

  it('names every need code anywhere in the answer, once', () => {
    const names = needNamesOf(answer, 'en');
    expect(Object.keys(names).sort()).toEqual(
      [
        'N-FOD-01',
        'N-HLT',
        'N-HLT-01',
        'N-HOU',
        'N-HOU-02',
        'N-LEG',
        'N-MON',
      ].sort(),
    );
    for (const name of Object.values(names)) expect(name.trim()).not.toBe('');
    expect(names['N-HOU']).toBe('Housing');
  });

  it('gives the code as name for an unknown code, never a missing key', () => {
    expect(needNamesOf({ a: ['N-ZZZ-09'] }, 'en')).toEqual({
      'N-ZZZ-09': 'N-ZZZ-09',
    });
  });

  it('is empty when the answer holds no need code', () => {
    expect(needNamesOf({ results: [{ id: 'x' }] }, 'en')).toEqual({});
  });

  it('does not read object keys or longer strings as codes', () => {
    expect(
      needNamesOf({ 'N-HOU': 'see N-HOU-02 here', id: 'N-HOU-02x' }, 'en'),
    ).toEqual({});
  });
});

describe('needCatalog', () => {
  it('lists the 16 areas, each with its needs', () => {
    const { needs } = needCatalog('en');
    expect(needs).toHaveLength(16);
    expect(needs.map((a) => a.code)).toEqual(SUNE_TIER1.map((e) => e.code));
    expect(needs.flatMap((a) => a.needs.map((n) => n.code))).toEqual(
      SUNE_TIER2.map((e) => e.code),
    );
    for (const area of needs) {
      expect(area.name.trim()).not.toBe('');
      expect(area.needs.length).toBeGreaterThan(0);
    }
  });

  it('gives a need the same name as search need_names does', () => {
    const [food] = needCatalog('es').needs.filter((a) => a.code === 'N-FOD');
    expect(food.name).toBe('Comida y agua');
    expect(food.name).toBe(needNamesOf(['N-FOD'], 'es')['N-FOD']);
  });

  it('is an object at the root, never a bare array', () => {
    expect(Array.isArray(needCatalog('en'))).toBe(false);
  });
});

describe('contract: /v2/needs matches the OpenAPI document', () => {
  const doc = JSON.parse(
    readFileSync(
      join(__dirname, '../../../../docs/openapi/v2-search.openapi.json'),
      'utf8',
    ),
  );
  const ajv = new Ajv({ strict: false, allErrors: true });
  ajv.addSchema({ $id: 'doc', ...doc });
  const validate = ajv.compile({
    $ref: 'doc#/components/schemas/V2NeedCatalogDto',
  });

  it.each(['en', 'es'])('the %s list is valid', (locale) => {
    expect({
      valid: validate(needCatalog(locale)),
      errors: validate.errors,
    }).toEqual({
      valid: true,
      errors: null,
    });
  });
});
