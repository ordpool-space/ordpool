import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, EventEmitter, inject, Injector, Input, NgZone, OnDestroy, Output, ViewChild } from '@angular/core';

import { bitmapBrandOrange } from './bitmap-brand-color';
import { environment } from '@environments/environment';
import { TransactionStripped } from '@interfaces/node-api.interface';
import { Transaction } from '@interfaces/electrs.interface';
import type { CubeBoxNow } from '@components/_ordpool/cube-world/cube-field';
import { addImageShader, AtlasUniform, createImageAttribute, writeImageRects } from '@components/_ordpool/cube-world/cube-image-shader';
import { lookAtCube } from '@components/_ordpool/cube-world/look-at-cube';
import { CubeStage, isMobileLike, prefersReducedMotion, WebGLUnavailableError } from '@components/_ordpool/cube-world/cube-stage';
import { centredBox, fitDistance, ISO_DIR, TOP_DIR, TOP_UP, Vec3, WORLD_UP } from '@components/_ordpool/cube-world/iso-framing';
import { addSunLighting, createSunLighting } from '@components/_ordpool/cube-world/sun-lighting';
import { QualityDriver } from '@components/_ordpool/cube-world/quality-driver';
import { createTronGrid } from '@components/_ordpool/cube-world/tron-grid';
import { OctreeCollider } from '@components/_ordpool/cube-world/walk-collider';
import { EYE_Y, FOV_WALK, PLAYER_HEIGHT, WALK_FOLLOW, WalkController } from '@components/_ordpool/cube-world/walk-controller';
import { WalkFigureSlot } from '@components/_ordpool/cube-world/walk-figure';
import { WalkOverlayComponent } from '@components/_ordpool/cube-world/walk-overlay.component';
import { spawnZ } from '@components/_ordpool/cube-world/walk-physics';

/** Field of view of the iso view: narrow, so the cubes keep their parallel edges. */
const FOV_ISO = 15;
/** Room left around the iso diamond: its corners would otherwise touch the canvas edges exactly. */
const ISO_FRAME_PADDING = 1.04;
/**
 * Cubes start tile-thin and grow upward. Zero height makes the geometry
 * degenerate, so the sun cannot tell top from sides and the colour reads as
 * ambient-only brown; this lifts the top face just clear of the ground.
 */
const SCALE_MIN = 0.05;

