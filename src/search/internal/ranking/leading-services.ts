type Order = {
  first: string[];
  /** The services that follow all of `best`, whatever their distance. */
  rest: string[];
};

/**
 * The leading services open the order. A service that leads is not listed again: the
 * location that stood for it becomes its first follower.
 */
export function leadingServicesFirst({
  leading,
  order,
  keyOf,
  followersByKey,
}: {
  leading: string[];
  order: Order;
  keyOf: (id: string) => string | undefined;
  followersByKey: ReadonlyMap<string, string[]>;
}): Order & { followersByKey: Map<string, string[]> } {
  const isLeading = new Set(leading);
  const ledKeys = new Set(leading.map(keyOf));
  const ledKeyOf = (id: string) => {
    const key = keyOf(id);
    return key !== undefined && ledKeys.has(key) ? key : undefined;
  };
  const unled = (ids: string[]) =>
    ids.filter((id) => !isLeading.has(id) && ledKeyOf(id) === undefined);
  const followers = new Map(followersByKey);
  for (const id of [...order.first, ...order.rest]) {
    const key = ledKeyOf(id);
    if (key === undefined || isLeading.has(id)) continue;
    followers.set(
      key,
      [id, ...(followers.get(key) ?? [])].filter(
        (copy) => !isLeading.has(copy),
      ),
    );
  }
  return {
    first: [...leading, ...unled(order.first)],
    rest: unled(order.rest),
    followersByKey: followers,
  };
}
