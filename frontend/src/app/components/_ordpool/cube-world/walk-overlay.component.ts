import { ChangeDetectionStrategy, Component, ElementRef, ViewChild } from '@angular/core';

/**
 * What the walk puts over the canvas: the twin-stick zones and the jump
 * button for touch, and the key list for a keyboard reader. WalkController
 * shows and hides them through state classes on `root` (pfp-on, touch-on,
 * hint-on, hint-relock, lock-on); Angular renders them once and never
 * re-binds, so a missed change detection cannot lose them.
 *
 * Place it inside a positioned host that also holds the canvas.
 */
@Component({
  selector: 'app-walk-overlay',
  template: `
    <div #root class="walk-overlay">
      <div #joyZoneL class="touch-joy-zone touch-joy-zone-left"></div>
      <div #joyZoneR class="touch-joy-zone touch-joy-zone-right"></div>
      <button type="button" #jumpBtn class="touch-jump" aria-label="Jump">▲</button>
      <div class="pfp-hint" aria-hidden="true" data-testid="walk-hint">
        <span class="pfp-hint-controls" data-testid="walk-hint-controls"><b>WASD</b> walk | <b>Space</b> jump |
          <b>Shift</b> sprint |
          <span class="pfp-hint-mouse-locked" data-testid="walk-hint-mouse-locked"><b>Mouse</b> or <b>Arrows</b> look | <b>Esc</b> frees the mouse</span>
          <span class="pfp-hint-mouse-click" data-testid="walk-hint-mouse-click"><b>Arrows</b> look | <b>Click</b> to look with the mouse</span></span>
        <span class="pfp-hint-relock" data-testid="walk-hint-relock">Click to look with the mouse again</span>
      </div>
    </div>`,
  styles: [`
    /* Covers the canvas without taking its clicks: only the sticks and the
       jump button catch pointers, and only while they are shown. */
    .walk-overlay { position: absolute; inset: 0; pointer-events: none; z-index: 2; }

    /* Twin-stick zones. nipplejs renders its own canvas inside each zone
       (left 'static': a fixed origin, the way shipped twin-stick games do
       it for muscle memory). */
    .touch-joy-zone {
      position: absolute;
      bottom: 0;
      width: 50%;
      height: 50%;
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      -webkit-tap-highlight-color: transparent;
      pointer-events: auto;
      z-index: 2;
      display: none;
    }
    .touch-joy-zone-left  { left: 0; }
    .touch-joy-zone-right { right: 0; }
    .touch-jump {
      position: absolute;
      right: 16px;
      bottom: 70px;
      width: 64px;
      height: 64px;
      border-radius: 50%;
      background: rgba(0, 0, 0, 0.45);
      color: var(--primary);
      border: 2px solid var(--primary);
      font-size: 28px;
      line-height: 1;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      touch-action: none;
      user-select: none;
      -webkit-user-select: none;
      -webkit-tap-highlight-color: transparent;
      pointer-events: auto;
      z-index: 3;
      display: none;
    }
    .touch-jump:active { background: rgba(0, 0, 0, 0.7); }
    .walk-overlay.pfp-on.touch-on .touch-joy-zone { display: block; }
    .walk-overlay.pfp-on.touch-on .touch-jump { display: flex; }
    /* A keyboard reader gets no joysticks to read the controls off, so the
       controls are written out on entry and leave on the first key. The
       same strip comes back as a re-lock prompt when the browser hands the
       pointer back (Esc does that): mouse look stops dead, the canvas looks
       broken, and one click fixes it. */
    .pfp-hint {
      position: absolute;
      left: 50%;
      /* Clear of a toolbar row rather than beside it: the strip is centred
         and toolbar buttons sit at the right, so on a narrow stage they
         would share a line and overlap. */
      bottom: 56px;
      transform: translateX(-50%);
      max-width: 92%;
      padding: 6px 10px;
      background: rgba(0, 0, 0, 0.55);
      border: 1px solid var(--primary);
      color: #fff;
      font-size: 12px;
      line-height: 1.6;
      text-align: center;
      /* Never eats the click that takes the pointer lock back. */
      pointer-events: none;
      user-select: none;
      z-index: 4;
      display: none;
    }
    .pfp-hint b { color: var(--primary); }
    .walk-overlay.pfp-on.hint-on:not(.touch-on) .pfp-hint { display: block; }
    .pfp-hint-relock { display: none; }
    .walk-overlay.hint-relock .pfp-hint-controls { display: none; }
    .walk-overlay.hint-relock .pfp-hint-relock { display: inline; }
    /* The mouse half of the key list follows the lock: with it, the mouse
       already looks; without it, a click on the canvas takes it. */
    .pfp-hint-mouse-locked { display: none; }
    .walk-overlay.lock-on .pfp-hint-mouse-locked { display: inline; }
    .walk-overlay.lock-on .pfp-hint-mouse-click { display: none; }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
})
export class WalkOverlayComponent {
  @ViewChild('root', { static: true }) root!: ElementRef<HTMLDivElement>;
  @ViewChild('joyZoneL', { static: true }) joyZoneL!: ElementRef<HTMLDivElement>;
  @ViewChild('joyZoneR', { static: true }) joyZoneR!: ElementRef<HTMLDivElement>;
  @ViewChild('jumpBtn', { static: true }) jumpBtn!: ElementRef<HTMLButtonElement>;
}
