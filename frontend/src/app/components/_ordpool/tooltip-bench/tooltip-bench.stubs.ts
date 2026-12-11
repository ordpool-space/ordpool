import { HttpErrorResponse } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { parseOrdJson } from 'ordpool-sdk';
import { Observable, of, throwError } from 'rxjs';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { OrdApiRune, OrdApiService } from '@app/services/ordinals/ord-api.service';
import { Transaction } from '@interfaces/electrs.interface';

/** src/resources/tooltip-bench/ord.json (scripts/tooltip-bench-fixtures.mjs --capture-ord). */
export interface BenchOrdCapture {
  source: string;
  /** Raw `/rune/<id>` answers, keyed by id. */
  rune: Record<string, { status: number; body: string }>;
  /** `/tx/<txid>` `etching`, keyed by txid. */
  txEtching: Record<string, string | null>;
  blockheight: number;
}

const notFound = (url: string) => new HttpErrorResponse({ status: 404, statusText: 'Not Found', url });

/**
 * OrdApiService for the bench: the three reads that go to ord answer from the
 * captured answers of our ord instance; everything built on them (rune
 * details, the 404 that means "no such rune") is the real service code.
 */
@Injectable()
export class BenchOrdApiService extends OrdApiService {
  capture: BenchOrdCapture = { source: '', rune: {}, txEtching: {}, blockheight: 0 };

  override getRuneById(blockHeight: number, transactionNumber: number): Observable<OrdApiRune> {
    const a = this.capture.rune[`${blockHeight}:${transactionNumber}`];
    return a && a.status === 200 ? of(parseOrdJson(a.body) as OrdApiRune) : throwError(() => notFound(`/rune/${blockHeight}:${transactionNumber}`));
  }

  override getTxEtching(txid: string): Observable<string | null> {
    return of(this.capture.txEtching[txid] ?? null);
  }

  override getIndexedHeight(): Observable<number> {
    return of(this.capture.blockheight);
  }
}

/** ElectrsApiService for the bench: a transaction is the captured one of its case, any other is 404. */
@Injectable()
export class BenchElectrsApiService extends ElectrsApiService {
  readonly txs = new Map<string, Transaction>();

  override getTransaction$(txId: string): Observable<Transaction> {
    const tx = this.txs.get(txId);
    return tx ? of(tx) : throwError(() => notFound(`/api/tx/${txId}`));
  }
}
