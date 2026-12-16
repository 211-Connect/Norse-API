// Copies the contract fixtures from Norse-API's contract.spec.ts to tests/fixtures, so the
// writer is tested against the same payloads. Run from analytics-writer/ after changing them:
//   node scripts/export-fixtures.mjs
import { readFileSync, writeFileSync } from 'node:fs';

const source = readFileSync('../src/analytics/contract/contract.spec.ts', 'utf8');
const start = source.indexOf('{', source.indexOf('=', source.indexOf('const FIXTURES')));
let depth = 0;
let end = start;
for (; end < source.length; end++) {
  if (source[end] === '{') depth++;
  else if (source[end] === '}' && --depth === 0) break;
}
const fixtures = new Function(`return (${source.slice(start, end + 1)});`)();
writeFileSync('tests/fixtures/contract-fixtures.json', JSON.stringify(fixtures, null, 2) + '\n');
console.log(Object.keys(fixtures).join(', '));
