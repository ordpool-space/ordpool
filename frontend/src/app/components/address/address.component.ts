import { Component, OnInit, OnDestroy, HostListener } from '@angular/core';
import { UntypedFormBuilder, UntypedFormGroup } from '@angular/forms';
import { ActivatedRoute, ParamMap } from '@angular/router';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { switchMap, filter, catchError, map, tap, startWith } from 'rxjs/operators';
import { Address, ChainStats, Transaction, Utxo, Vin } from '@interfaces/electrs.interface';
import { WebsocketService } from '@app/services/websocket.service';
import { StateService } from '@app/services/state.service';
import { AudioService } from '@app/services/audio.service';
import { ApiService } from '@app/services/api.service';
import { of, merge, Subscription, Observable, forkJoin, combineLatest, Subject } from 'rxjs';
import { EMPTY, defer } from 'rxjs'; // HACK -- Ordpool: address paging
import { SeoService } from '@app/services/seo.service';
import { seoDescriptionNetwork } from '@app/shared/common.utils';
import { AddressInformation } from '@interfaces/node-api.interface';
import { AddressTypeInfo } from '@app/shared/address-utils';
import { extractTapLeaves, fillTapTree, convertTextToBuffer, PsbtKeyValue } from '@app/shared/transaction.utils';
// HACK -- Ordpool: numbered paging of the history (ORDPOOL_ADDRESS_PAGING)
import {
  PagingProblem, PagingState, DEFAULT_PAGING_STATE, checkChainPage, checkMempoolPart,
  classifyPagingError, isNewestPage, parsePagingQuery, planPageRequest,
} from '@components/_ordpool/address-paging/address-pager';

// HACK -- Ordpool: the result of loading one page of the history
type PageOutcome = { rows: Transaction[]; mempool: Transaction[] } | { problem: PagingProblem };

class AddressStats implements ChainStats {
  address: string;
  scriptpubkey?: string;
  funded_txo_count: number;
  funded_txo_sum: number;
  spent_txo_count: number;
  spent_txo_sum: number;
  tx_count: number;

  constructor (stats: ChainStats, address: string, scriptpubkey?: string) {
    Object.assign(this, stats);
    this.address = address;
    this.scriptpubkey = scriptpubkey;
  }

  public addTx(tx: Transaction): void {
    for (const vin of tx.vin) {
      if (vin.prevout?.scriptpubkey_address === this.address || (this.scriptpubkey === vin.prevout?.scriptpubkey)) {
        this.spendTxo(vin.prevout.value);
      }
    }
    for (const vout of tx.vout) {
      if (vout.scriptpubkey_address === this.address || (this.scriptpubkey === vout.scriptpubkey)) {
        this.fundTxo(vout.value);
      }
    }
    this.tx_count++;
  }

  public removeTx(tx: Transaction): void {
    for (const vin of tx.vin) {
      if (vin.prevout?.scriptpubkey_address === this.address || (this.scriptpubkey === vin.prevout?.scriptpubkey)) {
        this.unspendTxo(vin.prevout.value);
      }
    }
    for (const vout of tx.vout) {
      if (vout.scriptpubkey_address === this.address || (this.scriptpubkey === vout.scriptpubkey)) {
        this.unfundTxo(vout.value);
      }
    }
    this.tx_count--;
  }

  private fundTxo(value: number): void {
    this.funded_txo_sum += value;
    this.funded_txo_count++;
  }

  private unfundTxo(value: number): void {
    this.funded_txo_sum -= value;
    this.funded_txo_count--;
  }

  private spendTxo(value: number): void {
    this.spent_txo_sum += value;
    this.spent_txo_count++;
  }

  private unspendTxo(value: number): void {
    this.spent_txo_sum -= value;
    this.spent_txo_count--;
  }

  get balance(): number {
    return this.funded_txo_sum - this.spent_txo_sum;
  }

  get totalReceived(): number {
    return this.funded_txo_sum;
  }

  get utxos(): number {
    return this.funded_txo_count - this.spent_txo_count;
  }
}

