/** An Elasticsearch answer to a spelling request: no word has a suggestion. */
export const spellAnswer = (req: any) => ({
  aggregations: {
    i: {
      buckets: Object.fromEntries(
        Object.keys(req.aggs?.i.filters.filters ?? {}).map((k) => [
          k,
          { doc_count: 0 },
        ]),
      ),
    },
  },
  suggest: Object.fromEntries(
    Object.keys(req.suggest ?? {}).map((k) => [k, [{ options: [] }]]),
  ),
});
