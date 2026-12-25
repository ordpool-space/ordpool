type Three = typeof import('three');
type Camera = InstanceType<Three['PerspectiveCamera']>;
type Vector3 = InstanceType<Three['Vector3']>;

export function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * A camera sweep from wherever the camera is to a pose: position, view
 * direction (slerped as a quaternion, so it turns the short way) and field
 * of view, eased in and out over a fixed time.
 */
export class CameraFly {
  private readonly fromPos: Vector3;
  private readonly toPos: Vector3;
  private readonly fromQuat: InstanceType<Three['Quaternion']>;
  private readonly toQuat: InstanceType<Three['Quaternion']>;
  private fromFov = 0;
  private toFov = 0;
  private startedAt = 0;
  private duration = 1;

  constructor(THREE: Three, private readonly camera: Camera) {
    this.fromPos = new THREE.Vector3();
    this.toPos = new THREE.Vector3();
    this.fromQuat = new THREE.Quaternion();
    this.toQuat = new THREE.Quaternion();
  }

  /** Starts a sweep to `pos`, looking at `lookAt` with `up`, ending at field of view `fov`. */
  start(pos: Vector3, lookAt: Vector3, up: Vector3, fov: number, durationMs: number, now: number): void {
    const camera = this.camera;
    this.fromPos.copy(camera.position);
    this.fromQuat.copy(camera.quaternion);
    this.fromFov = camera.fov;
    // The end orientation: place the camera there, look, read the quaternion,
    // put it back. three has no pure look-at quaternion helper.
    camera.position.copy(pos);
    camera.up.copy(up);
    camera.lookAt(lookAt);
    this.toQuat.copy(camera.quaternion);
    camera.position.copy(this.fromPos);
    camera.quaternion.copy(this.fromQuat);
    // The up the camera has at the end, for whatever controls take over.
    camera.up.copy(up);
    this.toPos.copy(pos);
    this.toFov = fov;
    this.startedAt = now;
    // The tween divides by it.
    this.duration = Math.max(1, durationMs);
  }

  /** Lands at `pos` instead, for a stage that changes shape on the way; `pos` lies in the same direction from what the sweep looks at. */
  landAt(pos: Vector3): void {
    this.toPos.copy(pos);
  }

  /** Moves the camera to its pose at `now`; true once it has arrived. */
  step(now: number): boolean {
    const t = Math.min(1, Math.max(0, (now - this.startedAt) / this.duration));
    const e = easeInOutCubic(t);
    this.camera.position.lerpVectors(this.fromPos, this.toPos, e);
    this.camera.quaternion.slerpQuaternions(this.fromQuat, this.toQuat, e);
    this.camera.fov = this.fromFov + (this.toFov - this.fromFov) * e;
    this.camera.updateProjectionMatrix();
    return t >= 1;
  }
}
