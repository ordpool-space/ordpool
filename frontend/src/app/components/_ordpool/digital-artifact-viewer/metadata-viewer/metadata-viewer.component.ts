import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { LIST_PAGE_SIZE, pageOf } from '../list-pager/list-pager.component';
import { printValue } from '../printable-value';

/** Rows that open together with their parent. Beyond it, nested values are opened one by one. */
const ROWS_OPEN_AT_ONCE = 500;
/** Levels that open together with their parent. */
const LEVELS_OPEN_AT_ONCE = 12;

export interface MetadataRow {
  key: string;
  /** The value on one line; `null` for a map or a list, which is shown nested. */
  text: string | null;
  /** The map or list itself. */
  nested: unknown;
  isList: boolean;
  /** Entries of the map or list. */
  size: number;
}

const isNested = (value: unknown): value is object => typeof value === 'object' && value !== null && !(value instanceof Uint8Array);
const entriesOf = (value: object): [string, unknown][] => Object.entries(value);

/** Whether everything below these values fits, counting of each map and list only the page that is shown. */
function opensAtOnce(values: readonly unknown[]): boolean {
  let level = values.filter(isNested);
  let rows = values.length;
  for (let depth = 1; level.length; depth++) {
    if (depth > LEVELS_OPEN_AT_ONCE) { return false; }
    const next: object[] = [];
    for (const value of level) {
      const shown = pageOf(Array.isArray(value) ? value : Object.values(value), 1);
      rows += shown.length;
      if (rows > ROWS_OPEN_AT_ONCE) { return false; }
      next.push(...shown.filter(isNested));
    }
    level = next;
  }
  return true;
}

/**
 * Decoded CBOR metadata as a tree. A map or a list of any length and depth
 * may stand in a transaction, so each shows one page of its entries, and a
 * tree with more rows than fit is opened level by level.
 */
@Component({
  selector: 'app-metadata-viewer',
  templateUrl: './metadata-viewer.component.html',
  styleUrls: ['./metadata-viewer.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class MetadataViewerComponent {

  readonly pageSize = LIST_PAGE_SIZE;
  private entries: [string, unknown][] = [];
  private readonly opened = new Set<string>();
  private allOpen = true;
  page = 1;
  rows: MetadataRow[] = [];
  /** Metadata that is no map and no list. */
  single: string | null = null;

  /** A list that is the value of an entry shows its items without their positions. */
  @Input() plainList = false;

  @Input()
  set data(data: unknown) {
    this.single = isNested(data) ? null : printValue(data);
    this.entries = isNested(data) ? entriesOf(data) : [];
    this.goTo(1);
  }

  get size(): number {
    return this.entries.length;
  }

  goTo(page: number): void {
    this.page = page;
    this.opened.clear();
    const shown = pageOf(this.entries, page);
    this.allOpen = opensAtOnce(shown.map(([, value]) => value));
    this.rows = shown.map(([key, value]) => ({
      key,
      text: isNested(value) ? null : printValue(value),
      nested: value,
      isList: Array.isArray(value),
      size: isNested(value) ? Object.keys(value).length : 0,
    }));
  }

  isOpen(row: MetadataRow): boolean {
    return this.allOpen || this.opened.has(row.key);
  }

  open(row: MetadataRow): void {
    this.opened.add(row.key);
  }
}
