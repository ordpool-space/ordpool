import { Component, ElementRef, ViewChild, HostListener, Input, Output, EventEmitter, NgZone, AfterViewInit, OnDestroy, OnChanges } from '@angular/core';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { FastVertexArray } from '@components/block-overview-graph/fast-vertex-array';
import BlockScene from '@components/block-overview-graph/block-scene';
import TxSprite from '@components/block-overview-graph/tx-sprite';
import TxView from '@components/block-overview-graph/tx-view';
import { Color, Position } from '@components/block-overview-graph/sprite-types';
import { Price } from '@app/services/price.service';
import { StateService } from '@app/services/state.service';
import { ThemeService } from '@app/services/theme.service';
import { Subscription } from 'rxjs';
import { defaultColorFunction, setOpacity, defaultAuditColors, defaultColors, ageColorFunction, contrastColorFunction, contrastAuditColors, contrastColors, ordpoolColorFunction, ordpoolFilterMatch } from '@components/block-overview-graph/utils';
import { ActiveFilter, FilterMode, toFlags } from '@app/shared/filters.utils';
import { detectWebGL } from '@app/shared/graphs.utils';
// HACK -- Ordpool inscription image previews: shaders moved into a dedicated file so the atlas
// vertex/fragment pair is grep-friendly and out of this upstream component.
import { ordpoolVertexShaderSrc, ordpoolFragmentShaderSrc } from '@components/block-overview-graph/_ordpool/ordpool-shaders';
import { ATLAS_SIZE, OrdpoolInscriptionAtlas } from '@components/block-overview-graph/_ordpool/ordpool-inscription-atlas';
// HACK -- Ordpool block layout
import { isCoinbasePlaceholder } from '@components/_ordpool/block-layout/coinbase-placeholder';
import { BlockLayoutService } from '@components/_ordpool/block-layout/block-layout.service';
// HACK -- Ordpool 3D view
import { StorageService } from '@app/services/storage.service';
import { SegmentedOption } from '@components/_ordpool/segmented-switch/segmented-switch.component';
import { CubeHover } from '@components/_ordpool/mempool-3d/mempool-3d.component';
import { CubeFilter } from '@components/_ordpool/mempool-3d/mempool-cube-layout';
import { detectWebGL2, initialMempoolView, MEMPOOL_VIEW_PREFERENCE, MempoolView } from '@components/_ordpool/mempool-3d/mempool-view-preference';

const unmatchedOpacity = 0.2;
const unmatchedAuditColors = {
  censored: setOpacity(defaultAuditColors.censored, unmatchedOpacity),
  missing: setOpacity(defaultAuditColors.missing, unmatchedOpacity),
  added: setOpacity(defaultAuditColors.added, unmatchedOpacity),
  added_prioritized: setOpacity(defaultAuditColors.added_prioritized, unmatchedOpacity),
  prioritized: setOpacity(defaultAuditColors.prioritized, unmatchedOpacity),
  accelerated: setOpacity(defaultAuditColors.accelerated, unmatchedOpacity),
};
const unmatchedContrastAuditColors = {
  censored: setOpacity(contrastAuditColors.censored, unmatchedOpacity),
  missing: setOpacity(contrastAuditColors.missing, unmatchedOpacity),
  added: setOpacity(contrastAuditColors.added, unmatchedOpacity),
  added_prioritized: setOpacity(contrastAuditColors.added_prioritized, unmatchedOpacity),
  prioritized: setOpacity(contrastAuditColors.prioritized, unmatchedOpacity),
  accelerated: setOpacity(contrastAuditColors.accelerated, unmatchedOpacity),
};

@Component({
  selector: 'app-block-overview-graph',
  templateUrl: './block-overview-graph.component.html',
  styleUrls: ['./block-overview-graph.component.scss'],
  standalone: false,
})
export class BlockOverviewGraphComponent implements AfterViewInit, OnDestroy, OnChanges {
  @Input() isLoading: boolean;
  @Input() resolution: number;
  @Input() autofit: boolean = false;
  @Input() blockLimit: number;
  @Input() orientation = 'left';
  @Input() flip = true;
  @Input() animationDuration: number = 1000;
  @Input() animationOffset: number | null = null;
  @Input() disableSpinner = false;
  @Input() mirrorTxid: string | void;
  @Input() unavailable: boolean = false;
  @Input() auditHighlighting: boolean = false;
  @Input() showFilters: boolean = false;
  @Input() excludeFilters: string[] = [];
  // HACK -- Ordpool: forwarded to <app-block-filters> so it can hide the
  // labitbu chip outside the labitbu mint window. null on mempool views.
  @Input() blockHeight: number | null = null;
  @Input() filterFlags: bigint | null = null;
  @Input() filterMode: FilterMode = 'and';
  @Input() gradientMode: 'fee' | 'age' = 'fee';
  @Input() relativeTime: number | null;
  @Input() blockConversion: Price;
  @Input() overrideColors: ((tx: TxView) => Color) | null = null;
  @Output() txClickEvent = new EventEmitter<{ tx: TransactionStripped, keyModifier: boolean}>();
  @Output() txHoverEvent = new EventEmitter<string>();
  @Output() readyEvent = new EventEmitter();

