# ord-json-api mapping: ord's JSON API against ordpool

This mapping is binding (see `CLAUDE.md`, section "Mappings of foreign sources of truth"). Code follows it. Deviations and changes only with the maintainer's explicit yes. Read it before any change to how ordpool reads ord.

It covers the rows whose code lives in this repo: the frontend's ord client `frontend/src/app/services/ordinals/ord-api.service.ts`. The ord instance that answers (ord-proxy) and the other consumers have their own mappings.

Each table row is mirrored in the code table `frontend/src/app/mapping/` and checked by `frontend/src/app/mapping/mapping-doc-sync.spec.ts`: ID, Value, Status, Ref and Test must match, and the Test file holds a test whose title starts with the row id and runs the production code. Status is `match`, `deliberate` (a recorded deviation, its test pins today's behaviour) or `n/a`. Ref names the id in the deviation list, `-` if none.

## Sources

| What | Version |
|---|---|
| ord as built for our regtest and our ord instance | cat21-ord `f11b60730ce32461ac40ece116a29b84b618a10f` (0.27.0-27) |
| Files | `docs/src/guides/api.md`, `src/subcommand/server.rs`, `src/index/entry.rs`, `crates/ordinals/src/terms.rs`, `crates/ordinals/src/pile.rs` |
| Upstreams | `environment.prod.ts`: `https://ord.ordpool.space` (our ord instance), then `https://ordinals.unisat.io` as a display-only fallback; trusted reads never fall back |

## Rows

| ID | Source (citation) | Value | Our code | Variants | Status | Ref | Test |
|---|---|---|---|---|---|---|---|
| GEN-01 | JSON only with `Accept: application/json`; cat21-ord with `--disable-html` requires the header to equal it (api.md:4-6; server.rs:780) | `Accept: application/json` | `getOrdJson` sets exactly that header | all | match | - | `frontend/src/app/services/ordinals/ord-json-api.contract.spec.ts` |
| GEN-03 | u128 fields are bare JSON numbers (pile.rs:5; entry.rs:45,48,50; terms.rs:5-6) | `number until parseOrdJson` | `HttpClient` parses them as `number`, rounded above 2^53; the types say so (`number \| bigint`), and the viewer does not show a rounded figure | all | deliberate | D-17, B-10 | `frontend/src/app/services/ordinals/ord-json-api.contract.spec.ts` |
| RUN-01 | `terms: Option<Terms>` and `symbol: Option<char>` arrive as `null` (entry.rs) | `terms and symbol nullable` | `RuneEntry.terms` and `.symbol` are typed nullable; `toRuneEntryFacts` keeps the nulls | all | match | D-17 | `frontend/src/app/services/ordinals/ord-json-api.contract.spec.ts` |
| BLK-03 | `inscriptions` lists all inscriptions of the block (server.rs:1729) | `unused, 8 on ord-proxy` | `getBlockData` reads `/block/<h>`, where ord-proxy lists the 8 featured ones (server.rs:1740); nothing calls it | all | deliberate | D-15 | `frontend/src/app/services/ordinals/ord-json-api.contract.spec.ts` |

## Open

- GEN-03 becomes `match` when the frontend pins the SDK's `parseOrdJson`.
