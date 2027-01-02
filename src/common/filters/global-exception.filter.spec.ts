import {
  ArgumentsHost,
  BadRequestException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ParameterBadRequestException } from 'src/common/errors/api-error';
import { HttpExceptionFilter } from './global-exception.filter';

function host(originalUrl: string): ArgumentsHost {
  const res = { status: () => res, json: () => res };
  const req = { method: 'GET', originalUrl, url: originalUrl, headers: {} };
  return {
    switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }),
  } as unknown as ArgumentsHost;
}

/**
 * A missing resource is routine (stale links), so its 404 logs at debug.
 * ISS-2496: the same holds when the caller sends the version in the path.
 */
describe('HttpExceptionFilter 404 log level', () => {
  let debug: jest.SpyInstance;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    debug = jest.spyOn(Logger.prototype, 'debug').mockImplementation();
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it.each(['/resource/abc', '/v1/resource/abc'])(
    'GET %s 404 logs at debug',
    (url) => {
      new HttpExceptionFilter().catch(new NotFoundException(), host(url));
      expect(debug).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('any other 404 logs at warn', () => {
    new HttpExceptionFilter().catch(new NotFoundException(), host('/nope'));
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('HttpExceptionFilter errors[] (api-sw-errors)', () => {
  const run = (exception: unknown) => {
    const json = jest.fn();
    const res = { status: jest.fn().mockReturnThis(), json };
    const req = {
      method: 'GET',
      originalUrl: '/v2/search?x=1',
      url: '/v2/search?x=1',
      headers: {},
      tenantId: 't1',
    };
    const h = {
      switchToHttp: () => ({ getResponse: () => res, getRequest: () => req }),
    } as unknown as ArgumentsHost;
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    new HttpExceptionFilter().catch(exception, h);
    return json.mock.calls[0][0];
  };
  afterEach(() => jest.restoreAllMocks());

  it('old error fields unchanged: status, message, path, method, tenant', () => {
    const body = run(new BadRequestException('bad thing'));
    expect(body).toMatchObject({
      status: 400,
      message: 'bad thing',
      path: '/v2/search?x=1',
      method: 'GET',
      tenant: 't1',
    });
  });

  it('a parameter error keeps its message and adds errors[]', () => {
    const body = run(
      new ParameterBadRequestException(
        ['limit must be an integer'],
        [
          {
            parameter: 'limit',
            code: 'invalid_value',
            message: 'limit must be an integer',
          },
        ],
      ),
    );
    expect(body.message).toEqual(['limit must be an integer']);
    expect(body.errors).toEqual([
      {
        parameter: 'limit',
        code: 'invalid_value',
        message: 'limit must be an integer',
      },
    ]);
  });

  it('an error with no parameter gets parameter null and a code from the status', () => {
    expect(run(new BadRequestException('bad thing')).errors).toEqual([
      { parameter: null, code: 'bad_request', message: 'bad thing' },
    ]);
    expect(run(new NotFoundException('nope')).errors[0]).toMatchObject({
      parameter: null,
      code: 'not_found',
    });
  });

  it('a message list becomes one errors[] item per message', () => {
    const body = run(new BadRequestException(['a is bad', 'b is bad']));
    expect(body.errors.map((e: { message: string }) => e.message)).toEqual([
      'a is bad',
      'b is bad',
    ]);
  });

  it('an unknown exception is a 500 with code internal_server_error and no leak', () => {
    const body = run(new Error('secret db detail'));
    expect(body.status).toBe(500);
    expect(body.errors).toEqual([
      {
        parameter: null,
        code: 'internal_server_error',
        message: 'Internal server error',
      },
    ]);
  });
});

describe('HttpExceptionFilter normal words in a search (ISS-3403)', () => {
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('a 503 on "drop in center" logs one error and no warning', () => {
    new HttpExceptionFilter().catch(
      new ServiceUnavailableException(),
      host('/v2/search?query=drop%20in%20center'),
    );
    expect(warn).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledTimes(1);
  });
});
