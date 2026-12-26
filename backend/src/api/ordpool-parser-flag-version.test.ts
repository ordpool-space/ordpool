import { ORDPOOL_PARSER_FLAG_GENERATION, RECALCULATED_FLAG_GENERATION } from './ordpool-parser-flag-version';

const WHY = 'A higher generation makes $classifyBlocks compute every older stored block again right after the next start of the backend. '
  + 'Blocks are recalculated with tasks/_ordpool/recalculate-blocks.ts, which leaves this number as it is.';

describe('the generation of the stored flags', () => {
  it('stays where it is, because raising it starts a recalculation of every stored block', () => {
    if (ORDPOOL_PARSER_FLAG_GENERATION !== 5) {
      throw new Error(`ORDPOOL_PARSER_FLAG_GENERATION is ${ORDPOOL_PARSER_FLAG_GENERATION}, not 5. ${WHY}`);
    }
  });

  it('is below the generation of the recalculated blocks, so the backend does not write them back', () => {
    expect(RECALCULATED_FLAG_GENERATION).toBeGreaterThan(ORDPOOL_PARSER_FLAG_GENERATION);
  });
});
