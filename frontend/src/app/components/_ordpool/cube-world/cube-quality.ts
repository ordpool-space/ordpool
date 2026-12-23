import { OrdpoolPreference } from '@components/_ordpool/preferences/ordpool-preference';

/**
 * The cube worlds' picture quality: one ladder of looks from the picture as
 * designed down to the cheapest, and a governor that moves along it by the
 * frame rate the device keeps. Every rung changes only how the field is
 * drawn: the cubes, their layout and what can be clicked are the same on
 * every rung.
 *
 * Ported from SolarTournament's src/view/quality.ts (same author, AGPL-3.0,
 * at 9a75667b72fdcf780ae65d294e10a5dd257b4703): the ladder of small steps,
 * the start guess from the device, and the governor with its hysteresis
 * (cooldown, a slow rung barred for twice as long each time, stalls ignored,
 * a capped screen told apart from a slow device). Its lesson kept here: on a
 * GPU the frame goes with its pixels, so the resolution comes down first and
 * in small steps, and the shadow switch (a shader compile) comes late.
 */
export interface Look {
  /** The most device pixels per CSS pixel the picture is drawn with (the screen's own ratio caps it). */
  pixelRatio: number;
  /** The still picture is drawn once more through SSAA and ambient occlusion (16 renders of the scene). */
  refined: boolean;
  /** Edge of the sun's shadow map (px); 0 casts no shadows. */
  shadows: number;
  /** At most this many cubes carry faces up close, and the largest this many of them load their full transaction. */
  faces: number;
  details: number;
  /** Texture edge (px) of a face drawn from the block summary; detailed faces are drawn at twice it. */
  facePx: number;
  /** At most this many cubes right in front of the reader show their inscription's live page (an iframe each). */
  pages: number;
  /** Minted cats turn and bob over their cubes on the walk. */
  cats: boolean;
}

/** Knobs whose change compiles shaders anew: changed late on the ladder. */
export const COMPILING: readonly (keyof Look)[] = ['shadows'];

const FULL: Look = { pixelRatio: 2, refined: true, shadows: 2048, faces: 24, details: 6, facePx: 128, pages: 2, cats: true };

/**
 * The ladder, each rung a change to the one above it, the largest saving for
 * the least loss first: the resolution in small steps, the refined still
 * frame (sixteen renders of the scene, a hitch on a weak GPU each time the
 * view comes to rest) early, the shadow map smaller, then fewer dressed
 * cubes, the shadows off (a compile) late.
 */
const STEPS: Partial<Look>[] = [
  {},
  { pixelRatio: 1.75 },
  { refined: false },
  { pixelRatio: 1.5 },
  { shadows: 1024 },
  { pixelRatio: 1.25, faces: 16, details: 4, pages: 1 },
  { pixelRatio: 1 },
  { faces: 10, details: 3, cats: false },
  { shadows: 0 },
  { pixelRatio: 0.75, faces: 6, details: 2, facePx: 96, pages: 0 },
];

/** The looks of the ladder's rungs, from the full picture (0) to the cheapest. */
export const LADDER: readonly Look[] = STEPS.reduce<Look[]>((rungs, step) => [...rungs, { ...(rungs[rungs.length - 1] ?? FULL), ...step }], []);

export const TIERS = ['low', 'medium', 'high'] as const;
export type Tier = (typeof TIERS)[number];
/** The fixed choices: presets on the ladder. */
export const TIER_RUNGS: Record<Tier, number> = { high: 0, medium: 3, low: 7 };

/** The preset at or above a rung. */
export function tierOf(rung: number): Tier {
  return rung >= TIER_RUNGS.low ? 'low' : rung >= TIER_RUNGS.medium ? 'medium' : 'high';
}

/**
 * Where a software renderer starts: the first rung without shadows. The CPU
 * draws the shadow map there, and the frame rate about doubles without it
 * (cube-world-bench.yml, which draws in software too). On a GPU the shadows
 * are no such cost, so the ladder keeps them until late.
 */
export const SOFTWARE_RUNG = LADDER.findIndex((look) => look.shadows === 0);

