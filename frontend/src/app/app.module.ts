import { BrowserModule } from '@angular/platform-browser';
import { inject, ModuleWithProviders, NgModule } from '@angular/core';
import { HTTP_INTERCEPTORS, provideHttpClient, withInterceptorsFromDi } from '@angular/common/http';
import { BrowserAnimationsModule } from '@angular/platform-browser/animations';
import { ZONE_SERVICE } from '@app/injection-tokens';
import { AppRoutingModule } from './app-routing.module';
import { AppComponent } from '@components/app/app.component';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { OrdApiService } from '@app/services/ord-api.service';
import { StateService } from '@app/services/state.service';
import { CacheService } from '@app/services/cache.service';
import { PriceService } from '@app/services/price.service';
import { EnterpriseService } from '@app/services/enterprise.service';
import { WebsocketService } from '@app/services/websocket.service';
import { AudioService } from '@app/services/audio.service';
import { PreloadService } from '@app/services/preload.service';
import { SeoService } from '@app/services/seo.service';
import { OpenGraphService } from '@app/services/opengraph.service';
import { ZoneService } from '@app/services/zone-shim.service';
import { SharedModule } from '@app/shared/shared.module';
import { StorageService } from '@app/services/storage.service';
import { HttpCacheInterceptor } from '@app/services/http-cache.interceptor';
import { LanguageService } from '@app/services/language.service';
import { ThemeService } from '@app/services/theme.service';
import { TimeService } from '@app/services/time.service';
import { FiatShortenerPipe } from '@app/shared/pipes/fiat-shortener.pipe';
import { FiatCurrencyPipe } from '@app/shared/pipes/fiat-currency.pipe';
import { ShortenStringPipe } from '@app/shared/pipes/shorten-string-pipe/shorten-string.pipe';
import { CapAddressPipe } from '@app/shared/pipes/cap-address-pipe/cap-address-pipe';
import { AppPreloadingStrategy } from '@app/app.preloading-strategy';
import { ServicesApiServices } from '@app/services/services-api.service';
import { AnalyticsService } from '@app/services/analytics.service';
import { DatePipe } from '@angular/common';
import { HttpRetryInterceptor } from '@app/services/http-retry.interceptor';
import { DigitalArtifactsFetcherService } from '@app/services/ordinals/digital-artifacts-fetcher.service';
import { BlockchainApiService } from '@app/services/ordinals/blockchain-api.service';
import { Cat21ApiService, Cat21SdkConfig, Cat21Service, UtxoContentScanner, WalletService, Network } from 'ordpool-sdk';
import { cat21Config, bitcoinNetwork, contentScanFor } from '@app/services/ordinals/sdk-tokens';
import { environment } from '@environments/environment';
import { BlockstreamApiService } from '@app/services/ordinals/blockstream-api.service';
import { OrdpoolStatsComponent } from '@components/_ordpool/ordpool-stats/ordpool-stats.component';

import { HIGHLIGHT_OPTIONS } from 'ngx-highlightjs';

const providers = [
  ElectrsApiService,
  OrdApiService,
  StateService,
  CacheService,
  PriceService,
  WebsocketService,
  AudioService,
  SeoService,
  OpenGraphService,
  StorageService,
  EnterpriseService,
  LanguageService,
  ThemeService,
  TimeService,
  ShortenStringPipe,
  FiatShortenerPipe,
  FiatCurrencyPipe,
  CapAddressPipe,
  AppPreloadingStrategy,
  ServicesApiServices,
  PreloadService,
  AnalyticsService,
  { provide: HTTP_INTERCEPTORS, useClass: HttpCacheInterceptor, multi: true },
  { provide: ZONE_SERVICE, useClass: ZoneService },
  DigitalArtifactsFetcherService,
  BlockchainApiService,
  // HACK -- Ordpool: bridge the SDK's framework-agnostic tokens to
  // the frontend's mempool-flavoured StorageService and to the Angular
  // environment. The Cat21Service / WalletService / Cat21ApiService
  // classes themselves live in ordpool-sdk; only the bridging is local.
  { provide: bitcoinNetwork, useValue: Network.Mainnet },
  // A factory, not a value: `contentScan` follows `bitcoinNetwork`, which the
  // regtest e2e builds switch to Network.Regtest.
  { provide: cat21Config, useFactory: (): Cat21SdkConfig => ({
    mempoolApiUrl: environment.apiBaseUrl,
    cat21ApiUrl: environment.cat21BaseUrl,
    // Our ord instance (first entry, ord.ordpool.space) for the
    // UtxoContentScanner. The scanner needs a single base, not a fallback
    // chain: it feeds a spending decision, so it reads only an instance we
    // operate.
    ordApiUrl: environment.ordBaseUrls[0],
    cat21OrdApiUrl: environment.cat21OrdBaseUrl,
    contentScan: contentScanFor(inject(bitcoinNetwork)),
  }) },
  // The SDK's stateful classes are plain (no @Injectable) — ordpool
  // registers them here as root singletons, constructing each with the
  // tokens above. StorageService structurally satisfies the SDK's
  // StorageLike (getValue/setValue/removeItem). Call sites keep
  // injecting the classes as before.
  { provide: Cat21ApiService, useFactory: () => new Cat21ApiService(inject(cat21Config)) },
  { provide: UtxoContentScanner, useFactory: () => new UtxoContentScanner(inject(cat21Config)) },
  { provide: WalletService, useFactory: () => new WalletService({ storage: inject(StorageService), network: inject(bitcoinNetwork) }) },
  BlockstreamApiService,
  { provide: Cat21Service, useFactory: () => new Cat21Service(inject(cat21Config), inject(bitcoinNetwork)) },
  // HACK -- HttpRetryInterceptor
  { provide: HTTP_INTERCEPTORS, useClass: HttpRetryInterceptor, multi: true },
  { provide: HIGHLIGHT_OPTIONS,
    useValue: {
      coreLibraryLoader: () => import('highlight.js/lib/core'),
      languages: {
        json: () => import('highlight.js/lib/languages/json'),
        yaml: () => import('highlight.js/lib/languages/yaml'),
      },
    }
  }
];

@NgModule({
  declarations: [
    AppComponent,
  ],
  bootstrap: [AppComponent], imports: [BrowserModule,
    AppRoutingModule,
    BrowserAnimationsModule,
    SharedModule,
    OrdpoolStatsComponent, // HACK -- Ordpool stats
  ],
  providers: [
    provideHttpClient(withInterceptorsFromDi()),
    DatePipe,
    ...providers
  ]
})
export class AppModule { }

@NgModule({})
export class MempoolSharedModule {
  static forRoot(): ModuleWithProviders<MempoolSharedModule> {
    return {
      ngModule: AppModule,
      providers: providers
    };
  }
}
