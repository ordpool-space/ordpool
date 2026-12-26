import { formatRuneAmount, formatRunePile } from 'ordpool-sdk';

/**
 * What a runestone does, decided the way ord decides it, for the runestone
 * viewer. Pure: every input that only an index knows (whether an etching was
 * accepted, how often a rune has been minted) comes from our ord instance as a
 * display read, and where that answer is missing the result is `unknown`.
 * Parsing is not indexing: the parser never decides these.
 *
 * Source: ordinals/ord 0.27.0 (cat21-ord f11b6073), `src/index/entry.rs`
 * (`mintable`, `start`, `end`), `src/index/updater/rune_updater.rs` (edicts,
 * mints, etchings). Rows in `docs/runes-mapping.md`.
 */

/** The subset of ord's `/rune/<id>` entry these rules read. */
export interface RuneEntryFacts {
  block: number;
  mints: number;
  divisibility: number;
  symbol: string | null;
  terms: {
    amount: number | bigint | null;
    cap: number | bigint | null;
    height: [number | null, number | null];
    offset: [number | null, number | null];
  } | null;
}

/** Where the transaction sits, as far as we know it. */
export interface TxPosition {
  /** the block height, `'unconfirmed'` in the mempool, `null` when our backend did not answer */
  height: number | 'unconfirmed' | null;
  /** the block height our ord instance has indexed; null when it did not answer */
  ordHeight: number | null;
}

/** ord `RuneEntry::start`: the later of etching block + offset start and absolute start. */
export function mintStart(entry: RuneEntryFacts): number | null {
  if (!entry.terms) return null;
  const relative = entry.terms.offset[0] === null ? null : entry.block + entry.terms.offset[0];
  const absolute = entry.terms.height[0];
  if (relative !== null && absolute !== null) return Math.max(relative, absolute);
  return relative ?? absolute;
}

/** ord `RuneEntry::end` (exclusive): the earlier of etching block + offset end and absolute end. */
export function mintEnd(entry: RuneEntryFacts): number | null {
  if (!entry.terms) return null;
  const relative = entry.terms.offset[1] === null ? null : entry.block + entry.terms.offset[1];
  const absolute = entry.terms.height[1];
  if (relative !== null && absolute !== null) return Math.min(relative, absolute);
  return relative ?? absolute;
}

export type UnknownReason = 'unconfirmed' | 'no-tx-answer' | 'no-ord-answer' | 'not-indexed';

/** The shared preconditions: a confirmed height that ord has indexed. */
function indexedHeight(tx: TxPosition): number | UnknownReason {
  if (tx.height === 'unconfirmed') return 'unconfirmed';
  if (tx.height === null) return 'no-tx-answer';
  if (tx.ordHeight === null) return 'no-ord-answer';
  if (tx.ordHeight < tx.height) return 'not-indexed';
  return tx.height;
}

export type MintEffect =
  /**
   * `amountText` is ord's figure for `terms.amount` without the symbol (the
   * rune link next to it shows symbol and name), `null` when it cannot be
   * shown exactly
   */
  | { kind: 'credited'; amountText: string | null }
  /** in the mempool, and the mint is decided by the height alone: it mints once it confirms before `end` */
  | { kind: 'will-credit'; amountText: string; end: number }
  | { kind: 'no-such-rune' }
  | { kind: 'not-mintable' }
  | { kind: 'not-open-yet'; start: number }
  | { kind: 'closed'; end: number }
  | { kind: 'cap-zero' }
  | { kind: 'unknown'; reason: UnknownReason | 'cap-reached-since' };

/**
 * Whether a mint in this transaction was credited, by ord `RuneEntry::mintable`
 * evaluated at the transaction's height.
 *
 * ord's entry carries today's mint count, not the count at that height. A
 * mint count below the cap today was also below it then, so the mint was
 * credited. A count at the cap today says nothing about then: `unknown`.
 *
 * @param entry the rune's entry, `null` when ord answered 404 (no such rune),
 *              `undefined` when ord did not answer
 */
export function mintEffect(entry: RuneEntryFacts | null | undefined, tx: TxPosition): MintEffect {
  if (entry === null) return { kind: 'no-such-rune' };
  if (entry === undefined) return { kind: 'unknown', reason: 'no-ord-answer' };
  if (!entry.terms) return { kind: 'not-mintable' };
  const height = indexedHeight(tx);
  if (typeof height !== 'number') return { kind: 'unknown', reason: height };

  const start = mintStart(entry);
  if (start !== null && height < start) return { kind: 'not-open-yet', start };
  const end = mintEnd(entry);
  if (end !== null && height >= end) return { kind: 'closed', end };

  // ord: `let cap = terms.cap.unwrap_or_default()`, so a missing cap is 0
  const cap = entry.terms.cap ?? 0;
  if (cap === 0 || cap === 0n) return { kind: 'cap-zero' };
  return BigInt(entry.mints) < BigInt(cap)
    ? { kind: 'credited', amountText: runeFigureText(entry.terms.amount ?? 0n, entry.divisibility) }
    : { kind: 'unknown', reason: 'cap-reached-since' };
}

