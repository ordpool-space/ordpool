import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import {
  DISCARD_EXPORT_CONFIRMATION, entryBelongsTo, formatDateTime, HISTORY_ACTION_LABELS, HistoryAction, HistoryFinding, historyEntryTxid,
  historySentence, lookupCatNumber, parseCatId, shortenIdentifier, WalletHistoryEntry, WalletInfo,
} from 'ordpool-sdk';
import { firstValueFrom } from 'rxjs';
import { ElectrsApiService } from '../../../services/electrs-api.service';
import { OrdApiService } from '../../../services/ordinals/ord-api.service';
import { cat21Config } from '../../../services/ordinals/sdk-tokens';
import { ArtifactPicture, catPicture, inscriptionPicture, parsedTransaction, sleepingCat } from './artifact-picture';
import { WalletHistoryService } from './wallet-history.service';

/** How many tiles are shown at first and added by "Show more": each confirmed one is looked up. */
export const TILES_PER_PAGE = 9;

/** What only the chain knows about a confirmed entry. */
interface ConfirmedDetails { height: number | null; number: number | null }

interface ShownEntry {
  txid: string;
  entry: WalletHistoryEntry;
  finding: HistoryFinding;
  state: string;
  sentence: string;
  action: HistoryAction | null;
  /** The entry waits for the person, not for a block. */
  act: boolean;
  title: string;
  link: string | null;
  when: { text: string; title: string } | null;
  height: number | null;
  picture: ArtifactPicture;
  ids: { label: string; txid: string; short: string }[];
}

const STATES: Record<HistoryFinding, string> = {
  'waiting': 'Waiting for a block',
  'confirmed': 'Confirmed',
  'commit-only': 'Half sent',
  'missing': 'Not found',
  'replaced-unconfirmed': 'Another one competes',
  'replaced-confirmed': 'Cannot be confirmed',
  'not-sent': 'Not sent',
  'exported': 'Exported',
  'exported-obsolete': 'Cannot be sent',
  'unavailable': 'Not checked',
};

/** What a stored status stands for until the node was asked. */
const FINDING_OF_STATUS: Record<WalletHistoryEntry['status'], HistoryFinding> = {
  'exported': 'exported', 'pending': 'waiting', 'commit-only': 'commit-only', 'commit-missing': 'missing',
  'missing': 'missing', 'not-sent': 'not-sent', 'confirmed': 'confirmed',
};

/** Shown whoever is connected: its owner may have to do something, and only this browser can. */
const NEEDS_HELP: readonly HistoryFinding[] = ['missing', 'commit-only', 'exported', 'replaced-confirmed'];
const TILES: readonly HistoryFinding[] = ['waiting', 'confirmed'];

/**
 * "Your past mints" and "Your past inscriptions": what this browser keeps for
 * the connected wallet. What needs the person comes first, one card each, the
 * rest is a grid. Sentences and buttons are the SDK's.
 */
