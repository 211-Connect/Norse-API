import { createHmac } from 'node:crypto';

import { Logger } from '@nestjs/common';

import {
  HASH_CONTEXT,
  parseVisitorHmacKey,
  VisitorHashService,
} from './visitor-hash.service';

const KEY_1 = '1'.repeat(64);
const KEY_2 = 'ab'.repeat(40);

describe('parseVisitorHmacKey', () => {
  it('reads the version and the key', () => {
    expect(parseVisitorHmacKey(` 2:${KEY_2} `)).toEqual({
      key: { version: 2, key: Buffer.from(KEY_2, 'hex') },
    });
  });

  it.each([
    ['no key', undefined, /not set/],
    ['a blank value', '  ', /not set/],
    ['a key without a version', KEY_1, /<version>:<hex key>/],
    ['several keys', `1:${KEY_1},2:${KEY_2}`, /<version>:<hex key>/],
    ['a key shorter than 32 bytes', `1:${'a'.repeat(62)}`, /32 bytes/],
    ['an odd number of hex digits', `1:${'a'.repeat(65)}`, /32 bytes/],
    ['version 0', `0:${KEY_1}`, /1 to/],
    ['a version over smallint', `32768:${KEY_1}`, /1 to/],
  ])('refuses %s', (_name, value, error) => {
    const result = parseVisitorHmacKey(value);
    expect('error' in result && result.error).toMatch(error);
  });

  it('never puts the key in its error', () => {
    for (const value of [KEY_1, `0:${KEY_1}`, `1:${KEY_1}a`]) {
      const result = parseVisitorHmacKey(value);
      expect(result).toHaveProperty('error');
      expect(JSON.stringify(result)).not.toContain(KEY_1);
    }
  });
});

describe('VisitorHashService', () => {
  const service = (key?: string) =>
    new VisitorHashService({
      get: (name: string) =>
        name === 'analytics.visitorHmacKey' ? key : undefined,
    } as never);

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('gives HMAC-SHA256 of the lower-case id, in hex, with the key version', () => {
    const id = '01A2EE40-1A2B-7C3D-8E4F-5A6B7C8D9E99';
    expect(service(`2:${KEY_2}`).hash(id)).toEqual({
      visitorHash: createHmac('sha256', Buffer.from(KEY_2, 'hex'))
        .update(`${HASH_CONTEXT}${id.toLowerCase()}`)
        .digest('hex'),
      keyVersion: 2,
    });
  });

  it('gives another hash under another key, so replacing the key unlinks the old hashes', () => {
    const id = '01a2ee40-1a2b-7c3d-8e4f-5a6b7c8d9e99';
    expect(service(`1:${KEY_1}`).hash(id)?.visitorHash).not.toBe(
      service(`2:${KEY_2}`).hash(id)?.visitorHash,
    );
  });

  it('hashes nothing without a valid key, and says so once without the key', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    expect(service(`0:${KEY_1}`).hash('x')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain(KEY_1);
  });
});
