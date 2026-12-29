import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { NgbCollapseModule, NgbTypeaheadModule, NgbNavModule, NgbTooltipModule, NgbPaginationModule, NgbDropdownModule, NgbDatepickerModule, NgbModalModule, NgbPopoverModule } from '@ng-bootstrap/ng-bootstrap';
import { FontAwesomeModule, FaIconLibrary } from '@fortawesome/angular-fontawesome';
import { faFilter, faAngleDown, faAngleUp, faAngleRight, faAngleLeft, faBolt, faCogs, faDatabase, faExchangeAlt, faInfoCircle,
  faLink, faList, faSearch, faCaretUp, faCaretDown, faTachometerAlt, faThList, faTint, faClock, faAngleDoubleDown, faSortUp, faAngleDoubleUp, faChevronDown,
  faFileAlt, faRedoAlt, faArrowAltCircleRight, faExternalLinkAlt, faListUl, faDownload, faQrcode, faArrowRightArrowLeft, faArrowsRotate, faCircleLeft,
  faFastForward, faWallet, faUserClock, faWrench, faUserFriends, faQuestionCircle, faHistory, faSignOutAlt, faKey, faSuitcase, faIdCardAlt, faNetworkWired, faUserCheck,
  faCircleCheck, faUserCircle, faCheck, faRocket, faScaleBalanced, faHourglassStart, faHourglassHalf, faHourglassEnd, faWandMagicSparkles, faTimeline,
  faCircleXmark, faCalendarCheck, faMoneyBillTrendUp, faRobot, faShareNodes, faCreditCard, faMicroscope, faExclamationTriangle, faLockOpen, faAtom, faPaperclip, faAddressCard,
  faMedal, faBug, faFilePdf, faPiggyBank, faLayerGroup, faHeart, faCashRegister, faCodeFork, faCode,
  faCalendar, faPause, faPlay, faExpand, faCompress,
  // HACK -- Ordpool: icons used in upstream master-page.component.html (nav links) +
  // pool.component.html that arrived via the April 2026 upstream-mempool merge but
  // were never added to the registry. Without these, the SPA crashes at runtime with
  // "Could not find icon with iconName=<x> and prefix=fas" the moment the master-page
  // template tries to render the nav.
  faCubes, faBook, faChartArea, faFaucetDrip, faHammer, faCheckCircle, faTimesCircle,
  // HACK -- Ordpool: shield icon used by the privacy section on the OTS page.
  faShieldHalved,
  // HACK -- Ordpool: plus icon for the "Write to Bitcoin" nav dropdown trigger.
  faPlus,
  // HACK -- Ordpool: calculator icon for the BTC/Fiat Converter footer tool.
  faCalculator,
  // HACK -- Ordpool: upload icon on the /inscribe dropzones.
  faUpload,
} from '@fortawesome/free-solid-svg-icons';
import { InfiniteScrollDirective } from '@app/shared/directives/infinite-scroll.directive';
import { MenuComponent } from '@components/menu/menu.component';
import { PreviewTitleComponent } from '@components/master-page-preview/preview-title.component';
import { VbytesPipe } from '@app/shared/pipes/bytes-pipe/vbytes.pipe';
import { ShortenStringPipe } from '@app/shared/pipes/shorten-string-pipe/shorten-string.pipe';
import { CeilPipe } from '@app/shared/pipes/math-ceil/math-ceil.pipe';
import { Hex2asciiPipe } from '@app/shared/pipes/hex2ascii/hex2ascii.pipe';
import { Decimal2HexPipe } from '@app/shared/pipes/decimal2hex/decimal2hex.pipe';
import { FeeRoundingPipe } from '@app/shared/pipes/fee-rounding/fee-rounding.pipe';
import { MedianFeeRoundingPipe } from '@app/shared/pipes/fee-rounding/ordpool-median-fee-rounding.pipe';
import { BtcForceSatsPipe, BtcAmountDigitsPipe, BtcTableDigitsPipe } from '@app/shared/pipes/btc-amount/ordpool-btc-amount.pipe';
import { AsmStylerPipe } from '@app/shared/pipes/asm-styler/asm-styler.pipe';
import { AsmComponent } from '@app/shared/components/asm/asm.component';
import { AbsolutePipe } from '@app/shared/pipes/absolute/absolute.pipe';
import { RelativeUrlPipe } from '@app/shared/pipes/relative-url/relative-url.pipe';
import { ScriptpubkeyTypePipe } from '@app/shared/pipes/scriptpubkey-type-pipe/scriptpubkey-type.pipe';
import { BytesPipe } from '@app/shared/pipes/bytes-pipe/bytes.pipe';
import { WuBytesPipe } from '@app/shared/pipes/bytes-pipe/wubytes.pipe';
import { FiatCurrencyPipe } from '@app/shared/pipes/fiat-currency.pipe';
import { HttpErrorPipe } from '@app/shared/pipes/http-error-pipe/http-error.pipe';
import { BlockchainComponent } from '@components/blockchain/blockchain.component';
import { TimeComponent } from '@components/time/time.component';
import { ClipboardComponent } from '@components/clipboard/clipboard.component';
import { QrcodeComponent } from '@components/qrcode/qrcode.component';
import { FiatComponent } from '@app/fiat/fiat.component';
import { TxFeaturesComponent } from '@components/tx-features/tx-features.component';
import { TxFeeRatingComponent } from '@components/tx-fee-rating/tx-fee-rating.component';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';
import { LanguageSelectorComponent } from '@components/language-selector/language-selector.component';
import { FiatSelectorComponent } from '@components/fiat-selector/fiat-selector.component';
import { RateUnitSelectorComponent } from '@components/rate-unit-selector/rate-unit-selector.component';
import { ThemeSelectorComponent } from '@components/theme-selector/theme-selector.component';
import { AmountSelectorComponent } from '@components/amount-selector/amount-selector.component';
import { TimezoneSelectorComponent } from '@components/timezone-selector/timezone-selector.component';
import { BrowserOnlyDirective } from '@app/shared/directives/browser-only.directive';
import { ServerOnlyDirective } from '@app/shared/directives/server-only.directive';
import { ColoredPriceDirective } from '@app/shared/directives/colored-price.directive';
import { NoSanitizePipe } from '@app/shared/pipes/no-sanitize.pipe';
import { MempoolBlocksComponent } from '@components/mempool-blocks/mempool-blocks.component';
import { BlockchainBlocksComponent } from '@components/blockchain-blocks/blockchain-blocks.component';
import { AmountComponent } from '@components/amount/amount.component';
import { RouterModule } from '@angular/router';
import { CapAddressPipe } from '@app/shared/pipes/cap-address-pipe/cap-address-pipe';
import { StartComponent } from '@components/start/start.component';
import { TransactionsListComponent } from '@components/transactions-list/transactions-list.component';
import { AddressBlocksComponent } from '@components/address-blocks/address-blocks.component';
import { AddressBlockGroupHeaderComponent } from '@components/address-block-group-header/address-block-group-header.component';
import { BlockOverviewGraphComponent } from '@components/block-overview-graph/block-overview-graph.component';
import { BlockOverviewTooltipComponent } from '@components/block-overview-tooltip/block-overview-tooltip.component';
import { BlockFiltersComponent } from '@components/block-filters/block-filters.component';
import { AddressGroupComponent } from '@components/address-group/address-group.component';
import { SearchFormComponent } from '@components/search-form/search-form.component';
import { AddressLabelsComponent } from '@components/address-labels/address-labels.component';
import { FooterComponent } from '@components/footer/footer.component';
import { AssetComponent } from '@components/asset/asset.component';
import { AssetsComponent } from '@components/assets/assets.component';
import { AssetsNavComponent } from '@components/assets/assets-nav/assets-nav.component';
import { StatusViewComponent } from '@components/status-view/status-view.component';
import { ServerHealthComponent } from '@components/server-health/server-health.component';
import { ServerStatusComponent } from '@components/server-health/server-status.component';
import { FeesBoxComponent } from '@components/fees-box/fees-box.component';
import { DifficultyComponent } from '@components/difficulty/difficulty.component';
import { DifficultyTooltipComponent } from '@components/difficulty/difficulty-tooltip.component';
import { DifficultyMiningComponent } from '@components/difficulty-mining/difficulty-mining.component';
import { BalanceWidgetComponent } from '@components/balance-widget/balance-widget.component';
import { AddressTransactionsWidgetComponent } from '@components/address-transactions-widget/address-transactions-widget.component';
import { RbfTimelineComponent } from '@components/rbf-timeline/rbf-timeline.component';
import { AccelerationTimelineComponent } from '@components/acceleration-timeline/acceleration-timeline.component';
import { RbfTimelineTooltipComponent } from '@components/rbf-timeline/rbf-timeline-tooltip.component';
import { AccelerationTimelineTooltipComponent } from '@components/acceleration-timeline/acceleration-timeline-tooltip.component';
import { PushTransactionComponent } from '@components/push-transaction/push-transaction.component';
import { TestTransactionsComponent } from '@components/test-transactions/test-transactions.component';
import { AssetsFeaturedComponent } from '@components/assets/assets-featured/assets-featured.component';
import { AssetGroupComponent } from '@components/assets/asset-group/asset-group.component';
import { AssetCirculationComponent } from '@components/asset-circulation/asset-circulation.component';
import { AmountShortenerPipe } from '@app/shared/pipes/amount-shortener.pipe';
import { DifficultyAdjustmentsTable } from '@components/difficulty-adjustments-table/difficulty-adjustments-table.components';
import { BlocksList } from '@components/blocks-list/blocks-list.component';
import { RbfList } from '@components/rbf-list/rbf-list.component';
import { RecentTransactionsList } from '@components/recent-transactions-list/recent-transactions-list.component';
import { StaleList } from '@components/stale-list/stale-list.component';
import { StratumList } from '@components/stratum/stratum-list/stratum-list.component';
import { RewardStatsComponent } from '@components/reward-stats/reward-stats.component';
import { DataCyDirective } from '@app/data-cy.directive';
import { LoadingIndicatorComponent } from '@components/loading-indicator/loading-indicator.component';
import { IndexingProgressComponent } from '@components/indexing-progress/indexing-progress.component';
import { SvgImagesComponent } from '@components/svg-images/svg-images.component';
import { ChangeComponent } from '@components/change/change.component';
import { SatsComponent } from '@app/shared/components/sats/sats.component';
import { BtcComponent } from '@app/shared/components/btc/btc.component';
import { FeeRateComponent } from '@app/shared/components/fee-rate/fee-rate.component';
import { AddressTypeComponent } from '@app/shared/components/address-type/address-type.component';
import { AddressTextComponent } from '@app/shared/components/address-text/address-text.component';
import { TruncateComponent } from '@app/shared/components/truncate/truncate.component';
import { SearchResultsComponent } from '@components/search-form/search-results/search-results.component';
import { TimestampComponent } from '@app/shared/components/timestamp/timestamp.component';
import { ConfirmationsComponent } from '@app/shared/components/confirmations/confirmations.component';
import { ToggleComponent } from '@app/shared/components/toggle/toggle.component';
import { GeolocationComponent } from '@app/shared/components/geolocation/geolocation.component';
import { TestnetAlertComponent } from '@app/shared/components/testnet-alert/testnet-alert.component';
import { GlobalFooterComponent } from '@app/shared/components/global-footer/global-footer.component';
import { MempoolErrorComponent } from '@app/shared/components/mempool-error/mempool-error.component';
import { MiningPoolComponent } from '@app/shared/components/mining-pool/mining-pool.component';
import { AccelerationsListComponent } from '@components/acceleration/accelerations-list/accelerations-list.component';
import { PendingStatsComponent } from '@components/acceleration/pending-stats/pending-stats.component';
import { AccelerationStatsComponent } from '@components/acceleration/acceleration-stats/acceleration-stats.component';
import { AccelerationSparklesComponent } from '@components/acceleration/sparkles/acceleration-sparkles.component';
import { OrdDataComponent } from '@components/ord-data/ord-data.component';

