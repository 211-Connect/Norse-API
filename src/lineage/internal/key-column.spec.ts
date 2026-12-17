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

  it("reads each VisionLink API table by its entity's id (WA211 v2)", () => {
    const tables = {
      VISIONLINK_CONNECT211_AGENCY_API: 'AGENCY_ID',
      VISIONLINK_CONNECT211_PROGRAM_API: 'PROGRAM_ID',
      VISIONLINK_CONNECT211_SERVICE_API: 'SERVICE_ID',
      VISIONLINK_CONNECT211_SITE_API: 'SITE_ID',
    };
    for (const [table, key] of Object.entries(tables)) {
      // Every API table also carries the other entities' ids as foreign keys.
      const columns = [
        'AGENCY_ID',
        'PROGRAM_ID',
        'SERVICE_ID',
        'SITE_ID',
        'NAME',
      ];
      expect([table, pickKeyColumn(table, columns)]).toEqual([table, key]);
    }
  });

  it('never guesses a key the table does not have', () => {
    expect(pickKeyColumn('SOMETHING', ['NAME', 'SITE'])).toBeNull();
  });
});
