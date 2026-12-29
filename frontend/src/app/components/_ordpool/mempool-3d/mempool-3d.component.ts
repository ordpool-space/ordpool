import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, HostBinding, inject, Injector, Input, NgZone, OnDestroy, Output, TemplateRef, ViewChild } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { environment } from '@environments/environment';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { Transaction } from '@interfaces/electrs.interface';
import { bitmapBrandOrange } from '@components/_ordpool/digital-artifact-viewer/bitmap-viewer/bitmap-brand-color';
import type { Rgb } from '@components/_ordpool/cube-world/cube-field';
import type { MotionTiming } from '@components/_ordpool/cube-world/cube-motion';
import type { FrameBox } from '@components/_ordpool/cube-world/iso-framing';
import type { CubeBox } from '@components/_ordpool/cube-world/walk-collider';
import { StorageService } from '@app/services/storage.service';
import { WebGLUnavailableError } from '@components/_ordpool/cube-world/webgl-unavailable';
import { WalkOverlayComponent } from '@components/_ordpool/cube-world/walk-overlay.component';
import { isCoinbasePlaceholder } from '@components/_ordpool/block-layout/coinbase-placeholder';
import { CubeFilter, cubeColor, hexToRgb, layoutMempoolCubes, MempoolCubeLayout, NO_FILTER, Rgb as CubeRgb } from './mempool-cube-layout';
import { FullscreenIconComponent } from '@components/_ordpool/cube-world/fullscreen-icon.component';
import { StageFullscreen } from '@components/_ordpool/cube-world/stage-fullscreen';
import { WalkPanelComponent, WalkPanelPlace } from './walk-panel.component';
import { cachedTransactions } from './cached-transactions';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import type { TargetBox } from '@components/_ordpool/cube-world/walk-target';
import { firstValueFrom } from 'rxjs';
import { BlockLayoutKind, DEFAULT_BLOCK_LAYOUT, vbytesPerUnit } from '@components/_ordpool/block-layout/block-layout';

/** Field of view of the iso view: narrow, so the cubes keep their parallel edges. */
const FOV_ISO = 15;
/** Room around the iso diamond, so its corners do not touch the canvas edges. */
const ISO_FRAME_PADDING = 1.04;

type ViewState = 'orbit' | 'fly-in' | 'walk' | 'fly-out';

/** The transaction under the pointer, where the tooltip goes (viewport pixels), and whether a tap pinned it. */
export interface CubeHover {
  tx: TransactionStripped;
  position: { x: number; y: number };
  pinned: boolean;
}

/** Below this vsize a cube is too small to show a recognisable image (the 2D drawing's threshold). */
const IMAGE_MIN_VSIZE = 250;

/** The room the page gives the panel below the stage; a longer one scrolls with the page. */
const PANEL_ROOM_PX = 440;
/** The site's header stays at the top of the window while the page scrolls. */
const HEADER_PX = 64;
/** How often the walk looks for the cube in front. */
const PANEL_LOOK_MS = 100;

/** A pointer that moved less than this between press and release clicked; more, it dragged the view. */
const CLICK_SLOP_PX = 6;
/** Scrolled farther than this from where it was tapped, a cube loses its pinned tooltip. */
const SCROLLED_AWAY_PX = 60;

/**
 * The next block's transactions as a field of cubes, seen corner-on.
 *
 * A cube per transaction, sized by its vsize, coloured by its fee rate, laid
 * out with the bitmap protocol's Mondrian packing in fee-rate order. Each new
 * set of transactions moves the field: cubes that stay glide to their new
 * place, new ones fall in from above, the ones that left lift off. The
 * reader can orbit, or walk between the cubes while they move.
 *
 * Built from the shared cube-world parts (stage, field, grid, sun, framing,
 * walk); three.js loads on first use, in its own chunk.
 */
