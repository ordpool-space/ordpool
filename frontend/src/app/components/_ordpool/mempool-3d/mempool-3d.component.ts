import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, inject, Input, LOCALE_ID, NgZone, OnDestroy, Output, ViewChild } from '@angular/core';
import { formatNumber } from '@angular/common';
import { firstValueFrom } from 'rxjs';
import { environment } from '@environments/environment';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { Transaction } from '@interfaces/electrs.interface';
import { bitmapBrandOrange } from '@components/_ordpool/digital-artifact-viewer/bitmap-viewer/bitmap-brand-color';
import { CameraFly } from '@components/_ordpool/cube-world/camera-fly';
import { CUBE_GAP, CubeField, Rgb } from '@components/_ordpool/cube-world/cube-field';
import { MotionTiming } from '@components/_ordpool/cube-world/cube-motion';
import { CubeStage, isMobileLike, prefersReducedMotion, WebGLUnavailableError } from '@components/_ordpool/cube-world/cube-stage';
import { centredBox, fitDistance, FrameBox, ISO_DIR, WORLD_UP } from '@components/_ordpool/cube-world/iso-framing';
import { addSunLighting, createSunLighting } from '@components/_ordpool/cube-world/sun-lighting';
import { createTronGrid } from '@components/_ordpool/cube-world/tron-grid';
import { BoxGridCollider, CubeBox } from '@components/_ordpool/cube-world/walk-collider';
import { EYE_Y, FOV_WALK, PLAYER_HEIGHT, WALK_FOLLOW, WalkController } from '@components/_ordpool/cube-world/walk-controller';
import { WalkFigureSlot } from '@components/_ordpool/cube-world/walk-figure';
import { WalkOverlayComponent } from '@components/_ordpool/cube-world/walk-overlay.component';
import { spawnZ } from '@components/_ordpool/cube-world/walk-physics';
import { isCoinbasePlaceholder } from '@components/_ordpool/block-layout/coinbase-placeholder';
import { CubeFaces, FaceReach } from '@components/_ordpool/cube-world/cube-faces';
import { CubeImageAtlas, CubeImageKind } from '@components/_ordpool/cube-world/cube-image-atlas';
import { deviceHints, Governor, LADDER, Look, loadQuality, saveQuality, startRung, TOUCH_DOWN_SECONDS, TOUCH_UP_SECONDS } from '@components/_ordpool/cube-world/cube-quality';
import { OrdpoolTransactionFlags } from 'ordpool-parser';
import { CubeFaceDetailLoader } from '@components/_ordpool/cube-world/cube-face-detail';
import { FaceTx } from '@components/_ordpool/cube-world/cube-face-content';
import { ElectrsApiService } from '@app/services/electrs-api.service';
import { OrdApiService } from '@app/services/ordinals/ord-api.service';
import { StateService } from '@app/services/state.service';
import { FeeRoundingPipe } from '@app/shared/pipes/fee-rounding/fee-rounding.pipe';
import { CubeFilter, cubeColor, hexToRgb, layoutMempoolCubes, MempoolCubeLayout, NO_FILTER, Rgb as CubeRgb } from './mempool-cube-layout';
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

/**
 * How far the cubes' faces reach, by their size on screen: the walk and a
 * zoomed-in overview dress the cubes that fill the view, the whole-block
 * overview none.
 */
const FACE_REACH: FaceReach = { minShare: 0.08, max: 24, detailMax: 6, px: 128 };
/** Frames between two choices of the cubes that carry faces. */
const FACE_EVERY = 8;
/** Below this vsize a cube is too small to show a recognisable image (the 2D drawing's threshold). */
const IMAGE_MIN_VSIZE = 250;

/** Which image route a transaction's image comes from, by its image flags (the 2D drawing's priority), or null. */
export function cubeImageKind(flags: bigint): CubeImageKind | null {
  if (flags & OrdpoolTransactionFlags.ordpool_inscription_image) return 'inscription';
  if (flags & OrdpoolTransactionFlags.ordpool_stamp_image) return 'stamp';
  if (flags & OrdpoolTransactionFlags.ordpool_atomical_image) return 'atomical';
  return null;
}

