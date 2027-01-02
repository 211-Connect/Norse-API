export interface StoreFacts {
  incomplete_list?: boolean;
  asks_emergency?: boolean;
  spread_question?: boolean;
  holds_typed_text?: boolean;
  uncacheable_decision?: boolean;
  lost_read?: boolean;
  street_address?: boolean;
  rank_trace?: boolean;
}

export type StoreRefusal = keyof StoreFacts;

export const storeRefusal = (facts: StoreFacts): StoreRefusal | undefined =>
  (Object.keys(facts) as StoreRefusal[]).find((reason) => facts[reason]);