/** What a browser tells about its device. */
export interface DeviceHints {
  /** The GPU as WebGL names it. */
  renderer: string;
  /** A touch screen is the main input (a phone or a tablet). */
  touch: boolean;
  /** Logical CPU cores, 0 when unknown. */
  cores: number;
  /** Device memory in GB (Chromium only), 0 when unknown. */
  memory: number;
}

/** The browser draws on the CPU: no GPU, or one it does not use. */
function isSoftware(hints: DeviceHints): boolean {
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(hints.renderer);
}

/**
 * The tier a device starts on before the governor has seen it draw: a
 * software renderer and every phone or tablet start low, a small machine or
 * an integrated Intel GPU on medium, everything else on high.
 */
export function guessTier(hints: DeviceHints): Tier {
  const gpu = hints.renderer.toLowerCase();
  if (isSoftware(hints)) return 'low';
  if (hints.touch) return 'low';
  if ((hints.cores > 0 && hints.cores <= 4) || (hints.memory > 0 && hints.memory <= 4)) return 'medium';
  if (/intel/.test(gpu) && !/arc/.test(gpu)) return 'medium';
  return 'high';
}

/** The browser's hints about its device. */
export function deviceHints(gl: WebGLRenderingContext | WebGL2RenderingContext): DeviceHints {
  const debug = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '');
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 0;
  return { renderer, touch: window.matchMedia('(pointer: coarse)').matches, cores: navigator.hardwareConcurrency ?? 0, memory };
}

/** The reader's choice of detail: a tier pinned by hand, or auto, which follows the frame rate. */
export const CUBE_QUALITY_PREFERENCE = new OrdpoolPreference<Tier | 'auto'>('ordpool-cube-quality-preference', [...TIERS, 'auto'], 'auto');

/**
 * The rung auto last held smoothly, for the next cube world of this visit. A
 * measurement, not a setting: it is never written to the browser's storage.
 */
let heldRung: number | null = null;

export function holdRung(rung: number | null): void {
  heldRung = rung;
}

/** The rung to start on: a pinned tier's, else the rung last held in this visit, else a software renderer's, else the device's guess. */
export function startRung(choice: Tier | 'auto', hints: DeviceHints): number {
  if (choice !== 'auto') return TIER_RUNGS[choice];
  return heldRung ?? (isSoftware(hints) ? SOFTWARE_RUNG : TIER_RUNGS[guessTier(hints)]);
}

/** The frame rate the governor holds: below it for DOWN_SECONDS, it takes a rung down. */
export const TARGET_FPS = 50;
export const DOWN_SECONDS = 2;
/** At UP_FPS or above for UP_SECONDS, with the frame's own work under HEADROOM of the frame, it takes a rung up (vsync hides spare capacity). */
export const UP_FPS = 58;
export const UP_SECONDS = 8;
const HEADROOM = 0.6;
/** A touch device steps down sooner and climbs back later. */
export const TOUCH_DOWN_SECONDS = 1;
export const TOUCH_UP_SECONDS = 14;
/** After every change the governor waits this long (s) for the new picture to settle. */
export const COOLDOWN_SECONDS = 3;
/** A rung left for being slow is not climbed back to for this long (s), twice as long each further time: no seesaw. */
export const BACKOFF_SECONDS = 30;
/** A rung held this long (s) without stepping down is the device's. */
export const STABLE_SECONDS = 20;
/** A frame longer than this (s) is a stall (a shader compiled, the tab came back), not the frame rate ... */
const STALL = 0.25;
/** ... unless this many come in a row: that is the frame rate of a device far too slow for the rung. */
export const SLOW_RUN = 3;
/** A screen capped below TARGET_FPS (a battery saver's 30 Hz) is told apart after this many cheaper rungs that gain less than CAP_GAIN with headroom. */
export const CAP_STEPS = 2;
const CAP_GAIN = 1.05;
/** No screen refreshes a moving picture more slowly than this (Hz): below it the device is slow, however idle its script. */
export const MIN_SCREEN_HZ = 24;
const CAP_SLACK = 0.9;

