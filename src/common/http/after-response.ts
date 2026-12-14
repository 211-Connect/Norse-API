import type { Request } from 'express';

/**
 * Runs `task` once the response is sent (`finish`) or the client went away
 * (`close`), whichever comes first. Without a response object, or when it
 * was already sent or the connection already dropped (neither event will
 * come): on the next turn of the event loop.
 */
export function afterResponse(req: Request, task: () => unknown): void {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    // Work after the response never breaks it: a throw or a rejection is dropped.
    void (async () => task())().catch(() => undefined);
  };
  const res = req.res;
  if (
    res &&
    typeof res.once === 'function' &&
    !res.writableFinished &&
    !res.destroyed
  ) {
    res.once('finish', run);
    res.once('close', run);
  } else {
    setImmediate(run);
  }
}
