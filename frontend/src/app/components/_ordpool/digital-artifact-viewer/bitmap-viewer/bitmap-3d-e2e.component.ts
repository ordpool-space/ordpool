import { ChangeDetectionStrategy, Component, inject, NgZone } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { Transaction } from '@interfaces/electrs.interface';

/**
 * Playwright E2E mount point for the bitmap 3D renderer.
 *
 * Skips the BitmapApiService chain entirely: Playwright sets
 * `window.__bitmap3dFixture = { sizes: number[] }` via `addInitScript`
 * before navigation, this component picks the sizes up synchronously and
 * mounts the renderer with deterministic input.
 *
 * `window.__bitmap3dBlock = { height, transactions, full }` gives the cubes
 * their transactions: the block summary's entries, one per size, and (txid
 * to Esplora JSON) the full ones the nearest cubes ask for.
 *
 * Test-only buttons (data-testid attributes) drive the cinematic state
 * machine (iso -> PFP -> iso) without faking clicks on the real bitmap
 * toolbar.
 *
 * Registered only when environment.testHooks === true. The production
 * route table doesn't reference this component; the chunk falls out of
 * the bundle via tree-shaking.
 */
@Component({
  selector: 'app-bitmap-3d-e2e',
  template: `
    <div class="e2e-controls">
      <button type="button" data-testid="e2e-enter-pfp" (click)="enterPfp()">Enter PFP</button>
      <button type="button" data-testid="e2e-exit-pfp" (click)="exitPfp()">Exit PFP</button>
      <span data-testid="e2e-sizes-len">{{ sizes?.length ?? 0 }}</span>
    </div>
    <div class="e2e-host" data-testid="bitmap-3d-e2e-host">
      <app-bitmap-3d-renderer
        *ngIf="sizes"
        [sizes]="sizes"
        [transactions]="transactions"
        [blockHeight]="blockHeight"
        [loadTransaction]="loadTransaction"
        [pfp]="pfp"
        [exit]="exit"
        (exitDone)="onExitDone()"
        data-testid="bitmap-3d-renderer">
      </app-bitmap-3d-renderer>
      <div *ngIf="!sizes" data-testid="bitmap-3d-e2e-missing-fixture">
        No fixture: set window.__bitmap3dFixture before navigation.
      </div>
    </div>
    <!-- The whole viewer, toolbar included, for specs about the chrome
         rather than the scene. Opt-in via a second fixture key so the
         renderer specs above are unaffected; the spec stubs the bitmap
         endpoint, so this needs no network either. -->
    <div class="e2e-viewer" data-testid="bitmap-viewer-e2e-host" *ngIf="viewerHeight !== null">
      <app-bitmap-viewer [height]="viewerHeight"></app-bitmap-viewer>
    </div>
  `,
  styles: [`
    .e2e-host { display: block; width: 600px; height: 600px; }
    .e2e-viewer { display: block; width: 600px; max-width: 100%; padding: 8px; }
    .e2e-controls { display: flex; gap: 8px; padding: 8px; }
    .e2e-controls button { padding: 4px 12px; }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class Bitmap3dE2EComponent {
  /**
   * Counts the turns that end in an application-wide change-detection pass.
   * onMicrotaskEmpty is the signal zone-based Angular runs ApplicationRef.tick
   * on, and it fires for any task that ran inside the Angular zone, so a
   * canvas listener registered in the zone shows up here even though it
   * marks no view dirty. Counted by the task that caused the turn, as zone.js
   * names it (`HTMLCanvasElement.addEventListener:pointermove`), so the zone
   * spec can tell the scene's listeners from the page's timers and requests.
   */
  constructor() {
    inject(NgZone).onMicrotaskEmpty.pipe(takeUntilDestroyed()).subscribe(() => {
      const w = window as unknown as { __bitmap3dZoneTurns?: Record<string, number>; Zone?: { currentTask: { source: string } | null } };
      const turns = (w.__bitmap3dZoneTurns ??= {});
      const source = w.Zone?.currentTask?.source ?? 'none';
      turns[source] = (turns[source] ?? 0) + 1;
    });
  }

  // OnPush + (click) bindings, Angular runs CD on the bound event, so
  // these setters don't need an explicit markForCheck.
  sizes: number[] | null = ((window as unknown as { __bitmap3dFixture?: { sizes: number[] } })
    .__bitmap3dFixture?.sizes) ?? null;
  private block = (window as unknown as { __bitmap3dBlock?: { height: number; transactions: TransactionStripped[]; full: Record<string, Transaction> } }).__bitmap3dBlock;
  transactions: TransactionStripped[] | null = this.block?.transactions ?? null;
  blockHeight: number | null = this.block?.height ?? null;
  loadTransaction = async (txid: string): Promise<Transaction> => {
    const full = this.block?.full[txid];
    if (!full) throw new Error(`the fixture has no full transaction ${txid}`);
    return full;
  };
  viewerHeight: number | null = ((window as unknown as { __bitmapViewerHeight?: number })
    .__bitmapViewerHeight) ?? null;
  pfp = false;
  exit = false;

  enterPfp(): void { this.pfp = true; this.exit = false; }
  exitPfp(): void { this.exit = true; }
  onExitDone(): void { this.pfp = false; this.exit = false; }
}
