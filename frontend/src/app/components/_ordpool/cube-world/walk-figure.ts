import { clipForState, PlayerState, turnToward } from './walk-physics';

type Three = typeof import('three');
type Object3D = InstanceType<Three['Object3D']>;

/** Where the figure and its moves are served (src/resources/walk-figure, see scripts/walk-figure). */
export const WALK_FIGURE_URL = '/resources/walk-figure/figure.glb';
export const WALK_MOVES_URL = '/resources/walk-figure/moves.glb';

/** The clips the figure plays; scripts/walk-figure/build.py packs exactly these. */
export const WALK_CLIPS = ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Jump_Start', 'Jump_Loop', 'Jump_Land'] as const;

/** Seconds one clip blends into the next. */
const BLEND = 0.2;
/** Fastest the figure turns towards where it walks (rad/s). */
const TURN_SPEED = 10;
/** Horizontal speed (units/s) at which a clip plays at its own pace; faster or slower plays it faster or slower. */
const CLIP_PACE: Partial<Record<string, number>> = { Jog_Fwd_Loop: 3, Sprint_Loop: 5.5 };

/**
 * The grid of the figure's quads: every quad carries its own unit square as
 * its uv (scripts/walk-figure/build.py), so a fragment is on an edge where
 * its uv is near 0 or 1. Quads only a few pixels wide on screen fade a
 * little, so the dense hands and face do not fill in.
 */
const GRID_FRAGMENT = `
  uniform vec3 color;
  uniform float fill;
  varying vec2 vQuad;
  void main() {
    vec2 d = min(vQuad, 1.0 - vQuad);
    vec2 w = fwidth(vQuad) * 1.2;
    vec2 a = 1.0 - smoothstep(vec2(0.0), w, d);
    float dense = 1.0 - 0.6 * smoothstep(0.35, 0.8, max(w.x, w.y));
    float line = max(a.x, a.y) * dense;
    gl_FragColor = vec4(color * max(line, fill), 1.0);
  }`;

const SKINNED_VERTEX = (varyings: string) => `
  #include <common>
  #include <skinning_pars_vertex>
  ${varyings}
  void main() {
    #include <skinbase_vertex>
    #include <begin_vertex>
    #include <skinning_vertex>
    ${varyings ? 'vQuad = uv;' : ''}
    gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
  }`;

/**
 * The walker as a figure of orange grid lines, for the follow camera: a body
 * made of the edges of its quads, drawn only where its front faces it (a
 * depth pass first hides the far side and the insides). It plays the clip
 * of the walk's state and turns towards where it walks.
 */
export class WalkFigure {
  readonly root: Object3D;
  private readonly mixer: InstanceType<Three['AnimationMixer']>;
  private readonly actions = new Map<string, InstanceType<Three['AnimationAction']>>();
  private current: string | null = null;
  private facing = 0;

