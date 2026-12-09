# ord-envelope mapping: ord against ordpool

This mapping is binding (see `CLAUDE.md`, section "Mappings of foreign sources of truth"). Code follows it. Deviations and changes only with the maintainer's explicit yes. Read it before any change to how ordpool serves or shows an inscription.

It covers the rows whose code lives in this repo: the `/content` and `/preview` routes of the backend and the inscription views of the frontend. Envelope decoding itself is `ordpool-parser`'s, in its own `docs/ord-envelope-mapping.md`.

Each table row is mirrored in a code table and checked by a sync spec: `backend/src/mapping/` with `backend/src/mapping/mapping-doc-sync.test.ts` for rows whose Test is under `backend/`, `frontend/src/app/mapping/` with `frontend/src/app/mapping/mapping-doc-sync.spec.ts` for rows under `frontend/`. ID, Value, Status, Ref and Test must match, and the Test file holds a test whose title starts with the row id and runs the production code. Status is `match` (our code does what the source prescribes), `deliberate` (a recorded deviation, its test pins today's behaviour) or `n/a` (variant not modelled). Ref names the id in the deviation list this row resolves or records, `-` if none.

## Sources

| What | Version |
|---|---|
| ord as built for our regtest and our ord instance | cat21-ord `f11b60730ce32461ac40ece116a29b84b618a10f` (0.27.0-27); the files below carry no fork changes |
| Files | `src/subcommand/server/r.rs` (`content_response`), `src/subcommand/server/accept_encoding.rs`, `src/subcommand/server/error.rs`, `src/inscriptions/inscription.rs`, `src/inscriptions/envelope.rs`, `src/inscriptions/tag.rs` |
| Parser | `ordpool-parser` `d8caafa548ef7cedc0ac22c814cc932c6e78d90f` (`hasBody`, `getDelegate()`, invalid-UTF-8 encoding as `""`, `rendersDirectly` ahead of decoding) |

Variants: ordpool v2 is mainnet-only. Behind Cloudflare the backend sees Cloudflare's own `accept-encoding: br, gzip` on every request (Cloudflare compression docs), not the visitor's, so `br` and `gzip` are always acceptable on api.ordpool.space and every other encoding gets 406.

## Rows

| ID | Source (citation) | Value | Our code | Variants | Status | Ref | Test |
|---|---|---|---|---|---|---|---|
| FLD-02 | A body of `None` (no field/body separator) makes `content_response` return `Ok(None)`, which the route turns into 404 "inscription <id> content not found" with `no-store` (envelope.rs:67-73; r.rs:333-335; error.rs:47-52) | `no body = 404 no-store` | `sendInscription` answers 404 when `hasBody` is false (backend/src/api/explorer/_ordpool/ordpool.routes.ts) | all | match | B-02 | `backend/src/api/explorer/_ordpool/ordpool.routes.content-dispatch.test.ts` |
| FLD-02b | ord's JSON `content_length` is `null` for a body of `None` (inscription.rs:255-257) | `no body = "No body"` | the inscription viewer says "No body" instead of a size (frontend/src/app/components/_ordpool/digital-artifact-viewer/inscription-viewer) | all | match | B-02 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/inscription-viewer/inscription-viewer.component.spec.ts` |
| FLD-08 | Only the FIRST delegate field is read; a malformed one means no delegate (tag.rs:77-90; inscription.rs:267-269) | `first delegate field only` | `$getInscriptionOrDelegeate` and `$getFirstImageInscription` use `getDelegate()` (backend/src/api/explorer/_ordpool/ordpool-inscriptions.api.ts) | all | match | B-03 | `backend/src/api/explorer/_ordpool/ordpool-inscriptions.api.test.ts` |
| FLD-08b | as FLD-08 | `first delegate field only` | the inscription viewer shows `getDelegate()` only | all | match | B-03 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/inscription-viewer/inscription-viewer.component.spec.ts` |
| FLD-08c | as FLD-08 | `first delegate field only` | ord-data links `getDelegate()` (frontend/src/app/components/ord-data, upstream file, HACK-marked) | all | match | B-03 | `frontend/src/app/components/ord-data/ord-data.component.delegate.spec.ts` |
| FLD-10 | The encoding is forwarded only when the request's `Accept-Encoding` lists it (split on `,`, q-value dropped, trimmed, case-sensitive; a missing header is `""`), else 406 "inscription content encoding `X` is not acceptable." (accept_encoding.rs:27-38; r.rs:310-331; error.rs:30-44). An encoding with a control character is no header value and counts as absent; invalid UTF-8 is `""` (inscription.rs:263-265) | `406 if not accepted` | `decideContentEncoding`, decided before the body (backend/src/api/explorer/_ordpool/ordpool-content-encoding.ts) | all | match | B-01, C-01 | `backend/src/api/explorer/_ordpool/ordpool-content-encoding.test.ts` |
| FLD-10b | `/preview` serves an iframe type (`Media::Iframe`: html, svg with a body) through `content_response`, so the encoding rule applies before anything is decoded (server.rs preview; r.rs:310-331) | `406 on /preview too` | `getInscriptionPreview` sends a directly rendered type through `sendInscription`; the parser decides `rendersDirectly` before decoding (ordpool-parser d8caafa) | all | match | B-01 | `backend/src/api/explorer/_ordpool/ordpool.routes.content-dispatch.test.ts` |
| FLD-26 | Content-Type is the inscription's content type if it parses as a header value, else `application/octet-stream` (r.rs:302-308) | `octet-stream fallback` | `contentTypeHeader`; a non-ASCII type goes out as its UTF-8 bytes (backend/src/api/explorer/_ordpool/ordpool-content-encoding.ts) | all | match | B-02 | `backend/src/api/explorer/_ordpool/ordpool.routes.content-dispatch.test.ts` |
| X-15 | ord indexes no inscription below `first_inscription_height`, 767430 on mainnet (chain.rs:46-54; updater.rs:434-435) | `first inscription 767430` | the parser and `/content` check no height; the block statistics start at `getFirstInscriptionHeight` (backend/src/api/blocks.ts). Scan on 2026-12-09 with `backend/src/tasks/_ordpool/detect-pre-first-inscription-height.ts` as deployed on happysrv from ordpool `ff8a750` (ordpool-backend-build `a3b69c2`, deployed 00:57 UTC, ordpool-parser `0c6fab365e68b9ea96b54e488bca1b83ba0bfa00` per the build's lockfile): positive control 767430 at 04:53 UTC found `6fb976ab..i0`; the range 709632..767429 ran 05:02:31 to 06:37:45 UTC and found 0 envelopes in 57,798 blocks, so mainnet agrees with ord | mainnet | match | X-15 | `backend/src/tasks/_ordpool/detect-pre-first-inscription-height.test.ts` |

## Open

- FLD-26, content type `""`: ord sends an empty `Content-Type`; Express replaces an empty header with `application/octet-stream` when it sends a Buffer. Not yet decided.

Not yet transcribed: the rows of the source mapping whose code lives in `ordpool-parser` or `ordpool-sdk`, and the cosmetic properties rows (D-01).
