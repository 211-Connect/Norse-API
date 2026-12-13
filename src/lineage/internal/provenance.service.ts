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

/** Cells evaluated at once; the pool holds four Snowflake connections. */
const CONCURRENCY = 4;

/**
 * Value Provenance for a batch of cells (ISS-2997). Cells are evaluated one by one, four at a
 * time; ISS-2999 makes the batch set-based. A caller's mistake is a 400 for the whole request;
 * a source that cannot be read is a 503 for the whole request, so every cell of a 200 is a fact
 * the caller may store (ADR 0039 decision 12).
 */
@Injectable()
export class ProvenanceService {
  private readonly logger = new Logger(ProvenanceService.name);

  constructor(
    @Inject(LINEAGE_EVENTS) private readonly events: LineageEventsCollection,
    @Inject(SEARCH_IDS) private readonly search: SearchIds,
    @Inject(LINEAGE_WAREHOUSE) private readonly warehouse: LineageWarehouse,
  ) {}

  async provenance(cells: ProvenanceCell[]): Promise<CellResult[]> {
    try {
      const schemas = await this.writerSchemas(cells);
      const sources = {
        events: this.events,
        search: this.search,
        warehouse: this.warehouse,
      };
      const results: CellResult[] = new Array(cells.length);
      let next = 0;
      const worker = async () => {
        while (next < cells.length) {
          const i = next++;
          results[i] = await evaluateCell(
            cells[i],
            schemas.get(cells[i].resourceWriterId)!,
            sources,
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
  ): Promise<FieldLineage> {
    try {
      const schema = (
        await this.writerSchemas([{ resourceWriterId } as ProvenanceCell])
      ).get(resourceWriterId)!;
      const [epoch, events, bindings] = await Promise.all([
        this.warehouse.latestRun(schema),
        eltEvents(this.events, schema),
        bindingsOf(this.events, schema),
      ]);
      const columns = events
        .flatMap((e) => columnsOfEvent(e, sourcePrefix))
        .sort(
          (a, b) =>
            a.table.localeCompare(b.table) || a.column.localeCompare(b.column),
        );
      return { schema, epoch, columns, bindings };
    } catch (error) {
      if (error instanceof LineageUnavailableError) {
        throw new ServiceUnavailableException(
          `Lineage unavailable: ${error.message}`,
        );
      }
      throw error;
    }
  }

  /** Each Resource Writer's staging schema; an unknown writer is a 400. */
  private async writerSchemas(
    cells: ProvenanceCell[],
  ): Promise<Map<string, string>> {
    const ids = [...new Set(cells.map((c) => c.resourceWriterId))];
    const found = await Promise.all(
      ids.map((id) => this.warehouse.writerSchema(id)),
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
