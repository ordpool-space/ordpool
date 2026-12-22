// ordpool-sdk's barrel drags browser-only deps into jest; `/rune` is the
// dependency-free subpath with the real formatRunePile (see rune-label.helper.spec.ts).
jest.mock('ordpool-sdk', () => ({
  formatRunePile: jest.requireActual('ordpool-sdk/rune').formatRunePile,
  formatRuneAmount: jest.requireActual('ordpool-sdk/rune').formatRuneAmount,
}));

import {
  edictAmountText, edictDestination, etchingOutcome, isEtchedRuneRef, mintEffect, mintEnd, mintStart, attemptVerb, edictResultOutputs, EDICT_RESULT_MAX_OUTPUTS, cenotaphMintBurnClause, effectTense, pendingDecisionText, uncommonGoodsMintEffect, runeAmountText, RuneEntryFacts, TxPosition,
} from './runestone-effects';

const NBSP = ' ';

function entry(terms: Partial<NonNullable<RuneEntryFacts['terms']>> | null, mints = 0, block = 840000): RuneEntryFacts {
  return {
    block,
    mints,
    divisibility: 0,
    symbol: 'X',
    terms: terms === null ? null : { amount: 100, cap: 10, height: [null, null], offset: [null, null], ...terms },
  };
}

const at = (height: number): TxPosition => ({ height, ordHeight: 979000 });

describe('mint window, ord RuneEntry::start and ::end (entry.rs)', () => {
  it('IDX-11: takes the later start and the earlier end of offset and height', () => {
    const e = entry({ offset: [10, 100], height: [840005, 840050] });
    expect(mintStart(e)).toBe(840010);
    expect(mintEnd(e)).toBe(840050);
  });

  it('uses whichever bound exists', () => {
    expect(mintStart(entry({ offset: [null, null], height: [844032, 848064] }))).toBe(844032);
    expect(mintEnd(entry({ offset: [null, 4032], height: [null, null] }))).toBe(844032);
    expect(mintStart(entry({}))).toBeNull();
  });
});

describe('mintEffect follows ord RuneEntry::mintable at the tx height', () => {
  it('credits a mint inside the window below the cap, with ord\'s figure for the amount', () => {
    expect(mintEffect(entry({ amount: 210 }, 3), at(840001))).toEqual({ kind: 'credited', amountText: '210' });
  });

  it('a rune without terms is not mintable (live /rune/840000:28 has "terms": null)', () => {
    expect(mintEffect(entry(null), at(840001))).toEqual({ kind: 'not-mintable' });
  });

  it('a missing cap is 0, so nothing can be minted', () => {
    expect(mintEffect(entry({ cap: null }), at(840001))).toEqual({ kind: 'cap-zero' });
  });

  it('before the start height the mint has no effect', () => {
    expect(mintEffect(entry({ height: [840010, null] }), at(840009))).toEqual({ kind: 'not-open-yet', start: 840010 });
  });

  it('the end height is exclusive: at the end the mint has no effect (UNCOMMON•GOODS closes at 1,050,000)', () => {
    const goods = entry({ amount: 1, cap: Number.MAX_VALUE, height: [840000, 1050000] }, 0, 1);
    expect(mintEffect(goods, { height: 1049999, ordHeight: 1050000 }).kind).toBe('credited');
    expect(mintEffect(goods, { height: 1050000, ordHeight: 1050000 })).toEqual({ kind: 'closed', end: 1050000 });
  });

  it('IDX-10: a cap reached today says nothing about the tx height: unknown, never "credited"', () => {
    expect(mintEffect(entry({ cap: 10 }, 10), at(840001))).toEqual({ kind: 'unknown', reason: 'cap-reached-since' });
  });

  it('no such rune: ord answered 404', () => {
    expect(mintEffect(null, at(840001))).toEqual({ kind: 'no-such-rune' });
  });

  it('unknown when ord did not answer, the tx is unconfirmed, our backend did not answer, or ord is behind', () => {
    expect(mintEffect(undefined, at(840001))).toEqual({ kind: 'unknown', reason: 'no-ord-answer' });
    expect(mintEffect(entry({}), { height: 'unconfirmed', ordHeight: 979000 })).toEqual({ kind: 'unknown', reason: 'unconfirmed' });
    expect(mintEffect(entry({}), { height: null, ordHeight: 979000 })).toEqual({ kind: 'unknown', reason: 'no-tx-answer' });
    expect(mintEffect(entry({}), { height: 840001, ordHeight: null })).toEqual({ kind: 'unknown', reason: 'no-ord-answer' });
    expect(mintEffect(entry({}), { height: 979001, ordHeight: 979000 })).toEqual({ kind: 'unknown', reason: 'not-indexed' });
  });

  it('shows no amount rather than a rounded one when ord\'s JSON number is above 2^53', () => {
    expect(mintEffect(entry({ amount: 2 ** 60 }), at(840001))).toEqual({ kind: 'credited', amountText: null });
  });
});

