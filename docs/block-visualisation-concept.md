# Mempool and block visualisation concept

How Ordpool lays out the transactions of a block, in the projected blocks of the mempool and in mined blocks, in the classic 2D drawing and in the 3D cube field. This document records what upstream mempool does, why that confuses readers, and what Ordpool does instead.

Status: agreed with the maintainer on 2026-12-16. Section 11 says what is built and what is planned.

## 1. The problem

A reader watches the next block in the mempool, the block is mined, and the mined block looks completely different. The same transactions are there, but nothing is where it was. Most readers cannot say how the squares are ordered at all, and that includes the maintainer.

For inscriptions and cats this is more than cosmetics. ord numbers inscriptions by block, and inside a block by the position of the transaction. cat21-ord counts cats through the same updater (`cat21-ord/src/index/updater/inscription_updater.rs`, `nLockTime=21` transactions indexed as inscriptions without content). The position in the block decides the number, and numbers have value to collectors. An explorer that scrambles the order hides exactly that.

## 2. What upstream mempool does

Read from `frontend/src/app/components/block-overview-graph/block-scene.ts` and its callers, and measured in a browser against live data.

### 2.1 Packing: rows, filled from the bottom

`BlockLayout` packs squares into a grid of fixed width (resolution 86) row by row. Each square goes into the lowest row with room, gaps are filled later by smaller squares, and `applyGravity` drops floating squares. The code describes the grid as "left-to-right, bottom-to-top". A square's edge follows its vsize: `max(1, round(sqrt(1.1 * vsize / vbytesPerUnit)))`.

Updates in the mempool are incremental: a new transaction is inserted directly when the row's average fee rate is above 0.9 times its own (`tryInsertByFee`), otherwise a subtree is taken out, re-sorted and placed again (`getReplacementRoot`, `placeBatch`). A full re-sort happens only when the block is replaced.

### 2.2 Order: different per page

| Page | Order of the squares | Source |
|---|---|---|
| Projected block (mempool) | fee rate descending | `mempool-block-overview.component.ts`, `setup(..., true)` |
| Mined block, block preview, audit | block order, coinbase first | `block.component.ts`, `setup(...)` without sort; `summarizeBlock` keeps `block.tx` as it is |

### 2.3 Orientation: different per page

Each page rotates and mirrors the grid through `orientation` and `flip`:

| Page | orientation, flip | First square on screen | Direction |
|---|---|---|---|
| Projected block | `left`, `true` | top right | down, then column by column to the left |
| Mined block | `top`, `false` | bottom left | right, then row by row upwards |

Measured on 2026-12-16 on block 980377 and the projected next block.

So when a block is mined, upstream changes the order AND turns the picture by 90 degrees and mirrors it. No reason for either is given in the code. The bottom-up grid looks like a container being filled, as in Bitfeed where the drawing comes from; that is a guess, not a documented intent.

## 3. Three orders

1. **Fee rate.** Highest fee per vbyte first. A forecast of what a miner would choose.
2. **Block order.** The real position in a mined block, which decides inscription and cat numbers.
3. **Bitmap (Mondrian).** The community's fixed drawing of a block for `.bitmap` inscriptions (section 5).

### 3.1 Is block order not simply fee order?

Roughly, when fee rate means the effective rate of a CPFP package. Not exactly, for these reasons:

- A transaction must come after the transaction whose output it spends. A low-fee parent stands right before the child that pays for it.
- Bitcoin Core selects by the fee rate of ancestor packages, not of single transactions; inside a package the order is not by fee.
- Miners change priorities: `prioritisetransaction`, paid out-of-band acceleration, the pool's own transactions.
- A miner need not use Bitcoin Core at all. Any valid order is allowed, including a deliberate one where position has value.

Measurement on 2026-12-16, last 10 blocks (980368 to 980377) from `api.ordpool.space/api/v1/block/<hash>/summary`, coinbase excluded. A "rise" is a transaction with a higher fee rate than the one directly before it; a perfectly fee-sorted block has none.

| Block | Transactions | Rises, effective rate | Rises, own rate |
|---|---|---|---|
| 980377 | 6516 | 96 | 1542 |
| 980376 | 5836 | 108 | 1172 |
| 980375 | 5100 | 86 | 852 |
| 980374 | 6511 | 41 | 1523 |
| 980373 | 3466 | 163 | 348 |
| 980372 | 3178 | 478 | 216 |
| 980371 | 2633 | 402 | 288 |
| 980370 | 7879 | 8 | 609 |
| 980369 | 2849 | 245 | 337 |
| 980368 | 6960 | 12 | 599 |

