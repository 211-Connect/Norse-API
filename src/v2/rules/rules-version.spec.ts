import { createHash } from 'crypto';
import { readdirSync, readFileSync } from 'fs';
import { join, relative, sep } from 'path';
import { RULES_VERSION } from './config';

const ruleFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return /fixtures/.test(entry.name) ? [] : ruleFiles(path);
    }
    return /(?<!\.spec)\.(ts|json)$/.test(entry.name) ? [path] : [];
  });

const rulesDigest = (): string => {
  const hash = createHash('sha256');
  for (const path of ruleFiles(__dirname).sort()) {
    hash.update(relative(__dirname, path).split(sep).join('/'));
    hash.update(readFileSync(path));
  }
  return hash.digest('hex').slice(0, 12);
};

describe('RULES_VERSION', () => {
  it('goes up with each rule file change: raise it in config.ts, then pin both values here', () => {
    expect([RULES_VERSION, rulesDigest()]).toEqual([
      'rules-2026-12-22.1',
      'e337f41fb81d',
    ]);
  });
});
