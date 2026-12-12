export function isUsableEmbedding(v: unknown): v is number[] {
  return (
    Array.isArray(v) &&
    v.length > 0 &&
    v.every((n) => typeof n === 'number' && Number.isFinite(n))
  );
}

export class EmbeddingStatusError extends Error {
  constructor(
    readonly status: number,
    text: string,
  ) {
    super(`Embedding API returned ${status}: ${text}`);
    this.name = 'EmbeddingStatusError';
  }
}