@Component({
  selector: 'app-address',
  templateUrl: './address.component.html',
  styleUrls: ['./address.component.scss'],
  standalone: false,
})
export class AddressComponent implements OnInit, OnDestroy {
  network = '';

  isMobile: boolean;
  showQR: boolean = false;
  officialMempoolSpace = this.stateService.env.OFFICIAL_MEMPOOL_SPACE;

  address: Address;
  addressString: string;
  isLoadingAddress = true;
  transactions: Transaction[];
  utxos: Utxo[];
  isLoadingTransactions = true;
  retryLoadMore = false;
  error: any;
  mainSubscription: Subscription;
  mempoolTxSubscription: Subscription;
  mempoolRemovedTxSubscription: Subscription;
  blockTxSubscription: Subscription;
  fragmentSubscription: Subscription;
  networkChangeSubscription: Subscription;
  taprootFragment: URLSearchParams;
  addressLoadingStatus$: Observable<number>;
  addressInfo: null | AddressInformation = null;
  addressTypeInfo: null | AddressTypeInfo;
  tapTreeIncomplete: boolean = false;
  taprootPsbtExpanded: boolean = false;
  psbtForm: UntypedFormGroup;
  psbtError?: string;
  accelerationsSubscription: Subscription;
  acceleratedTxids: Set<string> | null = null;

  fullyLoaded = false;
  chainStats: AddressStats;
  mempoolStats: AddressStats;

  exampleChannel?: any;

  now = Date.now() / 1000;
  balancePeriod: 'all' | '1m' = 'all';

  private tempTransactions: Transaction[];
  private timeTxIndexes: number[];
  private lastTransactionTxId: string;
  // HACK -- Ordpool: "Try again" after a failed load re-runs the whole load (retryAfterError).
  private reload$ = new Subject<void>();

  // HACK -- Ordpool: numbered paging of the history behind ORDPOOL_ADDRESS_PAGING.
  // Off: the upstream infinite scroll, the paging query params ignored. On:
  // the page named by the query string, loaded by pagingSubscription once the
  // address is known. A 501 (the upstream cannot page) switches this page view
  // to the upstream path.
  readonly pagingEnabled = !!this.stateService.env.ORDPOOL_ADDRESS_PAGING;
  pagingFallback = false;
  pagingState: PagingState = DEFAULT_PAGING_STATE;
  /** Rows per page: the site's ITEMS_PER_PAGE, as on the block page. */
  readonly pageSize = this.stateService.env.ITEMS_PER_PAGE;
  /** The page's rows arrived; false while it loads or after it failed. */
  pageLoaded = false;
  pagingProblem: PagingProblem | null = null;
  newTransactionsAvailable = false;
  /** The loaded address; null while another address loads. */
  private pagedAddress$ = new Subject<Address | null>();
  private pageReload$ = new Subject<void>();
  private pagingSubscription: Subscription;
  private pagingAddressId: string;

  constructor(
    private route: ActivatedRoute,
    private electrsApiService: ElectrsApiService,
    private websocketService: WebsocketService,
    public stateService: StateService,
    private audioService: AudioService,
    private apiService: ApiService,
    private seoService: SeoService,
    private formBuilder: UntypedFormBuilder,
  ) { }

