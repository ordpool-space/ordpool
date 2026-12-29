import * as QRCode from 'qrcode';
import { CubeBoxNow } from './cube-field';
import { CatPixels, CubeCat } from './cube-cat';
import { FACE_ROLES, FaceRole, FaceTx, factRows, feeRateOf, flowSides, mayCarryArtifact } from './cube-face-content';
import { ArtifactArt, paintArtifact, paintFacts, paintFee, paintFlow, paintQr } from './cube-face-painter';

type Three = typeof import('three');
type Mesh = InstanceType<Three['Mesh']>;
type Texture = InstanceType<Three['CanvasTexture']>;
type Material = InstanceType<Three['MeshBasicMaterial']>;

/** A dressed cube keeps its faces while it spans at least this part of the share that dressed it: no flicker at the edge. */
const KEEP = 0.75;
/** A dressed or detailed cube counts this much more when ranking, so two cubes of near equal weight do not swap. */
const STICK = 1.3;
/** Loaded transactions kept for cubes that are no longer dressed, the most recent first. */
const DETAIL_CACHE = 32;

/**
 * How far the faces reach, by how large a cube appears: only cubes that
 * fill enough of the view carry faces; the rest stay the plain coloured
 * instances, which cost nothing extra.
 */
export interface FaceReach {
  /** A cube carries faces when its edge spans at least this share of the view's height. */
  minShare: number;
  /** At most this many cubes carry faces at a time, the largest on screen first. */
  max: number;
  /** The largest this many of them also load their full transaction: the artifact and the flow. */
  detailMax: number;
  /** Texture edge in pixels for summary faces; detailed faces are drawn at twice it. */
  px: number;
}

/** Where the camera is and looks, in field coordinates, and its vertical field of view in degrees. */
export interface FaceView {
  eye: { x: number; y: number; z: number };
  dir: { x: number; y: number; z: number };
  fov: number;
  /** Width over height of the view. */
  aspect: number;
}

/** What loading a cube's full transaction gives its faces. */
export interface FaceDetail {
  /** Input values (the coinbase has none) and output values, in sats. */
  flow: { inputs: number[]; outputs: number[] };
  /** The artifact to show, or null when there is none to draw. */
  artifact: ArtifactArt | null;
  /** The address of the artifact's live page, for a cube right in front of the reader; null when it has none. */
  page: string | null;
  /** The cat the transaction mints, which stands on the cube's top; null when it mints none. */
  cat: CatPixels | null;
}

/** What the faces need from the view that holds the cubes. */
export interface FaceHost {
  /** The cube's transaction as the block summary has it; null for a cube without one (the coinbase placeholder). */
  tx(id: string): FaceTx | null;
  /** The block's height, null for a block not yet mined; decides which artifacts can exist. */
  height(): number | null;
  /** The network the block belongs to, as StateService names it ('' is mainnet). */
  network(): string;
  /** The cube's colour (linear RGB), for the QR code's modules. */
  color(id: string): readonly [number, number, number] | undefined;
  /** A fee rate in sat/vB, as the reader's rate unit shows it: [number, unit]. */
  rate(satPerVb: number): [string, string];
  /** A sat amount in the reader's currency, at the rate the page around the cubes uses; null without one. */
  fiat(sats: number): string | null;
  /** Calls `changed` whenever `fiat` answers differently; returns the way to stop. */
  watchFiat(changed: () => void): () => void;
  /** The page a QR code leads to. */
  url(txid: string): string;
  /**
   * Loads the full transaction and what to draw of it; `artifacts` false
   * when its flags promise none that can exist at this height, so it is not
   * parsed for one.
   */
  detail(txid: string, artifacts: boolean): Promise<FaceDetail>;
  /** Font family for the faces. */
  font: string;
  /** Called when a face changed and the view needs drawing again. */
  changed(): void;
}

/** A cube that may carry faces: its id, drawn box, and the share of the view's height its edge spans. */
export interface Candidate {
  id: string;
  box: CubeBoxNow;
  share: number;
  /** How much it matters: its share, weighted towards the middle of the view, where the reader looks. */
  weight: number;
}

