import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { PreviewViewerComponent } from '@components/_ordpool/digital-artifact-viewer/preview-viewer/preview-viewer.component';
import { OrdpoolShortIdPipe } from '@components/_ordpool/formats.pipe';
import type { FactRow } from '@components/_ordpool/cube-world/cube-face-content';
import type { PanelContent } from './walk-panel-content';

/** What the panel shows of the chosen cube's transaction. */
export interface WalkPanelView {
  txid: string;
  /** Until the content is there: what the block summary's flags promise. */
  title: string;
  /** What the transaction carries; null for one that carries nothing, or while it loads. */
  content: PanelContent | null;
  state: 'ready' | 'loading' | 'failed';
  rows: FactRow[];
}

/**
 * `corner`: the stage's upper left. `below`: under the stage. `top`: over the upper part
 * of a stage that fills the screen, clear of the sticks and buttons in its lower part.
 */
export type WalkPanelPlace = 'corner' | 'below' | 'top';

/**
 * The walk's info panel: the transaction of the cube the walker faces, or of
 * the one the reader tapped, in plain HTML. With touch it hangs below the
 * stage, clear of the sticks, the jump button and the walk switch, which
 * take the stage's lower half, and over its top where the stage fills the
 * screen; without, it sits in the stage's upper left
 * corner. Names and texts from the chain are bound as text only.
 */
@Component({
  selector: 'app-walk-panel',
  template: `
    <section class="walk-panel" [class.below]="place === 'below'" [class.top]="place === 'top'" aria-live="polite" data-testid="walk-panel" [attr.data-txid]="view.txid">
      @if (view.content?.picture; as picture) {
        <div class="picture" [class.large]="picture.kind !== 'symbol'" data-testid="walk-panel-picture">
          @switch (picture.kind) {
            @case ('image') { <img [src]="picture.src" [class.pixelated]="picture.pixelated" alt=""> }
            @case ('inscription') { <app-preview-viewer [parsedInscription]="picture.inscription"></app-preview-viewer> }
            @case ('symbol') { <bdi class="symbol">{{ picture.symbol }}</bdi> }
          }
        </div>
      }
      <div class="text">
        <div class="title" data-testid="walk-panel-title">{{ view.content?.title ?? view.title }}</div>
        @if (view.content?.name; as name) { <div class="name" data-testid="walk-panel-name"><bdi>{{ name }}</bdi></div> }
        @for (line of view.content?.lines ?? []; track $index) { <div class="line" data-testid="walk-panel-line"><bdi>{{ line }}</bdi></div> }
        @if (view.state === 'loading') { <span class="skeleton-loader" data-testid="walk-panel-loading"></span> }
        @if (view.state === 'failed') { <div class="line" data-testid="walk-panel-failed" i18n="walk-panel.failed">The details could not be loaded.</div> }
        @for (row of view.rows; track row.label) {
          <div class="row-fact" data-testid="walk-panel-row"><span class="label">{{ row.label }}</span> {{ row.value }}@if (row.fiat) { ({{ row.fiat }})}</div>
        }
        <div class="foot">
          <span class="txid" [title]="view.txid" data-testid="walk-panel-txid">{{ view.txid | ordpoolShortId }}</span>
          <button type="button" class="btn btn-sm btn-primary" (click)="open.emit($event.shiftKey || $event.ctrlKey || $event.metaKey)"
            data-testid="walk-panel-open" i18n="walk-panel.open">Open transaction</button>
        </div>
      </div>
    </section>`,
  styles: [`
    .walk-panel {
      position: absolute; top: 8px; left: 8px; z-index: 6; box-sizing: border-box;
      width: min(380px, calc(100% - 16px)); padding: 10px 12px;
      display: flex; gap: 12px; align-items: flex-start; text-align: left;
      background: var(--panel-bg); border: 1px solid var(--primary); color: #fff; font-size: 14px; line-height: 1.4;
      user-select: text; -webkit-user-select: text; touch-action: auto;
    }
    .walk-panel.below { top: 100%; left: 0; width: 100%; }
    /* The jump button's upper edge is 134px above the stage's lower one, the move stick's
       60px above the middle of its lower half. What does not fit scrolls inside the panel. */
    .walk-panel.top { right: 8px; left: auto; max-height: min(calc(100% - 150px), calc(75% - 76px)); overflow-y: auto; overscroll-behavior: contain; }
    .walk-panel.top .foot { position: sticky; bottom: -10px; padding: 4px 0 10px; margin-bottom: -10px; background: var(--panel-bg); }
    .picture { flex: none; width: 56px; }
    .picture.large { width: 128px; }
    /* A look at the content, not a page to use: a touch on it belongs to the panel. */
    .picture app-preview-viewer { display: block; pointer-events: none; }
    .picture img { display: block; width: 100%; aspect-ratio: 1 / 1; object-fit: contain; }
    .picture img.pixelated { image-rendering: pixelated; }
    .symbol { display: block; width: 56px; font-size: 40px; line-height: 56px; text-align: center; overflow: hidden; background: rgba(255, 255, 255, 0.08); }
    .text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .title { color: var(--primary); font-weight: 600; }
    .name { font-size: 16px; font-weight: 600; }
    .label { opacity: 0.7; }
    .foot { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 6px 12px; margin-top: 8px; }
    .txid { white-space: nowrap; font-size: 12px; opacity: 0.8; }
  `],
  imports: [PreviewViewerComponent, OrdpoolShortIdPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class WalkPanelComponent {
  @Input({ required: true }) view!: WalkPanelView;
  @Input({ required: true }) place!: WalkPanelPlace;
  /** The reader asked for the transaction's page; true asks for a new tab. */
  @Output() open = new EventEmitter<boolean>();
}
