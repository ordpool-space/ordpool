# parser-protocols mapping: OpenTimestamps calendars and Bitmap against ordpool

This mapping is binding (see `CLAUDE.md`, section "Mappings of foreign sources of truth"). Code follows it. Deviations and changes only with the maintainer's explicit yes. Read it before any change to the OTS calendar poller, the upgrade proxy or the bitmap view.

It covers the rows whose code lives in this repo: the backend's calendar poller, backfill and upgrade proxy, and the frontend's stamp queue and bitmap view. Protocol decoding is `ordpool-parser`'s, in its own `docs/parser-protocols-mapping.md`.

Each table row is mirrored in a code table and checked by a sync spec: `backend/src/mapping/` with `backend/src/mapping/mapping-doc-sync.test.ts` for rows whose Test is under `backend/`, `frontend/src/app/mapping/` with `frontend/src/app/mapping/mapping-doc-sync.spec.ts` for rows under `frontend/`. ID, Value, Status, Ref and Test must match, and the Test file holds a test whose title starts with the row id and runs the production code. Status is `match`, `deliberate` (a recorded deviation, its test pins today's behaviour) or `n/a`. Ref names the id in the deviation list, `-` if none.

## Sources

| What | Repo | Version |
|---|---|---|
| OpenTimestamps calendar | opentimestamps/opentimestamps-server | `1e955ea3b036453bf795505d923f2643f773810c` (`otsserver/rpc.py`, `otsserver/stamper.py`) |
| Bitmap indexing rules | bestinslot-xyz/OPI | `b1eea5ca18979d7b566f3136020efde791ad2f72` (`crates/opi-bitmap/src/rules.rs`) |

Principle: a calendar's own JSON names its transactions; everything recorded about one (Merkle root, fee, fee rate) is read from the transaction itself via our electrs. Bitmap validity (the first non-cursed claim of a number) is index state, and ordpool runs no bitmap index, so the view shows a claim and never calls it valid.

## Rows

| ID | Source (citation) | Value | Our code | Variants | Status | Ref | Test |
|---|---|---|---|---|---|---|---|
| OTSAPI-01 | `/timestamp/<commitment>` answers 404 with the pending reason while pending, and 404 with exactly `Not found` when the calendar does not hold the commitment (rpc.py:158-190) | `404 body "Not found" = not-found` | the upgrade proxy maps the two to `{"status":"pending"}` and `{"status":"not-found"}` (backend/src/api/explorer/_ordpool/ordpool.routes.ts) | all calendars | match | X-14 | `backend/src/api/explorer/_ordpool/ordpool.routes.test.ts` |
| OTSAPI-01b | `Not found` is also answered briefly for a commitment still in the journal, cacheable 60 s (rpc.py:178-185) | `not-found after 5 poll intervals` | `calendarResultFromProxy`: pending for the first five poll intervals after submitting, then "not found at this calendar" | all calendars | match | X-14 | `frontend/src/app/components/_ordpool/ots-stamp-verify/ots-not-found.spec.ts` |
| OTSAPI-05 | A commit has one input and either [change, OP_RETURN] or, when the change would be dust, [OP_RETURN] alone (stamper.py:32, 241-264) | `1 or 2 outputs, root in the last` | `looksLikeCalendarCommit`, `extractMerkleRoot` (backend/src/api/ordpool-ots-backfill.ts) | all calendars | match | B-56 | `backend/src/api/ordpool-ots-backfill.test.ts` |
| OTSAPI-06 | The fee is what the transaction paid | `fee from the tx` | `commitFee`: electrs `fee` and `fee / (weight / 4)` with two decimals, `null` instead of a stand-in 0 (backend/src/api/ordpool-ots-backfill.ts) | all calendars | match | B-55 | `backend/src/api/ordpool-ots-backfill.test.ts` |
| OTSAPI-06b | as OTSAPI-06 | `fee and root from the tx` | the poller records root, fee and rate only from the tx via electrs and skips a tx electrs cannot give (retried next poll); `repairZeroFees` rereads rows stored with fee 0 on every tick (backend/src/api/ordpool-ots-poller.ts) | all calendars | match | B-55, B-56 | `backend/src/api/ordpool-ots-poller.test.ts` |
| ALK-11 | HQ rule "No closed-source backend behind our products" | `subfrost and sandshrew` | Alkanes names and symbols come from the public JSON-RPC endpoints `mainnet.subfrost.io` and `mainnet.sandshrew.io` (backend/src/api/explorer/_ordpool/alkanes-rpc-config.ts); an own source means running an Alkanes indexer, the maintainer's call | mainnet | deliberate | B-59 | `backend/src/api/explorer/_ordpool/alkanes-rpc-config.test.ts` |
| BMP-04 | A claim is `<digits>.bitmap`, no leading zero, in the raw body of a `text/plain` inscription, at most the inscribing block's height (rules.rs:13-28, 79) | `text/plain raw body, n <= own height` | `bitmapClaimNumber`, `bitmapClaimFitsHeight` (frontend/src/app/components/_ordpool/digital-artifact-viewer/inscription-viewer/bitmap-claim.ts) | mainnet | match | B-60 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/inscription-viewer/bitmap-claim.spec.ts` |
| BMP-04b | The first non-cursed claim of a number wins (rules.rs:64-95) | `validity unknown, no bitmap index` | the view says "Claims bitmap N. Whether it is the valid bitmap N (the first non-cursed claim) is unknown: ordpool runs no bitmap index." | mainnet | deliberate | B-60 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/inscription-viewer/inscription-viewer.component.spec.ts` |

## Open

None.