/**
 * The cubes in view that may carry faces, the largest near the middle of the
 * view first: those in front of the camera whose edge spans at least
 * `minShare` of the view's height (measured to the box's nearest point, so a
 * big cube counts from its near side), or `minShare * KEEP` for a cube in
 * `kept`, which also ranks higher by STICK. The cube the reader points at
 * (`pointed`) comes first whatever its size.
 */
export function prominentCubes(boxes: ReadonlyMap<string, CubeBoxNow>, view: FaceView, minShare: number, kept: ReadonlySet<string> = new Set(), pointed: string | null = null): Candidate[] {
  const { eye, dir } = view;
  const tanV = Math.tan((view.fov * Math.PI) / 360);
  const span = 2 * tanV;
  // The cone around the view direction that holds the whole view (its corners).
  const halfCone = Math.atan(tanV * Math.hypot(1, view.aspect));
  const out: Candidate[] = [];
  for (const [id, box] of boxes) {
    const h = box.edge / 2;
    const cx = box.x + h - eye.x;
    const cy = box.y + h - eye.y;
    const cz = box.z + h - eye.z;
    const toCentre = Math.hypot(cx, cy, cz);
    let angle = 0;
    // Outside the view: the angle to the centre, less what the box's half
    // diagonal subtends, is beyond the view's cone.
    if (toCentre > h * 1.8) {
      angle = Math.acos(Math.max(-1, Math.min(1, (cx * dir.x + cy * dir.y + cz * dir.z) / toCentre)));
      if (angle - Math.asin(Math.min(1, (h * 1.74) / toCentre)) > halfCone) continue;
    }
    const dx = Math.max(box.x - eye.x, 0, eye.x - (box.x + box.edge));
    const dy = Math.max(box.y - eye.y, 0, eye.y - (box.y + box.edge));
    const dz = Math.max(box.z - eye.z, 0, eye.z - (box.z + box.edge));
    const dist = Math.max(Math.hypot(dx, dy, dz), 1e-3);
    const share = box.edge / (dist * span);
    const keep = kept.has(id);
    if (id !== pointed && share < minShare * (keep ? KEEP : 1)) continue;
    const weight = share * (0.3 + 0.7 * Math.max(0, 1 - angle / halfCone)) * (keep ? STICK : 1);
    out.push({ id, box, share, weight });
  }
  out.sort((a, b) => Number(b.id === pointed) - Number(a.id === pointed) || b.weight - a.weight);
  return out;
}

/** One dressed cube: its face shell, a material per face, and how its faces are drawn. */
interface Dressing {
  mesh: Mesh;
  /** In FACE_ROLES order; a face without a drawing shows the shared hidden material. */
  materials: Material[];
  px: number;
  /** Whether the full transaction has been drawn in. */
  detailed: boolean;
}

/**
 * The faces of the cubes that fill the view, as a level of detail over a
 * field: far cubes stay plain, large ones on screen get their fee, facts and
 * QR code from the block summary, and the largest few load their full
 * transaction for the artifact, the flow and a minted cat. Faces are a box a
 * hair larger than the cube with one canvas texture per face, unlit, so the
 * drawing stays legible on every side; every face but the artifact is
 * transparent and lets the cube's colour show. A transaction without an
 * artifact shows its flow on that side as well.
 *
 * Nothing here renders an iframe or the DOM (CubeFrames does, for the nearest
 * one or two), only a bounded number of cubes is
 * dressed at once, and a cube keeps its faces and resolution until it is
 * clearly out of reach, so moving the camera does not repaint at the edges.
 */
export class CubeFaces {
  readonly group: InstanceType<Three['Group']>;
  private readonly geometry: InstanceType<Three['BoxGeometry']>;
  private readonly hidden: Material;
  private readonly dressed = new Map<string, Dressing>();
  private readonly pending = new Set<string>();
  /** Loaded transactions by cube, least recently used first. */
  private readonly details = new Map<string, FaceDetail | null>();
  private readonly cats = new Map<string, CubeCat>();
  private readonly boxes = new Map<string, CubeBoxNow>();
  private ranked: Candidate[] = [];
  private disposed = false;
  private readonly unwatchFiat: () => void;