  @ViewChild('blockCanvas')
  canvas: ElementRef<HTMLCanvasElement>;
  themeStateSubscription: Subscription;
  loadedTheme = 'default';

  gl: WebGLRenderingContext;
  animationFrameRequest: number;
  animationHeartBeat: number;
  displayWidth: number;
  displayHeight: number;
  cssWidth: number;
  cssHeight: number;
  shaderProgram: WebGLProgram;
  vertexArray: FastVertexArray;
  // HACK -- Ordpool artifact image previews: atlas owns the inscription/stamp/atomical texture.
  ordpoolAtlas: OrdpoolInscriptionAtlas;
  // HACK -- Ordpool: cached atlasSize uniform location. Pushed every frame
  // because the atlas can expand at runtime (1024 → 2048 when it first runs out of room).
  ordpoolAtlasSizeUniform: WebGLUniformLocation | null = null;
  running: boolean;
  scene: BlockScene;
  hoverTx: TxView | void;
  selectedTx: TxView | void;
  highlightTx: TxView | void;
  mirrorTx: TxView | void;
  tooltipPosition: Position;

  readyNextFrame = false;
  lastUpdate: number = 0;
  pendingUpdate: {
    count: number,
    add: { [txid: string]: TransactionStripped },
    remove: { [txid: string]: string },
    change: { [txid: string]: { txid: string, rate: number | undefined, acc: boolean | undefined } },
    direction?: string,
  } = {
    count: 0,
    add: {},
    remove: {},
    change: {},
    direction: 'left',
  };

  searchText: string;
  searchSubscription: Subscription;
  filtersAvailable: boolean = true;
  activeFilterFlags: bigint | null = null;

  webGlEnabled = true;
  // HACK -- Ordpool block layout
  private layoutSubscription: Subscription;
  // HACK -- Ordpool 3D view: the same block as a cube field, chosen beside the
  // layout; one remembered choice for every block drawing.
  readonly canDraw3d = this.stateService.isBrowser && detectWebGL2();
  view: MempoolView = 'classic';
  readonly viewOptions: SegmentedOption<MempoolView>[] = [
    { value: '3d', label: $localize`:@@mempool-block.view-3d:3D`, testId: 'block-view-3d', disabled: !this.canDraw3d },
    { value: 'classic', label: $localize`:@@mempool-block.view-classic:Classic`, testId: 'block-view-classic' },
  ];
  /** The drawn transactions in their order, for the cube field; null while the classic drawing shows. */
  cubeTransactions: TransactionStripped[] | null = null;
  cubeHover: CubeHover | null = null;
  /** The cube field fills the screen, pinned by hand where the browser cannot. */
  cubeFullscreen = { on: false, byHand: false };

  constructor(
    readonly ngZone: NgZone,
    readonly elRef: ElementRef,
    public stateService: StateService,
    private themeService: ThemeService,
    // HACK -- Ordpool block layout
    readonly blockLayoutService: BlockLayoutService,
    // HACK -- Ordpool 3D view
    private storageService: StorageService,
  ) {
    this.webGlEnabled = this.stateService.isBrowser && detectWebGL();
    // HACK -- Ordpool 3D view
    this.view = initialMempoolView(MEMPOOL_VIEW_PREFERENCE.read(this.storageService), this.canDraw3d);
    this.vertexArray = new FastVertexArray(512, TxSprite.dataSize);
    // HACK -- Ordpool inscription image previews: instantiate atlas alongside the vertex array.
    // GL texture allocation is deferred to initCanvas() once the context exists.
    if (this.stateService.isBrowser) {
      this.ordpoolAtlas = new OrdpoolInscriptionAtlas();
      // HACK -- Ordpool: the atlas calls onUpdate after every image load so the new
      // texture lands on screen even if the render loop has settled to heartbeat.
      this.ordpoolAtlas.onUpdate = () => this.start();
    }
    // HACK -- Ordpool block layout: one layout for every block view.
    this.layoutSubscription = this.blockLayoutService.layout$.subscribe((layout) => {
      // While the cube field shows, the drawing is laid out again when it returns.
      if (this.scene && !this.cubesShown) {
        this.scene.setLayout(layout);
        this.start();
      }
    });
    this.searchSubscription = this.stateService.searchText$.subscribe((text) => {
      this.searchText = text;
      this.updateSearchHighlight();
    });
  }

  ngAfterViewInit(): void {
    if (this.canvas) {
      this.canvas.nativeElement.addEventListener('webglcontextlost', this.handleContextLost, false);
      this.canvas.nativeElement.addEventListener('webglcontextrestored', this.handleContextRestored, false);
      this.gl = this.canvas.nativeElement.getContext('webgl');

      if (this.gl) {
        this.initCanvas();
        this.resizeCanvas();
        this.themeStateSubscription = this.themeService.themeState$.subscribe((state) => {
          if (state.loading) {
            return;
          }
          this.loadedTheme = state.theme;
          this.scene.setColorFunction(this.getColorFunction());
        });
      }
    }
  }

