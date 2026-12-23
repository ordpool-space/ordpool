import { CommonModule } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, Input, OnChanges, signal, SimpleChanges } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Cat21ParserService, MinimalCat21Mint, OrdpoolStats } from 'ordpool-parser';

import { Price } from '../../../services/price.service';
import { StateService } from '../../../services/state.service';
import { moneyOf } from '../calm-form';
import { blockRate, fiatRate$ } from '../fiat-available';
import {
  BlockIndexingStatus,
  getBlockIndexingStatus,
  getEtaMinutesFor,
  getQueuePositionFor,
  IndexerProgressService,
} from '../../../services/ordinals/indexer-progress.service';
import { SharedModule } from '../../../shared/shared.module';
import { MiniInscriptionViewerComponent } from '../digital-artifact-viewer/inscription-viewer/mini-inscription-viewer.component';

/** A block's stats as our backend returns them; `incompleteLists` names the lists it could not read completely. */
export type OrdpoolBlockStats = OrdpoolStats & { incompleteLists?: string[] };

/** The protocol sections of the block page that fold away when empty. */
export type OrdpoolStatsSection = 'cat21' | 'inscriptions' | 'runes' | 'brc20' | 'src20';

/**
 * How many protocol actions a block carries for one section, from the counts
 * the parser stores per block. Zero means the section has nothing to show
 * beyond zeros and "None", so it starts folded.
 */
export function sectionActivity(section: OrdpoolStatsSection, amounts: OrdpoolStats['amounts']): number {
  switch (section) {
    case 'cat21': return amounts.cat21Mint;
    case 'inscriptions': return amounts.inscriptionMint;
    case 'runes': return amounts.runeEtch + amounts.runeMint + amounts.runeCenotaph;
    case 'brc20': return amounts.brc20Deploy + amounts.brc20Mint + amounts.brc20Transfer;
    case 'src20': return amounts.src20Deploy + amounts.src20Mint + amounts.src20Transfer;
  }
}

@Component({
  selector: 'app-block-ordpool-stats',
  templateUrl: './block-ordpool-stats.component.html',
  styleUrls: ['./block-ordpool-stats.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [
    CommonModule,
    SharedModule,
    MiniInscriptionViewerComponent
  ],
  host: {
    style: 'display: contents'
  }
})
export class BlockOrdpoolStatsComponent implements OnChanges {

  @Input() ordpoolStats: OrdpoolBlockStats | undefined = undefined;
  @Input() blockId: string | undefined = undefined;
  @Input() set blockHeight(value: number | undefined) {
    this.height.set(value);
  }

  @Input() showSkeleton = false;
  @Input() blockConversion: Price;

  /**
   * Sections the reader opened or closed on this block. Everything else
   * follows the block's activity: open with something in it, folded when
   * empty, and open while the rows are still loading. Cleared when the page
   * moves to another block, so each block starts from its own activity.
   */
  private readonly toggled = signal<Partial<Record<OrdpoolStatsSection, boolean>>>({});

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['blockId'] && !changes['blockId'].firstChange) {
      this.toggled.set({});
    }
  }

  isOpen(section: OrdpoolStatsSection): boolean {
    const choice = this.toggled()[section];
    if (choice !== undefined) {
      return choice;
    }
    if (!this.showSkeleton || !this.ordpoolStats) {
      return true;
    }
    return sectionActivity(section, this.ordpoolStats.amounts) > 0;
  }

  isIncomplete(list: string): boolean {
    return this.ordpoolStats?.incompleteLists?.includes(list) ?? false;
  }

  toggle(section: OrdpoolStatsSection): void {
    const open = this.isOpen(section);
    this.toggled.update((choices) => ({ ...choices, [section]: !open }));
  }

  private stateService = inject(StateService);
  private liveRate = toSignal(fiatRate$(this.stateService), { initialValue: null });
  private currency = toSignal(this.stateService.fiatCurrency$);

  /**
   * The fees of one protocol in sats with their fiat half, at the rate mempool's
   * own rows of this table use: the block's price, else the live rate.
   */
  money(sats: number): string {
    return moneyOf(this.blockConversion ? blockRate(this.blockConversion, this.currency() ?? 'USD') : this.liveRate(), sats);
  }

  private indexerProgress = inject(IndexerProgressService);
  readonly height = signal<number | undefined>(undefined);
  private progress = toSignal(this.indexerProgress.progress$, { initialValue: null });

  /** Per-block indexing status; only meaningful when `ordpoolStats` is absent
   *  (the template gates on that). When stats are present we don't render
   *  this empty-state at all. */
  readonly status = computed<BlockIndexingStatus>(() => {
    const h = this.height();
    if (h === undefined) {
      return 'unknown';
    }
    return getBlockIndexingStatus(this.progress(), h);
  });

  /** Number of blocks ahead in the queue, including this block.
   *  0 when not queued. */
  readonly queuePosition = computed(() => {
    const h = this.height();
    if (h === undefined) {
      return 0;
    }
    return getQueuePositionFor(this.progress(), h);
  });

  /** ETA range in minutes; null when not queued or rate is unknown. */
  readonly eta = computed(() => {
    const h = this.height();
    if (h === undefined) {
      return null;
    }
    return getEtaMinutesFor(this.progress(), h);
  });

  /** Indexer's current frontier height; null before the first block is processed. */
  readonly frontierHeight = computed(() => this.progress()?.frontierHeight ?? null);

  /** First block height the indexer scans, the first Ordinal inscription
   *  block on this network. Earlier Bitcoin assets (Counterparty etc.)
   *  predate this and are not in scope. */
  readonly firstStatsHeight = computed(() => this.progress()?.firstStatsHeight ?? null);

  /** Rolling indexing rate for display, rounded to one decimal place. */
  readonly blocksPerMinute = computed(() => {
    const rate = this.progress()?.blocksPerMinute;
    return rate === null || rate === undefined ? null : Math.round(rate * 10) / 10;
  });

  mintToParsedCat21(mint: MinimalCat21Mint) {

    const txn = {
      txid: mint.transactionId,
      locktime: 21,
      weight: mint.weight,
      fee: mint.fee,
      status: {
        block_hash: this.blockId
      }
    };

    return Cat21ParserService.parse(txn);
  }
}