  ngOnInit(): void {
    this.network = this.stateService.network;
    this.networkChangeSubscription = this.stateService.networkChanged$.subscribe((network) => {
      this.network = network;
      this.updateAccelerationSubscription();
    });
    this.websocketService.want(['blocks']);
    this.psbtForm = this.formBuilder.group({ psbt: [''], tapleaf: [''], taptree: [''], ikey: [''] });

    this.onResize();
    this.fragmentSubscription = this.route.fragment.subscribe((fragment) => {
      if (fragment) {
        this.taprootFragment = new URLSearchParams(fragment.replace(/\+/g, '%2B')); // URLSearchParams decodes "+" as space, so normalize to preserve base64 fragments
        this.submitPsbt();
      } else {
        this.taprootFragment = undefined;
      }
    });

    this.addressLoadingStatus$ = this.route.paramMap
      .pipe(
        switchMap(() => this.stateService.loadingIndicators$),
        map((indicators) => indicators['address-' + this.addressString] !== undefined ? indicators['address-' + this.addressString] : 0)
      );

    this.updateAccelerationSubscription();

    // HACK -- Ordpool: numbered paging of the history, subscribed before the
    // main load because that load hands the address over synchronously
    // when its answers are synchronous
    if (this.pagingEnabled) {
      this.pagingSubscription = this.pagedAddress$.pipe(
        switchMap((address) => !address ? EMPTY : combineLatest([this.route.queryParamMap, this.pageReload$.pipe(startWith(undefined))]).pipe(
          filter(() => this.pagingActive),
          switchMap(([query]) => {
            this.pagingState = parsePagingQuery((key) => query.get(key));
            this.pageLoaded = false;
            this.pagingProblem = null;
            this.newTransactionsAvailable = false;
            this.transactions = null;
            this.isLoadingTransactions = true;
            return this.loadPage$(address, this.pagingState);
          }),
        )),
      ).subscribe((outcome) => this.applyPage(outcome));
    }

    // HACK -- Ordpool: the load also re-runs on reload$ ("Try again"); upstream: this.route.paramMap
    this.mainSubscription = combineLatest([this.route.paramMap, this.reload$.pipe(startWith(undefined))])
      .pipe(
        map(([params]) => params),
        switchMap((params: ParamMap) => {
          // HACK -- Ordpool: a fallback to the full history holds for one address
          if (this.pagingAddressId !== params.get('id')) {
            this.pagingAddressId = params.get('id');
            this.pagingFallback = false;
          }
          if (this.pagingEnabled) {
            this.pagedAddress$.next(null);
          }
          this.error = undefined;
          this.isLoadingAddress = true;
          this.fullyLoaded = false;
          this.address = null;
          this.isLoadingTransactions = true;
          this.transactions = null;
          this.utxos = null;
          this.addressInfo = null;
          this.exampleChannel = null;
          this.tapTreeIncomplete = false;
          this.taprootPsbtExpanded = false;
          this.psbtForm?.reset({ psbt: '', tapleaf: '', taptree: '', ikey: '' });
          this.psbtError = undefined;
          document.body.scrollTo(0, 0);
          this.addressString = params.get('id') || '';
          if (/^[A-Z]{2,5}1[AC-HJ-NP-Z02-9]{8,100}|04[a-fA-F0-9]{128}|(02|03)[a-fA-F0-9]{64}$/.test(this.addressString)) {
            this.addressString = this.addressString.toLowerCase();
          }
          this.seoService.setTitle($localize`:@@address.component.browser-title:Address: ${this.addressString}:INTERPOLATION:`);
          this.seoService.setDescription($localize`:@@meta.description.bitcoin.address:See mempool transactions, confirmed transactions, balance, and more for ${this.stateService.network==='liquid'||this.stateService.network==='liquidtestnet'?'Liquid':'Bitcoin'}${seoDescriptionNetwork(this.stateService.network)} address ${this.addressString}:INTERPOLATION:.`);

          this.addressTypeInfo = new AddressTypeInfo(this.stateService.network || 'mainnet', this.addressString);

          return merge(
            of(true),
            this.stateService.connectionState$
              .pipe(filter((state) => state === 2 && this.transactions && this.transactions.length > 0))
          )
          .pipe(
            switchMap(() => (
              this.addressString.match(/04[a-fA-F0-9]{128}|(02|03)[a-fA-F0-9]{64}/)
              ? this.electrsApiService.getPubKeyAddress$(this.addressString)
              : this.electrsApiService.getAddress$(this.addressString)
            ).pipe(
                catchError((err) => {
                  this.isLoadingAddress = false;
                  this.error = err;
                  this.seoService.logSoft404();
                  console.log(err);
                  return of(null);
                })
              )
            )
          );
        })
      )
      .pipe(
        filter((address) => !!address),
        tap((address: Address) => {
          if ((this.stateService.network === 'liquid' || this.stateService.network === 'liquidtestnet') && /^([a-zA-HJ-NP-Z1-9]{26,35}|[a-z]{2,5}1[ac-hj-np-z02-9]{8,100}|[a-km-zA-HJ-NP-Z1-9]{80})$/.test(address.address)) {
            this.apiService.validateAddress$(address.address)
              .subscribe((addressInfo) => {
                this.addressInfo = addressInfo;
                this.websocketService.startTrackAddress(addressInfo.unconfidential);
              });
          } else {
            this.websocketService.startTrackAddress(address.address);
          }
        }),
        switchMap((address) => {
          this.address = address;
          this.updateChainStats();
          this.isLoadingAddress = false;
          this.isLoadingTransactions = true;
          const utxoCount = this.chainStats.utxos + this.mempoolStats.utxos;
          return forkJoin([
            // HACK -- Ordpool: with paging the history arrives page by page (pagingSubscription)
            this.pagingActive ? of([] as Transaction[]) :
            (address.is_pubkey
              ? this.electrsApiService.getScriptHashTransactions$((address.address.length === 66 ? '21' : '41') + address.address + 'ac')
              : this.electrsApiService.getAddressTransactions$(address.address)
            ).pipe(
              // HACK -- Ordpool: a failed history request (503 busy or still
              // indexing, 504 timeout) ends the load with the error shown. An
              // error reaching forkJoin would end the subscription and leave
              // the page loading for good.
              catchError((err) => {
                this.isLoadingTransactions = false;
                this.error = err;
                this.seoService.logSoft404();
                return of(null);
              })
            ),
            (utxoCount > 2 && utxoCount <= 500 ? (address.is_pubkey
              ? this.electrsApiService.getScriptHashUtxos$((address.address.length === 66 ? '21' : '41') + address.address + 'ac')
              : this.electrsApiService.getAddressUtxos$(address.address)) : of(null)).pipe(
                catchError(() => {
                  return of(null);
                })
              )
          ]);
        }),
        switchMap(([transactions, utxos]) => {
          // HACK -- Ordpool: the history request failed and the error is shown.
          if (transactions === null) {
            return of(null);
          }
          this.utxos = utxos;
          // HACK -- Ordpool: with paging, hand the address to pagingSubscription;
          // deferred, so a fallback reload it triggers replaces this inner load
          if (this.pagingActive) {
            return defer(() => {
              this.pagedAddress$.next(this.address);
              return of(null);
            });
          }

          this.tempTransactions = transactions;
          if (transactions.length) {
            this.lastTransactionTxId = transactions[transactions.length - 1].txid;
          }

          const fetchTxs: string[] = [];
          this.timeTxIndexes = [];
          transactions.forEach((tx, index) => {
            if (!tx.status.confirmed) {
              fetchTxs.push(tx.txid);
              this.timeTxIndexes.push(index);
            }
          });
          if (!fetchTxs.length) {
            return of([]);
          }
          return this.apiService.getTransactionTimes$(fetchTxs).pipe(
            catchError((err) => {
              this.isLoadingAddress = false;
              this.isLoadingTransactions = false;
              this.error = err;
              this.seoService.logSoft404();
              console.log(err);
              return of([]);
            })
          );
        })
      )
      .subscribe((times: number[] | null) => {
        if (!times) {
          return;
        }
        times.forEach((time, index) => {
          this.tempTransactions[this.timeTxIndexes[index]].firstSeen = time;
        });
        this.tempTransactions.sort((a, b) => {
          if (b.status.confirmed) {
            if (b.status.block_height === a.status.block_height) {
              return b.status.block_time - a.status.block_time;
            }
            return b.status.block_height - a.status.block_height;
          }
          return b.firstSeen - a.firstSeen;
        });

        this.transactions = this.tempTransactions;
        if (this.transactions.length === (this.mempoolStats.tx_count + this.chainStats.tx_count)) {
          this.fullyLoaded = true;
        }
        this.isLoadingTransactions = false;

        const addressVin: Vin[] = [];
        const vinIds: string[] = [];
        for (const tx of this.transactions) {
          tx.vin.forEach((v, index) => {
            if (v.prevout?.scriptpubkey_address === this.address.address) {
              addressVin.push(v);
              vinIds.push(`${tx.txid}:${index}`);
            }
          });
        }
        this.addressTypeInfo.processInputs(addressVin, vinIds);
        if (this.addressTypeInfo.type === 'v1_p2tr' && !this.addressTypeInfo.tapscript) {
          this.setTapTreeIncomplete(true);
        }
        // hack to trigger change detection
        this.addressTypeInfo = this.addressTypeInfo.clone();

        if (!this.showBalancePeriod()) {
          this.setBalancePeriod('all');
        } else {
          this.setBalancePeriod('1m');
        }
      },
      (error) => {
        console.log(error);
        this.error = error;
        this.seoService.logSoft404();
        this.isLoadingAddress = false;
      });

    this.mempoolTxSubscription = this.stateService.mempoolTransactions$
      .subscribe(tx => {
        this.addTransaction(tx);
        this.mempoolStats.addTx(tx);
      });

    this.mempoolRemovedTxSubscription = this.stateService.mempoolRemovedTransactions$
      .subscribe(tx => {
        this.removeTransaction(tx);
        this.mempoolStats.removeTx(tx);
      });

    this.blockTxSubscription = this.stateService.blockTransactions$
      .subscribe((transaction) => {
        const tx = this.transactions.find((t) => t.txid === transaction.txid);
        if (tx) {
          tx.status = transaction.status;
          this.transactions = this.transactions.slice();
          this.mempoolStats.removeTx(transaction);
          this.audioService.playSound('magic');
          this.confirmTransaction(tx);
        } else {
          if (this.addTransaction(transaction, false)) {
            this.audioService.playSound('magic');
          }
        }
        this.chainStats.addTx(transaction);
      });
  }

