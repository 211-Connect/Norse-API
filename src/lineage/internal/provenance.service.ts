import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { identifier, UnsafeIdentifierError } from './identifiers';
import {
  LINEAGE_EVENTS,
  LINEAGE_WAREHOUSE,
  LineageEventsCollection,
  LineageUnavailableError,
  LineageWarehouse,
  SEARCH_IDS,
  SearchIds,
} from './lineage.ports';
import type { CellResult, ProvenanceCell } from './lineage.types';
import { LineageCache } from './lineage-cache';
import { gatedWarehouse, LineageLane, LineageLanes } from './lineage-lanes';
import { evaluateCell } from './provenance-evaluator';
import {
  bindingsOf,
  columnsOfEvent,
  eltEvents,
  FieldLineageBinding,
  FieldLineageColumn,
} from './field-lineage';

export interface FieldLineage {
  schema: string;
  epoch: string | null;
  columns: FieldLineageColumn[];
  bindings: FieldLineageBinding[];
}

/**
 * Cells worked on at once per request. Snowflake concurrency is set by the lanes, not here, so
 * cached cells are answered while others wait for a slot.
 */
const CONCURRENCY = 8;

/**
 * Value Provenance for a batch of cells (ISS-2997). Cells are evaluated one by one, eight at a
 * time; ISS-2999 makes the batch set-based. A caller's mistake is a 400 for the whole request;
 * a source that cannot be read is a 503 for the whole request, so every cell of a 200 is a fact
 * the caller may store (ADR 0039 decision 12). Answers are cached by the writer's lineage epoch,
 * and every Snowflake query takes a slot in the caller's lane (ISS-3000). A lane already running
 * its limit of requests, or a full lane queue, throws LineageSaturatedError, which the
 * controller answers with 429.
 */
@Injectable()
export class ProvenanceService {
  private readonly logger = new Logger(ProvenanceService.name);

  constructor(
    @Inject(LINEAGE_EVENTS) private readonly events: LineageEventsCollection,
    @Inject(SEARCH_IDS) private readonly search: SearchIds,
    @Inject(LINEAGE_WAREHOUSE) private readonly warehouse: LineageWarehouse,
    private readonly cache: LineageCache,
    private readonly lanes: LineageLanes,
  ) {}

  async provenance(
    cells: ProvenanceCell[],
    lane: LineageLane = 'bulk',
  ): Promise<CellResult[]> {
    return this.lanes.admit(lane, () => this.evaluate(cells, lane));
  }

  private async evaluate(
    cells: ProvenanceCell[],
    lane: LineageLane,
  ): Promise<CellResult[]> {
    try {
      const warehouse = gatedWarehouse(this.warehouse, this.lanes, lane);
      const schemas = await this.writerSchemas(cells, warehouse);
      const epochs = await this.epochs(
        [...new Set(schemas.values())],
        warehouse,
      );
      const sources = { events: this.events, search: this.search, warehouse };
      const results: CellResult[] = new Array(cells.length);
      let next = 0;
      const worker = async () => {
        while (next < cells.length) {
          const i = next++;
          const schema = schemas.get(cells[i].resourceWriterId)!;
          results[i] = await this.cache.cell(
            cells[i],
            epochs.get(schema) ?? null,
            () => evaluateCell(cells[i], schema, sources),
          );
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(CONCURRENCY, cells.length) }, worker),
      );
      return results;
    } catch (error) {
      if (error instanceof LineageUnavailableError) {
        throw new ServiceUnavailableException(
          `Lineage unavailable: ${error.message}`,
        );
      }
      if (error instanceof UnsafeIdentifierError) {
        // Stored lineage named something that cannot be read safely: not a fact about the cell.
        this.logger.error(
          `unsafe identifier in stored lineage: ${error.message}`,
        );
        throw new ServiceUnavailableException(
          'Lineage unavailable: stored lineage is unreadable',
        );
      }
      throw error;
    }
  }

  /**
   * Field Lineage for one Resource Writer's Writer ELT project (ISS-2998). `sourcePrefix` is
   * the writer's source-table prefix as Record Push's lineage spec names it (AIRTABLE_); without
   * it, source tables are those the lineage reads from a *_SOURCE database.
   */
  async fieldLineage(
    resourceWriterId: string,
    sourcePrefix: string | null,
    lane: LineageLane = 'bulk',
  ): Promise<FieldLineage> {
    try {
      const warehouse = gatedWarehouse(this.warehouse, this.lanes, lane);
      const schema = (
        await this.writerSchemas(
          [{ resourceWriterId } as ProvenanceCell],
          warehouse,
        )
      ).get(resourceWriterId)!;
      const epoch = (await this.epochs([schema], warehouse)).get(schema)!;
      return await this.cache.fieldLineage(
        resourceWriterId,
        epoch,
        sourcePrefix,
        async () => {
          const [events, bindings] = await Promise.all([
            eltEvents(this.events, schema),
            bindingsOf(this.events, schema),
          ]);
          const columns = events
            .flatMap((e) => columnsOfEvent(e, sourcePrefix))
            .sort(
              (a, b) =>
                a.table.localeCompare(b.table) ||
                a.column.localeCompare(b.column),
            );
          return { schema, epoch, columns, bindings };
        },
      );
    } catch (error) {
      if (error instanceof LineageUnavailableError) {
        throw new ServiceUnavailableException(
          `Lineage unavailable: ${error.message}`,
        );
      }
      throw error;
    }
  }

  /** Each writer schema's lineage epoch (cached a minute per process). */
  private async epochs(
    schemas: string[],
    warehouse: LineageWarehouse,
  ): Promise<Map<string, string | null>> {
    const runs = await Promise.all(
      schemas.map((s) => this.cache.epoch(s, () => warehouse.latestRun(s))),
    );
    return new Map(schemas.map((s, i) => [s, runs[i]]));
  }

  /** Each Resource Writer's staging schema; an unknown writer is a 400. */
  private async writerSchemas(
    cells: ProvenanceCell[],
    warehouse: LineageWarehouse,
  ): Promise<Map<string, string>> {
    const ids = [...new Set(cells.map((c) => c.resourceWriterId))];
    const found = await Promise.all(
      ids.map((id) =>
        this.cache.writerSchema(id, () => warehouse.writerSchema(id)),
      ),
    );
    const unknown = ids.filter((_, i) => !found[i]);
    if (unknown.length) {
      throw new BadRequestException(
        `Unknown Resource Writer: ${unknown.join(', ')}`,
      );
    }
    return new Map(ids.map((id, i) => [id, identifier(found[i]!)]));
  }
}
