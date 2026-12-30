type Order = {
  best: string[];
  /** The services that follow all of `best`, whatever their distance. */
  rest: string[];
};

/**
 * The leaders open the order. A service that leads is not listed again: the
 * location that stood for it becomes its first follower.
 */
export function leadersFirst({
  leaders,
  order,
  keyOf,
  followersByKey,
}: {
  leaders: string[];
  order: Order;
  keyOf: (id: string) => string | undefined;
  followersByKey: ReadonlyMap<string, string[]>;
}): Order & { followersByKey: Map<string, string[]> } {
  const leads = new Set(leaders);
  const ledKeys = new Set(leaders.map(keyOf));
  const ledKeyOf = (id: string) => {
    const key = keyOf(id);
    return key !== undefined && ledKeys.has(key) ? key : undefined;
  };
  const unled = (ids: string[]) =>
    ids.filter((id) => !leads.has(id) && ledKeyOf(id) === undefined);
  const followers = new Map(followersByKey);
  for (const id of [...order.best, ...order.rest]) {
    const key = ledKeyOf(id);
    if (key === undefined || leads.has(id)) continue;
    followers.set(
      key,
      [id, ...(followers.get(key) ?? [])].filter((copy) => !leads.has(copy)),
    );
  }
  return {
    best: [...leaders, ...unled(order.best)],
    rest: unled(order.rest),
    followersByKey: followers,
  };
}
