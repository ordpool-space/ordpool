/**
 * Single source of truth for "what generation of ordpool-parser flag bits
 * the running code understands". Bump this every time the parser adds a
 * new flag bit OR changes the semantics of an existing one.
 *
 * Two consumers MUST refresh when this bumps. Both reference this
 * constant directly so the linkage is grep-able:
 *
 *   1. blocks_summaries (per-tx flag cache)
 *      ORDPOOL_BLOCK_SUMMARY_VERSION in src/api/blocks.ts re-exports this
 *      value. The classify loop reads summaries below this version and
 *      re-runs analyseTransactions, refreshing the cached per-tx flag
 *      bytes that drive block-overview chip colours.
 *
 *   2. ordpool_stats (per-block aggregates)
 *      Requires a new version block in OrdpoolDatabaseMigration that
 *      wipes affected rows -- typically
 *        DELETE FROM ordpool_stats WHERE amounts_<protocol> > 0;
 *      The indexer's missing-block backfill then re-fills with current
 *      flag bytes. Migration version increments INDEPENDENTLY from flag
 *      generation (DDL changes also bump it), but every generation bump
 *      must be paired with a migration block.
 *
 * Raising it makes the backend compute every stored block below the new number
 * again by itself, right after its next start (`$classifyBlocks`).
 * `tasks/_ordpool/recalculate-blocks.ts` does the same for chosen blocks and
 * needs no higher number here.
 *
 * Generation history (paired migration version in parens):
 *   1 -- initial flag set                                       (migration v1)
 *   2 -- stamps-family (counterparty / src721 / src101 / ...)   (migration v5)
 *   3 -- ordpool_ots                                            (migration v6)
 *   4 -- ordpool_alkanes (parser v2.4.8)                        (migration v9)
 *   5 -- inscription parsing brought to parity with ord:        (migration v13)
 *        the marker via OP_PUSHDATA1/2/4, envelopes with a
 *        dangling field, only the leaf script is read, any
 *        empty push separates the body, envelopes are found by
 *        decoding instead of scanning bytes, fields that are
 *        not valid UTF-8 do not exist, metadata is read like
 *        ciborium, tag keys are compared as bytes
 */
export const ORDPOOL_PARSER_FLAG_GENERATION = 5;

/**
 * The generation `tasks/_ordpool/recalculate-blocks.ts` stores with the blocks
 * it computes again. A block whose stored generation is at least this one is
 * done. It is above ORDPOOL_PARSER_FLAG_GENERATION, so the backend leaves both
 * kinds of rows alone: the ones on its own generation, which nobody asked to
 * recompute, and the recalculated ones, which it must not write back.
 *
 * When a rule for the flags changes after blocks were stored with this
 * number, it goes up by one, otherwise those blocks count as done.
 */
export const RECALCULATED_FLAG_GENERATION = 6;
