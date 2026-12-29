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

describe('needCatalog explains each need', () => {
  const source: Record<string, { formal_name: string; definition: string }> =
    JSON.parse(
      readFileSync(
        join(__dirname, '../../rules/__fixtures__/sune-v1-definitions.json'),
        'utf8',
      ),
    );
  const areas = needCatalog('en').needs;
  const needs = areas.flatMap((a) => a.needs);
  const byCode = new Map(needs.map((n) => [n.code, n]));

  it('gives every area and need the formal name and definition of the source', () => {
    const told = Object.fromEntries(
      [...areas, ...needs].map((e) => [
        e.code,
        { formal_name: e.formal_name, definition: e.definition },
      ]),
    );
    expect(Object.keys(told)).toHaveLength(90);
    expect(told).toEqual(source);
  });

  it('sends Medicaid to health insurance, not to government benefits', () => {
    expect(byCode.get('N-HLT-02')?.definition).toContain('coverage');
    expect(byCode.get('N-MON-03')?.tell_apart).toContain(
      'Health coverage is "Getting Health Insurance" (N-HLT-02).',
    );
    expect(byCode.get('N-HLT-02')?.near_needs).toContain('N-MON-03');
  });

  it('names in near_needs only other needs, both ways', () => {
    for (const need of needs) {
      for (const code of need.near_needs) {
        expect(code).not.toBe(need.code);
        expect(byCode.get(code)?.near_needs).toContain(need.code);
      }
    }
  });

  it('names each need in tell_apart as the list itself names it', () => {
    for (const need of needs) {
      for (const [, name, code] of (need.tell_apart ?? '').matchAll(
        /"([^"]+)" \((N-[A-Z]{3}-\d\d)\)/g,
      )) {
        expect(byCode.get(code)?.name).toBe(name);
      }
    }
  });

  it('leaves a missing text out and uses no words of the model', () => {
    for (const need of needs) {
      expect(need.tell_apart).not.toBe('');
      expect(`${need.definition} ${need.tell_apart ?? ''}`).not.toMatch(
        /Characteristic|Stance|Urgency|SUNE|categor(y|ies)/,
      );
    }
    expect(byCode.get('N-MON-05')).not.toHaveProperty('tell_apart');
  });

  it('keeps the English texts out of another language', () => {
    const [food] = needCatalog('es').needs.filter((a) => a.code === 'N-FOD');
    for (const entry of [food, ...food.needs]) {
      expect(entry).not.toHaveProperty('formal_name');
      expect(entry).not.toHaveProperty('definition');
      expect(entry).not.toHaveProperty('tell_apart');
    }
    expect(food.needs[0].near_needs.length).toBeGreaterThan(0);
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
