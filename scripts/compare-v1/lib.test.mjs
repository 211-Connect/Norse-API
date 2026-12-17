import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare, expand, explain, fill } from './lib.mjs';

const search = (ids, took) => ({
  status: 200,
  body: {
    search: {
      took,
      hits: { total: { value: 2 }, hits: ids.map((_id) => ({ _id })) },
    },
    facets: [],
  },
});

test('timing does not count, order does', () => {
  assert.deepEqual(compare(search(['a', 'b'], 1), search(['a', 'b'], 9)), []);
  assert.equal(compare(search(['a', 'b']), search(['b', 'a']))[0].field, 'ids');
});

test('a status change is one difference', () => {
  assert.equal(
    compare(search([]), { status: 500, body: {} })[0].field,
    'status',
  );
});

test('vary expands and a missing placeholder drops the query', () => {
  const [one, two] = expand([
    { id: 'q', params: {}, vary: { sort: ['name', 'distance'] } },
  ]);
  assert.equal(one.id, 'q:sort=name');
  assert.equal(two.params.sort, 'distance');
  assert.equal(fill({ params: { coords: '{coords}' } }, {}), undefined);
});

test('an expected rule explains only its own field', () => {
  const rules = [{ query: '^food', field: 'ids', reason: 'PR 1' }];
  assert.equal(explain(rules, 'wa', 'food', 'ids'), 'PR 1');
  assert.equal(explain(rules, 'wa', 'food', 'total'), undefined);
});

test('an ignore rule hides one key and nothing else', () => {
  const res = (body) => ({ status: 200, body });
  const before = res({ name: 'a', _sync: 1 });
  assert.deepEqual(compare(before, res({ name: 'a' }), ['_sync']), []);
  assert.equal(compare(before, res({ name: 'b' }), ['_sync']).length, 1);
});

test('a changed document or pin with the same ids is a difference', () => {
  const doc = (name) => ({
    status: 200,
    body: {
      search: { hits: { total: 1, hits: [{ _id: 'a', _source: { name } }] } },
    },
  });
  assert.equal(compare(doc('x'), doc('y'))[0].field, 'docs');
  const pin = (lat) => ({
    status: 200,
    body: { total: 1, pins: [{ id: 'a', lat }] },
  });
  assert.equal(compare(pin(1), pin(2))[0].field, 'pins');
});

test('a rule without a field never explains a status change', () => {
  const rules = [{ query: '^food', reason: 'PR 1' }];
  assert.equal(explain(rules, 'wa', 'food', 'status'), undefined);
  assert.equal(explain(rules, 'wa', 'food', 'ids'), 'PR 1');
});