  constructor(private readonly THREE: Three, private readonly host: FaceHost, private reach: FaceReach) {
    this.group = new THREE.Group();
    this.group.name = 'cube-faces';
    this.geometry = new THREE.BoxGeometry(1, 1, 1);
    this.geometry.translate(0.5, 0.5, 0.5);
    this.hidden = new THREE.MeshBasicMaterial({ visible: false });
    this.unwatchFiat = host.watchFiat(() => this.reprice());
  }

  /** The dressed cubes, whether each loaded its full transaction, its artifact, what the side for it is drawn with, and whether a cat stands on it; for tests. */
  get state(): Array<{ id: string; detailed: boolean; artifact: string | null; front: 'artifact' | 'flow' | null; cat: boolean }> {
    return [...this.dressed.keys()].map((id) => {
      const art = this.details.get(id)?.artifact;
      const what = !art ? null : art.kind === 'image' ? `image ${art.width}x${art.height}` : art.kind === 'newspaper' ? `newspaper ${art.date}` : `${art.kind} ${art.title}`;
      const dressing = this.dressed.get(id);
      const side = dressing?.materials[FACE_ROLES.indexOf('artifact')];
      const front = !side || side === this.hidden ? null : side.transparent ? 'flow' : 'artifact';
      return { id, detailed: dressing?.detailed ?? false, artifact: what, front, cat: this.cats.has(id) };
    });
  }

  /** How far the faces reach from here on (the quality ladder); the next choice applies it. */
  setReach(reach: FaceReach): void {
    this.reach = reach;
  }

  /** The dressed cubes as last chosen, the most prominent first. */
  get prominent(): readonly Candidate[] {
    return this.ranked;
  }

  /** The address of cube `id`'s live page, once its transaction is loaded; null without one. */
  pageOf(id: string): string | null {
    return this.details.get(id)?.page ?? null;
  }

  /** Whether only the live page shows cube `id`'s artifact: its drawing is a mere label. */
  needsPage(id: string): boolean {
    const detail = this.details.get(id);
    return !!detail?.page && detail.artifact?.kind === 'label';
  }

  /** How many cats stand on cubes now; for tests. */
  get catCount(): number {
    return this.cats.size;
  }

  /**
   * Chooses the cubes to dress from `view` and dresses or undresses them.
   * `boxes` is where every cube stands once it rests, `boxOf` where one is
   * drawn now, `pointed` the cube the reader points at: it is dressed and
   * loaded in full whatever its size.
   *
   * A cube is judged by where it comes to rest: on its way down it passes
   * near the camera, and dressed there it would keep its faces, or not,
   * depending on whether a choice fell into that moment. A dressed cube that
   * glides out of reach keeps its faces while it still fills enough of the view.
   */
  update(boxes: ReadonlyMap<string, CubeBoxNow>, boxOf: (id: string) => CubeBoxNow | null, view: FaceView, pointed: string | null = null): void {
    if (this.disposed) return;
    const { minShare } = this.reach;
    const dressed = new Set(this.dressed.keys());
    const resting = prominentCubes(boxes, view, minShare, dressed, pointed);
    const chosen = new Set(resting.map((c) => c.id));
    const leaving = new Map<string, CubeBoxNow>();
    for (const id of dressed) {
      const box = chosen.has(id) || !boxes.has(id) ? null : boxOf(id);
      if (box) leaving.set(id, box);
    }
    const ranked = [...resting, ...prominentCubes(leaving, view, minShare, dressed)]
      .map((c) => ({ ...c, box: boxOf(c.id) ?? c.box }))
      .filter((c) => this.host.tx(c.id) !== null)
      .slice(0, this.reach.max);
    this.ranked = ranked;
    const keep = new Set(ranked.map((c) => c.id));
    let changed = false;
    for (const id of [...this.dressed.keys()]) {
      if (!keep.has(id)) {
        this.undress(id);
        changed = true;
      }
    }
    ranked.forEach((c, i) => {
      // Never back to the summary while dressed: the detail stays drawn.
      const detail = i < this.reach.detailMax || (this.dressed.get(c.id)?.detailed ?? false);
      changed = this.dress(c.id, detail) || changed;
      this.place(c.id, c.box);
      if (detail) this.load(c.id);
    });
    if (changed) this.host.changed();
  }

