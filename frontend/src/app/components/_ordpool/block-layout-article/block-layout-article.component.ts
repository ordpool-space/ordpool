import { ChangeDetectionStrategy, Component, inject, OnDestroy, OnInit } from '@angular/core';
import { RouterLink } from '@angular/router';
import { SeoService } from '@app/services/seo.service';
import { StateService } from '@app/services/state.service';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { BlockLayoutDemoComponent } from './block-layout-demo.component';

/**
 * The article behind the "?" beside every block drawing: how the three
 * layouts place a block's transactions, and why (docs/block-visualisation-concept.md).
 *
 * Its figures describe a closed range of mined blocks, 981,063 to 981,206,
 * and never change. Source: `/api/v1/block/<hash>/summary` of our own backend,
 * coinbase left out, fee rate = fee / vsize rounded up to whole vbytes. A
 * transaction counts when its rate is more than 1.1 times that of the one
 * directly before it.
 */
@Component({
  selector: 'app-block-layout-article',
  standalone: true,
  imports: [RouterLink, BlockLayoutDemoComponent],
  templateUrl: './block-layout-article.component.html',
  styleUrls: ['./block-layout-article.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BlockLayoutArticleComponent implements OnInit, OnDestroy {
  private readonly seo = inject(SeoService);
  private readonly relativeUrl = new RelativeUrlPipe(inject(StateService));

  /** The article's example: a parent paid for by the transaction right after it. */
  readonly parent = '0c0a838a539abfbb47449388932d9477f879cfbae184ba2b66b4428acfe3cc83';
  readonly child = '862c997d972065dbc4446902a5dc8ca4d1795820a7a86688ba0473ea0ae113b9';
  readonly blockUrl = this.relativeUrl.transform('/block/981079');
  readonly parentUrl = this.relativeUrl.transform(`/tx/${this.parent}`);
  readonly childUrl = this.relativeUrl.transform(`/tx/${this.child}`);

  /** Edge of a bitmap square by the value moved (`logTxSize` in ordpool-parser). */
  readonly bitmapSizes: { upTo: string; edge: number }[] = [
    { upTo: '0.01 BTC', edge: 1 },
    { upTo: '0.1 BTC', edge: 2 },
    { upTo: '1 BTC', edge: 3 },
    { upTo: '10 BTC', edge: 4 },
    { upTo: '100 BTC', edge: 5 },
    { upTo: '1,000 BTC', edge: 6 },
  ];

  ngOnInit(): void {
    this.seo.setTitle('How a block is laid out');
    this.seo.setDescription('Block order, fee rate or bitmap: how Ordpool places the transactions of a Bitcoin block, and what the position says about inscription and cat numbers.');
  }

  ngOnDestroy(): void {
    this.seo.resetTitle();
    this.seo.resetDescription();
  }
}
