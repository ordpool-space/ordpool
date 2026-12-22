import { NgModule } from '@angular/core';
import { RouterModule, Routes } from '@angular/router';
import { TransactionPreviewComponent } from '@components/transaction/transaction-preview.component';
import { BlockPreviewComponent } from '@components/block/block-preview.component';
import { AddressPreviewComponent } from '@components/address/address-preview.component';
// HACK -- Ordpool: wallet route switched off below.
// import { WalletPreviewComponent } from '@components/wallet/wallet-preview.component';
import { PoolPreviewComponent } from '@components/pool/pool-preview.component';
import { MasterPagePreviewComponent } from '@components/master-page-preview/master-page-preview.component';

const routes: Routes = [
  {
    path: '',
    component: MasterPagePreviewComponent,
    children: [
      {
        path: 'block/:id',
        component: BlockPreviewComponent
      },
      {
        path: 'address/:id',
        children: [],
        component: AddressPreviewComponent
      },
      /* HACK -- Ordpool: the wallet page needs mempool.space's wallet service and the multi-address Esplora join, neither of which we serve.
      {
        path: 'scripthash/:id',
        children: [],
        component: AddressPreviewComponent
      },
      {
        path: 'wallet/:wallet',
        children: [],
        component: WalletPreviewComponent
      },
      */
      {
        path: 'tx/:id',
        children: [],
        component: TransactionPreviewComponent
      },
      /* HACK -- Ordpool: the pool detail API is switched off (410 Gone), so the pool preview has no data.
      {
        path: 'mining/pool/:slug',
        component: PoolPreviewComponent
      },
      */
      {
        path: 'lightning',
        loadChildren: () => import('@app/lightning/lightning-previews.module').then(m => m.LightningPreviewsModule),
        data: { preload: true },
      },
    ],
  }
];

@NgModule({
  imports: [RouterModule.forChild(routes)],
  exports: [RouterModule]
})
export class PreviewsRoutingModule { }
