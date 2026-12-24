import type { EligibilityFields } from '../eligibility-demote';

export type DocumentFacts = EligibilityFields & { docId: string; key: string };

type Row = { id: string; cacheKey: string };

type Reads = {
  stored: (keys: string[]) => Promise<(DocumentFacts | null | undefined)[]>;
  open: (ids: string[]) => Promise<ReadonlyMap<string, DocumentFacts>>;
  keep: (entries: Record<string, DocumentFacts>) => unknown;
};

const PART_SIZE = 250;
const PARTS_AT_ONCE = 4;

/** The document facts of one search: the lists share each read, in flight or done. */
export class DocumentFactsReads {
  private readonly asked = new Map<
    string,
    Promise<DocumentFacts | undefined>
  >();
  private readonly waiting: (() => void)[] = [];
  private running = 0;

  constructor(private readonly reads: Reads) {}

  of(rows: Row[]): Promise<(DocumentFacts | undefined)[]> {
    this.ask(rows.filter(({ cacheKey }) => !this.asked.has(cacheKey)));
    return Promise.all(rows.map(({ cacheKey }) => this.asked.get(cacheKey)));
  }

  private ask(rows: Row[]): void {
    const unique = [
      ...new Map(rows.map((row) => [row.cacheKey, row])).values(),
    ];
    if (unique.length === 0) return;
    const stored = this.reads.stored(unique.map(({ cacheKey }) => cacheKey));
    const opened = stored.then((found) =>
      this.openInParts(unique.filter((_, i) => !found[i])),
    );
    unique.forEach(({ id, cacheKey }, i) => {
      const facts = Promise.all([stored, opened]).then(
        async ([found, parts]) =>
          found[i] ?? (await parts.get(cacheKey))?.get(id),
      );
      facts.catch(() => this.asked.delete(cacheKey));
      this.asked.set(cacheKey, facts);
    });
  }

  private openInParts(rows: Row[]) {
    const parts = new Map<string, ReturnType<Reads['open']>>();
    for (let at = 0; at < rows.length; at += PART_SIZE) {
      const part = rows.slice(at, at + PART_SIZE);
      const read = this.openPart(part);
      for (const { cacheKey } of part) parts.set(cacheKey, read);
    }
    return parts;
  }

  private async openPart(rows: Row[]) {
    await this.takeTurn();
    try {
      const read = await this.reads.open(rows.map(({ id }) => id));
      void this.reads.keep(
        Object.fromEntries(
          rows.flatMap(({ id, cacheKey }) => {
            const facts = read.get(id);
            return facts ? [[cacheKey, facts] as const] : [];
          }),
        ),
      );
      return read;
    } finally {
      this.passTurn();
    }
  }

  private async takeTurn(): Promise<void> {
    if (this.running < PARTS_AT_ONCE) {
      this.running++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private passTurn(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.running--;
  }
}
