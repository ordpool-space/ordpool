// The chart options need neither ECharts (raw ESM, which Jest does not load)
// nor the modules of the template.
jest.mock('../../../graphs/echarts', () => ({ echarts: {} }));
jest.mock('../../../graphs/graphs.module', () => ({ GraphsModule: class {} }));
jest.mock('../../../shared/shared.module', () => ({ SharedModule: class {} }));

import { ChartType } from '../../../../../../backend/src/api/explorer/_ordpool/ordpool-statistics-interface';
import { OrdpoolStatsComponent } from './ordpool-stats.component';

/** WCAG relative luminance of a #rrggbb color. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const PAGE_BACKGROUND = '#11131f';

describe('OrdpoolStatsComponent chart options', () => {
  // getChartOptions reads nothing of the component but isMobile()
  const options = (type: ChartType): any =>
    OrdpoolStatsComponent.prototype.getChartOptions.call({ isMobile: () => false }, type, []);

  it('colors every series so that its line stands out from the page', () => {
    const { color, series } = options('fees');
    expect(series).toHaveLength(6);
    expect(color.length).toBeGreaterThanOrEqual(series.length);
    expect(new Set(color).size).toBe(color.length);
    // 3:1 is WCAG's minimum for graphical objects
    expect(color.filter((c: string) => contrast(c, PAGE_BACKGROUND) < 3)).toEqual([]);
  });

  it('colors the labels of both axes', () => {
    const { xAxis, yAxis } = options('fees');
    expect([xAxis.axisLabel.color, yAxis.axisLabel.color]).toEqual(['#6E7079', '#6E7079']);
  });
});
