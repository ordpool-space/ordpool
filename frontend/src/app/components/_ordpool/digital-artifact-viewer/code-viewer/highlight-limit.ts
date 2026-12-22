/**
 * Text longer than this is shown plain: laying it out and colouring it runs
 * on the page's own thread, and the coloured text is many times larger than
 * its source. The three.js library inscribed on chain (671,193 characters,
 * https://ordpool.space/tx/0d013bb60fc5bf5a6c77da7371b07dc162ebc7d7f3af0ff3bd00ae5f0c546445)
 * stays below.
 */
export const MAX_HIGHLIGHTED = 1_000_000;
