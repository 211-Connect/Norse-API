import { leadingServicesFirst } from './leading-services';

const keyOf = (id: string): string | undefined =>
  id.startsWith('unknown') ? undefined : id.split('-')[0];

const place = (
  leaders: string[],
  best: string[],
  rest: string[] = [],
  followers: Record<string, string[]> = {},
) => {
  const followersByKey = new Map(Object.entries(followers));
  const placed = leadingServicesFirst({
    leading: leaders,
    order: { first: best, rest },
    keyOf,
    followersByKey,
  });
  return {
    best: placed.first,
    rest: placed.rest,
    followers: Object.fromEntries(placed.followersByKey),
    before: Object.fromEntries(followersByKey),
  };
};

describe('leadersFirst', () => {
  it('opens the order with the leaders and lists each of them once', () => {
    const { best, rest } = place(
      ['crisis-0', 'named-0'],
      ['food-0', 'named-0', 'crisis-0'],
      ['more-0'],
    );
    expect(best).toEqual(['crisis-0', 'named-0', 'food-0']);
    expect(rest).toEqual(['more-0']);
  });

  it('makes the location that stood for a leading service its first follower', () => {
    const { best, followers, before } = place(
      ['named-1'],
      ['food-0', 'named-0'],
      [],
      { named: ['named-1', 'named-2'], food: ['food-1'] },
    );
    expect(best).toEqual(['named-1', 'food-0']);
    expect(followers).toEqual({
      named: ['named-0', 'named-2'],
      food: ['food-1'],
    });
    expect(before.named).toEqual(['named-1', 'named-2']);
  });

  it('takes a leading service out of the rest too', () => {
    const { best, rest } = place(['named-1'], ['food-0'], ['named-0', 'x-0']);
    expect(best).toEqual(['named-1', 'food-0']);
    expect(rest).toEqual(['x-0']);
  });

  it('never takes two documents with no known service for one service', () => {
    const { best } = place(['unknown-a'], ['unknown-b', 'food-0']);
    expect(best).toEqual(['unknown-a', 'unknown-b', 'food-0']);
  });

  it('changes nothing without leaders', () => {
    const { best, rest, followers } = place([], ['food-0'], ['more-0'], {
      food: ['food-1'],
    });
    expect(best).toEqual(['food-0']);
    expect(rest).toEqual(['more-0']);
    expect(followers).toEqual({ food: ['food-1'] });
  });
});
