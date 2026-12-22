/**
 * Text longer than this is shown plain: laying it out and colouring it runs
 * on the page's own thread, and the coloured text is many times larger than
 * its source. Inscribed libraries (three.js minified: 364 kB) stay below.
 */
export const MAX_HIGHLIGHTED = 500_000;
