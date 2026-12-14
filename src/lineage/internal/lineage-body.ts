import { INestApplication, PayloadTooLargeException } from '@nestjs/common';
import { json } from 'body-parser';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { MAX_CELLS } from './dto/provenance-request.dto';

export const INTERNAL_LINEAGE_PATH = '/internal/lineage';
const PATHS = [INTERNAL_LINEAGE_PATH, `/v1${INTERNAL_LINEAGE_PATH}`];
export const INTERNAL_LINEAGE_BODY_LIMIT_BYTES = 2 * 1024 * 1024;

/**
 * A provenance batch holds up to MAX_CELLS cells, which can pass Express's 100 kB default. Applied before the
 * app initialises, as useInternalServicesBodyLimit is.
 */
export function useInternalLineageBodyLimit(app: INestApplication): void {
  const parse = json({ limit: INTERNAL_LINEAGE_BODY_LIMIT_BYTES });
  // Nest skips its global JSON parser when a layer is named `jsonParser`.
  const internalLineageJson: RequestHandler = (req, res, next) =>
    parse(req, res, next);
  app.use(PATHS, internalLineageJson, tooLarge);
}

function tooLarge(
  err: { type?: string },
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (err?.type !== 'entity.too.large') return next(err);
  const refusal = new PayloadTooLargeException(
    `The request body exceeds 2 MB, the limit for ${INTERNAL_LINEAGE_PATH}; send at most ${MAX_CELLS} cells`,
  );
  res.status(refusal.getStatus()).json(refusal.getResponse());
}