  /** Moves the dressed cubes with their cubes (the field is moving). `boxOf` gives a cube's drawn box now. */
  follow(boxOf: (id: string) => CubeBoxNow | null): void {
    for (const id of this.dressed.keys()) {
      const box = boxOf(id);
      if (box) this.place(id, box);
    }
  }

  /** The cubes' colours changed: only the QR codes carry them. */
  recolor(): void {
    for (const [id, d] of this.dressed) this.repaint(id, d, ['qr']);
    this.host.changed();
  }

  /** The rate changed: only the facts carry amounts. */
  private reprice(): void {
    for (const [id, d] of this.dressed) this.repaint(id, d, ['facts']);
    this.host.changed();
  }

  /**
   * Turns the cats by `dt` seconds. Returns whether any cat moved, so the
   * view and its shadows need drawing again.
   */
  animate(dt: number): boolean {
    for (const [id, cat] of this.cats) {
      cat.step(dt);
      const box = this.boxes.get(id);
      if (box) cat.place(box.x, box.y, box.z, box.edge);
    }
    return this.cats.size > 0;
  }

  /** Drops every face and every loaded transaction (another block). */
  clear(): void {
    for (const id of [...this.dressed.keys()]) this.undress(id);
    this.details.clear();
    this.host.changed();
  }

  dispose(): void {
    this.disposed = true;
    this.unwatchFiat();
    for (const id of [...this.dressed.keys()]) this.undress(id);
    this.details.clear();
    this.geometry.dispose();
    this.hidden.dispose();
    this.group.removeFromParent();
  }

  /** Dresses cube `id` at the resolution its tier asks for. Returns whether anything was painted. */
  private dress(id: string, detail: boolean): boolean {
    const px = detail ? this.reach.px * 2 : this.reach.px;
    const now = this.dressed.get(id);
    if (now && now.px >= px) return false;
    if (now) {
      // Up to the detail resolution: every face again, sharper.
      now.px = px;
      this.repaint(id, now, FACE_ROLES.filter((r): r is FaceRole => r !== null));
      return true;
    }
    const materials = FACE_ROLES.map(() => this.hidden);
    const mesh = new this.THREE.Mesh(this.geometry, materials);
    mesh.name = `faces:${id}`;
    mesh.renderOrder = 1;
    this.group.add(mesh);
    const d: Dressing = { mesh, materials, px, detailed: false };
    this.dressed.set(id, d);
    this.repaint(id, d, FACE_ROLES.filter((r): r is FaceRole => r !== null));
    this.drawDetail(id, d);
    return true;
  }

  /** Paints `roles` of cube `id` afresh, each into its own face material. */
  private repaint(id: string, d: Dressing, roles: readonly FaceRole[]): void {
    const tx = this.host.tx(id);
    if (!tx) return;
    for (const role of roles) {
      const i = FACE_ROLES.indexOf(role);
      const canvas = this.paint(id, tx, role, d.px);
      const old = d.materials[i];
      if (!canvas) {
        if (old !== this.hidden) {
          old.map?.dispose();
          old.dispose();
          d.materials[i] = this.hidden;
        }
        continue;
      }
      // Only an artifact covers the cube's colour; its side is repainted once the transaction is loaded.
      const opaque = role === 'artifact' && !!this.details.get(id)?.artifact;
      const t = new this.THREE.CanvasTexture(canvas);
      t.anisotropy = 4;
      if (old !== this.hidden) {
        old.map?.dispose();
        old.map = t;
        old.transparent = !opaque;
        old.depthWrite = opaque;
        old.needsUpdate = true;
      } else {
        d.materials[i] = new this.THREE.MeshBasicMaterial({ map: t, transparent: !opaque, depthWrite: opaque });
      }
    }
    d.mesh.material = d.materials;
  }

