import { StageFullscreen } from './stage-fullscreen';

/** jsdom has no Fullscreen API: a test gives the element one, or leaves it out as Safari on the iPhone does. */
describe('StageFullscreen', () => {
  let el: HTMLElement;
  let changed: jest.Mock;
  let screen: StageFullscreen;
  let full: Element | null = null;
  const exit = jest.fn();
  const browserSays = (e: Element | null) => { full = e; document.dispatchEvent(new Event('fullscreenchange')); };
  const withApi = () => {
    const request = jest.fn();
    (el as unknown as { requestFullscreen: unknown }).requestFullscreen = request;
    return request;
  };
  const touch = (points: number) => Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: points });

  beforeEach(() => {
    el = document.createElement('div');
    changed = jest.fn();
    exit.mockClear();
    full = null;
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => full });
    (document as unknown as { exitFullscreen: unknown }).exitFullscreen = exit;
    document.body.style.overflow = 'clip';
    touch(1);
    screen = new StageFullscreen(() => el, changed);
  });
  afterEach(() => {
    screen.dispose();
    delete (document as unknown as Record<string, unknown>).fullscreenElement;
    delete (document as unknown as Record<string, unknown>).exitFullscreen;
    document.body.style.overflow = '';
    touch(0);
  });

  it('asks the browser, and follows what it says', () => {
    const request = withApi();
    screen.toggle();
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.on).toBe(false);
    browserSays(el);
    expect([screen.on, screen.byHand]).toEqual([true, false]);
    expect(changed).toHaveBeenCalledTimes(1);
    screen.toggle();
    expect(exit).toHaveBeenCalledTimes(1);
    browserSays(null);
    expect(screen.on).toBe(false);
    // Another element's fullscreen is not this stage's.
    browserSays(document.createElement('video'));
    expect(screen.on).toBe(false);
  });

  it('pins the stage by hand without the API: the page stops scrolling, Escape leads out and gives the scrolling back', () => {
    screen.toggle();
    expect([screen.on, screen.byHand]).toEqual([true, true]);
    expect(document.body.style.overflow).toBe('hidden');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    expect(screen.on).toBe(true);
    // A video's fullscreen elsewhere on the page ends: the stage stays pinned.
    browserSays(null);
    expect(screen.on).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect([screen.on, screen.byHand]).toEqual([false, false]);
    expect(document.body.style.overflow).toBe('clip');
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('the walk takes the screen with touch only, and gives back only what it took', () => {
    expect(screen.enterForWalk()).toBe(true);
    expect(screen.on).toBe(true);
    screen.endWalk();
    expect(screen.on).toBe(false);
    // The reader's own fullscreen outlives the walk.
    screen.toggle();
    expect(screen.enterForWalk()).toBe(true);
    screen.endWalk();
    expect(screen.on).toBe(true);
    screen.toggle();
    touch(0);
    expect(screen.enterForWalk()).toBe(false);
    expect(screen.on).toBe(false);
  });

  it('left by the reader mid-walk, the end of the walk has nothing to undo', () => {
    withApi();
    expect(screen.enterForWalk()).toBe(true);
    browserSays(el);
    browserSays(null);
    // The reader switches it on again, now by the button.
    browserSays(el);
    screen.endWalk();
    expect(exit).not.toHaveBeenCalled();
  });

  describe('where the browser refuses', () => {
    const refusing = () => {
      let refuse!: () => void;
      (el as unknown as { requestFullscreen: unknown }).requestFullscreen = () => new Promise<void>((_, reject) => { refuse = () => reject(new TypeError('refused')); });
      return async () => { refuse(); await Promise.resolve(); await Promise.resolve(); };
    };

    it('pins the stage by hand, for the button and for the walk, which ends its own', async () => {
      let refuse = refusing();
      screen.toggle();
      await refuse();
      expect([screen.on, screen.byHand]).toEqual([true, true]);
      screen.leave();
      refuse = refusing();
      screen.enterForWalk();
      await refuse();
      expect([screen.on, screen.byHand]).toEqual([true, true]);
      screen.endWalk();
      expect(screen.on).toBe(false);
    });

    it('leaves the page alone when the walk or the stage is over by then', async () => {
      const refuse = refusing();
      screen.enterForWalk();
      screen.endWalk();
      await refuse();
      expect(screen.on).toBe(false);
      const refuseLater = refusing();
      screen.toggle();
      screen.dispose();
      await refuseLater();
      expect([screen.on, document.body.style.overflow]).toEqual([false, 'clip']);
    });
  });

  it('a stage that goes ends the browser\'s fullscreen too, and says nothing to its owner', () => {
    withApi();
    browserSays(el);
    changed.mockClear();
    screen.dispose();
    expect(exit).toHaveBeenCalledTimes(1);
    expect(screen.on).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });

  it('gives back a fullscreen the browser grants after the stage has gone', async () => {
    let grant = () => {};
    withApi().mockReturnValue(new Promise<void>((resolve) => { grant = resolve; }));
    screen.toggle();
    screen.dispose();
    expect(exit).not.toHaveBeenCalled();
    browserSays(el);
    grant();
    await Promise.resolve();
    await Promise.resolve();
    expect(exit).toHaveBeenCalledTimes(1);
    expect([screen.on, changed.mock.calls.length]).toEqual([false, 0]);
  });

  it('leaves whichever kind it is in, and a stage that goes leaves the page scrollable', () => {
    withApi();
    browserSays(el);
    screen.leave();
    expect(exit).toHaveBeenCalledTimes(1);
    browserSays(null);
    (el as unknown as { requestFullscreen: unknown }).requestFullscreen = undefined;
    screen.toggle();
    screen.dispose();
    expect(document.body.style.overflow).toBe('clip');
    const calls = changed.mock.calls.length;
    browserSays(el);
    expect(changed).toHaveBeenCalledTimes(calls);
  });
});
