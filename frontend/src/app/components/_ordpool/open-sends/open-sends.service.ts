import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import { HistoryNodePorts, OpenSend, OpenSends, UtxoContentScanner } from 'ordpool-sdk';
import { bitcoinNetwork, fundingContentScan } from '../../../services/ordinals/sdk-tokens';
import { WalletHistoryService } from '../wallet-history/wallet-history.service';

/** What the form on the screen says itself: the sentence beside its button, and the first transaction of the pair in its box. */
export interface ToldByForm {
  sentence: string;
  boxed: string | null;
}

/**
 * The one list of what this loaded page sent, or may have sent, and somebody
 * still has to look after. The mint and the inscribe form share it, so it
 * outlives a change of the wallet, the view and the form.
 */
@Injectable({ providedIn: 'root' })
export class OpenSendsService {
  private readonly history = inject(WalletHistoryService);
  private readonly network = inject(bitcoinNetwork);
  /** What is on an amount is read with what reads the funding coins. */
  private readonly coinReader = { scan: inject(fundingContentScan), catUtxoContent: inject(UtxoContentScanner) };

  /** A loaded page has one network. The SDK takes a node of its own for every look at an entry. */
  readonly sends = new OpenSends(() => this.nodeForOneLook());

  readonly list = signal<readonly OpenSend[]>([]);

  /** Set by the form on the screen, null without one. */
  readonly toldByForm = signal<ToldByForm | null>(null);

  /** The transactions that have a card in the list of past ones on the screen, which says more and can send again. */
  readonly toldByCards = signal<readonly string[]>([]);

  /**
   * The entries to show: one place speaks about a transaction. A reveal that
   * could not be sent has its own notice with the way to send it again, and
   * what the form says itself is left out. A sentence stands for the newest
   * entry that has it, because the form speaks about its last click. A card
   * never hides that a transaction is out, and nothing hides an amount to get
   * back: its button is only here.
   */
  readonly shown = computed(() => {
    const told = this.toldByForm();
    const last = told?.sentence ? this.list().find((e) => e.sentence === told.sentence) : undefined;
    const elsewhere = new Set([told?.boxed, ...this.history.stranded().map((s) => s.commitTxId)]);
    const onCard = new Set(this.toldByCards());
    return this.list().filter((e) => e.amountBack !== null || e !== last && (e.txid === null || !(elsewhere.has(e.txid) || (e.state !== 'sent' && onCard.has(e.txid)))));
  });

  /** The first transaction of each inscribe whose amount this page offered, by entry. Once the amount is sent, `txid` names the way back. */
  private readonly firstOf = signal<Readonly<Record<string, string>>>({});

  /** The transactions, first one or way back, of the inscribes whose amount this list tells about. */
  readonly tellsAmountOf = computed((): ReadonlySet<string> => new Set(
    this.list().filter((e) => e.amountBack !== null).flatMap((e) => [e.txid, this.firstOf()[e.id]]).filter((txid) => !!txid)));

  /** The SDK's advice not to raise the fee of this first transaction, null when there is none to give. */
  feeWarningOf(commitTxid: string | null): string | null {
    return this.list().find((e) => e.txid !== null && e.txid === commitTxid)?.feeWarning ?? null;
  }

  constructor() {
    inject(DestroyRef).onDestroy(this.sends.subscribe((open) => {
      const isDecided = this.list().some((e) => e.state === 'unclear' && !open.some((o) => o.id === e.id && o.state === 'unclear'));
      const outdated = this.outdatedSeconds(open);
      const isReplaced = open.some((o) => String(o.replacedTxids) !== String(this.list().find((e) => e.id === o.id)?.replacedTxids ?? []));
      const isAmountNews = open.some((o) => o.amountBack !== (this.list().find((e) => e.id === o.id)?.amountBack ?? null));
      this.firstOf.update((before) => Object.fromEntries(open.flatMap((o) => {
        const first = o.amountBack === 'offered' ? o.txid : before[o.id];
        return first ? [[o.id, first]] : [];
      })));
      this.list.set(open);
      this.history.isPageNeeded.set(this.sends.isPageNeeded);
      outdated.forEach((txid) => this.history.pairIsOver(txid));
      this.tellHistory(open);
      // The past ones on the screen say the same as this list.
      if (isDecided || isReplaced || isAmountNews) { this.history.lookAgain(); }
    }));
  }

  /**
   * Takes over what earlier pages left open, once per loaded page: every page
   * offers an amount to get back, also without a wallet. Call it after the
   * history has started, whose round comes first.
   */
  start(): Promise<void> {
    return this.sends.adopt(this.history.stores, this.network, this.coinReader);
  }

  /**
   * The history's node, asked after the history: both look after a missing
   * reveal, and one page sends it once. A reveal the node has just refused to
   * the history is the history's to send again.
   *
   * Once a look sends, its questions wait for nothing: a round of the history
   * that finds the same reveal missing waits for that send, and the send ends
   * with a question when the node refuses. Both would wait forever.
   */
  private nodeForOneLook(): HistoryNodePorts {
    const { node } = this.history;
    let isSending = false;
    return {
      ...node,
      txStatus: async (txid) => {
        if (!isSending) { await this.history.idle(); }
        return node.txStatus(txid);
      },
      sendTransaction: async (raw) => {
        isSending = true;
        if (this.history.stranded().some((s) => s.revealHex === raw)) { throw new Error('the wallet history sends this reveal again'); }
        return node.sendTransaction(raw);
      },
    };
  }

  /** The person closed the entry with the only copy, knowing what that means. */
  giveUp(entry: OpenSend): void {
    this.sends.close(entry.id, { losesOnlyCopy: true });
    if (entry.second) { this.history.pairIsOver(entry.second.txid); }
  }

  /**
   * The second transactions the SDK has made again because their first one was
   * replaced: the entry stays and names the new pair. The old one spends an
   * output that is gone, so nobody has to send or keep it. Should the old first
   * one come back, the SDK makes a second one for it again.
   */
  private outdatedSeconds(open: readonly OpenSend[]): string[] {
    return this.list().flatMap(({ id, second }) => {
      const now = open.find((o) => o.id === id)?.second;
      return second && now && now.txid !== second.txid ? [second.txid] : [];
    });
  }

  /** The history guards the only copy of a reveal until it is out or worthless, and this list hears first when it is. */
  private tellHistory(open: readonly OpenSend[]): void {
    for (const { state, second } of open) {
      if (!second) { continue; }
      if (state !== 'unclear') {
        this.history.pairIsOver(second.txid);
      } else if (second.onlyCopy === null) {
        this.history.isStored(second.txid);
      } else if (!this.history.unsaved().some((r) => r.txid === second.txid)) {
        this.history.offerToCopy({ txid: second.txid, hex: second.onlyCopy });
      }
    }
  }
}