@Component({
  selector: 'app-bitmap-3d-renderer',
  template: `
    <div #host class="bitmap3d-host" data-testid="bitmap3d-host">
      <app-walk-overlay #overlay></app-walk-overlay>
    </div>`,
  styles: [`
    :host { display: block; width: 100%; aspect-ratio: 1 / 1; max-width: 600px; }
    .bitmap3d-host { position: relative; width: 100%; height: 100%; }
    .bitmap3d-host > canvas {
      position: absolute;
      inset: 0;
      width: 100% !important;
      height: 100% !important;
      display: block;
      /* No pull-to-refresh, double-tap zoom or long-press select during the
         walk (needle-engine FirstPersonCharacter:114-119): the interactive
         surface is hardened, not only the joystick zones. */
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      -webkit-tap-highlight-color: transparent;
    }
    /* The host too, so a margin around the canvas cannot catch a swipe. */
    .bitmap3d-host {
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class Bitmap3dRendererComponent implements AfterViewInit, OnDestroy {

  private zone = inject(NgZone);
  private injector = inject(Injector);

  @ViewChild('host', { static: true }) host!: ElementRef<HTMLDivElement>;
  @ViewChild('overlay', { static: true }) overlay!: WalkOverlayComponent;

  private _sizes: number[] | null = null;
  @Input()
  public set sizes(s: number[] | null | undefined) {
    const value = Array.isArray(s) && s.length > 0 ? s : null;
    if (this._sizes === value) {
      return;
    }
    this._sizes = value;
    void this.rebuild();
  }

  private _transactions: readonly TransactionStripped[] | null = null;
  /**
   * The block's transactions in block order, one per entry of `sizes`: what
   * the cubes show up close. They may arrive after the scene is built, or
   * never; the cubes then stay plain.
   */
  @Input()
  public set transactions(txs: readonly TransactionStripped[] | null | undefined) {
    this._transactions = txs ?? null;
    this.dress?.();
  }

  /** The block's height: the cubes show only what can exist there. */
  @Input() blockHeight: number | null = null;
  /** Loads a transaction in full for the faces of the nearest cubes; null for the backend's. */
  @Input() loadTransaction: ((txid: string) => Promise<Transaction>) | null = null;

  // pfp / exit Inputs trigger STATE TRANSITIONS, not rebuilds. The scene
  // stays alive (cubes, octree, capsule, listeners) and the animate loop's
  // state machine handles the transition. Rebuilds are reserved for `sizes`
  // changes -- those genuinely need a fresh scene.
  private _pfp = false;
  @Input()
  public set pfp(v: boolean | null | undefined) {
    const value = v === true;
    if (this._pfp === value) return;
    this._pfp = value;
    this.dispatch?.();
  }

  private _exit = false;
  @Input()
  public set exit(v: boolean | null | undefined) {
    const value = v === true;
    if (this._exit === value) return;
    this._exit = value;
    this.dispatch?.();
  }

  // Emitted when an exit-to-iso back-fly finishes (because `exit` was set).
  // Parent uses this to tear the renderer down and flip to 2D mode.
  @Output() exitDone = new EventEmitter<void>();
  /** No WebGL context could be created; there will be no 3D on this device. */
  @Output() unsupported = new EventEmitter<void>();
  /**
   * The GPU took the context away (a phone under memory pressure, a driver
   * reset, the tab backgrounded for long enough). Distinct from
   * `unsupported`: 3D works on this device, this particular context is
   * gone, and a fresh mount gets a fresh one.
   */
  @Output() contextLost = new EventEmitter<void>();
  /**
   * The 3D view could not be built at all, most often because the three.js
   * chunk did not load. Nothing about WebGL is known either way, so this is
   * a retryable failure, not `unsupported`.
   */
  @Output() loadFailed = new EventEmitter<void>();
  /** The scene is built and the first frame is on the canvas. */
  @Output() ready = new EventEmitter<void>();

  // Set inside renderCubes(): a closure that re-evaluates state when the
  // pfp/exit Inputs change. Lets the setters dispatch transitions without
  // having to wire through method args.
  private dispatch: (() => void) | null = null;

  /** Hands the transactions to the cubes; set once the scene is built. */
  private dress: (() => void) | null = null;

  /** Undoes everything the current build set up, newest first. */
  private cleanup: (() => void) | null = null;
  /** Bumped on each rebuild() so a superseded renderCubes() can bail after its
   *  async three.js import instead of constructing a second WebGLRenderer. */
  private rebuildToken = 0;
  /** Set in ngOnDestroy; see the guard after the three.js import. */
  private destroyed = false;

  async ngAfterViewInit(): Promise<void> {
    await this.rebuild();
  }

  ngOnDestroy(): void {
    // Set before disposeStage so a renderCubes() still awaiting the three.js
    // import bails instead of building a scene for a detached host. The
    // rebuildToken can't carry this: rebuild() takes its token and then
    // calls disposeStage(), so bumping it there would abort every mount.
    this.destroyed = true;
    this.disposeStage();
  }

  private async rebuild(): Promise<void> {
    // Serialize concurrent rebuilds: the sizes Input setter and ngAfterViewInit
    // both call rebuild() on 2d -> 3d entry, and each renderCubes() awaits the
    // three.js dynamic import. Without a token both resume and each build a
    // WebGLRenderer (rAF loop + global listeners + GL context) while only the
    // last cleanup is retained, leaking the first. The token lets a superseded
    // renderCubes() bail after its import instead of building an orphan.
    const token = ++this.rebuildToken;
    this.disposeStage();
    const sizes = this._sizes;
    if (sizes === null || !this.host?.nativeElement) {
      return;
    }
    try {
      // The whole scene is built outside Angular. OrbitControls, the
      // pointer, key and touch listeners, both observers, the refine timer
      // and the rAF loop all register through APIs zone.js patches, and each
      // would otherwise end in an application-wide change-detection pass --
      // one per pointer sample while orbiting, one per mouse move anywhere
      // on the page while walking. The async continuations after the import
      // stay in the zone they started in, so everything below inherits
      // this. Outputs re-enter Angular explicitly with zone.run where they
      // emit.
      await this.zone.runOutsideAngular(() => this.renderCubes(sizes, token));
    } catch (err) {
      // Superseded or torn down: the newer build, or nothing, owns the stage.
      if (this.destroyed || token !== this.rebuildToken) return;
      this.disposeStage();
      // No WebGL at all: tell the viewer why, rather than only that we are
      // done; falling back to 2D without a word makes the 3D button look
      // broken.
      if (err instanceof WebGLUnavailableError) {
        this.zone.run(() => {
          this.unsupported.emit();
          this.exitDone.emit();
        });
        return;
      }
      // The realistic cause is the three.js chunk failing to load (a flaky
      // connection, or a tab older than the deploy that renamed the chunk).
      // Release whatever was built, say so, and hand the reader back to the
      // SVG. Without this the viewer's loading cover never clears and both
      // toggles wait on a renderer that will never answer.
      console.error('bitmap 3D view failed to start', err);
      this.zone.run(() => {
        this.loadFailed.emit();
        this.exitDone.emit();
      });
    }
  }

  private async renderCubes(sizes: number[], token: number): Promise<void> {
    // Dynamic imports: three.js + addons land in a separate webpack chunk.
    // Visitors who never open a .bitmap inscription pay zero bytes for this.
    const [THREE, { OrbitControls }, { Octree }, { Capsule }, { EffectComposer }, { SAOPass }, { SSAARenderPass }, css3d,
           parser, { CubeDresser }, { CubeFaceHosts }] = await Promise.all([
      import('three'),
      import('three/examples/jsm/controls/OrbitControls.js'),
      // FPS-demo pattern: Octree for the static world + Capsule for the player.
      import('three/examples/jsm/math/Octree.js'),
      import('three/examples/jsm/math/Capsule.js'),
      import('three/examples/jsm/postprocessing/EffectComposer.js'),
      import('three/examples/jsm/postprocessing/SAOPass.js'),
      import('three/examples/jsm/postprocessing/SSAARenderPass.js'),
      import('three/examples/jsm/renderers/CSS3DRenderer.js'),
      import('ordpool-parser'),
      // The faces and what they load, only for a reader who opens the 3D view.
      import('@components/_ordpool/cube-world/cube-dresser'),
      import('@components/_ordpool/cube-world/cube-face-host'),
    ]);

    // three's colour management turns brand orange into a muddy brown under
    // the lights. Bitlodo's reference renderer disables it; so do we, and
    // the stage pairs it with linear output, which together give the colour
    // behaviour the bitmap look was designed around.
    THREE.ColorManagement.enabled = false;

    // A newer rebuild() superseded this one while the three.js import was in
    // flight; bail before constructing a second renderer so only the latest
    // rebuild builds a WebGLRenderer.
    // `destroyed` covers the case the token cannot: the component was torn
    // down while this import was in flight, so cleanup ran when there was
    // nothing yet to clean up. Without it everything below -- renderer, GL
    // context, rAF loop, both observers, the global listeners -- is built
    // for a detached host and never released.
    if (this.destroyed || token !== this.rebuildToken || this._sizes === null || !this.host?.nativeElement) {
      return;
    }

    const hostEl = this.host.nativeElement;
    const mondrian = new parser.MondrianLayout(sizes);
    const layoutSize = mondrian.getSize();
    const maxSize = Math.max(layoutSize.width, layoutSize.height);
    const maxHeight = sizes.reduce((m, s) => (s > m ? s : m), 0);
    const mobile = isMobileLike();
    // Readers who ask for reduced motion get the same scene without the
    // cinematics: every tween collapses to a single frame, so the cube city
    // simply appears and the walk transitions cut instead of sweeping.
    // The durations below use 1 rather than 0 because the tweens divide by
    // them.
    const reducedMotion = prefersReducedMotion();

    // Every acquisition below pushes its own undo; should anything throw
    // before the build is done, everything started so far is undone, newest
    // first, and the GL context and the canvas go last.
    const undo: Array<() => void> = [];
    this.cleanup = () => { for (const u of undo.splice(0).reverse()) u(); };

    const scene = new THREE.Scene();
    // Iso FOV (15°) is the default; we lerp to the walk's 75° during
    // fly-to-pfp and back during fly-to-iso so the perspective shift
    // accompanies the camera sweep.
    const camera = new THREE.PerspectiveCamera(FOV_ISO, 1, 0.05, 1000);

    let animFrame: number | null = null;
    const stopLoop = () => {
      if (animFrame !== null) cancelAnimationFrame(animFrame);
      animFrame = null;
    };
    const stage = new CubeStage(THREE, { EffectComposer, SSAARenderPass, SAOPass }, {
      host: hostEl,
      scene,
      camera,
      mobileLike: mobile,
      extent: maxSize,
      // Every GPU resource died with the context. Stop the loop and hand the
      // reader back to the SVG; re-entering 3D builds a new context.
      onContextLost: () => {
        stopLoop();
        this.zone.run(() => {
          this.contextLost.emit();
          this.exitDone.emit();
        });
      },
      onResize: () => refitPoses(),
    });
    undo.push(() => stage.dispose());

    const controls = new OrbitControls(camera, stage.renderer.domElement);
    undo.push(() => controls.dispose());
    // Cap the polar angle just above the horizon so the camera can't dip
    // below the ground plane and see the bitmap from underneath.
    controls.maxPolarAngle = Math.PI / 2 - 0.01;

    // One InstancedMesh, one cube per tx, scaled in all three dimensions by
    // its size, so taller cubes are bigger transactions. Static: every matrix
    // is written once, below.
    const cubeGeometry = new THREE.BoxGeometry(1, 1, 1);
    cubeGeometry.translate(0.5, 0.5, 0.5);
    // Matte, no specular highlights: Phong's default shininess blew out the
    // tops during the grow phase. Front faces only: double-sided lighting
    // bands along the edges at glancing angles.
    const material = new THREE.MeshLambertMaterial();
    const atlasUniform: AtlasUniform = { value: null };
    addImageShader(material, atlasUniform);
    const imageAttr = createImageAttribute(THREE, cubeGeometry, sizes.length);
    const instances = new THREE.InstancedMesh(cubeGeometry, material, sizes.length);
    instances.frustumCulled = false;
    instances.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    instances.castShadow = true;
    instances.receiveShadow = true;
    undo.push(() => {
      instances.dispose();
      cubeGeometry.dispose();
      material.dispose();
    });
    const container = new THREE.Group();
    scene.add(container);
    container.add(instances);

    // Ordpool orange from the theme, the same read as the 2D drawing.
    const orange = new THREE.Color(bitmapBrandOrange());
    const matrix = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const sca = new THREE.Vector3();
    const rot = new THREE.Quaternion();
    for (let i = 0; i < sizes.length; i++) {
      const slot = mondrian.slots[i];
      const s = slot.size - 0.5;
      pos.set(slot.position.x, 0, slot.position.y);
      sca.set(s, s, s);
      matrix.compose(pos, rot, sca);
      instances.setMatrixAt(i, matrix);
      instances.setColorAt(i, orange);
    }
    container.position.set(-layoutSize.width / 2, 0, -layoutSize.height / 2);

    // ---- what the cubes show: images everywhere, faces and cats up close ----
    const byId = new Map<string, TransactionStripped>();
    let cubeIds: string[] = [];
    const boxes = new Map<string, CubeBoxNow>();
    const orangeRgb = [orange.r, orange.g, orange.b] as const;
    const dresser = new CubeDresser(THREE, css3d, {
      group: container,
      canvas: stage.renderer.domElement,
      camera,
      boxes: () => boxes,
      boxOf: (id) => boxes.get(id) ?? null,
      setImages: (rects) => {
        writeImageRects(imageAttr, cubeIds, rects);
        stage.requestRender();
      },
    }, this.injector.get(CubeFaceHosts).create({
      summary: (id) => byId.get(id),
      height: () => this.blockHeight,
      color: () => orangeRgb,
      loadTransaction: this.loadTransaction,
      changed: () => stage.requestRender(),
    }));
    atlasUniform.value = dresser.atlas.texture;
    undo.push(() => dresser.dispose());
    this.dress = () => {
      const txs = this._transactions;
      byId.clear();
      boxes.clear();
      cubeIds = [];
      // One transaction per cube, or none: a list of another length belongs to another block.
      if (txs && txs.length === sizes.length) {
        cubeIds = txs.map((t) => t.txid);
        txs.forEach((t, i) => {
          const slot = mondrian.slots[i];
          byId.set(t.txid, t);
          boxes.set(t.txid, { x: slot.position.x, y: 0, z: slot.position.y, edge: slot.size - 0.5 });
        });
      }
      dresser.setImageCubes(cubeIds
        .map((id, i) => ({ id, size: sizes[i], flags: BigInt(byId.get(id)?.flags ?? 0) }))
        .sort((a, b) => b.size - a.size));
    };
    undo.push(() => { this.dress = null; });

    const sun = createSunLighting(THREE, maxSize, mobile);
    addSunLighting(THREE, scene, sun);
    undo.push(() => sun.dispose());
    // The quality ladder: pixel ratio, refined still frame and shadows by what the device keeps up with.
    const quality = new QualityDriver(stage, sun, (next) => dresser.setLook(next));
    undo.push(() => quality.dispose());

    const grid = createTronGrid(THREE, {
      extent: maxSize,
      originX: layoutSize.width / 2,
      originZ: layoutSize.height / 2,
      color: orange.clone().multiplyScalar(0.55),
    });
    scene.add(grid.mesh);
    undo.push(() => grid.dispose());

    controls.target.set(0, maxHeight / 2, 0);

    // The two poses differ in shape. Seen from straight above the layout is
    // a W x H rectangle, the same frame as the 2D drawing. Seen corner-on it
    // is a diamond with the cubes standing up in it, which needs more
    // distance, and on a tall portrait screen far more.
    const target = (): Vec3 => [controls.target.x, controls.target.y, controls.target.z];
    const isoDistance = () =>
      fitDistance(centredBox(layoutSize.width, layoutSize.height, maxHeight), target(), ISO_DIR, WORLD_UP, FOV_ISO, camera.aspect) * ISO_FRAME_PADDING;
    // The intro opens on squashed cubes, so the top-down frame holds the
    // flat layout, edge to edge like the 2D drawing.
    const topDistance = () =>
      fitDistance(centredBox(layoutSize.width, layoutSize.height, maxHeight * SCALE_MIN), target(), TOP_DIR, TOP_UP, FOV_ISO, camera.aspect);
    const isoDir = new THREE.Vector3(...ISO_DIR);
    const topDir = new THREE.Vector3(...TOP_DIR);
    const cameraDistance = isoDistance();
    camera.near = cameraDistance / 100;
    camera.far = cameraDistance * 100;
    camera.updateProjectionMatrix();

    // Each pose sits at its own fitted distance from the target; the intro
    // tween eases between them. Both are refitted when the stage changes
    // shape.
    const finalCamera = isoDir.clone().multiplyScalar(cameraDistance).add(controls.target);
    const startCamera = topDir.clone().multiplyScalar(topDistance()).add(controls.target);
    const refitPoses = () => {
      const before = finalCamera.distanceTo(controls.target);
      finalCamera.copy(isoDir).multiplyScalar(isoDistance()).add(controls.target);
      startCamera.copy(topDir).multiplyScalar(topDistance()).add(controls.target);
      // A reader orbiting keeps their angle and their own zoom; the distance
      // scales with the fit, so the land fills the new shape as it filled
      // the old one.
      if (state === 'orbit' && before > 0) {
        const scale = finalCamera.distanceTo(controls.target) / before;
        camera.position.sub(controls.target).multiplyScalar(scale).add(controls.target);
        camera.lookAt(controls.target);
      }
    };

    // OrbitControls would collapse our orientation cue (project to spherical
    // and back), so the start pose is driven directly: camera.up is world -Z,
    // which puts screen-up on the 2D view's top row. The intro lerps up to
    // (0, 1, 0), the up OrbitControls expects when it takes over.
    const startUp = new THREE.Vector3(...TOP_UP);
    const finalUp = new THREE.Vector3(...WORLD_UP);
    camera.up.copy(startUp);
    camera.position.copy(startCamera);
    camera.lookAt(controls.target);
    controls.saveState();
    // Disabled for the whole intro; the hand-off to orbit enables them.
    controls.enabled = false;
    container.scale.y = SCALE_MIN;

    // ---- the walk ----------------------------------------------------------
    // Octree whose ROOT box is a cube. three's Octree takes the geometry's
    // bounds as the root and halves every axis at every level. A bitmap is
    // wide and flat (a 160-unit layout, a few units tall), so on the stock
    // box each level halves the height as well: the cells go flat long
    // before they separate anything, every cube straddles several of them,
    // and each triangle is copied into all of them. On a cubic root the
    // empty upper octants hold no triangles and are dropped, and cells stay
    // cubic down the tree. Only the root differs; the subtrees split() makes
    // are plain Octrees.
    //
    // The floor is the walk's plane y = 0, not collision geometry: a floor
    // box would make the root ten times the cubes' extent and copy its
    // triangles into every leaf it crosses (measured on block 500000, 2701
    // txs: 15.0 s and 3.3 GB to build with a box, 0.9 s and 0.4 GB without).
    class CubicOctree extends Octree {
      override calcBox(): this {
        super.calcBox();
        const box = this.box;
        if (box) {
          const size = box.getSize(new THREE.Vector3());
          box.max.copy(box.min).addScalar(Math.max(size.x, size.y, size.z));
        }
        return this;
      }
    }
    // Built when the walk is asked for, not on mount: most visitors never
    // leave the iso orbit.
    const collider = new OctreeCollider(() => {
      const collisionRoot = new THREE.Group();
      const colliderGeom = new THREE.BoxGeometry(1, 1, 1);
      colliderGeom.translate(0.5, 0.5, 0.5);
      for (const slot of mondrian.slots) {
        const s = slot.size - 0.5;
        const m = new THREE.Mesh(colliderGeom);
        m.scale.set(s, s, s);
        m.position.set(slot.position.x - layoutSize.width / 2, 0, slot.position.y - layoutSize.height / 2);
        collisionRoot.add(m);
      }
      collisionRoot.updateMatrixWorld(true);
      const octree = new CubicOctree();
      octree.fromGraphNode(collisionRoot);
      colliderGeom.dispose();
      return octree;
    });

    camera.rotation.order = 'YXZ'; // yaw + pitch, no roll
    // Back far enough that no cube top rises above two thirds of the upper
    // half of the walk's field of view, so the walk opens on the skyline
    // instead of on the side of whatever cube stands at the front.
    const spawnMaxElevation = THREE.MathUtils.degToRad(FOV_WALK / 2) * (2 / 3);
    const walk = new WalkController(THREE, Capsule, {
      classHost: this.overlay.root.nativeElement,
      canvas: stage.renderer.domElement,
      joyZoneLeft: this.overlay.joyZoneL.nativeElement,
      joyZoneRight: this.overlay.joyZoneR.nativeElement,
      jumpButton: this.overlay.jumpBtn.nativeElement,
    }, {
      camera,
      collider,
      spawn: { x: 0, z: spawnZ(mondrian.slots, layoutSize.height, EYE_Y, spawnMaxElevation, 2) },
      // Just inside where the grid has finished fading.
      worldRadius: grid.fadeEndRadius,
      follow: WALK_FOLLOW,
    });
    undo.push(() => walk.dispose());
    // The walker, seen from behind: a figure of grid lines in the brand orange.
    const figure = new WalkFigureSlot(THREE, scene, walk, PLAYER_HEIGHT, '#FF9900', undefined, () => sun.markShadowsDirty());
    undo.push(() => figure.dispose());
    const physicsClock = new THREE.Clock();

    // ---- STATE MACHINE ----------------------------------------------------
    // intro      -> orbit            (first 3.3s after mount, plays once)
    // orbit      -> fly-to-pfp       (when _pfp set true)
    // orbit/pfp  -> fly-to-iso(exit) (when _exit set true)
    // pfp        -> fly-to-iso(orbit)(when _pfp set false)
    // fly-to-pfp -> pfp              (when fly tween done)
    // fly-to-iso -> orbit or exit-done (per fly target)
    type State = 'intro' | 'orbit' | 'fly-to-pfp' | 'pfp' | 'fly-to-iso' | 'exit-done';
    let state: State = 'intro';
    let flyAfterIso: 'orbit' | 'exit' = 'orbit';
    const FLY_MS = reducedMotion ? 1 : 1500;
    let flyStartedAt = 0;
    const flyStartPos = new THREE.Vector3();
    const flyStartQuat = new THREE.Quaternion();
    const flyEndPos = new THREE.Vector3();
    const flyEndQuat = new THREE.Quaternion();
    let flyStartFov = FOV_ISO;
    let flyEndFov = FOV_ISO;
    const easeInOutCubic = (t: number) =>
      t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    const easeOutBack = (t: number) => {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    };

    // The quaternion the camera would have at `pos`, with `up`, looking at
    // `lookAt`. three has no pure quaternion-from-look-at helper, so the
    // camera is moved there and back.
    type Vec = InstanceType<typeof THREE.Vector3>;
    type Quat = InstanceType<typeof THREE.Quaternion>;
    const savedPos = new THREE.Vector3();
    const savedQuat = new THREE.Quaternion();
    const captureLookAtQuat = (p: Vec, up: Vec, lookAt: Vec, out: Quat) => {
      savedPos.copy(camera.position);
      savedQuat.copy(camera.quaternion);
      camera.position.copy(p);
      camera.up.copy(up);
      camera.lookAt(lookAt);
      out.copy(camera.quaternion);
      camera.position.copy(savedPos);
      camera.quaternion.copy(savedQuat);
    };

    const flyLookAtSpawn = new THREE.Vector3();
    const beginFlyToPfp = () => {
      // Behind the figure at the start, looking at it and into the land.
      const view = walk.spawnView();
      flyStartPos.copy(camera.position);
      flyStartQuat.copy(camera.quaternion);
      flyStartFov = camera.fov;
      flyLookAtSpawn.copy(view.lookAt);
      captureLookAtQuat(view.position, finalUp, flyLookAtSpawn, flyEndQuat);
      flyEndPos.copy(view.position);
      figure.show();
      flyEndFov = FOV_WALK;
      controls.enabled = false;
      // Cubes must be at full height for the walk (they are during orbit;
      // mid-intro they're growing -- force-finish the scale if we leave early).
      container.scale.y = 1;
      sun.markShadowsDirty();
      state = 'fly-to-pfp';
      // Mouse look and the collision octree are asked for on the click; the
      // octree has to finish before the clock starts, since the sweep is
      // driven by elapsed wall time and would skip a build counted inside it.
      walk.request();
      flyStartedAt = performance.now();
    };

    const beginFlyToIso = (afterFly: 'orbit' | 'exit') => {
      walk.end();
      flyStartPos.copy(camera.position);
      flyStartQuat.copy(camera.quaternion);
      flyStartFov = camera.fov;
      // exit -> intro-start frame so the user sees the camera tilt back
      //         and the SVG flip in. Going only to iso reads as a no-op.
      // orbit -> from PFP; land at iso so OrbitControls has a sensible pose.
      const targetPos = afterFly === 'exit' ? startCamera : finalCamera;
      const targetUp = afterFly === 'exit' ? startUp : finalUp;
      captureLookAtQuat(targetPos, targetUp, controls.target, flyEndQuat);
      flyEndPos.copy(targetPos);
      flyEndFov = FOV_ISO;
      flyAfterIso = afterFly;
      flyStartedAt = performance.now();
      controls.enabled = false;
      state = 'fly-to-iso';
    };

    // The dispatch closure: setters call this when _pfp / _exit change.
    this.dispatch = () => {
      if (this._exit && state !== 'fly-to-iso' && state !== 'exit-done') {
        beginFlyToIso('exit');
        return;
      }
      if (this._pfp && (state === 'orbit' || state === 'intro')) {
        beginFlyToPfp();
        return;
      }
      if (!this._pfp && (state === 'pfp' || state === 'fly-to-pfp')) {
        beginFlyToIso('orbit');
        return;
      }
    };
    undo.push(() => { this.dispatch = null; });

    this.dress();

    // Pick up Inputs that were set during the async scene build. The setters
    // dispatch lazily (this.dispatch was null while we were awaiting the
    // dynamic imports), so we call it once here as a catch-up.
    this.dispatch();

    // Intro sequence durations (used by the 'intro' state in the loop).
    //   0..HOLD_MS         : hold the top-down axis-aligned view
    //   ..+CAMERA_TWEEN_MS : tilt from top-down to isometric (cubes flat)
    //   ..+GROW_TWEEN_MS   : cubes grow from flat to full height
    //   beyond             : OrbitControls takes over (state -> 'orbit')
    const HOLD_MS = reducedMotion ? 1 : 600;
    const CAMERA_TWEEN_MS = reducedMotion ? 1 : 1300;
    const GROW_TWEEN_MS = reducedMotion ? 1 : 1400;
    const introStartedAt = performance.now();

    // Like everything in this build, registered outside Angular (see
    // rebuild()): a camera move only flips stage state.
    const onControlsChange = () => stage.changed();
    controls.addEventListener('change', onControlsChange);
    undo.push(() => controls.removeEventListener('change', onControlsChange));

    let firstFrameDrawn = false;
    // Set only through the E2E hook `hold`: a spec that drives the walk with
    // `tick` stops the page's own frames, so its physics run once per tick
    // and no frame is drawn between its calls (software WebGL on a CI runner
    // spends seconds per frame and every page.evaluate waits behind it).
    let heldByTest = false;
    let lastFrameAt = performance.now();
    const animate = () => {
      animFrame = requestAnimationFrame(animate);
      const frameStart = performance.now();
      const rawDt = (frameStart - lastFrameAt) / 1000;
      lastFrameAt = frameStart;

      // Out of view, or the tab is in the background. Drawing is what gets
      // skipped (the stage does that) -- the state machine keeps running,
      // because the transitions it drives are what emit exitDone. Frozen
      // here it would strand `exiting` as true, and the viewer's toggles
      // are both guarded on that flag, so scrolling away mid-exit would
      // leave the two buttons dead until you scrolled back.
      switch (state) {
        case 'intro': {
          const elapsed = performance.now() - introStartedAt;
          const tweenStart = HOLD_MS;
          const growStart = HOLD_MS + CAMERA_TWEEN_MS;
          const introEnd = HOLD_MS + CAMERA_TWEEN_MS + GROW_TWEEN_MS;
          if (elapsed < tweenStart) {
            camera.position.copy(startCamera);
            camera.up.copy(startUp);
            camera.lookAt(controls.target);
          } else if (elapsed < growStart) {
            const t = easeInOutCubic((elapsed - tweenStart) / CAMERA_TWEEN_MS);
            camera.position.lerpVectors(startCamera, finalCamera, t);
            camera.up.copy(startUp).lerp(finalUp, t).normalize();
            camera.lookAt(controls.target);
          } else if (elapsed < introEnd) {
            camera.position.copy(finalCamera);
            camera.up.copy(finalUp);
            camera.lookAt(controls.target);
            const t = (elapsed - growStart) / GROW_TWEEN_MS;
            container.scale.y = SCALE_MIN + (1 - SCALE_MIN) * easeOutBack(t);
            // Cube heights change every frame here, so the frozen depth map
            // has to be re-rendered along with them.
            sun.markShadowsDirty();
          } else {
            camera.position.copy(finalCamera);
            camera.up.copy(finalUp);
            camera.lookAt(controls.target);
            container.scale.y = 1;
            controls.enabled = true;
            // Last shadow refresh at full cube height; from here the scene
            // is static and the map stays frozen.
            sun.markShadowsDirty();
            state = 'orbit';
            // 'orbit' draws only on demand, and OrbitControls announces no
            // change because the camera landed where the intro left it: one
            // frame for the full-height cubes, then the refined one.
            stage.settle();
          }
          break;
        }
        case 'orbit': {
          controls.update();
          break;
        }
        case 'fly-to-pfp':
        case 'fly-to-iso': {
          const elapsed = performance.now() - flyStartedAt;
          const t = Math.min(1, elapsed / FLY_MS);
          const eased = easeInOutCubic(t);
          camera.position.lerpVectors(flyStartPos, flyEndPos, eased);
          camera.quaternion.slerpQuaternions(flyStartQuat, flyEndQuat, eased);
          camera.fov = flyStartFov + (flyEndFov - flyStartFov) * eased;
          camera.updateProjectionMatrix();
          // Exit reverse: shrink cubes back to the tile baseline as the
          // camera tilts up, and let the shadows follow them down.
          if (state === 'fly-to-iso' && flyAfterIso === 'exit') {
            container.scale.y = 1 - (1 - SCALE_MIN) * eased;
            sun.markShadowsDirty();
          }
          if (t >= 1) {
            if (state === 'fly-to-pfp') {
              physicsClock.getDelta();
              state = 'pfp';
              walk.begin();
              // The iso near plane (cameraDistance / 100) clips chunks out of
              // any surface close to the eye, including the top of the cube
              // the walker stands on.
              camera.near = 0.05;
              camera.updateProjectionMatrix();
            } else if (flyAfterIso === 'orbit') {
              controls.enabled = true;
              state = 'orbit';
              walk.finish();
              figure.hide();
              camera.near = cameraDistance / 100;
              camera.updateProjectionMatrix();
              // OrbitControls will not announce a change: the camera landed
              // on the pose it started from. One frame for the restored near
              // plane, then the refined one.
              stage.settle();
            } else {
              state = 'exit-done';
              walk.finish();
              figure.hide();
              this.zone.run(() => this.exitDone.emit());
            }
          }
          break;
        }
        case 'pfp': {
          // Physics for a view nobody sees is the one piece of per-frame
          // work worth dropping; both clocks are still read so the first
          // frame back does not integrate the whole absence in one step.
          const dt = physicsClock.getDelta();
          if (heldByTest) break;
          if (stage.offScreen) walk.skipFrame(); else { walk.frame(dt); figure.frame(dt); }
          break;
        }
        case 'exit-done': {
          // Idle; parent will tear us down on its next CD pass.
          break;
        }
      }

      // The faces belong to full-height cubes: not while they grow or shrink.
      if (!heldByTest && container.scale.y === 1) {
        const turnCats = state === 'pfp' && quality.look.cats && !stage.offScreen;
        const { redraw, catsTurned } = dresser.frame(frameStart, Math.min(rawDt, 0.1), false, turnCats);
        if (redraw) stage.requestRender();
        if (catsTurned) sun.markShadowsDirty();
      }

      // 'orbit' is a still scene drawn on demand; every other state is
      // mid-animation and draws every frame, straight to the screen.
      if (!heldByTest) {
        stage.plain = dresser.frames.open.size > 0;
        const drew = stage.frame(state !== 'orbit');
        if (drew) dresser.frames.render(camera, stage.width, stage.height);
        quality.frame(rawDt, frameStart, drew, state !== 'orbit');
      }
      // The chunk carrying three.js is large enough that the gap between
      // the click and this frame is worth covering; the viewer holds a
      // placeholder until it hears this.
      if (!firstFrameDrawn && stage.directFrames + stage.refinedFrames > 0) {
        firstFrameDrawn = true;
        this.zone.run(() => this.ready.emit());
      }
    };

    // Playwright E2E debug hook. Live getters so the spec reads the current
    // physics each poll without us pushing updates. Dropped in production
    // builds (environment.testHooks === false) so it can't be reached by
    // anything but the test harness.
    if (environment.testHooks) {
      const classOn = (name: string) => this.overlay.root.nativeElement.classList.contains(name);
      (window as unknown as { __bitmap3d?: unknown }).__bitmap3d = {
        get state() { return state; },
        // Which path the frames took: refined (composer, SSAA + ambient
        // occlusion) or straight to the screen.
        get refinedFrames() { return stage.refinedFrames; },
        get directFrames() { return stage.directFrames; },
        get playerState() { return walk.playerState; },
        // Whether the collision octree exists yet: still null while
        // orbiting, present once the walk is entered.
        get octreeBuilt() { return collider.built; },
        // How far the scene's box reaches on screen from the current
        // camera, as the largest |x| and |y| of its eight corners in
        // normalised device coordinates: within 1 means fully in view.
        get sceneExtentNdc() {
          const c = new THREE.Vector3();
          let x = 0;
          let y = 0;
          for (const cx of [-layoutSize.width / 2, layoutSize.width / 2]) {
            for (const cy of [0, maxHeight * container.scale.y]) {
              for (const cz of [-layoutSize.height / 2, layoutSize.height / 2]) {
                c.set(cx, cy, cz).project(camera);
                x = Math.max(x, Math.abs(c.x));
                y = Math.max(y, Math.abs(c.y));
              }
            }
          }
          return { x, y };
        },
        // Total length of the opening cinematic. Collapses to ~3 ms under
        // prefers-reduced-motion, which is what the motion spec asserts.
        get introMs() { return HOLD_MS + CAMERA_TWEEN_MS + GROW_TWEEN_MS; },
        get pos() { return [walk.capsule.end.x, walk.capsule.end.y, walk.capsule.end.z]; },
        /** The walker's figure: whether it is loaded and shown, and the clip it plays. */
        get figure() { const f = figure.loaded; return f ? { visible: f.visible, clip: f.clip } : null; },
        get fov() { return camera.fov; },
        get fovTarget() { return walk.fovGoal; },
        get onFloor() { return walk.onFloor; },
        get vel() { return [walk.velocity.x, walk.velocity.y, walk.velocity.z]; },
        // Joystick + look-stick analog values, jump-pulse flag, UI classes:
        // what nipplejs reports to the walk, without scraping the DOM.
        get joy() { return { fwd: walk.joy.fwd, right: walk.joy.right }; },
        get look() { return { x: walk.look.x, y: walk.look.y }; },
        get jumpPulse() { return walk.jumpPulse; },
        // Camera pose for the input specs: mouse, arrow and stick look turn
        // camRot (order YXZ, so [pitch, yaw, roll]); orbit drag, wheel and
        // pinch move camPos around orbitTarget, and pan moves the target.
        get camPos() { return [camera.position.x, camera.position.y, camera.position.z]; },
        get camRot() { return [camera.rotation.x, camera.rotation.y, camera.rotation.z]; },
        get orbitTarget() { return [controls.target.x, controls.target.y, controls.target.z]; },
        // What the resize path keeps in step with the host element.
        get aspect() { return camera.aspect; },
        get touchOn() { return classOn('touch-on'); },
        get pfpOn() { return classOn('pfp-on'); },
        // Deterministic substitute for rAF: runs the walk frame N times at a
        // fixed dt (default 60 Hz). Headless Chromium throttles rAF to a few
        // Hz without a compositor, which makes wall-clock physics flaky.
        tick(frames: number = 1, dt: number = 1 / 60) {
          if (state !== 'pfp') return;
          for (let i = 0; i < frames; i++) { walk.frame(dt); figure.frame(dt); }
        },
        // Stops (true) or restarts (false) the page's own walk physics and
        // drawing, for a spec that steps the walk only with `tick`.
        hold(on: boolean) { heldByTest = on; },
        /** The quality: the rung, its look, the pixel ratio drawn with, and whether the governor runs. */
        get quality() { return quality.state; },
        setRung(n: number) { quality.setRung(n); },
        /** The cubes that carry faces, whether each loaded its full transaction, and the cats on top. */
        get faces() { return { cubes: dresser.faces.state, cats: dresser.faces.catCount, pages: dresser.frames.state }; },
        /** The images loaded and wanted, and the cubes whose instance is told to show one. */
        get images() {
          const a = imageAttr.array;
          let shown = 0;
          for (let i = 3; i < a.length; i += 4) shown += a[i];
          return { ...dresser.images, shown };
        },
        /** In the orbit, looks at the cube of transaction `txid` from close by; false when there is none. */
        viewCube(txid: string, dir: [number, number, number] = [1, 1, 1], k = 2.5, fov = FOV_ISO) {
          const box = boxes.get(txid);
          if (!box || state !== 'orbit') return false;
          lookAtCube(THREE, camera, controls, box, container.position, dir, k, fov);
          stage.changed();
          return true;
        },
        // Drive keyboard state without dispatching DOM events.
        setKey(code: string, down: boolean) { walk.setKey(code, down); },
        // Fire the one-shot jump (same path as the on-screen jump button).
        jump() { walk.jump(); },
      };
      undo.push(() => { delete (window as unknown as { __bitmap3d?: unknown }).__bitmap3d; });
    }

    animate();
    undo.push(stopLoop);
    // Started last, after the loop: the canvas follows the host from here.
    stage.watchSize();
  }

  private disposeStage(): void {
    if (this.cleanup) {
      this.cleanup();
      this.cleanup = null;
    }
  }
}
