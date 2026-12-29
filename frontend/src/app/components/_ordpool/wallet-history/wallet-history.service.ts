import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import {
  browserInscribeHistory, Cat21Service, esploraHistoryNode, esploraInscribeTransport, HistoryFinding, historyEntryTxid, HistoryNodePorts, isSettledEntry,
  InscribeBroadcastTransport, InscribeInputError, loadWalletHistory, refreshWalletHistory, removeFromWalletHistory, resendFromWalletHistory,
  TxFailureFieldsSet, WalletHistoryEntry, WalletHistoryRefresh, WalletHistoryStores,
} from 'ordpool-sdk';
import { bitcoinNetwork } from '../../../services/ordinals/sdk-tokens';
import { FileNames, shownFileName } from './file-names';

/**
 * Waits between the lookups after a page load. A page reloaded while its pair
 * was being sent asks before the node has the commit, so one lookup is too early.
 */
export const RECHECK_AFTER_MS = [10_000, 30_000, 60_000];

/** How often an open page asks for a pair whose first transaction can still arrive, or has arrived alone. */
export const WATCH_EVERY_MS = 60_000;

/**
 * How often an open page looks again at an entry that is in a block but not yet
 * six deep. These are not urgent: the look only notices a dropped block (so the
 * kept reveal goes out again) and frees browser space once the block settles.
 */
export const CONFIRMED_WATCH_EVERY_MS = 5 * 60_000;

/** How long a node may take before an entry it never answered for is shown as not checked. */
export const NOT_CHECKED_AFTER_MS = 2_000;

/** A signed reveal the network does not have although its commit may be out. */
export interface RevealToSend {
  commitTxId: string;
  revealTxId: string;
  revealHex: string;
}

type SignedReveal = NonNullable<InscribeInputError['signedPair']>['reveal'];

/**
 * After one of these nothing is left to look up during this visit. `confirmed`
 * is NOT among them: a confirmed entry still holds its signed transactions
 * until its block is six deep, so it is settled only when `isSettledEntry`.
 */
const SETTLED: readonly HistoryFinding[] = ['waiting', 'not-sent', 'replaced-confirmed', 'exported-obsolete'];

/** Handed to a wallet that can send the commit by itself, or the commit is out alone: only this browser holds the reveal. */
const needsWatching = ({ status }: WalletHistoryEntry): boolean => status === 'exported' || status === 'commit-only';

/**
 * What this browser keeps of every inscribe and mint: the signed transactions
 * until they are in a block, then the ids. The SDK stores a signed pair before
 * it sends it, because the commit pays for a reveal that only these bytes can
 * complete, and a page that opens later sends a missing reveal itself.
 */
@Injectable({ providedIn: 'root' })
export class WalletHistoryService {
  private readonly network = inject(bitcoinNetwork);
  private readonly endpoints = [`${inject(Cat21Service).mempoolApiUrl}/api`];
  private started = false;
  /** When `watch` last looked at confirmed-but-not-settled entries, so it does so at most once every `CONFIRMED_WATCH_EVERY_MS`. */
  private lastConfirmedSweep = 0;

  /** The round of `sendMissing` that is on its way. Whoever asks meanwhile gets its answer. */
  private round: Promise<boolean> | null = null;
  /** The end of the last round or resend: the next one starts after it, so one page never sends the same thing twice at once. */
  private turn: Promise<unknown> = Promise.resolve();
  /** The lists on the screen that show an entry which can still change. */
  private readonly followers = new Set<object>();

  /** The files of the inscribe that is being signed, as the list names them. */
  private inscribing: string | null = null;
  private readonly names = new FileNames(() => localStorage, `ordpool-file-names-${this.network}`);

  /** `earlier` holds records of inscribes only. An open one is read and sent from there, a confirmed one moves over. */
  readonly stores: WalletHistoryStores = {
    storage: this.names.naming(browserInscribeHistory(() => localStorage, `ordpool-wallet-history-${this.network}`), () => this.inscribing),
    earlier: browserInscribeHistory(() => localStorage, `ordpool-signed-reveals-${this.network}`),
  };

  readonly node: HistoryNodePorts = esploraHistoryNode(this.endpoints);

