import { inject, Injectable, signal } from '@angular/core';
import { hex } from '@scure/base';
import { Transaction } from '@scure/btc-signer';
import { InscriptionParserService } from 'ordpool-parser';
import {
  Cat21Service, esploraInscribeTransport, InscribeBroadcastTransport, InscribeHistoryRecord, inscribeHistoryRecord,
  InscribeHistoryStorage, PackageAcceptResult, readInscribeHistory, recordInscribe, refreshInscribeHistory, TxChainStatus,
} from 'ordpool-sdk';
import { bitcoinNetwork } from '../../../services/ordinals/sdk-tokens';

/** Confirmed inscribes kept for looking up; an unfinished one is always kept. */
const CONFIRMED_KEPT = 10;

/** Core's reject reason for a transaction it already holds. */
const ALREADY_IN_MEMPOOL = 'txn-already-in-mempool';

const STATUS_TIMEOUT_MS = 15_000;

/**
 * Waits between the lookups after a page load. A page reloaded while its pair
 * was being sent asks before the node has the commit, so one lookup is too early.
 */
export const RECHECK_AFTER_MS = [10_000, 30_000, 60_000];

/** Shown instead of the SDK's own sentence, which names the network as the reason. */
export const PAIR_NOT_SAVED = 'Your browser could not save the second transaction, so nothing was sent. Free up storage for this site or leave private browsing, then try again.';

/** A signed reveal the network does not have although its commit may be out. */
export interface RevealToSend {
  commitTxId: string;
  revealTxId: string;
  revealHex: string;
}

function parseTx(rawHex: string): Transaction {
  return Transaction.fromRaw(hex.decode(rawHex), { allowUnknownOutputs: true, allowUnknownInputs: true, disableScriptCheck: true });
}

/** `<reveal>i<n>` for every inscription in the reveal's witnesses; a batch creates several. */
function inscriptionIdsOf(reveal: Transaction): string[] {
  const vin = Array.from({ length: reveal.inputsLength }, (_, i) =>
    ({ witness: (reveal.getInput(i).finalScriptWitness ?? []).map((item) => hex.encode(item)) }));
  return InscriptionParserService.parse({ txid: reveal.id, vin }).map((_, i) => `${reveal.id}i${i}`);
}

/** `kept` and `incoming` as one list: a confirmed reveal stays confirmed, otherwise the newer observation counts. */
function merged(kept: readonly InscribeHistoryRecord[], incoming: readonly InscribeHistoryRecord[]): InscribeHistoryRecord[] {
  const byCommit = new Map(kept.map((r) => [r.commit.txid, r]));
  for (const r of incoming) {
    if (byCommit.get(r.commit.txid)?.status !== 'confirmed') { byCommit.set(r.commit.txid, r); }
  }
  return [...byCommit.values()].sort((a, b) => b.createdAt - a.createdAt);
}

/**
 * Keeps the signed commit and reveal of every inscribe in this browser until
 * the reveal has confirmed. The commit pays for a reveal that only these bytes
 * can complete, so they are stored before anything is sent, and a page that
 * opens later sends a missing reveal itself. The reveal's one-time key is not
 * stored: a signed transaction needs none.
 */
@Injectable({ providedIn: 'root' })
export class SignedRevealsService {
  private readonly storageKey = `ordpool-signed-reveals-${inject(bitcoinNetwork)}`;
  private readonly endpoint = `${inject(Cat21Service).mempoolApiUrl}/api`;
  private readonly node = esploraInscribeTransport([this.endpoint]);
  private started = false;

  /** Reveals that could not be sent although their commit may be out. */
  readonly stranded = signal<readonly RevealToSend[]>([]);

  /** The last inscribe stopped because its pair could not be stored; nothing was sent. */
  readonly storingFailed = signal(false);

  private readonly storage: InscribeHistoryStorage = {
    load: () => this.read(),
    save: (history) => this.write(history),
  };

