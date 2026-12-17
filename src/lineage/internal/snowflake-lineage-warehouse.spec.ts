import { generateKeyPairSync } from 'crypto';
import { UnsafeIdentifierError } from './identifiers';
import {
  LineageSql,
  privateKeyPem,
  typedRow,
} from './snowflake-lineage-warehouse';

describe('lineage SQL', () => {
  it('names only checked identifiers and binds every value', () => {
    expect(LineageSql.stagingRow('dupagec211', 'service')).toBe(
      'SELECT * FROM NORSE_STAGING.DUPAGEC211.SERVICE WHERE ID = ? LIMIT 1',
    );
    expect(LineageSql.rowLineage('WA211_V2')).toContain(
      'FROM NORSE_ELT.WA211_V2.PROV_RECORD_LINEAGE WHERE HSDS_RECORD_ID = ?',
    );
    // Every source row of the record's newest run, not just the newest row (ISS-3064).
    expect(LineageSql.rowLineage('WA211_V2')).toContain(
      'QUALIFY EQUAL_NULL(DAGSTER_RUN_ID, FIRST_VALUE(DAGSTER_RUN_ID) OVER (ORDER BY CREATED_AT DESC))',
    );
    expect(LineageSql.rowLineage('WA211_V2')).not.toContain('LIMIT 1');
    expect(
      LineageSql.translationRow('X', 'service_translations', 'service_id'),
    ).toBe(
      'SELECT * FROM NORSE_STAGING.X.SERVICE_TRANSLATIONS WHERE SERVICE_ID = ? AND LOCALE = ? LIMIT 1',
    );
    expect(
      LineageSql.sourceRow('rtm_source.vt211_v2.rtm_site', 'SITEID', [
        'PHYSICALADDRESS',
        'LATITUDE',
      ]),
    ).toBe(
      'SELECT PHYSICALADDRESS, LATITUDE FROM RTM_SOURCE.VT211_V2.RTM_SITE WHERE SITEID = ? LIMIT 1',
    );
  });

  it.each([
    () => LineageSql.stagingRow('X; DROP TABLE Y', 'SERVICE'),
    () => LineageSql.stagingRow('X', 'SERVICE WHERE 1=1 --'),
    () => LineageSql.sourceRow('a.b.c', 'ID', ['NAME), (SELECT 1']),
    () => LineageSql.describe('a.b'),
    () => LineageSql.translationRow('X', 'T', 'A"B'),
  ])('refuses an unsafe name (%#)', (build) => {
    expect(build).toThrow(UnsafeIdentifierError);
  });
});

describe('typedRow', () => {
  it('reads the driver\'s "NULL" string as null for types fetched as strings, and keeps text', () => {
    const row = typedRow(
      {
        MINIMUM_AGE: 'NULL',
        LATITUDE: '44.391173',
        UPDATED: 'NULL',
        NAME: 'NULL',
      },
      {
        MINIMUM_AGE: 'FIXED',
        LATITUDE: 'FIXED',
        UPDATED: 'TIMESTAMP_NTZ',
        NAME: 'TEXT',
      },
    );
    expect(row.MINIMUM_AGE).toEqual({ type: 'FIXED', value: null });
    expect(row.LATITUDE).toEqual({ type: 'FIXED', value: '44.391173' });
    expect(row.UPDATED).toEqual({ type: 'TIMESTAMP_NTZ', value: null });
    expect(row.NAME).toEqual({ type: 'TEXT', value: 'NULL' });
  });
});

describe('privateKeyPem', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
  const der = privateKey.export({ format: 'der', type: 'pkcs8' });

  it.each([
    ['a PEM', pem],
    ['a PEM with escaped newlines', pem.replace(/\n/g, '\\n')],
    ['a base64 PEM', Buffer.from(pem).toString('base64')],
    ['a base64 DER', der.toString('base64')],
  ])('reads %s', (_label, raw) => {
    expect(privateKeyPem(raw, '')).toBe(pem);
  });

  it('decrypts an encrypted key with its passphrase', () => {
    const encrypted = privateKey
      .export({
        format: 'pem',
        type: 'pkcs8',
        cipher: 'aes-256-cbc',
        passphrase: 'pw',
      })
      .toString();
    expect(privateKeyPem(encrypted, 'pw')).toBe(pem);
  });
});
