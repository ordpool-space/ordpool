import { ChangeDetectionStrategy, Component, inject, Input } from '@angular/core';
import { CoinCardContentLine, namedAssetLines, SentenceCount } from 'ordpool-sdk';
import { trackAssetLine } from '../calm-form';
import { RuneEtchingResolverService } from '../rune-etching-resolver.service';

/**
 * A count that opens to everything it stands for ("12 inscriptions"): one
 * line per asset, in the SDK's words and with its links. Nobody can judge a
 * coin, or confirm a loss, by a bare number.
 */
@Component({
  selector: 'app-asset-list',
  templateUrl: './asset-list.component.html',
  styleUrls: ['./asset-list.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class AssetListComponent {
  @Input({ required: true }) label!: string;
  @Input({ required: true }) lines!: ReadonlyArray<CoinCardContentLine>;
  /** False when the coin carries more of the kind than the list holds; said beside the list, so it reads the same closed and open. */
  @Input() complete = true;
  readonly trackAssetLine = trackAssetLine;
}

/**
 * The lists behind one sentence, directly after it: one per count the
 * sentence makes, in its order (`ToldSentence.counts`, `userMessageCounts`).
 * Shows nothing for a sentence that names everything.
 */
@Component({
  selector: 'app-asset-counts',
  template: `<app-asset-list *ngFor="let count of counts; trackBy: trackCount" [label]="count.label" [lines]="linesOf(count)" [complete]="count.complete"></app-asset-list>`,
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class AssetCountsComponent {
  @Input({ required: true }) counts!: ReadonlyArray<SentenceCount>;
  private runes = inject(RuneEtchingResolverService);

  linesOf(count: SentenceCount): CoinCardContentLine[] {
    // A signal read: a rune gets its link as soon as its etching is known.
    const etchings = this.runes.resolved();
    return namedAssetLines(count.items, { runeEtchingTxid: (name) => etchings.get(name) ?? null });
  }

  /** The same count keeps its element, so an opened list stays open while the page renders again. */
  readonly trackCount = (index: number, count: SentenceCount): string => `${index} ${count.kind} ${count.label}`;
}
