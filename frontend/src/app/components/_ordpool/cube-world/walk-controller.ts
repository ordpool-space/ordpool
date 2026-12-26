import {
  capVariableJump,
  clampPitch,
  computeMoveInput,
  derivePlayerState,
  easeAlpha,
  followDistance,
  followOffset,
  forwardOfYaw,
  fovTarget,
  gravityForStep,
  PlayerState,
  SPEED_RUN_SQ,
  SPEED_WALK_SQ,
} from './walk-physics';
import { walkStartsWithTouchUi } from './walk-touch';
import { WalkCollider } from './walk-collider';

type Three = typeof import('three');
type CapsuleCtor = typeof import('three/examples/jsm/math/Capsule.js')['Capsule'];

/** Field of view while walking, and while sprinting (sketches/rapier KCC sketch.tsx:191-195). */
export const FOV_WALK = 75;
export const FOV_SPRINT = 90;

/** Eye height, user-tuned: a Tron citizen, so the towers feel huge. */
export const PLAYER_HEIGHT = 0.8;
/**
 * 0.22 keeps the safe step per substep above the sprint velocity per substep
 * (no tunnelling through a sharp cube edge, no eye inside a cube) AND slips
 * through the 0.5-unit streets (diameter 0.44).
 */
export const PLAYER_RADIUS = 0.22;
export const EYE_Y = PLAYER_HEIGHT - PLAYER_RADIUS;

const GRAVITY = 8;
const JUMP_VELOCITY = 18;
/**
 * Variable jump: releasing Space before the apex cuts the rise to this
 * speed. Minimum jump height is about v^2 / (2 * GRAVITY), here about one
 * unit (sketches/rapier KCC sketch.tsx:149-153).
 */
const MIN_JUMP_VELOCITY = 4;
/** Falls faster than it rises (ecctrl :1428-1442): a snappier descent. */
const FALL_GRAVITY_MULT = 1.5;
/**
 * Highest ledge climbed without a jump. Between cube sizes 1 and 2: the
 * smallest cubes are stepped onto (a stop-and-jump for every dust
 * transaction would be tiresome), anything bigger still asks for a jump.
 * Pattern: ecctrl ground detection with the sketches/voxels step-up.
 */
const STEP_HEIGHT = 1.05;
const SPEED_ON_FLOOR = 32;
/** Shift held; from needle-engine-samples FirstPersonCharacter. */
const SPEED_SPRINT = 58;
const SPEED_IN_AIR = 12;
const STEPS_PER_FRAME = 10;
/** Twin-stick look rates at full deflection and the dead zone, as shipped twin-stick games tune them. */
const YAW_SPEED = 2.5;
const PITCH_SPEED = 1.8;
const LOOK_DEADZONE = 0.15;
const INVERT_LOOK_Y = false;

/** The page elements the walk drives: the touch sticks, the jump button, the class host for the hint and the touch UI. */
export interface WalkElements {
  /** Carries the state classes: pfp-on, touch-on, hint-on, hint-relock, lock-on. */
  classHost: HTMLElement;
  canvas: HTMLCanvasElement;
  joyZoneLeft: HTMLElement;
  joyZoneRight: HTMLElement;
  jumpButton: HTMLElement;
}

/**
 * The camera behind the walker instead of at its eyes: `distance` back from a
 * point `height` above the eyes, along the view direction.
 */
export interface FollowView {
  distance: number;
  height: number;
}

/**
 * The follow camera both walking views use: about three figure heights back,
 * from a point a little above the eyes, so the figure stands in the lower
 * middle of the picture and the world ahead stays in view.
 */
export const WALK_FOLLOW: FollowView = { distance: 2.4, height: 0.3 };

/** Nearest the follow camera comes to the figure when a cube stands behind it. */
const FOLLOW_MIN_DISTANCE = 0.3;
/** Kept between the follow camera and a cube or the floor it would meet. */
const FOLLOW_CLEARANCE = 0.12;
/** The follow view looks down at most this far, and up at most FOLLOW_PITCH_UP (rad): beyond, the camera meets the floor. */
const FOLLOW_PITCH_DOWN = -1.25;
const FOLLOW_PITCH_UP = 0.35;
/** The view the follow camera opens with: a little from above. */
const FOLLOW_START_PITCH = -0.3;

