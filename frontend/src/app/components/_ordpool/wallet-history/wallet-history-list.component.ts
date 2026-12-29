import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  cat21OrdFetchReader, DISCARD_EXPORT_CONFIRMATION, entryBelongsTo, formatDateTime, HISTORY_ACTION_LABELS, HistoryAction, HistoryFinding, historyEntryTxid,
  historySentence, lookupCatNumber, parseCatId, shortenIdentifier, WalletHistoryEntry, WalletInfo,
} from 'ordpool-sdk';
import { CopyText } from '../copy-text';
import { catchError, defer, EMPTY, from, map, mergeMap, Observable, of, shareReplay, Subject, switchMap, tap } from 'rxjs';
import { ElectrsApiService } from '../../../services/electrs-api.service';
import { OrdApiService } from '../../../services/ordinals/ord-api.service';
import { cat21Config } from '../../../services/ordinals/sdk-tokens';
import { ArtifactPicture, catPicture, inscriptionPicture, parsedTransaction, sleepingCat } from './artifact-picture';
import { OpenSendsService } from '../open-sends/open-sends.service';
import { WalletHistoryService } from './wallet-history.service';

/** Rows of confirmed entries shown until the person asks for all. */
const CONFIRMED_ROWS = 2;
/** The grid of the stylesheet: two columns on a phone, three elsewhere. */
const columnsNow = (): number => (window.innerWidth < 576 ? 2 : 3);
/** How often an open page updates its dates and repeats the lookups that failed. */
export const CLOCK_EVERY_MS = 60_000;
/** Entries looked up at the same time. The others wait their turn. */
export const LOOKUPS_AT_ONCE = 3;

interface Look {
  word: string;
  shape: 'card' | 'tile';
  /** The entry waits for the person, not for a block. */
  act: boolean;
  /** The network has the first transaction, so the explorer can show it. */
  out: boolean;
}

const LOOKS: Record<Exclude<HistoryFinding, 'not-sent'>, Look> = {
  'waiting': { word: 'Waiting for a block', shape: 'tile', act: false, out: true },
  'confirmed': { word: 'Confirmed', shape: 'tile', act: false, out: true },
  'commit-only': { word: 'Waiting for a block', shape: 'card', act: false, out: true },
  'missing': { word: 'Not found', shape: 'card', act: true, out: false },
  'replaced-unconfirmed': { word: 'Coin used twice', shape: 'card', act: false, out: false },
  'replaced-confirmed': { word: 'Cannot be confirmed', shape: 'card', act: true, out: false },
  'exported': { word: 'Exported', shape: 'card', act: true, out: false },
  'exported-obsolete': { word: 'Cannot be confirmed', shape: 'card', act: false, out: false },
  'unavailable': { word: 'Not checked', shape: 'card', act: false, out: false },
};

/** What a stored status stands for until the node was asked. */
const FINDING_OF_STATUS: Record<WalletHistoryEntry['status'], HistoryFinding> = {
  'exported': 'exported', 'pending': 'waiting', 'commit-only': 'commit-only', 'commit-missing': 'missing',
  'missing': 'missing', 'not-sent': 'not-sent', 'confirmed': 'confirmed',
};

/** Nothing changes these any more, so the list does not ask because of them. */
const FINAL: readonly HistoryFinding[] = ['confirmed', 'replaced-confirmed', 'exported-obsolete'];

/** What only the chain knows about a confirmed entry. */
interface ConfirmedDetails { height: number | null; number: number | null }

interface ShownId {
  label: string;
  txid: string;
  short: string;
  /** An id the network does not have is text, never a link that leads nowhere. */
  linked: boolean;
}

interface ShownEntry extends Look {
  txid: string;
  entry: WalletHistoryEntry;
  finding: HistoryFinding;
  sentence: string;
  action: HistoryAction | null;
  title: string;
  link: string | null;
  when: { text: string; title: string } | null;
  height: number | null;
  picture: ArtifactPicture;
  alt: string;
  ids: ShownId[];
}

