import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectConnection } from '@nestjs/mongoose';
import type { Connection } from 'mongoose';
import {
  LineageEventsCollection,
  LineageUnavailableError,
  SearchIds,
} from './lineage.ports';

/** Server-side limit on every lineage read from Mongo; a slower read is Lineage Unavailable. */
export const LINEAGE_MONGO_MAX_TIME_MS = 10_000;
const bounded = { maxTimeMS: LINEAGE_MONGO_MAX_TIME_MS };

const unavailable = (what: string) => (error: unknown) => {
  throw new LineageUnavailableError(
    `${what}: ${error instanceof Error ? error.message : String(error)}`,
  );
};

/** openlineage.events (read-only), in the database LINEAGE_EVENTS_DATABASE names. */
@Injectable()
export class MongoLineageEvents implements LineageEventsCollection {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly config: ConfigService,
  ) {}

  private events() {
    const db =
      this.config.get<string>('lineage.eventsDatabase') || 'openlineage';
    return this.connection.useDb(db, { useCache: true }).collection('events');
  }

  /** At most 500: a writer has a few dozen ELT models, one event each. */
  async find(filter: Record<string, unknown>, sort: Record<string, 1 | -1>) {
    return this.events()
      .find(filter, { sort, ...bounded })
      .limit(500)
      .toArray()
      .then((docs) => docs as Record<string, unknown>[])
      .catch(unavailable('openlineage.events'));
  }

  async findOne(filter: Record<string, unknown>, sort: Record<string, 1 | -1>) {
    return this.events()
      .findOne(filter, { sort, ...bounded })
      .then((doc) => (doc as Record<string, unknown> | null) ?? null)
      .catch(unavailable('openlineage.events'));
  }
}

/** search_engine services and organizations: a search id to its staging id (ADR 0039 decision 5). */
@Injectable()
export class MongoSearchIds implements SearchIds {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  async serviceStagingId(searchId: string): Promise<string | null> {
    const doc = await this.connection
      .collection('services')
      .findOne(
        { serviceId: searchId },
        {
          projection: { stagingServiceId: 1 },
          ...bounded,
        },
      )
      .catch(unavailable('search_engine.services'));
    return typeof doc?.stagingServiceId === 'string'
      ? doc.stagingServiceId
      : null;
  }

  /** stagingOrganizationId when the reader wrote it (ISS-2995), else a service naming the org. */
  async organizationStagingId(searchId: string): Promise<string | null> {
    const org = await this.connection
      .collection('organizations')
      .findOne(
        { organizationId: searchId },
        { projection: { stagingOrganizationId: 1 }, ...bounded },
      )
      .catch(unavailable('search_engine.organizations'));
    if (typeof org?.stagingOrganizationId === 'string')
      return org.stagingOrganizationId;
    const service = await this.connection
      .collection('services')
      .findOne(
        { organizationId: searchId },
        { projection: { 'organization.ID': 1 }, ...bounded },
      )
      .catch(unavailable('search_engine.services'));
    const id = (service?.organization as { ID?: unknown } | undefined)?.ID;
    return typeof id === 'string' ? id : null;
  }
}