/**
 * Watches the frame rate while the view draws continuously (the walk, the
 * cubes moving, a flight) and moves along the ladder. Fed real frame times;
 * only how the view is drawn depends on it.
 */
export class Governor {
  private frames = 0;
  private seconds = 0;
  private work = 0;
  private smooth = 0;
  private cooldown = COOLDOWN_SECONDS;
  private held = 0;
  private clock = 0;
  /** Frames longer than STALL since the last shorter one. */
  private longRun = 0;
  private readonly barred = new Map<number, { until: number; times: number }>();
  private probe: { from: number; fps: number; steps: number } | null = null;
  /** The frame rate the screen is capped at, or 0. */
  cap = 0;
  /** Called once the current rung held STABLE_SECONDS. */
  stable: (rung: number) => void = () => undefined;

  constructor(
    public rung: number,
    private readonly last = LADDER.length - 1,
    private readonly tuning: { downSeconds: number; upSeconds: number } = { downSeconds: DOWN_SECONDS, upSeconds: UP_SECONDS },
  ) {}

  /** Starts watching anew, with a moment to settle. */
  reset(): void {
    this.frames = this.seconds = this.work = this.smooth = 0;
    this.cooldown = COOLDOWN_SECONDS;
  }

  /** One frame: `dt` seconds since the last, `busy` seconds of it the frame's own work. Returns the rung to switch to, or null. */
  sample(dt: number, busy = 0): number | null {
    if (dt <= 0) return null;
    this.longRun = dt > STALL ? this.longRun + 1 : 0;
    if (this.longRun > 0 && this.longRun < SLOW_RUN) return null;
    this.clock += dt;
    if (this.cooldown > 0) {
      this.cooldown -= dt;
      return null;
    }
    this.frames++;
    this.seconds += dt;
    this.work += busy;
    this.held = this.cap ? 0 : this.held + dt;
    if (this.held >= STABLE_SECONDS) {
      this.held = -Infinity;
      this.stable(this.rung);
    }
    if (this.seconds < this.tuning.downSeconds) return null;
    const fps = this.frames / this.seconds;
    const spare = this.work / this.seconds < HEADROOM;
    const stretch = this.seconds;
    this.frames = this.seconds = this.work = 0;
    if (fps >= TARGET_FPS) this.cap = 0;
    else if (this.cap && fps >= this.cap * CAP_SLACK) {
      this.smooth = 0;
      return null;
    }
    if (fps < TARGET_FPS && this.rung < this.last) return this.slow(fps, spare && fps >= MIN_SCREEN_HZ);
    this.probe = null;
    this.smooth = fps >= UP_FPS && spare ? this.smooth + stretch : 0;
    const up = this.rung - 1;
    if (this.smooth >= this.tuning.upSeconds && up >= 0 && (this.barred.get(up)?.until ?? 0) <= this.clock) return this.step(up);
    return null;
  }

  /** `spare`: the frame's own work leaves room, so the screen's cap may be what holds the frame rate. */
  private slow(fps: number, spare: boolean): number {
    this.cap = 0;
    const probe = this.probe;
    if (spare && probe && fps < probe.fps * CAP_GAIN) {
      // Only a rung drawing fewer pixels than the probe began on is evidence of a capped screen.
      if (LADDER[this.rung].pixelRatio < LADDER[probe.from].pixelRatio) probe.steps++;
      if (probe.steps >= CAP_STEPS) {
        for (let rung = probe.from; rung < this.rung; rung++) this.barred.delete(rung);
        this.cap = probe.fps;
        this.probe = null;
        return this.step(probe.from);
      }
    } else this.probe = spare ? { from: this.rung, fps, steps: 0 } : null;
    const bar = this.barred.get(this.rung) ?? { until: 0, times: 0 };
    this.barred.set(this.rung, { until: this.clock + BACKOFF_SECONDS * Math.pow(2, bar.times), times: bar.times + 1 });
    return this.step(this.rung + 1);
  }

  private step(rung: number): number {
    this.rung = rung;
    this.held = 0;
    this.reset();
    return rung;
  }
}