export interface WalkOptions {
  camera: InstanceType<Three['PerspectiveCamera']>;
  /** With a figure to follow: the camera stands behind it. Without: the camera is the walker's eyes. */
  follow?: FollowView;
  collider: WalkCollider;
  /** Where the walk starts, eyes at EYE_Y, looking towards -Z. */
  spawn: { x: number; z: number };
  /** Past this distance from the centre the walker is put back at the spawn: the world ends where the grid has faded. */
  worldRadius: number;
}

/**
 * Walking through a cube field: keyboard, mouse look with pointer lock,
 * twin touch sticks, and the capsule physics of three's games_fps demo
 * against a WalkCollider plus the floor plane.
 *
 * Owns the input listeners and the walker's state. The caller decides when
 * the walk runs (begin()/end()) and calls frame() once per animation frame
 * while it does; camera moves into and out of the walk are the caller's.
 */
export class WalkController {
  playerState: PlayerState = 'idle';
  onFloor = false;
  /** The FOV the camera eases towards: FOV_SPRINT while running on the floor, FOV_WALK otherwise. */
  fovGoal = FOV_WALK;
  readonly velocity: InstanceType<Three['Vector3']>;
  readonly capsule: InstanceType<CapsuleCtor>;
  /** Where the walker looks: turned about the vertical (yaw, 0 towards -Z) and up or down (pitch). */
  yaw = 0;
  pitch = 0;
  readonly joy = { fwd: 0, right: 0 };
  readonly look = { x: 0, y: 0 };
  jumpPulse = false;
  readonly startsWithTouchUi = walkStartsWithTouchUi();

  private active = false;
  /** From the request until the reader leaves, the flight in included: the arrow keys belong to the walk. */
  private ownsArrows = false;
  private readonly keys: Record<string, boolean> = {};
  private hintMode: 'controls' | 'relock' | 'off' = 'off';
  private sprinting = false;
  private inputFwd = 0;
  private inputSide = 0;
  private nippleL: { destroy: () => void } | null = null;
  private nippleR: { destroy: () => void } | null = null;
  private readonly lookClock: InstanceType<Three['Clock']>;
  private readonly frameForward: InstanceType<Three['Vector3']>;
  private readonly frameSide: InstanceType<Three['Vector3']>;
  private readonly scratch: InstanceType<Three['Vector3']>;
  private readonly moveDelta: InstanceType<Three['Vector3']>;
  private readonly lift: InstanceType<Three['Vector3']>;
  private readonly stepForward: InstanceType<Three['Vector3']>;
  private readonly probeDir: InstanceType<Three['Vector3']>;
  private readonly probe: InstanceType<Three['Ray']>;
  private readonly followHead: InstanceType<Three['Vector3']>;
  private followNow = 0;
  private readonly detachAll: () => void;

  constructor(private readonly THREE: Three, Capsule: CapsuleCtor, private readonly el: WalkElements, private readonly o: WalkOptions) {
    this.velocity = new THREE.Vector3();
    this.capsule = new Capsule(new THREE.Vector3(), new THREE.Vector3(), PLAYER_RADIUS);
    this.lookClock = new THREE.Clock();
    this.frameForward = new THREE.Vector3();
    this.frameSide = new THREE.Vector3();
    this.scratch = new THREE.Vector3();
    this.moveDelta = new THREE.Vector3();
    this.lift = new THREE.Vector3();
    this.stepForward = new THREE.Vector3();
    this.probeDir = new THREE.Vector3();
    this.probe = new THREE.Ray();
    this.followHead = new THREE.Vector3();
    this.respawn();
    this.detachAll = this.attach();
  }

  get isActive(): boolean {
    return this.active;
  }

  /** Where the walk starts, as an eye position. */
  spawnEye(): InstanceType<Three['Vector3']> {
    return new this.THREE.Vector3(this.o.spawn.x, EYE_Y, this.o.spawn.z);
  }

  /**
   * Where the camera is when the walk begins, and what it looks at, for the
   * flight in: the walker's eyes looking towards -Z, or, with a figure to
   * follow, the spot behind it, a little above, looking at it.
   */
  spawnView(): { position: InstanceType<Three['Vector3']>; lookAt: InstanceType<Three['Vector3']> } {
    const eye = this.spawnEye();
    const follow = this.o.follow;
    if (!follow) {
      return { position: eye, lookAt: eye.clone().add(new this.THREE.Vector3(0, 0, -1)) };
    }
    const head = eye.clone();
    head.y += follow.height;
    const off = followOffset(0, FOLLOW_START_PITCH, follow.distance);
    return { position: head.clone().add(new this.THREE.Vector3(off.x, off.y, off.z)), lookAt: head };
  }

