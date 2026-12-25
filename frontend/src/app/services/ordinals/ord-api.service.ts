import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { catchError, map, Observable, of, shareReplay, tap, throwError, switchMap } from 'rxjs';

import { environment } from '../../../environments/environment';
import { RuneBalance, WalletService, parseOrdJson, readRuneBalances } from 'ordpool-sdk';

/** See OrdApiService.getRuneLookup. */
export interface RuneLookup {
  rune: OrdApiRune | null;
}

export interface BlockData {
  hash: string;
  target: string;
  best_height: number;
  height: number;
  inscriptions: string[];
}

/**
 * ord's `/rune/<id>` JSON (ord 0.27.0, src/index/entry.rs,
 * crates/ordinals/src/terms.rs), read with the SDK's parseOrdJson: an integer
 * above `Number.MAX_SAFE_INTEGER` arrives as an exact `bigint`, a smaller one
 * as `number`. `Option` fields arrive as `null`. Mapping GEN-03, RUN-01.
 */
export interface RuneEntryTerms {
  amount: number | bigint | null; // Option<u128>
  cap: number | bigint | null;    // Option<u128>
  height: [number | null, number | null]; // (Option<u64>, Option<u64>)
  offset: [number | null, number | null]; // (Option<u64>, Option<u64>)
}

export interface RuneEntry {
  block: number; // u64
  burned: number | bigint; // u128
  divisibility: number; // u8
  etching: string;
  mints: number; // u128, a count that stays far below 2^53
  number: number; // u64
  premine: number | bigint; // u128
  spaced_rune: string;
  symbol: string | null; // Option<char>
  terms: RuneEntryTerms | null; // Option<Terms>
  timestamp: number;
  turbo: boolean;
}

export interface OrdApiRune {
  entry: RuneEntry;
  id: string;
  mintable: boolean;
  parent: string | null;
}

export interface CachedOrdApiRune {
  timestamp: number;
  rune: OrdApiRune;
}


/** How many pages of an inscription's parents are read to check its claims. */
const MAX_PARENT_PAGES = 10;

/**
 * Service to interact with the Ordinals Explorer REST API.
 * Ord Server must run with --enable-json-api
 */
@Injectable({
  providedIn: 'root'
})
export class OrdApiService {

  private walletService = inject(WalletService);
  private http = inject(HttpClient);

  private get upstreams(): readonly string[] {
    return this.walletService.isMainnet
      ? environment.ordBaseUrls
      : environment.ordBaseUrlsTestnet;
  }

  /**
   * GET against the configured ord upstreams in order. First 2xx wins;
   * any failure (5xx, network, CORS, etc.) falls through to the next.
   *
   * Pass `{ trusted: true }` for security-critical reads (anything that
   * feeds into a PSBT, a signing decision, or wallet-shown ground-
   * truth values like ownership / scriptPubKey). The fallback walk
   * is then disabled: the first upstream MUST succeed or the call
   * errors out. This enforces the workspace rule that signing-path
   * data only comes from oracles we operate (ord.ordpool.space /
   * ord.cat21.space), never silent third-party fallback.
   *
   * Display calls (block info, rune metadata, inscription content)
   * may omit the option; a later upstream in the list is acceptable
   * there since the worst case is a misrendered widget. The mainnet
   * list holds only ord.ordpool.space (mapping FE-03): a third-party ord
   * refuses the browser's cross-origin read, so it cannot stand in for
   * ours.
   *
   * See audit findings M7 + companion rule in workspace CLAUDE.md.
   */
  private getOrdJson<T>(path: string, options: { trusted?: boolean; lossless?: boolean } = {}): Observable<T> {
    const headers = new HttpHeaders().set('Accept', 'application/json');
    const [first, ...rest] = this.upstreams;
    if (!first) {
      return throwError(() => new Error('No ord upstreams configured'));
    }
    // `lossless`: ord writes u128 as bare JSON numbers, which JSON.parse rounds
    // above Number.MAX_SAFE_INTEGER; the SDK's parseOrdJson keeps them exact as
    // bigint (mapping GEN-03, PIL-05).
    const get = (base: string): Observable<T> => options.lossless
      ? this.http.get(`${base}${path}`, { headers, responseType: 'text' }).pipe(map((text) => parseOrdJson(text) as T))
      : this.http.get<T>(`${base}${path}`, { headers });
    const trusted = options.trusted === true;
    let chain: Observable<T> = get(first);
    if (trusted) {
      // Hard-fail on primary; no fallback walk.
      return chain;
    }
    for (const base of rest) {
      chain = chain.pipe(catchError(() => get(base)));
    }
    return chain;
  }

