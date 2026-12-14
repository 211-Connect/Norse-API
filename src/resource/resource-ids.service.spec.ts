import {
  BadGatewayException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Resource } from 'src/common/schemas/resource.schema';
import { encodeResourceIdsCursor } from './resource-ids.cursor';
import {
  RESOURCE_IDS_COVERING_INDEX,
  RESOURCE_IDS_FALLBACK_INDEX,
  RESOURCE_IDS_MAX_TIME_MS,
  ResourceIdsService,
} from './resource-ids.service';

const TENANT = '06f86a2b-c060-4374-8aca-3d70b280cb24';
const OTHER_TENANT = 'bad518d2-c4f3-4e41-9692-17b48f2f384e';

type Row = {
  serviceAtLocationId: string;
  _sync?: { contentChangedAt?: unknown };
};

/** A Mongoose query chain whose exec() answers from `results` in order. */
function makeModel(results: Array<Row[] | Error>) {
  const calls: Array<Record<string, unknown>> = [];
  const find = jest.fn((filter: unknown, projection: unknown) => {
    const call: Record<string, unknown> = { filter, projection };
    calls.push(call);
    const chain = {
      sort: (v: unknown) => ((call.sort = v), chain),
      limit: (v: unknown) => ((call.limit = v), chain),
      hint: (v: unknown) => ((call.hint = v), chain),
      read: (v: unknown) => ((call.read = v), chain),
      maxTimeMS: (v: unknown) => ((call.maxTimeMS = v), chain),
      lean: () => chain,
      exec: () => {
        const next = results.shift();
        return next instanceof Error
          ? Promise.reject(next)
          : Promise.resolve(next ?? []);
      },
    };
    return chain;
  });
  return { model: { find }, calls };
}

const rows = (n: number, start = 0): Row[] =>
  Array.from({ length: n }, (_, i) => ({
    serviceAtLocationId: `sal-${String(start + i).padStart(4, '0')}`,
    _sync: { contentChangedAt: new Date('2026-12-09T11:39:46.069Z') },
  }));

const mongoError = (props: Record<string, unknown>) =>
  Object.assign(new Error(String(props.message ?? 'mongo error')), props);

async function serviceWith(results: Array<Row[] | Error>) {
  const { model, calls } = makeModel(results);
  const moduleRef = await Test.createTestingModule({
    providers: [
      ResourceIdsService,
      { provide: getModelToken(Resource.name), useValue: model },
    ],
  }).compile();
  return {
    service: moduleRef.get(ResourceIdsService),
    calls,
    find: model.find,
  };
}

