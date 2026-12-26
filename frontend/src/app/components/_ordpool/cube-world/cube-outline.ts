import type { CubeBoxNow } from './cube-field';

type Three = typeof import('three');

/** The frame's thickness: at least this, and this share of the distance to the camera, so a far cube shows it too; never the whole street. */
const MIN_WIDTH = 0.05;
const WIDTH_PER_DISTANCE = 0.008;
const MAX_WIDTH = 0.24;

/**
 * A glowing frame around one cube: a slightly larger box of which only the
 * inside is drawn, so it shows around the cube's silhouette and leaves the
 * faces free. One draw call.
 */
export class CubeOutline {
  private readonly mesh: InstanceType<Three['Mesh']>;
  private readonly geometry: InstanceType<Three['BoxGeometry']>;
  private readonly material: InstanceType<Three['MeshBasicMaterial']>;

  /** `parent` is the cubes' group: the frame lives in field coordinates. */
  constructor(private readonly THREE: Three, private readonly parent: InstanceType<Three['Object3D']>, color: InstanceType<Three['Color']>) {
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.material = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.visible = false;
    parent.add(this.mesh);
  }

  /** Puts the frame around `box`, or hides it; `eye` is the camera in world coordinates. */
  show(box: CubeBoxNow | null, eye: InstanceType<Three['Vector3']>): void {
    this.mesh.visible = box !== null;
    if (!box) return;
    const h = box.edge / 2;
    this.mesh.position.set(box.x + h, box.y + h, box.z + h);
    const distance = this.mesh.position.clone().add(this.parent.position).distanceTo(eye);
    this.mesh.scale.setScalar(box.edge + 2 * Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, distance * WIDTH_PER_DISTANCE)));
  }

  dispose(): void {
    this.parent.remove(this.mesh);
    this.geometry.dispose();
    this.material.dispose();
  }
}
