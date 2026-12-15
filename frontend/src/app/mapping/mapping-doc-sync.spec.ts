import * as fs from 'fs';
import * as path from 'path';

import { MappingArea, MappingRow } from './mapping-row';
import { FRONTEND_MAPPING } from './ordpool-mapping';

/**
 * Keeps the repo's `docs/<area>-mapping.md` and the frontend's code table in
 * step. A doc row is a table line whose first cell is a row id (`FLD-10`,
 * `OTSAPI-01b`); its columns are ID | Source | Value | Our code | Variants |
 * Status | Ref | Test. The rows whose Test is under `frontend/` must equal
 * FRONTEND_MAPPING (id, value, status, ref, test, doc order); every Test file
 * must exist and hold a test whose title starts with the row id. The backend
 * runs the same check for its rows (backend/src/mapping).
 */
const REPO = path.join(__dirname, '../../../..');
const ROW_ID = /^[A-Z][A-Z0-9]*-\d+[a-z]?$/;

function splitRow(line: string): string[] {
  // a literal pipe inside a cell is written `\|`
  return line.trim().replace(/^\|/, '').replace(/\|$/, '')
    .split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
}

const stripTicks = (cell: string): string => cell.replace(/^`(.*)`$/, '$1');

function readDocRows(doc: string): MappingRow[] {
  const rows: MappingRow[] = [];
  for (const line of fs.readFileSync(path.join(REPO, doc), 'utf8').split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = splitRow(line);
    if (!ROW_ID.test(cells[0])) continue;
    if (cells.length !== 8) throw new Error(`${doc}: row ${cells[0]} has ${cells.length} cells, expected 8`);
    rows.push({ id: cells[0], value: stripTicks(cells[2]), status: cells[5] as MappingRow['status'], ref: cells[6], test: stripTicks(cells[7]) });
  }
  return rows;
}

describe('mapping docs and the frontend code table are in sync', () => {
  it('the table names every binding mapping doc in docs/', () => {
    const docs = fs.readdirSync(path.join(REPO, 'docs')).filter(f => f.endsWith('-mapping.md')).map(f => `docs/${f}`).sort();
    expect(FRONTEND_MAPPING.map(a => a.doc).sort()).toEqual(docs);
  });

  for (const area of FRONTEND_MAPPING as readonly MappingArea[]) {
    describe(area.name, () => {
      const docRows = readDocRows(area.doc);

      it('every doc row belongs to the backend or the frontend', () => {
        expect(docRows.filter(r => !/^(backend|frontend)\//.test(r.test)).map(r => r.id)).toEqual([]);
      });

      it('the frontend rows of the doc equal the code table, in doc order', () => {
        expect(docRows.filter(r => r.test.startsWith('frontend/'))).toEqual([...area.rows]);
      });

      it('row ids are unique in the doc', () => {
        const ids = docRows.map(r => r.id);
        expect(new Set(ids).size).toBe(ids.length);
      });

      it('every frontend row names a spec with a test titled by the row id', () => {
        const missing: string[] = [];
        for (const row of area.rows) {
          const file = path.join(REPO, row.test);
          if (!fs.existsSync(file)) {
            missing.push(`${row.id}: ${row.test} does not exist`);
            continue;
          }
          const title = new RegExp(`\\b(?:it|test|describe)\\(\\s*['"\`]${row.id}[ :]`);
          if (!title.test(fs.readFileSync(file, 'utf8'))) missing.push(`${row.id}: no test title starting with "${row.id}" in ${row.test}`);
        }
        expect(missing).toEqual([]);
      });
    });
  }
});