@Component({
  selector: 'app-wallet-history-list',
  templateUrl: './wallet-history-list.component.html',
  styleUrls: ['./wallet-history-list.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class WalletHistoryListComponent {
  readonly kind = input.required<WalletHistoryEntry['kind']>();
  readonly wallet = input<WalletInfo | null>(null);

  private readonly history = inject(WalletHistoryService);
  private readonly electrs = inject(ElectrsApiService);
  private readonly ord = inject(OrdApiService);
  private readonly config = inject(cat21Config);

  readonly labels = HISTORY_ACTION_LABELS;
  readonly discardConfirmation = DISCARD_EXPORT_CONFIRMATION;
  private readonly now = signal(new Date());
  private readonly limit = signal(TILES_PER_PAGE);
  private readonly pictures = signal<Readonly<Record<string, ArtifactPicture>>>({});
  private readonly details = signal<Readonly<Record<string, ConfirmedDetails>>>({});
  private readonly asked = new Set<string>();

  /** The entry whose "Discard" was clicked and waits for the confirmation. */
  readonly discarding = signal<string | null>(null);
  readonly busy = signal<string | null>(null);
  readonly failure = signal<{ txid: string; text: string } | null>(null);
  readonly copied = signal<string | null>(null);
  private readonly keepButton = viewChild<ElementRef<HTMLButtonElement>>('keep');

  private readonly shown = computed(() => {
    const wallet = this.wallet();
    return [...this.history.gone(), ...this.history.entries()].filter((e) => e.kind === this.kind()).map((e) => this.view(e))
      .filter((v) => v.act || v.finding === 'exported-obsolete' || (wallet !== null && entryBelongsTo(v.entry, wallet)));
  });
  readonly cards = computed(() => this.shown().filter((v) => !TILES.includes(v.finding)));
  private readonly allTiles = computed(() => this.shown().filter((v) => TILES.includes(v.finding)));
  readonly tiles = computed(() => this.allTiles().slice(0, this.limit()));
  readonly hiddenTiles = computed(() => this.allTiles().length - this.tiles().length);

  constructor() {
    // "today" is only true until midnight, also on a page that stays open.
    const clock = setInterval(() => this.now.set(new Date()), 60_000);
    inject(DestroyRef).onDestroy(() => clearInterval(clock));
    effect(() => { for (const v of [...this.cards(), ...this.tiles()]) { this.lookUp(v); } });
    effect(() => this.keepButton()?.nativeElement.focus());
    this.history.reload().catch((err: unknown) => console.error('[wallet history] the browser storage cannot be read:', err));
  }

  showMore(): void { this.limit.update((n) => n + TILES_PER_PAGE); }

  act(v: ShownEntry): void {
    if (v.action === 'discard') { this.discarding.set(v.txid); return; }
    this.run(v.txid, v.action === 'resend' ? this.history.resend(v.txid).then((f) => f?.userMessage ?? null) : this.history.remove(v.txid).then(() => null));
  }

  discard(txid: string): void {
    this.discarding.set(null);
    this.run(txid, this.history.remove(txid).then(() => null));
  }

  copy(txid: string): void {
    const failed = (): void => this.failure.set({ txid, text: 'Copying did not work. Open the transaction id and copy it yourself.' });
    try {
      navigator.clipboard.writeText(txid).then(() => this.copied.set(txid), failed);
    } catch {
      // A browser without a clipboard (a page that is not secure) throws before there is a promise.
      failed();
    }
  }

  private run(txid: string, work: Promise<string | null>): void {
    this.busy.set(txid);
    this.failure.set(null);
    work.then(
      (text) => { this.busy.set(null); if (text) { this.failure.set({ txid, text }); } },
      (err: unknown) => { this.busy.set(null); this.failure.set({ txid, text: err instanceof Error ? err.message : String(err) }); },
    );
  }

  private view(entry: WalletHistoryEntry): ShownEntry {
    const txid = historyEntryTxid(entry);
    const known = this.history.findings()[txid];
    const finding = entry.status === 'confirmed' ? 'confirmed' : known ?? FINDING_OF_STATUS[entry.status];
    const { sentence, action } = historySentence(entry, entry.status === 'confirmed' ? 'confirmed' : known);
    const chain = this.details()[txid];
    const number = chain?.number ?? null;
    const cat = entry.kind === 'cat-mint';
    const id = (label: string, value: string): ShownEntry['ids'][number] => ({ label, txid: value, short: shortenIdentifier(value) });
    const at = formatDateTime(new Date(entry.createdAt), this.now());
    return {
      txid, entry, finding, sentence, action,
      state: STATES[finding],
      act: NEEDS_HELP.includes(finding),
      title: number !== null ? `${cat ? 'Cat' : 'Inscription'} #${number}` : cat ? 'Your cat' : this.history.fileNames()[txid] ?? 'Your inscription',
      link: cat && number !== null ? `https://cat21.space/cat/${number}` : null,
      when: finding === 'confirmed' ? null : { text: `${entry.status === 'exported' ? 'exported' : finding === 'not-sent' ? 'signed' : 'sent'} ${at.text}`, title: at.title },
      height: chain?.height ?? null,
      picture: this.pictures()[this.pictureKey(entry)] ?? null,
      ids: entry.kind === 'cat-mint' ? [id('', txid)]
        : TILES.includes(finding) ? [id('', entry.reveal.txid)] : [id('Commit', entry.commit.txid), id('Reveal', entry.reveal.txid)],
    };
  }

  /** The picture of a cat changes with its block; that of an inscription never does. */
  private pictureKey(entry: WalletHistoryEntry): string {
    return `${historyEntryTxid(entry)}${entry.kind === 'cat-mint' && entry.status === 'confirmed' ? ':confirmed' : ''}`;
  }

  /** Everything a card or tile shows beyond its entry, once per entry and state. */
  private lookUp({ entry, txid }: ShownEntry): void {
    const job = `${txid}:${entry.status === 'confirmed'}`;
    if (this.asked.has(job)) { return; }
    this.asked.add(job);
    const key = this.pictureKey(entry);
    const draw = (picture: ArtifactPicture): void => this.pictures.update((all) => ({ ...all, [key]: picture }));
    if (entry.status !== 'confirmed') {
      if (entry.kind === 'cat-mint') { draw(sleepingCat()); return; }
      if (entry.reveal.hex) { this.note(inscriptionPicture(parsedTransaction(entry.reveal.txid, entry.reveal.hex)).then(draw), job); }
      return;
    }
    this.note(this.confirmed(entry, draw).then((found) => this.details.update((all) => ({ ...all, [txid]: found }))), job);
  }

  private async confirmed(entry: WalletHistoryEntry, draw: (picture: ArtifactPicture) => void): Promise<ConfirmedDetails> {
    const cat = entry.kind === 'cat-mint';
    const tx = await firstValueFrom(this.electrs.getTransaction$(cat ? entry.tx.txid : entry.reveal.txid));
    draw(cat ? catPicture(tx) : await inscriptionPicture(tx));
    const number = cat
      ? await lookupCatNumber(this.config.cat21OrdApiUrl, parseCatId(entry.tx.txid))
      : await firstValueFrom(this.ord.getInscriptionNumber(entry.inscriptionIds[0]));
    return { height: tx.status.block_height ?? null, number };
  }

  /** A lookup that failed is asked again with the next change of the list. */
  private note(work: Promise<void>, job: string): void {
    work.catch((err: unknown) => { this.asked.delete(job); console.error('[wallet history] an entry could not be looked up:', err); });
  }
}
