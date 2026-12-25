import { ChangeDetectionStrategy, Component, Input, inject } from '@angular/core';
import { Cenotaph, ParsedRunestone, RunestoneSpec } from 'ordpool-parser';
import { OrdApiService, RuneEntry, RuneLookup } from '../../../../services/ordinals/ord-api.service';
import { ElectrsApiService } from '../../../../services/electrs-api.service';
import { catchError, combineLatest, forkJoin, map, Observable, of, shareReplay, startWith, switchMap } from 'rxjs';
import {
  attemptVerb, capOrZero, edictResultOutputs, outputReceived, OutputReceived, cenotaphMintBurnClause, createdRuneName, edictAmountText, edictDestination, etchingAmountText, effectTense, etchingOutcome, isEtchedRuneRef, mintEffect, pendingDecisionText, runeAmountText, uncommonGoodsMintEffect,
  RuneEntryFacts, TxPosition,
} from './runestone-effects';

/** What the viewer knows about the transaction and our ord instance. `undefined` while loading. */
export interface RunestoneTxFacts {
  position: TxPosition;
  outputCount: number | null;
  /** the transaction's OP_RETURN outputs, which receive no runes */
  opReturnVouts: ReadonlySet<number>;
  /** ord's `/tx` etching; `undefined` when ord did not answer */
  ordEtching: string | null | undefined;
}

/** What the edicts' outputs received, in the tense of the transaction. */
export type EdictResult =
  | { kind: 'pending' }
  | { kind: 'not-indexed' }
  | { kind: 'unknown' }
  | { kind: 'done'; outputs: OutputReceived[]; more: number };

/** ord's `/rune/<id>` entry as the effect rules read it; `null` no such rune, `undefined` no answer. */
export type RuneEntryAnswer = RuneEntryFacts | null | undefined;

export function toRuneEntryFacts(entry: RuneEntry): RuneEntryFacts {
  return {
    block: entry.block,
    mints: entry.mints,
    divisibility: entry.divisibility,
    symbol: entry.symbol ?? null,
    terms: entry.terms
      ? {
        amount: entry.terms.amount ?? null,
        cap: entry.terms.cap ?? null,
        height: entry.terms.height ?? [null, null],
        offset: entry.terms.offset ?? [null, null],
      }
      : null,
  };
}

/** The compact view shows this many edicts; a long transfer would make the hover tooltip taller than the screen. */
export const COMPACT_EDICT_ROWS = 3;

/**
 * Test cases:
 * https://ordpool.space/tx/2bb85f4b004be6da54f766c17c1e855187327112c231ef2ff35ebad0ea67c69e (etching Z•Z•Z•Z•Z•FEHU•Z•Z•Z•Z•Z)
 * https://ordpool.space/tx/7923e59abd8f8ab40dcc7915ae864d8b7ad6776811ba4d478f42248a7827a7f3 (etching BITCOIN•WIF•CAT, no terms, no divisibility --> which equals 0)
 * https://ordpool.space/tx/9327998a4aee68a6792db8b00540976ebf81b32ef3c0fd52a43d4ce1e3c5cf11 (etching COOK•THE•MEMPOOL, with 0 premine but cap 21b, with offset height start/end)
 * https://ordpool.space/tx/d66de939cb3ddb4d94f0949612e06e7a84d4d0be381d0220e2903aad68135969 (etching HOPE•YOU•GET•RICH, with height start/end)
 * https://ordpool.space/tx/795e09306dba134150142801f92e66dbd44cfad304b0a0688578160a300352ee (edicts of 13x 75 NOR•MOONRUNNERS)
 * https://ordpool.space/tx/1af2a846befbfac4091bf540adad4fd1a86604c26c004066077d5fe22510e99b (DOG airdrop - uses only a single edict, but a huge amount of outputs)
 * https://ordpool.space/tx/c7a7cf4c146e48e39b1ab2d235263886d364a225255d421dd61f19538e96e79c (EPIC airdrop - uses only a single edict, but a huge amount of outputs)
 * https://ordpool.space/tx/7f4c516ca5b7b2b747bb04e0bd50aef2e8c4c34d78e681be40c5d93c9d635972 (mint UNCOMMON•GOODS)
 * https://ordpool.space/tx/e59cc3f24abd61c0b6ec97cbde001e6da859409644c8ed64027512ed5f61329e (mint THE•PONZI•CHANNEL)
 * https://ordpool.space/tx/1ec45028e1f3b3ee82644cd6bbaf3f7966d85c8e6fe7c20b829d5c3633333ae6 (mint of 1 GRAYSCALE•RUNE width edict)
 * https://ordpool.space/tx/897cb15f5d7633e8daa9d29d8f8b73238668a136394d0c319b8e1f55a279df46 (mint of 100,000 HOPE•YOU•GET•RICH)
 * https://ordpool.space/tx/b3205ea418e67fb5a9b80bb14956e7566751903fb7fc6b36af55429af9681d0e (pointer)
 * https://ordpool.space/tx/25d919c2f02c00ef26a4d674ac1ecffd92684bce35fc449b7834841fd017a9f9 (1st cenotaph)
 * 
 * Edge case, OP_RETURN OP_PUSHNUM_13 OP_PUSHBYTES_1 00 (no real message) 
 * https://ordpool.space/tx/28baf9374797230174803b0c3f63fd39e22bb1972a25cc2af4e791ca8fc89dae
 * 
 * A lot of etchings are here:
 * https://ordpool.space/block/840000
 * 
 * TODO:
 * total supply, must be equal to `premine + terms.cap * terms.amount`
 * 
 * TODO:
 * premine percentage:
 * Decimal { value: ((self.entry.premine as f64 / self.entry.supply() as f64) * 10000.0) as u128, scale: 2 } }}
 */
