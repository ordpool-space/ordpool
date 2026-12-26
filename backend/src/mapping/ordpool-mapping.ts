import { MappingArea } from './mapping-row';

const CONTENT_DISPATCH = 'backend/src/api/explorer/_ordpool/ordpool.routes.content-dispatch.test.ts';
const BACKFILL = 'backend/src/api/ordpool-ots-backfill.test.ts';

/** The rows of the repo's `docs/*-mapping.md` whose code and test live in the backend. */
export const BACKEND_MAPPING: readonly MappingArea[] = [
  {
    name: 'ord-envelope',
    doc: 'docs/ord-envelope-mapping.md',
    rows: [
      { id: 'FLD-02', value: 'no body = 404 no-store', status: 'match', ref: 'B-02', test: CONTENT_DISPATCH },
      { id: 'FLD-08', value: 'first delegate field only', status: 'match', ref: 'B-03', test: 'backend/src/api/explorer/_ordpool/ordpool-inscriptions.api.test.ts' },
      { id: 'FLD-10', value: '406 if not accepted', status: 'match', ref: 'B-01, C-01', test: 'backend/src/api/explorer/_ordpool/ordpool-content-encoding.test.ts' },
      { id: 'FLD-10b', value: '406 on /preview too', status: 'match', ref: 'B-01', test: CONTENT_DISPATCH },
      { id: 'FLD-26', value: 'octet-stream fallback', status: 'match', ref: 'B-02', test: CONTENT_DISPATCH },
      { id: 'X-15', value: 'first inscription 767430', status: 'match', ref: 'X-15', test: 'backend/src/tasks/_ordpool/detect-pre-first-inscription-height.test.ts' },
    ],
  },
  { name: 'runes', doc: 'docs/runes-mapping.md', rows: [] },
  { name: 'ord-json-api', doc: 'docs/ord-json-api-mapping.md', rows: [] },
  {
    name: 'parser-protocols',
    doc: 'docs/parser-protocols-mapping.md',
    rows: [
      { id: 'OTSAPI-01', value: '404 body "Not found" = not-found', status: 'match', ref: 'X-14', test: 'backend/src/api/explorer/_ordpool/ordpool.routes.test.ts' },
      { id: 'OTSAPI-05', value: '1 or 2 outputs, root in the last', status: 'match', ref: 'B-56', test: BACKFILL },
      { id: 'OTSAPI-06', value: 'fee from the tx', status: 'match', ref: 'B-55', test: BACKFILL },
      { id: 'OTSAPI-06b', value: 'block, fee and root from the tx', status: 'match', ref: 'B-55, B-56', test: 'backend/src/api/ordpool-ots-poller.test.ts' },
      { id: 'ALK-11', value: 'subfrost and sandshrew', status: 'deliberate', ref: 'B-59', test: 'backend/src/api/explorer/_ordpool/alkanes-rpc-config.test.ts' },
    ],
  },
];