  addTransaction(transaction: Transaction, playSound: boolean = true): boolean {
    // HACK -- Ordpool: only the newest page takes live rows; any other page
    // announces them with a link to the newest page; a page still loading
    // brings its own rows
    if (this.pagingActive && !this.transactions) {
      return false;
    }
    if (this.pagingActive && !isNewestPage(this.pagingState)) {
      if (!this.transactions.some((t) => t.txid === transaction.txid)) {
        this.newTransactionsAvailable = true;
      }
      return false;
    }
    if (this.transactions.some((t) => t.txid === transaction.txid)) {
      return false;
    }

    this.transactions.unshift(transaction);
    this.transactions = this.transactions.slice();

    if (playSound) {
      if (transaction.vout.some((vout) => vout?.scriptpubkey_address === this.address.address)) {
        this.audioService.playSound('cha-ching');
      } else {
        this.audioService.playSound('chime');
      }
    }

    // update utxos in-place
    if (this.utxos != null) {
      let utxosChanged = false;
      for (const vin of transaction.vin) {
        const utxoIndex = this.utxos.findIndex((utxo) => utxo.txid === vin.txid && utxo.vout === vin.vout);
        if (utxoIndex !== -1) {
          this.utxos.splice(utxoIndex, 1);
          utxosChanged = true;
        }
      }
      for (const [index, vout] of transaction.vout.entries()) {
        if (vout.scriptpubkey_address === this.address.address) {
          this.utxos.push({
            txid: transaction.txid,
            vout: index,
            value: vout.value,
            status: JSON.parse(JSON.stringify(transaction.status)),
          });
          utxosChanged = true;
        }
      }
      if (utxosChanged) {
        this.utxos = this.utxos.slice();
      }
    }
    return true;
  }

