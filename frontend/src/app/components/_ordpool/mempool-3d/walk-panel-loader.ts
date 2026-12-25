import { inject, Injectable } from '@angular/core';
import { lookupCatNumber, parseCatId } from 'ordpool-sdk';
import { firstValueFrom, map } from 'rxjs';
import { OrdApiService } from '@app/services/ordinals/ord-api.service';
import { cat21Config } from '@app/services/ordinals/sdk-tokens';
import { StateService } from '@app/services/state.service';
import { Transaction } from '@interfaces/electrs.interface';
import { toRuneEntryFacts } from '@components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component';
import { PanelContent, panelContent, PanelLookups } from './walk-panel-content';

/** Contents kept, the most recent last: walking back to a cube asks nothing again. */
const KEPT = 64;

/** Loads what the walk's panel says of a transaction, and keeps it. */
@Injectable({ providedIn: 'root' })
export class WalkPanelLoader {
  private ordApi = inject(OrdApiService);
  private config = inject(cat21Config);
  private stateService = inject(StateService);
  private readonly kept = new Map<string, PanelContent | null>();

  private readonly lookups: Omit<PanelLookups, 'transaction'> = {
    rune: (block, tx) => firstValueFrom(this.ordApi.getRuneLookup(block, tx, { fresh: true }).pipe(
      map(({ rune }) => (rune ? { name: rune.entry.spaced_rune, facts: toRuneEntryFacts(rune.entry) } : null)))),
    ordHeight: () => firstValueFrom(this.ordApi.getIndexedHeight()),
    etching: (txid) => firstValueFrom(this.ordApi.getTxEtching(txid)),
    outputRunes: (outpoint) => firstValueFrom(this.ordApi.getOutputRunes(outpoint)),
    catNumber: (txid) => lookupCatNumber(this.config.cat21OrdApiUrl, parseCatId(txid)),
  };

  /** `height` null: the transaction waits for a block, and what the panel says of it holds only until then. */
  async load(txid: string, height: number | null, fetchTx: (txid: string) => Promise<Transaction>): Promise<PanelContent | null> {
    const key = `${this.stateService.network}:${height}:${txid}`;
    const known = this.kept.get(key);
    if (known !== undefined) return known;
    const content = await panelContent(await fetchTx(txid), height, this.stateService.network, { ...this.lookups, transaction: fetchTx });
    if (content === null || content.complete) {
      this.kept.set(key, content);
      if (this.kept.size > KEPT) this.kept.delete(this.kept.keys().next().value as string);
    }
    return content;
  }
}

/**
 * Full transactions, each asked for once while it is among the last `max`. Asked for again:
 * a failed one, and one that `settled` refuses (a mined one electrs still calls unconfirmed).
 */
export function cachedTransactions(fetchTx: (txid: string) => Promise<Transaction>, settled: (tx: Transaction) => boolean = () => true, max = KEPT): (txid: string) => Promise<Transaction> {
  const kept = new Map<string, Promise<Transaction>>();
  return (txid) => {
    let tx = kept.get(txid);
    if (!tx) {
      tx = fetchTx(txid);
      kept.set(txid, tx);
      tx.then((t) => { if (!settled(t)) kept.delete(txid); }, () => kept.delete(txid));
      if (kept.size > max) kept.delete(kept.keys().next().value as string);
    }
    return tx;
  };
}
