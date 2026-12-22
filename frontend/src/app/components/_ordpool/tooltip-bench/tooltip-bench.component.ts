import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, OnInit, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Meta } from '@angular/platform-browser';
import { DigitalArtifact } from 'ordpool-parser';
import { NEVER, Observable, of, throwError } from 'rxjs';
import { DigitalArtifactsFetcherService } from '@app/services/ordinals/digital-artifacts-fetcher.service';
import { SharedModule } from '@app/shared/shared.module';
import { TransactionFilters } from '@app/shared/filters.utils';
import { BenchCase, BenchFixture, caseFromFixture, longNameEdictsCase, syntheticCases } from './tooltip-bench.cases';
import { BenchElectrsApiService, BenchOrdApiService, BenchOrdCapture } from './tooltip-bench.stubs';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { OrdApiService } from '@app/services/ordinals/ord-api.service';
import { forkJoin } from 'rxjs';

/**
 * The artifacts of the bench's cases, in place of the fetcher that loads a
 * transaction from the API: the bench shows fixed transactions and reaches no
 * host.
 */
class BenchArtifactsFetcher {
  readonly byTxid = new Map<string, BenchCase['artifacts']>();

  fetchArtifacts(txid: string): Observable<DigitalArtifact[]> {
    const a = this.byTxid.get(txid);
    if (!a || a.kind === 'loading') { return NEVER; }
    if (a.kind === 'error') { return throwError(() => new Error('bench: artifacts failed')); }
    return of(a.artifacts);
  }
}

/** The 3x3 cursor positions of the placement section, as fractions of the viewport. */
const PLACEMENTS: Array<{ id: string; fx: number; fy: number }> = [
  { id: 'top-left', fx: 0.05, fy: 0.08 }, { id: 'top', fx: 0.5, fy: 0.08 }, { id: 'top-right', fx: 0.95, fy: 0.08 },
  { id: 'left', fx: 0.05, fy: 0.5 }, { id: 'center', fx: 0.5, fy: 0.5 }, { id: 'right', fx: 0.95, fy: 0.5 },
  { id: 'bottom-left', fx: 0.05, fy: 0.92 }, { id: 'bottom', fx: 0.5, fy: 0.92 }, { id: 'bottom-right', fx: 0.95, fy: 0.92 },
];

/**
 * HACK -- Ordpool: test bench for the block-overview hover tooltip, at
 * /dev/tooltip-bench (not linked, noindex). Every case renders the real
 * tooltip component with a real captured transaction and its artifacts parsed
 * by the real parser, plus the states no capture covers. The content section
 * shows each tooltip in the page flow; the placement section shows one tooltip
 * the way the block graph does (fixed, against a cursor), driven by
 * `?place=<case>&at=<position>`. The E2E specs in e2e/tooltip measure both at
 * phone, tablet and desktop width.
 */
@Component({
  selector: 'app-tooltip-bench',
  standalone: true,
  imports: [CommonModule, SharedModule],
  templateUrl: './tooltip-bench.component.html',
  styleUrls: ['./tooltip-bench.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // The tooltip and the artifact viewers read through these; the bench answers
  // from captured fixtures and reaches no host.
  providers: [
    { provide: DigitalArtifactsFetcherService, useClass: BenchArtifactsFetcher },
    { provide: OrdApiService, useClass: BenchOrdApiService },
    { provide: ElectrsApiService, useClass: BenchElectrsApiService },
  ],
})
export class TooltipBenchComponent implements OnInit {
  private http = inject(HttpClient);
  private route = inject(ActivatedRoute);
  private meta = inject(Meta);
  private fetcher = inject(DigitalArtifactsFetcherService) as unknown as BenchArtifactsFetcher;
  private ord = inject(OrdApiService) as BenchOrdApiService;
  private electrs = inject(ElectrsApiService) as BenchElectrsApiService;

  readonly cases = signal<BenchCase[]>([]);
  readonly error = signal<string | null>(null);
  readonly placements = PLACEMENTS;
  /** A block inside every flag's window (ORDPOOL_FLAG_WINDOWS), so each case shows all its tags. */
  readonly blockHeight = 908_100;

  /** The placement section's case and cursor (viewport px), from the query string. */
  readonly placed = signal<{ c: BenchCase; at: string; cursor: { x: number; y: number } } | null>(null);

  ngOnInit(): void {
    this.meta.updateTag({ name: 'robots', content: 'noindex, nofollow' });
    const tooltipFlags = Object.values(TransactionFilters).filter((f) => f?.tooltip).map((f) => f.flag);
    forkJoin([
      this.http.get<{ cases: BenchFixture[] }>('/resources/tooltip-bench/txs.json'),
      this.http.get<BenchOrdCapture>('/resources/tooltip-bench/ord.json'),
      this.http.get<{ txs: Record<string, any> }>('/resources/tooltip-bench/delegates.json'),
    ]).subscribe({
      next: ([data, ord, delegates]) => {
        this.ord.capture = ord;
        for (const f of data.cases) { this.electrs.txs.set(f.tx.txid, f.tx); }
        for (const [txid, tx] of Object.entries(delegates.txs)) { this.electrs.txs.set(txid, tx); }
        const fromFixtures = data.cases.map(caseFromFixture);
        const reservedId = JSON.parse((ord as any).reservedRune.body).id as string;
        const edicts = data.cases.find((f) => f.id === '795e09306dba');
        const all = [
          ...fromFixtures,
          ...(edicts ? [longNameEdictsCase(edicts, reservedId)] : []),
          ...syntheticCases(tooltipFlags),
        ];
        for (const c of all) { this.fetcher.byTxid.set(c.tx.txid, c.artifacts); }
        this.cases.set(all);
        this.route.queryParamMap.subscribe((q) => this.place(q.get('place'), q.get('at')));
      },
      error: (e) => this.error.set(`Fixtures failed to load: ${e?.message ?? e}`),
    });
  }

  private place(caseId: string | null, at: string | null): void {
    const c = this.cases().find((x) => x.id === caseId);
    const p = PLACEMENTS.find((x) => x.id === at) ?? PLACEMENTS[4];
    if (!c) { this.placed.set(null); return; }
    this.placed.set({ c, at: p.id, cursor: { x: Math.round(window.innerWidth * p.fx), y: Math.round(window.innerHeight * p.fy) } });
  }
}
