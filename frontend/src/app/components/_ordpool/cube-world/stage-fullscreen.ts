import { walkStartsWithTouchUi } from './walk-touch';

/**
 * Fullscreen for a stage: by the browser where it can, by hand where it cannot.
 *
 * Safari on the iPhone implements the Fullscreen API for video elements only,
 * so `requestFullscreen` is absent on a div there and the stage would stay a
 * small square: the one case the fullscreen exists for, since a phone in
 * landscape is where the extra room matters. There the stage is pinned over
 * the viewport (`byHand`), the document behind it stops scrolling and Escape
 * leads out, as the browser would do it.
 *
 * The owner binds its classes to `on` and `byHand` (stage-fullscreen.scss has
 * the styles) and calls `dispose` when it goes.
 */
export class StageFullscreen {
  /** The stage fills the screen, whichever way. */
  on = false;
  /** The stage is pinned over the viewport instead of the browser's fullscreen. */
  byHand = false;
  /**
   * The walk switched fullscreen on by itself, so leaving the walk switches
   * it off again. A fullscreen the reader chose with the button stays: it is
   * theirs to end.
   */
  private walkOwns = false;
  private bodyOverflow = '';
  private disposed = false;

  /** `changed` is called after every change of `on`, the browser's own included (Escape, a phone's back button). */
  constructor(private readonly element: () => HTMLElement | null | undefined, private readonly changed: () => void) {
    document.addEventListener('fullscreenchange', this.onBrowserChange);
  }

  toggle(): void {
    const el = this.element();
    if (!el) return;
    if (typeof el.requestFullscreen !== 'function') {
      this.setByHand(!this.byHand);
    } else if (document.fullscreenElement === el) {
      void document.exitFullscreen?.();
    } else {
      this.ask(el, () => !this.on);
    }
  }

  leave(): void {
    this.walkOwns = false;
    this.setByHand(false);
    const el = this.element();
    if (el && document.fullscreenElement === el) {
      void document.exitFullscreen?.();
    }
  }

  /**
   * A walk that opens with joysticks takes the whole screen: in its place on
   * the page the stage stays a square, however the phone is turned. Only
   * within a user gesture, the browser asks for one. True when the stage
   * fills the screen or is about to.
   */
  enterForWalk(): boolean {
    if (this.on) return true;
    const el = this.element();
    if (!el || !walkStartsWithTouchUi() || document.fullscreenElement) return false;
    this.walkOwns = true;
    if (typeof el.requestFullscreen === 'function') this.ask(el, () => this.walkOwns && !this.on);
    else this.setByHand(true);
    return true;
  }

  /** Leaves the fullscreen the walk switched on by itself, and only that one. */
  endWalk(): void {
    if (this.walkOwns) this.leave();
  }

  /**
   * The stage's view goes, for good. It ends the fullscreen of either kind:
   * the element that fills the screen may outlive the view, and would keep
   * the reader there without a button. `changed` is not called: whoever took
   * the view away knows, and is in the middle of its own update.
   */
  dispose(): void {
    this.disposed = true;
    document.removeEventListener('fullscreenchange', this.onBrowserChange);
    this.leave();
    this.on = false;
  }

  /**
   * Asks the browser; where it refuses, the stage is pinned by hand, if it is
   * `wanted` then. A permission that comes after the stage has gone is given back.
   */
  private ask(el: HTMLElement, wanted: () => boolean): void {
    Promise.resolve(el.requestFullscreen()).then(
      () => { if (this.disposed) this.leave(); },
      () => { if (!this.disposed && wanted()) this.setByHand(true); },
    );
  }

  private setByHand(on: boolean): void {
    if (this.byHand === on) return;
    this.byHand = on;
    this.on = on;
    if (on) {
      this.bodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      document.addEventListener('keydown', this.onKey);
    } else {
      this.walkOwns = false;
      document.body.style.overflow = this.bodyOverflow;
      document.removeEventListener('keydown', this.onKey);
    }
    if (!this.disposed) this.changed();
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') this.setByHand(false);
  };

  private readonly onBrowserChange = (): void => {
    // Pinned by hand, the browser holds no fullscreen element: reading one would undo the flag.
    if (this.byHand) return;
    const el = this.element();
    const on = !!el && document.fullscreenElement === el;
    // Left by the reader mid-walk: a later end of the walk has nothing to undo.
    if (!on) this.walkOwns = false;
    this.on = on;
    this.changed();
  };
}
