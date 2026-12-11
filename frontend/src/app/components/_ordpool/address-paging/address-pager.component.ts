import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import {
  PAGE_SIZES, PageNav, PagingProblem, PagingState, PagingOrder, directionLabels, newestState, pagingQueryParams,
} from './address-pager';

/**
 * The controls of the paged address history. `part="top"` shows the order and
 * page size, the notices and the step buttons; `part="bottom"` the step
 * buttons alone. Every control that changes the view is a link to its query
 * string (FAMILY_UX "list state"), so a view is shareable and Back restores it;
 * only "Try again" is a button.
 */
@Component({
  selector: 'app-address-pager',
  standalone: true,
  imports: [RouterLink, NgTemplateOutlet],
  templateUrl: './address-pager.component.html',
  styleUrls: ['./address-pager.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddressPagerComponent {
  @Input() part: 'top' | 'bottom' = 'top';
  @Input({ required: true }) state!: PagingState;
  /** null while the page loads or failed. */
  @Input() nav: PageNav | null = null;
  @Input() problem: PagingProblem | null = null;
  /** Unconfirmed transactions of the address (mempool_stats.tx_count). */
  @Input() unconfirmedCount = 0;
  /** A transaction arrived while a page other than the newest is shown. */
  @Input() newTransactions = false;
  /** Rows the list shows, unconfirmed part included. */
  @Input() rowCount = 0;
  @Output() retry = new EventEmitter<void>();

  readonly sizes = PAGE_SIZES;
  readonly orders: { order: PagingOrder; label: string }[] = [
    { order: 'desc', label: 'Newest first' },
    { order: 'asc', label: 'Oldest first' },
  ];

  get labels() {
    return directionLabels(this.state.order);
  }

  params(state: PagingState): Record<string, string | number> {
    return pagingQueryParams(state);
  }

  /** The first page in `order`, keeping the page size. */
  orderParams(order: PagingOrder) {
    return pagingQueryParams({ order, limit: this.state.limit, cursor: null });
  }

  /** The first page at `limit`, keeping the order: the old cursor's page would hold other rows. */
  sizeParams(limit: PagingState['limit']) {
    return pagingQueryParams({ order: this.state.order, limit, cursor: null });
  }

  get newestParams() {
    return pagingQueryParams(newestState(this.state));
  }

  get isNotice(): boolean {
    return this.problem?.kind === 'building' || this.problem?.kind === 'budget' || this.problem?.kind === 'ahead';
  }

  get isError(): boolean {
    return !!this.problem && !this.isNotice && this.problem.kind !== 'fallback';
  }

  get problemMessage(): string {
    const p = this.problem;
    return p && 'message' in p ? p.message : '';
  }

  get retryAfterS(): number | null {
    const p = this.problem;
    return p && 'retryAfterS' in p ? p.retryAfterS : null;
  }
}
