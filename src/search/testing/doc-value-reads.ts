type Search = (request: any) => any;

/**
 * Gives a hand-written search mock the id rules of Elasticsearch: a read
 * without stored fields has no `_id` but the `id` field, and a read by the
 * `id` field finds the document. The mock itself keeps to `_id`.
 */
export const withDocValueReads = (search: Search) =>
  jest.fn((request: any) => {
    const byField = request.query?.bool?.filter?.[0]?.terms?.id;
    if (byField) {
      const byId = { bool: { filter: [{ ids: { values: byField } }] } };
      return Promise.resolve(search({ ...request, query: byId })).then(
        (answer) =>
          mapHits(answer, (hit) => ({
            ...hit,
            _source: { ...hit._source, id: hit._id },
          })),
      );
    }
    if (request.stored_fields !== '_none_') return search(request);
    return Promise.resolve(search(request)).then((answer) =>
      mapHits(answer, ({ _id, ...hit }) => ({
        ...hit,
        fields: { ...hit.fields, id: [_id] },
      })),
    );
  });

const mapHits = (answer: any, change: (hit: any) => any) =>
  answer?.hits?.hits
    ? {
        ...answer,
        hits: { ...answer.hits, hits: answer.hits.hits.map(change) },
      }
    : answer;
