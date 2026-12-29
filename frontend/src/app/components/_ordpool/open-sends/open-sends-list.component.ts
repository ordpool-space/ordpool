import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { amountBackTransactionLine, LEDGER_LABELS, ONLY_COPY_QUESTION, OpenSend, shortenIdentifier } from 'ordpool-sdk';
import { CopyText } from '../copy-text';
import { WalletHistoryService } from '../wallet-history/wallet-history.service';
import { OpenSendsService } from './open-sends.service';

/** On every page: what is, or may be, on its way. An entry goes when the person closes it. The sentences are the SDK's. */
@Component({
  selector: 'app-open-sends-list',
  templateUrl: './open-sends-list.component.html',
  styleUrls: ['./open-sends-list.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class OpenSendsListComponent {
  readonly open = inject(OpenSendsService);
  readonly history = inject(WalletHistoryService);
  readonly clip = new CopyText();
  readonly question = ONLY_COPY_QUESTION;
  readonly paidFrom = LEDGER_LABELS.paidFrom;
  readonly short = (id: string): string => shortenIdentifier(id);
  readonly transaction = amountBackTransactionLine;

  /** The entry whose only copy would be lost by closing it; the person is asked first. */
  readonly asking = signal<string | null>(null);

  trackEntry(_: number, entry: OpenSend): string { return entry.id; }

  close(entry: OpenSend): void {
    this.asking.set(this.open.sends.close(entry.id) ? null : entry.id);
  }

  closeAnyway(entry: OpenSend): void {
    this.open.giveUp(entry);
    this.asking.set(null);
  }

  /** The copy has no key of the amount, so the browser asks before it closes the page as long as the SDK needs it (`isPageNeeded`). */
  copySecond(second: { txid: string }, hex: string): void {
    this.clip.copy(hex, () => this.history.noteCopied(second.txid));
  }
}