/**
 * UNCOMMON•GOODS, rune 1:0, the one rune ord hardcodes instead of indexing an
 * etching (cat21-ord `src/index.rs`, the mainnet genesis rune): amount 1, cap
 * `u128::MAX`, open from `SUBSIDY_HALVING_INTERVAL * 4` (840000) to before
 * `SUBSIDY_HALVING_INTERVAL * 5` (1050000). The cap is never reached, so
 * whether its mint counts follows from the height alone.
 */
export const UNCOMMON_GOODS_MINT = { amountText: '1', start: 840_000, end: 1_050_000 } as const;

/**
 * The effect of a mint of UNCOMMON•GOODS, decided without ord. In the mempool
 * it will mint once it confirms, unless the next block (ord's height + 1) is
 * already past the window.
 */
export function uncommonGoodsMintEffect(tx: TxPosition): MintEffect {
  const { amountText, start, end } = UNCOMMON_GOODS_MINT;
  if (tx.height === null) return { kind: 'unknown', reason: 'no-tx-answer' };
  if (tx.height === 'unconfirmed') {
    return tx.ordHeight !== null && tx.ordHeight + 1 >= end ? { kind: 'closed', end } : { kind: 'will-credit', amountText, end };
  }
  if (tx.height < start) return { kind: 'not-open-yet', start };
  if (tx.height >= end) return { kind: 'closed', end };
  return { kind: 'credited', amountText };
}

export type EtchingOutcome =
  | { kind: 'created'; spacedRune: string }
  | { kind: 'rejected' }
  | { kind: 'unknown'; reason: UnknownReason };

/**
 * Whether an etching created a rune. ord's `/tx/<txid>` names the rune a
 * transaction etched, or `null` when it etched none (a name below the minimum
 * for that height, a reserved name, a name already taken). For an unnamed
 * etching it is also the only source of the reserved name ord assigned.
 *
 * @param ordEtching ord's `etching` field; `undefined` when ord did not answer
 */
export function etchingOutcome(ordEtching: string | null | undefined, tx: TxPosition): EtchingOutcome {
  const height = indexedHeight(tx);
  if (typeof height !== 'number') return { kind: 'unknown', reason: height };
  if (ordEtching === undefined) return { kind: 'unknown', reason: 'no-ord-answer' };
  return ordEtching === null ? { kind: 'rejected' } : { kind: 'created', spacedRune: ordEtching };
}

/** The rune an etching created, or undefined when it did not or that is not known yet. */
export function createdRuneName(outcome: EtchingOutcome | undefined): string | undefined {
  return outcome?.kind === 'created' ? outcome.spacedRune : undefined;
}

/**
 * Whether an effect the protocol applies on confirmation alone (a cenotaph
 * burning its runes, runes moving past an empty runestone) has happened:
 * `done` once the transaction is in a block, `pending` while it is in the
 * mempool, `unknown` when our backend did not answer.
 */
export function effectTense(tx: TxPosition): 'done' | 'pending' | 'unknown' {
  if (tx.height === 'unconfirmed') return 'pending';
  return tx.height === null ? 'unknown' : 'done';
}

/**
 * The verb of an attempt ord has not decided yet: "attempted" once the
 * transaction is in a block, "attempts" in the mempool or while unknown.
 */
export function attemptVerb(tx: TxPosition | undefined): 'attempted' | 'attempts' {
  return tx && effectTense(tx) === 'done' ? 'attempted' : 'attempts';
}

/** A cenotaph burns whatever its mint mints, in the tense of the transaction. */
export function cenotaphMintBurnClause(tx: TxPosition): string {
  switch (effectTense(tx)) {
    case 'done': return 'anything it minted was burned';
    case 'pending': return 'anything it mints will be burned';
    case 'unknown': return 'anything it mints is burned';
  }
}

/** What ord decides about a runestone or cenotaph while indexing it. */
export type PendingDecision = 'etching' | 'mint' | 'cenotaph-etching' | 'cenotaph-mint';

const DECISION_CLAUSE: Record<PendingDecision, string> = {
  'etching': 'the etching is valid',
  'mint': 'the mint is valid',
  'cenotaph-etching': 'the cenotaph still etches this rune',
  'cenotaph-mint': 'the mint counts against the cap',
};

/**
 * The sentence for an etching or mint whose effect is not known here. ord
 * decides it while indexing (`rune_updater.rs`: an etching's name must be
 * unlocked at that height, not reserved, not taken, with a commitment old
 * enough; a mint must fall in its window and under its cap). Until then the
 * runestone is an attempt, and the sentence names what it waits for. A
 * missing answer from our backend or from ord is said as such: that is a
 * lookup that failed, not a decision still to come.
 */
export function pendingDecisionText(reason: UnknownReason | 'cap-reached-since', decision: PendingDecision): string {
  const clause = DECISION_CLAUSE[decision];
  switch (reason) {
    case 'unconfirmed': return `ord decides whether ${clause} once the transaction confirms.`;
    case 'not-indexed': return `ord decides whether ${clause} once it has indexed this transaction.`;
    case 'no-tx-answer':
    case 'no-ord-answer': return `Whether ${clause} could not be looked up.`;
    case 'cap-reached-since': return 'The rune has reached its cap since, so whether this mint was within it is unknown.';
  }
}

