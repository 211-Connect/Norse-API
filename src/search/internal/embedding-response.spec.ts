import { isUsableEmbedding } from './embedding-response';

describe('isUsableEmbedding', () => {
  it('accepts finite number arrays only', () => {
    expect(isUsableEmbedding([0.1, -2])).toBe(true);
    expect(isUsableEmbedding([])).toBe(false);
    expect(isUsableEmbedding([NaN])).toBe(false);
    expect(isUsableEmbedding([Infinity])).toBe(false);
    expect(isUsableEmbedding(['1'])).toBe(false);
    expect(isUsableEmbedding(undefined)).toBe(false);
    expect(isUsableEmbedding('abc')).toBe(false);
  });
});