  ngOnChanges(changes): void {
    if (changes.orientation || changes.flip) {
      if (this.scene) {
        this.scene.setOrientation(this.orientation, this.flip);
      }
    }
    if (changes.mirrorTxid) {
      this.setMirror(this.mirrorTxid);
    }
    if (changes.auditHighlighting) {
      this.setHighlightingEnabled(this.auditHighlighting);
    }
    if (changes.overrideColor && this.scene) {
      this.scene.setColorFunction(this.getFilterColorFunction(0n, this.gradientMode));
    }
    if ((changes.filterFlags || changes.showFilters || changes.filterMode || changes.gradientMode)) {
      this.setFilterFlags();
    }
  }

  setFilterFlags(goggle?: ActiveFilter): void {
    this.filterMode = goggle?.mode || this.filterMode;
    this.gradientMode = goggle?.gradient || this.gradientMode;
    this.activeFilterFlags = goggle?.filters ? toFlags(goggle.filters) : this.filterFlags;
    if (this.scene) {
      if (this.activeFilterFlags != null && this.filtersAvailable) {
        this.scene.setColorFunction(this.getFilterColorFunction(this.activeFilterFlags, this.gradientMode));
      } else {
        this.scene.setColorFunction(this.getFilterColorFunction(0n, this.gradientMode));
      }
    }
    this.start();
  }

  ngOnDestroy(): void {
    if (this.animationFrameRequest) {
      cancelAnimationFrame(this.animationFrameRequest);
    }
    clearTimeout(this.animationHeartBeat);
    if (this.canvas) {
      this.canvas.nativeElement.removeEventListener('webglcontextlost', this.handleContextLost);
      this.canvas.nativeElement.removeEventListener('webglcontextrestored', this.handleContextRestored);
    }
    if (this.scene) {
      this.scene.destroy();
    }
    // HACK -- Ordpool block layout
    this.layoutSubscription?.unsubscribe();
    this.vertexArray.destroy();
    this.vertexArray = null;
    // HACK -- Ordpool inscription image previews: release atlas texture + cancel in-flight image fetches.
    if (this.ordpoolAtlas) {
      this.ordpoolAtlas.destroy();
      this.ordpoolAtlas = null;
    }
    this.themeStateSubscription?.unsubscribe();
    this.searchSubscription?.unsubscribe();
  }

  clear(direction): void {
    this.exit(direction);
    this.hoverTx = null;
    this.selectedTx = null;
    this.onTxHover(null);
    this.start();
  }

  destroy(): void {
    if (this.scene) {
      this.scene.destroy();
      this.syncCubes(); // HACK -- Ordpool 3D view
      this.clearUpdateQueue();
      this.start();
    }
  }

  // initialize the scene without any entry transition
  setup(transactions: TransactionStripped[], sort: boolean = false): void {
    const filtersAvailable = transactions.reduce((flagSet, tx) => flagSet || (!!tx.flags && tx.flags !== '0'), false);
    if (filtersAvailable !== this.filtersAvailable) {
      this.setFilterFlags();
    }
    this.filtersAvailable = filtersAvailable;
    if (this.scene) {
      this.clearUpdateQueue();
      this.scene.setup(transactions, sort);
      this.syncCubes(); // HACK -- Ordpool 3D view
      this.readyNextFrame = true;
      this.start();
      this.updateSearchHighlight();
    }
  }

  enter(transactions: TransactionStripped[], direction: string): void {
    if (this.scene) {
      this.clearUpdateQueue();
      this.scene.enter(transactions, direction);
      this.syncCubes(); // HACK -- Ordpool 3D view
      this.start();
      this.updateSearchHighlight();
    }
  }

  exit(direction: string): void {
    if (this.scene) {
      this.clearUpdateQueue();
      this.scene.exit(direction);
      this.syncCubes(); // HACK -- Ordpool 3D view
      this.start();
      this.updateSearchHighlight();
    }
  }

  replace(transactions: TransactionStripped[], direction: string, sort: boolean = true, startTime?: number): void {
    if (this.scene) {
      this.clearUpdateQueue();
      this.scene.replace(transactions || [], direction, sort, startTime);
      this.syncCubes(); // HACK -- Ordpool 3D view
      this.start();
      this.updateSearchHighlight();
    }
  }

  // HACK -- Ordpool 3D view: the reader switches between the cube field and
  // the classic drawing; the choice is remembered for every block drawing.
  chooseView(view: MempoolView): void {
    if (view === this.view) return;
    MEMPOOL_VIEW_PREFERENCE.write(this.storageService, view);
    this.view = view;
    this.cubeHover = null;
    this.cubeFullscreen = { on: false, byHand: false };
    if (this.cubesShown && this.animationFrameRequest) {
      cancelAnimationFrame(this.animationFrameRequest);
      this.animationFrameRequest = null;
      this.running = false;
    }
    this.syncCubes();
    if (!this.cubesShown) {
      this.scene?.setLayout(this.blockLayoutService.layout);
      this.start();
    }
  }