  removeTransaction(transaction: Transaction): boolean {
    const index = this.transactions.findIndex(((tx) => tx.txid === transaction.txid));
    if (index === -1) {
      return false;
    }

    this.transactions.splice(index, 1);
    this.transactions = this.transactions.slice();

    // update utxos in-place
    if (this.utxos != null) {
      let utxosChanged = false;
      for (const vin of transaction.vin) {
        if (vin.prevout?.scriptpubkey_address === this.address.address) {
          this.utxos.push({
            txid: vin.txid,
            vout: vin.vout,
            value: vin.prevout.value,
            status: { confirmed: true }, // Assuming the input was confirmed
          });
          utxosChanged = true;
        }
      }
      for (const [index, vout] of transaction.vout.entries()) {
        if (vout.scriptpubkey_address === this.address.address) {
          const utxoIndex = this.utxos.findIndex((utxo) => utxo.txid === transaction.txid && utxo.vout === index);
          if (utxoIndex !== -1) {
            this.utxos.splice(utxoIndex, 1);
            utxosChanged = true;
          }
        }
      }
      if (utxosChanged) {
        this.utxos = this.utxos.slice();
      }
    }

    return true;
  }

  confirmTransaction(transaction: Transaction): void {
    // update utxos in-place
    if (this.utxos != null) {
      let utxosChanged = false;
      for (const vin of transaction.vin) {
        if (vin.prevout?.scriptpubkey_address === this.address.address) {
          const utxoIndex = this.utxos.findIndex((utxo) => utxo.txid === vin.txid && utxo.vout === vin.vout);
          if (utxoIndex !== -1) {
            this.utxos[utxoIndex].status = JSON.parse(JSON.stringify(transaction.status));
            utxosChanged = true;
          }
        }
      }
      for (const [index, vout] of transaction.vout.entries()) {
        if (vout.scriptpubkey_address === this.address.address) {
          const utxoIndex = this.utxos.findIndex((utxo) => utxo.txid === transaction.txid && utxo.vout === index);
          if (utxoIndex !== -1) {
            this.utxos[utxoIndex].status = JSON.parse(JSON.stringify(transaction.status));
            utxosChanged = true;
          }
        }
      }
      if (utxosChanged) {
        this.utxos = this.utxos.slice();
      }
    }
  }