import { BlockViewComponent } from '@components/block-view/block-view.component';
import { EightBlocksComponent } from '@components/eight-blocks/eight-blocks.component';
import { MempoolBlockViewComponent } from '@components/mempool-block-view/mempool-block-view.component';
import { MempoolBlockOverviewComponent } from '@components/mempool-block-overview/mempool-block-overview.component';
import { Mempool3dComponent } from '@components/_ordpool/mempool-3d/mempool-3d.component'; // HACK -- Ordpool
import { WalkOverlayComponent } from '@components/_ordpool/cube-world/walk-overlay.component'; // HACK -- Ordpool
import { CubeStageComponent } from '@components/_ordpool/mempool-3d/cube-stage.component'; // HACK -- Ordpool
import { MempoolBlockViewSwitchComponent } from '@components/_ordpool/mempool-3d/mempool-block-view-switch.component'; // HACK -- Ordpool
import { BlockLayoutSwitchComponent } from '@components/_ordpool/block-layout/block-layout-switch.component'; // HACK -- Ordpool
import { SegmentedSwitchComponent } from '@components/_ordpool/segmented-switch/segmented-switch.component'; // HACK -- Ordpool
import { ClockchainComponent } from '@components/clockchain/clockchain.component';
import { ClockFaceComponent } from '@components/clock-face/clock-face.component';
import { ClockComponent } from '@components/clock/clock.component';
import { CalculatorComponent } from '@components/calculator/calculator.component';
import { BitcoinsatoshisPipe } from '@app/shared/pipes/bitcoinsatoshis.pipe';
import { HttpErrorComponent } from '@app/shared/components/http-error/http-error.component';
import { TwitterWidgetComponent } from '@components/twitter-widget/twitter-widget.component';
import { SimpleProofWidgetComponent } from '@components/simpleproof-widget/simpleproof-widget.component';
import { SimpleProofCuboWidgetComponent } from '@components/simpleproof-widget/simpleproof-cubo-widget.component';
import { FaucetComponent } from '@components/faucet/faucet.component';
import { TwitterLogin } from '@components/twitter-login/twitter-login.component';
import { BitcoinInvoiceComponent } from '@components/bitcoin-invoice/bitcoin-invoice.component';