describe('etchingOutcome reads ord /tx etching', () => {
  it('created, with the name ord assigned (live 9327998a…cf11 is COOK•THE•MEMPOOL)', () => {
    expect(etchingOutcome('COOK•THE•MEMPOOL', at(840000))).toEqual({ kind: 'created', spacedRune: 'COOK•THE•MEMPOOL' });
  });

  it('rejected when ord indexed the block and names no rune', () => {
    expect(etchingOutcome(null, at(840000))).toEqual({ kind: 'rejected' });
  });

  it('unknown while unconfirmed, without an ord answer, or when ord has not reached the block', () => {
    expect(etchingOutcome(null, { height: 'unconfirmed', ordHeight: 979000 })).toEqual({ kind: 'unknown', reason: 'unconfirmed' });
    expect(etchingOutcome(undefined, at(840000))).toEqual({ kind: 'unknown', reason: 'no-ord-answer' });
    expect(etchingOutcome(null, { height: 979001, ordHeight: 979000 })).toEqual({ kind: 'unknown', reason: 'not-indexed' });
  });
});

describe('uncommonGoodsMintEffect: ord\'s hardcoded rune 1:0, height 840000 to before 1050000', () => {
  it('in the mempool it will mint 1, unless the next block is already past the window', () => {
    expect(uncommonGoodsMintEffect({ height: 'unconfirmed', ordHeight: 979000 })).toEqual({ kind: 'will-credit', amountText: '1', end: 1050000 });
    expect(uncommonGoodsMintEffect({ height: 'unconfirmed', ordHeight: null })).toEqual({ kind: 'will-credit', amountText: '1', end: 1050000 });
    expect(uncommonGoodsMintEffect({ height: 'unconfirmed', ordHeight: 1049999 })).toEqual({ kind: 'closed', end: 1050000 });
  });

  it('in a block it minted 1 inside the window and nothing from 1050000 on, without asking ord', () => {
    expect(uncommonGoodsMintEffect({ height: 840000, ordHeight: null })).toEqual({ kind: 'credited', amountText: '1' });
    expect(uncommonGoodsMintEffect({ height: 1049999, ordHeight: 900000 })).toEqual({ kind: 'credited', amountText: '1' });
    expect(uncommonGoodsMintEffect({ height: 1050000, ordHeight: 1050000 })).toEqual({ kind: 'closed', end: 1050000 });
  });

  it('unknown only when our backend did not answer where the transaction is', () => {
    expect(uncommonGoodsMintEffect({ height: null, ordHeight: 979000 })).toEqual({ kind: 'unknown', reason: 'no-tx-answer' });
  });
});

describe('effectTense: whether a protocol effect has happened', () => {
  it('done once the transaction is in a block, pending in the mempool, unknown without an answer', () => {
    expect(effectTense({ height: 840000, ordHeight: null })).toBe('done');
    expect(effectTense({ height: 'unconfirmed', ordHeight: 979000 })).toBe('pending');
    expect(effectTense({ height: null, ordHeight: 979000 })).toBe('unknown');
  });
});

describe('attemptVerb and cenotaphMintBurnClause: the tense of an undecided attempt', () => {
  it('attempted in a block, attempts in the mempool or while unknown', () => {
    expect(attemptVerb({ height: 840000, ordHeight: null })).toBe('attempted');
    expect(attemptVerb({ height: 'unconfirmed', ordHeight: 979000 })).toBe('attempts');
    expect(attemptVerb({ height: null, ordHeight: 979000 })).toBe('attempts');
    expect(attemptVerb(undefined)).toBe('attempts');
  });

  it('a cenotaph burned what it minted, will burn it, or burns it when the tense is unknown', () => {
    expect(cenotaphMintBurnClause({ height: 840000, ordHeight: null })).toBe('anything it minted was burned');
    expect(cenotaphMintBurnClause({ height: 'unconfirmed', ordHeight: null })).toBe('anything it mints will be burned');
    expect(cenotaphMintBurnClause({ height: null, ordHeight: null })).toBe('anything it mints is burned');
  });
});

