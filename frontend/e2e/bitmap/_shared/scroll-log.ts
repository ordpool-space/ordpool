import { Page, TestInfo } from '@playwright/test';

/**
 * A log of how one key press reached the page and what the page did with it,
 * for a page that should scroll and does not.
 *
 * It only listens. Nothing here asks for a frame or for the page's layout
 * before the key has been handled: either could finish work the browser still
 * owes and so make the press succeed. That is why the geometry is read on
 * keyup and at the end, not on keydown, and why slow frames come from the
 * browser's own `long-animation-frame` entries (frames over 50 ms), not from
 * a requestAnimationFrame loop.
 */
interface ScrollLogWindow extends Window {
  __scrollLog?: () => unknown;
  __bitmap3d?: { state: string; refinedFrames: number; directFrames: number };
}

/**
 * Makes the page 5000 px tall, puts it at the top and starts the log, all in
 * one call, so the log adds no round trip to the test's own steps.
 */
export const makePageTallAndLog = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const w = window as ScrollLogWindow;
    const now = () => Math.round(performance.now());
    const entries: (() => Record<string, unknown>)[] = [];
    const name = (n: unknown) => (n as Element | null)?.tagName ?? String(n);
    const view = () => ({
      state: w.__bitmap3d?.state,
      framesDrawn: w.__bitmap3d ? w.__bitmap3d.refinedFrames + w.__bitmap3d.directFrames : null,
      hasFocus: document.hasFocus(),
      active: name(document.activeElement),
    });
    const geometry = () => ({
      scrollY: window.scrollY,
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
    });

    for (const type of ['pointerdown', 'click', 'keydown', 'keyup', 'scroll', 'scrollend', 'focus', 'blur']) {
      window.addEventListener(type, e => {
        const seen = {
          at: now(), sent: Math.round(e.timeStamp), type, isTrusted: e.isTrusted,
          code: (e as KeyboardEvent).code, target: name(e.target), ...view(),
          ...(['keyup', 'scroll', 'scrollend'].includes(type) ? geometry() : {}),
        };
        // Read when the log is written, after every handler has had the event.
        entries.push(() => ({ ...seen, defaultPrevented: e.defaultPrevented }));
      }, { capture: true, passive: true });
    }
    // Fires in the frame that first lays the body out at its new height.
    new ResizeObserver(([entry]) => {
      const seen = { at: now(), type: 'body laid out', height: Math.round(entry.contentRect.height), ...view() };
      entries.push(() => seen);
    }).observe(document.body);

    const slowFrames: Record<string, number>[] = [];
    new PerformanceObserver(list => {
      for (const f of list.getEntries()) slowFrames.push({ at: Math.round(f.startTime), ms: Math.round(f.duration) });
    }).observe({ type: 'long-animation-frame', buffered: true });

    document.body.style.minHeight = '5000px';
    window.scrollTo(0, 0);
    const tallAt = now();
    w.__scrollLog = () => ({ tallAt, entries: entries.map(e => e()), slowFrames, end: { at: now(), ...view(), ...geometry() } });
  });

/** Attaches the log to the test, for a green run too: only against a green one can a red one be read. */
export const attachScrollLog = async (page: Page, testInfo: TestInfo): Promise<void> => {
  const log = await page.evaluate(() => (window as ScrollLogWindow).__scrollLog?.());
  await testInfo.attach('scroll-log.json', { body: JSON.stringify(log, null, 1), contentType: 'application/json' });
};
