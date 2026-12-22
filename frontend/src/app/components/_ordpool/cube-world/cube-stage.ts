type Three = typeof import('three');
type EffectComposerCtor = typeof import('three/examples/jsm/postprocessing/EffectComposer.js')['EffectComposer'];
type SSAARenderPassCtor = typeof import('three/examples/jsm/postprocessing/SSAARenderPass.js')['SSAARenderPass'];
type SAOPassCtor = typeof import('three/examples/jsm/postprocessing/SAOPass.js')['SAOPass'];

/** The post-processing classes, loaded by the caller with three in one chunk. */
export interface StageAddons {
  EffectComposer: EffectComposerCtor;
  SSAARenderPass: SSAARenderPassCtor;
  SAOPass: SAOPassCtor;
}

export interface CubeStageOptions {
  host: HTMLElement;
  scene: InstanceType<Three['Scene']>;
  camera: InstanceType<Three['PerspectiveCamera']>;
  /** Phone-class device: no SSAA or ambient occlusion, a lower pixel ratio. */
  mobileLike: boolean;
  /** Largest side of the scene, sizes the ambient occlusion. */
  extent: number;
  /** The GPU took the context away; the stage has stopped drawing. */
  onContextLost(): void;
  /** The host changed size; the camera's aspect is already updated. */
  onResize(width: number, height: number): void;
}

/** No WebGL context could be created on this device. */
export class WebGLUnavailableError extends Error {}

/**
 * Wait after the last change before the refined frame: long enough that a
 * drag in progress does not get one per pointer sample.
 */
export const REFINE_DELAY_MS = 180;

/**
 * The canvas a cube scene is drawn on, and when it is drawn.
 *
 * Draws on demand: a still scene is drawn once, and again only after
 * `changed()` (a camera move, a resize) or while `frame(true)` says something
 * is moving. Moving frames go straight to the screen; once the scene has been
 * still for REFINE_DELAY_MS, one refined frame follows through SSAA and
 * ambient occlusion on desktop, which renders the scene 16 times and is worth
 * it only for the image the reader actually studies. Off screen or in a
 * background tab nothing is drawn, and the frame owed is drawn on return.
 */
export class CubeStage {
  readonly renderer: InstanceType<Three['WebGLRenderer']>;
  /** Frames drawn through the composer and straight to the screen, for the test hooks. */
  refinedFrames = 0;
  directFrames = 0;
  contextIsLost = false;

  private composer: InstanceType<EffectComposerCtor> | null = null;
  /** Whether the still picture is refined (the quality ladder's `refined`). */
  private refineOn: boolean;
  /** The most device pixels per CSS pixel (the quality ladder's `pixelRatio`, capped by the screen's). */
  private maxPixelRatio: number;
  /** Set while live pages show through the canvas: the refined frame's passes would fill the holes. */
  plain = false;
  private needsRender = true;
  private refined = false;
  private refineTimer: number | null = null;
  private onScreen = true;
  private readonly undo: Array<() => void> = [];

  constructor(THREE: Three, private readonly addons: StageAddons, private readonly o: CubeStageOptions) {
    this.refineOn = !o.mobileLike;
    this.maxPixelRatio = o.mobileLike ? 1.5 : 2;
    const rect = o.host.getBoundingClientRect();
    const width = Math.max(64, rect.width);
    const height = Math.max(64, rect.height);

    // WebGL can be missing (old device, GPU blocklist, a hardened browser
    // profile) or refuse a context under memory pressure; construction
    // throws then.
    try {
      this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      throw new WebGLUnavailableError('no WebGL context');
    }
    const renderer = this.renderer;
    // Whatever was set up before a failure below is released again: the
    // caller never gets a stage to dispose of.
    try {
      renderer.setSize(width, height);
      renderer.shadowMap.enabled = true;
      // The soft variant logs a deprecation warning under the SSAA + SAO
      // pipeline and falls back to this one anyway.
      renderer.shadowMap.type = THREE.PCFShadowMap;
      // With ColorManagement disabled by the caller, linear output keeps the
      // brand and fee colours as they are written instead of washing them
      // through an sRGB transfer under the lights.
      renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
      // A 3x phone with SSAA and SAO would do about nine times the pixel work
      // of DPR 1. 1.5 on a phone and 2 on a desktop look sharp enough.
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.maxPixelRatio));
      // Only one canvas per host: a stale one from an earlier build goes. The
      // host's own overlay elements are not canvases and stay.
      Array.from(o.host.querySelectorAll(':scope > canvas')).forEach((c) => c.remove());
      o.host.appendChild(renderer.domElement);