Only block 980372 had transactions (2) placed before a transaction paying more than twice their effective rate. Some blocks, 980372 and 980371 among them, show more rises by effective rate than by own rate. That is rounding, not a different order. The effective rate divides by the vsize rounded up to whole vbytes (`(weight + 3) / 4`, `rust/gbt/src/audit_transaction.rs`), the own rate in the table above by the exact one (109.25 vB). A block sorted by the exact rate therefore shows tiny rises by the rounded one, and the other way round.

Checked on blocks 981063 to 981206, transactions outside packages only: 90 blocks follow the exact rate more closely (median 21 rises, against 277 by the rounded rate), 50 the rounded one (median 0, against 659). All 54 blocks with more rises by effective rate are among the 90, and 97 % of the rises that only the effective rate shows are smaller than 1 %. Which of the two a block follows goes with its pool, so it probably depends on the pool's mining software; that is not proven. In the remaining 4 blocks (981138, 981143, 981162, 981171) the summary's effective rate is every transaction's own rate, packages included; why is open. The article compares own rates only and counts rises above 10 %, which rounding does not reach for a normal transaction.

The article's range, blocks 981063 to 981206 (144 blocks, 623,994 transactions without the coinbases, 2026-12-21 and 22): 27,013 transactions paid an own rate (fee per vsize rounded up to whole vbytes) more than 1.1 times that of the one directly before; per block from 0.8 % to 16.4 %.

### 3.2 Where the block order comes from in the projection

The backend knows the template order: `backend/src/api/mempool-blocks.ts` lists each projected block's transactions in the order the template algorithm selected them, and the first full `projected-block-transactions` message carries that order. The following delta messages (added, removed, changed) carry no position in upstream's message; a browser that appends new transactions drifts away from the template order after a few updates.

Decision: the backend sends the template order with the delta (`ordpoolOrder`, runs over the order the browser already has, `backend/src/api/_ordpool/template-order.ts`; an extension of an upstream message, marked `HACK`). Recomputing the order in the frontend from `rate` and parent links was the alternative; it is close but not exact, and predicted numbers (section 7) need exact.

## 4. Ordpool's design

### 4.1 One arrangement for every view

A block looks the same in every view: as a projection in the mempool, in the moment it is mined, on the block page, in the audit, in 2D and in 3D. The reader chooses the arrangement once and it applies everywhere. Ordpool deliberately departs from upstream here; the changes in upstream files are marked `HACK` and no upstream code is deleted.

### 4.2 Reading direction

Every arrangement is read like a page of a book: the first transaction top left, then to the right, then the next row below. In block order the coinbase is first and the smallest inscription number in the block is top left, the largest bottom right. In 3D the 2D drawing's x and y become the floor's x and z: the first square is the far corner, at the top of the isometric view, rows run down to the right and follow each other down to the left, the 2D page turned by 45 degrees.

### 4.3 Three arrangements, one switch

Mondrian is not a packing that combines freely with an order: it brings its own order and its own size measure. So there is one switch with three arrangements, not two axes:

| Arrangement | Order | Square size | Packing |
|---|---|---|---|
| **Block** (default) | block order; in the projection the template order | vsize | rows, from top left |
| **Fee rate** | effective fee rate descending | vsize | rows, from top left |
| **Bitmap** | block order | value in sats, bitmap formula | Mondrian, unchanged from `ordpool-parser` |

Block is the default: in the mempool it looks almost like the fee-rate drawing, it shows the truth about numbers, and nothing jumps when the block is mined. Differences between projection and mined block are then real differences: out-of-band transactions, transactions left out, packages.

Every arrangement is recomputed from the shared core on every update, in 2D and 3D alike, so both views always show each transaction in the same place. Upstream's incremental fee-based insertion (`tryInsertByFee`, `placeBatch`, `applyGravity`) stays in `block-scene.ts` behind a `HACK` switch and is not used: it keeps the drawing only approximately sorted, which contradicts "position is order". A transaction entering the middle of the order shifts the squares after it; that is the truth about the order, and the article says so.

### 4.4 A block is a square

