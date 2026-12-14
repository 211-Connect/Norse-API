import type { Request } from 'express';

import { NORSE_CONTEXT_HEADERS } from '../context/analytics-context';

/**
 * A call through Norse's key (trusted `norse-web`) without `x-surface`: Norse
 * sends it on every visitor's request, so without it the call is one of
 * Norse's own jobs (landing page warm-up, hybrid config cache), not a person.
 * Such a call gives no analytics event.
 */
export function isNorseJob(req: Request): boolean {
  return (
    req.analyticsContext?.trusted === true &&
    !req.get?.(NORSE_CONTEXT_HEADERS.surface)
  );
}