@Component({
  selector: 'app-mempool-3d',
  template: `
    <div #host class="mempool3d-host" data-testid="mempool3d-host">
      <app-walk-overlay #overlay></app-walk-overlay>
      <!-- The view's files come on first use and are asked for again while one
           is missing (withChunkRetry), so the stage can stay empty for a while. -->
      @if (!canWalk) {
        <div class="loading-note" role="status" data-testid="mempool3d-loading">
          <span class="skeleton-loader"></span>
          <span class="visually-hidden" i18n="bitmap.loading-3d">Loading the 3D view&hellip;</span>
        </div>
      }
      <div class="view-buttons">
        @if (fullscreenElement) {
          <button type="button" class="btn btn-sm fullscreen-toggle" (click)="screen.toggle()"
            [attr.aria-label]="fullscreen ? 'Exit fullscreen' : 'Enter fullscreen'" data-testid="mempool3d-fullscreen-toggle">
            <app-fullscreen-icon [active]="fullscreen"></app-fullscreen-icon>
          </button>
        }
        <button type="button" class="btn btn-sm walk-toggle" (click)="toggleWalk()" [class.active]="walking" [disabled]="!canWalk"
          [attr.aria-pressed]="walking" data-testid="mempool3d-walk-toggle">
          @if (walking) { <span i18n="mempool-3d.leave-walk">Back to the view</span> } @else { <span i18n="mempool-3d.walk">Walk</span> }
        </button>
      </div>
      @if (panel) {
        <app-walk-panel [txid]="panel.txid" [place]="panelPlace" (open)="openPanelTx($event)">
          <ng-container [ngTemplateOutlet]="walkTooltip" [ngTemplateOutletContext]="{ $implicit: panel }"></ng-container>
        </app-walk-panel>
      }
    </div>`,
  styles: [`
    :host { display: block; width: 100%; aspect-ratio: 1 / 1; }
    .mempool3d-host { position: relative; width: 100%; height: 100%; touch-action: none; user-select: none; -webkit-user-select: none; }
    .mempool3d-host > canvas { position: absolute; inset: 0; width: 100% !important; height: 100% !important; display: block; }
    /* Waits a moment, so a view that is there at once does not flash it. */
    .loading-note { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; animation: loading-note-in 0.2s 0.4s both; }
    .loading-note .skeleton-loader { width: 60%; height: 1rem; }
    @keyframes loading-note-in { from { opacity: 0; } }
    :host(.fills-screen) { aspect-ratio: auto; height: 100%; }
    .view-buttons { position: absolute; right: 8px; bottom: 8px; z-index: 5; display: flex; gap: 8px; }
    .view-buttons .btn { background: var(--panel-bg); border: 1px solid var(--panel-border); color: #fff; }
    .fullscreen-toggle { width: 32px; padding: 6px; }
    .view-buttons .walk-toggle.active { background: var(--primary); border-color: var(--primary); color: #000; }
  `],
  imports: [NgTemplateOutlet, WalkOverlayComponent, WalkPanelComponent, FullscreenIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class Mempool3dComponent implements AfterViewInit, OnDestroy {
  private zone = inject(NgZone);
  private cd = inject(ChangeDetectorRef);
  private injector = inject(Injector);

  /** The block's height, null for a block not yet mined: the cubes' faces show only what can exist there. */
  @Input() blockHeight: number | null = null;
  /** Loads a transaction in full for the faces of the nearest cubes; null for the backend's. */
  @Input() loadTransaction: ((txid: string) => Promise<Transaction>) | null = null;

  @ViewChild('host', { static: true }) host!: ElementRef<HTMLDivElement>;
  @ViewChild('overlay', { static: true }) overlay!: WalkOverlayComponent;

  /**
   * What fills the screen in fullscreen: the box around this view that also
   * holds the reader's tooltip, as the browser shows nothing outside it.
   * Null: the view offers no fullscreen.
   */
  @Input() fullscreenElement: HTMLElement | null = null;
  /** The fullscreen began or ended; the owner of `fullscreenElement` gives it its size (stage-fullscreen.scss). */
  @Output() fullscreenChange = new EventEmitter<{ on: boolean; byHand: boolean }>();

  /** Virtual bytes of a full block, for the cube sizes. */
  @Input() blockVSize = 1_000_000;
  /** Grid units across a full block, the 2D drawing's resolution. */
  @Input() resolution = 86;

  private latest: readonly TransactionStripped[] | null = null;
  @Input()
  set transactions(txs: readonly TransactionStripped[] | null | undefined) {
    this.latest = txs ?? null;
    // A burst of updates while the cubes still move becomes one move once they rest.
    this.applySoon?.();
  }

  private _layout: BlockLayoutKind = DEFAULT_BLOCK_LAYOUT;
  /** How the block is laid out, the same setting as the 2D drawing's. */
  @Input()
  set layout(a: BlockLayoutKind | null | undefined) {
    const next = a ?? DEFAULT_BLOCK_LAYOUT;
    if (next === this._layout) return;
    this._layout = next;
    this.apply?.();
  }

  private _filter: CubeFilter = NO_FILTER;
  /** The active filter chips; a cube that does not match is drawn the way the 2D drawing draws it. */
  @Input()
  set filter(f: CubeFilter | null | undefined) {
    this._filter = f ?? NO_FILTER;
    this.recolour?.();
  }

  /** The transaction under the pointer changed; null when there is none. */
  @Output() txHover = new EventEmitter<CubeHover | null>();
  /** A transaction was clicked; `keyModifier` asks for a new tab. */
  @Output() txClick = new EventEmitter<{ tx: TransactionStripped; keyModifier: boolean }>();
  /** The first frame is on the canvas. */
  @Output() ready = new EventEmitter<void>();
  /** No WebGL on this device. */
  @Output() unsupported = new EventEmitter<void>();
  /** The GPU took the context away. */
  @Output() contextLost = new EventEmitter<void>();
  /** The view could not be built, most often because the three.js chunk did not load. */
  @Output() loadFailed = new EventEmitter<void>();

  /** The reader is walking, or on the way in. */
  walking = false;

  /**
   * The owner's transaction tooltip, docked: the walk shows it for the cube in front
   * or the tapped one, so a transaction reads the same as under the pointer.
   */
  @Input({ required: true }) walkTooltip!: TemplateRef<{ $implicit: TransactionStripped }>;
  /** The transaction the walk's tooltip is about; null without one. */
  panel: TransactionStripped | null = null;
  /** The walk's tooltip appeared or went: with touch it hangs below the stage, over whatever the page has there. */
  @Output() panelShown = new EventEmitter<boolean>();
  /** The reader steers by touch, so the panel keeps clear of the sticks. */
  private touchUi = false;
  /** With touch the panel hangs below the stage; where the stage fills the screen there is no below. */
  get panelPlace(): WalkPanelPlace {
    if (!this.touchUi) return 'corner';
    return this.fullscreen ? 'top' : 'below';
  }

  readonly screen = new StageFullscreen(() => this.fullscreenElement, () => {
    this.fullscreenChange.emit({ on: this.screen.on, byHand: this.screen.byHand });
    // Back on the page mid-walk: the stage and its panel need their room there.
    if (!this.screen.on && this.walking) requestAnimationFrame(() => { if (this.walking) this.bringWalkIntoView?.(); });
    this.cd.markForCheck();
  });
  @HostBinding('class.fills-screen') get fullscreen(): boolean { return this.screen.on; }

  /** Hands the newest transactions to the scene; set once it is built. */
  private apply: (() => void) | null = null;
  /** Applies the newest transactions now, or once the cubes in motion have come to rest; set once the scene is built. */
  private applySoon: (() => void) | null = null;
  /** Recolours the cubes for the current filter; set once the scene is built. */
  private recolour: (() => void) | null = null;
  /** Starts or ends the walk; set once the scene is built. */
  private setWalk: ((on: boolean) => void) | null = null;
  /** The button waits for the scene: a click before it would name a walk nothing starts. */
  get canWalk(): boolean { return this.setWalk !== null; }
  /** Scrolls the page to the stage and the room its panel needs; set once the scene is built. */
  private bringWalkIntoView: (() => void) | null = null;
  private cleanup: (() => void) | null = null;
  private destroyed = false;

  async ngAfterViewInit(): Promise<void> {
    try {
      // Outside Angular: OrbitControls, the walk's listeners, the observers
      // and the frame loop would otherwise each end in an application-wide
      // change detection.
      await this.zone.runOutsideAngular(() => this.build());
    } catch (err) {
      this.teardown();
      if (this.destroyed) return;
      if (err instanceof WebGLUnavailableError) {
        this.zone.run(() => this.unsupported.emit());
        return;
      }
      console.error('mempool 3D view failed to start', err);
      this.zone.run(() => this.loadFailed.emit());
    }
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.walking = false;
    this.screen.dispose();
    this.teardown();
  }

  toggleWalk(): void {
    this.walking = !this.walking;
    const fills = this.walking && this.screen.enterForWalk();
    if (!this.walking) this.screen.endWalk();
    this.setWalk?.(this.walking);
    if (this.walking && !fills) this.bringWalkIntoView?.();
  }

  openPanelTx(keyModifier: boolean): void {
    if (this.panel) this.openTx(this.panel, keyModifier);
  }

  /** The transaction's page replaces this one, unless it goes to a new tab: the fullscreen ends with this page. */
  private openTx(tx: TransactionStripped, keyModifier: boolean): void {
    if (!keyModifier && this.fullscreen) {
      this.walking = false;
      this.screen.leave();
    }
    this.txClick.emit({ tx, keyModifier });
  }

  private teardown(): void {
    this.apply = null;
    this.applySoon = null;
    this.recolour = null;
    this.setWalk = null;
    this.bringWalkIntoView = null;
    const c = this.cleanup;
    this.cleanup = null;
    c?.();
  }

  private async build(): Promise<void> {
    const [THREE, { OrbitControls }, { Capsule }, { EffectComposer }, { SAOPass }, { SSAARenderPass }, css3d, {
      addSunLighting, BoxGridCollider, CameraFly, centredBox, createSunLighting, createTronGrid, CUBE_GAP, CUBE_QUALITY_PREFERENCE, CubeDresser, CubeOutline, TapWatch, WalkTarget, CubeFaceHosts, CubeField, CubeStage,
      extentNdc, fitDistance, FOV_WALK, ISO_DIR, isMobileLike, LADDER, lookAtCube, prefersReducedMotion, QualityDriver, skylineSpawnZ,
      startWalk, WORLD_UP,
    }] = await Promise.all([
      import('three'),
      import('three/examples/jsm/controls/OrbitControls.js'),
      import('three/examples/jsm/math/Capsule.js'),
      import('three/examples/jsm/postprocessing/EffectComposer.js'),
      import('three/examples/jsm/postprocessing/SAOPass.js'),
      import('three/examples/jsm/postprocessing/SSAARenderPass.js'),
      import('three/examples/jsm/renderers/CSS3DRenderer.js'),
      import('@components/_ordpool/cube-world/cube-world-parts'),
    ]);
    if (this.destroyed) return;
    // Colours as written: three's colour management turns the brand and fee
    // colours muddy under the lights (CubeStage keeps the output linear).
    THREE.ColorManagement.enabled = false;

    const hostEl = this.host.nativeElement;
    const mobile = isMobileLike();
    const reducedMotion = prefersReducedMotion();
    const unit = vbytesPerUnit(this.blockVSize, this.resolution);
    // A full block is about `resolution` units on a side; the scene is sized
    // for that, so it does not change scale with every update.
    const extent = this.resolution;
    // The field's corner sits at (-half, -half), on whole units, so the grid
    // lines and the cube edges agree.
    const half = Math.round(extent / 2);

    const undo: Array<() => void> = [];
    this.cleanup = () => { for (const u of undo.splice(0).reverse()) u(); };

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(FOV_ISO, 1, 0.1, 1000);
    camera.rotation.order = 'YXZ'; // yaw + pitch, no roll, for the walk

    let frameId: number | null = null;
    const stopLoop = () => {
      if (frameId !== null) cancelAnimationFrame(frameId);
      frameId = null;
    };
    const stage = new CubeStage(THREE, { EffectComposer, SSAARenderPass, SAOPass }, {
      host: hostEl,
      scene,
      camera,
      mobileLike: mobile,
      extent,
      onContextLost: () => {
        stopLoop();
        this.zone.run(() => this.contextLost.emit());
      },
      onResize: () => reframe(),
    });
    undo.push(() => stage.dispose());

    const controls = new OrbitControls(camera, stage.renderer.domElement);
    // Never below the floor: the field seen from underneath is no view.
    controls.maxPolarAngle = Math.PI / 2 - 0.01;
    let userMoved = false;
    const onControlsStart = () => { userMoved = true; };
    const onControlsChange = () => {
      stage.changed();
      // The view turned under the pointer: another cube may be under it now.
      pointerDirty = true;
    };
    controls.addEventListener('start', onControlsStart);
    controls.addEventListener('change', onControlsChange);
    undo.push(() => {
      controls.removeEventListener('start', onControlsStart);
      controls.removeEventListener('change', onControlsChange);
      controls.dispose();
    });

    // A block's width above the floor starts a falling cube above the iso
    // frame, so it drops into view; leaving cubes rise as far.
    const timing: MotionTiming = reducedMotion
      ? { moveMs: 1, fallMs: 1, leaveMs: 1, staggerMs: 0, dropHeight: 0 }
      : { moveMs: 900, fallMs: 700, leaveMs: 800, staggerMs: 600, dropHeight: extent };
    // The first set rains in over a longer window than an update's few cubes.
    const firstRainMs = reducedMotion ? 0 : 2200;
    const field = new CubeField(THREE, 4096, { ...timing, staggerMs: firstRainMs });
    field.group.position.set(-half, 0, -half);
    scene.add(field.group);
    undo.push(() => field.dispose());

    // ---- what the cubes show: images everywhere, faces and cats up close ----
    const electrs = this.injector.get(ElectrsApiService);
    // The faces and the panel share the transactions they load.
    const loadTransaction = cachedTransactions(this.loadTransaction ?? ((txid) => firstValueFrom(electrs.getTransaction$(txid))),
      (tx) => this.blockHeight === null || !!tx.status?.confirmed);
    const faceHost = this.injector.get(CubeFaceHosts).create({
      summary: (id) => byId.get(id),
      height: () => this.blockHeight,
      color: (id) => field.colorOf(id),
      loadTransaction,
      // A drawing landed: one more frame, through the refined path when the view is still.
      changed: () => stage.requestRender(),
    });
    const dresser = new CubeDresser(THREE, css3d, {
      group: field.group,
      canvas: stage.renderer.domElement,
      camera,
      restingBoxes: () => field.restingBoxes(),
      boxOf: (id, now) => field.boxOf(id, now),
      setImages: (rects) => field.setImages(rects),
    }, faceHost);
    field.setImageAtlas(dresser.atlas.texture);
    undo.push(() => dresser.dispose());

    const sun = createSunLighting(THREE, extent, mobile);
    addSunLighting(THREE, scene, sun);
    undo.push(() => sun.dispose());

    // ---- quality: the ladder's look, and the governor that moves along it --
    const quality = new QualityDriver(stage, sun, CUBE_QUALITY_PREFERENCE.read(this.injector.get(StorageService)), (next) => dresser.setLook(next));
    undo.push(() => quality.dispose());

    const orange = new THREE.Color(bitmapBrandOrange());
    const grid = createTronGrid(THREE, { extent, originX: half, originZ: half, color: orange.clone().multiplyScalar(0.55) });
    scene.add(grid.mesh);
    undo.push(() => grid.dispose());

    // ---- framing ---------------------------------------------------------
    let layout: MempoolCubeLayout | null = null;
    /** The box the cubes are heading for, in world coordinates. */
    const frameBox = (): FrameBox => {
      const w = layout ? Math.max(layout.width, 1) : extent;
      const d = layout ? Math.max(layout.depth, 1) : extent;
      const h = layout ? layout.maxSize : 1;
      const box = centredBox(w, d, h);
      const shiftX = w / 2 - half;
      const shiftZ = d / 2 - half;
      return { ...box, minX: box.minX + shiftX, maxX: box.maxX + shiftX, minZ: box.minZ + shiftZ, maxZ: box.maxZ + shiftZ };
    };
    const isoTarget = new THREE.Vector3();
    const isoPose = new THREE.Vector3();
    let isoDistance = 1;
    const fitIso = () => {
      const box = frameBox();
      isoTarget.set((box.minX + box.maxX) / 2, box.maxY / 2, (box.minZ + box.maxZ) / 2);
      isoDistance = fitDistance(box, [isoTarget.x, isoTarget.y, isoTarget.z], ISO_DIR, WORLD_UP, FOV_ISO, camera.aspect) * ISO_FRAME_PADDING;
      isoPose.set(ISO_DIR[0], ISO_DIR[1], ISO_DIR[2]).multiplyScalar(isoDistance).add(isoTarget);
    };
    // Back in the iso view: the near and far planes for its distance.
    const isoPlanes = () => {
      camera.near = isoDistance / 100;
      camera.far = isoDistance * 100;
      camera.updateProjectionMatrix();
    };
    /** The direction from the orbit's centre to the camera as the walk ended, for a reader who had moved the view. */
    const ownDir = new THREE.Vector3();
    /** Where the flight back from the walk ends: the reader's own direction or the iso view, at the distance that fits. */
    const orbitPose = () => userMoved ? ownDir.clone().setLength(isoDistance).add(controls.target) : isoPose;
    const reframe = () => {
      fitIso();
      // Leaving the walk ends its fullscreen, so the stage changes shape during the flight back.
      if (state === 'fly-out') fly.landAt(orbitPose());
      if (state !== 'orbit') return;
      isoPlanes();
      // A reader who moved the camera keeps their view.
      if (userMoved) return;
      controls.target.copy(isoTarget);
      camera.position.copy(isoPose);
      camera.up.set(0, 1, 0);
      camera.lookAt(controls.target);
      controls.update();
      stage.changed();
    };

    // ---- the walk ----------------------------------------------------------
    const collider = new BoxGridCollider(THREE);
    const walkSpawn = () => {
      const w = layout?.width ?? extent;
      const d = layout?.depth ?? extent;
      const slots = layout ? [...layout.slots.values()].map((s) => ({ position: { x: s.x, y: s.z }, size: s.size })) : [];
      // skylineSpawnZ counts from a field centred on the origin; this one's corner
      // is at (-half, -half).
      return { x: w / 2 - half, z: skylineSpawnZ(slots, d) + d / 2 - half };
    };
    const { walk, figure } = startWalk(
      THREE, Capsule,
      { scene, canvas: stage.renderer.domElement, overlay: this.overlay, figureMoved: () => sun.markShadowsDirty(), undo },
      { camera, collider, spawn: walkSpawn(), worldRadius: grid.fadeEndRadius },
    );
    /** The cubes the walk's panel can be about, where they are heading. */
    const panelBoxes = new Map<string, TargetBox>();
    /** The cubes as the walk collides with them: where they are heading, a street narrower. */
    const updateCollider = () => {
      const boxes: CubeBox[] = [];
      panelBoxes.clear();
      for (const [id, t] of field.targets()) {
        const edge = t.size - CUBE_GAP;
        const box = { minX: t.x - half, maxX: t.x - half + edge, minZ: t.z - half, maxZ: t.z - half + edge, height: edge };
        boxes.push(box);
        // The coinbase placeholder is no transaction to tell about.
        if (!isCoinbasePlaceholder(id)) panelBoxes.set(id, { id, ...box });
      }
      collider.setBoxes(boxes);
      const s = walkSpawn();
      walk.setSpawn(s.x, s.z);
    };

    // ---- the walk's info panel ----------------------------------------------
    const target = new WalkTarget();
    const outline = new CubeOutline(THREE, field.group, orange);
    undo.push(() => outline.dispose());
    let lookedAt = 0;
    const showPanel = (panel: TransactionStripped | null) => this.zone.run(() => {
      if (!!panel !== !!this.panel) this.panelShown.emit(!!panel);
      this.panel = panel;
      this.touchUi = this.overlay.root.nativeElement.classList.contains('touch-on');
      this.cd.markForCheck();
    });
    const tellAbout = (id: string | null) => showPanel(id === null ? null : this.latest?.find((t) => t.txid === id) ?? null);
    /** Scrolls the page just far enough to have the whole stage on the screen, and `below` it the room for the panel. */
    const bringIntoView = (below: number) => {
      const r = hostEl.getBoundingClientRect();
      const top = r.top - HEADER_PX;
      const by = top < 0 ? top : Math.min(top, Math.max(0, r.bottom + below - window.innerHeight));
      if (by !== 0) window.scrollBy({ top: by, behavior: reducedMotion ? 'auto' : 'smooth' });
    };
    /** Once per walking frame: which cube the panel is about, and the frame around it. */
    const followTarget = (now: number) => {
      if (now - lookedAt >= PANEL_LOOK_MS) {
        lookedAt = now;
        const feet = walk.capsule.start;
        const changed = target.update(panelBoxes, { x: feet.x, y: feet.y - walk.capsule.radius, z: feet.z, yaw: walk.yaw }, now);
        if (changed || this.panel?.txid !== (target.id ?? undefined)) tellAbout(target.id);
        else if (this.panel && this.touchUi !== this.overlay.root.nativeElement.classList.contains('touch-on')) showPanel(this.panel);
      }
      field.setHighlight(target.id);
      outline.show(target.id === null ? null : field.boxOf(target.id, now), camera.position);
    };
    const dropTarget = () => {
      target.clear();
      field.setHighlight(null);
      outline.show(null, camera.position);
      tellAbout(null);
    };

    this.bringWalkIntoView = () => bringIntoView(walk.startsWithTouchUi ? PANEL_ROOM_PX : 0);

    const FLY_MS = reducedMotion ? 1 : 1500;
    const fly = new CameraFly(THREE, camera);
    const physicsClock = new THREE.Clock();
    let state: ViewState = 'orbit';
    this.setWalk = (on: boolean) => {
      if (on && (state === 'orbit' || state === 'fly-out')) {
        controls.enabled = false;
        // Behind the figure at the start, looking at it and into the field.
        const view = walk.spawnView();
        figure.show();
        fly.start(view.position, view.lookAt, new THREE.Vector3(0, 1, 0), FOV_WALK, FLY_MS, performance.now());
        // Mouse look is asked for inside the click's user gesture.
        walk.request();
        state = 'fly-in';
      } else if (!on && (state === 'walk' || state === 'fly-in')) {
        walk.end();
        dropTarget();
        fitIso();
        ownDir.copy(camera.position).sub(controls.target);
        fly.start(orbitPose(),
          userMoved ? controls.target : isoTarget, new THREE.Vector3(0, 1, 0), FOV_ISO, FLY_MS, performance.now());
        state = 'fly-out';
      }
    };

    // ---- data --------------------------------------------------------------
    // The colour the 2D drawing's canvas sits on: its transparent colours
    // (a filtered-out transaction, a cat) are laid over it.
    const backdrop: CubeRgb = hexToRgb(getComputedStyle(document.documentElement).getPropertyValue('--stat-box-bg')) ?? [0x0b / 255, 0x10 / 255, 0x18 / 255];
    const byId = new Map<string, TransactionStripped>();
    const colorsFor = (txs: readonly TransactionStripped[]) => {
      const colors = new Map<string, Rgb>();
      for (const tx of txs) {
        colors.set(tx.txid, cubeColor(tx, this._filter, backdrop));
      }
      return colors;
    };
    this.recolour = () => {
      if (!this.latest) return;
      field.setColors(colorsFor(this.latest));
      // The QR codes carry the cubes' colours.
      dresser.faces.recolor();
      stage.changed();
    };

    let firstSet = true;
    let moving = false;
    let applyPending = false;
    this.applySoon = () => {
      if (moving) applyPending = true;
      else this.apply?.();
    };
    this.apply = () => {
      const txs = this.latest;
      if (!txs) return;
      const next = layoutMempoolCubes(txs, this._layout, { unitVbytes: unit, gridWidth: this.resolution });
      const colors = colorsFor(txs);
      byId.clear();
      for (const tx of txs) {
        byId.set(tx.txid, tx);
      }
      pointerDirty = true;
      // A tap while the cubes still moved may have chosen one that leaves now.
      hoverCheckedIn = null;
      const firstLayout = layout === null;
      layout = next;
      field.setLayout(next.slots, colors, performance.now());
      if (firstSet) {
        firstSet = false;
        // Updates rain in over the short window from here on.
        field.setTiming(timing);
      }
      updateCollider();
      // Largest first: they are seen first, and fill the atlas first.
      dresser.setImageCubes(txs
        .filter((t) => t.vsize >= IMAGE_MIN_VSIZE && t.flags)
        .sort((a, b) => b.vsize - a.vsize)
        .map((t) => ({ id: t.txid, flags: BigInt(t.flags as string) })));
      if (firstLayout) reframe();
      moving = true;
      sun.markShadowsDirty();
    };

    // ---- pointer: hover and click, as in the 2D drawing --------------------
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const canvas = stage.renderer.domElement;
    let pointer: { x: number; y: number; clientX: number; clientY: number } | null = null;
    let pointerDirty = false;
    let hoveredId: string | null = null;
    let pinned = false;
    /** Where the pinned cube was tapped, on the screen and on the canvas. */
    let pinnedAt = { clientX: 0, clientY: 0, x: 0, y: 0 };
    let pressedAt: { x: number; y: number } | null = null;
    /** The list the hovered cube was last looked up in; a different one may no longer hold it. */
    let hoverCheckedIn: readonly TransactionStripped[] | null = null;
    const emitHover = (h: CubeHover | null) => this.zone.run(() => this.txHover.emit(h));
    const setHover = (id: string | null, at: { clientX: number; clientY: number } | null, pin: boolean) => {
      if (id === hoveredId && pin === pinned && !pin) return;
      hoveredId = id;
      pinned = pin && id !== null;
      field.setHighlight(id);
      dresser.point(id);
      stage.requestRender();
      const tx = id ? byId.get(id) : undefined;
      emitHover(tx && at ? { tx, position: { x: at.clientX, y: at.clientY }, pinned } : null);
    };
    const pick = (): string | null => {
      if (!pointer) return null;
      const r = canvas.getBoundingClientRect();
      ndc.set((pointer.x / r.width) * 2 - 1, -(pointer.y / r.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      return field.pick(raycaster);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      pointer = { x: e.offsetX, y: e.offsetY, clientX: e.clientX, clientY: e.clientY };
      pointerDirty = true;
    };
    const onPointerLeave = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      pointer = null;
      if (!pinned) setHover(null, null, false);
    };
    const onPointerDown = (e: PointerEvent) => { pressedAt = { x: e.clientX, y: e.clientY }; };
    const onPointerUp = (e: PointerEvent) => {
      const from = pressedAt;
      pressedAt = null;
      if (state !== 'orbit' || !from || Math.hypot(e.clientX - from.x, e.clientY - from.y) > CLICK_SLOP_PX) return;
      pointer = { x: e.offsetX, y: e.offsetY, clientX: e.clientX, clientY: e.clientY };
      const id = pick();
      if (e.pointerType === 'touch') {
        // A tap shows the tooltip and pins it, as in the 2D drawing; a tap
        // on the same cube or on empty floor lets it go.
        setHover(id === hoveredId && pinned ? null : id, pointer, id !== null);
        pinnedAt = pointer;
        // A lifted finger points at nothing: no cube that moves here later is hovered.
        pointer = null;
        return;
      }
      const tx = id ? byId.get(id) : undefined;
      // The coinbase placeholder shows its note on hover, but is no transaction to open.
      if (tx && !isCoinbasePlaceholder(tx.txid)) {
        const keyModifier = e.shiftKey || e.ctrlKey || e.metaKey || e.button === 1;
        this.zone.run(() => this.openTx(tx, keyModifier));
      }
    };
    // The tooltip stands still on the screen while the page scrolls: once its
    // cube has gone from under it, it would lie over what the reader scrolled to.
    const onScroll = () => {
      if (!pinned) return;
      const r = canvas.getBoundingClientRect();
      if (Math.hypot(r.left + pinnedAt.x - pinnedAt.clientX, r.top + pinnedAt.y - pinnedAt.clientY) > SCROLLED_AWAY_PX) setHover(null, null, false);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointerup', onPointerUp);
    undo.push(() => {
      window.removeEventListener('scroll', onScroll);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
    });

    // ---- taps on the walk --------------------------------------------------
    // Listened for on the host: the stick zones cover the canvas's lower half
    // and take its touches. A tap on the move stick itself is steering.
    const taps = new TapWatch();
    const STICK_RADIUS_PX = 60;
    const onStick = (e: PointerEvent) => {
      const z = this.overlay.joyZoneL.nativeElement.getBoundingClientRect();
      return Math.hypot(e.clientX - (z.left + z.width / 2), e.clientY - (z.top + z.height / 2)) <= STICK_RADIUS_PX;
    };
    const onWalkDown = (e: PointerEvent) => {
      const on = e.target as Node;
      const zones = [this.overlay.joyZoneL.nativeElement, this.overlay.joyZoneR.nativeElement];
      const mouse = e.pointerType === 'mouse';
      if (state !== 'walk' || !(on === canvas || zones.some((z) => z.contains(on)))) return;
      // A mouse that looks around chooses what is in the middle of the view; a free one takes the look first.
      if (mouse ? document.pointerLockElement !== canvas : zones[0].contains(on) && onStick(e)) return;
      taps.press(e.pointerId, e.clientX, e.clientY, e.timeStamp);
    };
    const onWalkMove = (e: PointerEvent) => taps.move(e.pointerId, e.clientX, e.clientY);
    const onWalkUp = (e: PointerEvent) => {
      if (!taps.release(e.pointerId, e.clientX, e.clientY, e.timeStamp) || state !== 'walk') return;
      const r = canvas.getBoundingClientRect();
      if (document.pointerLockElement === canvas) ndc.set(0, 0);
      else ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const id = field.pick(raycaster);
      target.tap(id !== null && panelBoxes.has(id) ? id : null, performance.now());
      tellAbout(target.id);
    };
    const onWalkCancel = (e: PointerEvent) => taps.cancel(e.pointerId);
    hostEl.addEventListener('pointerdown', onWalkDown, true);
    hostEl.addEventListener('pointermove', onWalkMove, true);
    hostEl.addEventListener('pointerup', onWalkUp, true);
    hostEl.addEventListener('pointercancel', onWalkCancel, true);
    undo.push(() => {
      hostEl.removeEventListener('pointerdown', onWalkDown, true);
      hostEl.removeEventListener('pointermove', onWalkMove, true);
      hostEl.removeEventListener('pointerup', onWalkUp, true);
      hostEl.removeEventListener('pointercancel', onWalkCancel, true);
    });

    // ---- frame loop --------------------------------------------------------
    let firstFrameDrawn = false;
    let lastFrameAt = performance.now();
    const loop = () => {
      frameId = requestAnimationFrame(loop);
      const now = performance.now();
      const rawDt = (now - lastFrameAt) / 1000;
      const frameDt = Math.min(rawDt, 0.1);
      lastFrameAt = now;
      let cameraMoving = false;
      switch (state) {
        case 'orbit':
          controls.update();
          break;
        case 'fly-in':
          cameraMoving = true;
          if (fly.step(now)) {
            state = 'walk';
            physicsClock.getDelta();
            walk.begin();
            // The iso near plane would clip the cube the walker stands on.
            camera.near = 0.05;
            camera.far = isoDistance * 100;
            camera.updateProjectionMatrix();
          }
          break;
        case 'walk': {
          cameraMoving = true;
          const dt = physicsClock.getDelta();
          if (stage.offScreen) walk.skipFrame(); else { walk.frame(dt); figure.frame(dt); followTarget(now); }
          break;
        }
        case 'fly-out':
          cameraMoving = true;
          if (fly.step(now)) {
            state = 'orbit';
            walk.finish();
            figure.hide();
            isoPlanes();
            controls.enabled = true;
            stage.settle();
          }
          break;
      }
      const fieldWasMoving = moving;
      if (moving) {
        moving = field.update(now);
        if (!moving && applyPending) {
          applyPending = false;
          this.apply?.();
        }
        // The shadows follow the cubes while they move, and once more for
        // where they came to rest.
        sun.markShadowsDirty();
        if (!moving && !cameraMoving) stage.settle();
      }
      // Another block, or the transaction left this one: its tooltip goes, a pinned one too.
      if (hoveredId !== null && (!this.latest || hoverCheckedIn !== this.latest)) {
        hoverCheckedIn = this.latest;
        if (!this.latest?.some((t) => t.txid === hoveredId)) setHover(null, null, false);
      }
      // Hover follows the pointer, and the cubes or the view moving under a still one.
      // One pick per frame at most, only in the overview.
      if (state === 'orbit' && pointer && !pinned && (pointerDirty || moving)) {
        pointerDirty = false;
        setHover(pick(), pointer, false);
      } else if (state !== 'orbit' && hoveredId !== null) {
        setHover(null, null, false);
      }
      // The cats turn only on the walk, where every frame is drawn anyway; in
      // the still overview they stand, so the view settles and its shadows
      // are not drawn again each frame.
      const turnCats = state === 'walk' && quality.look.cats && !stage.offScreen;
      const { redraw, catsTurned } = dresser.frame(now, frameDt, fieldWasMoving, turnCats);
      if (redraw) stage.requestRender();
      if (catsTurned) sun.markShadowsDirty();
      const continuous = moving || cameraMoving;
      stage.plain = dresser.frames.open.size > 0;
      const drew = stage.frame(continuous);
      if (drew) dresser.frames.render(camera, stage.width, stage.height);
      quality.frame(rawDt, now, drew, continuous);
      if (!firstFrameDrawn && stage.directFrames + stage.refinedFrames > 0) {
        firstFrameDrawn = true;
        this.zone.run(() => this.ready.emit());
      }
    };

    if (environment.testHooks) {
      // The component's walk switch, for the hook's methods (whose `this` is the hook).
      const walkTo = (on: boolean) => { this.walking = on; this.setWalk?.(on); if (on) this.bringWalkIntoView?.(); };
      const hook = {
        get state() { return state; },
        get cubes() { return field.count; },
        get moving() { return moving; },
        get directFrames() { return stage.directFrames; },
        get refinedFrames() { return stage.refinedFrames; },
        get layout() { return layout ? { width: layout.width, depth: layout.depth, count: layout.slots.size } : null; },
        /** Where cube `txid` is headed, in field units, or null when it is not in the layout. */
        target(txid: string) { return field.targets().get(txid) ?? null; },
        /** Where cube `txid` is drawn now. */
        pose(txid: string) { return field.posesAt(performance.now()).get(txid) ?? null; },
        get camPos() { return [camera.position.x, camera.position.y, camera.position.z]; },
        get hovered() { return hoveredId; },
        /** The cubes that carry faces, nearest first, and whether each loaded its full transaction; and the cats on top. */
        get faces() { return { cubes: dresser.faces.state, cats: dresser.faces.catCount, pages: dresser.frames.state }; },
        /** The quality: the rung, its look, the pixel ratio drawn with, and whether the governor runs. */
        get quality() { return quality.state; },
        /**
         * Measures each rung in `rungs` on the walk: the walker circles (W
         * and a turn held) while the frames are recorded (QualityDriver.bench).
         */
        async bench(rungs: number[], seconds = 3, warmupS = 1) {
          if (state !== 'walk') {
            walkTo(true);
            while ((state as ViewState) !== 'walk') await new Promise((r) => setTimeout(r, 100));
          }
          walk.setKey('KeyW', true);
          walk.setKey('ArrowLeft', true);
          const out = (await quality.bench(rungs, seconds, warmupS)).map((m) => ({ ...m, dressed: dresser.faces.state.length }));
          walk.setKey('KeyW', false);
          walk.setKey('ArrowLeft', false);
          return out;
        },
        /** How many rungs the ladder has. */
        get ladderLength() { return LADDER.length; },
        /** Puts the view on rung `n` of the ladder (the benchmark measures each). */
        setRung(n: number) { quality.setRung(n); },
        /** The image atlas: images loaded, and the cubes that show one. */
        get images() { return dresser.images; },
        /**
         * In the overview, puts the camera close to cube `txid`, looking at it
         * from `dir` (default the iso direction) at `k` times its edge, with a
         * field of view of `fov` degrees (default the overview's). Returns
         * false when the cube is not in the field or the view is not the overview.
         */
        viewCube(txid: string, dir: [number, number, number] = [1, 1, 1], k = 2.5, fov = FOV_ISO) {
          const box = field.boxOf(txid, performance.now());
          if (!box || state !== 'orbit') return false;
          userMoved = true;
          lookAtCube(THREE, camera, controls, box, field.group.position, dir, k, fov);
          stage.changed();
          return true;
        },
        /** Every cube's id with its edge in slots, largest first; for picking one to look at. */
        get cubeSizes() { return [...field.targets().entries()].sort((a, b) => b[1].size - a[1].size).map(([id, t]) => [id, t.size] as const); },
        /** The flags of cube `txid` as its summary carries them (decimal string), or null. */
        flagsOf(txid: string) { return byId.get(txid)?.flags ?? null; },
        colorOf(txid: string) { return field.colorOf(txid) ?? null; },
        /** Where cube `txid`'s top centre is on screen, in viewport pixels, or null. */
        screenPoint(txid: string) {
          const t = field.targets().get(txid);
          if (!t) return null;
          const edge = t.size - CUBE_GAP;
          const p = new THREE.Vector3(t.x - half + edge / 2, edge, t.z - half + edge / 2).project(camera);
          const r = canvas.getBoundingClientRect();
          return { x: r.left + (p.x + 1) / 2 * r.width, y: r.top + (1 - p.y) / 2 * r.height };
        },
        get pos() { return [walk.capsule.end.x, walk.capsule.end.y, walk.capsule.end.z]; },
        get onFloor() { return walk.onFloor; },
        /** The cube the walk's panel is about, and whether a tap chose it. */
        get panelTarget() { return { id: target.id, tapped: target.tapped }; },
        /** Puts the walker in front of cube `txid`, `gap` from its near face, looking at it. */
        standAt(txid: string, gap = 0.4) {
          const b = panelBoxes.get(txid);
          if (!b || state !== 'walk') return false;
          const x = (b.minX + b.maxX) / 2;
          const z = b.maxZ + walk.capsule.radius + gap;
          walk.capsule.translate(new THREE.Vector3(x - walk.capsule.start.x, walk.capsule.radius - walk.capsule.start.y, z - walk.capsule.start.z));
          walk.velocity.set(0, 0, 0);
          walk.yaw = 0;
          return true;
        },
        get vel() { return [walk.velocity.x, walk.velocity.y, walk.velocity.z]; },
        /** The left stick's and the right stick's deflection, as nipplejs reports them to the walk. */
        get joy() { return { fwd: walk.joy.fwd, right: walk.joy.right }; },
        get look() { return { x: walk.look.x, y: walk.look.y }; },
        /** Camera Euler angles, order YXZ: [pitch, yaw, roll]. */
        get camRot() { return [camera.rotation.x, camera.rotation.y, camera.rotation.z]; },
        /** Largest |x| and |y| of the field's box in normalised device coordinates: within 1 is in view. */
        get sceneExtentNdc() {
          return extentNdc(frameBox(), (corner) => new THREE.Vector3(...corner).project(camera));
        },
        /** Runs the walk frame N times at a fixed dt: headless rAF is throttled. */
        tick(frames: number = 1, dt: number = 1 / 60) {
          if (state !== 'walk') return;
          for (let i = 0; i < frames; i++) { walk.frame(dt); figure.frame(dt); }
        },
        /** The walker's figure: whether it is loaded and shown, and the clip it plays. */
        get figure() { const f = figure.loaded; return f ? { visible: f.visible, clip: f.clip } : null; },
        setKey(code: string, down: boolean) { walk.setKey(code, down); },
      };
      (window as unknown as { __mempool3d?: unknown }).__mempool3d = hook;
      undo.push(() => { delete (window as unknown as { __mempool3d?: unknown }).__mempool3d; });
    }

    fitIso();
    reframe();
    this.apply();
    loop();
    undo.push(stopLoop);
    stage.watchSize();
    // The button reflects the walk and opens once there is one to start; it lives in Angular's view.
    this.zone.run(() => this.cd.markForCheck());
  }
}