@Component({
  selector: 'app-runestone-viewer',
  templateUrl: './runestone-viewer.component.html',
  styleUrls: ['./runestone-viewer.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class RunestoneViewerComponent {

  ordApiService = inject(OrdApiService);
  private electrsApiService = inject(ElectrsApiService);

  /** Loaded once per transaction; the effect rules need the height, the outputs and ord's verdict. */
  facts$: Observable<RunestoneTxFacts | undefined> = of(undefined);

  /**
   * The height ord has indexed, asked for once per runestone and before
   * whatever that height judges: an answer read earlier can come from before
   * ord had the transaction's block.
   */
  private ordHeight$: Observable<number | null> = of(null);

  private entryCache = new Map<string, Observable<{ answer: RuneEntryAnswer } | undefined>>();

  readonly effects = { attemptVerb, cenotaphMintBurnClause, createdRuneName, effectTense, mintEffect, uncommonGoodsMintEffect, etchingOutcome, pendingDecisionText, edictDestination, isEtchedRuneRef, runeAmountText, capOrZero, etchingAmountText, edictAmountText };

  private _runestone: ParsedRunestone | undefined;
  runestone: RunestoneSpec | undefined = undefined;
  cenotaph: Cenotaph | undefined = undefined;
  transactionId: string | undefined = undefined;

  @Input() showDetails = false;

  /** Edict rows the compact view (the block graph's hover tooltip) shows; the rest is counted. */
  readonly compactEdictRows = COMPACT_EDICT_ROWS;

  @Input()
  public set parsedRunestone(parsedRunestone: ParsedRunestone | undefined) {

    // early exit if setter is called multiple times (don't remove!)
    if (this._runestone?.uniqueId === parsedRunestone?.uniqueId) {
      return;
    }

    this._runestone = parsedRunestone;
    this.entryCache.clear();
    this.ordHeight$ = this.ordApiService.getIndexedHeight().pipe(
      catchError(() => of(null)),
      shareReplay({ refCount: false, bufferSize: 1 }),
    );

    if (parsedRunestone) {
      this.runestone = parsedRunestone.runestone;
      this.cenotaph = parsedRunestone.cenotaph;
      this.transactionId = parsedRunestone.transactionId;
      this.facts$ = this.loadFacts(parsedRunestone);
      this.edictResult$ = this.loadEdictResult(parsedRunestone, this.facts$);
      return;
    }

    this.runestone = undefined;
    this.cenotaph = undefined;
    this.transactionId = undefined;
    this.facts$ = of(undefined);
    this.edictResult$ = of(undefined);
  }

  /**
   * What the edicts' outputs received: in the mempool they will receive, in
   * a block ord has not indexed it is not known yet, and once ord has
   * indexed it each output's balances say. `undefined` while loading.
   */
  edictResult$: Observable<EdictResult | undefined> = of(undefined);

  private loadEdictResult(parsed: ParsedRunestone, facts$: Observable<RunestoneTxFacts | undefined>): Observable<EdictResult | undefined> {
    const edicts = parsed.runestone?.edicts ?? [];
    if (!edicts.length) { return of(undefined); }
    return facts$.pipe(
      switchMap((facts): Observable<EdictResult | undefined> => {
        if (!facts) { return of(undefined); }
        const { height, ordHeight } = facts.position;
        if (height === 'unconfirmed') { return of({ kind: 'pending' }); }
        if (height === null || ordHeight === null || facts.outputCount === null) { return of({ kind: 'unknown' }); }
        if (ordHeight < height) { return of({ kind: 'not-indexed' }); }
        const { vouts, more } = edictResultOutputs(edicts, facts.outputCount, facts.opReturnVouts);
        if (!vouts.length) { return of({ kind: 'done', outputs: [], more }); }
        return forkJoin(vouts.map((vout) => this.ordApiService.getOutputRunes(`${parsed.transactionId}:${vout}`).pipe(
          map((answer) => outputReceived(vout, answer)),
          catchError(() => of(outputReceived(vout, undefined))),
        ))).pipe(map((outputs): EdictResult => ({ kind: 'done', outputs, more })));
      }),
      startWith(undefined),
      shareReplay({ refCount: true, bufferSize: 1 }),
    );
  }

  private loadFacts(parsed: ParsedRunestone): Observable<RunestoneTxFacts | undefined> {
    const etches = !!parsed.runestone?.etching || !!parsed.cenotaph?.etching;
    const tx$ = this.electrsApiService.getTransaction$(parsed.transactionId).pipe(
      map((tx) => ({
        height: tx.status?.confirmed ? tx.status.block_height : 'unconfirmed' as const,
        outputCount: tx.vout.length,
        opReturnVouts: new Set(tx.vout.flatMap((v, i) => (v.scriptpubkey_type === 'op_return' ? [i] : []))),
      })),
      catchError(() => of({ height: null, outputCount: null, opReturnVouts: new Set<number>() })),
    );
    const ordHeight$ = this.ordHeight$;
    const ordEtching$: Observable<string | null | undefined> = etches
      ? ordHeight$.pipe(switchMap(() => this.ordApiService.getTxEtching(parsed.transactionId)), catchError(() => of(undefined)))
      : of(undefined);
    return combineLatest([tx$, ordHeight$, ordEtching$]).pipe(
      map(([tx, ordHeight, ordEtching]): RunestoneTxFacts => ({
        position: { height: tx.height, ordHeight },
        outputCount: tx.outputCount,
        opReturnVouts: tx.opReturnVouts,
        ordEtching,
      })),
      startWith(undefined),
      shareReplay({ refCount: true, bufferSize: 1 }),
    );
  }

  /**
   * ord's entry for a rune id, wrapped so the template can tell loading
   * (`undefined`) from an answer. One observable per id, so the async pipe
   * keeps its subscription across change detection.
   */
  runeEntry(block: number | bigint, tx: number): Observable<{ answer: RuneEntryAnswer } | undefined> {
    return this.cachedEntry(`${block}:${tx}`, () => this.ordApiService.getRuneLookup(block, tx));
  }

  /**
   * ord's entry for the rune a mint names, read after ord's height and never
   * from the kept answers: its mint count tells whether the mint was within
   * the cap only when it is from the transaction's block or later.
   */
  mintedRuneEntry(block: number | bigint, tx: number): Observable<{ answer: RuneEntryAnswer } | undefined> {
    return this.cachedEntry(`mint ${block}:${tx}`, () => this.ordHeight$.pipe(
      switchMap(() => this.ordApiService.getRuneLookup(block, tx, { fresh: true }))));
  }

  private cachedEntry(key: string, ask: () => Observable<RuneLookup>): Observable<{ answer: RuneEntryAnswer } | undefined> {
    let entry$ = this.entryCache.get(key);
    if (!entry$) {
      entry$ = ask().pipe(
        map((lookup) => ({ answer: lookup.rune ? toRuneEntryFacts(lookup.rune.entry) : null })),
        catchError(() => of({ answer: undefined })),
        startWith(undefined),
        shareReplay({ refCount: true, bufferSize: 1 }),
      );
      this.entryCache.set(key, entry$);
    }
    return entry$;
  }

  /** The divisibility and symbol of the rune this runestone etches, for edicts naming 0:0. */
  get etchedPile(): { divisibility: number; symbol: string | null } | null {
    const etching = this.runestone?.etching;
    return etching ? { divisibility: etching.divisibility ?? 0, symbol: etching.symbol ?? null } : null;
  }

  get isUncommonGoods() {
    return OrdApiService.isUncommonGoods(this.runestone?.mint?.block, this.runestone?.mint?.tx);
  }

  /** Whether a mint names UNCOMMON•GOODS, whose effect follows from the height alone (`uncommonGoodsMintEffect`). */
  isGoods(mint: { block: number | bigint; tx: number }): boolean {
    return OrdApiService.isUncommonGoods(mint.block, mint.tx);
  }


  // /**
  //  * Calculates the percentage of two BigInt numbers with fixed-point precision.
  //  * 
  //  * @param numerator - The numerator in BigInt.
  //  * @param denominator - The denominator in BigInt.
  //  * @param scale - The number of decimal places for the result.
  //  * @returns The percentage as a string with the specified number of decimal places.
  //  */
  // calculatePercentage(numerator: bigint, denominator: bigint, scale: number = 2): string {
    
  //   // Handle division by zero case
  //   if (denominator === BigInt(0)) {
  //     throw new Error("Denominator cannot be zero.");
  //   }

  //   const scaleFactor = BigInt(10 ** (scale + 2)); // Increase scale by 2 to preserve precision
  //   const scaledNumerator = numerator * scaleFactor;

  //   // Perform division with BigInt to avoid loss of precision
  //   const result = scaledNumerator / denominator;

  //   // Convert to number for final scaling (safe because the scale limits the size)
  //   let finalResult = Number(result) / 100; // Scale down by 100 to adjust for percentage

  //   // Format the result to the desired decimal places
  //   return finalResult.toFixed(scale);
  // }
}
