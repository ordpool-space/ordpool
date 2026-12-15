import { AfterViewInit, ChangeDetectionStrategy, ChangeDetectorRef, Component, ElementRef, EventEmitter, inject, Input, NgZone, OnDestroy, Output, ViewChild } from '@angular/core';

import { bitmapBrandOrange } from './bitmap-brand-color';
import { walkStartsWithTouchUi } from './bitmap-touch';
import { environment } from '@environments/environment';
import {
  capVariableJump,
  clampPitch,
  computeMoveInput,
  derivePlayerState,
  easeAlpha,
  fovTarget,
  gravityForStep,
  PlayerState,
  SPEED_RUN_SQ,
  SPEED_WALK_SQ,
  spawnZ,
} from './bitmap-3d-physics';

@Component({
  selector: 'app-bitmap-3d-renderer',
  template: `
    <div #host class="bitmap3d-host" data-testid="bitmap3d-host">
      <div #joyZoneL class="touch-joy-zone touch-joy-zone-left"></div>
      <div #joyZoneR class="touch-joy-zone touch-joy-zone-right"></div>
      <button type="button" #jumpBtn class="touch-jump" aria-label="Jump">▲</button>
      <div class="pfp-hint" aria-hidden="true" data-testid="bitmap-walk-hint">
        <span class="pfp-hint-controls" data-testid="bitmap-walk-hint-controls"><b>WASD</b> walk | <b>Space</b> jump |
          <b>Shift</b> sprint |
          <span class="pfp-hint-mouse-locked" data-testid="bitmap-walk-hint-mouse-locked"><b>Mouse</b> or <b>Arrows</b> look | <b>Esc</b> frees the mouse</span>
          <span class="pfp-hint-mouse-click" data-testid="bitmap-walk-hint-mouse-click"><b>Arrows</b> look | <b>Click</b> to look with the mouse</span></span>
        <span class="pfp-hint-relock" data-testid="bitmap-walk-hint-relock">Click to look with the mouse again</span>
      </div>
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
      /* Kill iOS pull-to-refresh, double-tap-zoom, long-press select mid-PFP.
         needle-engine FirstPersonCharacter:114-119 idiom: harden the
         interactive surface, not just the joystick overlays. */
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      -webkit-tap-highlight-color: transparent;
    }
    /* Also harden the host so any margin/padding region around the canvas
       can't catch a swipe. */
    .bitmap3d-host {
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
    }

    /* Twin-stick zones. nipplejs renders its own canvas inside each zone
       (mode 'static' -- fixed origin, the way every shipped twin-stick
       game does it for muscle memory). */
    .touch-joy-zone {
      position: absolute;
      bottom: 0;
      width: 50%;
      height: 50%;
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      -webkit-tap-highlight-color: transparent;
      z-index: 2;
      display: none;
    }
    .touch-joy-zone-left  { left: 0; }
    .touch-joy-zone-right { right: 0; }
    .touch-jump {
      position: absolute;
      right: 16px;
      bottom: 70px;
      width: 64px;
      height: 64px;
      border-radius: 50%;
      background: rgba(0, 0, 0, 0.45);
      color: var(--primary);
      border: 2px solid var(--primary);
      font-size: 28px;
      line-height: 1;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      -webkit-tap-highlight-color: transparent;
      z-index: 3;
      display: none;
    }
    .touch-jump:active { background: rgba(0, 0, 0, 0.7); }
    /* All three visible when the host carries pfp-on + touch-on. */
    .bitmap3d-host.pfp-on.touch-on .touch-joy-zone { display: block; }
    .bitmap3d-host.pfp-on.touch-on .touch-jump { display: flex; }
    /* A keyboard reader gets no joysticks to read the controls off, so the
       controls are written out on entry and leave on the first key. The
       same strip comes back as a re-lock prompt when the browser hands the
       pointer back (Esc does that): mouse look stops dead, the canvas looks
       broken, and one click fixes it. */
    .pfp-hint {
      position: absolute;
      left: 50%;
      /* Clear of the toolbar row rather than beside it: the strip is
         centred and the buttons are pinned right, so on a narrow stage the
         two would share the same line and overlap. */
      bottom: 56px;
      transform: translateX(-50%);
      max-width: 92%;
      padding: 6px 10px;
      background: rgba(0, 0, 0, 0.55);
      border: 1px solid var(--primary);
      color: #fff;
      font-size: 12px;
      line-height: 1.6;
      text-align: center;
      /* Never eat the click that re-acquires the pointer lock. */
      pointer-events: none;
      user-select: none;
      z-index: 4;
      display: none;
    }
    .pfp-hint b { color: var(--primary); }
    .bitmap3d-host.pfp-on.hint-on:not(.touch-on) .pfp-hint { display: block; }
    .pfp-hint-relock { display: none; }
    .bitmap3d-host.hint-relock .pfp-hint-controls { display: none; }
    .bitmap3d-host.hint-relock .pfp-hint-relock { display: inline; }
    /* The mouse half of the key list follows the lock: with it, the mouse
       already looks; without it, a click on the canvas takes it. */
    .pfp-hint-mouse-locked { display: none; }
    .bitmap3d-host.lock-on .pfp-hint-mouse-locked { display: inline; }
    .bitmap3d-host.lock-on .pfp-hint-mouse-click { display: none; }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: false,
})
export class Bitmap3dRendererComponent implements AfterViewInit, OnDestroy {

  private zone = inject(NgZone);

  @ViewChild('host', { static: true }) host!: ElementRef<HTMLDivElement>;
  @ViewChild('jumpBtn', { static: true }) jumpBtn!: ElementRef<HTMLButtonElement>;
  @ViewChild('joyZoneL', { static: true }) joyZoneL!: ElementRef<HTMLDivElement>;
  @ViewChild('joyZoneR', { static: true }) joyZoneR!: ElementRef<HTMLDivElement>;

  private cdr = inject(ChangeDetectorRef);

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


  // Cleanup handles. Animation frame + WebGL context disposal are critical;
  // without them three.js leaks GPU memory across height switches.
  private animFrame: number | null = null;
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
      // The realistic cause is the three.js chunk failing to load (a flaky
      // connection, or a tab older than the deploy that renamed the chunk).
      // Release whatever was built, say so, and hand the reader back to the
      // SVG. Without this the viewer's loading cover never clears and both
      // toggles wait on a renderer that will never answer.
      this.disposeStage();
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
    const [THREE, { OrbitControls }, { Octree }, { Capsule }, { EffectComposer }, { SAOPass }, { SSAARenderPass },
           parser] = await Promise.all([
      import('three'),
      import('three/examples/jsm/controls/OrbitControls.js'),
      // FPS-demo pattern: Octree for the static world + Capsule for the player.
      // PointerLockControls is skipped on purpose -- the upstream games_fps
      // demo wires pointer lock by hand (4 lines) and integrates the substep
      // loop directly, which is what we follow below.
      import('three/examples/jsm/math/Octree.js'),
      import('three/examples/jsm/math/Capsule.js'),
      import('three/examples/jsm/postprocessing/EffectComposer.js'),
      import('three/examples/jsm/postprocessing/SAOPass.js'),
      import('three/examples/jsm/postprocessing/SSAARenderPass.js'),
      import('ordpool-parser'),
    ]);

    // Three.js r155 (July 2023) made ColorManagement.enabled = true and
    // outputColorSpace = SRGBColorSpace defaults. Both turn brand orange
    // into a muddy brown under the lighting pipeline. Bitlodo's reference
    // renderer explicitly disables ColorManagement; we mirror that AND
    // switch outputColorSpace to LinearSRGBColorSpace, which together
    // give us back the pre-r155 colour behaviour the bitmap aesthetic
    // was designed around.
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
    const rect = hostEl.getBoundingClientRect();
    const width = Math.max(64, rect.width);
    const heightPx = Math.max(64, rect.height);

    const mondrian = new parser.MondrianLayout(sizes);
    const layoutSize = mondrian.getSize();
    const maxSize = Math.max(layoutSize.width, layoutSize.height);
    const maxHeight = sizes.reduce((m, s) => (s > m ? s : m), 0);

    // WebGL can be missing entirely (old device, GPU blocklist, a hardened
    // browser profile) or fail to hand out a context under memory pressure.
    // Construction throws in that case; hand the viewer back to 2D rather
    // than leave an empty square and an unhandled rejection.
    let renderer: InstanceType<typeof THREE.WebGLRenderer>;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      // Tell the viewer why, rather than only that we are done: falling
      // back to 2D without a word makes the 3D button look broken -- press
      // it, nothing happens, no reason given.
      this.zone.run(() => {
        this.unsupported.emit();
        this.exitDone.emit();
      });
      return;
    }
    // Mobile-class device heuristic for perf knobs. False positives on
    // touch-screen laptops are acceptable -- the worst case is slightly less
    // post-processing on a beefy machine. The opposite (no perf knobs on a
    // genuine phone) is what we're actually defending against.
    const isMobileLike = window.matchMedia('(pointer: coarse)').matches
      || (navigator.maxTouchPoints || 0) > 0
      || window.innerWidth < 1024;
    // Readers who ask for reduced motion get the same scene without the
    // cinematics: every tween collapses to a single frame, so the cube city
    // simply appears and the walk transitions cut instead of sweeping.
    // The durations below use 1 rather than 0 because the tweens divide by
    // them.
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    renderer.setSize(width, heightPx);
    renderer.shadowMap.enabled = true;
    // PCFSoftShadowMap throws a deprecation warning under the SSAA+SAO pipeline
    // ("Using PCFShadowMap instead") -- just ask for the non-soft variant up
    // front so the console stays quiet.
    renderer.shadowMap.type = THREE.PCFShadowMap;
    // Pair with ColorManagement.enabled = false above to restore pre-r155
    // colour fidelity.
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    // DPR clamp: full devicePixelRatio on a 3x-density phone × the SSAA + SAO
    // passes = ~9× the pixel work of DPR=1. Clamp to 1.5 on mobile, 2 on
    // desktop -- both give "retina-feel" without paying for it twice.
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isMobileLike ? 1.5 : 2));
    // Defense-in-depth: the rebuildToken guard above already ensures only the
    // latest rebuild reaches this point, so at most one renderer is built. As a
    // belt-and-suspenders step, sweep any stale direct-child <canvas> before
    // appending ours. The template-rendered touch UI (.touch-joy-zone-*,
    // .touch-jump) stays put: it is mounted from the component template, not by us.
    Array.from(hostEl.querySelectorAll(':scope > canvas')).forEach(c => c.remove());
    hostEl.appendChild(renderer.domElement);

    // A context can be taken away after it was handed out: a phone under
    // memory pressure, a driver reset, a GPU-process crash. Every GPU
    // resource in this scene dies with it, and without this the loop keeps
    // drawing into a dead canvas -- a black square that no amount of
    // interaction recovers, on exactly the devices this viewer is tightest
    // on. Stop the loop and hand the reader back to the SVG; re-entering 3D
    // builds a new context from scratch, which is the restore path.
    // preventDefault marks the loss as recoverable, so the canvas can be
    // reused if the browser does restore it before teardown.
    // Set once the context is gone. Teardown must not ask for it to be lost
    // again: the WEBGL_lose_context extension is unavailable on a lost
    // context, and three reports that as a missing-extension warning, which
    // points the next reader of the console at the wrong problem.
    let contextIsLost = false;
    const releaseContext = () => {
      // The listener goes first: forceContextLoss dispatches
      // webglcontextlost itself, and the handler would report a teardown as
      // a GPU failure on a viewer that is simply going away.
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      renderer.dispose();
      if (!contextIsLost) renderer.forceContextLoss();
      if (renderer.domElement.parentNode === hostEl) hostEl.removeChild(renderer.domElement);
    };
    const onContextLost = (e: Event) => {
      e.preventDefault();
      contextIsLost = true;
      if (this.animFrame !== null) {
        cancelAnimationFrame(this.animFrame);
        this.animFrame = null;
      }
      this.zone.run(() => {
        this.contextLost.emit();
        this.exitDone.emit();
      });
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);
    // Provisional teardown for the stretch between here and the full one
    // assigned at the end of the build: should anything below throw, every
    // listener, observer and frame loop started so far is undone, newest
    // first, and the GL context and the canvas are released last. Each
    // acquisition below pushes its own undo right where it happens.
    const provisional: Array<() => void> = [releaseContext];
    this.cleanup = () => {
      for (const undo of provisional.splice(0).reverse()) undo();
    };

    const scene = new THREE.Scene();
    // Iso FOV (15°) is the default; we lerp to 75° during fly-to-pfp and
    // back to 15° during fly-to-iso so the perspective shift accompanies
    // the camera sweep.
    const FOV_ISO = 15;
    const FOV_PFP = 75;
    const FOV_SPRINT = 90;             // sketches/rapier KCC sketch.tsx:191-195
    const camera = new THREE.PerspectiveCamera(FOV_ISO, width / heightPx, 0.05, 1000);
    const controls = new OrbitControls(camera, renderer.domElement);
    provisional.push(() => controls.dispose());
    // Polar = 0 is straight up, π/2 is at the horizon, π is straight down.
    // Cap at π/2 - 0.01 so the camera can't dip below the ground plane and
    // see the bitmap from underneath (breaks immersion when orbiting).
    controls.maxPolarAngle = Math.PI / 2 - 0.01;

    // One InstancedMesh, one cube per tx. Scaled in all three dimensions
    // by its log-size, so taller cubes = bigger txs.
    const cubeGeometry = new THREE.BoxGeometry(1, 1, 1);
    cubeGeometry.translate(0.5, 0.5, 0.5);
    // MeshLambert is matte -- no specular highlights. MeshPhong's default
    // shininess of 30 was the reason cube tops blew out under the grow
    // phase. FrontSide rendering -- DoubleSide caused fine vertical
    // banding at glancing angles (gl_FrontFacing flips per-fragment along
    // the edges, normals flip with it, lighting bands appear).
    // PFP-mode see-through (wedge-shaped chunks of nearby cube surfaces
    // missing) is the camera near-plane clipping into the cube. Solved
    // by lowering camera.near to 0.05 on PFP entry / restoring on exit
    // (see the fly-to-pfp + fly-to-iso completion blocks). Capsule
    // collision iterations defend the eye against actually ending up
    // inside cube geometry.
    const material = new THREE.MeshLambertMaterial();
    const instances = new THREE.InstancedMesh(cubeGeometry, material, sizes.length);
    instances.frustumCulled = false;
    // Static: every matrix is written once, below, and never touched again.
    instances.instanceMatrix.setUsage(THREE.StaticDrawUsage);
    instances.castShadow = true;
    instances.receiveShadow = true;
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

    const groundGeom = new THREE.PlaneGeometry(maxSize * 2, maxSize * 2);
    const groundMat = new THREE.ShadowMaterial({ opacity: 0.1 });
    const ground = new THREE.Mesh(groundGeom, groundMat);
    ground.receiveShadow = true;
    ground.rotation.x = -Math.PI / 2;
    scene.add(ground);

    // Tron floor, drawn analytically in the fragment shader on one quad.
    //
    // The lines are computed from world XZ, so the grid is effectively
    // infinite and simply fades out before the quad's own edge -- no "edge
    // of the world" to keep out of frame, and no line geometry at all. The
    // width of a line is derived per pixel via fwidth(), which is what
    // keeps it crisp at any distance and at the grazing angles PFP mode
    // looks along; screen-space fat lines shimmer badly there because a
    // fixed-width line has no idea how many world units a pixel covers.
    //
    // Two tiers: one cell per layout unit (so a cell is a parcel) and a
    // brighter line every GRID_MAJOR_EVERY cells for the '82-film look.
    const GRID_CELL = 1;
    const GRID_MAJOR_EVERY = 10;
    const GRID_QUAD_MULT = 60;         // quad half-extent, in bitmap widths
    const GRID_FADE_START_MULT = 4;    // fully opaque out to this...
    const GRID_FADE_END_MULT = 16;     // ...gone by this, long before the edge
    const gridColor = orange.clone().multiplyScalar(0.55);
    const gridGeom = new THREE.PlaneGeometry(maxSize * GRID_QUAD_MULT * 2, maxSize * GRID_QUAD_MULT * 2);
    const gridMat = new THREE.ShaderMaterial({
      transparent: true,
      // The floor is a backdrop: it must not occlude anything, and the
      // cubes' own depth still hides the parts behind them.
      depthWrite: false,
      // The grid lies on the shadow-catching ground plane. A fixed height
      // nudge between two planes runs out of depth precision as the camera
      // backs off (a portrait screen frames from far away), and the ground
      // then wins the depth test and blanks the grid over its whole extent.
      // The offset is applied in depth units, so it holds at any distance.
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -4,
      uniforms: {
        uColor: { value: gridColor },
        uCell: { value: GRID_CELL },
        uMajor: { value: GRID_MAJOR_EVERY },
        uFadeStart: { value: maxSize * GRID_FADE_START_MULT },
        uFadeEnd: { value: maxSize * GRID_FADE_END_MULT },
        // The layout's corner in world space is (-width / 2, -height / 2),
        // which is half a unit off the whole numbers when a side is odd.
        // Lines are counted from that corner, so every parcel edge lands on
        // a line whatever the layout's size.
        uOrigin: { value: new THREE.Vector2(layoutSize.width / 2, layoutSize.height / 2) },
      },
      vertexShader: `
        varying vec3 vWorld;
        void main() {
          vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        precision highp float;
        uniform vec3 uColor;
        uniform float uCell;
        uniform float uMajor;
        uniform float uFadeStart;
        uniform float uFadeEnd;
        uniform vec2 uOrigin;
        varying vec3 vWorld;

        // Coverage of the nearest grid line, anti-aliased by how fast the
        // grid coordinate changes across this pixel.
        float lineCoverage(vec2 p, float cell) {
          vec2 c = p / cell;
          vec2 d = fwidth(c);
          vec2 g = abs(fract(c - 0.5) - 0.5) / max(d, vec2(1e-5));
          return 1.0 - min(min(g.x, g.y), 1.0);
        }

        void main() {
          vec2 parcel = vWorld.xz + uOrigin;
          float fine  = lineCoverage(parcel, uCell);
          float major = lineCoverage(parcel, uCell * uMajor);
          float a = max(fine * 0.3, major * 0.85);
          a *= 1.0 - smoothstep(uFadeStart, uFadeEnd, length(vWorld.xz));
          if (a < 0.004) discard;
          gl_FragColor = vec4(uColor, a);
        }`,
    });
    const grid = new THREE.Mesh(gridGeom, gridMat);
    grid.rotation.x = -Math.PI / 2;
    // Cubes always carry SCALE_MIN height, so their bottoms occlude the
    // grid below them. Tiny +Y nudge to dodge z-fight with the
    // ShadowMaterial ground plane.
    grid.position.y = 0.001;
    scene.add(grid);

    // Static "sun" positioned upper-right of the layout relative to the
    // iso-corner camera (which sits at (+, +, +)). With this placement at
    // the final rotation:
    //   - top face   (+Y): receives the strongest light
    //   - +X side    : medium-lit (the "right" face from the iso camera)
    //   - +Z side    : in shadow (the "left" face from the iso camera)
    // Sun stays fixed in world space as the user orbits, which is what
    // real lighting does. Intensities are tuned for the post-r155 physical-
    // light model: lower ambient than legacy (3 -> 1.2) so unlit faces
    // actually read as shadow, higher directional (0.4 -> 1.6) so the lit
    // face stands out.
    const directional = new THREE.DirectionalLight(new THREE.Color('white'), 1.6);
    directional.position.set(maxSize * 0.6, maxSize * 2.2, -maxSize * 0.6);
    directional.target.position.set(0, 0, 0);
    directional.castShadow = true;
    // Shadow map: 2048² is 16 MB texture re-rasterised every frame, plus
    // PCF filter cost. Mobile gets a smaller map; the visual difference
    // on a 100% cube-grid scene is barely perceptible.
    directional.shadow.mapSize.set(isMobileLike ? 1024 : 2048, isMobileLike ? 1024 : 2048);
    // Spreads the PCF taps over a wider footprint, so a shadow edge falling
    // across a cube face blurs over the map's texels instead of showing them
    // as steps. Same tap count, so no extra cost per pixel.
    directional.shadow.radius = 3;
    directional.shadow.camera.near = 0.1;
    directional.shadow.camera.far = maxSize * 6;
    directional.shadow.camera.left = -maxSize;
    directional.shadow.camera.right = maxSize;
    directional.shadow.camera.top = maxSize;
    directional.shadow.camera.bottom = -maxSize;
    // The cubes never move and the sun never moves, so the depth map is the
    // same every frame. Render it on the first frame, then freeze: this
    // drops one full geometry pass over every instance per render call --
    // and with the SSAA pass on desktop, a render call happens 16 times a
    // frame. The one exception is the intro, where the cubes grow: the loop
    // re-arms needsUpdate until the grow tween is done.
    directional.shadow.autoUpdate = false;
    directional.shadow.needsUpdate = true;
    scene.add(directional);
    scene.add(directional.target);
    scene.add(new THREE.AmbientLight(new THREE.Color('white'), 1.2));

    controls.target.set(0, maxHeight / 2, 0);

    // Cubes start tile-thin and grow upward in phase 2. Zero height makes
    // the geometry degenerate, so the directional sun can't differentiate
    // top from sides and the colour reads as ambient-only brown. SCALE_MIN
    // lifts the top face just clear of the ground so it catches the sun
    // properly -- the squares still look flat from the camera but render
    // in the intended orange.
    const SCALE_MIN = 0.05;

    // Distance from the target, along `dir` (unit, pointing at the camera),
    // at which every corner of the scene's box is inside the view at the
    // current aspect: each corner needs |x| / tan(half-FOV) of depth in
    // front of it, plus its own offset towards the camera. `height` is the
    // cube height the frame has to hold.
    //
    // The two poses differ in shape. Seen from straight above the layout is
    // a W x H rectangle, the same frame as the 2D drawing. Seen corner-on
    // it is a diamond as wide as the rectangle's diagonal (sqrt 2 times a
    // square's side) with the cubes standing up in it, so the iso pose
    // needs more distance than the top-down one, and on a tall portrait
    // screen far more.
    const fitBasisX = new THREE.Vector3();
    const fitBasisY = new THREE.Vector3();
    const fitCorner = new THREE.Vector3();
    const fitDistance = (dir: InstanceType<typeof THREE.Vector3>, up: InstanceType<typeof THREE.Vector3>, height: number): number => {
      const tanV = Math.tan((Math.PI * FOV_ISO) / 360);
      const tanH = tanV * camera.aspect;
      fitBasisX.crossVectors(up, dir).normalize();
      fitBasisY.crossVectors(dir, fitBasisX);
      let dist = 0;
      for (const x of [-layoutSize.width / 2, layoutSize.width / 2]) {
        for (const y of [0, height]) {
          for (const z of [-layoutSize.height / 2, layoutSize.height / 2]) {
            fitCorner.set(x, y, z).sub(controls.target);
            const depth = fitCorner.dot(dir);
            dist = Math.max(
              dist,
              Math.abs(fitCorner.dot(fitBasisX)) / tanH + depth,
              Math.abs(fitCorner.dot(fitBasisY)) / tanV + depth,
            );
          }
        }
      }
      return dist;
    };
    // Room left around the iso diamond, a framing choice: its left and right
    // corners would otherwise touch the canvas edges exactly.
    const ISO_FRAME_PADDING = 1.04;
    const isoDir = new THREE.Vector3(1, 1, 1).normalize();
    const topDir = new THREE.Vector3(0, 1, 0);
    const isoDistance = () => fitDistance(isoDir, new THREE.Vector3(0, 1, 0), maxHeight) * ISO_FRAME_PADDING;
    // The intro opens on squashed cubes (SCALE_MIN), so the top-down frame
    // holds the flat layout, edge to edge like the 2D drawing.
    const topDistance = () => fitDistance(topDir, new THREE.Vector3(0, 0, -1), maxHeight * SCALE_MIN);
    const cameraDistance = isoDistance();
    camera.near = cameraDistance / 100;
    camera.far = cameraDistance * 100;
    camera.updateProjectionMatrix();

    // Each pose sits at its own fitted distance from the target; the intro
    // tween eases between them. Both are refitted when the stage changes
    // shape (refitPoses, called on resize).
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
    // and back) -- the start state needs to be driven directly. We set
    // camera.up explicitly to (0, 0, -1), which forces screen-up to align
    // with world -Z, matching the 2D view (slot.y=0 at the top of the
    // screen). During the intro we lerp up FROM (0,0,-1) TO (0,1,0) so the
    // camera handoff to OrbitControls (phase 3) lands on its expected up.
    const startUp = new THREE.Vector3(0, 0, -1);
    const finalUp = new THREE.Vector3(0, 1, 0);
    camera.up.copy(startUp);
    camera.position.copy(startCamera);
    camera.lookAt(controls.target);
    controls.saveState();
    // Disable controls for the entire intro; phase 3 enables them.
    controls.enabled = false;
    container.scale.y = SCALE_MIN;

    // ---- PFP MACHINERY (always set up; activated via state machine) -------
    // Tron-world walk, ported from three.js's official games_fps demo.
    //   - Octree-from-throwaway-Group collision (InstancedMesh isn't
    //     traversed per-instance by Octree.fromGraphNode).
    //   - Capsule player. tiny radius 0.12 + height 0.5 -- a Tron citizen,
    //     towers feel huge.
    //   - Mouse-look + pointer lock wired by hand (4 lines, matches demo).
    //   - GRAVITY 8 + jump 18 = floaty arc.
    // Setup runs whether we're entering iso or pfp mode; activation gates
    // happen in the state machine below.
    camera.rotation.order = 'YXZ';                  // yaw + pitch, no roll

    // The floor is the analytic plane y = FLOOR_Y, not collision geometry.
    // A floor box would have to span five times the layout, which makes the
    // octree's root box ten times the cubes' extent: every cube then needs
    // ~3 extra subdivision levels to separate, and the ground's own triangles
    // are copied into every leaf they cross. Measured on block 500000
    // (2701 txs, 160-unit layout): 4.1M nodes / 14.3M triangle refs / 15.0 s
    // / 3.3 GB with a box, 489k / 1.6M / 0.9 s / 0.4 GB with the plane. A
    // plane also cannot be walked off the edge of, which a 5x box can.
    const FLOOR_Y = 0;

    // Octree whose ROOT box is a cube. three's Octree takes the geometry's
    // bounds as the root and halves every axis at every level. A bitmap is
    // wide and flat (a 160-unit layout, a few units tall), so on the stock
    // box each level halves the height as well: the cells go flat long
    // before they separate anything, every cube straddles several of them,
    // and each triangle is copied into all of them. On a cubic root the
    // empty upper octants hold no triangles and are dropped, and cells stay
    // cubic down the tree. Only the root differs; the subtrees split() makes
    // are plain Octrees.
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

    // Built on demand, not on mount: it is only consulted in PFP mode, and
    // most visitors never leave the iso orbit. It is built when the walk is
    // requested, on the click, before the fly-to-pfp clock starts.
    let worldOctree: InstanceType<typeof Octree> | null = null;
    const buildOctree = () => {
      const collisionRoot = new THREE.Group();
      const cubeColliderGeom = new THREE.BoxGeometry(1, 1, 1);
      cubeColliderGeom.translate(0.5, 0.5, 0.5);
      for (let i = 0; i < mondrian.slots.length; i++) {
        const slot = mondrian.slots[i];
        const s = slot.size - 0.5;
        const m = new THREE.Mesh(cubeColliderGeom);
        m.scale.set(s, s, s);
        m.position.set(slot.position.x - layoutSize.width / 2, 0, slot.position.y - layoutSize.height / 2);
        collisionRoot.add(m);
      }
      collisionRoot.updateMatrixWorld(true);
      const octree = new CubicOctree();
      octree.fromGraphNode(collisionRoot);
      cubeColliderGeom.dispose();
      return octree;
    };
    const ensureOctree = () => (worldOctree ??= buildOctree());

    const PLAYER_HEIGHT = 0.8;          // user-tuned, don't change
    // 0.22 keeps safe-step-per-substep above sprint velocity per substep
    // (defends against tunnelling a sharp cube edge -> eye inside cube)
    // AND slips through the 0.5-unit street gaps (diameter 0.44).
    const PLAYER_RADIUS = 0.22;
    const SPAWN_X = 0;
    const SPAWN_EYE_Y = PLAYER_HEIGHT - PLAYER_RADIUS;
    // Back far enough that no cube top rises above two thirds of the upper
    // half of the walk's field of view, so the walk opens on the skyline
    // instead of on the side of whatever cube stands at the front.
    const SPAWN_MAX_ELEVATION = THREE.MathUtils.degToRad(FOV_PFP / 2) * (2 / 3);
    const SPAWN_Z = spawnZ(mondrian.slots, layoutSize.height, SPAWN_EYE_Y, SPAWN_MAX_ELEVATION, 2);
    const playerCollider = new Capsule(
      new THREE.Vector3(SPAWN_X, PLAYER_RADIUS, SPAWN_Z),
      new THREE.Vector3(SPAWN_X, SPAWN_EYE_Y, SPAWN_Z),
      PLAYER_RADIUS,
    );

    const GRAVITY = 8;
    const JUMP_VELOCITY = 18;
    // Variable jump: if user releases Space before apex, cut y-velocity to
    // this value. minJumpHeight ≈ MIN_JUMP_VELOCITY^2 / (2*GRAVITY).
    // sqrt(2*8*1) ≈ 4 → ~1-unit min jump. (sketches/rapier KCC sketch.tsx:149-153)
    const MIN_JUMP_VELOCITY = 4;
    // Falling-gravity multiplier per ecctrl :1428-1442 -- snappier descent.
    const FALL_GRAVITY_MULT = 1.5;
    // Step-up: max ledge to auto-climb in one frame. 1.05 sits between
    // Mondrian size-1 (1.0) and size-2 (2.0) -- auto-climbs the smallest
    // cubes (which would otherwise force a stop-and-jump for every dust
    // tx), still blocks size-2+ so jumping retains purpose for the bigger
    // transactions. Mondrian sizes are integer-quantised, so 1.05 cleanly
    // divides the two classes. Pattern: ecctrl ground-detect + sketches/
    // voxels step-decomposition.
    const STEP_HEIGHT = 1.05;
    const SPEED_ON_FLOOR = 32;
    const SPEED_SPRINT = 58;        // Shift-held; from needle-engine-samples FirstPersonCharacter
    const SPEED_IN_AIR = 12;
    const STEPS_PER_FRAME = 10;
    const playerVelocity = new THREE.Vector3();
    // Scratch vectors reused per-frame to avoid hot-path allocations.
    const moveDelta = new THREE.Vector3();      // velocity * dt for translate()
    const probeRay = new THREE.Ray();           // shared by ground / step-up / eye-safety; calls don't overlap in a frame
    const probeDir = new THREE.Vector3();
    const stepUpForward = new THREE.Vector3();
    const stepUpLift = new THREE.Vector3();
    const floorLift = new THREE.Vector3();
    let playerState: PlayerState = 'idle';
    let playerOnFloor = false;
    // Octree.rayIntersect ships as `(ray) => { distance, normal, position } | false`
    // but its TS def is missing in three's examples. Cast once; only `.distance`
    // is consumed by our probes.
    type OctreeHit = { distance: number } | false;
    const octreeRay = (ray: InstanceType<typeof THREE.Ray>): OctreeHit =>
      (ensureOctree() as unknown as { rayIntersect(r: typeof ray): OctreeHit }).rayIntersect(ray);

    // Distance along `ray` to the floor plane, Infinity when it points away.
    // The three downward probes below (grounded, step-up, eye-safety) take
    // whichever of the octree and the floor plane is nearer.
    const floorRayDistance = (ray: InstanceType<typeof THREE.Ray>): number =>
      (ray.direction.y < -1e-6 ? (ray.origin.y - FLOOR_Y) / -ray.direction.y : Infinity);
    const probeDistance = (ray: InstanceType<typeof THREE.Ray>): number => {
      const hit = octreeRay(ray);
      return Math.min(hit ? hit.distance : Infinity, floorRayDistance(ray));
    };

    // ---- Input-scheme tracking ------------------------------------------
    // Strategy: start with touch UI VISIBLE only on devices that report a
    // coarse pointer or any touch points. Pure desktops (precision mouse,
    // no touch screen) start hidden, no flash of joysticks the user has
    // to dismiss. Hybrid devices (iPad with Magic Keyboard, Android in
    // desktop mode) start showing, they CAN touch, even if they also
    // have a keyboard. From then on, setLastInput flips based on actual
    // input: first key press hides, first pointerdown(touch|pen) shows
    // again.
    const startWithTouchUi = walkStartsWithTouchUi();
    const setTouchClass = (on: boolean) => {
      // Direct DOM, no Angular binding -- can't be lost to a missed CD.
      hostEl.classList.toggle('touch-on', on);
    };
    const setPfpClass = (on: boolean) => {
      hostEl.classList.toggle('pfp-on', on);
    };
    const setLastInput = (t: 'kbm' | 'touch') => {
      if (state !== 'pfp') return;
      setTouchClass(t === 'touch');
      // Hybrid device that started kbm and then touched the screen, lazily
      // bring up nipplejs so the now-visible joystick zones actually work.
      if (t === 'touch') void initJoysticks();
    };

    // 'controls' on entry, dropped on the first key because by then the
    // reader is driving; 'relock' whenever the pointer lock goes away with
    // the walk still running.
    let hintMode: 'controls' | 'relock' | 'off' = 'off';
    const setHint = (mode: 'controls' | 'relock' | 'off') => {
      hintMode = mode;
      hostEl.classList.toggle('hint-on', mode !== 'off');
      hostEl.classList.toggle('hint-relock', mode === 'relock');
    };

    const keyStates: Record<string, boolean> = {};
    // Arrow keys are kept as their own codes (NOT aliased to WASD) and
    // drive the camera look. Gamer instinct: WASD moves, arrows look.
    // The look integration happens in applyArrowLook() each frame so
    // rotation rate is dt-based, not event-rate-based.
    const onKeyDown = (e: KeyboardEvent) => {
      if (state !== 'pfp') return;
      keyStates[e.code] = true;
      if (e.code === 'Space') e.preventDefault();
      // Arrow keys would otherwise scroll the document. Eat them in PFP.
      if (e.code === 'ArrowUp' || e.code === 'ArrowDown' ||
          e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
        e.preventDefault();
      }
      setLastInput('kbm');
      // Any key means the reader is under way and does not need the list.
      if (hintMode === 'controls') setHint('off');
    };
    const onKeyUp = (e: KeyboardEvent) => {
      const code = e.code;
      keyStates[code] = false;
      // Variable jump: releasing Space mid-ascent caps y-velocity to the
      // min-jump value. Tap = small hop; hold = full arc.
      if (code === 'Space') {
        playerVelocity.y = capVariableJump(playerVelocity.y, MIN_JUMP_VELOCITY);
      }
    };
    const setLockClass = (on: boolean) => hostEl.classList.toggle('lock-on', on);
    // The browser grants a pointer lock only inside a user gesture, and
    // refuses it for about a second after Escape released it. A refusal
    // leaves the walk in the state the hint already describes (no lock,
    // "Click to look with the mouse"), and the canvas click asks again, so
    // the rejection carries nothing further to act on.
    const requestLook = () => {
      if (document.pointerLockElement === renderer.domElement) return;
      const request: Promise<void> | void = renderer.domElement.requestPointerLock?.();
      if (request instanceof Promise) request.catch(() => setLockClass(false));
    };
    const onCanvasClick = () => {
      if (state !== 'pfp') return;
      // Don't request pointer lock when the touch UI is visible -- iOS
      // Safari rejects pointer lock and we don't want to steal a tap from
      // the touch-look gesture.
      if (hostEl.classList.contains('touch-on')) return;
      requestLook();
    };
    // Losing the pointer lock is not an exit: the keys still walk, only
    // mouse look stops, and the browser gives it back on the next click.
    // Without a word on screen that reads as the canvas half-dying, so the
    // hint comes back as the prompt for the click that fixes it.
    const onPointerLockChange = () => {
      setLockClass(document.pointerLockElement === renderer.domElement);
      if (state !== 'pfp' || hostEl.classList.contains('touch-on')) return;
      if (document.pointerLockElement === renderer.domElement) {
        if (hintMode === 'relock') setHint('off');
      } else {
        setHint('relock');
      }
    };
    document.addEventListener('pointerlockchange', onPointerLockChange);

    const onMouseMove = (e: MouseEvent) => {
      if (state !== 'pfp') return;
      if (document.pointerLockElement !== renderer.domElement) return;
      camera.rotation.y -= e.movementX / 500;
      camera.rotation.x -= e.movementY / 500;
      camera.rotation.x = clampPitch(camera.rotation.x);
    };
    // Pointer-based "re-show touch UI" path. Asymmetric on purpose: we only
    // ever flip TOWARDS touch from here. Some Android browsers/webviews
    // misreport touch as pointerType='mouse', and we don't want a
    // misclassified tap to hide the controls a phone user needs. Keyboard
    // input is the only path that can hide the touch UI.
    const onPointerDown = (e: PointerEvent) => {
      if (state !== 'pfp') return;
      if (e.pointerType === 'touch' || e.pointerType === 'pen') setLastInput('touch');
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    renderer.domElement.addEventListener('click', onCanvasClick);
    document.addEventListener('mousemove', onMouseMove);
    renderer.domElement.addEventListener('pointerdown', onPointerDown);

    // ---- Twin-stick mobile controls ------------------------------------
    // Left stick (movement) + right stick (look) via two nipplejs
    // instances in 'static' mode. Cached vectors are integrated per-frame
    // with dt (rate-of-change look) rather than applied directly in the
    // event handler -- the latter pattern is event-rate-dependent and
    // produces jittery rotation.
    const joy = { fwd: 0, right: 0 };
    const look = { x: 0, y: 0 };
    let jumpPulse = false;
    let nippleL: { destroy: () => void } | null = null;
    let nippleR: { destroy: () => void } | null = null;

    // Tuned per the research-agent's "what shipped twin-stick games use":
    // 2.5 rad/s yaw, 1.8 rad/s pitch at full deflection, 0.15 deadzone.
    const YAW_SPEED = 2.5;
    const PITCH_SPEED = 1.8;
    const LOOK_DEADZONE = 0.15;
    const INVERT_LOOK_Y = false;

    // Helper to strip nipplejs's hardcoded `z-index: 999` inline style off
    // the rendered UI so overlay buttons / dialogs stay clickable above
    // the joystick visuals. Pattern lifted from Hubs-Foundation/hubs
    // (src/components/virtual-gamepad-controls.js). Applied right after
    // each stick is created.
    const stripNippleZIndex = (mgr: any) => {
      try {
        const el = mgr?.[0]?.ui?.el;
        if (el?.style) el.style.removeProperty('z-index');
      } catch { /* noop */ }
    };

    const initJoysticks = async () => {
      if (nippleL && nippleR) return;
      const { default: nipplejs } = await import('nipplejs');
      // Left stick: movement, STATIC -- fixed origin, muscle memory.
      const moveStick: any = (nipplejs as any).create({
        zone: this.joyZoneL.nativeElement,
        mode: 'static',
        position: { left: '50%', top: '50%' },
        color: '#FF9900',
        size: 120,
        threshold: 10 / 60,           // 10px on a 120px stick (radius 60) -- rune/needle pixel-threshold idiom
      });
      stripNippleZIndex(moveStick);
      // nipplejs 1.x listener signature: one arg, the InternalEvent
      // { type, target, data }. data.vector is the analog stick position.
      // Two-arg (evt, data) throws on every move inside nipplejs's trigger
      // loop -- silent on desktop, breaks mobile movement.
      moveStick.on('move', (evt: any) => {
        const v = evt?.data?.vector;
        if (!v) return;
        // nipplejs vector y is positive UP (screen-inverted from CSS y).
        // Quantise to 1/30 steps (rune pattern, joystick.ts:54) -- sub-pixel
        // jitter would otherwise produce per-frame physics drift.
        joy.right = Math.round(v.x * 30) / 30;
        joy.fwd = Math.round(v.y * 30) / 30;
      });
      moveStick.on('end', () => { joy.fwd = 0; joy.right = 0; });
      nippleL = moveStick;

      // Right stick: look, DYNAMIC -- appears under the thumb anywhere in
      // the right zone. Console-FPS ergonomics: fixed move, free-aim look.
      // Pattern from needle-tools/needle-engine-samples FirstPersonController.
      const lookStick: any = (nipplejs as any).create({
        zone: this.joyZoneR.nativeElement,
        mode: 'dynamic',
        color: '#FF9900',
        size: 120,
        threshold: 10 / 60,
      });
      stripNippleZIndex(lookStick);
      lookStick.on('move', (evt: any) => {
        const v = evt?.data?.vector;
        if (!v) return;
        look.x = Math.round(v.x * 30) / 30;
        look.y = Math.round(v.y * 30) / 30;
      });
      lookStick.on('end', () => { look.x = 0; look.y = 0; });
      nippleR = lookStick;
    };
    const destroyJoysticks = () => {
      if (nippleL) { try { nippleL.destroy(); } catch { /* idempotent */ } nippleL = null; }
      if (nippleR) { try { nippleR.destroy(); } catch { /* idempotent */ } nippleR = null; }
      joy.fwd = 0; joy.right = 0;
      look.x = 0; look.y = 0;
    };
    // Stuck-knob defence (nipplejs #61): rebuild on app-switch.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') destroyJoysticks();
      else if (state === 'pfp') void initJoysticks();
    };
    document.addEventListener('visibilitychange', onVisibility);
    // Touch-cancel defence (nipplejs #64): a system gesture / call /
    // alert can swallow the touchend, leaving the stick partially active
    // and the cached vector frozen. rune/rune (the multiplayer SDK
    // sample) does an explicit destroy+recreate on touchcancel; we
    // mirror that. Listen on the document so it catches cancels that
    // happen outside the zone divs.
    const onTouchCancel = () => {
      // Zero cached state immediately so the camera stops moving.
      joy.fwd = 0; joy.right = 0;
      look.x = 0; look.y = 0;
      // Rebuild the sticks so any partially-active internal state in
      // nipplejs is discarded. Only when we're still in PFP.
      if (state === 'pfp') {
        destroyJoysticks();
        void initJoysticks();
      }
    };
    document.addEventListener('touchcancel', onTouchCancel);

    // Per-frame look integration (rate-of-change). Runs each rAF tick
    // while in PFP. Yaw and pitch advance proportional to stick
    // deflection and elapsed time, NOT to event arrival rate.
    const lookClock = new THREE.Clock();
    const applyLookStick = () => {
      const dt = lookClock.getDelta();

      // Right-stick (mobile) yaw + pitch with deadzone.
      const lx = Math.abs(look.x) > LOOK_DEADZONE ? look.x : 0;
      const ly = Math.abs(look.y) > LOOK_DEADZONE ? look.y : 0;
      if (lx !== 0 || ly !== 0) {
        camera.rotation.y -= lx * YAW_SPEED * dt;
        // nipplejs y is positive UP. Stick up -> look up (positive pitch).
        camera.rotation.x += (INVERT_LOOK_Y ? -ly : ly) * PITCH_SPEED * dt;
      }

      // Arrow-key look. Same dt as the stick so rotation rate is
      // consistent regardless of input source. Yaw: left/right; pitch:
      // up/down (no Y-invert for arrows -- they map to screen direction
      // directly, which is the gamer instinct).
      const ax = (keyStates['ArrowRight'] ? 1 : 0) - (keyStates['ArrowLeft'] ? 1 : 0);
      const ay = (keyStates['ArrowUp'] ? 1 : 0) - (keyStates['ArrowDown'] ? 1 : 0);
      if (ax !== 0 || ay !== 0) {
        camera.rotation.y -= ax * YAW_SPEED * dt;
        camera.rotation.x += ay * PITCH_SPEED * dt;
      }

      camera.rotation.x = clampPitch(camera.rotation.x);
    };

    // Jump button -- plain HTML button, visibility gated by host classes.
    const triggerJump = (e?: Event) => { e?.preventDefault?.(); jumpPulse = true; };
    const jumpEl = this.jumpBtn.nativeElement;
    jumpEl.addEventListener('touchstart', triggerJump, { passive: false });
    jumpEl.addEventListener('mousedown', triggerJump);

    const pfpDetach = () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      renderer.domElement.removeEventListener('click', onCanvasClick);
      document.removeEventListener('mousemove', onMouseMove);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('touchcancel', onTouchCancel);
      destroyJoysticks();
      jumpEl.removeEventListener('touchstart', triggerJump);
      jumpEl.removeEventListener('mousedown', triggerJump);
      if (document.pointerLockElement === renderer.domElement) document.exitPointerLock?.();
    };
    provisional.push(pfpDetach);

    // Frame-cached forward + side vectors. Camera rotation only changes
    // in applyLookStick (once per frame), so deriving these 10x per
    // substep is wasted matrix-decompose work. cacheFrameVectors is
    // called once after applyLookStick; applyControls reads from the
    // closures.
    const frameForward = new THREE.Vector3();
    const frameSide = new THREE.Vector3();
    const cacheFrameVectors = () => {
      camera.getWorldDirection(frameForward);
      frameForward.y = 0;
      frameForward.normalize();
      frameSide.copy(frameForward).cross(camera.up);
    };

    // Per-frame input snapshot. readInput runs once before the substep
    // loop; the substep reads the closures so the magnitude clamp +
    // Shift check don't fire 10x.
    let sprinting = false;
    let inputFwd = 0;
    let inputSide = 0;
    const readInput = () => {
      sprinting = !!(keyStates['ShiftLeft'] || keyStates['ShiftRight']);
      const m = computeMoveInput(
        !!keyStates['KeyW'], !!keyStates['KeyS'], !!keyStates['KeyA'], !!keyStates['KeyD'],
        joy.fwd, joy.right,
      );
      inputFwd = m.fwd;
      inputSide = m.side;
    };
    // Scratch for the forward/side scaled adds, avoids a per-substep
    // .clone() that would otherwise be needed to keep frameForward/Side
    // unmodified across two substep adds in the same frame.
    const moveAddScratch = new THREE.Vector3();
    const applyControls = (dt: number) => {
      // playerOnFloor can flip mid-substep-loop, so the speed branch stays
      // here. Sprint only applies on floor.
      const speedDelta = dt * (
        !playerOnFloor ? SPEED_IN_AIR
        : sprinting    ? SPEED_SPRINT
        :                SPEED_ON_FLOOR
      );
      if (inputFwd !== 0) {
        playerVelocity.add(moveAddScratch.copy(frameForward).multiplyScalar(speedDelta * inputFwd));
      }
      if (inputSide !== 0) {
        playerVelocity.add(moveAddScratch.copy(frameSide).multiplyScalar(speedDelta * inputSide));
      }
      if (playerOnFloor && (keyStates['Space'] || jumpPulse)) {
        playerVelocity.y = JUMP_VELOCITY;
      }
      jumpPulse = false;
    };
    const collidePlayer = () => {
      playerOnFloor = false;
      const octree = ensureOctree();
      for (let i = 0; i < 4; i++) {
        const result = octree.capsuleIntersect(playerCollider);
        if (!result) break;
        if (result.normal.y >= 0.15) playerOnFloor = true;
        if (result.normal.y < 0.15) {
          playerVelocity.addScaledVector(result.normal, -result.normal.dot(playerVelocity));
        }
        if (result.depth >= 1e-10) {
          playerCollider.translate(result.normal.multiplyScalar(result.depth));
        } else {
          break;
        }
      }
      // Floor plane, resolved the same way the ground box was: push the
      // capsule back up and report contact, leaving the velocity alone --
      // updatePlayer stops integrating gravity while playerOnFloor holds and
      // damps the residual vy on the next substep.
      const penetration = FLOOR_Y - (playerCollider.start.y - playerCollider.radius);
      if (penetration > 0) {
        playerCollider.translate(floorLift.set(0, penetration, 0));
        playerOnFloor = true;
      }
    };
    // Down-ray ground check (ecctrl :1224-1230). More reliable than the
    // capsule contact-normal at sharp cube edges. Forgiveness 0.1 prevents
    // a 1-frame "ungrounded" flicker on bumpy meshes. Pulled out of the
    // substep loop -- called once per frame after the substep is done.
    const isGroundedByRay = (): boolean => {
      probeRay.origin.copy(playerCollider.start);
      probeRay.direction.set(0, -1, 0);
      return probeDistance(probeRay) <= PLAYER_RADIUS + 0.1;
    };

    // Step-up: cast forward+up+down; if a sub-STEP_HEIGHT ledge is in
    // front, lift the capsule onto it (auto-climb small cubes). ecctrl
    // ground-detect + sketches/voxels step-decomposition idiom.
    const tryStepUp = () => {
      if (!playerOnFloor) return;
      const hVelMagSq = playerVelocity.x * playerVelocity.x + playerVelocity.z * playerVelocity.z;
      if (hVelMagSq < 0.01) return;
      stepUpForward.set(playerVelocity.x, 0, playerVelocity.z).normalize();
      probeRay.origin.copy(playerCollider.start)
        .addScaledVector(stepUpForward, PLAYER_RADIUS + 0.05);
      probeRay.origin.y += STEP_HEIGHT;
      probeRay.direction.set(0, -1, 0);
      const stepDistance = probeDistance(probeRay);
      if (!Number.isFinite(stepDistance)) return;
      const stepTopY = probeRay.origin.y - stepDistance;
      const currentFootY = playerCollider.start.y - PLAYER_RADIUS;
      const lift = stepTopY - currentFootY;
      if (lift < 0.02 || lift > STEP_HEIGHT) return;
      stepUpLift.set(0, lift, 0);
      playerCollider.translate(stepUpLift);
      camera.position.y += lift;
    };

    // Eye-safety raycast. Defends against rare corner-wedge clip per
    // three.js#21921: capsuleIntersect's push-out can fail at sharp
    // edges, leaving the eye inside a cube body where back-faces are
    // culled and the player sees through the world. Cast foot->head;
    // pull the camera back if anything is closer than the full segment.
    // Once-per-frame is enough (geometry doesn't change between substeps).
    const applyEyeSafety = () => {
      probeDir.copy(playerCollider.end).sub(playerCollider.start);
      const segLen = probeDir.length();
      if (segLen <= 1e-6) return;
      probeDir.divideScalar(segLen);
      probeRay.origin.copy(playerCollider.start);
      probeRay.direction.copy(probeDir);
      // Octree only: this probe points foot -> head, away from the floor.
      const hit = octreeRay(probeRay);
      if (hit && hit.distance < segLen) {
        camera.position.copy(probeRay.origin)
          .addScaledVector(probeDir, Math.max(PLAYER_RADIUS, hit.distance - 0.02));
      }
    };

    const updatePlayer = (dt: number) => {
      // Damping exp(-10*dt) ground / ×0.1 air. Demo's -4 reads as slippery
      // at our scale; -10 brakes within ~100ms while air drag stays small
      // so jumps keep horizontal momentum.
      let damping = Math.exp(-10 * dt) - 1;
      // Air physics when actually airborne OR when we just took off in
      // this substep (applyControls set vy = JUMP_VELOCITY a few lines
      // earlier and playerOnFloor hasn't been recomputed yet). The vy>0.1
      // check lets bunny-hop chains keep their horizontal momentum: on
      // the substep of a held-Space re-jump, playerOnFloor is still true
      // from the landing collide, but the player is already rising, so
      // applying ground friction here would kill the chain.
      if (!playerOnFloor || playerVelocity.y > 0.1) {
        playerVelocity.y -= gravityForStep(playerVelocity.y, GRAVITY, FALL_GRAVITY_MULT) * dt;
        damping *= 0.1;
      }
      playerVelocity.addScaledVector(playerVelocity, damping);
      moveDelta.copy(playerVelocity).multiplyScalar(dt);
      playerCollider.translate(moveDelta);
      collidePlayer();
    };
    // Walking far enough out leaves the grid's fade radius, and past that
    // there is nothing at all: no landmark, no horizon, no way back except
    // the toolbar. The floor plane is infinite, so nothing ever trips the
    // fall check out there and the horizontal bound has to be stated.
    // Sits just inside where the grid has finished fading.
    const WORLD_RADIUS = maxSize * GRID_FADE_END_MULT;
    const respawn = () => {
      playerCollider.start.set(SPAWN_X, PLAYER_RADIUS, SPAWN_Z);
      playerCollider.end.set(SPAWN_X, SPAWN_EYE_Y, SPAWN_Z);
      playerVelocity.set(0, 0, 0);
    };
    const teleportIfOob = () => {
      const p = playerCollider.end;
      if (camera.position.y < -10 || Math.hypot(p.x, p.z) > WORLD_RADIUS) {
        respawn();
      }
    };
    const physicsClock = new THREE.Clock();
    // The FOV the PFP camera eases towards, set by every PFP frame: FOV_SPRINT
    // while running on the floor, FOV_PFP otherwise. The E2E hook reads it to
    // wait until the ease has arrived instead of counting frames.
    let pfpFovTarget = FOV_PFP;

    // One PFP physics+visual frame. Extracted from the animate loop so the
    // E2E debug hook can drive it deterministically, headless Chromium
    // throttles rAF to 1-5 Hz when there's no compositor, which makes any
    // wall-clock-bound test of the physics layer flaky. Tests call
    // window.__bitmap3d.tick(frames, dt) to advance the simulation
    // synchronously without depending on rAF firing.
    const pfpFrame = (frameDt: number) => {
      applyLookStick();
      readInput();
      cacheFrameVectors();   // forward/side reused by 10 applyControls calls
      const dt = Math.min(0.05, frameDt) / STEPS_PER_FRAME;
      for (let i = 0; i < STEPS_PER_FRAME; i++) {
        applyControls(dt);
        updatePlayer(dt);
        teleportIfOob();
      }
      // Per-frame post-substep work: sync the camera to the final capsule
      // pose, augment ground state with a downward ray (capsule normals
      // miss sharp edges), defend the eye against corner-clip, then lift
      // onto small ledges.
      camera.position.copy(playerCollider.end);
      if (!playerOnFloor && isGroundedByRay()) playerOnFloor = true;
      // Eye-safety only matters while moving; if the capsule is at rest
      // the previous frame's check still holds. Saves one octree raycast
      // per idle frame.
      if (playerVelocity.lengthSq() > 1e-4) applyEyeSafety();
      tryStepUp();
      // FOV ease on sprint (sketches/rapier KCC :191-195). rate=10 gives
      // ~100ms settle. Gate on actual horizontal motion above the run
      // threshold, pressing Shift while stationary shouldn't widen the
      // FOV. SPEED_RUN_SQ is the same threshold derivePlayerState uses
      // for the 'running' player state, so the visual stays in sync
      // with the state machine.
      const hSpeedSq = playerVelocity.x * playerVelocity.x + playerVelocity.z * playerVelocity.z;
      const actuallyRunning = sprinting && hSpeedSq > SPEED_RUN_SQ;
      pfpFovTarget = fovTarget(actuallyRunning, playerOnFloor, FOV_PFP, FOV_SPRINT);
      if (Math.abs(camera.fov - pfpFovTarget) > 0.01) {
        camera.fov = THREE.MathUtils.lerp(camera.fov, pfpFovTarget, easeAlpha(Math.min(0.05, frameDt), 10));
        camera.updateProjectionMatrix();
      }
      playerState = derivePlayerState(
        playerVelocity.x, playerVelocity.y, playerVelocity.z,
        playerOnFloor, sprinting, SPEED_RUN_SQ, SPEED_WALK_SQ,
      );
    };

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
    const spawnEye = new THREE.Vector3(SPAWN_X, SPAWN_EYE_Y, SPAWN_Z);
    const easeInOutCubic = (t: number) =>
      t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    const easeOutBack = (t: number) => {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    };

    // Compute the quaternion the camera would have if it were placed at
    // `pos`, with `up`, looking at `lookAt`. Camera state is mutated then
    // restored, three.js has no pure quaternion-from-look-at helper.
    // (THREE is a runtime namespace from dynamic import; type position
    // uses InstanceType<typeof X>.)
    type Vec3 = InstanceType<typeof THREE.Vector3>;
    type Quat = InstanceType<typeof THREE.Quaternion>;
    const savedPos = new THREE.Vector3();
    const savedQuat = new THREE.Quaternion();
    const captureLookAtQuat = (pos: Vec3, up: Vec3, lookAt: Vec3, out: Quat) => {
      savedPos.copy(camera.position);
      savedQuat.copy(camera.quaternion);
      camera.position.copy(pos);
      camera.up.copy(up);
      camera.lookAt(lookAt);
      out.copy(camera.quaternion);
      camera.position.copy(savedPos);
      camera.quaternion.copy(savedQuat);
    };

    const flyLookAtSpawn = new THREE.Vector3();
    const beginFlyToPfp = () => {
      flyStartPos.copy(camera.position);
      flyStartQuat.copy(camera.quaternion);
      flyStartFov = camera.fov;
      flyLookAtSpawn.set(0, spawnEye.y, 0);
      captureLookAtQuat(spawnEye, finalUp, flyLookAtSpawn, flyEndQuat);
      flyEndPos.copy(spawnEye);
      flyEndFov = FOV_PFP;
      controls.enabled = false;
      // Cubes must be at full height for PFP (they are during orbit; mid-
      // intro they're growing -- force-finish the scale if we leave early).
      container.scale.y = 1;
      directional.shadow.needsUpdate = true;
      state = 'fly-to-pfp';
      // Ask for mouse look now, while the click that started the walk still
      // counts as a user gesture, so the mouse looks from the first frame
      // instead of after a second click. Touch readers steer with the
      // joysticks and are never asked.
      if (!startWithTouchUi) requestLook();
      // Build the collision octree here rather than on the first walking
      // frame, so the cost lands on the click instead of as a hitch on the
      // player's first step. It has to finish before the clock starts: the
      // sweep is driven by elapsed wall time, so a build counted inside it
      // would be skipped over rather than played.
      ensureOctree();
      flyStartedAt = performance.now();
    };

    const beginFlyToIso = (afterFly: 'orbit' | 'exit') => {
      // The walk is over the moment the reader asks to leave it; a re-lock
      // prompt left up would ask for a click that no longer does anything
      // for the length of the sweep.
      setHint('off');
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
      if (document.pointerLockElement === renderer.domElement) document.exitPointerLock?.();
      // Drop held keys so they don't carry into the iso/orbit phase.
      Object.keys(keyStates).forEach(k => keyStates[k] = false);
      playerVelocity.set(0, 0, 0);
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

    // Initial-mount case: if the consumer asked for pfp at mount time,
    // skip the intro and go straight to the fly-in. (Doesn't happen today
    // since parent always opens in 3D first, but worth keeping consistent.)
    if (this._pfp) {
      container.scale.y = 1;
      beginFlyToPfp();
    }
    // Pick up Inputs that were set during the async scene build. The setters
    // dispatch lazily (this.dispatch was null while we were awaiting the
    // dynamic imports), so we call it once here as a catch-up.
    this.dispatch();

    // Render pipeline -- branched on isMobileLike.
    //   Desktop: EffectComposer with SSAA + SAO. Soft shadows, smooth
    //   edges, screen-space ambient occlusion. Looks rich.
    //   Mobile:  null composer -- direct renderer.render(). Hardware MSAA
    //   from `antialias: true` does the AA work; we skip the multi-sample
    //   SSAA pass (renders the whole scene N times) AND the SAOPass (full-
    //   screen depth blur, "more expensive than SSAO" per three.js docs).
    //   The two passes together were the biggest mobile bottleneck.
    let composer: InstanceType<typeof EffectComposer> | null = null;
    if (!isMobileLike) {
      composer = new EffectComposer(renderer);
      composer.setSize(width, heightPx);
      composer.addPass(new SSAARenderPass(scene, camera));
      const sao = new SAOPass(scene, camera);
      sao.params.saoIntensity = 1 / maxSize / 50;
      sao.params.saoScale = 50;
      sao.params.saoKernelRadius = 30;
      sao.params.saoMinResolution = 0.0000005;
      sao.params.saoBlurRadius = 10;
      sao.params.saoBlurStdDev = 5;
      sao.params.saoBlurDepthCutoff = 0.00001;
      composer.addPass(sao);
    }

    // Intro sequence durations (used by the 'intro' state in the loop).
    //   0..HOLD_MS         : hold the top-down axis-aligned view
    //   ..+CAMERA_TWEEN_MS : tilt from top-down to isometric (cubes flat)
    //   ..+GROW_TWEEN_MS   : cubes grow from flat to full height
    //   beyond             : OrbitControls takes over (state -> 'orbit')
    const HOLD_MS = reducedMotion ? 1 : 600;
    const CAMERA_TWEEN_MS = reducedMotion ? 1 : 1300;
    const GROW_TWEEN_MS = reducedMotion ? 1 : 1400;
    const introStartedAt = performance.now();

    // Render-on-demand bookkeeping, see the render call at the end of the
    // loop. OrbitControls fires 'change' for every drag/zoom step, which is
    // exactly when an orbiting still scene needs a new frame.
    let needsRender = true;
    const requestRender = () => { needsRender = true; };

    // Progressive refinement. The desktop composer runs SSAA at its default
    // sampleLevel 4, i.e. it renders the scene 16 times for one frame. That
    // is worth it for the still image the viewer actually studies, and
    // wasted while anything moves -- motion hides aliasing, and 16x is
    // exactly what makes a drag feel heavy. So: draw straight to the screen
    // whenever something is moving, and once it has been still for a beat,
    // draw one refined frame.
    const REFINE_DELAY_MS = 180;
    let refined = false;
    // Frames drawn through the composer and straight to the screen, for the
    // test hook below.
    let refinedFrames = 0;
    let directFrames = 0;
    let firstFrameDrawn = false;
    let refineTimer: number | null = null;
    const scheduleRefine = () => {
      if (refineTimer !== null) clearTimeout(refineTimer);
      refineTimer = window.setTimeout(() => {
        refineTimer = null;
        refined = true;
        requestRender();
      }, REFINE_DELAY_MS);
    };
    const onControlsChange = () => {
      refined = false;
      requestRender();
      scheduleRefine();
    };

    // Viewport gating. Starts true so a viewer that is already on screen
    // (or a browser without IntersectionObserver) renders immediately; the
    // observer corrects it on its first callback.
    let onScreen = true;
    // Like everything in this build, registered outside Angular (see
    // rebuild()): these callbacks only flip local state and must not each
    // cost an application-wide change-detection pass.
    controls.addEventListener('change', onControlsChange);
    const visibilityObserver = new IntersectionObserver((entries) => {
      const wasOnScreen = onScreen;
      onScreen = entries.some(e => e.isIntersecting);
      // Coming back into view: the canvas still holds the last frame, but
      // anything that changed while we were away (a resize) needs one.
      if (onScreen && !wasOnScreen) requestRender();
    }, { threshold: 0 });
    visibilityObserver.observe(hostEl);
    document.addEventListener('visibilitychange', requestRender);
    provisional.push(() => {
      controls.removeEventListener('change', onControlsChange);
      visibilityObserver.disconnect();
      document.removeEventListener('visibilitychange', requestRender);
      if (refineTimer !== null) clearTimeout(refineTimer);
    });

    {
      const animate = () => {
        this.animFrame = requestAnimationFrame(animate);

        // Out of view, or the tab is in the background. Drawing is what
        // gets skipped (see the tail of this loop) -- the state machine
        // keeps running, because the transitions it drives are what emit
        // exitDone. Frozen here it would strand `exiting` as true, and the
        // viewer's toggles are both guarded on that flag, so scrolling away
        // mid-exit would leave the two buttons dead until you scrolled back.
        const offScreen = !onScreen || document.visibilityState === 'hidden';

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
              // Cube heights change every frame here, so the frozen depth
              // map has to be re-rendered along with them.
              directional.shadow.needsUpdate = true;
            } else {
              // Hand off to orbit.
              camera.position.copy(finalCamera);
              camera.up.copy(finalUp);
              camera.lookAt(controls.target);
              container.scale.y = 1;
              controls.enabled = true;
              // Last shadow refresh at full cube height; from here the
              // scene is static and the map stays frozen.
              directional.shadow.needsUpdate = true;
              state = 'orbit';
              // 'orbit' draws only on demand, and OrbitControls announces no
              // change because the camera landed where the intro left it. Ask
              // for the frame that carries the full-height cubes and their
              // last shadow refresh, then settle into the refined one.
              requestRender();
              scheduleRefine();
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
            // camera tilts up. Mirrors the intro's grow phase (just done
            // simultaneously with the tilt rather than after it).
            if (state === 'fly-to-iso' && flyAfterIso === 'exit') {
              container.scale.y = 1 - (1 - SCALE_MIN) * eased;
              // Cube heights change per frame here, so the frozen depth map
              // has to follow -- otherwise full-height shadows keep being
              // cast while the cubes flatten, and this exit ends looking
              // straight down, the worst angle to notice it from.
              directional.shadow.needsUpdate = true;
            }
            if (t >= 1) {
              if (state === 'fly-to-pfp') {
                // Snap capsule to spawn; clear physics state so first
                // physics frame starts cleanly.
                playerCollider.start.set(SPAWN_X, PLAYER_RADIUS, SPAWN_Z);
                playerCollider.end.set(SPAWN_X, SPAWN_EYE_Y, SPAWN_Z);
                playerVelocity.set(0, 0, 0);
                playerOnFloor = false;
                physicsClock.getDelta();
                state = 'pfp';
                // Touch UI visible in every PFP session; keyboard users
                // see it disappear on their first WASD/Space press. The
                // nipplejs instance is created lazily (its 6KB ships in
                // the same chunk as three.js).
                setPfpClass(true);
                setTouchClass(startWithTouchUi);
                if (startWithTouchUi) void initJoysticks();
                // Touch readers get the joysticks; everyone else gets the
                // keys written out, because nothing else on screen says so.
                setHint(startWithTouchUi ? 'off' : 'controls');
                lookClock.getDelta();   // discard the pre-PFP idle delta
                // Tighten the near-plane for PFP. The iso default is
                // cameraDistance / 100 (~0.5 unit) which is fine when
                // orbiting far above the cubes but clips chunks out of
                // any surface within ~0.5 of the eye, including the
                // top of the cube the player is standing on. 0.05 is
                // small enough to keep all visible cube faces inside
                // the frustum.
                camera.near = 0.05;
                camera.updateProjectionMatrix();
              } else if (flyAfterIso === 'orbit') {
                controls.enabled = true;
                state = 'orbit';
                setPfpClass(false);
                setTouchClass(false);
                setHint('off');
                destroyJoysticks();
                // Restore the iso-mode near-plane (see PFP-entry comment).
                camera.near = cameraDistance / 100;
                camera.updateProjectionMatrix();
                // This frame is already past the point where 'orbit' stops
                // drawing by itself, and OrbitControls will not announce a
                // change because the camera landed on the pose it started
                // from. Ask for the frame that carries the restored near
                // plane, then settle into the refined one.
                requestRender();
                scheduleRefine();
              } else {
                state = 'exit-done';
                setPfpClass(false);
                setTouchClass(false);
                setHint('off');
                destroyJoysticks();
                this.zone.run(() => this.exitDone.emit());
              }
            }
            break;
          }
          case 'pfp': {
            // Physics for a view nobody is looking at is the one piece of
            // per-frame work worth dropping outright; both clocks are still
            // read so the first frame back does not integrate the whole
            // absence in one step -- the look clock included, or a held
            // arrow key would whip the camera round on return.
            const dt = physicsClock.getDelta();
            if (offScreen) lookClock.getDelta(); else pfpFrame(dt);
            break;
          }
          case 'exit-done': {
            // Idle; parent will tear us down on its next CD pass.
            break;
          }
        }

        // Render on demand. 'orbit' is a still scene: nothing moves unless
        // the user drags, so a frame is only worth drawing after a controls
        // change (or a resize / the first frame after the intro). Every
        // other state is mid-animation and draws every frame. Off-screen
        // and hidden-tab frames are dropped above, before any of this.
        if (state !== 'orbit') {
          needsRender = true;
          refined = false;
        }
        // Keep needsRender armed while away, so the frame that was owed is
        // drawn on return rather than waiting for the next interaction.
        if (offScreen || !needsRender) return;
        needsRender = false;
        // Sun stays fixed in world space; only the camera and state change.
        // The composer (SSAA + ambient occlusion) is the still-frame path
        // only: `refined` is cleared above for every state but 'orbit', so
        // walking and the fly-throughs render straight, which is what keeps
        // them at frame rate on a phone.
        if (composer && refined) {
          composer.render();
          refinedFrames++;
        } else {
          renderer.render(scene, camera);
          directFrames++;
        }
        // The chunk carrying three.js is large enough that the gap between
        // the click and this frame is worth covering; the viewer holds a
        // placeholder until it hears this.
        if (!firstFrameDrawn) {
          firstFrameDrawn = true;
          this.zone.run(() => this.ready.emit());
        }
      };

      // Playwright E2E debug hook. Live getters so the spec reads the
      // current physics each poll without us pushing updates. Dropped in
      // production builds (environment.testHooks === false) so it can't
      // be reached by anything but the test harness.
      if (environment.testHooks) {
        (window as unknown as { __bitmap3d?: unknown }).__bitmap3d = {
          get state() { return state; },
          // Which path the frames took: refined (composer, SSAA + ambient
          // occlusion) or straight to the screen.
          get refinedFrames() { return refinedFrames; },
          get directFrames() { return directFrames; },
          get playerState() { return playerState; },
          // Whether the collision octree exists yet. Lets the perf spec pin
          // the lazy build structurally instead of timing it: it must still
          // be null while orbiting and present once the walk is entered.
          get octreeBuilt() { return worldOctree !== null; },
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
          // prefers-reduced-motion, which is what the motion spec asserts --
          // exactly, rather than racing a stopwatch on a shared runner.
          get introMs() { return HOLD_MS + CAMERA_TWEEN_MS + GROW_TWEEN_MS; },
          get pos() { return [playerCollider.end.x, playerCollider.end.y, playerCollider.end.z]; },
          get fov() { return camera.fov; },
          get fovTarget() { return pfpFovTarget; },
          get onFloor() { return playerOnFloor; },
          get vel() { return [playerVelocity.x, playerVelocity.y, playerVelocity.z]; },
          // Joystick + look-stick analog values, jump-pulse flag, host UI
          // classes. Lets mobile tests assert what nipplejs is reporting
          // to the renderer without scraping the DOM.
          get joy() { return { fwd: joy.fwd, right: joy.right }; },
          get look() { return { x: look.x, y: look.y }; },
          get jumpPulse() { return jumpPulse; },
          // Camera pose for the input specs: mouse, arrow and stick look turn
          // camRot (order YXZ, so [pitch, yaw, roll]); orbit drag, wheel and
          // pinch move camPos around orbitTarget, and pan moves the target.
          get camPos() { return [camera.position.x, camera.position.y, camera.position.z]; },
          get camRot() { return [camera.rotation.x, camera.rotation.y, camera.rotation.z]; },
          get orbitTarget() { return [controls.target.x, controls.target.y, controls.target.z]; },
          // What the resize path keeps in step with the host element.
          get aspect() { return camera.aspect; },
          get touchOn() { return hostEl.classList.contains('touch-on'); },
          get pfpOn() { return hostEl.classList.contains('pfp-on'); },
          // Deterministic substitute for rAF, runs the PFP frame body N
          // times at a fixed dt (default 60Hz). Lets Playwright tests
          // advance simulation without depending on the throttled rAF.
          tick(frames: number = 1, dt: number = 1 / 60) {
            if (state !== 'pfp') return;
            for (let i = 0; i < frames; i++) pfpFrame(dt);
          },
          // Drive keyboard state without dispatching DOM events. Lets
          // tests assert "while W is held, position advances" via tick()
          // without keyboard-event focus / timing concerns.
          setKey(code: string, down: boolean) { keyStates[code] = down; },
          // Fire the one-shot jump (same path as the on-screen jump button).
          jump() { jumpPulse = true; },
        };
      }

      animate();
      provisional.push(() => {
        if (this.animFrame !== null) cancelAnimationFrame(this.animFrame);
        this.animFrame = null;
        this.dispatch = null;
        if (environment.testHooks) {
          delete (window as unknown as { __bitmap3d?: unknown }).__bitmap3d;
        }
      });
    }

    // Resize handler keeps the renderer matched to the host element.
    const resize = () => {
      const r = hostEl.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      renderer.setSize(r.width, r.height);
      composer?.setSize(r.width, r.height);
      camera.aspect = r.width / r.height;
      camera.updateProjectionMatrix();
      refitPoses();
      // A resize comes in bursts (a fullscreen switch, a dragged window
      // edge, a rotation): each one draws straight, and the refined frame
      // follows once the size has held still, as after an orbit drag.
      onControlsChange();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(hostEl);
    // Safety net for mobile orientation changes: some browsers fire
    // ResizeObserver reliably here, some don't until the next interaction.
    // Pin to window resize / orientationchange so the canvas always
    // tracks the new viewport on rotation. Two rAFs because iOS Safari
    // resolves the new viewport dimensions a couple of frames late.
    const onOrientation = () => {
      requestAnimationFrame(() => requestAnimationFrame(resize));
    };
    window.addEventListener('resize', onOrientation);
    window.addEventListener('orientationchange', onOrientation);

    this.cleanup = () => {
      if (this.animFrame !== null) cancelAnimationFrame(this.animFrame);
      this.animFrame = null;
      ro.disconnect();
      visibilityObserver.disconnect();
      if (refineTimer !== null) clearTimeout(refineTimer);
      document.removeEventListener('visibilitychange', requestRender);
      controls.removeEventListener('change', onControlsChange);
      window.removeEventListener('resize', onOrientation);
      window.removeEventListener('orientationchange', onOrientation);
      pfpDetach();
      this.dispatch = null;
      composer?.dispose();
      cubeGeometry.dispose();
      material.dispose();
      instances.dispose();
      gridGeom.dispose();
      gridMat.dispose();
      // Nothing traverses the scene on teardown, so the shadow-only ground
      // plane and the light's depth map are released by name.
      groundGeom.dispose();
      groundMat.dispose();
      directional.shadow.map?.dispose();
      controls.dispose();
      // GL context and canvas last. Only the canvas we appended goes; the
      // template-rendered touch UI is Angular's to tear down with the view.
      releaseContext();
      if (environment.testHooks) {
        delete (window as unknown as { __bitmap3d?: unknown }).__bitmap3d;
      }
    };
  }

  private disposeStage(): void {
    if (this.cleanup) {
      this.cleanup();
      this.cleanup = null;
    }
  }
}