import { OnlyVsizeDirective, OnlyWeightDirective } from '@app/shared/components/weight-directives/weight-directives';
import { GithubLogin } from '@components/github-login.component/github-login.component';

// HACK -- ordpool _ordpool components
import { DigitalArtifactViewerComponent } from '@components/_ordpool/digital-artifact-viewer/digital-artifact-viewer.component';
import { InscriptionViewerComponent } from '@components/_ordpool/digital-artifact-viewer/inscription-viewer/inscription-viewer.component';
import { Src20ViewerComponent } from '@components/_ordpool/digital-artifact-viewer/src20-viewer/src20-viewer.component';
import { ArtifactOutcomeNoteComponent } from '@components/_ordpool/digital-artifact-viewer/artifact-outcome-note/artifact-outcome-note.component';
import { Cat21ViewerComponent } from '@components/_ordpool/digital-artifact-viewer/cat21-viewer/cat21-viewer.component';
import { OtsViewerComponent } from '@components/_ordpool/digital-artifact-viewer/ots-viewer/ots-viewer.component';
import { BlockOtsSummaryComponent } from '@components/_ordpool/block-ots-summary/block-ots-summary.component';
import { OpenTimestampsComponent } from '@components/_ordpool/open-timestamps/open-timestamps.component';
import { OtsStampComponent } from '@components/_ordpool/ots-stamp-verify/ots-stamp.component';
import { OtsVerifyComponent } from '@components/_ordpool/ots-stamp-verify/ots-verify.component';
import { OtsDiagramComponent } from '@components/_ordpool/ots-diagram/ots-diagram.component';
import { OtsPendingQueueComponent } from '@components/_ordpool/ots-stamp-verify/ots-pending-queue.component';
import { RunestoneViewerComponent } from '@components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-viewer.component';
import { AlkanesViewerComponent } from '@components/_ordpool/digital-artifact-viewer/alkanes-viewer/alkanes-viewer.component';
import { BitmapViewerComponent } from '@components/_ordpool/digital-artifact-viewer/bitmap-viewer/bitmap-viewer.component';
import { FullscreenIconComponent } from '@components/_ordpool/cube-world/fullscreen-icon.component'; // HACK -- Ordpool
import { Bitmap3dRendererComponent } from '@components/_ordpool/digital-artifact-viewer/bitmap-viewer/bitmap-3d-renderer.component';
import { RunestoneIdToLinkComponent } from '@components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-id-to-link.component';
import { RunestoneIdToTextComponent } from '@components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-id-to-text.component';
import { BigIntFormatterPipe } from '@components/_ordpool/digital-artifact-viewer/runestone-viewer/big-int-formatter.pipe';
import { NumberSuffixPipe } from '@components/_ordpool/digital-artifact-viewer/runestone-viewer/number-suffix.pipe';
import { DivisibilityPipe } from '@components/_ordpool/digital-artifact-viewer/runestone-viewer/divisibility-pipe';
import { CapitalizeFirstPipe } from '@components/_ordpool/digital-artifact-viewer/cat21-viewer/capitalize-first.pipe';
import { JsonViewerComponent } from '@components/_ordpool/digital-artifact-viewer/json-viewer/json-viewer.component';
import { CodeViewerComponent } from '@components/_ordpool/digital-artifact-viewer/code-viewer/code-viewer.component';
import { MetadataViewerComponent } from '@components/_ordpool/digital-artifact-viewer/metadata-viewer/metadata-viewer.component';
import { ListPagerComponent } from '@components/_ordpool/digital-artifact-viewer/list-pager/list-pager.component';
import { WalletConnectComponent } from '@components/_ordpool/wallet-connect/wallet-connect.component';
import { Cat21MintComponent } from '@components/_ordpool/cat21-mint/cat21-mint.component';
import { PsbtExportPromptComponent } from '@components/_ordpool/psbt-export-prompt/psbt-export-prompt.component';
import { InscribeMintComponent } from '@components/_ordpool/inscribe-mint/inscribe-mint.component';
import { WalletHistoryListComponent } from '@components/_ordpool/wallet-history/wallet-history-list.component';
import { AmountBackComponent } from '@components/_ordpool/open-sends/amount-back.component';
import { OpenSendsListComponent } from '@components/_ordpool/open-sends/open-sends-list.component';
import { WalletAskComponent } from '@components/_ordpool/wallet-ask/wallet-ask.component';
import { SignedRevealNoticeComponent } from '@components/_ordpool/inscribe-mint/signed-reveal-notice.component';
import { AssetConsentComponent } from '@components/_ordpool/asset-consent/asset-consent.component';
import { AssetCountsComponent, AssetListComponent } from '@components/_ordpool/asset-list/asset-list.component';
import { FamilyFooterComponent } from '@components/_ordpool/family-footer/family-footer.component';
import { PreviewViewerComponent } from '@components/_ordpool/digital-artifact-viewer/preview-viewer/preview-viewer.component';
import { SafeResourceUrlPipe } from '@components/_ordpool/safe-url.pipe';
import { AtomicalViewerComponent } from '@components/_ordpool/digital-artifact-viewer/atomical-viewer/atomical-viewer.component';
import { CounterpartyViewerComponent } from '@components/_ordpool/digital-artifact-viewer/counterparty-viewer/counterparty-viewer.component';
import { StampViewerComponent } from '@components/_ordpool/digital-artifact-viewer/stamp-viewer/stamp-viewer.component';
import { Src721ViewerComponent } from '@components/_ordpool/digital-artifact-viewer/src721-viewer/src721-viewer.component';
import { Src101ViewerComponent } from '@components/_ordpool/digital-artifact-viewer/src101-viewer/src101-viewer.component';
import { LabitbuViewerComponent } from '@components/_ordpool/digital-artifact-viewer/labitbu-viewer/labitbu-viewer.component';
import { MiniInscriptionViewerComponent } from '@components/_ordpool/digital-artifact-viewer/inscription-viewer/mini-inscription-viewer.component';
import { OrdpoolCountPipe, OrdpoolFeeRatePipe, OrdpoolShortIdPipe } from '@components/_ordpool/formats.pipe';
import { OrdpoolMomentComponent } from '@components/_ordpool/moment.component';
import { IsoCubeComponent } from '@components/_ordpool/iso-cube/iso-cube.component';
import { OrdpoolFeesBoxClickableComponent } from '@components/_ordpool/ordpool-fees-box-clickable/ordpool-fees-box-clickable.component';
import { ColouredCodeComponent } from '@components/_ordpool/digital-artifact-viewer/code-viewer/coloured-code.component';