  // HACK -- Ordpool 3D view: the cube field shows only where the drawing offers the
  // switch (its layout row); a drawing nested in the mempool page's own switch stays 2D.
  get cubesShown(): boolean {
    return this.view === '3d' && this.showFilters && this.webGlEnabled;
  }

  // HACK -- Ordpool 3D view: 3D could not run here; the classic drawing takes over for this visit.
  fallBackToClassic(): void {
    this.view = 'classic';
    this.cubeFullscreen = { on: false, byHand: false };
    this.cubeHover = null;
    this.cubeTransactions = null;
    this.scene?.setLayout(this.blockLayoutService.layout);
    this.start();
  }

  // HACK -- Ordpool 3D view: the filter the chips chose, for the cubes' colours.
  get cubeFilter(): CubeFilter {
    return { flags: this.activeFilterFlags ?? 0n, mode: this.filterMode };
  }

  // HACK -- Ordpool 3D view: the scene holds the block in its order (block
  // or template order); the cube field gets the same transactions after
  // every change, and nothing while the classic drawing shows.
  private syncCubes(): void {
    if (!this.cubesShown || !this.scene) {
      this.cubeTransactions = null;
      return;
    }
    this.cubeTransactions = Object.values(this.scene.txs).map((tx) => ({
      txid: tx.txid, fee: tx.fee, vsize: tx.vsize, value: tx.value, rate: tx.rate, flags: tx.flags, acc: tx.acc, time: tx.time,
    }));
  }

  // HACK -- Ordpool 3D view: a click on a cube opens the transaction, as a click on a square does.
  onCubeClick(event: { tx: TransactionStripped; keyModifier: boolean }): void {
    this.txClickEvent.emit(event);
  }

  // HACK -- Ordpool block layout: the projected block's template order,
  // for the next placement of its transactions.
  setOrderHint(txids: string[]): void {
    this.scene?.setOrderHint(txids);
  }

  // collates deferred updates into a set of consistent pending changes
  queueUpdate(add: TransactionStripped[], remove: string[], change: { txid: string, rate: number | undefined, acc: boolean | undefined }[], direction: string = 'left'): void {
    for (const tx of add) {
      this.pendingUpdate.add[tx.txid] = tx;
      delete this.pendingUpdate.remove[tx.txid];
      delete this.pendingUpdate.change[tx.txid];
    }
    for (const txid of remove) {
      delete this.pendingUpdate.add[txid];
      this.pendingUpdate.remove[txid] = txid;
      delete this.pendingUpdate.change[txid];
    }
    for (const tx of change) {
      if (this.pendingUpdate.add[tx.txid]) {
        this.pendingUpdate.add[tx.txid].rate = tx.rate;
        this.pendingUpdate.add[tx.txid].acc = tx.acc;
      } else {
        this.pendingUpdate.change[tx.txid] = tx;
      }
    }
    this.pendingUpdate.direction = direction;
    this.pendingUpdate.count++;
  }

  deferredUpdate(add: TransactionStripped[], remove: string[], change: { txid: string, rate: number | undefined, acc: boolean | undefined }[], direction: string = 'left'): void {
    this.queueUpdate(add, remove, change, direction);
    this.applyQueuedUpdates();
  }

  applyQueuedUpdates(): void {
    if (this.pendingUpdate.count && performance.now() > (this.lastUpdate + this.animationDuration)) {
      this.applyUpdate(Object.values(this.pendingUpdate.add), Object.values(this.pendingUpdate.remove), Object.values(this.pendingUpdate.change), this.pendingUpdate.direction);
      this.clearUpdateQueue();
    }
  }

  clearUpdateQueue(): void {
    this.pendingUpdate = {
      count: 0,
      add: {},
      remove: {},
      change: {},
    };
    this.lastUpdate = performance.now();
  }

  update(add: TransactionStripped[], remove: string[], change: { txid: string, rate: number | undefined, acc: boolean | undefined }[], direction: string = 'left', resetLayout: boolean = false): void {
    // merge any pending changes into this update
    this.queueUpdate(add, remove, change);
    this.applyUpdate(Object.values(this.pendingUpdate.add), Object.values(this.pendingUpdate.remove), Object.values(this.pendingUpdate.change), direction, resetLayout);
    this.clearUpdateQueue();
  }

  applyUpdate(add: TransactionStripped[], remove: string[], change: { txid: string, rate: number | undefined, acc: boolean | undefined }[], direction: string = 'left', resetLayout: boolean = false): void {
    if (this.scene) {
      add = add.filter(tx => !this.scene.txs[tx.txid]);
      remove = remove.filter(txid => this.scene.txs[txid]);
      change = change.filter(tx => this.scene.txs[tx.txid]);

      if (this.gradientMode === 'age') {
        this.scene.updateAllColors();
      }
      this.scene.update(add, remove, change, direction, resetLayout);
      this.syncCubes(); // HACK -- Ordpool 3D view
      this.start();
      this.lastUpdate = performance.now();
      this.updateSearchHighlight();
    }
  }

