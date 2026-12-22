import { CubeStage } from './cube-stage';
import { deviceHints, DeviceHints, Governor, LADDER, holdRung, Look, startRung, Tier, tierOf, TOUCH_DOWN_SECONDS, TOUCH_UP_SECONDS } from './cube-quality';
import { SunLighting } from './sun-lighting';

/** One rung's measurement on the benchmark. */
export interface RungMeasure {
  rung: number;
  look: Look;
  frames: number;
  medianMs: number;
  p95Ms: number;
  busyMs: number;
  calls: number;
  triangles: number;
}

/**
 * The quality ladder at work in one cube world: the start rung (a pinned
 * tier, the rung that last held in this visit, or the device's guess), the
 * look applied to the stage, the sun and the world's own knobs, and the
 * governor fed with the frames drawn back to back. Also records frames for
 * the benchmark (cube-world-bench.e2e.spec.ts).
 */
export class QualityDriver {
  readonly hints: DeviceHints;
  rung: number;
  look: Look;
  readonly governor: Governor | null;
  private drewLast = false;
  private sink: { frames: number[]; busy: number[] } | null = null;
  /** The `?fps` meter over the canvas, when the page was opened with it. */
  private meter: HTMLElement | null = null;
  private meterFrames = 0;
  private meterSince = performance.now();

  constructor(
    private readonly stage: CubeStage,
    private readonly sun: SunLighting,
    /** The reader's choice (CUBE_QUALITY_PREFERENCE). */
    choice: Tier | 'auto',
    /** The world's own knobs (faces, cats), applied after the stage's and the sun's. */
    private readonly applyOwn: (look: Look) => void = () => undefined,
  ) {
    this.hints = deviceHints(stage.renderer.getContext());
    this.rung = startRung(choice, this.hints);
    this.look = LADDER[this.rung];
    // A pinned tier holds; auto lets the governor move and keeps the rung that held for the next world.
    this.governor = choice === 'auto'
      ? new Governor(this.rung, undefined, this.hints.touch ? { downSeconds: TOUCH_DOWN_SECONDS, upSeconds: TOUCH_UP_SECONDS } : undefined)
      : null;
    if (this.governor) this.governor.stable = (held) => holdRung(held);
    this.apply();
    if (new URLSearchParams(location.search).has('fps')) this.meter = this.makeMeter();
  }

  /** Takes the `?fps` meter off the page. */
  dispose(): void {
    this.meter?.remove();
    this.meter = null;
  }

  /**
   * A small line over the canvas, for a look at a real device: frames drawn
   * per second (while the view draws continuously), the rung and its tier,
   * the pixel ratio, and whether the governor runs.
   */
  private makeMeter(): HTMLElement | null {
    const host = this.stage.renderer.domElement.parentElement;
    if (!host) return null;
    const el = document.createElement('div');
    el.setAttribute('data-testid', 'cube-fps');
    el.style.cssText = 'position:absolute;left:8px;top:8px;z-index:6;padding:2px 6px;font:12px monospace;color:#fff;background:rgba(0,0,0,.6);pointer-events:none';
    host.appendChild(el);
    return el;
  }

  private updateMeter(drew: boolean): void {
    if (!this.meter) return;
    if (drew) this.meterFrames++;
    const now = performance.now();
    if (now - this.meterSince < 500) return;
    const fps = (this.meterFrames * 1000) / (now - this.meterSince);
    this.meterFrames = 0;
    this.meterSince = now;
    this.meter.textContent = `${fps.toFixed(0)} fps | rung ${this.rung} (${tierOf(this.rung)}) | ${this.stage.pixelRatio}x | ${this.governor ? 'auto' : 'pinned'}`;
  }

  /** Puts the world on rung `n` (the benchmark, a test); the governor goes on from there. */
  setRung(n: number): void {
    this.rung = Math.max(0, Math.min(LADDER.length - 1, n));
    this.apply();
    if (this.governor) {
      this.governor.rung = this.rung;
      this.governor.reset();
    }
  }

  /**
   * After a frame: `dt` seconds since the last, `startedAt` when its work
   * began (performance.now), whether it was drawn, and whether the view draws
   * continuously. Only frames drawn back to back count: a still view drawn on
   * demand says nothing about the frame rate.
   */
  frame(dt: number, startedAt: number, drew: boolean, continuous: boolean): void {
    this.updateMeter(drew);
    const backToBack = drew && this.drewLast && continuous;
    this.drewLast = drew && continuous;
    if (!backToBack) return;
    const busy = performance.now() - startedAt;
    if (this.sink) {
      this.sink.frames.push(dt * 1000);
      this.sink.busy.push(busy);
      return;
    }
    const next = this.governor?.sample(dt, busy / 1000) ?? null;
    if (next !== null) {
      this.rung = next;
      this.apply();
    }
  }

  /**
   * Measures each rung: `warmupS` seconds to settle, then `seconds` of
   * frames recorded while `keepDrawing` keeps the view moving. The governor
   * stands still meanwhile.
   */
  async bench(rungs: number[], seconds: number, warmupS: number): Promise<RungMeasure[]> {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const median = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.floor(b.length / 2)] : 0; };
    const p95 = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b.length ? b[Math.min(b.length - 1, Math.floor(b.length * 0.95))] : 0; };
    const out: RungMeasure[] = [];
    for (const r of rungs) {
      this.setRung(r);
      this.sink = { frames: [], busy: [] };
      await wait(warmupS * 1000);
      const sink = { frames: [] as number[], busy: [] as number[] };
      this.sink = sink;
      await wait(seconds * 1000);
      this.sink = null;
      const info = this.stage.renderer.info.render;
      out.push({ rung: r, look: LADDER[r], frames: sink.frames.length, medianMs: median(sink.frames), p95Ms: p95(sink.frames), busyMs: median(sink.busy), calls: info.calls, triangles: info.triangles });
    }
    return out;
  }

  /** What the test hooks report. */
  get state(): { rung: number; look: Look; pixelRatio: number; auto: boolean; renderer: string } {
    return { rung: this.rung, look: this.look, pixelRatio: this.stage.pixelRatio, auto: this.governor !== null, renderer: this.hints.renderer };
  }

  private apply(): void {
    this.look = LADDER[this.rung];
    this.stage.setLook(this.look);
    this.sun.setShadows(this.look.shadows);
    this.applyOwn(this.look);
  }
}
