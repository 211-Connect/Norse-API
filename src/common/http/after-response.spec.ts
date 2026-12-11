import { EventEmitter } from 'events';
import type { Request } from 'express';

import { afterResponse } from './after-response';

const flush = () => new Promise((resolve) => setImmediate(resolve));

function pendingRequest() {
  const res = Object.assign(new EventEmitter(), {
    writableFinished: false,
    destroyed: false,
  });
  return { req: { res } as unknown as Request, res };
}

describe('afterResponse', () => {
  it('runs the task once the response is sent, not before', async () => {
    const { req, res } = pendingRequest();
    const task = jest.fn();

    afterResponse(req, task);
    await flush();
    expect(task).not.toHaveBeenCalled();

    res.emit('finish');
    expect(task).toHaveBeenCalledTimes(1);
  });

  it('runs it once when the client went away, and not again on finish', () => {
    const { req, res } = pendingRequest();
    const task = jest.fn();

    afterResponse(req, task);
    res.emit('close');
    res.emit('finish');

    expect(task).toHaveBeenCalledTimes(1);
  });

  it('runs it on the next turn without a response, or when it was already sent', async () => {
    const sent = pendingRequest();
    sent.res.writableFinished = true;
    const withoutRes = jest.fn();
    const alreadySent = jest.fn();

    afterResponse({} as Request, withoutRes);
    afterResponse(sent.req, alreadySent);
    expect(withoutRes).not.toHaveBeenCalled();
    await flush();

    expect(withoutRes).toHaveBeenCalledTimes(1);
    expect(alreadySent).toHaveBeenCalledTimes(1);
  });

  it('runs it on the next turn when the connection already dropped', async () => {
    const { req, res } = pendingRequest();
    res.destroyed = true;
    const task = jest.fn();

    afterResponse(req, task);
    expect(res.listenerCount('close')).toBe(0);
    expect(res.listenerCount('finish')).toBe(0);
    expect(task).not.toHaveBeenCalled();
    await flush();

    expect(task).toHaveBeenCalledTimes(1);
  });

  it('runs it once when close fires before the next turn', async () => {
    const { req, res } = pendingRequest();
    const task = jest.fn();

    afterResponse(req, task);
    res.destroyed = true;
    res.emit('close');
    await flush();

    expect(task).toHaveBeenCalledTimes(1);
  });

  it('drops a throw and a rejection of the task', async () => {
    const { req, res } = pendingRequest();
    const other = pendingRequest();

    afterResponse(req, () => {
      throw new Error('sync');
    });
    afterResponse(other.req, () => Promise.reject(new Error('async')));

    expect(() => res.emit('finish')).not.toThrow();
    other.res.emit('finish');
    await flush();
  });
});