  /**
   * The transport every inscribe sends through. The SDK checks the pair before
   * it sends anything, so the pair is stored between that check and its answer:
   * a failure there still means nothing was sent. In `submitPackage` the SDK
   * would read the same failure as "maybe sent".
   */
  readonly transport: InscribeBroadcastTransport = {
    testPackage: async (hexes) => {
      const checks = await this.node.testPackage(hexes);
      // A single transaction is the SDK asking about the reveal alone, whose pair is stored already.
      if (hexes.length === 2) { await this.keepBeforeSending(hexes[0], hexes[1], checks); }
      return checks;
    },
    submitPackage: (hexes) => this.node.submitPackage(hexes),
    sendTransaction: (rawHex) => this.node.sendTransaction(rawHex),
  };

  /** Look after unfinished inscribes once per page load, again after a while as long as one is unsettled. */
  async start(): Promise<void> {
    if (this.started) { return; }
    this.started = true;
    for (const wait of [0, ...RECHECK_AFTER_MS]) {
      if (wait) { await new Promise((r) => setTimeout(r, wait)); }
      if (await this.sendMissing()) { return; }
    }
  }

  /**
   * Look up every reveal that has not confirmed and send the ones the network
   * is missing. Those it could not send land in `stranded`. Answers whether
   * every one of them is with the network.
   */
  async sendMissing(): Promise<boolean> {
    if (!this.read().some((r) => r.status !== 'confirmed')) { return true; }
    const { history, results } = await refreshInscribeHistory(
      // The signed pairs are stored already; a status that cannot be written must not hide what the lookup found.
      { load: () => this.read(), save: (list) => {
        try { this.write(list); } catch (err) { console.error('[inscribe] the status of an inscription could not be stored:', err); }
      } },
      { txStatus: (txid) => this.txStatus(txid), sendTransaction: (rawHex) => this.node.sendTransaction(rawHex) },
      Infinity,
    );
    const open = history.filter((r) => results[r.commit.txid] !== undefined);
    const settled = open.filter((r) => {
      const { decision, resend } = results[r.commit.txid];
      return resend === 'sent' || decision.action === 'done' || decision.why === 'reveal-in-mempool';
    });
    const failed = open.filter((r) => results[r.commit.txid].resend === 'failed');
    // A reveal nothing new is known about stays in the list.
    this.stranded.update((list) => [
      ...list.filter((s) => ![...settled, ...failed].some((r) => r.commit.txid === s.commitTxId)),
      ...failed.map((r) => ({ commitTxId: r.commit.txid, revealTxId: r.reveal.txid, revealHex: r.reveal.hex })),
    ]);
    return settled.length === open.length;
  }

  /** The SDK gave up sending this reveal: it is offered on every page until it is out. */
  strand({ commitTxId, revealTxId, revealHex }: RevealToSend): void {
    this.stranded.update((list) => [{ commitTxId, revealTxId, revealHex }, ...list.filter((s) => s.commitTxId !== commitTxId)]);
  }

  /** The reveal is with the network. The stored pair stays until a lookup finds it confirmed. */
  sent(reveal: RevealToSend): void {
    this.stranded.update((list) => list.filter((s) => s.commitTxId !== reveal.commitTxId));
  }

  /** Whether this browser holds the reveal, so closing the page does not lose it. */
  holds(revealTxId: string): boolean {
    try {
      return this.read().some((r) => r.reveal.txid === revealTxId);
    } catch (err) {
      console.error('[inscribe] the browser storage cannot be read:', err);
      return false;
    }
  }

