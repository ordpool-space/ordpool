import type { Object3D } from 'three';
import { FOV_WALK, EYE_Y, PLAYER_HEIGHT, WALK_FOLLOW, WalkController, WalkOptions } from './walk-controller';
import { WalkFigureSlot } from './walk-figure';
import type { WalkOverlayComponent } from './walk-overlay.component';
import { spawnZ } from './walk-physics';

type Three = typeof import('three');

/** What a view gives its walk to stand in. */
export interface WalkStage {
  scene: Object3D;
  canvas: HTMLCanvasElement;
  overlay: WalkOverlayComponent;
  /** Called whenever the walker's figure moved: its shadow has to be drawn again. */
  figureMoved: () => void;
  /** The view's teardown list; the walk and its figure add themselves. */
  undo: (() => void)[];
}

/** The walk through a view's cubes, and the walker seen from behind: a figure of grid lines in the brand orange. */
export function startWalk(
  THREE: Three,
  Capsule: ConstructorParameters<typeof WalkController>[1],
  stage: WalkStage,
  options: Omit<WalkOptions, 'follow'>,
): { walk: WalkController; figure: WalkFigureSlot } {
  const { overlay, undo } = stage;
  const walk = new WalkController(THREE, Capsule, {
    classHost: overlay.root.nativeElement,
    canvas: stage.canvas,
    joyZoneLeft: overlay.joyZoneL.nativeElement,
    joyZoneRight: overlay.joyZoneR.nativeElement,
    jumpButton: overlay.jumpBtn.nativeElement,
  }, { ...options, follow: WALK_FOLLOW });
  undo.push(() => walk.dispose());
  const figure = new WalkFigureSlot(THREE, stage.scene, walk, PLAYER_HEIGHT, '#FF9900', undefined, stage.figureMoved);
  undo.push(() => figure.dispose());
  return { walk, figure };
}

/**
 * Where the walk starts in front of a field centred on the origin: back far
 * enough that no cube top rises above two thirds of the upper half of the
 * walk's field of view, so the walk opens on the skyline instead of on the
 * side of whatever cube stands at the front.
 */
export function skylineSpawnZ(slots: Parameters<typeof spawnZ>[0], depth: number): number {
  const maxElevation = (FOV_WALK / 2) * (Math.PI / 180) * (2 / 3);
  return spawnZ(slots, depth, EYE_Y, maxElevation, 2);
}