  /** The transport every inscribe sends through; it stores the pair in `stores` first. */
  readonly transport: InscribeBroadcastTransport = esploraInscribeTransport(this.endpoints, { history: this.stores });

  /** Reveals that could not be sent although their commit may be out. */
  readonly stranded = signal<readonly RevealToSend[]>([]);

  /** Signed reveals the browser refused to store although their commit may be out. This page holds the only copy. */
  readonly unsaved = signal<readonly SignedReveal[]>([]);

  /** The unsaved reveals that were copied to the clipboard, by txid. */
  readonly copied = signal<ReadonlySet<string>>(new Set());

  /** Unsaved and not copied either: they are gone when the page closes. */
  readonly onlyHere = computed(() => this.unsaved().filter((r) => !this.copied().has(r.txid)));

  /**
   * Whether an inscribe or a mint of this page still needs it: the signed
   * second transaction, or the key of the amount set aside for it, is nowhere
   * else. A copied transaction does not end that, the key is not in the copy.
   * `OpenSendsService` sets it.
   */
  readonly isPageNeeded = signal(false);

  /** The reveals this browser holds, by txid: closing the page does not lose them. */
  readonly held = signal<ReadonlySet<string>>(new Set());

  /** Every inscribe and mint this browser keeps, newest first. */
  readonly entries = signal<readonly WalletHistoryEntry[]>([]);

  /** Exported entries the last lookups dropped because they can never be sent. The list says so for the rest of the visit. */
  readonly gone = signal<readonly WalletHistoryEntry[]>([]);

  /** What the node last said about an entry, by `historyEntryTxid`. */
  readonly findings = signal<Readonly<Record<string, HistoryFinding>>>({});

  /** The file name of an inscribe, by the txid of its commit. */
  readonly fileNames = signal<Readonly<Record<string, string>>>({});

  constructor() {
    // The browser asks before it closes or reloads a page that holds what is nowhere else.
    const ask = (event: BeforeUnloadEvent): void => {
      if (this.isPageNeeded() || this.onlyHere().length || this.stranded().some((s) => !this.held().has(s.revealTxId))) {
        event.preventDefault();
        // Older Chromium asks only when this is set.
        event.returnValue = true;
      }
    };
    // A list rests while its tab is hidden and is brought up to date when the person comes back.
    const back = (): void => {
      if (!document.hidden && this.followers.size) {
        this.sendMissing().catch((err: unknown) => console.error('[wallet history] an open entry could not be checked:', err));
      }
    };
    window.addEventListener('beforeunload', ask);
    document.addEventListener('visibilitychange', back);
    inject(DestroyRef).onDestroy(() => {
      window.removeEventListener('beforeunload', ask);
      document.removeEventListener('visibilitychange', back);
    });
  }

  /**
   * Look after unfinished entries once per page load, again after a while as
   * long as one is unsettled, and from then on for the entries that need this
   * page to stay with them (`needsWatching`), also those that are added later.
   */
  async start(): Promise<void> {
    if (this.started) { return; }
    this.started = true;
    setInterval(() => {
      this.watch().catch((err: unknown) => console.error('[wallet history] an open entry could not be checked:', err));
    }, WATCH_EVERY_MS);
    for (const wait of [0, ...RECHECK_AFTER_MS]) {
      if (wait) { await new Promise((r) => setTimeout(r, wait)); }
      if (await this.sendMissing()) { return; }
    }
  }

  /**
   * A list rests in a hidden tab, an entry that `needsWatching` does not: the
   * person sends its first transaction from another window, and without the
   * second one the inscription is lost.
   */
  private async watch(): Promise<void> {
    const listed = this.followers.size > 0 && !document.hidden;
    const { entries } = await loadWalletHistory(this.stores);
    if (listed || entries.some(needsWatching)) { await this.sendMissing(); return; }
    // A confirmed entry still holds its signed transactions until its block is
    // six deep. Keep looking so a dropped block is noticed (the kept reveal goes
    // out again) and a full browser frees space once the block settles. These
    // are not urgent, so at most one round every CONFIRMED_WATCH_EVERY_MS.
    const confirmedPending = entries.some((e) => e.status === 'confirmed' && !isSettledEntry(e));
    if (confirmedPending && Date.now() - this.lastConfirmedSweep >= CONFIRMED_WATCH_EVERY_MS) {
      this.lastConfirmedSweep = Date.now();
      await this.sendMissing();
    }
  }

