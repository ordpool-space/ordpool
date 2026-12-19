import type { AtlasRect } from './cube-image-atlas';
import { CubePose, CubeTarget, CubeTrack, MotionTiming, planMotion, poseAt, trackDone } from './cube-motion';

type Three = typeof import('three');

/** Linear RGB, 0..1 per channel. */
export type Rgb = readonly [number, number, number];

/** The street between two cubes: every cube is drawn this much smaller than its slot. */
export const CUBE_GAP = 0.5;

/** How much brighter the cube under the pointer is drawn, with a lift so even a dark cube shows it. */
export const HIGHLIGHT_LIFT = 1.6;

/** A cube as drawn: the corner it stands on (field coordinates) and its edge. */
export interface CubeBoxNow {
  x: number;
  y: number;
  z: number;
  edge: number;
}

/** The box a pose is drawn as: a street narrower than its slot, shrinking around its centre. */
export function drawnBox(p: CubePose): CubeBoxNow {
  const full = Math.max(0, p.size - CUBE_GAP);
  const edge = full * p.scale;
  const inset = (full - edge) / 2;
  return { x: p.x + inset, y: p.y + inset, z: p.z + inset, edge };
}

/**
 * A field of cubes on one InstancedMesh whose layout can change: each
 * setLayout() plans the motion from what is on screen to the new layout
 * (cube-motion.ts), and update() writes every cube's pose for the frame.
 *
 * Positions are field coordinates: the corner of slot (0, 0) is at the
 * field's origin. The caller places `group` in the world.
 */
export class CubeField {
  readonly group: InstanceType<Three['Group']>;
  private mesh: InstanceType<Three['InstancedMesh']>;
  private readonly geometry: InstanceType<Three['BoxGeometry']>;
  private readonly material: InstanceType<Three['MeshLambertMaterial']>;
  private tracks = new Map<string, CubeTrack>();
  private highlighted: string | null = null;
  private boundsDirty = true;
  private ids: string[] = [];
  private colors = new Map<string, Rgb>();
  /** Where each image-bearing cube's image sits in the image atlas. */
  private images = new Map<string, AtlasRect>();
  /** Per instance: the atlas rect (u, v, edge) and 1 when the cube shows an image. */
  private imageAttr: InstanceType<Three['InstancedBufferAttribute']>;
  /** The atlas the shader samples; set once images are wanted. */
  private readonly atlasUniform: { value: InstanceType<Three['Texture']> | null } = { value: null };
  private readonly matrix: InstanceType<Three['Matrix4']>;
  private readonly position: InstanceType<Three['Vector3']>;
  private readonly scale: InstanceType<Three['Vector3']>;
  private readonly rotation: InstanceType<Three['Quaternion']>;
  private readonly color: InstanceType<Three['Color']>;

  constructor(private readonly THREE: Three, capacity: number, private timing: MotionTiming) {
    this.group = new THREE.Group();
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    // Origin at the cube's corner, so a pose's x, y, z is where it stands.
    this.geometry.translate(0.5, 0.5, 0.5);
    // Matte: Phong's default shininess blows out the tops. Front faces only:
    // double-sided lighting bands along the edges at glancing angles.
    this.material = new THREE.MeshLambertMaterial();
    this.addImageShader();
    this.matrix = new THREE.Matrix4();
    this.position = new THREE.Vector3();
    this.scale = new THREE.Vector3();
    this.rotation = new THREE.Quaternion();
    this.color = new THREE.Color();
    this.imageAttr = this.createImageAttr(capacity);
    this.mesh = this.createMesh(capacity);
  }

  /** The image atlas the cubes' artifact faces sample. */
  setImageAtlas(texture: InstanceType<Three['Texture']>): void {
    this.atlasUniform.value = texture;
  }

  /** Puts images on cubes: each id's rect in the atlas; a cube left out shows its colour. */
  setImages(rects: ReadonlyMap<string, AtlasRect>): void {
    this.images = new Map(rects);
    this.writeImages();
  }

  /** The atlas rect cube `id` shows, or undefined; for tests. */
  imageOf(id: string): AtlasRect | undefined {
    return this.images.get(id);
  }

  /** Timing for the next setLayout(): a first set can rain in slower than an update. */
  setTiming(timing: MotionTiming): void {
    this.timing = timing;
  }

  /** How many cubes are drawn, the ones still leaving included. */
  get count(): number {
    return this.ids.length;
  }

