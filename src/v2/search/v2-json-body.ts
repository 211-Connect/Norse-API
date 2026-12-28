import { HttpException, INestApplication } from '@nestjs/common';
import { json } from 'body-parser';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

const CODES: Record<number, string> = {
  413: 'too_long',
  415: 'unsupported_value',
};

function bodyError(error: { status?: number; message: string }): unknown {
  const { status, message } = error;
  if (!status || status >= 500) return error;
  const errors = [
    { parameter: 'body', code: CODES[status] ?? 'invalid_value', message },
  ];
  return new HttpException({ statusCode: status, message, errors }, status);
}

const NOT_AN_OBJECT = {
  status: 400,
  message: 'The request body must be a JSON object',
};

/** Must be applied before the app initialises, like the internal body limits. */
export function useV2JsonBody(app: INestApplication): void {
  const parse = json();
  const v2Json: RequestHandler = (
    req: Request,
    res: Response,
    next: NextFunction,
  ) =>
    parse(req, res, (error) => {
      const fault = error ?? (Array.isArray(req.body) && NOT_AN_OBJECT);
      next(fault ? bodyError(fault) : undefined);
    });
  app.use('/v2/search', v2Json);
}
