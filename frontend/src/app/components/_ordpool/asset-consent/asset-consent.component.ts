import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges } from '@angular/core';
import type { AssetConsent, AssetConsentRequest, ToldSentence } from 'ordpool-sdk';

/**
 * What an action does with the assets on the coins it spends, in the SDK's
 * words, directly before the button:
 *
 * - `landingInfo`: the new inscription or cat lands on a sat whose asset
 *   stays the wallet's own. Information only: no checkbox, no warning style,
 *   never a gate.
 * - `requests`: something leaves the wallet. One checkbox per request, never
 *   ticked in advance and never restored from storage, its label the
 *   request's statements word for word, one line each, and under a statement
 *   that counts, the list of what it counts. Every change hands
 *   the ticked tokens to the page (`consentsChange`), which passes them to the
 *   SDK; the SDK decides whether all are confirmed.
 *
 * A request that changes (another coin, rate or recipient) carries a new
 * token, so it starts unticked, and a tick never comes back for a request that
 * returns to an earlier state.
 */
@Component({
  selector: 'app-asset-consent',
  templateUrl: './asset-consent.component.html',
  styleUrls: ['./asset-consent.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class AssetConsentComponent implements OnChanges, OnDestroy {
  @Input() requests: ReadonlyArray<AssetConsentRequest> = [];
  @Input() landingInfo: ReadonlyArray<ToldSentence> = [];
  /**
   * The SDK's sentence that leads to the checkboxes (the funding coin's
   * `funding-sat-unconfirmed` refusal, "... Confirm it below to use this
   * coin."), shown as a neutral line directly above them. Null shows none.
   */
  @Input() lead: ToldSentence | null = null;
  /** The page's data-testid prefix (`inscribe`, `mint`), so each page keeps its own ids. */
  @Input() testIdPrefix = 'consent';
  @Output() consentsChange = new EventEmitter<AssetConsent[]>();

  readonly trackRequest = (_index: number, request: AssetConsentRequest): string => request.token;
  readonly trackSentence = (index: number, told: ToldSentence): string => `${index} ${told.text}`;

  private ticked = new Set<string>();

  ngOnChanges(changes: SimpleChanges): void {
    if (!changes['requests']) { return; }
    const current = new Set(this.requests.map((r) => r.token));
    const kept = [...this.ticked].filter((t) => current.has(t));
    if (kept.length === this.ticked.size) { return; }
    this.ticked = new Set(kept);
    this.consentsChange.emit(this.consents());
  }

  /** A confirmation lasts as long as its question is on the page. */
  ngOnDestroy(): void {
    if (!this.ticked.size) { return; }
    this.ticked = new Set();
    this.consentsChange.emit([]);
  }

  isTicked(token: string): boolean {
    return this.ticked.has(token);
  }

  setTicked(token: string, ticked: boolean): void {
    if (ticked) { this.ticked.add(token); } else { this.ticked.delete(token); }
    this.consentsChange.emit(this.consents());
  }

  private consents(): AssetConsent[] {
    return [...this.ticked].map((token) => ({ token }));
  }
}
