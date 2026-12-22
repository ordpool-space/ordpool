import type { CubeBoxNow } from './cube-field';

type Three = typeof import('three');

/**
 * Puts an orbiting camera close to a cube, looking at its centre from `dir`
 * at `k` times its edge with a field of view of `fov` degrees. `origin` is
 * where the cubes' group stands in the world. For the test hooks.
 */
export function lookAtCube(
  THREE: Three,
  camera: InstanceType<Three['PerspectiveCamera']>,
  controls: { target: InstanceType<Three['Vector3']>; update(): unknown },
  box: CubeBoxNow,
  origin: InstanceType<Three['Vector3']>,
  dir: [number, number, number],
  k: number,
  fov: number,
): void {
  const h = box.edge / 2;
  const centre = new THREE.Vector3(box.x + h, box.y + h, box.z + h).add(origin);
  controls.target.copy(centre);
  camera.position.copy(centre).addScaledVector(new THREE.Vector3(...dir).normalize(), box.edge * k + 1);
  camera.near = 0.05;
  camera.fov = fov;
  camera.updateProjectionMatrix();
  controls.update();
}
