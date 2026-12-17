type Three = typeof import('three');

/** A cat's pixels: 22 rows of 22 colours (CSS hex), null where the cat is not (MooncatParser's catData). */
export type CatPixels = ReadonlyArray<ReadonlyArray<string | null>>;

/** Turns per second of a cat over its cube. */
const TURN_PER_S = 0.12;
/** How high a cat floats over its cube's top, in cat widths. */
const FLOAT = 0.08;
/** How far it bobs up and down, in cat widths, and how fast (cycles per second). */
const BOB = 0.025;
const BOB_PER_S = 0.4;

/**
 * The cells a cat is built of: one per drawn pixel, x to the right and y up
 * from the cat's lower left, in pixel units.
 */
export function catCells(pixels: CatPixels): Array<{ x: number; y: number; color: string }> {
  const rows = pixels.length;
  const cells: Array<{ x: number; y: number; color: string }> = [];
  pixels.forEach((row, r) => row.forEach((color, c) => {
    if (color) cells.push({ x: c, y: rows - 1 - r, color });
  }));
  return cells;
}

/**
 * A freshly minted cat standing over its cube: its pixel image extruded one
 * pixel deep, so it looks the same from both sides, turning slowly and
 * floating a little above the top. It casts a shadow in the scene's sun.
 */
export class CubeCat {
  readonly root: InstanceType<Three['Group']>;
  private readonly mesh: InstanceType<Three['InstancedMesh']>;
  private readonly geometry: InstanceType<Three['BoxGeometry']>;
  private readonly material: InstanceType<Three['MeshBasicMaterial']>;
  private readonly width: number;
  private readonly bottom: number;
  private turn = 0;
  private time = Math.random() * 10;

  constructor(THREE: Three, pixels: CatPixels) {
    const cells = catCells(pixels);
    const cols = Math.max(1, ...pixels.map((r) => r.length));
    this.width = cols;
    // The cat stands on its lowest drawn pixel.
    this.bottom = cells.reduce((m, c) => Math.min(m, c.y), Infinity);
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    // Unlit: pixel art in its own colours, as cat21.space draws it; it still casts its shadow.
    this.material = new THREE.MeshBasicMaterial();
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, Math.max(cells.length, 1));
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = false;
    const m = new THREE.Matrix4();
    const color = new THREE.Color();
    cells.forEach((cell, i) => {
      // Centred on the cat's middle, so it turns about its own axis.
      m.makeTranslation(cell.x + 0.5 - cols / 2, cell.y + 0.5 - this.bottom, 0);
      this.mesh.setMatrixAt(i, m);
      this.mesh.setColorAt(i, color.set(cell.color));
    });
    this.mesh.count = cells.length;
    this.root = new THREE.Group();
    this.root.name = 'cube-cat';
    this.root.add(this.mesh);
  }

  /**
   * Stands the cat over a cube's top: `x`, `y`, `z` is the cube's corner, `edge`
   * its edge. The cat is as wide as most of the cube's top.
   */
  place(x: number, y: number, z: number, edge: number): void {
    const k = (edge * 0.8) / this.width;
    this.root.scale.setScalar(k);
    this.root.position.set(x + edge / 2, y + edge + this.width * k * (FLOAT + BOB * Math.sin(this.time * BOB_PER_S * Math.PI * 2)), z + edge / 2);
    this.root.rotation.y = this.turn;
  }

  /** Advances the turn and the bob by `dt` seconds. */
  step(dt: number): void {
    this.time += dt;
    this.turn = (this.turn + dt * TURN_PER_S * Math.PI * 2) % (Math.PI * 2);
  }

  dispose(): void {
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.root.removeFromParent();
  }
}