  /** A list says whether it shows an entry that can still change. As long as one does, `watch` asks for it. */
  follow(list: object, open: boolean): void {
    if (open) { this.followers.add(list); } else { this.followers.delete(list); }
  }

  /** `work` once everything before it is done. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = this.turn.then(work);
    this.turn = mine.then(() => undefined, () => undefined);
    return mine;
  }

  /** Resolves when no lookup and no resend of this page is on its way. */
  idle(): Promise<unknown> {
    return this.turn;
  }

  /**
   * Look up every entry that is not in a block and send the reveals the network
   * is missing. Those it could not send land in `stranded`. Answers whether
   * every entry is settled. One round at a time.
   */
  sendMissing(): Promise<boolean> {
    if (this.round) { return this.round; }
    const over = (): void => { this.round = null; };
    const round = this.inTurn(() => this.checkAll());
    this.round = round;
    round.then(over, over);
    return round;
  }

  private async checkAll(): Promise<boolean> {
    const before = await this.load();
    if (before.every(isSettledEntry)) { return true; }
    const slow = setTimeout(() => this.notChecked(before), NOT_CHECKED_AFTER_MS);
    const refreshed = await refreshWalletHistory(this.stores, this.node).finally(() => clearTimeout(slow));
    const { entries, checked, saveError } = refreshed;
    // The signed transactions are stored already; what the lookup found holds either way.
    if (saveError !== null) { console.error('[wallet history] the status of an entry could not be stored:', saveError); }
    this.show(refreshed);
    this.stranded.update((list) => [
      // A reveal nothing new is known about stays in the list.
      ...list.filter((s) => { const f = checked[s.commitTxId]?.finding; return f === undefined || f === 'unavailable'; }),
      ...entries.flatMap((e) => (e.kind === 'inscribe' && e.reveal.hex !== null && checked[e.commit.txid]?.finding === 'commit-only'
        ? [{ commitTxId: e.commit.txid, revealTxId: e.reveal.txid, revealHex: e.reveal.hex }] : [])),
    ]);
    // A `confirmed` finding covers an entry still six blocks shy of settling as
    // well as one that has settled: only `isSettledEntry` tells them apart, so a
    // round is done only once every confirmed entry has settled too.
    const settledTxids = new Set(entries.filter(isSettledEntry).map(historyEntryTxid));
    return Object.entries(checked).every(([txid, { finding }]) =>
      finding === 'confirmed' ? settledTxids.has(txid) : SETTLED.includes(finding));
  }

  /** The SDK gave up sending this reveal: it is offered on every page until it is out. */
  strand({ commitTxId, revealTxId, revealHex }: RevealToSend): void {
    this.stranded.update((list) => [{ commitTxId, revealTxId, revealHex }, ...list.filter((s) => s.commitTxId !== commitTxId)]);
    this.load().catch((err: unknown) => console.error('[wallet history] the browser storage cannot be read:', err));
  }

  /** The browser has no copy of this reveal, so the page offers it to the person. */
  offerToCopy(reveal: SignedReveal): void {
    this.unsaved.update((list) => [reveal, ...list.filter((r) => r.txid !== reveal.txid)]);
  }

  /** The browser holds this reveal by now, so nobody has to copy it. */
  isStored(revealTxId: string): void {
    this.unsaved.update((list) => (list.some((r) => r.txid === revealTxId) ? list.filter((r) => r.txid !== revealTxId) : list));
  }

  /** The clipboard took this reveal. */
  noteCopied(txid: string): void {
    this.copied.update((ids) => new Set([...ids, txid]));
  }

  /** The reveal is with the network. The stored pair stays until a lookup finds it confirmed. */
  sent(reveal: RevealToSend): void {
    this.stranded.update((list) => list.filter((s) => s.commitTxId !== reveal.commitTxId));
    this.findings.update((all) => (reveal.commitTxId in all ? { ...all, [reveal.commitTxId]: 'waiting' } : all));
  }

  /** This reveal needs nobody any more: it is out, another transaction took its coin, or the person gave it up. */
  pairIsOver(revealTxId: string): void {
    this.stranded.update((list) => list.filter((s) => s.revealTxId !== revealTxId));
    this.unsaved.update((list) => list.filter((r) => r.txid !== revealTxId));
  }

