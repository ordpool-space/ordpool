import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { GraphsRoutingModule } from './graphs.routing.module';

// The graph components import echarts as ESM, which this jest setup does not
// transform; no component is created here, so the module is replaced.
jest.mock('./echarts', () => ({ echarts: {} }));

/**
 * The mempool statistics graph has no data on ordpool (the backend runs with
 * STATISTICS.ENABLED false), so its URL and the /graphs default land on the
 * next block. The test has no router outlet, so the router resolves the
 * redirects without creating any page component.
 */
describe('graphs routing on ordpool', () => {
  async function landsOn(url: string): Promise<string> {
    TestBed.configureTestingModule({
      imports: [GraphsRoutingModule],
      providers: [provideRouter([])],
    });
    const router = TestBed.inject(Router);
    await router.navigateByUrl(url);
    return router.url;
  }

  it('sends /graphs/mempool to the next block', async () => {
    expect(await landsOn('/graphs/mempool')).toBe('/mempool-block/0');
  });

  it('sends /graphs to the next block', async () => {
    expect(await landsOn('/graphs')).toBe('/mempool-block/0');
  });

  it('keeps the other graphs', async () => {
    expect(await landsOn('/graphs/mining/block-fee-rates')).toBe('/graphs/mining/block-fee-rates');
  });
});