describe('ResourceIdsService', () => {
  it('reads the first page of the tenant with the two projected fields, the covering index and a secondary', async () => {
    const { service, calls } = await serviceWith([rows(3)]);

    await service.listPage(TENANT, { limit: 10 });

    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({
      filter: { tenant_id: TENANT, serviceAtLocationId: { $type: 'string' } },
      projection: {
        _id: 0,
        serviceAtLocationId: 1,
        '_sync.contentChangedAt': 1,
      },
      sort: { serviceAtLocationId: 1 },
      limit: 11,
      hint: RESOURCE_IDS_COVERING_INDEX,
      read: 'secondaryPreferred',
      maxTimeMS: RESOURCE_IDS_MAX_TIME_MS,
    });
  });

  it('defaults the page size to 5,000', async () => {
    const { service, calls } = await serviceWith([[]]);
    await service.listPage(TENANT, {});
    expect(calls[0].limit).toBe(5001);
  });

  it('returns a cursor when another page exists, and continues after the last id', async () => {
    const { service, calls } = await serviceWith([rows(3), rows(1, 2)]);

    const first = await service.listPage(TENANT, { limit: 2 });
    expect(first.items.map((i) => i.id)).toEqual(['sal-0000', 'sal-0001']);
    expect(first.nextCursor).toEqual(expect.any(String));

    const second = await service.listPage(TENANT, {
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(calls[1].filter).toEqual({
      tenant_id: TENANT,
      serviceAtLocationId: { $gt: 'sal-0001' },
    });
    expect(second.items.map((i) => i.id)).toEqual(['sal-0002']);
    expect(second.nextCursor).toBeNull();
  });

  it('ends with nextCursor null when the page is exactly full', async () => {
    const { service } = await serviceWith([rows(2)]);
    const page = await service.listPage(TENANT, { limit: 2 });
    expect(page.items).toHaveLength(2);
    expect(page.nextCursor).toBeNull();
  });

  it('returns an empty last page for a tenant with no resources', async () => {
    const { service } = await serviceWith([[]]);
    await expect(service.listPage(TENANT, {})).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('maps contentChangedAt to ISO, and to null when missing or unreadable', async () => {
    const { service } = await serviceWith([
      [
        {
          serviceAtLocationId: 'a',
          _sync: { contentChangedAt: new Date('2026-12-09T11:39:46.069Z') },
        },
        {
          serviceAtLocationId: 'b',
          _sync: { contentChangedAt: '2026-12-04T22:07:30Z' },
        },
        { serviceAtLocationId: 'c', _sync: {} },
        { serviceAtLocationId: 'd' },
        { serviceAtLocationId: 'e', _sync: { contentChangedAt: 'not a date' } },
        { serviceAtLocationId: 'f', _sync: { contentChangedAt: 12345 } },
      ],
    ]);

    const page = await service.listPage(TENANT, { limit: 10 });

    expect(page.items).toEqual([
      { id: 'a', contentChangedAt: '2026-12-09T11:39:46.069Z' },
      { id: 'b', contentChangedAt: '2026-12-04T22:07:30.000Z' },
      { id: 'c', contentChangedAt: null },
      { id: 'd', contentChangedAt: null },
      { id: 'e', contentChangedAt: null },
      { id: 'f', contentChangedAt: null },
    ]);
  });

  it.each([
    ['malformed', 'not-base64-json'],
    ['for another tenant', encodeResourceIdsCursor(OTHER_TENANT, 'sal-0001')],
    [
      'with an empty id',
      Buffer.from(JSON.stringify({ v: 1, t: TENANT, a: '' })).toString(
        'base64url',
      ),
    ],
    [
      'of another version',
      Buffer.from(JSON.stringify({ v: 2, t: TENANT, a: 'x' })).toString(
        'base64url',
      ),
    ],
  ])('rejects a cursor %s with 400 before querying', async (_label, cursor) => {
    const { service, find } = await serviceWith([]);
    await expect(service.listPage(TENANT, { cursor })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(find).not.toHaveBeenCalled();
  });

  it('falls back to the two-field index while the covering index does not exist', async () => {
    const { service, calls } = await serviceWith([
      mongoError({
        code: 2,
        codeName: 'BadValue',
        message:
          'error processing query: planner returned error :: caused by :: hint provided does not correspond to an existing index',
      }),
      rows(1),
    ]);

    const page = await service.listPage(TENANT, {});

    expect(calls.map((c) => c.hint)).toEqual([
      RESOURCE_IDS_COVERING_INDEX,
      RESOURCE_IDS_FALLBACK_INDEX,
    ]);
    expect(page.items).toHaveLength(1);
  });

  it('maps a Mongo timeout to 503', async () => {
    const { service } = await serviceWith([
      mongoError({ code: 50, codeName: 'MaxTimeMSExpired' }),
    ]);
    await expect(service.listPage(TENANT, {})).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('maps a timeout on the fallback query to 503', async () => {
    const { service } = await serviceWith([
      mongoError({
        code: 2,
        codeName: 'BadValue',
        message: 'hint provided does not correspond to an existing index',
      }),
      mongoError({ code: 50, codeName: 'MaxTimeMSExpired' }),
    ]);
    await expect(service.listPage(TENANT, {})).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('maps any other Mongo failure to 502, without retrying a non-hint BadValue', async () => {
    const { service, calls } = await serviceWith([
      mongoError({ code: 2, codeName: 'BadValue', message: 'bad projection' }),
    ]);
    await expect(service.listPage(TENANT, {})).rejects.toBeInstanceOf(
      BadGatewayException,
    );
    expect(calls).toHaveLength(1);
  });
});
