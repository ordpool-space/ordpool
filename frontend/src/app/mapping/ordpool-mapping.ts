import { MappingArea } from './mapping-row';

const VIEWERS = 'frontend/src/app/components/_ordpool/digital-artifact-viewer';
const INSCRIPTION_VIEWER = `${VIEWERS}/inscription-viewer/inscription-viewer.component.spec.ts`;
const RUNESTONE_VIEWER = `${VIEWERS}/runestone-viewer/runestone-viewer.component.spec.ts`;
const RUNESTONE_EFFECTS = `${VIEWERS}/runestone-viewer/runestone-effects.spec.ts`;
const ORD_NETWORK = 'frontend/src/app/services/ordinals/ord-api.service.network.spec.ts';
const ORD_JSON = 'frontend/src/app/services/ordinals/ord-json-api.contract.spec.ts';

/** The rows of the repo's `docs/*-mapping.md` whose code and test live in the frontend. */
export const FRONTEND_MAPPING: readonly MappingArea[] = [
  {
    name: 'ord-envelope',
    doc: 'docs/ord-envelope-mapping.md',
    rows: [
      { id: 'FLD-02b', value: 'no body = "No body"', status: 'match', ref: 'B-02', test: INSCRIPTION_VIEWER },
      { id: 'FLD-08b', value: 'first delegate field only', status: 'match', ref: 'B-03', test: INSCRIPTION_VIEWER },
      { id: 'FLD-08c', value: 'first delegate field only', status: 'match', ref: 'B-03', test: 'frontend/src/app/components/ord-data/ord-data.component.delegate.spec.ts' },
    ],
  },
  {
    name: 'runes',
    doc: 'docs/runes-mapping.md',
    rows: [
      { id: 'ENV-12', value: 'empty payload = Runestone', status: 'match', ref: 'B-14', test: RUNESTONE_VIEWER },
      { id: 'RUN-08', value: 'reserved name from ord', status: 'match', ref: 'B-15', test: RUNESTONE_VIEWER },
      { id: 'IDX-10', value: 'mintable(height), unknown if cap reached since', status: 'match', ref: 'B-05, B-09', test: RUNESTONE_EFFECTS },
      { id: 'IDX-11', value: 'max start, min end, end exclusive', status: 'match', ref: '-', test: RUNESTONE_EFFECTS },
      { id: 'IDX-12', value: '0:0 = etched rune', status: 'match', ref: 'B-06', test: RUNESTONE_VIEWER },
      { id: 'IDX-13', value: '0 = all remaining, else up to', status: 'match', ref: 'B-06', test: RUNESTONE_EFFECTS },
      { id: 'IDX-14', value: 'output == outputs = every output', status: 'match', ref: 'B-06', test: RUNESTONE_EFFECTS },
      { id: 'IDX-17', value: 'cenotaph etching and mint shown', status: 'match', ref: 'B-13', test: RUNESTONE_VIEWER },
      { id: 'FE-02', value: 'terms null = not mintable', status: 'match', ref: 'B-07', test: RUNESTONE_VIEWER },
      { id: 'FE-04', value: 'missing cap = 0', status: 'match', ref: 'B-11', test: RUNESTONE_VIEWER },
      { id: 'FE-05', value: 'creates a rune only per ord', status: 'match', ref: 'B-08', test: RUNESTONE_VIEWER },
      { id: 'PIL-04', value: 'formatRunePile', status: 'match', ref: 'B-12', test: RUNESTONE_EFFECTS },
      { id: 'PIL-05', value: 'u128 exact', status: 'match', ref: 'B-10', test: ORD_JSON },
      { id: 'NET-03', value: 'no testnet upstream', status: 'deliberate', ref: 'X-01', test: ORD_NETWORK },
      { id: 'NET-04', value: 'isMainnet constant', status: 'deliberate', ref: 'X-01', test: ORD_NETWORK },
      { id: 'CEN-01', value: 'all flaws listed', status: 'deliberate', ref: 'D-06', test: RUNESTONE_VIEWER },
      { id: 'CEN-03', value: 'flaw id in words', status: 'deliberate', ref: 'D-06', test: RUNESTONE_VIEWER },
      { id: 'IDX-11b', value: 'offset shown relative', status: 'deliberate', ref: 'D-06', test: RUNESTONE_VIEWER },
      { id: 'IDX-18', value: 'missing symbol = None', status: 'deliberate', ref: 'D-06', test: RUNESTONE_VIEWER },
      { id: 'FE-01', value: 'break after first spacer', status: 'deliberate', ref: 'D-06', test: `${VIEWERS}/runestone-viewer/runestone-id-to-text.component.spec.ts` },
      { id: 'FE-03', value: 'unisat display fallback', status: 'deliberate', ref: 'D-06', test: ORD_NETWORK },
      { id: 'PIL-07', value: 'pile then name', status: 'deliberate', ref: 'D-06', test: 'frontend/src/app/components/_ordpool/rune-label.helper.spec.ts' },
    ],
  },
  {
    name: 'ord-json-api',
    doc: 'docs/ord-json-api-mapping.md',
    rows: [
      { id: 'GEN-01', value: 'Accept: application/json', status: 'match', ref: '-', test: ORD_JSON },
      { id: 'GEN-03', value: 'parseOrdJson', status: 'match', ref: 'D-17, B-10', test: ORD_JSON },
      { id: 'RUN-01', value: 'terms and symbol nullable', status: 'match', ref: 'D-17', test: ORD_JSON },
      { id: 'BLK-03', value: 'unused, 8 on ord-proxy', status: 'deliberate', ref: 'D-15', test: ORD_JSON },
    ],
  },
  {
    name: 'parser-protocols',
    doc: 'docs/parser-protocols-mapping.md',
    rows: [
      { id: 'OTSAPI-01b', value: 'not-found after 5 poll intervals', status: 'match', ref: 'X-14', test: 'frontend/src/app/components/_ordpool/ots-stamp-verify/ots-not-found.spec.ts' },
      { id: 'STAMP-19', value: 'classification from the tx, else unknown', status: 'match', ref: 'B-50', test: `${VIEWERS}/stamp-viewer/stamp-viewer.component.spec.ts` },
      { id: 'BMP-04', value: 'text/plain raw body, n <= own height', status: 'match', ref: 'B-60', test: `${VIEWERS}/inscription-viewer/bitmap-claim.spec.ts` },
      { id: 'BMP-04b', value: 'validity unknown, no bitmap index', status: 'deliberate', ref: 'B-60', test: INSCRIPTION_VIEWER },
    ],
  },
];