  /** Every cube's pose at `now`, leaving ones included. */
  posesAt(now: number): Map<string, CubePose> {
    const poses = new Map<string, CubePose>();
    for (const [id, track] of this.tracks) {
      poses.set(id, poseAt(track, now));
    }
    return poses;
  }

  /** The layout the cubes are heading for, leaving ones excluded. */
  targets(): Map<string, CubeTarget> {
    const out = new Map<string, CubeTarget>();
    for (const [id, track] of this.tracks) {
      if (track.kind !== 'leave') {
        out.set(id, { x: track.to.x, z: track.to.z, size: track.to.size });
      }
    }
    return out;
  }

  /** Moves the field to `next`, starting at `now`; `colors` holds every cube's colour in it. */
  setLayout(next: ReadonlyMap<string, CubeTarget>, colors: ReadonlyMap<string, Rgb>, now: number): void {
    this.tracks = planMotion(this.posesAt(now), next, now, this.timing);
    for (const [id, c] of colors) {
      this.colors.set(id, c);
    }
    this.ids = [...this.tracks.keys()];
    if (this.ids.length > this.mesh.instanceMatrix.count) {
      // Room for the growth of a busy mempool without a rebuild per update.
      this.group.remove(this.mesh);
      this.mesh.dispose();
      const capacity = Math.ceil(this.ids.length * 1.5);
      this.imageAttr = this.createImageAttr(capacity);
      this.mesh = this.createMesh(capacity);
    }
    this.mesh.count = this.ids.length;
    this.writeColors();
    this.writePoses(now);
  }

  /** New colours for the cubes on screen, without moving them (a filter changed). */
  setColors(colors: ReadonlyMap<string, Rgb>): void {
    for (const [id, c] of colors) {
      if (this.colors.has(id)) this.colors.set(id, c);
    }
    this.writeColors();
  }

  /**
   * Lightens cube `id` as the one under the pointer, as the 2D drawing
   * lightens its hovered square; null lightens none.
   */
  setHighlight(id: string | null): void {
    if (id === this.highlighted) return;
    const before = this.highlighted;
    this.highlighted = id;
    // Only the two cubes that changed are written and sent to the GPU.
    const attr = this.mesh.instanceColor;
    attr?.clearUpdateRanges();
    for (const which of [before, id]) {
      const i = which === null ? -1 : this.ids.indexOf(which);
      if (i < 0) continue;
      this.writeColorAt(i);
      attr?.addUpdateRange(i * 3, 3);
    }
    if (attr) attr.needsUpdate = true;
  }

  /** The cube a ray from the camera meets first, or null. */
  pick(raycaster: InstanceType<Three['Raycaster']>): string | null {
    if (this.boundsDirty) {
      // The mesh's bounding sphere is what the raycast tests first; the
      // cubes moved since it was taken.
      this.mesh.computeBoundingSphere();
      this.mesh.computeBoundingBox();
      this.boundsDirty = false;
    }
    const hits = raycaster.intersectObject(this.mesh, false);
    for (const hit of hits) {
      const id = hit.instanceId === undefined ? undefined : this.ids[hit.instanceId];
      // A cube on its way out is no longer part of the block.
      if (id !== undefined && this.tracks.get(id)?.kind !== 'leave') return id;
    }
    return null;
  }

  /**
   * Writes every cube's pose for `now` and drops the cubes that have left.
   * Returns whether anything is still in motion.
   */
  update(now: number): boolean {
    let moving = false;
    let gone = false;
    let arrived = false;
    for (const [id, track] of this.tracks) {
      if (track.kind === 'rest') continue;
      if (!trackDone(track, now)) {
        moving = true;
      } else if (track.kind === 'leave') {
        this.tracks.delete(id);
        this.colors.delete(id);
        gone = true;
      } else {
        this.tracks.set(id, { kind: 'rest', from: track.to, to: track.to, start: now, duration: 0 });
        arrived = true;
      }
    }
    if (gone) {
      this.ids = [...this.tracks.keys()];
      this.mesh.count = this.ids.length;
      if (this.highlighted !== null && !this.tracks.has(this.highlighted)) this.highlighted = null;
      this.writeColors();
    }
    // A cube that arrived this frame still needs its final pose written.
    if (moving || gone || arrived) {
      this.writePoses(now);
    }
    return moving;
  }

  /** The colour cube `id` is given, before any highlight; for tests. */
  colorOf(id: string): Rgb | undefined {
    return this.colors.get(id);
  }

  /** Which cube instance `index` (from a raycast) stands for. */
  idAt(index: number): string | undefined {
    return this.ids[index];
  }