  /**
   * NOT USED ATM
   * Retrieves inscription data for a specific Bitcoin block.
   *
   * @param blockHeight The height of the Bitcoin block to retrieve data for.
   * @returns Observable of BlockData containing the block details.
   */
  getBlockData(blockHeight: number): Observable<BlockData | { inscriptions: string[] }> {
    return this.getOrdJson<BlockData>(`/block/${blockHeight}`);
  }


  private runeCache: Map<string, CachedOrdApiRune> = new Map();
  private runeCacheDuration = 2 * 60 * 1000; // Cache duration in milliseconds (2 minutes)

  /**
   * Retrieves information about a rune and caches the result.
   *
   * If the same blockHeight and transactionNumber are requested within 2 minutes, 
   * the cached result is returned. Otherwise, a new request is made to the API.
   *
   * @param blockHeight The height of the Bitcoin block.
   * @param transactionNumber The number of the transaction within that block.
   * @returns Observable of OrdApiRune containing the rune details.
   */
  getRuneById(blockHeight: number, transactionNumber: number): Observable<OrdApiRune> {
    const cacheKey = `${blockHeight}:${transactionNumber}`;
    const now = Date.now();

    // Check if the cache contains a valid entry
    if (this.runeCache.has(cacheKey)) {
      const cachedEntry = this.runeCache.get(cacheKey)!;
      if (now - cachedEntry.timestamp < this.runeCacheDuration) {
        return of(cachedEntry.rune);
      } else {
        // Remove expired cache entry
        this.runeCache.delete(cacheKey);
      }
    }

    // Fetch data from the API and cache it
    return this.askRune(blockHeight, transactionNumber).pipe(
      tap(rune => {
        this.runeCache.set(cacheKey, { timestamp: now, rune });
      })
    );
  }

  /** ord's entry of a rune (`/rune/<id>`), asked for anew at every call. */
  protected askRune(block: number | bigint, tx: number): Observable<OrdApiRune> {
    return this.getOrdJson<OrdApiRune>(`/rune/${block}:${tx}`, { lossless: true });
  }

  private runeDetailsMap: Map<string, Observable<OrdApiRune>> = new Map();

  /**
   * Retrieves rune details by block height and transaction number.
   * Caches the result and shares the observable among multiple subscribers.
   * 
   * The observable is cached and shared among subscribers using shareReplay,
   * ensuring that multiple requests for the same rune do not result in multiple API calls.
   *
   * @param block The height of the Bitcoin block.
   * @param tx The number of the transaction within that block.
   * @returns An observable containing the rune details.
   */
  getRuneDetails(block: number | bigint, tx: number): Observable<OrdApiRune> {
    const key = `${block}:${tx}`;
    
    if (this.runeDetailsMap.has(key)) {
      return this.runeDetailsMap.get(key);
    } else {
      const runeDetails$ = this.getRuneById(Number(block), tx).pipe(
        shareReplay({
          refCount: true,
          bufferSize: 1
        })
      );
      this.runeDetailsMap.set(key, runeDetails$);
      return runeDetails$;
    }
  }

  /**
   * The rune a rune id names, or `rune: null` when no ord knows it.
   *
   * A runestone can mint or transfer an id that was never etched: in block
   * 840000, tx 0f37c664…d196 mints `8400000:1` (a typo of 840000:1). ord mints
   * nothing for it and answers 404 on `/rune/<id>`. That 404 is the answer
   * "no such rune", so it becomes `rune: null`; any other failure still errors.
   *
   * `fresh` asks ord again: the mint count changes with every block, and whether
   * a mint was within the cap can only be read from a count of that block or later.
   */
  getRuneLookup(block: number | bigint, tx: number, options: { fresh?: boolean } = {}): Observable<RuneLookup> {
    const rune$ = options.fresh ? this.askRune(block, tx) : this.getRuneDetails(block, tx);
    return rune$.pipe(
      map((rune): RuneLookup => ({ rune })),
      catchError((e: unknown) => e instanceof HttpErrorResponse && e.status === 404
        ? of<RuneLookup>({ rune: null })
        : throwError(() => e)),
    );
  }

  private txEtchingMap = new Map<string, Observable<string | null>>();

