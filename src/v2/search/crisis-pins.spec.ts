import { crisisPinsFor } from './crisis-pins';
import { CRISIS_POOL } from './crisis-pool';
import type { Decision, RulesRequest } from '../rules/types';

const decisionWith = (band: Decision['emergency_band']) =>
  ({ emergency_band: band }) as Decision;

const request = (urgency?: RulesRequest['urgency']): RulesRequest => ({
  has_text: true,
  needs: [],
  passed_needs: [],
  clarify: 'auto',
  urgency,
});

const pinsFor = (decision: Decision, req: RulesRequest) =>
  crisisPinsFor(decision, req, CRISIS_POOL);

describe('crisisPinsFor', () => {
  it('pins 3 services and offers 7 more for the popup band, and carries the pool settings', () => {
    expect(pinsFor(decisionWith('popup'), request())).toEqual({
      count: 3,
      more: 7,
      pool: CRISIS_POOL,
    });
  });

  it('pins nothing for the soft band', () => {
    expect(pinsFor(decisionWith('soft'), request())).toBeUndefined();
  });

  it('pins nothing for the none band', () => {
    expect(pinsFor(decisionWith('none'), request())).toBeUndefined();
  });

  it('pins when the caller sent urgency U-0, even with band none', () => {
    expect(pinsFor(decisionWith('none'), request('U-0'))).toEqual({
      count: 3,
      more: 7,
      pool: CRISIS_POOL,
    });
  });

  it.each(['U-1', 'U-2', 'U-3', 'U-4'] as const)(
    'pins nothing once the caller answered urgency %s, even in the popup band',
    (urgency) => {
      expect(pinsFor(decisionWith('popup'), request(urgency))).toBeUndefined();
    },
  );

  it('pins nothing once the caller declined the crisis, even in the popup band', () => {
    expect(
      pinsFor(decisionWith('popup'), { ...request(), crisis_declined: true }),
    ).toBeUndefined();
  });

  it('pins when the caller sent urgency U-0 although crisis was declined (explicit crisis wins)', () => {
    expect(
      pinsFor(decisionWith('none'), {
        ...request('U-0'),
        crisis_declined: true,
      }),
    ).toEqual({ count: 3, more: 7, pool: CRISIS_POOL });
  });

  it('still pins for the popup band when urgency is U-X (time not known)', () => {
    expect(pinsFor(decisionWith('popup'), request('U-X'))).toEqual({
      count: 3,
      more: 7,
      pool: CRISIS_POOL,
    });
  });
});
