import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { logTxSize } from 'ordpool-parser';
import { SeoService } from '@app/services/seo.service';
import { defaultEnv, StateService } from '@app/services/state.service';
import { BlockLayoutArticleComponent } from './block-layout-article.component';

const seo = { setTitle: jest.fn(), setDescription: jest.fn(), resetTitle: jest.fn(), resetDescription: jest.fn() };

function render() {
  TestBed.configureTestingModule({
    imports: [BlockLayoutArticleComponent],
    providers: [
      provideRouter([]),
      { provide: SeoService, useValue: seo },
      { provide: StateService, useValue: { env: { ...defaultEnv }, network: '' } },
    ],
  });
  const fixture = TestBed.createComponent(BlockLayoutArticleComponent);
  fixture.detectChanges();
  return { fixture, root: fixture.nativeElement as HTMLElement };
}

describe('BlockLayoutArticleComponent', () => {
  it('links the block and the two transactions of its example', () => {
    const hrefs = [...render().root.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual([
      '/block/981079',
      '/tx/0c0a838a539abfbb47449388932d9477f879cfbae184ba2b66b4428acfe3cc83',
      '/tx/862c997d972065dbc4446902a5dc8ca4d1795820a7a86688ba0473ea0ae113b9',
    ]);
  });

  it('names the bitmap sizes the parser draws', () => {
    const { fixture, root } = render();
    expect(root.querySelectorAll('[data-testid="bitmap-sizes"] tbody tr')).toHaveLength(6);
    for (const { upTo, edge } of fixture.componentInstance.bitmapSizes) {
      const sats = Math.round(upTo * 100_000_000);
      expect([upTo, logTxSize(sats), logTxSize(sats + 1)]).toEqual([upTo, edge, edge + 1]);
    }
  });

  it('writes heights ungrouped, counts with no-break spaces and rates as every page does', () => {
    const { root } = render();
    const text = (root.textContent as string).replace(/[ \n]+/g, ' ');
    expect(text).toContain('Block 981079 shows a package');
    expect(text).toContain('pays 2011\u00a0sat/vB. Together they pay 1120\u00a0sat/vB.');
    expect(text).toContain('from 981063 to 981206 (21 and 22 December 2026), 27\u00a0013 of 623\u00a0994 transactions');
    expect([...root.querySelectorAll('[data-testid="bitmap-sizes"] tbody td:first-child')].map((td) => td.textContent))
      .toEqual(['0.01', '0.1', '1', '10', '100', '1\u00a0000'].map((n) => `${n}\u00a0BTC`));
  });

  it('sets the page title and description, and gives them back on leaving', () => {
    const { fixture } = render();
    expect(seo.setTitle).toHaveBeenCalledWith('How a block is laid out');
    expect(seo.setDescription).toHaveBeenCalledWith(expect.stringContaining('Block order, fee rate or bitmap'));
    fixture.destroy();
    expect(seo.resetTitle).toHaveBeenCalled();
    expect(seo.resetDescription).toHaveBeenCalled();
  });
});