      // A context can be taken away after it was handed out: memory pressure
      // on a phone, a driver reset, a GPU-process crash. Every GPU resource
      // dies with it, and drawing on would leave a black square. Stop and let
      // the caller decide; a fresh stage gets a fresh context.
      const onContextLost = (e: Event) => {
        e.preventDefault();
        this.contextIsLost = true;
        this.o.onContextLost();
      };
      renderer.domElement.addEventListener('webglcontextlost', onContextLost);
      this.undo.push(() => {
        // The listener goes first: forceContextLoss dispatches the event
        // itself, and a teardown is not a GPU failure.
        renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
        renderer.dispose();
        // On a context that is already gone the extension is unavailable, and
        // three would warn about a missing extension.
        if (!this.contextIsLost) renderer.forceContextLoss();
        if (renderer.domElement.parentNode === o.host) o.host.removeChild(renderer.domElement);
      });

      if (this.refineOn) this.ensureComposer(width, height);

      o.camera.aspect = width / height;
      o.camera.updateProjectionMatrix();

      const observer = new IntersectionObserver((entries) => {
        const was = this.onScreen;
        this.onScreen = entries.some((e) => e.isIntersecting);
        // Back in view: anything that changed while away needs a frame.
        if (this.onScreen && !was) this.needsRender = true;
      }, { threshold: 0 });
      observer.observe(o.host);
      const onVisibility = () => { this.needsRender = true; };
      document.addEventListener('visibilitychange', onVisibility);