Every block is drawn inside its square, whatever the layout, and every transaction stays a whole square inside it. Upstream packs rows to a fixed width and draws rows beyond the grid past the canvas, where they are cut off: a large transaction late in the order then shows as a clipped rectangle or not at all. Ordpool packs the rows at the width whose longer side, width or height, is the shortest, and scales the result into the square; the Bitmap drawing is scaled into it as well.

### 4.5 The coinbase of a projected block

Every mined block starts with its coinbase, so a projected block reserves its place: a placeholder square at the top left, before the first transaction, in every layout. It is drawn as a placeholder (outline, no fee colour, not clickable, tooltip "Coinbase, not yet known"), because its miner, outputs and exact size are unknown until the block is mined.

- **Size in Block order and Fee rate:** the vsize of the coinbase of the latest mined block, read from that block, never assumed. Coinbase sizes vary by pool; the latest one is the best known value.
- **Size in Bitmap:** the bitmap sizes by output value. A coinbase pays the block subsidy plus the fees, both known for a projected block (subsidy from the height, fees from the projection), so its square is computed with the bitmap formula like any other.
- With the placeholder the projection takes the shape the mined block will have: the transactions behind it keep their places when the real coinbase arrives.

### 4.6 Settings storage

- All Ordpool settings go through upstream's `StorageService` (`frontend/src/app/services/storage.service.ts`), which wraps `localStorage` and catches its failures. No direct `localStorage` access for settings.
- Keys follow `ordpool-<topic>-preference`, matching upstream's `-preference` keys and recognisable as ours:
  - `ordpool-block-layout-preference`: `block`, `fee` or `bitmap`;
  - `ordpool-block-view-preference`: `3d` or `classic`;
  - `ordpool-cube-quality-preference`: `high`, `medium`, `low` or `auto`, the 3D views' detail. No control on the page writes it; `auto` follows the frame rate. The step `auto` settles on is a measurement, not a choice, so it lives in memory for the visit and is never stored.
- Data-sparing: a key is written only when the reader actively changes a setting; choosing the default again removes the key; only fixed values from a short list, no ids, timestamps, blocks or transactions; an unknown or broken value is ignored and the default applies.
- `ordpool:ots:pending` (pending OpenTimestamps stamps) is feature data, not a setting, and stays as it is.

## 5. Bitmap: fixed by the community, never changed

The bitmap drawing is set by the Bitmap community and by `ordpool-parser`; holders compare it against reference sites. Ordpool matches it exactly and never alters it.

From `ordpool-parser/src/bitmap/`:

- **Order:** block order, coinbase and OP_RETURN transactions included.
- **Size:** `logTxSize(sats) = max(1, ceil(log10(max(sats, 1))) - 5)` over the sum of the transaction's output values (from Bitfeed, `client/src/utils/misc.js`). Below 100,000 sats the edge is 1, 1 BTC gives 3, a 50 BTC coinbase gives 5.
- **Packing:** `MondrianLayout`, a 1:1 port of bitlodo's `utils/MondrianLayout.js`, itself adapted from Bitfeed's `TxMondrianPoolScene.js`. The square's side is `ceil(sqrt(sum of size squared))`; each square goes into the first free slot, the remaining area is split into squares.
- **Direction:** SVG coordinates, y downwards: the first transaction is top left, which matches section 4.2.
- **Gap:** `padd = 0.5` per square, as in bitlodo's `SVGRenderer`.

In Ordpool's views:

- On a mined block the Bitmap arrangement shows exactly the picture of that block's bitmap. A test compares every position with `MondrianLayout` and with `renderBitmapSvg`.
- On a projected block it shows the bitmap the block would have if mined as projected, with the coinbase placeholder of section 4.5 in first place. The article says so.
- In 3D the squares become cubes with height equal to their edge.

Parity is checked at three levels:

1. **Unit test (CI):** our block summaries' output values give exactly the square sizes of the approved bitmap fixtures (`frontend/e2e/bitmap/fixtures/bitmap-500000.json`, `bitmap-800000.json`), and the Bitmap arrangement puts every square where `MondrianLayout` and `renderBitmapSvg` put it (`frontend/src/app/components/_ordpool/block-layout/block-layout.spec.ts`).
2. **Mapping rows:** `ordpool-parser/docs/parser-protocols-mapping.md` BMP-01 (bitfeed's `logTxSize`) and BMP-03 (bitlodo's `SVGRenderer`), with their contract tests in the parser.
3. **Visual comparison against other bitmap explorers**, done by hand when the Bitmap arrangement ships and whenever its code changes: the same blocks side by side with the renderers listed in the workspace `TODOS.md` ("Bitmap rendering": `ordinals-wallet/bitmap-renderer`, the `bitlodo/bitmap-utils` playground) and with Bitfeed (`bitfeed.live/block/height/<h>`), at least blocks 500000 and 800000 plus one recent block. A difference is a defect on our side until shown otherwise.

