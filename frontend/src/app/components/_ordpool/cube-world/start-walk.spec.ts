import { skylineSpawnZ } from './start-walk';
import { EYE_Y, FOV_WALK } from './walk-controller';

describe('skylineSpawnZ', () => {
  it('puts the top of the tallest front cube at two thirds of the upper half of the view', () => {
    const depth = 40;
    // A slot of 20.5 holds a cube with a side of 20 (half a unit is street), its front face at 39.5 - 20 = 19.5.
    const z = skylineSpawnZ([{ position: { x: 10, y: 19.5 }, size: 20.5 }], depth);
    const elevation = Math.atan((20 - EYE_Y) / (z - 19.5)) * 180 / Math.PI;
    expect(elevation).toBeCloseTo(FOV_WALK / 3, 9);
  });

  it('keeps two units of floor in front of a field with nothing tall in it', () => {
    expect(skylineSpawnZ([], 40)).toBe(22);
  });
});