/** A pointer that moved less than this between press and release clicked; more, it dragged the view. */
const CLICK_SLOP_PX = 6;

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
      <button type="button" class="btn btn-sm walk-toggle" (click)="toggleWalk()" [class.active]="walking"
        [attr.aria-pressed]="walking" data-testid="mempool3d-walk-toggle">
        @if (walking) { <span i18n="mempool-3d.leave-walk">Back to the view</span> } @else { <span i18n="mempool-3d.walk">Walk</span> }
      </button>
    </div>`,
  styles: [`
    :host { display: block; width: 100%; aspect-ratio: 1 / 1; }
    .mempool3d-host { position: relative; width: 100%; height: 100%; touch-action: none; user-select: none; -webkit-user-select: none; }
    .mempool3d-host > canvas { position: absolute; inset: 0; width: 100% !important; height: 100% !important; display: block; }
    .walk-toggle { position: absolute; right: 8px; bottom: 8px; z-index: 5; background: var(--panel-bg); border: 1px solid var(--panel-border); color: #fff; }
    .walk-toggle.active { background: var(--primary); border-color: var(--primary); color: #000; }
  `],
  imports: [WalkOverlayComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class Mempool3dComponent implements AfterViewInit, OnDestroy {
  private zone = inject(NgZone);
  private cd = inject(ChangeDetectorRef);
  private locale = inject(LOCALE_ID);
  private stateService = inject(StateService);
  private electrs = inject(ElectrsApiService);
  private ordApi = inject(OrdApiService);

  /** The block's height, null for a block not yet mined: the cubes' faces show only what can exist there. */
  @Input() blockHeight: number | null = null;
  /** Loads a transaction in full for the faces of the nearest cubes; the backend's by default. */
  @Input() loadTransaction: (txid: string) => Promise<Transaction> = (txid) => firstValueFrom(this.electrs.getTransaction$(txid));

  @ViewChild('host', { static: true }) host!: ElementRef<HTMLDivElement>;
  @ViewChild('overlay', { static: true }) overlay!: WalkOverlayComponent;

  /** Virtual bytes of a full block, for the cube sizes. */
  @Input() blockVSize = 1_000_000;
  /** Grid units across a full block, the 2D drawing's resolution. */
  @Input() resolution = 86;

  private latest: readonly TransactionStripped[] | null = null;
  @Input()
  set transactions(txs: readonly TransactionStripped[] | null | undefined) {
    this.latest = txs ?? null;
    this.apply?.();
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

  /** Hands the newest transactions to the scene; set once it is built. */
  private apply: (() => void) | null = null;
  /** Recolours the cubes for the current filter; set once the scene is built. */
  private recolour: (() => void) | null = null;
  /** Starts or ends the walk; set once the scene is built. */
  private setWalk: ((on: boolean) => void) | null = null;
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
    this.teardown();
  }

  toggleWalk(): void {
    this.walking = !this.walking;
    this.setWalk?.(this.walking);
  }

  private teardown(): void {
    this.apply = null;
    this.recolour = null;
    this.setWalk = null;
    const c = this.cleanup;
    this.cleanup = null;
    c?.();
  }

  private async build(): Promise<void> {
    const [THREE, { OrbitControls }, { Capsule }, { EffectComposer }, { SAOPass }, { SSAARenderPass }] = await Promise.all([
      import('three'),
      import('three/examples/jsm/controls/OrbitControls.js'),
      import('three/examples/jsm/math/Capsule.js'),
      import('three/examples/jsm/postprocessing/EffectComposer.js'),
      import('three/examples/jsm/postprocessing/SAOPass.js'),
      import('three/examples/jsm/postprocessing/SSAARenderPass.js'),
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

    // ---- the cubes' faces, near the eye only -----------------------------
    const feeRounding = new FeeRoundingPipe(this.locale);
    const loader = new CubeFaceDetailLoader(
      (txid) => this.loadTransaction(txid),
      async (block, tx) => {
        try {
          const lookup = await firstValueFrom(this.ordApi.getRuneLookup(block, tx));
          return lookup.rune?.entry.spaced_rune ?? null;
        } catch {
          // ord gave no answer: the face shows the rune's id instead.
          return null;
        }
      },
    );
    const faceFont = getComputedStyle(document.body).fontFamily || 'sans-serif';
    const faces = new CubeFaces(THREE, {
      tx: (id): FaceTx | null => {
        const t = byId.get(id);
        if (!t || isCoinbasePlaceholder(t.txid)) return null;
        return { txid: t.txid, fee: t.fee, vsize: t.vsize, value: t.value, rate: t.rate, flags: t.flags ? BigInt(t.flags) : 0n };
      },
      height: () => this.blockHeight,
      color: (id) => field.colorOf(id),
      rate: (r) => (this.stateService.rateUnits$.value === 'wu'
        ? [feeRounding.transform(r / 4), 'sat/WU']
        : [feeRounding.transform(r), 'sat/vB']),
      num: (n) => formatNumber(n, this.locale, '1.0-0'),
      url: (txid) => `${this.stateService.env.MEMPOOL_WEBSITE_URL}/tx/${txid}`,
      detail: (txid, artifacts) => loader.load(txid, this.blockHeight, artifacts),
      font: faceFont,
      // A drawing landed: one more frame, through the refined path when the view is still.
      changed: () => stage.requestRender(),
    }, FACE_REACH);
    field.group.add(faces.group);
    undo.push(() => faces.dispose());
    let faceFrame = 0;
    /** Set when the cubes to dress may have changed: the camera or the field moved, or a new layout came. */
    let facesStale = true;
    const faceEye = new THREE.Vector3();
    const faceDir = new THREE.Vector3();
    const lastView = new THREE.Matrix4();
    /**
     * The faces' share of a frame: they follow moving cubes, are chosen again
     * (at most every FACE_EVERY frames) when the view or the field changed,
     * and the cats turn while walking. Returns whether the cats moved.
     */
    const facesFrame = (now: number, dt: number, fieldMoving: boolean, walking: boolean) => {
      if (fieldMoving) {
        faces.follow((id) => field.boxOf(id, now));
        facesStale = true;
      }
      if (!camera.matrixWorld.equals(lastView)) {
        lastView.copy(camera.matrixWorld);
        facesStale = true;
      }
      if (++faceFrame >= FACE_EVERY && facesStale) {
        faceFrame = 0;
        facesStale = false;
        faceEye.copy(camera.position).sub(field.group.position);
        camera.getWorldDirection(faceDir);
        faces.update(field.boxesAt(now), { eye: faceEye, dir: faceDir, fov: camera.fov, aspect: camera.aspect });
      }
      // The cats turn only on the walk, where every frame is drawn anyway; in
      // the still overview they stand, so the view settles and its shadows
      // are not drawn again each frame.
      return walking && faces.animate(dt);
    };

    // ---- images on the artifact faces of every image-bearing cube ----------
    const atlas = new CubeImageAtlas(THREE);
    field.setImageAtlas(atlas.texture);
    undo.push(() => atlas.dispose());
    /** The cubes that show an image, largest first: they are seen first, and fill the atlas first. */
    let imageIds: string[] = [];
    const placeImages = () => {
      const rects = new Map();
      for (const id of imageIds) {
        const r = atlas.rect(id);
        if (r) rects.set(id, r);
      }
      field.setImages(rects);
    };
    atlas.onChange = placeImages;
    const syncImages = (txs: readonly TransactionStripped[]) => {
      const wanted = txs
        .filter((t) => t.vsize >= IMAGE_MIN_VSIZE && t.flags)
        .map((t) => [t, cubeImageKind(BigInt(t.flags as string))] as const)
        .filter((e): e is readonly [TransactionStripped, CubeImageKind] => e[1] !== null)
        .sort((a, b) => b[0].vsize - a[0].vsize);
      imageIds = wanted.map(([t]) => t.txid);
      atlas.sync(new Map(wanted.map(([t, k]) => [t.txid, k])));
      placeImages();
    };

    const sun = createSunLighting(THREE, extent, mobile);
    addSunLighting(THREE, scene, sun);
    undo.push(() => sun.dispose());

    // ---- quality: the ladder's look, and the governor that moves along it --
    const quality = loadQuality();
    const hints = deviceHints(stage.renderer.getContext());
    let rung = startRung(quality, hints);
    let look: Look = LADDER[rung];
    const applyLook = (next: Look) => {
      look = next;
      stage.setLook(next);
      sun.setShadows(next.shadows);
      faces.setReach({ ...FACE_REACH, max: next.faces, detailMax: next.details, px: next.facePx });
    };
    applyLook(look);
    // A pinned tier holds; auto lets the governor move and keeps the rung that held as this device's.
    const governor = quality.choice === 'auto'
      ? new Governor(rung, undefined, hints.touch ? { downSeconds: TOUCH_DOWN_SECONDS, upSeconds: TOUCH_UP_SECONDS } : undefined)
      : null;
    if (governor) governor.stable = (held) => saveQuality({ choice: 'auto', rung: held });
    /** Set while the benchmark measures: the governor stands still, the frames are recorded. */
    let benchSink: { frames: number[]; busy: number[] } | null = null;
    const setRung = (next: number) => {
      rung = Math.max(0, Math.min(LADDER.length - 1, next));
      applyLook(LADDER[rung]);
    };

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
    const reframe = () => {
      fitIso();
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
    // Back far enough that no cube top rises above two thirds of the upper
    // half of the walk's field of view: the walk opens on the skyline.
    const spawnMaxElevation = THREE.MathUtils.degToRad(FOV_WALK / 2) * (2 / 3);
    const walkSpawn = () => {
      const w = layout?.width ?? extent;
      const d = layout?.depth ?? extent;
      const slots = layout ? [...layout.slots.values()].map((s) => ({ position: { x: s.x, y: s.z }, size: s.size })) : [];
      // spawnZ counts from a field centred on the origin; this one's corner
      // is at (-half, -half).
      return { x: w / 2 - half, z: spawnZ(slots, d, EYE_Y, spawnMaxElevation, 2) + d / 2 - half };
    };
    const walk = new WalkController(THREE, Capsule, {
      classHost: this.overlay.root.nativeElement,
      canvas: stage.renderer.domElement,
      joyZoneLeft: this.overlay.joyZoneL.nativeElement,
      joyZoneRight: this.overlay.joyZoneR.nativeElement,
      jumpButton: this.overlay.jumpBtn.nativeElement,
    }, { camera, collider, spawn: walkSpawn(), worldRadius: grid.fadeEndRadius, follow: WALK_FOLLOW });
    undo.push(() => walk.dispose());
    // The walker, seen from behind: a figure of grid lines in the brand orange.
    const figure = new WalkFigureSlot(THREE, scene, walk, PLAYER_HEIGHT, '#FF9900', undefined, () => sun.markShadowsDirty());
    undo.push(() => figure.dispose());
    /** The cubes as the walk collides with them: where they are heading, a street narrower. */
    const updateCollider = () => {
      const boxes: CubeBox[] = [];
      for (const t of field.targets().values()) {
        const edge = t.size - CUBE_GAP;
        boxes.push({ minX: t.x - half, maxX: t.x - half + edge, minZ: t.z - half, maxZ: t.z - half + edge, height: edge });
      }
      collider.setBoxes(boxes);
      const s = walkSpawn();
      walk.setSpawn(s.x, s.z);
    };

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
        fitIso();
        fly.start(userMoved ? camera.position.clone().sub(controls.target).setLength(isoDistance).add(controls.target) : isoPose,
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
      faces.recolor();
      stage.changed();
    };

    let firstSet = true;
    let moving = false;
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
      const firstLayout = layout === null;
      layout = next;
      field.setLayout(next.slots, colors, performance.now());
      if (firstSet) {
        firstSet = false;
        // Updates rain in over the short window from here on.
        field.setTiming(timing);
      }
      updateCollider();
      syncImages(txs);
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
    let pressedAt: { x: number; y: number } | null = null;
    const emitHover = (h: CubeHover | null) => this.zone.run(() => this.txHover.emit(h));
    const setHover = (id: string | null, at: { clientX: number; clientY: number } | null, pin: boolean) => {
      if (id === hoveredId && pin === pinned && !pin) return;
      hoveredId = id;
      pinned = pin && id !== null;
      field.setHighlight(id);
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
        return;
      }
      const tx = id ? byId.get(id) : undefined;
      // The coinbase placeholder shows its note on hover, but is no transaction to open.
      if (tx && !isCoinbasePlaceholder(tx.txid)) {
        const keyModifier = e.shiftKey || e.ctrlKey || e.metaKey || e.button === 1;
        this.zone.run(() => this.txClick.emit({ tx, keyModifier }));
      }
    };
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointerup', onPointerUp);
    undo.push(() => {
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointerup', onPointerUp);
    });

    // ---- frame loop --------------------------------------------------------
    let firstFrameDrawn = false;
    let lastFrameAt = performance.now();
    let drewLast = false;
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
          if (stage.offScreen) walk.skipFrame(); else { walk.frame(dt); figure.frame(dt); }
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
        // The shadows follow the cubes while they move, and once more for
        // where they came to rest.
        sun.markShadowsDirty();
        if (!moving && !cameraMoving) stage.settle();
      }
      // Hover follows the pointer, and the cubes or the view moving under a still one.
      // One pick per frame at most, only in the overview.
      if (state === 'orbit' && pointer && !pinned && (pointerDirty || moving)) {
        pointerDirty = false;
        setHover(pick(), pointer, false);
      } else if (state !== 'orbit' && hoveredId !== null) {
        setHover(null, null, false);
      }
      // Images that arrived go to the GPU, a few times a second at most.
      if (atlas.flush(now)) stage.requestRender();
      // Cats turn over their cubes: the view and their shadows draw on.
      const catsTurning = look.cats && !stage.offScreen && facesFrame(now, frameDt, fieldWasMoving, state === 'walk');
      if (!look.cats) facesFrame(now, frameDt, fieldWasMoving, false);
      if (catsTurning) sun.markShadowsDirty();
      const continuous = moving || cameraMoving || catsTurning;
      const drew = stage.frame(continuous);
      // The governor sees only frames drawn back to back: a still view drawn
      // on demand says nothing about the frame rate.
      if (benchSink && drew && drewLast && continuous) {
        benchSink.frames.push(rawDt * 1000);
        benchSink.busy.push(performance.now() - now);
      }
      if (governor && !benchSink && drew && drewLast && continuous) {
        const next = governor.sample(rawDt, (performance.now() - now) / 1000);
        if (next !== null) setRung(next);
      }
      drewLast = drew && continuous;
      if (!firstFrameDrawn && stage.directFrames + stage.refinedFrames > 0) {
        firstFrameDrawn = true;
        this.zone.run(() => this.ready.emit());
      }
    };

    if (environment.testHooks) {
      // The component's walk switch, for the hook's methods (whose `this` is the hook).
      const walkTo = (on: boolean) => { this.walking = on; this.setWalk?.(on); };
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
        get faces() { return { cubes: faces.state, cats: faces.catCount }; },
        /** The quality: the rung, its look, the pixel ratio drawn with, and whether the governor runs. */
        get quality() { return { rung, look, pixelRatio: stage.pixelRatio, auto: governor !== null, renderer: hints.renderer }; },
        /**
         * Measures each rung in `rungs` on the walk: the walker circles (W
         * and a turn held) for `warmupS` seconds, then for `seconds` the
         * frame intervals and the frame's own work are recorded, with the
         * draw calls of the last frame. The governor stands still meanwhile.
         */
        async bench(rungs: number[], seconds = 3, warmupS = 1) {
          const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
          if (state !== 'walk') {
            walkTo(true);
            while ((state as ViewState) !== 'walk') await wait(100);
          }
          walk.setKey('KeyW', true);
          walk.setKey('ArrowLeft', true);
          const out: Array<{ rung: number; look: Look; frames: number; medianMs: number; p95Ms: number; busyMs: number; calls: number; triangles: number; dressed: number }> = [];
          const median = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : 0; };
          const p95 = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.floor(b.length * 0.95))] : 0; };
          for (const r of rungs) {
            setRung(r);
            benchSink = null;
            await wait(warmupS * 1000);
            const sink = { frames: [] as number[], busy: [] as number[] };
            benchSink = sink;
            await wait(seconds * 1000);
            benchSink = null;
            const info = stage.renderer.info.render;
            out.push({ rung: r, look: LADDER[r], frames: sink.frames.length, medianMs: median(sink.frames), p95Ms: p95(sink.frames), busyMs: median(sink.busy), calls: info.calls, triangles: info.triangles, dressed: faces.state.length });
          }
          walk.setKey('KeyW', false);
          walk.setKey('ArrowLeft', false);
          return out;
        },
        /** How many rungs the ladder has. */
        get ladderLength() { return LADDER.length; },
        /** Puts the view on rung `n` of the ladder (the benchmark measures each). */
        setRung(n: number) { setRung(n); if (governor) { governor.rung = rung; governor.reset(); } },
        /** The image atlas: images loaded, and the cubes that show one. */
        get images() { return { loaded: atlas.loadedCount, edge: atlas.edge, shown: imageIds.filter((id) => field.imageOf(id)).length, wanted: imageIds.length }; },
        /**
         * In the overview, puts the camera close to cube `txid`, looking at it
         * from `dir` (default the iso direction) at `k` times its edge, with a
         * field of view of `fov` degrees (default the overview's). Returns
         * false when the cube is not in the field or the view is not the overview.
         */
        viewCube(txid: string, dir: [number, number, number] = [1, 1, 1], k = 2.5, fov = FOV_ISO) {
          const box = field.boxOf(txid, performance.now());
          if (!box || state !== 'orbit') return false;
          const c = new THREE.Vector3(box.x + box.edge / 2, box.y + box.edge / 2, box.z + box.edge / 2).add(field.group.position);
          const d = new THREE.Vector3(...dir).normalize();
          userMoved = true;
          controls.target.copy(c);
          camera.position.copy(c).addScaledVector(d, box.edge * k + 1);
          camera.near = 0.05;
          camera.fov = fov;
          camera.updateProjectionMatrix();
          controls.update();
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
        get vel() { return [walk.velocity.x, walk.velocity.y, walk.velocity.z]; },
        /** The left stick's and the right stick's deflection, as nipplejs reports them to the walk. */
        get joy() { return { fwd: walk.joy.fwd, right: walk.joy.right }; },
        get look() { return { x: walk.look.x, y: walk.look.y }; },
        /** Camera Euler angles, order YXZ: [pitch, yaw, roll]. */
        get camRot() { return [camera.rotation.x, camera.rotation.y, camera.rotation.z]; },
        /** Largest |x| and |y| of the field's box in normalised device coordinates: within 1 is in view. */
        get sceneExtentNdc() {
          const b = frameBox();
          const c = new THREE.Vector3();
          let x = 0;
          let y = 0;
          for (const cx of [b.minX, b.maxX]) for (const cy of [b.minY, b.maxY]) for (const cz of [b.minZ, b.maxZ]) {
            c.set(cx, cy, cz).project(camera);
            x = Math.max(x, Math.abs(c.x));
            y = Math.max(y, Math.abs(c.y));
          }
          return { x, y };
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
    // The button reflects the walk; it lives in Angular's view.
    this.zone.run(() => this.cd.markForCheck());
  }
}
