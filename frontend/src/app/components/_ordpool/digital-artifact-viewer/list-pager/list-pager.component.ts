import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { NgbPagination } from '@ng-bootstrap/ng-bootstrap';

/** Rows a list from a transaction shows at once. The protocols set no limit on their length. */
export const LIST_PAGE_SIZE = 20;

/** The rows of `page`, counted from 1. */
export function pageOf<T>(list: readonly T[], page: number): T[] {
  return list.slice((page - 1) * LIST_PAGE_SIZE, page * LIST_PAGE_SIZE);
}

/** The page buttons under a list of a digital artifact; nothing for a list that fits on one page. */
@Component({
  selector: 'app-list-pager',
  standalone: true,
  imports: [NgbPagination],
  template: `
    @if (size > pageSize) {
      <ngb-pagination class="pagination-container mt-2" style="margin-left: -5px"
        [collectionSize]="size" [rotate]="true" [pageSize]="pageSize" [maxSize]="5"
        [page]="page" (pageChange)="pageChange.emit($event)" [boundaryLinks]="true" [attr.aria-label]="label"></ngb-pagination>
    }
  `,
  // In a narrow column (nested metadata on a phone) the buttons go on in a second row.
  styles: ':host ::ng-deep .pagination { flex-wrap: wrap; }',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ListPagerComponent {
  readonly pageSize = LIST_PAGE_SIZE;
  /** Length of the whole list. */
  @Input({ required: true }) size!: number;
  @Input({ required: true }) page!: number;
  /** What is paged, for a screen reader. */
  @Input({ required: true }) label!: string;
  @Output() pageChange = new EventEmitter<number>();
}
