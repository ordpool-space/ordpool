import { BACKOFF_SECONDS, CAP_STEPS, COOLDOWN_SECONDS, DeviceHints, DOWN_SECONDS, Governor, guessTier, LADDER, loadQuality, QUALITY_KEY, saveQuality, STABLE_SECONDS, startRung, tierOf, TIER_RUNGS, UP_SECONDS } from './cube-quality';

/** Feeds the governor `seconds` of frames at `fps`, each with `busy` (share of the frame) of own work; returns the rungs it switched to. */
function run(governor: Governor, seconds: number, fps: number | ((rung: number) => number), busy = 0.2): number[] {
  const switched: number[] = [];
  for (let t = 0; t < seconds;) {
    const rate = typeof fps === 'number' ? fps : fps(governor.rung);
    const dt = 1 / rate;
    const next = governor.sample(dt, dt * busy);
    if (next !== null) switched.push(next);
    t += dt;
  }
  return switched;
}

/** The ladder, the start guess and the governor, after SolarTournament's quality.test.ts. */
describe('cube quality ladder', () => {
  it('only ever gets cheaper from rung to rung, and every rung changes something', () => {
    for (let i = 1; i < LADDER.length; i++) {
      const [above, below] = [LADDER[i - 1], LADDER[i]];
      expect(below.pixelRatio).toBeLessThanOrEqual(above.pixelRatio);
      expect(below.shadows).toBeLessThanOrEqual(above.shadows);
      expect(below.faces).toBeLessThanOrEqual(above.faces);
      expect(below.details).toBeLessThanOrEqual(above.details);
      expect(below.facePx).toBeLessThanOrEqual(above.facePx);
      if (!above.refined) expect(below.refined).toBe(false);
      if (!above.cats) expect(below.cats).toBe(false);
      expect(JSON.stringify(below)).not.toBe(JSON.stringify(above));
    }
  });

  it('starts at the full picture and ends without shadows at three quarters of a pixel per CSS pixel', () => {
    expect(LADDER[0]).toEqual({ pixelRatio: 2, refined: true, shadows: 2048, faces: 24, details: 6, facePx: 128, pages: 2, cats: true });
    expect(LADDER[LADDER.length - 1]).toEqual({ pixelRatio: 0.75, refined: false, shadows: 0, faces: 6, details: 2, facePx: 96, pages: 0, cats: false });
  });

  it('has the tiers as presets on it', () => {
    for (const [tier, rung] of Object.entries(TIER_RUNGS)) expect(tierOf(rung)).toBe(tier);
    expect(TIER_RUNGS.low).toBeLessThan(LADDER.length);
  });
});

describe('cube quality: the device guess and the stored choice', () => {
  const desktop: DeviceHints = { renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)', touch: false, cores: 10, memory: 8 };

  it('starts a desktop with a GPU high, a software renderer and a phone low, a small machine or an Intel iGPU medium', () => {
    expect(guessTier(desktop)).toBe('high');
    expect(guessTier({ ...desktop, renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)), SwiftShader driver)' })).toBe('low');
    expect(guessTier({ renderer: 'Mali-G715', touch: true, cores: 9, memory: 8 })).toBe('low');
    expect(guessTier({ ...desktop, cores: 4 })).toBe('medium');
    expect(guessTier({ ...desktop, renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)' })).toBe('medium');
  });

  it('starts on a pinned tier, else the rung last found smooth, else the guess', () => {
    expect(startRung({ choice: 'medium', rung: 9 }, desktop)).toBe(TIER_RUNGS.medium);
    expect(startRung({ choice: 'auto', rung: 5 }, desktop)).toBe(5);
    expect(startRung({ choice: 'auto' }, { ...desktop, touch: true })).toBe(TIER_RUNGS.low);
  });

  it('keeps the choice in the browser and ignores what is not one', () => {
    localStorage.removeItem(QUALITY_KEY);
    expect(loadQuality()).toEqual({ choice: 'auto', rung: undefined });
    saveQuality({ choice: 'auto', rung: 4 });
    expect(loadQuality()).toEqual({ choice: 'auto', rung: 4 });
    localStorage.setItem(QUALITY_KEY, JSON.stringify({ choice: 'ultra', rung: 99 }));
    expect(loadQuality()).toEqual({ choice: 'auto', rung: undefined });
    localStorage.removeItem(QUALITY_KEY);
  });
});

describe('cube quality governor', () => {
  it('steps down a rung after a stretch below the target frame rate, not before', () => {
    const governor = new Governor(0);
    expect(run(governor, COOLDOWN_SECONDS + DOWN_SECONDS * 0.9, 30)).toEqual([]);
    expect(run(governor, DOWN_SECONDS * 0.2, 30)).toEqual([1]);
  });

  it('waits out its cooldown after a change before it steps again', () => {
    const governor = new Governor(0);
    run(governor, COOLDOWN_SECONDS + DOWN_SECONDS + 0.1, 30);
    expect(governor.rung).toBe(1);
    expect(run(governor, COOLDOWN_SECONDS + DOWN_SECONDS * 0.9, 30)).toEqual([]);
    expect(run(governor, DOWN_SECONDS * 0.2, 30)).toEqual([2]);
  });

  it('steps down to the last rung while the device cannot keep up', () => {
    const busy = new Governor(0);
    run(busy, 600, 20, 0.9);
    expect(busy.rung).toBe(LADDER.length - 1);
  });

  it('ignores stalls longer than a quarter second', () => {
    const governor = new Governor(0);
    run(governor, COOLDOWN_SECONDS, 60);
    expect(run(governor, 30, 2)).toEqual([]);
    expect(governor.rung).toBe(0);
  });

  it('takes a screen capped at 30 Hz for the screen, not for a slow device', () => {
    const governor = new Governor(0);
    const stable: number[] = [];
    governor.stable = (rung) => stable.push(rung);
    const switched = run(governor, 600, 30, 0.25);
    expect(switched).toEqual([...Array.from({ length: CAP_STEPS }, (_, i) => 1 + i), 0]);
    expect(governor.rung).toBe(0);
    expect(governor.cap).toBeCloseTo(30, 0);
    expect(stable).toEqual([]);
  });

  it('steps up a rung after a long smooth stretch with headroom, not without', () => {
    const smooth = new Governor(5);
    expect(run(smooth, COOLDOWN_SECONDS + UP_SECONDS * 0.9, 60)).toEqual([]);
    expect(run(smooth, UP_SECONDS * 0.3, 60)).toEqual([4]);
    const busy = new Governor(5);
    expect(run(busy, COOLDOWN_SECONDS + UP_SECONDS * 4, 60, 0.9)).toEqual([]);
  });

  it('does not seesaw between a rung that is too slow and the one below it', () => {
    const fps = (rung: number) => (rung < 4 ? 40 : 60);
    const again = new Governor(3);
    run(again, COOLDOWN_SECONDS + DOWN_SECONDS + 0.1, fps);
    expect(again.rung).toBe(4);
    expect(run(again, BACKOFF_SECONDS - 1, fps)).toEqual([]);
    const governor = new Governor(3);
    const switched = run(governor, 600, fps);
    expect(switched.filter((rung) => rung === 3).length).toBeLessThanOrEqual(Math.ceil(Math.log2(600 / BACKOFF_SECONDS)));
  });

  it("names the rung that held long enough as the device's", () => {
    const governor = new Governor(5);
    const stable: number[] = [];
    governor.stable = (rung) => stable.push(rung);
    run(governor, COOLDOWN_SECONDS + STABLE_SECONDS + 1, 52);
    expect(stable).toEqual([5]);
  });
});