  initCanvas(): void {
    if (!this.canvas || !this.gl) {
      return;
    }

    this.gl.clearColor(0.0, 0.0, 0.0, 0.0);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);

    // HACK -- Ordpool inscription image previews: use shaders that decode the atlas slot from offset.zw
    const shaderSet = [
      {
        type: this.gl.VERTEX_SHADER,
        src: ordpoolVertexShaderSrc
      },
      {
        type: this.gl.FRAGMENT_SHADER,
        src: ordpoolFragmentShaderSrc
      }
    ];

    this.shaderProgram = this.buildShaderProgram(shaderSet);

    // HACK -- Ordpool inscription image previews: allocate the atlas texture against the live GL context.
    // Survives a context-loss restore because initCanvas() runs again.
    if (this.ordpoolAtlas) {
      this.ordpoolAtlas.init(this.gl);
    }

    this.gl.useProgram(this.shaderProgram);

    // Set up alpha blending
    this.gl.enable(this.gl.BLEND);
    this.gl.blendFunc(this.gl.ONE, this.gl.ONE_MINUS_SRC_ALPHA);

    // HACK -- Ordpool artifact image previews: uSampler is fixed (texture unit 0
    // matches `ordpoolAtlas.bind(0)`) so set it once. atlasSize tracks the live
    // atlas size — atlas can expand from 1024² to 2048² at runtime — so we cache
    // its uniform location here and push the value each frame in run().
    if (this.ordpoolAtlas) {
      this.gl.uniform1i(this.gl.getUniformLocation(this.shaderProgram, 'uSampler'), 0);
      this.ordpoolAtlasSizeUniform = this.gl.getUniformLocation(this.shaderProgram, 'atlasSize');
      this.gl.uniform1f(this.ordpoolAtlasSizeUniform, this.ordpoolAtlas.size);
    }

    const glBuffer = this.gl.createBuffer();
    this.gl.bindBuffer(this.gl.ARRAY_BUFFER, glBuffer);

    /* SET UP SHADER ATTRIBUTES */
    Object.keys(attribs).forEach((key, i) => {
      attribs[key].pointer = this.gl.getAttribLocation(this.shaderProgram, key);
      this.gl.enableVertexAttribArray(attribs[key].pointer);
    });

