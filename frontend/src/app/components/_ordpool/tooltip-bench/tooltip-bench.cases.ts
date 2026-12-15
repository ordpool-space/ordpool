import { DigitalArtifact, DigitalArtifactsParserService, OrdpoolTransactionFlags } from 'ordpool-parser';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { TransactionFlags } from '@app/shared/filters.utils';

/** One entry of src/resources/tooltip-bench/txs.json (scripts/tooltip-bench-fixtures.mjs). */
export interface BenchFixture {
  id: string;
  label: string;
  /** Decimal bigint: the ordpool flags the parser's analyser computed. */
  ordpoolFlags: string;
  /** The captured Esplora transaction. */
  tx: any;
}

/** What the Digital Artifacts part of a case shows. */
export type BenchArtifacts =
  | { kind: 'parsed'; artifacts: DigitalArtifact[] }
  | { kind: 'loading' }
  | { kind: 'error' };

export interface BenchCase {
  id: string;
  label: string;
  tx: TransactionStripped;
  artifacts: BenchArtifacts;
  /** Inputs of the tooltip besides `tx`. */
  relativeTime?: number;
  auditEnabled?: boolean;
}

/** The flags every captured case carries besides its ordpool flags: a v2 transaction that signals RBF. */
const BASE_FLAGS = TransactionFlags.v2 | TransactionFlags.rbf;

/** Fixed clock for the "first seen" row, so the bench renders the same text every time. */
export const BENCH_NOW_S = 1_765_000_000;

/** A case from a captured transaction: its real fee, size, value and ordpool flags, its artifacts parsed by the real parser. */
export function caseFromFixture(f: BenchFixture): BenchCase {
  const tx = f.tx;
  const vsize = Math.ceil(tx.weight / 4);
  const value = (tx.vout as Array<{ value: number }>).reduce((sum, o) => sum + o.value, 0);
  return {
    id: f.id,
    label: f.label,
    tx: {
      txid: tx.txid,
      fee: tx.fee,
      vsize,
      value,
      rate: tx.fee / vsize,
      flags: (BigInt(f.ordpoolFlags) | BASE_FLAGS).toString(),
      time: BENCH_NOW_S - 420,
    },
    artifacts: { kind: 'parsed', artifacts: DigitalArtifactsParserService.parse(tx) },
  };
}

const T = (c: string) => c.repeat(64);

/** Every flag the tooltip shows as a tag (filters with `tooltip: true`), OR-ed together. */
export function allTooltipFlags(tooltipFlags: bigint[]): string {
  return tooltipFlags.reduce((a, b) => a | b, 0n).toString();
}

/** Cases the captured transactions do not cover: the loading, error and empty states, OTS, every tag at once, extreme numbers. */
export function syntheticCases(tooltipFlags: bigint[]): BenchCase[] {
  const base: Omit<TransactionStripped, 'txid' | 'flags'> = { fee: 2_200, vsize: 440, value: 105_822, rate: 5, time: BENCH_NOW_S - 420 };
  return [
    { id: 'state-loading', label: 'Artifacts still loading', tx: { ...base, txid: T('1'), flags: (OrdpoolTransactionFlags.ordpool_inscription | BASE_FLAGS).toString() }, artifacts: { kind: 'loading' } },
    { id: 'state-error', label: 'Artifacts failed to load', tx: { ...base, txid: T('2'), flags: (OrdpoolTransactionFlags.ordpool_inscription | BASE_FLAGS).toString() }, artifacts: { kind: 'error' } },
    { id: 'state-none', label: 'No ordpool flags: no artifacts', tx: { ...base, txid: T('3'), flags: BASE_FLAGS.toString() }, artifacts: { kind: 'parsed', artifacts: [] } },
    { id: 'state-ots', label: 'OpenTimestamps commit only', tx: { ...base, txid: T('4'), flags: (OrdpoolTransactionFlags.ordpool_ots | BASE_FLAGS).toString() }, artifacts: { kind: 'parsed', artifacts: [] } },
    { id: 'every-tag', label: 'Every tag at once, accelerated, effective fee rate', tx: { ...base, txid: T('5'), acc: true, rate: 12.34, flags: allTooltipFlags(tooltipFlags) }, artifacts: { kind: 'parsed', artifacts: [] } },
    { id: 'huge-numbers', label: 'Extreme numbers: 20,999,999.9999 BTC, 99,999,999 sats fee, 999 kvB', tx: { txid: T('6'), fee: 99_999_999, vsize: 999_999, value: 2_099_999_999_990_000, rate: 100, time: BENCH_NOW_S - 86_400 * 400, flags: BASE_FLAGS.toString() }, artifacts: { kind: 'parsed', artifacts: [] } },
    { id: 'audit-mined', label: 'Mined block with audit: status badge, confirmed time', relativeTime: BENCH_NOW_S, auditEnabled: true, tx: { ...base, txid: T('7'), status: 'added_deprioritized', context: 'actual', flags: (BASE_FLAGS | TransactionFlags.cpfp_child).toString() }, artifacts: { kind: 'parsed', artifacts: [] } },
  ];
}

/**
 * The 13-edict transfer of 795e09306dba with every edict pointed at the
 * reserved-name rune `reservedId` (ord names it AAAAAAAAAAAAAAABDUSSSGDWRKP,
 * 27 letters): the longest name an edict row can show. Synthetic: the edict
 * ids are replaced, the rest of the transaction is the captured one.
 */
export function longNameEdictsCase(f: BenchFixture, reservedId: string): BenchCase {
  const c = caseFromFixture(f);
  const [block, tx] = reservedId.split(':').map(Number);
  const txid = 'e'.repeat(64);
  const artifacts = c.artifacts.kind === 'parsed' ? c.artifacts.artifacts.map((a: any) => {
    if (a.type !== 'Runestone' || !a.runestone?.edicts) { return a; }
    return { ...a, transactionId: txid, runestone: { ...a.runestone, edicts: a.runestone.edicts.map((e: any) => ({ ...e, id: { block: BigInt(block), tx } })) } };
  }) : [];
  return { ...c, id: 'edicts-reserved-name', label: 'Synthetic: 13 edicts of the reserved-name rune (27 letters)', tx: { ...c.tx, txid }, artifacts: { kind: 'parsed', artifacts } };
}
