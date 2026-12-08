import type { NextFunction, Request, Response } from 'express';
import { v7 as uuidv7 } from 'uuid';

/** On every response: the UUIDv7 Norse-API issued for this request (ISS-2915). */
export const REQUEST_ID_HEADER = 'x-request-id';
/** On v1 and v2 search responses: the search's ID, equal to the request ID. */
export const SEARCH_ID_HEADER = 'x-search-id';

/**
 * Issues a new request ID, never the client's `x-request-id`. pino-http keeps
 * an existing `req.id`, so the logs carry the same value as `req.id`.
 */
export function requestIdMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  req.id = uuidv7();
  res.setHeader(REQUEST_ID_HEADER, req.id);
  next();
}

/** Marks a response as a search: `x-search-id` equals the request ID. */
export function setSearchIdHeader(req: Request): void {
  req.res?.setHeader(SEARCH_ID_HEADER, String(req.id));
}
