import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from '../migrate';

describe('migrate', () => {
  const env = process.env;
  let folder: string;

  /** A dbmate that writes down how it was called and exits with `code`. */
  const fakeDbmate = (code: number) => {
    const file = join(folder, 'dbmate');
    writeFileSync(
      file,
      `#!/bin/sh\necho "$* $DATABASE_URL $DBMATE_MIGRATIONS_DIR" > "${folder}/call"\nexit ${code}\n`,
    );
    chmodSync(file, 0o755);
  };

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'dbmate-'));
    process.env = { ...env, PATH: `${folder}:/usr/bin:/bin` };
    jest.spyOn(console, 'log').mockImplementation();
    jest.spyOn(console, 'warn').mockImplementation();
  });

  afterEach(() => {
    process.env = env;
    jest.restoreAllMocks();
  });

  it('runs dbmate as the migrator', async () => {
    fakeDbmate(0);
    process.env.ANALYTICS_MIGRATOR_DATABASE_URL = 'postgres://migrator';
    await migrate();
    expect(readFileSync(join(folder, 'call'), 'utf8').trim()).toBe(
      '--wait --migration-lock migrate postgres://migrator analytics-db/migrations',
    );
  });

  it('does nothing without the migrator URL', async () => {
    fakeDbmate(1);
    delete process.env.ANALYTICS_MIGRATOR_DATABASE_URL;
    await expect(migrate()).resolves.toBeUndefined();
  });

  it('throws when a migration fails or dbmate is missing', async () => {
    process.env.ANALYTICS_MIGRATOR_DATABASE_URL = 'postgres://migrator';
    process.env.PATH = folder;
    await expect(migrate()).rejects.toThrow('ENOENT');

    fakeDbmate(2);
    process.env.PATH = `${folder}:/usr/bin:/bin`;
    await expect(migrate()).rejects.toThrow('migrations failed: dbmate 2');
  });
});