      this.undo.push(() => {
        observer.disconnect();
        document.removeEventListener('visibilitychange', onVisibility);
        if (this.refineTimer !== null) clearTimeout(this.refineTimer);
      });
    } catch (err) {
      this.dispose();
      throw err;
    }
  }

  /**
   * Keeps the canvas matched to the host from here on. Separate from the
   * constructor so the caller starts it once the scene and its frame loop
   * stand, and a failure here is undone with everything else by dispose().
   */
  watchSize(): void {
    const o = this.o;
    const renderer = this.renderer;
    const resize = () => {
      const r = o.host.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      renderer.setSize(r.width, r.height);
      this.composer?.setSize(r.width, r.height);
      o.camera.aspect = r.width / r.height;
      o.camera.updateProjectionMatrix();
      o.onResize(r.width, r.height);
      // Resizes come in bursts (a fullscreen switch, a dragged window edge,
      // a rotation): draw straight, refine once the size holds still.
      this.changed();
    };
    const ro = new ResizeObserver(resize);
    this.undo.push(() => ro.disconnect());
    ro.observe(o.host);
    // Some mobile browsers report a rotation to ResizeObserver only on the
    // next interaction; iOS Safari settles the new viewport a couple of
    // frames late, hence two frames.
    const onOrientation = () => requestAnimationFrame(() => requestAnimationFrame(resize));
    window.addEventListener('resize', onOrientation);
    window.addEventListener('orientationchange', onOrientation);

    this.undo.push(() => {
      window.removeEventListener('resize', onOrientation);
      window.removeEventListener('orientationchange', onOrientation);
    });
  }

  /**
   * The quality ladder's look for the stage: the pixel ratio (capped by the
   * screen's) and whether the still picture is refined. A change draws again.
   */
  setLook(look: { pixelRatio: number; refined: boolean }): void {
    const r = this.o.host.getBoundingClientRect();
    this.maxPixelRatio = look.pixelRatio;
    const ratio = Math.min(window.devicePixelRatio || 1, look.pixelRatio);
    if (ratio !== this.renderer.getPixelRatio()) {
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(Math.max(64, r.width), Math.max(64, r.height));
      this.composer?.setPixelRatio(ratio);
      this.composer?.setSize(Math.max(64, r.width), Math.max(64, r.height));
    }
    this.refineOn = look.refined;
    if (look.refined) this.ensureComposer(Math.max(64, r.width), Math.max(64, r.height));
    this.changed();
  }

  /** The canvas's size in CSS pixels. */
  get width(): number {
    return this.renderer.domElement.width / this.renderer.getPixelRatio();
  }
  get height(): number {
    return this.renderer.domElement.height / this.renderer.getPixelRatio();
  }

  /** The pixel ratio the picture is drawn with now. */
  get pixelRatio(): number {
    return this.renderer.getPixelRatio();
  }

  /** The SSAA and ambient-occlusion composer, made the first time the refined look is wanted. */
  private ensureComposer(width: number, height: number): void {
    if (this.composer) return;
    const { addons, o } = this;
    const composer = new addons.EffectComposer(this.renderer);
    composer.setSize(width, height);
    composer.addPass(new addons.SSAARenderPass(o.scene, o.camera));
    const sao = new addons.SAOPass(o.scene, o.camera);
    sao.params.saoIntensity = 1 / o.extent / 50;
    sao.params.saoScale = 50;
    sao.params.saoKernelRadius = 30;
    sao.params.saoMinResolution = 0.0000005;
    sao.params.saoBlurRadius = 10;
    sao.params.saoBlurStdDev = 5;
    sao.params.saoBlurDepthCutoff = 0.00001;
    composer.addPass(sao);
    this.composer = composer;
    this.undo.push(() => composer.dispose());
  }

  /** Off screen or in a background tab: nothing gets drawn. */
  get offScreen(): boolean {
    return !this.onScreen || document.visibilityState === 'hidden';
  }

  /** The view changed (camera, size): draw straight now, refined after a pause. */
  changed(): void {
    this.refined = false;
    this.needsRender = true;
    this.scheduleRefine();
  }

  /** Ask for one more frame without dropping the refined look. */
  requestRender(): void {
    this.needsRender = true;
  }

  /**
   * Called once per animation frame. `moving` is true while anything in the
   * scene is in motion: those frames are drawn straight, every frame. When
   * the motion stops, call settle() for the refined frame. Returns whether a
   * frame was drawn.
   */
  frame(moving: boolean): boolean {
    if (moving) {
      this.needsRender = true;
      this.refined = false;
    }
    if (this.contextIsLost || this.offScreen || !this.needsRender) {
      return false;
    }
    this.needsRender = false;
    if (this.composer && this.refineOn && this.refined && !this.plain) {
      this.composer.render();
      this.refinedFrames++;
    } else {
      this.renderer.render(this.o.scene, this.o.camera);
      this.directFrames++;
    }
    return true;
  }

  /** Motion has ended: one straight frame for the final pose, the refined one after the pause. */
  settle(): void {
    this.needsRender = true;
    this.scheduleRefine();
  }

  dispose(): void {
    for (const undo of this.undo.splice(0).reverse()) {
      undo();
    }
  }

  private scheduleRefine(): void {
    if (this.refineTimer !== null) clearTimeout(this.refineTimer);
    this.refineTimer = window.setTimeout(() => {
      this.refineTimer = null;
      this.refined = true;
      this.needsRender = true;
    }, REFINE_DELAY_MS);
  }
}

/**
 * Phone-class device, for the performance settings. A touch laptop counts
 * too; the worst case there is less post-processing on a strong machine.
 */
export function isMobileLike(): boolean {
  return window.matchMedia('(pointer: coarse)').matches
    || (navigator.maxTouchPoints || 0) > 0
    || window.innerWidth < 1024;
}

/** The reader asked for reduced motion: every tween collapses to a cut. */
export function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}
