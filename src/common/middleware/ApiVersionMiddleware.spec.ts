import { BadRequestException } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { RELEASE_HEADER, releaseInfo } from '../release/release-info';
import { ApiVersionMiddleware } from './ApiVersionMiddleware';

function run(headers: Record<string, string | string[]>) {
  const setHeader = jest.fn();
  const next = jest.fn() as unknown as NextFunction;
  const req = { headers } as unknown as Request;
  const res = { setHeader } as unknown as Response;
  const call = () => new ApiVersionMiddleware().use(req, res, next);
  return { call, setHeader, next };
}

describe('ApiVersionMiddleware on a v1 call (x-api-version)', () => {
  it.each([
    ['no header', {}],
    ['1', { 'x-api-version': '1' }],
    ['1 with spaces', { 'x-api-version': ' 1 ' }],
  ])('lets %s through', (_name, headers) => {
    const { call, next } = run(headers);
    expect(call).not.toThrow();
    expect(next).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['2', { 'x-api-version': '2' }],
    ['abc', { 'x-api-version': 'abc' }],
    ['empty', { 'x-api-version': '' }],
    ['1,2', { 'x-api-version': ['1', '2'] }],
  ])('answers 400 for %s and does not call next', (_name, headers) => {
    const { call, next } = run(headers);
    expect(call).toThrow(BadRequestException);
    expect(next).not.toHaveBeenCalled();
  });

  it('names the path as the way to pick a version', () => {
    const { call } = run({ 'x-api-version': '2' });
    expect(call).toThrow(/the path does \(\/v1\/\.\.\., \/v2\/\.\.\.\)/);
  });

  it('stamps the release header before it checks the version', () => {
    const { call, setHeader } = run({ 'x-api-version': '2' });
    expect(call).toThrow(BadRequestException);
    expect(setHeader).toHaveBeenCalledWith(
      RELEASE_HEADER,
      releaseInfo().release,
    );
  });
});