    this.start();
  }

  handleContextLost(event): void {
    event.preventDefault();
    cancelAnimationFrame(this.animationFrameRequest);
    this.animationFrameRequest = null;
    this.running = false;
    this.gl = null;
  }

  handleContextRestored(event): void {
    if (this.canvas?.nativeElement) {
      this.gl = this.canvas.nativeElement.getContext('webgl');
      if (this.gl) {
        this.initCanvas();
      }
    }
  }

  @HostListener('window:resize', ['$event'])
  resizeCanvas(): void {
    if (this.canvas) {
      this.cssWidth = this.canvas.nativeElement.offsetParent.clientWidth;
      this.cssHeight = this.canvas.nativeElement.offsetParent.clientHeight;
      this.displayWidth = window.devicePixelRatio * this.cssWidth;
      this.displayHeight = window.devicePixelRatio * this.cssHeight;
      this.canvas.nativeElement.width = this.displayWidth;
      this.canvas.nativeElement.height = this.displayHeight;
      if (this.gl) {
        this.gl.viewport(0, 0, this.displayWidth, this.displayHeight);
      }
      if (this.scene) {
        this.scene.resize({ width: this.displayWidth, height: this.displayHeight, animate: false });
        this.start();
      } else {
        this.scene = new BlockScene({ width: this.displayWidth, height: this.displayHeight, resolution: this.resolution,
          blockLimit: this.blockLimit, orientation: this.orientation, flip: this.flip, vertexArray: this.vertexArray, theme: this.themeService,
          highlighting: this.auditHighlighting, animationDuration: this.animationDuration, animationOffset: this.animationOffset,
          // HACK -- Ordpool inscription image previews: scene needs atlas to register/release tx slots.
          ordpoolAtlas: this.ordpoolAtlas,
          colorFunction: this.getColorFunction() });
        // HACK -- Ordpool block layout
        this.scene.setLayout(this.blockLayoutService.layout);
        this.start();
      }
    }
  }

  compileShader(src, type): WebGLShader {
    if (!this.gl) {
      return;
    }
    const shader = this.gl.createShader(type);

    this.gl.shaderSource(shader, src);
    this.gl.compileShader(shader);

    if (!this.gl.getShaderParameter(shader, this.gl.COMPILE_STATUS)) {
      console.log(`Error compiling ${type === this.gl.VERTEX_SHADER ? 'vertex' : 'fragment'} shader:`);
      console.log(this.gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  buildShaderProgram(shaderInfo): WebGLProgram {
    if (!this.gl) {
      return;
    }
    const program = this.gl.createProgram();

    shaderInfo.forEach((desc) => {
      const shader = this.compileShader(desc.src, desc.type);
      if (shader) {
        this.gl.attachShader(program, shader);
      }
    });

    this.gl.linkProgram(program);

    if (!this.gl.getProgramParameter(program, this.gl.LINK_STATUS)) {
      console.log('Error linking shader program:');
      console.log(this.gl.getProgramInfoLog(program));
    }

    return program;
  }

  start(): void {
    // HACK -- Ordpool 3D view: while the cube field shows, the drawing does not render at all.
    if (this.cubesShown) {
      return;
    }
    this.running = true;
    this.ngZone.runOutsideAngular(() => this.doRun());
  }

  doRun(): void {
    if (this.animationFrameRequest) {
      cancelAnimationFrame(this.animationFrameRequest);
    }
    this.animationFrameRequest = requestAnimationFrame(() => this.run());
  }

  run(now?: DOMHighResTimeStamp): void {
    if (!now) {
      now = performance.now();
    }
    this.applyQueuedUpdates();
    // skip re-render if there's no change to the scene
    if (this.scene && this.gl && this.vertexArray) {
      /* SET UP SHADER UNIFORMS */
      // screen dimensions
      this.gl.uniform2f(this.gl.getUniformLocation(this.shaderProgram, 'screenSize'), this.displayWidth, this.displayHeight);
      // frame timestamp
      this.gl.uniform1f(this.gl.getUniformLocation(this.shaderProgram, 'now'), now);
      // HACK -- Ordpool artifact image previews: bind the atlas texture and
      // flush any pending canvas → texImage2D upload from a recent image arrival.
      // atlasSize is pushed every frame because the atlas can expand at runtime
      // (1024 → 2048); uSampler is constant and was set once in initCanvas().
      if (this.ordpoolAtlas) {
        this.ordpoolAtlas.bind(0);
        this.gl.uniform1f(this.ordpoolAtlasSizeUniform, this.ordpoolAtlas.size);
      }

      if (this.vertexArray.dirty) {
        /* SET UP SHADER ATTRIBUTES */
        Object.keys(attribs).forEach((key, i) => {
          this.gl.vertexAttribPointer(attribs[key].pointer,
          attribs[key].count,  // number of primitives in this attribute
          this.gl[attribs[key].type],  // type of primitive in this attribute (e.g. gl.FLOAT)
          false, // never normalised
          stride,   // distance between values of the same attribute
          attribs[key].offset);  // offset of the first value
        });

        const pointArray = this.vertexArray.getVertexData();

        if (pointArray.length) {
          this.gl.bufferData(this.gl.ARRAY_BUFFER, pointArray, this.gl.DYNAMIC_DRAW);
          this.gl.drawArrays(this.gl.TRIANGLES, 0, pointArray.length / TxSprite.vertexSize);
        }
        this.vertexArray.dirty = false;
      } else {
        const pointArray = this.vertexArray.getVertexData();
        if (pointArray.length) {
          this.gl.drawArrays(this.gl.TRIANGLES, 0, pointArray.length / TxSprite.vertexSize);
        }
      }

      if (this.readyNextFrame) {
        this.readyNextFrame = false;
        this.readyEvent.emit();
      }
    }

    /* LOOP */
    // HACK -- Ordpool artifact image previews: the procedural loading spinner
    // is driven by the `now` uniform, so the render loop must keep firing
    // while any fetch is in flight. Without this the loop would settle to
    // the 1s heartbeat as soon as scene animation ended, freezing the spinner.
    const stillAnimating = this.scene && now <= (this.scene.animateUntil + 500);
    const stillLoading = this.ordpoolAtlas?.hasPendingFetches() === true;
    if (this.running && (stillAnimating || stillLoading)) {
      this.doRun();
    } else {
      clearTimeout(this.animationHeartBeat);
      this.animationHeartBeat = window.setTimeout(() => {
        this.start();
      }, 1000);
    }
  }

  @HostListener('document:click', ['$event'])
  clickAway(event) {
    if (!this.elRef.nativeElement.contains(event.target)) {
      const currentPreview = this.selectedTx || this.hoverTx;
      if (currentPreview && this.scene) {
        this.scene.setHover(currentPreview, false);
        this.start();
      }
      this.hoverTx = null;
      this.selectedTx = null;
      this.onTxHover(null);
    }
  }

  @HostListener('pointerup', ['$event'])
  onClick(event) {
    if (!this.canvas) {
      return;
    }
    if (event.target === this.canvas.nativeElement && event.pointerType === 'touch') {
      this.setPreviewTx(event.offsetX, event.offsetY, true);
    } else if (event.target === this.canvas.nativeElement) {
      const keyMod = event.shiftKey || event.ctrlKey || event.metaKey;
      const middleClick = event.which === 2 || event.button === 1;
      this.onTxClick(event.offsetX, event.offsetY, keyMod || middleClick);
    }
  }

  @HostListener('pointermove', ['$event'])
  onPointerMove(event) {
    if (!this.canvas) {
      return;
    }
    if (event.target === this.canvas.nativeElement) {
      this.setPreviewTx(event.offsetX, event.offsetY, false);
    } else {
      this.onPointerLeave(event);
    }
  }

  @HostListener('pointerleave', ['$event'])
  onPointerLeave(event) {
    if (event.pointerType !== 'touch') {
      this.setPreviewTx(-1, -1, true);
    }
  }

  setPreviewTx(cssX: number, cssY: number, clicked: boolean = false) {
    const x = cssX * window.devicePixelRatio;
    const y = cssY * window.devicePixelRatio;
    if (this.scene && (!this.selectedTx || clicked)) {
      const selected = this.scene.getTxAt({ x, y });
      // HACK -- Ordpool: emit tooltipPosition in VIEWPORT coords (the
      // tooltip uses position: fixed). Convert canvas-local cssX/cssY
      // via the canvas's bounding rect. On tap (touch devices, no mouse
      // cursor), anchor to the tx square's bottom-right corner instead
      // of the tap point so the tooltip lands adjacent to the square.
      const canvasRect = this.canvas?.nativeElement?.getBoundingClientRect();
      const offsetLeft = canvasRect?.left ?? 0;
      const offsetTop = canvasRect?.top ?? 0;
      if (clicked && selected) {
        const ratio = window.devicePixelRatio;
        this.tooltipPosition = {
          x: offsetLeft + (selected.screenPosition.x + selected.screenPosition.s) / ratio,
          y: offsetTop + (selected.screenPosition.y + selected.screenPosition.s) / ratio,
        };
      } else {
        this.tooltipPosition = { x: offsetLeft + cssX, y: offsetTop + cssY };
      }
      const currentPreview = this.selectedTx || this.hoverTx;

      if (selected !== currentPreview) {
        if (currentPreview && this.scene) {
          this.scene.setHover(currentPreview, false);
          this.start();
        }
        if (selected) {
          if (selected && this.scene) {
            this.scene.setHover(selected, true);
            this.start();
          }
          if (clicked) {
            this.selectedTx = selected;
          } else {
            this.hoverTx = selected;
            this.onTxHover(this.hoverTx ? this.hoverTx.txid : null);
          }
        } else {
          if (clicked) {
            this.selectedTx = null;
          }
          this.hoverTx = null;
          this.onTxHover(null);
        }
      } else if (clicked) {
        if (selected === this.selectedTx) {
          this.hoverTx = this.selectedTx;
          this.selectedTx = null;
          this.onTxHover(this.hoverTx ? this.hoverTx.txid : null);
        } else {
          this.selectedTx = selected;
        }
      }
    }
  }

  setMirror(txid: string | void) {
    if (this.mirrorTx) {
      this.scene.setHover(this.mirrorTx, false);
      this.start();
    }
    if (txid && this.scene.txs[txid]) {
      this.mirrorTx = this.scene.txs[txid];
      this.scene.setHover(this.mirrorTx, true);
      this.start();
    }
  }

  updateSearchHighlight(): void {
    if (this.highlightTx && this.highlightTx.txid !== this.searchText && this.scene) {
      this.scene.setHighlight(this.highlightTx, false);
      this.start();
    } else if (this.scene?.txs && this.searchText && this.searchText.length === 64) {
      this.highlightTx = this.scene.txs[this.searchText];
      if (this.highlightTx) {
        this.scene.setHighlight(this.highlightTx, true);
        this.start();
      }
    }
  }

  setHighlightingEnabled(enabled: boolean): void {
    if (this.scene) {
      this.scene.setHighlighting(enabled);
      this.start();
    }
  }

  onTxClick(cssX: number, cssY: number, keyModifier: boolean = false) {
    if (this.scene) {
      const x = cssX * window.devicePixelRatio;
      const y = cssY * window.devicePixelRatio;
      const selected = this.scene.getTxAt({ x, y });
      // HACK -- Ordpool coinbase placeholder: hovered for its note, but no transaction to open
      if (selected && selected.txid && !isCoinbasePlaceholder(selected.txid)) {
        this.txClickEvent.emit({ tx: selected, keyModifier });
      }
    }
  }

  onTxHover(hoverId: string) {
    this.txHoverEvent.emit(hoverId);
  }

  getColorFunction(): ((tx: TxView) => Color) {
    if (this.overrideColors) {
      return this.overrideColors;
    } else if (this.filterFlags) {
      return this.getFilterColorFunction(this.filterFlags, this.gradientMode);
    } else if (this.activeFilterFlags) {
      return this.getFilterColorFunction(this.activeFilterFlags, this.gradientMode);
    } else {
      return this.getFilterColorFunction(0n, this.gradientMode);
    }
  }

  getFilterColorFunction(flags: bigint, gradient: 'fee' | 'age'): ((tx: TxView) => Color) {

    // HACK -- Ordpool flags
    // hint: ordpool always uses 'fee' gradient (not age)

    return (tx: TxView) => {

      const hasMatch = ordpoolFilterMatch(tx.bigintFlags, flags, this.filterMode);

      return ordpoolColorFunction(
        tx, this.relativeTime || (Date.now() / 1000),
        hasMatch);
    };

    /*
    return (tx: TxView) => {
      let matches = false;
      switch (this.filterMode) {
        case 'and':
          matches = (tx.bigintFlags & flags) === flags;
          break;
        case 'or':
          matches = flags === 0n || (tx.bigintFlags & flags) > 0n;
          break;
        case 'nor':
          matches = (tx.bigintFlags & flags) === 0n;
          break;
      }
      if (matches) {
        if (this.loadedTheme !== 'contrast' && this.loadedTheme !== 'bukele') {
          return (gradient === 'age') ? ageColorFunction(tx, defaultColors.fee, defaultAuditColors, this.relativeTime || (Date.now() / 1000)) : defaultColorFunction(tx, defaultColors.fee, defaultAuditColors, this.relativeTime || (Date.now() / 1000));
        } else {
          return (gradient === 'age') ? ageColorFunction(tx, contrastColors.fee, contrastAuditColors, this.relativeTime || (Date.now() / 1000)) : contrastColorFunction(tx, contrastColors.fee, contrastAuditColors, this.relativeTime || (Date.now() / 1000));
        }
      } else {
        if (this.loadedTheme !== 'contrast' && this.loadedTheme !== 'bukele') {
          return (gradient === 'age') ? { r: 1, g: 1, b: 1, a: 0.05 } : defaultColorFunction(
            tx,
            defaultColors.unmatchedfee,
            unmatchedAuditColors,
            this.relativeTime || (Date.now() / 1000)
          );
        } else {
          return (gradient === 'age') ? { r: 1, g: 1, b: 1, a: 0.05 } : contrastColorFunction(
            tx,
            contrastColors.unmatchedfee,
            unmatchedContrastAuditColors,
            this.relativeTime || (Date.now() / 1000)
          );
        }
      }
    };
    */
  }
}

// WebGL shader attributes
const attribs = {
  // HACK -- Ordpool inscription image previews: offset widened from vec2 to vec4 to carry
  // [cornerX, cornerY, isTextureFlag, packedSlot]. See _ordpool/ordpool-shaders.ts.
  offset: { type: 'FLOAT', count: 4, pointer: null, offset: 0 },
  posX: { type: 'FLOAT', count: 4, pointer: null, offset: 0 },
  posY: { type: 'FLOAT', count: 4, pointer: null, offset: 0 },
  posR: { type: 'FLOAT', count: 4, pointer: null, offset: 0 },
  colR: { type: 'FLOAT', count: 4, pointer: null, offset: 0 },
  colG: { type: 'FLOAT', count: 4, pointer: null, offset: 0 },
  colB: { type: 'FLOAT', count: 4, pointer: null, offset: 0 },
  colA: { type: 'FLOAT', count: 4, pointer: null, offset: 0 }
};
// Calculate the number of bytes per vertex based on specified attributes
const stride = Object.values(attribs).reduce((total, attrib) => {
  return total + (attrib.count * 4);
}, 0);
// Calculate vertex attribute offsets
for (let i = 0, offset = 0; i < Object.keys(attribs).length; i++) {
  const attrib = Object.values(attribs)[i];
  attrib.offset = offset;
  offset += (attrib.count * 4);
}

/* HACK -- Ordpool inscription image previews: replaced by ordpoolVertexShaderSrc / ordpoolFragmentShaderSrc
   in _ordpool/ordpool-shaders.ts. Originals preserved for upstream merge tracking.
const vertShaderSrc = `
varying lowp vec4 vColor;

// each attribute contains [x: startValue, y: endValue, z: startTime, w: rate]
// shader interpolates between start and end values at the given rate, from the given time

attribute vec2 offset;
attribute vec4 posX;
attribute vec4 posY;
attribute vec4 posR;
attribute vec4 colR;
attribute vec4 colG;
attribute vec4 colB;
attribute vec4 colA;

uniform vec2 screenSize;
uniform float now;

float smootherstep(float x) {
  x = clamp(x, 0.0, 1.0);
  float ix = 1.0 - x;
  x = x * x;
  return x / (x + ix * ix);
}

float interpolateAttribute(vec4 attr) {
  float d = (now - attr.z) * attr.w;
  float delta = smootherstep(d);
  return mix(attr.x, attr.y, delta);
}

void main() {
  vec4 screenTransform = vec4(2.0 / screenSize.x, 2.0 / screenSize.y, -1.0, -1.0);
  // vec4 screenTransform = vec4(1.0 / screenSize.x, 1.0 / screenSize.y, -0.5, -0.5);

  float radius = interpolateAttribute(posR);
  vec2 position = vec2(interpolateAttribute(posX), interpolateAttribute(posY)) + (radius * offset);

  gl_Position = vec4(position * screenTransform.xy + screenTransform.zw, 1.0, 1.0);

  float red = interpolateAttribute(colR);
  float green = interpolateAttribute(colG);
  float blue = interpolateAttribute(colB);
  float alpha = interpolateAttribute(colA);

  vColor = vec4(red, green, blue, alpha);
}
`;

const fragShaderSrc = `
varying lowp vec4 vColor;

void main() {
  gl_FragColor = vColor;
  // premultiply alpha
  gl_FragColor.rgb *= gl_FragColor.a;
}
`;
*/
