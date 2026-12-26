import { FeeDistributionGraphComponent } from './fee-distribution-graph.component';

describe('FeeDistributionGraphComponent', () => {
  it('bounds the echarts canvas height, so the SVG cannot be drawn at the unbounded 400 default and overflow its host box onto the row beneath (where it would swallow taps on the "Block order" help link at mobile width)', () => {
    const component = new FeeDistributionGraphComponent({} as never, { transform: () => '' } as never);
    const height = (component.mempoolVsizeFeesInitOptions as { height?: unknown }).height;
    expect(typeof height).toBe('number');
    expect(height as number).toBeGreaterThan(0);
    expect(height as number).toBeLessThan(400);
  });
});