/**
 * "Your past mints" and "Your past inscriptions": what this browser keeps for
 * the connected wallet. What has something to read or to do comes first, one
 * card each, the rest is a grid. Sentences and buttons are the SDK's. A mint
 * the network refused is not listed: nothing went out, and the form says so.
 */
@Component({
  selector: 'app-wallet-history-list',
  templateUrl: './wallet-history-list.component.html',
  styleUrls: ['./wallet-history-list.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
  host: { '(window:resize)': 'onResize()' },
})
export class WalletHistoryListComponent {
  readonly kind = input.required<WalletHistoryEntry['kind']>();
  readonly wallet = input<WalletInfo | null>(null);
  /** The commit of the inscribe whose box, with its button, stands on the same page. */
  readonly boxed = input<string | null>(null);

  private readonly history = inject(WalletHistoryService);
  protected readonly openSends = inject(OpenSendsService);
  private readonly electrs = inject(ElectrsApiService);
  private readonly ord = inject(OrdApiService);
  private readonly config = inject(cat21Config);

  readonly labels = HISTORY_ACTION_LABELS;
  readonly discardConfirmation = DISCARD_EXPORT_CONFIRMATION;
  private readonly now = signal(new Date());
  private readonly columns = signal(columnsNow());
  private readonly showAll = signal(false);
  private readonly pictures = signal<Readonly<Record<string, ArtifactPicture>>>({});
  private readonly details = signal<Readonly<Record<string, ConfirmedDetails>>>({});
  private readonly sleeping = sleepingCat();
  private readonly asked = new Set<string>();
  /** The lookups that failed or came before an index had the block. They are repeated with the clock, never at once. */
  private readonly later = new Set<string>();
  /** How far the index that numbers these entries has read, asked once for all of them and again with the clock. Null when it did not say. */
  private indexed: Observable<number | null> | null = null;
  private readonly lookups = new Subject<WalletHistoryEntry>();

  /** The entry whose "Discard" was clicked and waits for the confirmation. */
  readonly discarding = signal<string | null>(null);
  readonly busy = signal<string | null>(null);
  readonly failure = signal<{ txid: string; text: string } | null>(null);
  /** The transaction ids the person copies. */
  readonly clip = new CopyText();
  private readonly keepButton = viewChild<ElementRef<HTMLButtonElement>>('keep');

  private readonly shown = computed(() => [...this.history.gone(), ...this.history.entries()]
    .filter((e) => e.kind === this.kind() && !this.isSpokenFor(e) && this.mayBeSeen(e)).flatMap((e) => this.view(e) ?? []));
  readonly cards = computed(() => this.shown().filter((v) => v.shape === 'card'));
  private readonly waiting = computed(() => this.shown().filter((v) => v.finding === 'waiting'));
  private readonly confirmed = computed(() => this.shown().filter((v) => v.finding === 'confirmed'));
  readonly tiles = computed(() => [
    ...this.waiting(), ...(this.showAll() ? this.confirmed() : this.confirmed().slice(0, CONFIRMED_ROWS * this.columns())),
  ]);
  readonly more = computed(() => this.waiting().length + this.confirmed().length > this.tiles().length);
  readonly total = computed(() => this.shown().length);
  readonly catAsleep = computed(() => this.kind() === 'cat-mint' && this.waiting().length > 0);

  constructor() {
    // "today" is only true until midnight, also on a page that stays open.
    const clock = setInterval(() => {
      if (!document.hidden) {
        this.later.forEach((job) => this.asked.delete(job));
        this.later.clear();
        this.indexed = null;
      }
      this.now.set(new Date());
    }, CLOCK_EVERY_MS);
    inject(DestroyRef).onDestroy(() => { clearInterval(clock); this.history.follow(this, false); this.openSends.toldByCards.set([]); });
    effect(() => this.openSends.toldByCards.set(this.cards().map((v) => v.txid)));
    effect(() => this.history.follow(this, this.shown().some((v) => !FINAL.includes(v.finding))));
    this.lookups.pipe(mergeMap((e) => this.lookUp(e), LOOKUPS_AT_ONCE), takeUntilDestroyed()).subscribe();
    effect(() => { for (const { entry } of [...this.cards(), ...this.tiles()]) { this.askOnce(entry); } });
    effect(() => this.keepButton()?.nativeElement.focus());
    this.history.reload().catch((err: unknown) => console.error('[wallet history] the browser storage cannot be read:', err));
  }

  onResize(): void { this.columns.set(columnsNow()); }
  showEverything(): void { this.showAll.set(true); }

  act(v: ShownEntry): void {
    if (v.action === 'discard') { this.discarding.set(v.txid); return; }
    this.run(v.txid, v.action === 'resend' ? this.history.resend(v.txid).then((f) => f?.userMessage ?? null) : this.history.remove(v.txid).then(() => null));
  }

  discard(txid: string): void {
    this.discarding.set(null);
    this.run(txid, this.history.remove(txid).then(() => null));
  }

  private run(txid: string, work: Promise<string | null>): void {
    this.busy.set(txid);
    this.failure.set(null);
    work.then(
      (text) => { this.busy.set(null); if (text) { this.failure.set({ txid, text }); } },
      (err: unknown) => {
        console.error(`[wallet history] the entry ${txid} could not be changed:`, err);
        this.busy.set(null);
        this.failure.set({ txid, text: 'This did not work just now. Try again in a moment.' });
      },
    );
  }

  private findingOf(entry: WalletHistoryEntry): HistoryFinding {
    return entry.status === 'confirmed' ? 'confirmed' : this.history.findings()[historyEntryTxid(entry)] ?? FINDING_OF_STATUS[entry.status];
  }

  /**
   * The box says more about it than "Not checked", as long as no lookup has an
   * answer. An amount to get back has its button in the list of open sends.
   */
  private isSpokenFor(entry: WalletHistoryEntry): boolean {
    if (entry.kind === 'inscribe' && (entry.amountWaits || entry.amountBack)) {
      const told = this.openSends.tellsAmountOf();
      if (told.has(entry.commit.txid) || (entry.amountBack && told.has(entry.amountBack.txid))) { return true; }
    }
    return historyEntryTxid(entry) === this.boxed() && this.findingOf(entry) === 'unavailable';
  }

  /**
   * The connected wallet's entries, and whoever is connected those that have
   * something to read or to do: only this browser holds their transactions. A
   * node that does not answer changes nothing about that, so then the stored
   * status decides. An inscribe is seen then: its second transaction may be
   * missing on the network, and the stored status does not say so.
   */
  private mayBeSeen(entry: WalletHistoryEntry): boolean {
    const wallet = this.wallet();
    if (entry.payer === null || (wallet !== null && entryBelongsTo(entry, wallet))) { return true; }
    const found = this.findingOf(entry);
    if (found === 'unavailable' && entry.kind === 'inscribe' && entry.reveal.hex !== null) { return true; }
    const finding = found === 'unavailable' ? FINDING_OF_STATUS[entry.status] : found;
    return finding !== 'not-sent' && LOOKS[finding].shape === 'card';
  }

  private view(entry: WalletHistoryEntry): ShownEntry | null {
    const finding = this.findingOf(entry);
    if (finding === 'not-sent') { return null; }
    const look = LOOKS[finding];
    const txid = historyEntryTxid(entry);
    const { sentence, action } = historySentence(entry, entry.status === 'confirmed' ? 'confirmed' : this.history.findings()[txid]);
    const chain = this.details()[txid];
    const number = chain?.number ?? null;
    const cat = entry.kind === 'cat-mint';
    const asleep = cat && (finding === 'waiting' || finding === 'unavailable');
    const id = (label: string, value: string, linked: boolean): ShownId => ({ label, txid: value, short: shortenIdentifier(value), linked });
    const at = formatDateTime(new Date(entry.createdAt), this.now());
    const title = number !== null ? `${cat ? 'Cat' : 'Inscription'} #${number}` : cat ? 'Your cat' : this.history.fileNames()[txid] ?? 'Your inscription';
    return {
      ...look, txid, entry, finding, sentence, action, title,
      link: cat && number !== null ? `https://cat21.space/cat/${number}` : null,
      when: finding === 'confirmed' ? null : { text: `${entry.status === 'exported' ? 'exported' : 'sent'} ${at.text}`, title: at.title },
      height: chain?.height ?? null,
      picture: asleep ? this.sleeping : this.pictures()[txid] ?? null,
      alt: asleep ? 'Sleeping cat, the mint is not confirmed yet' : title,
      ids: entry.kind === 'cat-mint' ? [id('', txid, look.out)]
        : look.shape === 'tile' ? [id('', entry.reveal.txid, true)]
          : [id('Commit', entry.commit.txid, look.out), id('Reveal', entry.reveal.txid, false)],
    };
  }

  /** Once per entry and state: an inscription is drawn from the kept transaction, a confirmed entry is looked up. */
  private askOnce(entry: WalletHistoryEntry): void {
    const confirmed = entry.status === 'confirmed';
    if (!confirmed && (entry.kind === 'cat-mint' || entry.reveal.hex === null)) { return; }
    const job = this.jobOf(entry);
    if (this.asked.has(job)) { return; }
    this.asked.add(job);
    this.lookups.next(entry);
  }

  private jobOf(entry: WalletHistoryEntry): string {
    return `${historyEntryTxid(entry)}:${entry.status === 'confirmed'}`;
  }

  private lookUp(entry: WalletHistoryEntry): Observable<unknown> {
    const txid = historyEntryTxid(entry);
    const draw = (picture: ArtifactPicture): void => this.pictures.update((all) => ({ ...all, [txid]: picture }));
    return defer(() => {
      if (entry.status === 'confirmed') { return this.lookUpConfirmed(entry, draw); }
      return entry.kind === 'inscribe' && entry.reveal.hex !== null
        ? from(inscriptionPicture(parsedTransaction(entry.reveal.txid, entry.reveal.hex))).pipe(tap(draw)) : EMPTY;
    }).pipe(catchError((err: unknown) => {
      this.later.add(this.jobOf(entry));
      console.error('[wallet history] an entry could not be looked up:', err);
      return EMPTY;
    }));
  }

  /** Picture and height first: they need no index of inscriptions or cats. */
  private lookUpConfirmed(entry: WalletHistoryEntry, draw: (picture: ArtifactPicture) => void): Observable<unknown> {
    const cat = entry.kind === 'cat-mint';
    const note = (found: ConfirmedDetails): void => this.details.update((all) => ({ ...all, [historyEntryTxid(entry)]: found }));
    return this.electrs.getTransaction$(cat ? entry.tx.txid : entry.reveal.txid).pipe(switchMap((tx) => {
      const height = tx.status.block_height ?? null;
      return (cat ? of(catPicture(tx)) : from(inscriptionPicture(tx))).pipe(
        tap((picture) => { draw(picture); note({ height, number: null }); }),
        switchMap(() => this.numberOf(entry, height)),
        tap((number) => note({ height, number })),
      );
    }));
  }

  /**
   * The number the index gave the entry. An index reads a new block a moment
   * after electrs and answers 404 until then, so its height is asked first.
   */
  private numberOf(entry: WalletHistoryEntry, height: number | null): Observable<number | null> {
    this.indexed ??= this.indexedHeight().pipe(catchError((err: unknown) => {
      console.error('[wallet history] the height of the index could not be read:', err);
      return of(null);
    }), shareReplay(1));
    return this.indexed.pipe(switchMap((at) => {
      if (height === null || at === null || at < height) {
        this.later.add(this.jobOf(entry));
        return of(null);
      }
      return entry.kind === 'cat-mint'
        ? from(lookupCatNumber(this.config.cat21OrdApiUrl, parseCatId(entry.tx.txid))) : this.ord.getInscriptionNumber(entry.inscriptionIds[0]);
    }));
  }

  private indexedHeight(): Observable<number> {
    if (this.kind() !== 'cat-mint') { return this.ord.getIndexedHeight(); }
    return from(cat21OrdFetchReader(this.config.cat21OrdApiUrl).getJson('/blockheight')).pipe(map((at) => {
      if (typeof at !== 'number') { throw new Error('cat21-ord answered /blockheight without a number'); }
      return at;
    }));
  }
}