  private async load(): Promise<WalletHistoryEntry[]> {
    const { entries } = await loadWalletHistory(this.stores);
    this.show({ entries, checked: {} });
    return entries;
  }

  /** Read the stored list again, after this page added to it. */
  async reload(): Promise<void> {
    await this.load();
  }

  /**
   * An attempt of this page failed. What it left is stored as sent, which
   * nobody knows, so the list says that it could not be checked until the node
   * has answered, which is asked at once. A stranded reveal is not asked for: a
   * lookup would send it beside the button that offers to. Resolves when the
   * list is read, not when the node has answered.
   */
  async attemptFailed(): Promise<void> {
    const unasked = this.notChecked(await this.load());
    if (unasked.some((txid) => !this.stranded().some((s) => s.commitTxId === txid))) {
      this.lookAgain();
    }
  }

  /** Ask the node once more, after the round on its way: that one began before the news. */
  lookAgain(): void {
    this.turn.then(() => this.sendMissing()).catch((err: unknown) => console.error('[wallet history] an open entry could not be checked:', err));
  }

  /** An attempt of this page went out, so a slow node takes nothing back. `txid` is the mint's or the commit's. */
  async attemptSucceeded(txid: string): Promise<void> {
    const { entries } = await loadWalletHistory(this.stores);
    this.show({ entries, checked: { [txid]: { finding: 'waiting' } } });
  }

  /** Says of every entry that is stored as sent and that no lookup has answered for: not checked. Answers which. */
  private notChecked(entries: readonly WalletHistoryEntry[]): string[] {
    const unasked = entries.filter((e) => e.status === 'pending' && !(historyEntryTxid(e) in this.findings())).map(historyEntryTxid);
    this.findings.update((all) => ({ ...all, ...Object.fromEntries(unasked.map((txid) => [txid, 'unavailable' as const])) }));
    return unasked;
  }

  /** The files the next signed inscribe carries. Null after the attempt, whatever came of it. */
  nameNext(files: readonly string[] | null): void {
    const [first, ...more] = (files ?? []).map(shownFileName).filter(Boolean);
    this.inscribing = first ? (more.length ? `${first} and ${more.length} more` : first) : null;
  }

  /** Send a kept entry again because the person asked for it. Answers why it did not go out, null when it did. */
  async resend(txid: string): Promise<TxFailureFieldsSet | null> {
    const result = await this.inTurn(() => resendFromWalletHistory(this.stores, txid, this.node, this.transport));
    this.show(result);
    if (result.failure === null) { this.stranded.update((list) => list.filter((s) => s.commitTxId !== txid)); }
    return result.failure;
  }

  /** Take an entry off the list because the person asked for it. */
  async remove(txid: string): Promise<void> {
    await removeFromWalletHistory(this.stores, txid);
    this.stranded.update((list) => list.filter((s) => s.commitTxId !== txid));
    await this.load();
  }

  private show({ entries, checked }: Pick<WalletHistoryRefresh, 'entries' | 'checked'>): void {
    this.noteHeld(entries);
    const dropped = this.entries().filter((e) => checked[historyEntryTxid(e)]?.finding === 'exported-obsolete');
    const stored = new Set(entries.map(historyEntryTxid));
    this.gone.update((before) => [...dropped, ...before].filter((e) => !stored.has(historyEntryTxid(e))));
    this.entries.set(entries);
    const kept = new Set([...stored, ...this.gone().map(historyEntryTxid)]);
    this.fileNames.update((before) => ({
      ...Object.fromEntries(Object.entries(before).filter(([txid]) => kept.has(txid) && !stored.has(txid))), ...this.names.read(),
    }));
    this.findings.update((before) => Object.fromEntries([
      ...Object.entries(before), ...Object.entries(checked).map(([txid, { finding }]): [string, HistoryFinding] => [txid, finding]),
    ].filter(([txid]) => kept.has(txid))));
  }

  private noteHeld(entries: readonly WalletHistoryEntry[]): void {
    this.held.set(new Set(entries.flatMap((e) => (e.kind === 'inscribe' && e.reveal.hex !== null ? [e.reveal.txid] : []))));
  }
}
