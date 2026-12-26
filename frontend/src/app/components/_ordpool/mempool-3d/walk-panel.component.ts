import { ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Input, Output, ViewChild } from '@angular/core';

/**
 * `corner`: the stage's upper left. `below`: under the stage. `top`: over the upper part
 * of a stage that fills the screen, clear of the sticks and buttons in its lower part.
 */
export type WalkPanelPlace = 'corner' | 'below' | 'top';

/**
 * The place of the transaction tooltip during a walk, with the button that opens the
 * transaction: about the cube the walker faces, or the one the reader tapped. The
 * tooltip itself is the content, handed in by the view's owner. With touch it hangs
 * below the stage, clear of the sticks, the jump button and the walk switch, which take
 * the stage's lower half, and over its top where the stage fills the screen; without,
 * it sits in the stage's upper left corner. What does not fit there scrolls inside.
 */
@Component({
  selector: 'app-walk-panel',
  template: `
    <section class="walk-panel" [class.below]="place === 'below'" [class.top]="place === 'top'" data-testid="walk-panel" [attr.data-txid]="txid">
      <button type="button" class="btn btn-sm btn-primary" (click)="open.emit($event.shiftKey || $event.ctrlKey || $event.metaKey)"
        data-testid="walk-panel-open" i18n="walk-panel.open">Open transaction</button>
      <div #content class="content" data-testid="walk-panel-content"><ng-content></ng-content></div>
    </section>`,
  styles: [`
    .walk-panel {
      position: absolute; top: 8px; left: 8px; z-index: 6; box-sizing: border-box;
      /* Beside the figure and the cube in front of it, which stand in the stage's middle. */
      width: max(240px, min(360px, calc(50% - 24px)));
      /* The walk switch and the hint about the keys take the stage's lowest 110px. */
      max-height: calc(100% - 124px);
      font-size: 13px;
      display: flex; flex-direction: column;
      background: #11131f; border: 1px solid var(--primary);
      user-select: text; -webkit-user-select: text; touch-action: auto;
    }
    .walk-panel.below { top: 100%; left: 0; width: 100%; max-height: none; font-size: inherit; }
    /* The jump button's upper edge is 134px above the stage's lower one, the move stick's
       60px above the middle of its lower half. */
    .walk-panel.top { right: 8px; left: auto; max-height: min(calc(100% - 150px), calc(75% - 76px)); }
    /* Upright there is no room beside the figure, so the panel ends above it. */
    @media (orientation: portrait) { .walk-panel.top { width: min(360px, calc(100% - 16px)); max-height: 46%; } }
    /* Above what scrolls: the way to the transaction always shows. */
    .btn { flex: none; margin: 8px 8px 0; }
    .content { min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
    .below .content { overflow-y: visible; }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class WalkPanelComponent {
  @ViewChild('content', { static: true }) content!: ElementRef<HTMLElement>;

  private _txid = '';
  @Input({ required: true })
  set txid(txid: string) {
    // Another transaction starts at its top, however far the last one was scrolled.
    if (txid !== this._txid && this.content) this.content.nativeElement.scrollTop = 0;
    this._txid = txid;
  }
  get txid(): string { return this._txid; }
  @Input({ required: true }) place!: WalkPanelPlace;
  /** The reader asked for the transaction's page; true asks for a new tab. */
  @Output() open = new EventEmitter<boolean>();
}