/** What one output received from the transaction, as ord indexed it. */
export type OutputReceived =
  | { vout: number; kind: 'received'; piles: { amount: string; name: string }[] }
  | { vout: number; kind: 'none' }
  | { vout: number; kind: 'spent' }
  | { vout: number; kind: 'unknown' };

/**
 * One output's line from ord's `/output` answer: the balances it holds
 * (all from this transaction, which created it), rendered as ord renders a
 * pile and, apart from it, the rune name. ord drops a spent output's balances, so a
 * spent output says so instead of "no runes". `null` (ord knows no such
 * output) or `undefined` (no answer): unknown.
 */
export function outputReceived(
  vout: number,
  answer: { spent: boolean; runes: Record<string, { amount: string | number | bigint; divisibility: number; symbol: string | null }> } | null | undefined,
): OutputReceived {
  if (!answer) return { vout, kind: 'unknown' };
  if (answer.spent) return { vout, kind: 'spent' };
  const piles = Object.entries(answer.runes).map(([name, balance]) => ({ amount: formatRunePile(balance), name }));
  return piles.length ? { vout, kind: 'received', piles } : { vout, kind: 'none' };
}

/** The most outputs whose received runes the viewer reads for one runestone. */
export const EDICT_RESULT_MAX_OUTPUTS = 10;

/**
 * The outputs the edicts send runes to, once each and in order: an edict's
 * own output, or every output for `output == number of outputs`
 * (rune_updater.rs), never an OP_RETURN (ord allocates nothing there) and
 * nothing past the last output. At most `EDICT_RESULT_MAX_OUTPUTS`; `more`
 * counts the rest.
 */
export function edictResultOutputs(edicts: { output: number }[], outputCount: number, opReturnVouts: ReadonlySet<number>): { vouts: number[]; more: number } {
  const wanted = new Set<number>();
  for (const edict of edicts) {
    if (edict.output === outputCount) {
      for (let vout = 0; vout < outputCount; vout++) { wanted.add(vout); }
    } else if (edict.output < outputCount) {
      wanted.add(edict.output);
    }
  }
  const vouts = [...wanted].filter((vout) => !opReturnVouts.has(vout)).sort((a, b) => a - b);
  return { vouts: vouts.slice(0, EDICT_RESULT_MAX_OUTPUTS), more: Math.max(0, vouts.length - EDICT_RESULT_MAX_OUTPUTS) };
}

/**
 * An edict's destination. `output == number of outputs` splits across every
 * non-OP_RETURN output (rune_updater.rs). A larger output never reaches a
 * valid runestone: the decoder turns it into a cenotaph (`edict_output`).
 */
export type EdictDestination = { kind: 'output'; vout: number } | { kind: 'all-outputs' } | { kind: 'unknown' };

export function edictDestination(output: number, outputCount: number | null): EdictDestination {
  if (outputCount === null) return { kind: 'unknown' };
  return output === outputCount ? { kind: 'all-outputs' } : { kind: 'output', vout: output };
}

/** Edict id 0:0 names the rune etched in this transaction; without an etching ord skips the edict. */
export function isEtchedRuneRef(id: { block: bigint | number; tx: number }): boolean {
  return BigInt(id.block) === 0n && id.tx === 0;
}

/**
 * A rune amount the way ord renders it (`formatRunePile`), or `null` when the
 * figure cannot be shown exactly: a JSON number above
 * `Number.MAX_SAFE_INTEGER` has already been rounded by `JSON.parse`.
 */
export function runeAmountText(amount: number | bigint, divisibility: number, symbol: string | null | undefined): string | null {
  if (typeof amount === 'number' && !Number.isSafeInteger(amount)) return null;
  return formatRunePile({ amount, divisibility, symbol });
}

/** Like {@link runeAmountText}, but the figure alone, for a line that names the rune itself. */
export function runeFigureText(amount: number | bigint, divisibility: number): string | null {
  if (typeof amount === 'number' && !Number.isSafeInteger(amount)) return null;
  return formatRuneAmount(amount, divisibility);
}

/** ord `unwrap_or_default` for an etching's optional cap: a missing cap is 0. */
export function capOrZero(cap: bigint | undefined): bigint {
  return cap ?? 0n;
}

/** An etching's premine or mint amount; ord reads a missing one as 0. */
export function etchingAmountText(amount: bigint | undefined, divisibility: number | undefined, symbol: string | undefined): string | null {
  return runeAmountText(amount ?? 0n, divisibility ?? 0, symbol);
}

/**
 * An edict's amount. 0 moves all of the rune that is still unallocated; any
 * other amount is capped at what is unallocated (rune_updater.rs), so it is
 * shown as "up to". Without the rune's divisibility the base units are shown.
 */
export function edictAmountText(amount: bigint, pile: { divisibility: number; symbol: string | null } | null): string {
  if (amount === 0n) return 'All remaining';
  if (!pile) return `Up to ${amount} base units`;
  return `Up to ${runeAmountText(amount, pile.divisibility, pile.symbol)}`;
}
