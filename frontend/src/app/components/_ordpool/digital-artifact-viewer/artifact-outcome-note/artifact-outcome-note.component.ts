import { AsyncPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, Input } from '@angular/core';
import { catchError, map, Observable, of, shareReplay, startWith } from 'rxjs';

import { ElectrsApiService } from '../../../../services/electrs-api.service';

/**
 * The artifacts whose outcome an index decides that ordpool does not run,
 * and who decides. Stamps and the SRC protocols are indexed by stampchain,
 * Counterparty messages by a Counterparty node, Atomicals by the Atomicals
 * indexer; an Alkanes call is executed by the Alkanes runtime.
 */
export const ARTIFACT_OUTCOMES = {
  'stamp': { carries: 'a Stamp', decidedBy: 'the Stamps indexer', outcome: 'counts' },
  'src20': { carries: 'a SRC-20 operation', decidedBy: 'the Stamps indexer', outcome: 'counts' },
  'src721': { carries: 'a SRC-721 operation', decidedBy: 'the Stamps indexer', outcome: 'counts' },
  'src101': { carries: 'a SRC-101 operation', decidedBy: 'the Stamps indexer', outcome: 'counts' },
  'counterparty': { carries: 'a Counterparty message', decidedBy: 'a Counterparty node', outcome: 'counts' },
  'atomical': { carries: 'an Atomicals operation', decidedBy: 'the Atomicals indexer', outcome: 'counts' },
  'alkanes': { carries: 'a call to an Alkanes contract', decidedBy: 'the Alkanes runtime', outcome: 'effect' },
} as const satisfies Record<string, { carries: string; decidedBy: string; outcome: 'counts' | 'effect' }>;

export type ArtifactOutcomeKind = keyof typeof ARTIFACT_OUTCOMES;

/** Where the transaction stands: in the mempool, in a block, or unknown (our backend did not answer). */
export type OutcomeTense = 'pending' | 'done' | 'unknown';

/**
 * One sentence for an artifact whose outcome an index decides that ordpool
 * does not run (Stamps, SRC-20/721/101, Counterparty, Atomicals, an Alkanes
 * contract): what the transaction carries, in the tense of the transaction,
 * and who decides. No claim about the outcome itself.
 */
@Component({
  selector: 'app-artifact-outcome-note',
  templateUrl: './artifact-outcome-note.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AsyncPipe],
})
export class ArtifactOutcomeNoteComponent {

  private readonly electrsApiService = inject(ElectrsApiService);
  private loadedFor: string | undefined;

  /** "a SRC-20 operation" */
  @Input() carries = '';
  /** "the Stamps indexer" */
  @Input() decidedBy = '';
  /** `counts`: whether it counts; `effect`: what it does (a contract call). */
  @Input() outcome: 'counts' | 'effect' = 'counts';

  tense$: Observable<OutcomeTense | undefined> = of(undefined);

  /** Sets `carries`, `decidedBy` and `outcome` from `ARTIFACT_OUTCOMES`. */
  @Input()
  set kind(kind: ArtifactOutcomeKind) {
    ({ carries: this.carries, decidedBy: this.decidedBy, outcome: this.outcome } = ARTIFACT_OUTCOMES[kind]);
  }

  @Input()
  set txid(txid: string | undefined) {
    if (txid === this.loadedFor) { return; }
    this.loadedFor = txid;
    this.tense$ = !txid ? of<OutcomeTense>('unknown') : this.electrsApiService.getTransaction$(txid).pipe(
      map((tx): OutcomeTense => (tx.status?.confirmed ? 'done' : 'pending')),
      catchError(() => of<OutcomeTense>('unknown')),
      startWith(undefined),
      shareReplay({ bufferSize: 1, refCount: false }),
    );
  }

  /** The question the indexer answers, in present or past. */
  question(past: boolean): string {
    if (this.outcome === 'effect') { return past ? 'what it did' : 'what it does'; }
    return past ? 'whether it counted' : 'whether it counts';
  }

  /** The question as a sentence start. */
  questionStart(past: boolean): string {
    const q = this.question(past);
    return q.charAt(0).toUpperCase() + q.slice(1);
  }
}
