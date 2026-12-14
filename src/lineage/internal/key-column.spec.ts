import { pickKeyColumn } from './key-column';
import { loadFixture } from './testing/fixture-sources';

describe('pickKeyColumn', () => {
  it("picks every raw table's key in the shared fixture", () => {
    const raw = Object.entries(loadFixture().tables).filter(
      ([, t]) => t.keyColumn,
    );
    expect(raw.length).toBeGreaterThan(0);
    for (const [name, table] of raw) {
      const tableName = name.split('.').pop()!;
      expect([
        name,
        pickKeyColumn(tableName, Object.keys(table.columns)),
      ]).toEqual([name, table.keyColumn]);
    }
  });

  it('never guesses a key the table does not have', () => {
    expect(pickKeyColumn('SOMETHING', ['NAME', 'SITE'])).toBeNull();
  });
});