  loadMore(): void {
    // HACK -- Ordpool: paged history has no infinite scroll
    if (this.pagingActive) {
      return;
    }
    if (this.isLoadingTransactions || this.fullyLoaded) {
      return;
    }
    this.isLoadingTransactions = true;
    this.retryLoadMore = false;
    (this.address.is_pubkey
    ? this.electrsApiService.getScriptHashTransactions$((this.address.address.length === 66 ? '21' : '41') + this.address.address + 'ac', this.lastTransactionTxId)
    : this.electrsApiService.getAddressTransactions$(this.address.address, this.lastTransactionTxId))
      .subscribe((transactions: Transaction[]) => {
        if (transactions && transactions.length) {
          this.lastTransactionTxId = transactions[transactions.length - 1].txid;
          this.transactions = this.transactions.concat(transactions);
        } else {
          this.fullyLoaded = true;
        }
        this.isLoadingTransactions = false;
      },
      (error) => {
        this.isLoadingTransactions = false;
        this.retryLoadMore = true;
        // In the unlikely event of the txid wasn't found in the mempool anymore and we must reload the page.
        if (error.status === 422) {
          window.location.reload();
        }
      });
  }

  // HACK -- Ordpool: the "Try again" button of the error state.
  retryAfterError(): void {
    this.reload$.next();
  }

  // HACK -- Ordpool: numbered paging of the history (ORDPOOL_ADDRESS_PAGING).
  get pagingActive(): boolean {
    return this.pagingEnabled && !this.pagingFallback;
  }

  /** "Try again" of a paging notice or error: loads the same page again. */
  retryPage(): void {
    this.pageReload$.next();
  }

