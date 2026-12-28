import { createHmac } from 'node:crypto';

import { Logger } from '@nestjs/common';

import {
  activeVisitorHmacKey,
  HASH_CONTEXT,
  VisitorHashService,
} from './visitor-hash.service';

const KEY_1 = '1'.repeat(64);
const KEY_2 = 'ab'.repeat(40);

describe('activeVisitorHmacKey', () => {
  it('picks the active version out of several keys', () => {
    const result = activeVisitorHmacKey(` 1:${KEY_1} , 2:${KEY_2} `, '2');
    expect(result).toEqual({
      key: { version: 2, key: Buffer.from(KEY_2, 'hex') },
    });
  });

  it('ignores empty entries, such as a trailing comma', () => {
    expect(activeVisitorHmacKey(`1:${KEY_1},`, '1')).toEqual({
      key: { version: 1, key: Buffer.from(KEY_1, 'hex') },
    });
  });

  it.each([
    ['no keys', undefined, '1', /not set/],
    ['an entry without a version', KEY_1, '1', /<version>:<hex key>/],
    ['a key shorter than 32 bytes', `1:${'a'.repeat(62)}`, '1', /32 bytes/],
    ['an odd number of hex digits', `1:${'a'.repeat(65)}`, '1', /32 bytes/],
    ['version 0', `0:${KEY_1}`, '0', /out of 1/],
    ['a version listed twice', `1:${KEY_1},1:${KEY_2}`, '1', /twice/],
    ['an active version without its key', `1:${KEY_1}`, '2', /must name/],
    ['no active version', `1:${KEY_1}`, undefined, /must name/],
  ])('refuses %s', (_name, keys, version, error) => {
    const result = activeVisitorHmacKey(keys, version);
    expect('error' in result && result.error).toMatch(error);
  });

  it('never puts a key in its error', () => {
    const result = activeVisitorHmacKey(`1:${KEY_1}`, '9');
    expect(JSON.stringify(result)).not.toContain(KEY_1);
  });
});

describe('VisitorHashService', () => {
  const service = (keys?: string, version?: string) =>
    new VisitorHashService({
      get: (name: string) =>
        name === 'analytics.visitorHmacKeys' ? keys : version,
    } as never);

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('gives HMAC-SHA256 of the lower-case id with the active key, in hex', () => {
    const id = '01A2EE40-1A2B-7C3D-8E4F-5A6B7C8D9E99';
    expect(service(`1:${KEY_1},2:${KEY_2}`, '2').hash(id)).toEqual({
      visitorHash: createHmac('sha256', Buffer.from(KEY_2, 'hex'))
        .update(`${HASH_CONTEXT}${id.toLowerCase()}`)
        .digest('hex'),
      keyVersion: 2,
    });
  });

  it('gives another hash under another key, so deleting a key unlinks its hashes', () => {
    const id = '01a2ee40-1a2b-7c3d-8e4f-5a6b7c8d9e99';
    expect(service(`1:${KEY_1}`, '1').hash(id)?.visitorHash).not.toBe(
      service(`2:${KEY_2}`, '2').hash(id)?.visitorHash,
    );
  });

  it('hashes nothing without a key, and says so once without the key', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    expect(service(`1:${KEY_1}`, '5').hash('x')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain(KEY_1);
  });
});