  private constructor(
    private readonly THREE: Three,
    scene: Object3D,
    clips: InstanceType<Three['AnimationClip']>[],
    color: InstanceType<Three['Color']>,
    height: number,
  ) {
    this.root = new THREE.Group();
    this.root.name = 'walk-figure';
    const grid = new THREE.ShaderMaterial({
      uniforms: { color: { value: color }, fill: { value: 0.06 } },
      vertexShader: SKINNED_VERTEX('varying vec2 vQuad;'),
      fragmentShader: GRID_FRAGMENT,
      // the lines lie on the surface the depth pass wrote
      depthFunc: THREE.LessEqualDepth,
    });
    const depth = new THREE.ShaderMaterial({
      vertexShader: SKINNED_VERTEX(''),
      fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
      colorWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    const meshes: InstanceType<Three['Mesh']>[] = [];
    scene.traverse((o) => { if ((o as InstanceType<Three['Mesh']>).isMesh) meshes.push(o as InstanceType<Three['Mesh']>); });
    for (const mesh of meshes) {
      mesh.frustumCulled = false;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.material = grid;
      mesh.renderOrder = 2;
      const pass = mesh.clone();
      pass.material = depth;
      pass.renderOrder = 1;
      // The body casts a shadow in the scene's sun as the cubes do (three draws
      // it into the shadow map with its own skinned depth material).
      pass.castShadow = true;
      mesh.parent?.add(pass);
    }
    // Feet at the origin, `height` tall.
    const box = new THREE.Box3().setFromObject(scene);
    const size = box.getSize(new THREE.Vector3());
    scene.scale.setScalar(height / Math.max(size.y, 1e-6));
    this.root.add(scene);
    this.mixer = new THREE.AnimationMixer(scene);
    for (const clip of clips) this.actions.set(clip.name, this.mixer.clipAction(clip));
    this.play('Idle_Loop', 0);
  }

  /**
   * Loads the figure and its moves (three's GLTFLoader, loaded with them).
   * `height` in world units, `color` the grid's.
   */
  static async load(THREE: Three, height: number, color: string, urls = { figure: WALK_FIGURE_URL, moves: WALK_MOVES_URL }): Promise<WalkFigure> {
    const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
    const loader = new GLTFLoader();
    const [figure, moves] = await Promise.all([loader.loadAsync(urls.figure), loader.loadAsync(urls.moves)]);
    return new WalkFigure(THREE, figure.scene, moves.animations, new THREE.Color(color), height);
  }

  set visible(on: boolean) {
    this.root.visible = on;
  }

  get visible(): boolean {
    return this.root.visible;
  }

  /** The clip playing now, for tests. */
  get clip(): string | null {
    return this.current;
  }

  /**
   * One frame: stand at `feet`, play the clip of `state`, turn towards the
   * horizontal velocity while it moves (and keep the last heading when it
   * stops), at the pace of its speed.
   */
  update(dt: number, feet: { x: number; y: number; z: number }, velocity: { x: number; z: number }, state: PlayerState): void {
    this.root.position.set(feet.x, feet.y, feet.z);
    const speed = Math.hypot(velocity.x, velocity.z);
    if (speed > 0.2) {
      // The figure's front is +Z; it faces where it walks.
      this.facing = turnToward(this.facing, Math.atan2(velocity.x, velocity.z), TURN_SPEED * dt);
    }
    this.root.rotation.y = this.facing;
    const clip = clipForState(state);
    this.play(clip, BLEND);
    const pace = CLIP_PACE[clip];
    const action = this.actions.get(clip);
    if (action) action.timeScale = pace ? Math.max(0.5, Math.min(1.6, speed / pace)) : 1;
    this.mixer.update(dt);
  }

  /** Turns the figure to face `yaw` at once (the view's yaw: it looks where the camera does). */
  face(yaw: number): void {
    // The view's yaw 0 looks towards -Z; the figure's front is +Z.
    this.facing = yaw + Math.PI;
    this.root.rotation.y = this.facing;
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.root.traverse((o) => {
      const mesh = o as InstanceType<Three['Mesh']>;
      if (mesh.isMesh) {
        mesh.geometry?.dispose();
        (mesh.material as InstanceType<Three['Material']>).dispose?.();
      }
    });
    this.root.removeFromParent();
  }

  private play(name: string, blend: number): void {
    if (name === this.current) return;
    const next = this.actions.get(name);
    if (!next) return;
    next.reset().setEffectiveWeight(1).play();
    const prev = this.current ? this.actions.get(this.current) : undefined;
    if (prev && blend > 0) prev.crossFadeTo(next, blend, false);
    else if (prev) prev.stop();
    this.current = name;
  }
}

/** What the figure needs of the walk each frame. */
export interface FigureWalk {
  readonly capsule: { start: { x: number; y: number; z: number }; radius: number };
  readonly velocity: { x: number; z: number };
  readonly playerState: PlayerState;
  readonly yaw: number;
  spawnEye(): { x: number; y: number; z: number };
}

/**
 * The figure in a cube world's scene, for the views that walk (mempool 3D,
 * bitmap 3D): loaded the first time the walk is asked for, standing at the
 * start while the camera flies in, following the walker while it walks,
 * hidden in the overview.
 */
export class WalkFigureSlot {
  private figure: WalkFigure | null = null;
  private loading: Promise<void> | null = null;
  private shown = false;
  private disposed = false;

  constructor(
    private readonly THREE: Three,
    private readonly scene: Object3D,
    private readonly walk: FigureWalk,
    private readonly height: number,
    private readonly color: string,
    private readonly loadFigure = (): Promise<WalkFigure> => WalkFigure.load(THREE, height, color),
    /** Called whenever the figure moved, appeared or went: its shadow has to be drawn again. */
    private readonly moved: () => void = () => undefined,
  ) {}

  /** The figure, once loaded; for tests. */
  get loaded(): WalkFigure | null {
    return this.figure;
  }

  /** Starts loading the figure (once); the walk is about to begin. */
  load(): Promise<void> {
    this.loading ??= this.loadFigure().then((figure) => {
      if (this.disposed) {
        figure.dispose();
        return;
      }
      this.figure = figure;
      figure.visible = this.shown;
      this.scene.add(figure.root);
      if (this.shown) this.standAtSpawn();
      this.moved();
    }).catch(() => {
      // Without its figure the walk still works, with the camera behind an empty spot.
      this.loading = null;
    });
    return this.loading;
  }

  /** The flight in starts: the figure stands at the start, looking into the world (-Z). */
  show(): void {
    this.shown = true;
    void this.load();
    if (this.figure) {
      this.figure.visible = true;
      this.standAtSpawn();
      this.moved();
    }
  }

  /** Back in the overview. */
  hide(): void {
    this.shown = false;
    if (this.figure) {
      this.figure.visible = false;
      this.moved();
    }
  }

  /** One walking frame, after the walk's own. */
  frame(dt: number): void {
    if (!this.figure || !this.shown) return;
    const c = this.walk.capsule;
    this.figure.update(dt, { x: c.start.x, y: c.start.y - c.radius, z: c.start.z }, this.walk.velocity, this.walk.playerState);
    this.moved();
  }

  dispose(): void {
    this.disposed = true;
    this.figure?.dispose();
    this.figure = null;
  }

  private standAtSpawn(): void {
    if (!this.figure) return;
    const eye = this.walk.spawnEye();
    this.figure.face(0);
    this.figure.update(0, { x: eye.x, y: 0, z: eye.z }, { x: 0, z: 0 }, 'idle');
  }
}
