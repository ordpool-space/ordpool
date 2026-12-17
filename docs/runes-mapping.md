# runes mapping: ord against ordpool

This mapping is binding (see `CLAUDE.md`, section "Mappings of foreign sources of truth"). Code follows it. Deviations and changes only with the maintainer's explicit yes. Read it before any change to the runestone viewer or to how ordpool reads runes from ord.

It covers the rows whose code lives in this repo: the runestone viewer and its effect rules in the frontend. Runestone decoding and the analyser's statistics are `ordpool-parser`'s, in its own `docs/runes-mapping.md`.

Each table row is mirrored in the code table `frontend/src/app/mapping/` and checked by `frontend/src/app/mapping/mapping-doc-sync.spec.ts`: ID, Value, Status, Ref and Test must match, and the Test file holds a test whose title starts with the row id and runs the production code. Status is `match`, `deliberate` (a recorded deviation, its test pins today's behaviour) or `n/a`. Ref names the id in the deviation list, `-` if none.

## Sources

| What | Version |
|---|---|
| ord as built for our regtest and our ord instance | cat21-ord `f11b60730ce32461ac40ece116a29b84b618a10f` (0.27.0-27); the rune files carry no fork changes |
| Files | `src/index/entry.rs` (`mintable`, `start`, `end`), `src/index/updater/rune_updater.rs`, `crates/ordinals/src/runestone.rs`, `crates/ordinals/src/rune.rs`, `crates/ordinals/src/pile.rs` |
| Family rule | `FAMILY_UX.md`: rune amounts go through the SDK's `formatRunePile` |

Principle: parsing is not indexing. Whether an etching created a rune and whether a mint was credited is ord's answer, read from our ord instance (`/tx/<txid>` names the etched rune, `/rune/<id>` gives the entry, `/blockheight` the indexed height) as a display read. Without that answer the viewer says "unknown" and claims nothing; an unconfirmed transaction is "unknown until the transaction confirms". The effect rules are pure functions in `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-effects.ts`.

Variants: ordpool v2 is mainnet-only.

## Rows

| ID | Source (citation) | Value | Our code | Variants | Status | Ref | Test |
|---|---|---|---|---|---|---|---|
| ENV-12 | An empty payload is a valid Runestone with no edicts, etching, mint or pointer (runestone.rs:121-126) | `empty payload = Runestone` | the viewer shows "Runestone without instructions" (runestone-viewer.component.html) | all | match | B-14 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component.spec.ts` |
| RUN-08 | An unnamed etching gets `Rune::reserved(block, tx)` (rune.rs:119-125; rune_updater.rs:359-371) | `reserved name from ord` | the name row shows ord's `/tx` etching name, marked "(reserved name)" | all | match | B-15 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component.spec.ts` |
| IDX-10 | A mint is credited only if `mintable(height)`: terms present, start/end window, `mints < cap` (entry.rs:59-83; rune_updater.rs:29-42) | `mintable(height), unknown if cap reached since` | `mintEffect`: ord's entry has today's mint count, so a rune at its cap today reads "unknown" for a past mint, never "credited" | all | match | B-05, B-09 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-effects.spec.ts` |
| IDX-11 | start = max(block + offset.0, height.0), end = min(block + offset.1, height.1), end exclusive (entry.rs:111-143, 70-74) | `max start, min end, end exclusive` | `mintStart`, `mintEnd` | all | match | - | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-effects.spec.ts` |
| IDX-12 | Edict id 0:0 is the rune etched in this tx, skipped without an etching (rune_updater.rs:60-68) | `0:0 = etched rune` | `isEtchedRuneRef`; the row names the etched rune or says "Ignored: no rune is etched here" | all | match | B-06 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component.spec.ts` |
| IDX-13 | Amount 0 moves all that is unallocated; any amount is capped at what is unallocated (rune_updater.rs:113-118) | `0 = all remaining, else up to` | `edictAmountText`: "All remaining" or "Up to N" | all | match | B-06 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-effects.spec.ts` |
| IDX-14 | `output == tx.output.len()` splits across every non-OP_RETURN output (rune_updater.rs:81-111) | `output == outputs = every output` | `edictDestination`, output count from our electrs | all | match | B-06 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-effects.spec.ts` |
| IDX-17 | A cenotaph's etching still creates a rune with no supply, its mint counts against the cap and is burned (rune_updater.rs:125-135, 263-277) | `cenotaph etching and mint shown` | the cenotaph section shows the etched rune (per ord) and the mint's effect | all | match | B-13 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component.spec.ts` |
| FE-02 | Mint terms may be `null` (live `/rune/840000:28`) | `terms null = not mintable` | `mintEffect` returns `not-mintable`; no unguarded `terms.amount` | all | match | B-07 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component.spec.ts` |
| FE-04 | A missing cap is 0 (`terms.cap.unwrap_or_default()`, entry.rs:76-82); premine and amount likewise default to 0 (rune_updater.rs:289-305) | `missing cap = 0` | the etching table shows 0, not "None" (row added from verify1 M1) | all | match | B-11 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component.spec.ts` |
| FE-05 | Only an accepted etching creates a rune; ord's `/tx/<txid>` names it, `null` when the etching created none | `creates a rune only per ord` | `etchingOutcome`: created, rejected, or unknown (row added from verify1 M2) | all | match | B-08 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component.spec.ts` |
| PIL-04 | `Display for Pile`: no grouping, trailing zeros stripped, U+00A0 then symbol or `¤` (pile.rs:10-33; FAMILY_UX.md) | `formatRunePile` | `runeAmountText`, `runeFigureText` | all | match | B-12 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-effects.spec.ts` |
| PIL-05 | Amounts are u128 | `u128 exact` | `/rune` is read with the SDK's `parseOrdJson`, so an amount above 2^53 arrives as an exact bigint and `runeAmountText` renders every digit; a number `JSON.parse` already rounded is still refused | all | match | B-10 | `frontend/src/app/services/ordinals/ord-json-api.contract.spec.ts` |
| NET-03 | ord serves one chain per instance | `no testnet upstream` | `environment.prod.ts` `ordBaseUrlsTestnet: []` | testnets | deliberate | X-01 | `frontend/src/app/services/ordinals/ord-api.service.network.spec.ts` |
| NET-04 | as NET-03 | `isMainnet constant` | `OrdApiService.upstreams` branches on `WalletService.isMainnet`, which app.module.ts fixes to mainnet; the testnet arm is dead while there are no test networks | testnets | deliberate | X-01 | `frontend/src/app/services/ordinals/ord-api.service.network.spec.ts` |
| CEN-01 | The first flaw wins, `Cenotaph { flaw: Option<Flaw> }` (runestone.rs:102-118; cenotaph.rs:3-8) | `all flaws listed` | the cenotaph section lists every flaw the parser keeps; `flaws[0]` is ord's | all | deliberate | D-06 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component.spec.ts` |
| CEN-03 | Flaw Display text, e.g. `TruncatedField` is "field with missing value" (flaw.rs:18-33) | `flaw id in words` | `flaw.split('_').join(' ')` shows "truncated field" | all | deliberate | D-06 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component.spec.ts` |
| IDX-11b | start and end combine offset and height into one window (entry.rs:111-143) | `offset shown relative` | the etching table shows "Etching block + N"; the effect rules use the combined window (IDX-11) | all | deliberate | D-06 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component.spec.ts` |
| IDX-18 | `symbol` stays `Option`, rendered as `¤` when absent (rune_updater.rs:289-305; pile.rs) | `missing symbol = None` | the etching table shows "None" | all | deliberate | D-06 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component.spec.ts` |
| FE-01 | (ordpool) the spaced name from `/rune/<id>` | `break after first spacer` | `spaced_rune.replace('•', '•' + U+200B)` adds a break opportunity after the first spacer only | all | deliberate | D-06 | `frontend/src/app/components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-id-to-text.component.spec.ts` |
| FE-03 | (ordpool) which ord the viewer reads | `our ord only` | `environment.prod.ts` and `environment.ts` list only our ord instance; a third-party ord (`ordinals.unisat.io`) refuses the browser's cross-origin read, so it cannot stand in for ours | mainnet | deliberate | D-06 | `frontend/src/app/services/ordinals/ord-api.service.network.spec.ts` |
| PIL-07 | (family convention) | `pile then name` | `runeLabel` renders `${pile} ${name}`, the SDK coin card `Rune ${name} ${pile}`; `runeLabel` has no non-spec caller in the frontend | all | deliberate | D-06 | `frontend/src/app/components/_ordpool/rune-label.helper.spec.ts` |

## Open

- IDX-15 (allocations to an OP_RETURN are burned) and IDX-16 (the default destination of unallocated runes) are not shown.
- `ord-data` (upstream mempool component) still shows a rune mint from the etching's terms without the effect rules.
