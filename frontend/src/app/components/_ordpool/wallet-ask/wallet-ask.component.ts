import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { walletWaiting$ } from 'ordpool-sdk';

/**
 * What a form says between the click and the result, directly above its button.
 *
 * - The wallet has not answered: only the wallet can take the request back.
 *   After a minute the SDK's sentence (`walletWaiting$`) says how to go on. It
 *   is no time limit, a late answer goes through.
 * - The wallet that was asked is gone: the SDK's sentence and "Stop waiting".
 * - The wallet has signed: nothing can cancel it any more.
 *
 * It stands outside the form's locked fieldsets: a disabled fieldset would
 * switch "Stop waiting" off as well.
 */
@Component({
  selector: 'app-wallet-ask',
  templateUrl: './wallet-ask.component.html',
  styles: ':host { display: contents; }',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class WalletAskComponent {
  /** This form waits for a result. The SDK's notice is one for the whole site, so another form's open request says nothing here. */
  @Input({ required: true }) running!: boolean; // why: a required input, set by every template
  /** The snapshot's `isSigned`. */
  @Input({ required: true }) signed!: boolean; // why: a required input, set by every template
  /** The snapshot's `requestLeftOpen`. */
  @Input({ required: true }) leftOpen!: string | null; // why: a required input, set by every template
  /** A watch-only wallet is asked through the export dialog, whose Cancel does end the request. */
  @Input({ required: true }) watchOnly!: boolean; // why: a required input, set by every template
  @Output() stopWaiting = new EventEmitter<void>();

  readonly waiting = toSignal(walletWaiting$, { initialValue: null });
}