  /** The mesh, for raycasting. */
  get instances(): InstanceType<Three['InstancedMesh']> {
    return this.mesh;
  }

  dispose(): void {
    this.mesh.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }

  private writeColors(): void {
    for (let i = 0; i < this.ids.length; i++) this.writeColorAt(i);
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.clearUpdateRanges();
      this.mesh.instanceColor.needsUpdate = true;
    }
    // The instances were renumbered with the colours: the images follow.
    this.writeImages();
  }

  private writeColorAt(i: number): void {
    const id = this.ids[i];
    const c = this.colors.get(id) ?? [1, 1, 1];
    const k = id === this.highlighted ? HIGHLIGHT_LIFT : 1;
    this.color.setRGB(Math.min(1, c[0] * k + (k - 1) * 0.15), Math.min(1, c[1] * k + (k - 1) * 0.15), Math.min(1, c[2] * k + (k - 1) * 0.15));
    this.mesh.setColorAt(i, this.color);
  }

  private writeImages(): void {
    const a = this.imageAttr.array as Float32Array;
    for (let i = 0; i < this.ids.length; i++) {
      const r = this.images.get(this.ids[i]);
      a[i * 4] = r?.u ?? 0;
      a[i * 4 + 1] = r?.v ?? 0;
      a[i * 4 + 2] = r?.size ?? 0;
      a[i * 4 + 3] = r ? 1 : 0;
    }
    this.imageAttr.needsUpdate = true;
  }

  private createImageAttr(capacity: number): InstanceType<Three['InstancedBufferAttribute']> {
    const attr = new this.THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    attr.setUsage(this.THREE.DynamicDrawUsage);
    this.geometry.setAttribute('aImg', attr);
    return attr;
  }

  /**
   * The cubes' material samples the image atlas on the artifact face (+Z,
   * the face the walk starts looking at and the left face of the iso view)
   * of every cube whose `aImg.w` is 1, under the same light as the cube, as
   * the 2D drawing's shader puts an image on its square.
   */
  private addImageShader(): void {
    const atlas = this.atlasUniform;
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms['uAtlas'] = atlas;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 aImg;\nvarying vec2 vImgUv;\nvarying float vImg;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvImg = aImg.w * step(0.5, normal.z);\nvImgUv = aImg.xy + uv * aImg.z;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uAtlas;\nvarying vec2 vImgUv;\nvarying float vImg;')
        .replace('#include <color_fragment>', '#include <color_fragment>\nif (vImg > 0.5) { vec4 img = texture2D(uAtlas, vImgUv); diffuseColor.rgb = mix(diffuseColor.rgb, img.rgb, img.a); }');
    };
    // One program whether an atlas is set or not: the uniform starts empty and samples black at alpha 0 until it is.
    this.material.customProgramCacheKey = () => 'cube-field-images';
  }

  /**
   * Where cube `id` is drawn at `now`, in field coordinates: the corner it
   * stands on and its edge; null when it is not in the field or on its way out.
   */
  boxOf(id: string, now: number): CubeBoxNow | null {
    const track = this.tracks.get(id);
    if (!track || track.kind === 'leave') return null;
    return drawnBox(poseAt(track, now));
  }

  /** Every cube's drawn box at `now`, the ones on their way out excluded. */
  boxesAt(now: number): Map<string, CubeBoxNow> {
    const out = new Map<string, CubeBoxNow>();
    for (const [id, track] of this.tracks) {
      if (track.kind !== 'leave') out.set(id, drawnBox(poseAt(track, now)));
    }
    return out;
  }

  private writePoses(now: number): void {
    this.boundsDirty = true;
    for (let i = 0; i < this.ids.length; i++) {
      const track = this.tracks.get(this.ids[i]);
      if (!track) continue;
      const box = drawnBox(poseAt(track, now));
      this.position.set(box.x, box.y, box.z);
      // Zero scale makes a degenerate matrix; a hair above it draws nothing visible.
      const s = Math.max(box.edge, 1e-4);
      this.scale.set(s, s, s);
      this.matrix.compose(this.position, this.rotation, this.scale);
      this.mesh.setMatrixAt(i, this.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  private createMesh(capacity: number): InstanceType<Three['InstancedMesh']> {
    const mesh = new this.THREE.InstancedMesh(this.geometry, this.material, capacity);
    mesh.instanceMatrix.setUsage(this.THREE.DynamicDrawUsage);
    // The bounding sphere is computed once and would not follow the cubes.
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.count = 0;
    this.group.add(mesh);
    return mesh;
  }
}