  /**
   * The rune a transaction etched, as ord's `/tx/<txid>` names it, or `null`
   * when it etched none. Display read: ord decides whether an etching was
   * accepted, and for an unnamed etching this is the reserved name it got.
   * A name is kept, `null` is not: ord also answers `null` for a transaction
   * whose block it has not indexed yet.
   */
  getTxEtching(txid: string): Observable<string | null> {
    let etching$ = this.txEtchingMap.get(txid);
    if (!etching$) {
      etching$ = this.getOrdJson<{ etching: string | null }>(`/tx/${txid}`).pipe(
        map((tx) => tx.etching ?? null),
        tap((etching) => { if (etching === null) this.txEtchingMap.delete(txid); }),
        shareReplay({ refCount: false, bufferSize: 1 }),
      );
      this.txEtchingMap.set(txid, etching$);
    }
    return etching$;
  }

  /**
   * The number ord gave an inscription (`/inscription/<id>`, `number`;
   * negative for a cursed one), or `null` when ord lists no such inscription
   * (404) or answers about another id. Display read; any other failure
   * errors.
   */
  getInscriptionNumber(inscriptionId: string): Observable<number | null> {
    return this.getOrdJson<{ id: string; number: number }>(`/inscription/${inscriptionId}`, {}).pipe(
      map((inscription) => (inscription.id === inscriptionId && Number.isInteger(inscription.number) ? inscription.number : null)),
      catchError((e: unknown) => e instanceof HttpErrorResponse && e.status === 404 ? of(null) : throwError(() => e)),
    );
  }

  /**
   * The runes an output holds, from ord's `/output/<outpoint>` (`runes`,
   * read losslessly: amounts exceed 2^53). ord drops an output's balances
   * once it is spent, so a spent output lists none. `null` when ord knows no
   * such output (404). Display read; any other failure errors.
   */
  getOutputRunes(outpoint: string): Observable<{ indexed: boolean; spent: boolean; runes: Record<string, RuneBalance> } | null> {
    return this.getOrdJson<{ indexed?: boolean; spent?: boolean; runes?: Record<string, unknown> }>(`/output/${outpoint}`, { lossless: true }).pipe(
      map((output) => ({ indexed: output.indexed === true, spent: output.spent === true, runes: readRuneBalances(output.runes) ?? {} })),
      catchError((e: unknown) => e instanceof HttpErrorResponse && e.status === 404 ? of(null) : throwError(() => e)),
    );
  }

  /**
   * Those of the `claimed` parents that ord lists for an inscription
   * (`/r/parents/<id>[/<page>]`, 100 ids a page). ord lists a parent only when
   * the inscribing transaction moved or created it. Reads until every claim is
   * found, ord has no further page, or `MAX_PARENT_PAGES` are read. None for an
   * inscription ord does not know (404). Display read; any other failure errors.
   */
  getListedParents(inscriptionId: string, claimed: readonly string[]): Observable<string[]> {
    const read = (page: number, missing: ReadonlySet<string>): Observable<ReadonlySet<string>> =>
      this.getOrdJson<{ ids: string[]; more: boolean }>(`/r/parents/${inscriptionId}${page ? `/${page}` : ''}`).pipe(
        switchMap(({ ids, more }) => {
          const listed = new Set(ids);
          const left = new Set([...missing].filter((id) => !listed.has(id)));
          return left.size && more && page + 1 < MAX_PARENT_PAGES ? read(page + 1, left) : of(left);
        }),
      );
    return read(0, new Set(claimed)).pipe(
      map((missing) => claimed.filter((id) => !missing.has(id))),
      catchError((e: unknown) => e instanceof HttpErrorResponse && e.status === 404 ? of([]) : throwError(() => e)),
    );
  }

  /** The height ord has indexed (`/blockheight`). Display read. */
  getIndexedHeight(): Observable<number> {
    return this.getOrdJson<number>('/blockheight');
  }

  static splitRuneId(id : { block: number | bigint, tx: number} | string) : { 
    block: number | bigint;
    tx: number;
  } {

    let block : number | bigint;
    let tx : number;

    if (typeof(id) === 'string') {
      const splitted = id.split(':');
      block = parseInt(splitted[0] , 10);
      tx = parseInt(splitted[1] , 10);
    } else {
      block = id.block;
      tx = id.tx;
    }

    return { block, tx };
  }

  static isUncommonGoods(block: number | bigint | undefined, tx: number | undefined) {
    return (block === 1n && tx === 0) || 
           (block === 1 && tx === 0);
  }
}