  /**
   * One page: the confirmed rows from `/txs/chain`, plus on the first page
   * newest first the unconfirmed part from `/txs/mempool` (a pubkey by its
   * scripthash) with its first-seen times.
   */
  private loadPage$(address: Address, state: PagingState): Observable<PageOutcome> {
    const request = planPageRequest(state, this.pageSize);
    const page = { order: request.order, limit: request.limit, offset: request.offset };
    const script = address.is_pubkey ? (address.address.length === 66 ? '21' : '41') + address.address + 'ac' : null;
    const chain$ = script
      ? this.electrsApiService.getScriptHashChainTransactions$(script, page)
      : this.electrsApiService.getAddressChainTransactions$(address.address, page);
    const unconfirmed$ = () => script
      ? this.electrsApiService.getScriptHashMempoolTransactions$(script)
      : this.electrsApiService.getAddressMempoolTransactions$(address.address);
    const mempool$ = request.withMempool
      ? unconfirmed$().pipe(
          switchMap((mempool) => mempool.length
            ? this.apiService.getTransactionTimes$(mempool.map((tx) => tx.txid)).pipe(
                map((times) => {
                  mempool.forEach((tx, i) => tx.firstSeen = times[i]);
                  return mempool.slice().sort((a, b) => b.firstSeen - a.firstSeen);
                }))
            : of(mempool)))
      : of([] as Transaction[]);
    return forkJoin([chain$, mempool$]).pipe(
      map(([chain, mempool]): PageOutcome => {
        const mismatch = checkChainPage(chain, request) ?? checkMempoolPart(mempool);
        if (mismatch) {
          return { problem: { kind: 'error', status: null, detail: mismatch } };
        }
        return { rows: chain, mempool };
      }),
      catchError((err) => of({ problem: classifyPagingError(err) })),
    );
  }

  private applyPage(outcome: PageOutcome): void {
    if ('problem' in outcome) {
      if (outcome.problem.kind === 'fallback') {
        this.pagingFallback = true;
        this.reload$.next();
        return;
      }
      this.pagingProblem = outcome.problem;
      this.isLoadingTransactions = false;
      return;
    }
    this.pageLoaded = true;
    this.transactions = [...outcome.mempool, ...outcome.rows];
    this.isLoadingTransactions = false;

    const addressVin: Vin[] = [];
    const vinIds: string[] = [];
    for (const tx of this.transactions) {
      tx.vin.forEach((v, index) => {
        if (v.prevout?.scriptpubkey_address === this.address.address) {
          addressVin.push(v);
          vinIds.push(`${tx.txid}:${index}`);
        }
      });
    }
    this.addressTypeInfo.processInputs(addressVin, vinIds);
    if (this.addressTypeInfo.type === 'v1_p2tr' && !this.addressTypeInfo.tapscript) {
      this.setTapTreeIncomplete(true);
    }
    this.addressTypeInfo = this.addressTypeInfo.clone();
    this.setBalancePeriod(this.showBalancePeriod() ? '1m' : 'all');
  }

  updateChainStats(): void {
    this.chainStats = new AddressStats(this.address.chain_stats, this.address.address);
    this.mempoolStats = new AddressStats(this.address.mempool_stats, this.address.address);
  }

  setBalancePeriod(period: 'all' | '1m'): boolean {
    this.balancePeriod = period;
    return false;
  }

  showBalancePeriod(): boolean {
    return this.transactions?.length && (
      !this.transactions[0].status?.confirmed
      || this.transactions[0].status.block_time > (this.now - (60 * 60 * 24 * 30))
    );
  }

  sanitizeFormControl(controlName: string): string {
    const control = this.psbtForm?.get(controlName);
    const sanitized = (control?.value || '').trim();
    if (control && control.value !== sanitized) {
      control.setValue(sanitized, { emitEvent: false });
    }
    return sanitized;
  }