@NgModule({
  declarations: [
    ClipboardComponent,
    TimeComponent,
    QrcodeComponent,
    FiatComponent,
    TxFeaturesComponent,
    TxFeeRatingComponent,
    LanguageSelectorComponent,
    FiatSelectorComponent,
    ThemeSelectorComponent,
    RateUnitSelectorComponent,
    AmountSelectorComponent,
    TimezoneSelectorComponent,
    ScriptpubkeyTypePipe,
    RelativeUrlPipe,
    NoSanitizePipe,
    Hex2asciiPipe,
    AsmStylerPipe,
    AsmComponent,
    AbsolutePipe,
    BytesPipe,
    VbytesPipe,
    WuBytesPipe,
    CeilPipe,
    ShortenStringPipe,
    CapAddressPipe,
    Decimal2HexPipe,
    FeeRoundingPipe,
    MedianFeeRoundingPipe,
    BtcForceSatsPipe,
    BtcAmountDigitsPipe,
    BtcTableDigitsPipe,
    FiatCurrencyPipe,
    HttpErrorPipe,
    ColoredPriceDirective,
    BrowserOnlyDirective,
    ServerOnlyDirective,
    InfiniteScrollDirective,
    BlockchainComponent,
    BlockViewComponent,
    EightBlocksComponent,
    MempoolBlockViewComponent,
    MempoolBlocksComponent,
    BlockchainBlocksComponent,
    AmountComponent,
    MenuComponent,
    PreviewTitleComponent,
    StartComponent,
    BlockOverviewGraphComponent,
    BlockOverviewTooltipComponent,
    BlockFiltersComponent,
    TransactionsListComponent,
    AddressBlocksComponent,
    AddressBlockGroupHeaderComponent,
    AddressGroupComponent,
    SearchFormComponent,
    AddressLabelsComponent,
    FooterComponent,
    AssetComponent,
    AssetsComponent,
    StatusViewComponent,
    ServerHealthComponent,
    ServerStatusComponent,
    FeesBoxComponent,
    DifficultyComponent,
    DifficultyMiningComponent,
    DifficultyTooltipComponent,
    BalanceWidgetComponent,
    AddressTransactionsWidgetComponent,
    RbfTimelineComponent,
    AccelerationTimelineComponent,
    RbfTimelineTooltipComponent,
    AccelerationTimelineTooltipComponent,
    PushTransactionComponent,
    TestTransactionsComponent,
    AssetsNavComponent,
    AssetsFeaturedComponent,
    AssetGroupComponent,
    AssetCirculationComponent,
    AmountShortenerPipe,
    DifficultyAdjustmentsTable,
    BlocksList,
    RbfList,
    RecentTransactionsList,
    StaleList,
    StratumList,
    DataCyDirective,
    RewardStatsComponent,
    LoadingIndicatorComponent,
    IndexingProgressComponent,
    SvgImagesComponent,
    ChangeComponent,
    SatsComponent,
    BtcComponent,
    FeeRateComponent,
    AddressTypeComponent,
    AddressTextComponent,
    TruncateComponent,
    SearchResultsComponent,
    TimestampComponent,
    ConfirmationsComponent,
    ToggleComponent,
    GeolocationComponent,
    TestnetAlertComponent,
    GlobalFooterComponent,
    MiningPoolComponent,
    CalculatorComponent,
    BitcoinsatoshisPipe,
    BlockViewComponent,
    EightBlocksComponent,
    MempoolBlockViewComponent,
    MempoolBlockOverviewComponent,
    MempoolBlockViewSwitchComponent, // HACK -- Ordpool
    CubeStageComponent, // HACK -- Ordpool
    ClockchainComponent,
    ClockComponent,
    ClockFaceComponent,
    OnlyVsizeDirective,
    OnlyWeightDirective,
    MempoolErrorComponent,
    AccelerationsListComponent,
    AccelerationStatsComponent,
    PendingStatsComponent,
    AccelerationSparklesComponent,
    OrdDataComponent,
    HttpErrorComponent,
    TwitterWidgetComponent,
    SimpleProofWidgetComponent,
    SimpleProofCuboWidgetComponent,
    FaucetComponent,
    TwitterLogin,
    GithubLogin,
    BitcoinInvoiceComponent,
    // HACK -- ordpool non-standalone components (declared here, inherit SharedModule context)
    OrdpoolFeesBoxClickableComponent,
    DigitalArtifactViewerComponent,
    InscriptionViewerComponent,
    Src20ViewerComponent,
    Cat21ViewerComponent,
    OtsViewerComponent,
    BlockOtsSummaryComponent,
    OpenTimestampsComponent,
    OtsStampComponent,
    OtsVerifyComponent,
    OtsDiagramComponent,
    OtsPendingQueueComponent,
    RunestoneViewerComponent,
    AlkanesViewerComponent,
    BitmapViewerComponent,
    Bitmap3dRendererComponent,
    RunestoneIdToLinkComponent,
    RunestoneIdToTextComponent,
    BigIntFormatterPipe,
    NumberSuffixPipe,
    DivisibilityPipe,
    JsonViewerComponent,
    CodeViewerComponent,
    MetadataViewerComponent,

    WalletConnectComponent,
    Cat21MintComponent,
    PsbtExportPromptComponent,
    InscribeMintComponent,
    WalletHistoryListComponent,
    WalletAskComponent,
    OpenSendsListComponent,
    AmountBackComponent,
    SignedRevealNoticeComponent,
    AssetConsentComponent,
    AssetCountsComponent,
    AssetListComponent,
    FamilyFooterComponent,
    CounterpartyViewerComponent,
    StampViewerComponent,
    Src721ViewerComponent,
    Src101ViewerComponent,
    LabitbuViewerComponent,
  ],
  imports: [
    OrdpoolCountPipe,
    OrdpoolFeeRatePipe,
    OrdpoolShortIdPipe,
    OrdpoolMomentComponent,
    CommonModule,
    RouterModule,
    FormsModule,
    ReactiveFormsModule,
    NgbNavModule,
    NgbTooltipModule,
    ListPagerComponent,
    NgbPaginationModule,
    NgbTypeaheadModule,
    NgbDropdownModule,
    NgbCollapseModule,
    NgbDatepickerModule,
    FontAwesomeModule,
    // HACK -- ordpool standalone components/pipes/modules
    NgbModalModule,
    NgbPopoverModule,
    ColouredCodeComponent,
    PreviewViewerComponent,
    AtomicalViewerComponent,
    ArtifactOutcomeNoteComponent,
    MiniInscriptionViewerComponent,
    IsoCubeComponent,
    Mempool3dComponent,
    WalkOverlayComponent,
    FullscreenIconComponent,
    BlockLayoutSwitchComponent,
    SegmentedSwitchComponent,
    CapitalizeFirstPipe,
    SafeResourceUrlPipe,
  ],
  providers: [
    BytesPipe,
    VbytesPipe,
    WuBytesPipe,
    RelativeUrlPipe,
    NoSanitizePipe,
    ShortenStringPipe,
    CapAddressPipe,
    AmountShortenerPipe,
    FeeRoundingPipe,
    MedianFeeRoundingPipe,
    BtcForceSatsPipe,
    BtcAmountDigitsPipe,
    BtcTableDigitsPipe,
  ],
  exports: [
    OrdpoolCountPipe,
    OrdpoolFeeRatePipe,
    OrdpoolShortIdPipe,
    OrdpoolMomentComponent,
    OpenSendsListComponent,
    SignedRevealNoticeComponent,
    MenuComponent,
    IsoCubeComponent,
    RouterModule,
    ReactiveFormsModule,
    NgbNavModule,
    NgbTooltipModule,
    NgbPaginationModule,
    NgbTypeaheadModule,
    NgbDropdownModule,
    NgbCollapseModule,
    FontAwesomeModule,
    TimeComponent,
    ClipboardComponent,
    QrcodeComponent,
    FiatComponent,
    TxFeaturesComponent,
    TxFeeRatingComponent,
    LanguageSelectorComponent,
    FiatSelectorComponent,
    RateUnitSelectorComponent,
    ThemeSelectorComponent,
    AmountSelectorComponent,
    TimezoneSelectorComponent,
    ScriptpubkeyTypePipe,
    RelativeUrlPipe,
    Hex2asciiPipe,
    AsmStylerPipe,
    AbsolutePipe,
    BytesPipe,
    VbytesPipe,
    WuBytesPipe,
    FiatCurrencyPipe,
    HttpErrorPipe,
    CeilPipe,
    ShortenStringPipe,
    CapAddressPipe,
    Decimal2HexPipe,
    FeeRoundingPipe,
    MedianFeeRoundingPipe,
    BtcForceSatsPipe,
    BtcAmountDigitsPipe,
    BtcTableDigitsPipe,
    ColoredPriceDirective,
    BrowserOnlyDirective,
    ServerOnlyDirective,
    InfiniteScrollDirective,
    NoSanitizePipe,
    BlockchainComponent,
    MempoolBlocksComponent,
    BlockchainBlocksComponent,
    AmountComponent,
    StartComponent,
    BlockOverviewGraphComponent,
    BlockOverviewTooltipComponent,
    BlockFiltersComponent,
    TransactionsListComponent,
    AddressBlocksComponent,
    AddressBlockGroupHeaderComponent,
    AddressGroupComponent,
    SearchFormComponent,
    AddressLabelsComponent,
    FooterComponent,
    AssetComponent,
    AssetsComponent,
    StatusViewComponent,
    ServerHealthComponent,
    ServerStatusComponent,
    FeesBoxComponent,
    DifficultyComponent,
    DifficultyMiningComponent,
    DifficultyTooltipComponent,
    BalanceWidgetComponent,
    AddressTransactionsWidgetComponent,
    RbfTimelineComponent,
    AccelerationTimelineComponent,
    RbfTimelineTooltipComponent,
    AccelerationTimelineTooltipComponent,
    PushTransactionComponent,
    TestTransactionsComponent,
    AssetsNavComponent,
    AssetsFeaturedComponent,
    AssetGroupComponent,
    AssetCirculationComponent,
    AmountShortenerPipe,
    DifficultyAdjustmentsTable,
    BlocksList,
    RecentTransactionsList,
    StaleList,
    StratumList,
    DataCyDirective,
    RewardStatsComponent,
    LoadingIndicatorComponent,
    IndexingProgressComponent,
    SvgImagesComponent,
    ChangeComponent,
    SatsComponent,
    BtcComponent,
    FeeRateComponent,
    AddressTypeComponent,
    AddressTextComponent,
    TruncateComponent,
    SearchResultsComponent,
    TimestampComponent,
    ConfirmationsComponent,
    ToggleComponent,
    GeolocationComponent,
    TestnetAlertComponent,
    MiningPoolComponent,
    PreviewTitleComponent,
    GlobalFooterComponent,
    FamilyFooterComponent,
    WalletConnectComponent,
    MempoolErrorComponent,
    AccelerationsListComponent,
    AccelerationStatsComponent,
    PendingStatsComponent,
    AccelerationSparklesComponent,
    OrdDataComponent,
    HttpErrorComponent,
    TwitterWidgetComponent,
    SimpleProofWidgetComponent,
    SimpleProofCuboWidgetComponent,
    TwitterLogin,
    GithubLogin,
    BitcoinInvoiceComponent,
    BitcoinsatoshisPipe,

    MempoolBlockOverviewComponent,
    MempoolBlockViewSwitchComponent, // HACK -- Ordpool
    CubeStageComponent, // HACK -- Ordpool
    ClockchainComponent,
    ClockComponent,
    ClockFaceComponent,

    OnlyVsizeDirective,
    OnlyWeightDirective,
    // HACK -- ordpool exports
    DigitalArtifactViewerComponent,

    RunestoneIdToLinkComponent,
    RunestoneIdToTextComponent,
    Cat21ViewerComponent,
    OtsViewerComponent,
    BlockOtsSummaryComponent,
    OpenTimestampsComponent,
    OtsStampComponent,
    OtsVerifyComponent,
    OtsDiagramComponent,
    OtsPendingQueueComponent,
    OrdpoolFeesBoxClickableComponent,
    Bitmap3dRendererComponent,
    BitmapViewerComponent,
  ]
})
export class SharedModule {
  constructor(library: FaIconLibrary) {
    library.addIcons(faInfoCircle);
    library.addIcons(faClock);
    library.addIcons(faTachometerAlt);
    library.addIcons(faCogs);
    library.addIcons(faThList);
    library.addIcons(faList);
    library.addIcons(faDatabase);
    library.addIcons(faSearch);
    library.addIcons(faLink);
    library.addIcons(faBolt);
    library.addIcons(faTint);
    library.addIcons(faFilter);
    library.addIcons(faAngleDown);
    library.addIcons(faAngleUp);
    library.addIcons(faExchangeAlt);
    library.addIcons(faAngleDoubleUp);
    library.addIcons(faAngleDoubleDown);
    library.addIcons(faChevronDown);
    library.addIcons(faFileAlt);
    library.addIcons(faRedoAlt);
    library.addIcons(faArrowAltCircleRight);
    library.addIcons(faArrowsRotate);
    library.addIcons(faCircleLeft);
    library.addIcons(faExternalLinkAlt);
    library.addIcons(faSortUp);
    library.addIcons(faCaretUp);
    library.addIcons(faCaretDown);
    library.addIcons(faAngleRight);
    library.addIcons(faAngleLeft);
    library.addIcons(faListUl);
    library.addIcons(faDownload);
    library.addIcons(faQrcode);
    library.addIcons(faArrowRightArrowLeft);
    library.addIcons(faExchangeAlt);
    library.addIcons(faList);
    library.addIcons(faFastForward);
    library.addIcons(faWallet);
    library.addIcons(faUserClock);
    library.addIcons(faWrench);
    library.addIcons(faUserFriends);
    library.addIcons(faQuestionCircle);
    library.addIcons(faHistory);
    library.addIcons(faSignOutAlt);
    library.addIcons(faKey);
    library.addIcons(faSuitcase);
    library.addIcons(faIdCardAlt);
    library.addIcons(faNetworkWired);
    library.addIcons(faUserCheck);
    library.addIcons(faCircleCheck);
    library.addIcons(faUserCircle);
    library.addIcons(faCheck);
    library.addIcons(faRocket);
    library.addIcons(faScaleBalanced);
    library.addIcons(faHourglassStart);
    library.addIcons(faHourglassHalf);
    library.addIcons(faHourglassEnd);
    library.addIcons(faWandMagicSparkles);
    library.addIcons(faTimeline);
    library.addIcons(faCircleXmark);
    library.addIcons(faCalendarCheck);
    library.addIcons(faCalendar);
    library.addIcons(faMoneyBillTrendUp);
    library.addIcons(faRobot);
    library.addIcons(faShareNodes);
    library.addIcons(faCreditCard);
    library.addIcons(faMicroscope);
    library.addIcons(faExclamationTriangle);
    library.addIcons(faLockOpen);
    library.addIcons(faAtom);
    library.addIcons(faPaperclip);
    library.addIcons(faMedal);
    library.addIcons(faAddressCard);
    library.addIcons(faBug);
    library.addIcons(faFilePdf);
    library.addIcons(faPiggyBank);
    library.addIcons(faLayerGroup);
    library.addIcons(faHeart);
    library.addIcons(faCashRegister);
    library.addIcons(faCodeFork);
    library.addIcons(faCode);
    library.addIcons(faPause);
    library.addIcons(faPlay);
    library.addIcons(faShieldHalved);
    library.addIcons(faPlus);
    library.addIcons(faCalculator);
    library.addIcons(faUpload);
    // HACK -- Ordpool: post-upstream-merge missing registrations. See import comment.
    library.addIcons(faCubes);
    library.addIcons(faBook);
    library.addIcons(faChartArea);
    library.addIcons(faFaucetDrip);
    library.addIcons(faHammer);
    library.addIcons(faCheckCircle);
    library.addIcons(faTimesCircle);
    library.addIcons(faExpand);
    library.addIcons(faCompress);
  }
}
