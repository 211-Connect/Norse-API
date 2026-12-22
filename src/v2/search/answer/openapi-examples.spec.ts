import { readFileSync } from 'fs';
import { join } from 'path';

const doc = JSON.parse(
  readFileSync(
    join(__dirname, '../../../../docs/openapi/v2-search.openapi.json'),
    'utf8',
  ),
);
const fixture = (name: string) =>
  JSON.parse(
    readFileSync(join(__dirname, '__fixtures__', `${name}.json`), 'utf8'),
  );

const searchOk = (method: 'get' | 'post') =>
  doc.paths['/v2/search'][method].responses['200'].content['application/json'];

describe('OpenAPI examples of the v2 answer', () => {
  it.each(['get', 'post'] as const)(
    '%s /v2/search 200 carries the saved answers as examples',
    (method) => {
      const examples = searchOk(method).examples;
      expect(Object.keys(examples).sort()).toEqual([
        'all_notices',
        'debug_and_partial',
        'default',
        'typed_place',
        'typed_unsure',
      ]);
      expect(examples.default.value).toEqual(
        fixture('switch-day-answer.default'),
      );
      expect(examples.typed_place.value).toEqual(
        fixture('switch-day-answer.typed-place'),
      );
    },
  );

  it('every example is a JSON object at the root, never an array', () => {
    for (const method of ['get', 'post'] as const) {
      for (const example of Object.values<any>(searchOk(method).examples)) {
        expect(Array.isArray(example.value)).toBe(false);
        expect(typeof example.value).toBe('object');
      }
    }
  });

  it('GET /v2/needs 200 has an example', () => {
    const ok =
      doc.paths['/v2/needs'].get.responses['200'].content['application/json'];
    expect(ok.example ?? ok.examples).toBeDefined();
  });
});

describe('contract page docs/v2-answer-contract.md', () => {
  const page = readFileSync(
    join(__dirname, '../../../../docs/v2-answer-contract.md'),
    'utf8',
  );

  it.each([
    'emergency',
    'urgency_ask',
    'urgency_confirm',
    'start',
    'spread',
    'no_match',
    'area',
    'broaden',
  ])('names the question kind %s', (kind) => {
    expect(page).toContain(`\`${kind}\``);
  });

  it('names every notice code the schema describes', () => {
    const description: string =
      doc.components.schemas.V2SearchAnswerDto.properties.notices.description;
    const codes = [...description.matchAll(/`([a-z_]+)`:/g)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThanOrEqual(7);
    for (const code of codes) expect(page).toContain(`\`${code}\``);
  });

  it('names every old request name in the table', () => {
    for (const name of [
      'coords',
      'passed_needs',
      'crisis=declined',
      'area_match',
    ]) {
      expect(page).toContain(name);
    }
  });

  it('says the root of every answer is an object', () => {
    expect(page).toContain('JSON object at the root');
  });
});