  submitPsbt(): void {
    if (this.psbtForm && this.tapTreeIncomplete) {
      if (this.taprootFragment) { // If pending fragment, apply it first
        const fragment = this.taprootFragment;
        this.taprootFragment = undefined;

        const patch = {};
        ['psbt', 'tapleaf', 'taptree', 'ikey'].forEach((key) => {
          const value = fragment.get(key);
          if (value) {
            patch[key] = value;
          }
        });

        if (Object.keys(patch).length) {
          this.psbtForm.patchValue(patch, { emitEvent: false });
        }
      }

      try {
        const psbt = this.sanitizeFormControl('psbt');
        const tapleavesRaw = this.sanitizeFormControl('tapleaf');
        const taptree = this.sanitizeFormControl('taptree');
        const internalKey = this.sanitizeFormControl('ikey');
        const tapleaves = tapleavesRaw ? tapleavesRaw.split(',').map((leaf) => leaf.trim()).filter(Boolean) : [];

        const hasInput = !!(psbt || tapleaves.length || taptree);
        if (!hasInput) {
          this.psbtError = undefined;
          return;
        }

        const psbtBuffer = psbt ? convertTextToBuffer(psbt) : undefined;
        const tapleafRecords = tapleaves.reduce((records, leaf) => {
          const parts = leaf.split(':');
          if (parts.length !== 2 || !parts[0] || !parts[1]) {
            throw new Error('Tapleaves must be in the format "<control block>:<script><leaf version>" separated by commas');
          }
          records.push({
            keyData: convertTextToBuffer(parts[0]),
            value: convertTextToBuffer(parts[1]),
          });
          return records;
        }, [] as PsbtKeyValue[]);
        const taptreeBuffer = taptree ? convertTextToBuffer(taptree) : undefined;
        const internalKeyBuffer = internalKey ? convertTextToBuffer(internalKey) : undefined;

        const leaves = extractTapLeaves(psbtBuffer, tapleafRecords, taptreeBuffer, internalKeyBuffer);
        fillTapTree(this.addressTypeInfo, leaves);
        this.addressTypeInfo = this.addressTypeInfo.clone();
        this.psbtForm?.reset({ psbt: '', tapleaf: '', taptree: '', ikey: '' });
        this.psbtError = undefined;
      } catch (error) {
        this.taprootPsbtExpanded = true;
        if (error instanceof Error) {
          this.psbtError = error.message;
        } else {
          this.psbtError = 'An error occurred while processing taproot data';
        }
      }
    }
  }

  setTapTreeIncomplete(incomplete: boolean): void {
    if (!incomplete) {
      this.taprootPsbtExpanded = false;
    }
    this.tapTreeIncomplete = incomplete;
    if (this.taprootFragment) {
      this.submitPsbt();
    }
  }

  showTaprootPsbtButton(): boolean {
    const isBitcoin = this.stateService.network !== 'liquid' && this.stateService.network !== 'liquidtestnet';
    return this.addressTypeInfo?.type === 'v1_p2tr' && isBitcoin && this.tapTreeIncomplete;
  }

  @HostListener('window:resize', ['$event'])
  onResize(): void {
    this.isMobile = window.innerWidth < 768;
  }

  private updateAccelerationSubscription(): void {
    if (this.stateService.env.ACCELERATOR_BUTTON && this.network === '') {
      if (!this.accelerationsSubscription) {
        this.websocketService.ensureTrackAccelerations();
        this.acceleratedTxids = new Set();
        this.accelerationsSubscription = this.stateService.accelerations$.subscribe((delta) => {
          if (!this.acceleratedTxids) {
            this.acceleratedTxids = new Set();
          }
          if (delta.reset) {
            this.acceleratedTxids.clear();
          } else {
            for (const txid of delta.removed) {
              this.acceleratedTxids.delete(txid);
            }
          }
          for (const acceleration of delta.added) {
            this.acceleratedTxids.add(acceleration.txid);
          }
        });
      }
    } else {
      this.accelerationsSubscription?.unsubscribe();
      this.accelerationsSubscription = null;
      this.acceleratedTxids = null;
    }
  }

  ngOnDestroy(): void {
    this.mainSubscription.unsubscribe();
    this.pagingSubscription?.unsubscribe(); // HACK -- Ordpool: address paging
    this.mempoolTxSubscription.unsubscribe();
    this.mempoolRemovedTxSubscription.unsubscribe();
    this.blockTxSubscription.unsubscribe();
    this.websocketService.stopTrackingAddress();
    this.fragmentSubscription?.unsubscribe();
    this.networkChangeSubscription?.unsubscribe();
    this.accelerationsSubscription?.unsubscribe();
    this.websocketService.stopTrackAccelerations();
  }
}
