import { Cat21MintComponent } from './components/_ordpool/cat21-mint/cat21-mint.component';
import { InscribeMintComponent } from './components/_ordpool/inscribe-mint/inscribe-mint.component';
import { OpenTimestampsComponent } from './components/_ordpool/open-timestamps/open-timestamps.component';


export const extraOrdpoolRoutes = [
  {
    path: 'cat21-mint',
    component: Cat21MintComponent,
  },
  {
    path: 'inscribe',
    component: InscribeMintComponent,
  },
  // Loaded only when opened: the page brings the chart library with it.
  {
    path: 'ordpool-stats/:type/:interval/:aggregation',
    loadComponent: () => import('./components/_ordpool/ordpool-stats/ordpool-stats.component').then((m) => m.OrdpoolStatsComponent),
  },
  {
    path: 'open-timestamps',
    component: OpenTimestampsComponent,
  },
  // Loaded only when opened: the article behind the "?" beside every block drawing.
  {
    path: 'block-layout',
    loadComponent: () => import('./components/_ordpool/block-layout-article/block-layout-article.component').then((m) => m.BlockLayoutArticleComponent),
  },
  // Test bench for the block graph's hover tooltip: not linked, noindex,
  // loaded only when opened (e2e/tooltip measures it).
  {
    path: 'dev/tooltip-bench',
    loadComponent: () => import('./components/_ordpool/tooltip-bench/tooltip-bench.component').then((m) => m.TooltipBenchComponent),
  },
];