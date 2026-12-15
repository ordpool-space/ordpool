import { ChangeDetectionStrategy, Component, EventEmitter, HostListener, Input, Output, inject } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { NgbPagination } from '@ng-bootstrap/ng-bootstrap';
import { PagingOrder, PagingProblem, PagingState, pageCount } from './address-pager';

/**
 * The controls of the paged address history. `part="top"` shows the order
 * toggle, the notices and the numbered pages; `part="bottom"` the numbered
 * pages alone. Every change of the view goes into the query string
 * (FAMILY_UX "list state"), so a view is shareable and Back restores it; only
 * "Try again" is a plain button.
 */
@Component({
  selector: 'app-address-pager',
  standalone: true,
  imports: [RouterLink, NgTemplateOutlet, NgbPagination],
  templateUrl: './address-pager.component.html',
  styleUrls: ['./address-pager.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AddressPagerComponent {
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);

  @Input() part: 'top' | 'bottom' = 'top';
  @Input({ required: true }) state!: PagingState;
  @Input({ required: true }) pageSize!: number;
  /** Confirmed transactions of the address (chain_stats.tx_count). */
  @Input() total = 0;
  /** The page's rows arrived. */
  @Input() loaded = false;
  @Input() problem: PagingProblem | null = null;
  /** Unconfirmed transactions of the address (mempool_stats.tx_count). */
  @Input() unconfirmedCount = 0;
  /** A transaction arrived while a page other than the newest is shown. */
  @Input() newTransactions = false;
  /** Rows the list shows, unconfirmed part included. */
  @Input() rowCount = 0;
  @Output() retry = new EventEmitter<void>();

  readonly orders: { order: PagingOrder; label: string }[] = [
    { order: 'desc', label: 'Newest first' },
    { order: 'asc', label: 'Oldest first' },
  ];

  /** Page buttons around the current one: fewer on a narrow screen, as on the block page. */
  maxSize = window.matchMedia('(max-width: 670px)').matches ? 3 : 5;

  @HostListener('window:resize')
  onResize(): void {
    this.maxSize = window.innerWidth < 670 ? 3 : 5;
  }

  get pages(): number {
    return pageCount(this.total, this.pageSize);
  }

  /** Query params of a view, merged into the URL; null removes a default. */
  viewParams(order: PagingOrder, page: number): Record<string, string | number | null> {
    return { order: order === 'asc' ? 'asc' : null, page: page > 1 ? page : null };
  }

  /** The first page in `order`. */
  orderParams(order: PagingOrder) {
    return this.viewParams(order, 1);
  }

  get newestParams() {
    return this.viewParams('desc', 1);
  }

  goToPage(page: number): void {
    if (page === this.state.page) { return; }
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams: this.viewParams(this.state.order, page),
      queryParamsHandling: 'merge',
      preserveFragment: true,
    });
  }

  get error(): { detail: string | null } | null {
    return this.problem?.kind === 'error' ? this.problem : null;
  }
}