  private async keepBeforeSending(commitHex: string, revealHex: string, checks: readonly PackageAcceptResult[]): Promise<void> {
    this.storingFailed.set(false);
    const commitIsOut = checks[0]?.['reject-reason'] === ALREADY_IN_MEMPOOL;
    const accepted = checks.length === 2 && checks.every((c) => c.allowed === true);
    if (!commitIsOut && !accepted) { return; }
    try {
      await this.keep(commitHex, revealHex);
    } catch (err) {
      if (!commitIsOut) {
        this.storingFailed.set(true);
        throw err;
      }
      // The commit is out already, so the reveal has to follow it, stored or not.
      console.error('[inscribe] the signed reveal could not be stored:', err);
    }
  }

  /** Store the pair and read it back; throws when it is not there afterwards. */
  private async keep(commitHex: string, revealHex: string): Promise<void> {
    const reveal = parseTx(revealHex);
    const pair = { commit: { txid: parseTx(commitHex).id, hex: commitHex }, reveal: { txid: reveal.id, hex: revealHex } };
    await recordInscribe(this.storage, inscribeHistoryRecord(pair, inscriptionIdsOf(reveal), Date.now()), Infinity);
    if (!this.read().some((r) => r.commit.hex === commitHex && r.reveal.hex === revealHex)) {
      throw new Error('the browser did not keep the signed transactions');
    }
  }

  /**
   * Where a transaction is. Asks `/tx/<txid>`, because `/tx/<txid>/status`
   * answers 200 `{"confirmed":false}` for a transaction the node has never
   * seen. Only a 404 means missing; any other failure rejects.
   */
  private async txStatus(txid: string): Promise<TxChainStatus> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), STATUS_TIMEOUT_MS);
    try {
      const res = await fetch(`${this.endpoint}/tx/${txid}`, { signal: controller.signal });
      if (res.status === 404) { return 'missing'; }
      if (!res.ok) { throw new Error(`status of ${txid} unavailable: HTTP ${res.status}`); }
      const confirmed: unknown = (await res.json())?.status?.confirmed;
      if (typeof confirmed !== 'boolean') { throw new Error(`status of ${txid} unavailable: no status in the answer`); }
      return confirmed ? 'confirmed' : 'mempool';
    } finally {
      clearTimeout(timer);
    }
  }

  /** The stored records that can be read. Throws when the browser blocks its storage. */
  private read(): InscribeHistoryRecord[] {
    return this.parse(localStorage.getItem(this.storageKey)).records;
  }

  private parse(raw: string | null): { records: InscribeHistoryRecord[]; complete: boolean } {
    if (raw === null) { return { records: [], complete: true }; }
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      return { records: [], complete: false };
    }
    const records = readInscribeHistory(value);
    return { records, complete: Array.isArray(value) && records.length === value.length };
  }

  /** What cannot be read as records may still hold a signed reveal, so its text is kept before a write replaces it. */
  private setAside(raw: string): void {
    const key = `${this.storageKey}-unreadable`;
    const kept = localStorage.getItem(key);
    if (kept?.includes(raw)) { return; }
    console.error(`[inscribe] stored signed transactions are unreadable, their text is kept under ${key}`);
    localStorage.setItem(key, kept === null ? raw : `${kept}\n${raw}`);
  }

  /**
   * Write `history` over what is stored now, not over what was loaded: a lookup
   * takes seconds, and an inscribe in this or another tab may have been stored
   * meanwhile. Only confirmed records give way when space runs out.
   */
  private write(history: readonly InscribeHistoryRecord[]): void {
    const raw = localStorage.getItem(this.storageKey);
    const { records, complete } = this.parse(raw);
    if (raw !== null && !complete) { this.setAside(raw); }
    let list = merged(records, history);
    const surplus = new Set(list.filter((r) => r.status === 'confirmed').slice(CONFIRMED_KEPT));
    list = list.filter((r) => !surplus.has(r));
    for (;;) {
      try {
        localStorage.setItem(this.storageKey, JSON.stringify(list));
        return;
      } catch (err) {
        const oldest = list.filter((r) => r.status === 'confirmed').pop();
        if (!oldest) { throw err; }
        list = list.filter((r) => r !== oldest);
      }
    }
  }
}