  /** Moves the start, for a field whose layout changed; takes effect at the next respawn. */
  setSpawn(x: number, z: number): void {
    this.o.spawn = { x, z };
  }

  /**
   * The reader asked for the walk. Asks for mouse look while the click that
   * asked still counts as a user gesture, and builds the collision data now,
   * so the cost lands on the click and not on the first step.
   */
  request(): void {
    if (!this.startsWithTouchUi) this.requestLook();
    this.o.collider.prepare();
    this.ownsArrows = true;
  }

  /** The camera has arrived at the spawn: the walk takes over. */
  begin(): void {
    this.respawn();
    // The flight in ended on the walk's first view; the walker looks on from there.
    this.yaw = this.o.camera.rotation.y;
    this.pitch = this.clampLook(this.o.camera.rotation.x);
    this.followNow = this.o.follow?.distance ?? 0;
    this.onFloor = false;
    this.active = true;
    this.setPfpClass(true);
    this.setTouchClass(this.startsWithTouchUi);
    if (this.startsWithTouchUi) void this.initJoysticks();
    // Touch readers get the joysticks; everyone else gets the keys written
    // out, because nothing else on screen says so.
    this.setHint(this.startsWithTouchUi ? 'off' : 'controls');
    this.lookClock.getDelta();
  }

  /** The reader is leaving: input stops counting, held keys are dropped. */
  end(): void {
    this.active = false;
    this.ownsArrows = false;
    this.setHint('off');
    if (document.pointerLockElement === this.el.canvas) document.exitPointerLock?.();
    Object.keys(this.keys).forEach((k) => { this.keys[k] = false; });
    this.velocity.set(0, 0, 0);
  }

  /** The camera has left the walk: the walking UI goes. */
  finish(): void {
    this.setPfpClass(false);
    this.setTouchClass(false);
    this.setHint('off');
    this.destroyJoysticks();
  }

  /** A frame nobody sees: no physics, and the look clock is read so the next frame does not integrate the absence. */
  skipFrame(): void {
    this.lookClock.getDelta();
  }

  /**
   * One walking frame: look, input, ten physics substeps, then the camera
   * to the capsule's eye, ground and ledge checks, and the sprint FOV.
   */
  frame(frameDt: number): void {
    const camera = this.o.camera;
    this.applyLook();
    if (!this.o.follow) camera.rotation.set(this.pitch, this.yaw, 0);
    this.readInput();
    this.cacheFrameVectors();
    const dt = Math.min(0.05, frameDt) / STEPS_PER_FRAME;
    for (let i = 0; i < STEPS_PER_FRAME; i++) {
      this.applyControls(dt);
      this.updatePlayer(dt);
      this.teleportIfOutside();
    }
    camera.position.copy(this.capsule.end);
    // Capsule contact normals miss sharp cube edges; a ray down does not.
    if (!this.onFloor && this.groundedByRay()) this.onFloor = true;
    // At rest the previous frame's check still holds.
    if (this.velocity.lengthSq() > 1e-4) this.eyeSafety();
    this.stepUp();
    if (this.o.follow) this.placeFollowCamera(this.o.follow, frameDt);
    const hSpeedSq = this.velocity.x * this.velocity.x + this.velocity.z * this.velocity.z;
    // Shift alone, standing still, does not widen the view; the run
    // threshold is the one the player state uses.
    const running = this.sprinting && hSpeedSq > SPEED_RUN_SQ;
    this.fovGoal = fovTarget(running, this.onFloor, FOV_WALK, FOV_SPRINT);
    if (Math.abs(camera.fov - this.fovGoal) > 0.01) {
      camera.fov = this.THREE.MathUtils.lerp(camera.fov, this.fovGoal, easeAlpha(Math.min(0.05, frameDt), 10));
      camera.updateProjectionMatrix();
    }
    this.playerState = derivePlayerState(
      this.velocity.x, this.velocity.y, this.velocity.z,
      this.onFloor, this.sprinting, SPEED_RUN_SQ, SPEED_WALK_SQ,
    );
  }

  /** For tests: hold or release a key without DOM events. */
  setKey(code: string, down: boolean): void {
    this.keys[code] = down;
  }