describe('pendingDecisionText: an attempt that ord has not decided yet', () => {
  it('names the event that lets ord decide: the confirmation, or ord indexing the transaction', () => {
    expect(pendingDecisionText('unconfirmed', 'etching')).toBe('ord decides whether the etching is valid once the transaction confirms.');
    expect(pendingDecisionText('not-indexed', 'etching')).toBe('ord decides whether the etching is valid once it has indexed this transaction.');
    expect(pendingDecisionText('unconfirmed', 'mint')).toBe('ord decides whether the mint is valid once the transaction confirms.');
    expect(pendingDecisionText('not-indexed', 'mint')).toBe('ord decides whether the mint is valid once it has indexed this transaction.');
  });

  it('a cenotaph asks ord other questions: whether it still etches, whether its mint counts', () => {
    expect(pendingDecisionText('unconfirmed', 'cenotaph-etching'))
      .toBe('ord decides whether the cenotaph still etches this rune once the transaction confirms.');
    expect(pendingDecisionText('not-indexed', 'cenotaph-mint'))
      .toBe('ord decides whether the mint counts against the cap once it has indexed this transaction.');
    expect(pendingDecisionText('no-ord-answer', 'cenotaph-mint')).toBe('Whether the mint counts against the cap could not be looked up.');
  });

  it('says the answer is missing, not pending, when our backend or ord did not answer', () => {
    expect(pendingDecisionText('no-ord-answer', 'etching')).toBe('Whether the etching is valid could not be looked up.');
    expect(pendingDecisionText('no-tx-answer', 'mint')).toBe('Whether the mint is valid could not be looked up.');
  });

  it('a cap reached since: ord counted the mint or not, and today\'s count cannot tell which', () => {
    expect(pendingDecisionText('cap-reached-since', 'mint'))
      .toBe('The rune has reached its cap since, so whether this mint was within it is unknown.');
  });
});

describe('edictResultOutputs: the outputs whose received runes the viewer reads', () => {
  it('the edicts\' destinations, once each, in order, no OP_RETURN, nothing past the last output', () => {
    expect(edictResultOutputs([{ output: 2 }, { output: 0 }, { output: 2 }, { output: 1 }, { output: 9 }], 4, new Set([1])))
      .toEqual({ vouts: [0, 2], more: 0 });
  });

  it('output == number of outputs means every output except OP_RETURN', () => {
    expect(edictResultOutputs([{ output: 3 }], 3, new Set([2]))).toEqual({ vouts: [0, 1], more: 0 });
  });

  it('at most EDICT_RESULT_MAX_OUTPUTS, and how many more there are', () => {
    expect(EDICT_RESULT_MAX_OUTPUTS).toBe(10);
    expect(edictResultOutputs([{ output: 25 }], 25, new Set())).toEqual({ vouts: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], more: 15 });
  });
});

describe('edicts (rune_updater.rs)', () => {
  it('IDX-14: output == number of outputs splits across every output', () => {
    expect(edictDestination(3, 3)).toEqual({ kind: 'all-outputs' });
    expect(edictDestination(1, 3)).toEqual({ kind: 'output', vout: 1 });
    expect(edictDestination(1, null)).toEqual({ kind: 'unknown' });
  });

  it('IDX-13: amount 0 moves all that remains, any other amount is capped at what remains', () => {
    expect(edictAmountText(0n, { divisibility: 1, symbol: 'Z' })).toBe('All remaining');
    expect(edictAmountText(25n, { divisibility: 1, symbol: 'Z' })).toBe(`Up to 2.5${NBSP}Z`);
    expect(edictAmountText(25n, null)).toBe('Up to 25 base units');
  });

  it('id 0:0 is the rune etched in this transaction', () => {
    expect(isEtchedRuneRef({ block: 0n, tx: 0 })).toBe(true);
    expect(isEtchedRuneRef({ block: 0n, tx: 1 })).toBe(false);
    expect(isEtchedRuneRef({ block: 840000n, tx: 0 })).toBe(false);
  });
});

describe('runeAmountText renders like ord (FAMILY_UX: formatRunePile)', () => {
  it('PIL-04: no grouping, trailing zeros stripped, symbol after a non-breaking space', () => {
    expect(runeAmountText(123456789n, 2, '🧿')).toBe(`1234567.89${NBSP}🧿`);
    expect(runeAmountText(150, 2, null)).toBe(`1.5${NBSP}¤`);
  });

  it('keeps every digit of a u128 bigint', () => {
    expect(runeAmountText(340282366920938463463374607431768211455n, 0, 'X')).toBe(`340282366920938463463374607431768211455${NBSP}X`);
  });

  it('refuses a JSON number that JSON.parse has already rounded', () => {
    expect(runeAmountText(2 ** 60, 0, 'X')).toBeNull();
  });
});