  private paint(id: string, tx: FaceTx, role: FaceRole, px: number): HTMLCanvasElement | null {
    const { font } = this.host;
    const detail = this.details.get(id);
    switch (role) {
      case 'fee': {
        const [rate, unit] = this.host.rate(feeRateOf(tx));
        return paintFee(px, font, rate, unit);
      }
      case 'facts':
        return paintFacts(px, font, factRows(tx, this.host.height(), this.host.network(), (sats) => this.host.fiat(sats)));
      case 'flow':
        return paintFlow(px, font, detail ? flowSides(detail.flow.inputs, detail.flow.outputs) : null);
      case 'qr': {
        const color = this.host.color(id) ?? [1, 0.6, 0];
        const qr = QRCode.create(this.host.url(tx.txid), { errorCorrectionLevel: 'M' });
        return paintQr(px, { size: qr.modules.size, get: (r, c) => !!qr.modules.get(r, c) }, color);
      }
      case 'artifact':
        if (detail?.artifact) return paintArtifact(px, font, detail.artifact);
        // Nothing to show: the walk looks at this side first, so it tells the flow too.
        return detail ? paintFlow(px, font, flowSides(detail.flow.inputs, detail.flow.outputs)) : null;
    }
  }

  /** Loads cube `id`'s full transaction once, then draws it in if the cube is still dressed. */
  private load(id: string): void {
    if (this.details.has(id)) {
      // Most recently used: to the end of the cache.
      const d = this.details.get(id) ?? null;
      this.details.delete(id);
      this.details.set(id, d);
      return;
    }
    if (this.pending.has(id)) return;
    const tx = this.host.tx(id);
    if (!tx) return;
    this.pending.add(id);
    this.host.detail(tx.txid, mayCarryArtifact(tx.flags, this.host.height(), this.host.network())).then(
      (d) => d,
      // No detail (the transaction could not be loaded): the faces stay as the summary draws them.
      () => null,
    ).then((d) => {
      this.pending.delete(id);
      if (this.disposed) return;
      this.details.set(id, d);
      while (this.details.size > DETAIL_CACHE) {
        const oldest = this.details.keys().next().value as string;
        if (this.dressed.has(oldest)) break;
        this.details.delete(oldest);
      }
      const dressing = this.dressed.get(id);
      if (dressing) {
        this.drawDetail(id, dressing);
        this.host.changed();
      }
    });
  }

  /** Draws a loaded transaction into a dressed cube: the flow, the artifact, the cat on top. */
  private drawDetail(id: string, d: Dressing): void {
    const detail = this.details.get(id);
    if (detail === undefined || d.detailed) return;
    d.detailed = true;
    this.repaint(id, d, ['flow', 'artifact']);
    if (detail?.cat && !this.cats.has(id)) {
      const cat = new CubeCat(this.THREE, detail.cat);
      this.cats.set(id, cat);
      this.group.add(cat.root);
      const box = this.boxes.get(id);
      if (box) cat.place(box.x, box.y, box.z, box.edge);
    }
  }

  private place(id: string, box: CubeBoxNow): void {
    this.boxes.set(id, box);
    const d = this.dressed.get(id);
    if (d) {
      // A hair outside the cube, so the faces never fight its surface for depth.
      const grow = Math.max(box.edge * 0.004, 0.002);
      d.mesh.position.set(box.x - grow, box.y - grow, box.z - grow);
      const s = box.edge + 2 * grow;
      d.mesh.scale.set(s, s, s);
    }
    this.cats.get(id)?.place(box.x, box.y, box.z, box.edge);
  }

  private undress(id: string): void {
    const d = this.dressed.get(id);
    if (d) {
      for (const m of d.materials) {
        if (m === this.hidden) continue;
        m.map?.dispose();
        m.dispose();
      }
      d.mesh.removeFromParent();
      this.dressed.delete(id);
    }
    this.cats.get(id)?.dispose();
    this.cats.delete(id);
    this.boxes.delete(id);
  }
}