  /** The one-shot jump, the on-screen button's path. */
  jump(): void {
    this.jumpPulse = true;
  }

  dispose(): void {
    this.detachAll();
  }

  private respawn(): void {
    const { x, z } = this.o.spawn;
    this.capsule.start.set(x, PLAYER_RADIUS, z);
    this.capsule.end.set(x, EYE_Y, z);
    this.velocity.set(0, 0, 0);
  }

  // ---- classes on the host -------------------------------------------------

  private setTouchClass(on: boolean): void {
    this.el.classHost.classList.toggle('touch-on', on);
  }

  private setPfpClass(on: boolean): void {
    this.el.classHost.classList.toggle('pfp-on', on);
  }

  private setLockClass(on: boolean): void {
    this.el.classHost.classList.toggle('lock-on', on);
  }

  /** 'controls' on entry until the first key; 'relock' whenever the pointer lock goes with the walk running. */
  private setHint(mode: 'controls' | 'relock' | 'off'): void {
    this.hintMode = mode;
    this.el.classHost.classList.toggle('hint-on', mode !== 'off');
    this.el.classHost.classList.toggle('hint-relock', mode === 'relock');
  }

  /**
   * The touch UI starts visible where the device reports touch, and then
   * follows the input actually used: the first key hides it, the first touch
   * or pen shows it again (and brings up the sticks on a hybrid device that
   * started with the keyboard).
   */
  private setLastInput(t: 'kbm' | 'touch'): void {
    if (!this.active) return;
    this.setTouchClass(t === 'touch');
    if (t === 'touch') void this.initJoysticks();
  }

  /**
   * The browser grants a pointer lock only inside a user gesture, and
   * refuses it for about a second after Escape released it. A refusal leaves
   * the walk in the state the hint already describes, and the canvas click
   * asks again.
   */
  private requestLook(): void {
    const canvas = this.el.canvas;
    if (document.pointerLockElement === canvas) return;
    const request: Promise<void> | void = canvas.requestPointerLock?.();
    if (request instanceof Promise) request.catch(() => this.setLockClass(false));
  }

  // ---- listeners -----------------------------------------------------------

  private attach(): () => void {
    const canvas = this.el.canvas;
    const onKeyDown = (e: KeyboardEvent) => {
      // Arrow keys look; they must not scroll the page, nor reach its own
      // shortcuts: on a block's page left and right open the block beside it.
      if (this.ownsArrows && (e.code === 'ArrowUp' || e.code === 'ArrowDown' || e.code === 'ArrowLeft' || e.code === 'ArrowRight')) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (!this.active) return;
      this.keys[e.code] = true;
      if (e.code === 'Space') e.preventDefault();
      this.setLastInput('kbm');
      // Any key means the reader is under way and does not need the list.
      if (this.hintMode === 'controls') this.setHint('off');
    };
    const onKeyUp = (e: KeyboardEvent) => {
      this.keys[e.code] = false;
      // Variable jump: a tap is a hop, holding is the full arc.
      if (e.code === 'Space') this.velocity.y = capVariableJump(this.velocity.y, MIN_JUMP_VELOCITY);
    };
    const onCanvasClick = () => {
      if (!this.active) return;
      // iOS Safari refuses pointer lock, and the tap belongs to touch look.
      if (this.el.classHost.classList.contains('touch-on')) return;
      this.requestLook();
    };
    // Losing the lock is not an exit: the keys still walk, only mouse look
    // stops, and a click gives it back. The hint says so.
    const onPointerLockChange = () => {
      const locked = document.pointerLockElement === canvas;
      this.setLockClass(locked);
      if (!this.active || this.el.classHost.classList.contains('touch-on')) return;
      if (locked) {
        if (this.hintMode === 'relock') this.setHint('off');
      } else {
        this.setHint('relock');
      }
    };
    const onMouseMove = (e: MouseEvent) => {
      if (!this.active || document.pointerLockElement !== canvas) return;
      this.yaw -= e.movementX / 500;
      this.pitch = this.clampLook(this.pitch - e.movementY / 500);
    };
    // Only ever towards touch from here: some Android browsers report a
    // touch as pointerType 'mouse', and a misread tap must not hide the
    // sticks a phone needs. Only the keyboard hides them.
    const onPointerDown = (e: PointerEvent) => {
      if (!this.active) return;
      if (e.pointerType === 'touch' || e.pointerType === 'pen') this.setLastInput('touch');
    };
    // Stuck-knob defence (nipplejs #61): rebuild on app switch.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') this.destroyJoysticks();
      else if (this.active) void this.initJoysticks();
    };
    // A system gesture, call or alert can swallow the touchend and freeze a
    // stick half deflected (nipplejs #64). Zero it and rebuild the sticks,
    // as rune/rune does.
    const onTouchCancel = () => {
      this.joy.fwd = 0; this.joy.right = 0;
      this.look.x = 0; this.look.y = 0;
      if (this.active) {
        this.destroyJoysticks();
        void this.initJoysticks();
      }
    };
    const onJump = (e?: Event) => {
      e?.preventDefault?.();
      this.jumpPulse = true;
    };
    const jump = this.el.jumpButton;