## 6. Where the arrangement applies

| View | 2D | 3D |
|---|---|---|
| Projected blocks | yes | yes |
| The moment a block is mined | yes, no jump | yes |
| Block page, block preview | yes | when 3D comes to those pages |
| Audit (expected against actual) | both sides arranged alike, directly comparable | not applicable |

## 7. Inscription and cat numbers

- **Mined blocks:** the numbers are fixed. In block order, the tooltip shows each transaction's inscription and cat numbers, and the block shows its ranges, read from our index.
- **Projected blocks:** a prediction. The next free number at the tip plus the inscriptions and cats ahead of the transaction in template order, carried over the projected blocks before it. Shown as "expected", because the miner may select differently, higher-fee transactions may move ahead, or the transaction may drop out.
- **Open before building the prediction:**
  1. Inscriptions per transaction: the block summary's flags say only "has an inscription"; a transaction may carry several, each taking the next number. The backend has to send the count. A cat is always one per `nLockTime=21` transaction.
  2. Where the next free number comes from (our ord instance or our index), read, never guessed.
  3. How ord orders several inscriptions in one transaction, and what happens with reinscriptions and cursed inscriptions, read from ord's source.
- Until these are settled the projection shows order without numbers.

## 8. The article

A dedicated article, linked in the footer, presented as an Ordpool feature. It explains every arrangement in depth:

1. How the transactions of a block are arranged: the three arrangements and the reading direction.
2. In which order the squares are counted: an interactive demo on a small fixed example; choose an arrangement and watch the squares drop into place one by one with their numbers, rows filling gaps, Mondrian splitting its slots.
3. Why block order is not fee order: packages, CPFP, `prioritisetransaction`, acceleration, the miner's freedom, with real examples from our index (height and date) and a measurement over a longer range.
4. The bitmap: where the size comes from (formula with examples), how Mondrian packs, why a small transaction moving a lot of value is a large square, and why we never change it.
5. Which number an inscription or cat will get, and why a lower fee probably means a higher number, without a guarantee.
6. Why a block at Ordpool looks the same before and after it is mined.
7. One sentence on storage: the choice stays in the reader's browser.

## 9. Architecture

- **Core** in `frontend/src/app/components/_ordpool/block-layout/`, pure functions without Angular: `orderTransactions(txs, layout)`, and `layOutBlock(txs, layout, options)` returning position and edge per transaction in reading direction. The rows packing uses upstream's `BlockLayout`, exported from `block-scene.ts` with a `HACK` marker; the bitmap packing uses `MondrianLayout` and `logTxSize` from `ordpool-parser` unchanged.
- **Setting:** one service, backed by `StorageService`, exposing the arrangement as an observable to every view.
- **2D:** `block-scene` takes the arrangement; every arrangement is recomputed on every update and scaled into the block's square (sections 4.3 and 4.4).
- **3D:** the cube field takes its layout from the same core.
- **Controls:** a "Layout" list in the row above every block drawing (beside the 3D/Classic switch on the mempool page). A "?" beside it links to the article (section 8). Layout row, filter chips and drawing share one left edge.
- **Backend:** the template order in the projected-block delta.
- **Contract test:** 2D and 3D receive identical positions for identical input.

## 10. Tests

- Jest: order, both packings, reading direction, the setting's storage rules (nothing stored without an active choice, default removes the key, broken value falls back), the 2D/3D contract, bitmap parity with `MondrianLayout` and `renderBitmapSvg`.
- Playwright: the arrangement applies on mempool and block pages alike; no jump when a block is mined, checked by positions in both views; the article's demo.
- Every test is mutation-checked; every visible change is looked at in a real browser on desktop and phone.

## 11. State

- **Built:** the core, the setting, the 2D drawing on every page, 3D on the core, the template order in the delta.
- **Built:** the article (section 8) at `/block-layout`, linked from the "?" and the footer (`frontend/src/app/components/_ordpool/block-layout-article/`).
- **Planned:** inscription and cat numbers (section 7), mined blocks first, then the prediction.
