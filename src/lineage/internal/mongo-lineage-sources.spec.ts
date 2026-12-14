import {
  LINEAGE_MONGO_MAX_TIME_MS,
  MongoLineageEvents,
  MongoSearchIds,
} from './mongo-lineage-sources';

/** A connection whose collections record the options of every read. */
function recordingConnection() {
  const options: Record<string, unknown>[] = [];
  const collection = {
    find: (_f: unknown, o: Record<string, unknown>) => {
      options.push(o);
      return { limit: () => ({ toArray: async () => [] }) };
    },
    findOne: async (_f: unknown, o: Record<string, unknown>) => {
      options.push(o);
      return null;
    },
  };
  const connection = {
    collection: () => collection,
    useDb: () => ({ collection: () => collection }),
  };
  return { connection, options };
}

describe('lineage Mongo reads', () => {
  it('bound every read with maxTimeMS', async () => {
    const { connection, options } = recordingConnection();
    const config = { get: () => 'openlineage' };
    const events = new MongoLineageEvents(connection as any, config as any);
    const search = new MongoSearchIds(connection as any);
    await events.find({}, { eventTime: -1 });
    await events.findOne({}, { eventTime: -1 });
    await search.serviceStagingId('s1');
    await search.organizationStagingId('o1');
    expect(options).toHaveLength(5);
    for (const o of options) {
      expect(o.maxTimeMS).toBe(LINEAGE_MONGO_MAX_TIME_MS);
    }
  });
});