    // Capturing: the walk has the key before the page's listener on the document.
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp);
    canvas.addEventListener('click', onCanvasClick);
    document.addEventListener('mousemove', onMouseMove);
    canvas.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('pointerlockchange', onPointerLockChange);
    document.addEventListener('visibilitychange', onVisibility);
    document.addEventListener('touchcancel', onTouchCancel);
    jump.addEventListener('touchstart', onJump, { passive: false });
    jump.addEventListener('mousedown', onJump);

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp);
      canvas.removeEventListener('click', onCanvasClick);
      document.removeEventListener('mousemove', onMouseMove);
      canvas.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
      document.removeEventListener('visibilitychange', onVisibility);
      document.removeEventListener('touchcancel', onTouchCancel);
      this.destroyJoysticks();
      jump.removeEventListener('touchstart', onJump);
      jump.removeEventListener('mousedown', onJump);
      if (document.pointerLockElement === canvas) document.exitPointerLock?.();
    };
  }

  // ---- twin sticks ---------------------------------------------------------

  /**
   * Left stick moves (static: a fixed origin for muscle memory), right stick
   * looks (dynamic: under the thumb anywhere in the right half). The vectors
   * are integrated per frame against time, not per event, which would make
   * the look rate depend on the event rate.
   */
  private async initJoysticks(): Promise<void> {
    if (this.nippleL && this.nippleR) return;
    const { default: nipplejs } = await import('nipplejs');
    // nipplejs sets z-index 999 inline, above the page's own overlays and
    // dialogs; taken off as Hubs does (virtual-gamepad-controls.js).
    const stripZIndex = (mgr: any) => {
      try {
        const node = mgr?.[0]?.ui?.el;
        if (node?.style) node.style.removeProperty('z-index');
      } catch { /* nothing to strip */ }
    };
    const moveStick: any = (nipplejs as any).create({
      zone: this.el.joyZoneLeft,
      mode: 'static',
      position: { left: '50%', top: '50%' },
      color: '#FF9900',
      size: 120,
      // 10 px on a 120 px stick, the rune/needle pixel threshold.
      threshold: 10 / 60,
    });
    stripZIndex(moveStick);
    // nipplejs 1.x hands one argument, { type, target, data }; a two-argument
    // listener throws inside its trigger loop and breaks mobile movement.
    moveStick.on('move', (evt: any) => {
      const v = evt?.data?.vector;
      if (!v) return;
      // y is positive up. Quantised to 1/30 (rune joystick.ts:54): sub-pixel
      // jitter would drift the physics frame to frame.
      this.joy.right = Math.round(v.x * 30) / 30;
      this.joy.fwd = Math.round(v.y * 30) / 30;
    });
    moveStick.on('end', () => { this.joy.fwd = 0; this.joy.right = 0; });
    this.nippleL = moveStick;

    const lookStick: any = (nipplejs as any).create({
      zone: this.el.joyZoneRight,
      mode: 'dynamic',
      color: '#FF9900',
      size: 120,
      threshold: 10 / 60,
    });
    stripZIndex(lookStick);
    lookStick.on('move', (evt: any) => {
      const v = evt?.data?.vector;
      if (!v) return;
      this.look.x = Math.round(v.x * 30) / 30;
      this.look.y = Math.round(v.y * 30) / 30;
    });
    lookStick.on('end', () => { this.look.x = 0; this.look.y = 0; });
    this.nippleR = lookStick;
  }

  private destroyJoysticks(): void {
    if (this.nippleL) { try { this.nippleL.destroy(); } catch { /* already gone */ } this.nippleL = null; }
    if (this.nippleR) { try { this.nippleR.destroy(); } catch { /* already gone */ } this.nippleR = null; }
    this.joy.fwd = 0; this.joy.right = 0;
    this.look.x = 0; this.look.y = 0;
  }

  // ---- per frame -----------------------------------------------------------

  /** Stick and arrow-key look, by elapsed time. */
  private applyLook(): void {
    const dt = this.lookClock.getDelta();
    const lx = Math.abs(this.look.x) > LOOK_DEADZONE ? this.look.x : 0;
    const ly = Math.abs(this.look.y) > LOOK_DEADZONE ? this.look.y : 0;
    if (lx !== 0 || ly !== 0) {
      this.yaw -= lx * YAW_SPEED * dt;
      // Stick up looks up.
      this.pitch += (INVERT_LOOK_Y ? -ly : ly) * PITCH_SPEED * dt;
    }
    // Arrows map to screen directions, no inversion.
    const ax = (this.keys['ArrowRight'] ? 1 : 0) - (this.keys['ArrowLeft'] ? 1 : 0);
    const ay = (this.keys['ArrowUp'] ? 1 : 0) - (this.keys['ArrowDown'] ? 1 : 0);
    if (ax !== 0 || ay !== 0) {
      this.yaw -= ax * YAW_SPEED * dt;
      this.pitch += ay * PITCH_SPEED * dt;
    }
    this.pitch = this.clampLook(this.pitch);
  }

  /** The eyes look nearly straight up or down; the follow camera less far, or it would meet the floor. */
  private clampLook(pitch: number): number {
    if (!this.o.follow) return clampPitch(pitch);
    return Math.min(FOLLOW_PITCH_UP, Math.max(FOLLOW_PITCH_DOWN, pitch));
  }

  /** Once per frame: the input does not change between substeps. */
  private readInput(): void {
    this.sprinting = !!(this.keys['ShiftLeft'] || this.keys['ShiftRight']);
    const m = computeMoveInput(
      !!this.keys['KeyW'], !!this.keys['KeyS'], !!this.keys['KeyA'], !!this.keys['KeyD'],
      this.joy.fwd, this.joy.right,
    );
    this.inputFwd = m.fwd;
    this.inputSide = m.side;
  }

  /** Once per frame: the view only turns in applyLook. */
  private cacheFrameVectors(): void {
    const f = forwardOfYaw(this.yaw);
    this.frameForward.set(f.x, 0, f.z);
    this.frameSide.set(-f.z, 0, f.x);
  }

  /**
   * The camera behind the walker: back from a point above the eyes along the
   * view, nearer at once when a cube or the floor is in the way (a camera
   * inside a cube shows its insides), back out gently when it clears.
   */
  private placeFollowCamera(follow: FollowView, frameDt: number): void {
    const camera = this.o.camera;
    this.followHead.copy(this.capsule.end);
    this.followHead.y += follow.height;
    const off = followOffset(this.yaw, this.pitch, 1);
    this.probe.origin.copy(this.followHead);
    this.probe.direction.set(off.x, off.y, off.z);
    const free = this.probeDistance(this.probe) - FOLLOW_CLEARANCE;
    this.followNow = followDistance(this.followNow, follow.distance, free, FOLLOW_MIN_DISTANCE, easeAlpha(Math.min(0.05, frameDt), 4));
    camera.position.copy(this.followHead).addScaledVector(this.probe.direction, this.followNow);
    camera.rotation.set(this.pitch, this.yaw, 0);
  }

  private applyControls(dt: number): void {
    // onFloor can change within the substeps, so the speed is chosen here.
    // Sprint counts on the floor only.
    const speed = dt * (!this.onFloor ? SPEED_IN_AIR : this.sprinting ? SPEED_SPRINT : SPEED_ON_FLOOR);
    if (this.inputFwd !== 0) this.velocity.add(this.scratch.copy(this.frameForward).multiplyScalar(speed * this.inputFwd));
    if (this.inputSide !== 0) this.velocity.add(this.scratch.copy(this.frameSide).multiplyScalar(speed * this.inputSide));
    if (this.onFloor && (this.keys['Space'] || this.jumpPulse)) this.velocity.y = JUMP_VELOCITY;
    this.jumpPulse = false;
  }

  private updatePlayer(dt: number): void {
    // Damping: exp(-10 dt) on the ground brakes within about 100 ms; in the
    // air a tenth of it, so jumps keep their horizontal momentum.
    let damping = Math.exp(-10 * dt) - 1;
    // Airborne, or just taken off this substep (vy set, onFloor not yet
    // recomputed). The vy check keeps a bunny-hop chain's momentum.
    if (!this.onFloor || this.velocity.y > 0.1) {
      this.velocity.y -= gravityForStep(this.velocity.y, GRAVITY, FALL_GRAVITY_MULT) * dt;
      damping *= 0.1;
    }
    this.velocity.addScaledVector(this.velocity, damping);
    this.moveDelta.copy(this.velocity).multiplyScalar(dt);
    this.capsule.translate(this.moveDelta);
    this.collide();
  }

  private collide(): void {
    this.onFloor = false;
    for (let i = 0; i < 4; i++) {
      const hit = this.o.collider.capsuleIntersect(this.capsule);
      if (!hit) break;
      if (hit.normal.y >= 0.15) this.onFloor = true;
      else this.velocity.addScaledVector(hit.normal, -hit.normal.dot(this.velocity));
      if (hit.depth >= 1e-10) this.capsule.translate(hit.normal.multiplyScalar(hit.depth));
      else break;
    }
    // The floor plane: push back up and report contact; the velocity is
    // left alone, gravity stops while onFloor holds.
    const penetration = 0 - (this.capsule.start.y - this.capsule.radius);
    if (penetration > 0) {
      this.capsule.translate(this.lift.set(0, penetration, 0));
      this.onFloor = true;
    }
  }

  /** Distance along `ray` to a cube or the floor, whichever is nearer. */
  private probeDistance(ray: InstanceType<Three['Ray']>): number {
    const floor = ray.direction.y < -1e-6 ? ray.origin.y / -ray.direction.y : Infinity;
    return Math.min(this.o.collider.rayDistance(ray), floor);
  }

  /** Down-ray ground check (ecctrl :1224-1230); 0.1 of slack stops a one-frame flicker on bumps. */
  private groundedByRay(): boolean {
    this.probe.origin.copy(this.capsule.start);
    this.probe.direction.set(0, -1, 0);
    return this.probeDistance(this.probe) <= PLAYER_RADIUS + 0.1;
  }

  /** A ledge lower than STEP_HEIGHT in front: lift onto it. */
  private stepUp(): void {
    if (!this.onFloor) return;
    const hSq = this.velocity.x * this.velocity.x + this.velocity.z * this.velocity.z;
    if (hSq < 0.01) return;
    this.stepForward.set(this.velocity.x, 0, this.velocity.z).normalize();
    this.probe.origin.copy(this.capsule.start).addScaledVector(this.stepForward, PLAYER_RADIUS + 0.05);
    this.probe.origin.y += STEP_HEIGHT;
    this.probe.direction.set(0, -1, 0);
    const d = this.probeDistance(this.probe);
    if (!Number.isFinite(d)) return;
    const lift = this.probe.origin.y - d - (this.capsule.start.y - PLAYER_RADIUS);
    if (lift < 0.02 || lift > STEP_HEIGHT) return;
    this.capsule.translate(this.lift.set(0, lift, 0));
    this.o.camera.position.y += lift;
  }

  /**
   * The capsule push-out can fail at a sharp corner (three.js#21921) and
   * leave the eye inside a cube, where back faces are culled and the world
   * turns see-through. Cast feet to head and pull the eye back below
   * anything nearer.
   */
  private eyeSafety(): void {
    this.probeDir.copy(this.capsule.end).sub(this.capsule.start);
    const len = this.probeDir.length();
    if (len <= 1e-6) return;
    this.probeDir.divideScalar(len);
    this.probe.origin.copy(this.capsule.start);
    this.probe.direction.copy(this.probeDir);
    // Cubes only: this ray points away from the floor.
    const d = this.o.collider.rayDistance(this.probe);
    if (d < len) {
      this.o.camera.position.copy(this.probe.origin).addScaledVector(this.probeDir, Math.max(PLAYER_RADIUS, d - 0.02));
    }
  }

  /**
   * Past the grid's fade there is nothing: no landmark, no horizon. The
   * floor is infinite, so nothing trips a fall check out there; the bound
   * is stated instead.
   */
  private teleportIfOutside(): void {
    const p = this.capsule.end;
    if (this.capsule.start.y < -10 || Math.hypot(p.x, p.z) > this.o.worldRadius) this.respawn();
  }
}
