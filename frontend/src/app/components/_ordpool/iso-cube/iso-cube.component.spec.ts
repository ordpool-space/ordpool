import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';

import { defaultMempoolFeeColors } from '@app/app.constants';
import { ThemeService } from '@app/services/theme.service';
import { IsoCubeComponent } from './iso-cube.component';

/** An OnPush parent, as on the timeline: only a marked view gets checked. */
@Component({
  template: '<app-iso-cube [feeRate]="1"></app-iso-cube>',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [IsoCubeComponent],
})
class OnPushHostComponent {}

/**
 * The cube's colour maths: the fee-palette lookup and the OKLab lift that
 * brightens a palette colour for the sun-lit top face.
 */
describe('IsoCubeComponent colour', () => {

  const setup = (palette: string[] = defaultMempoolFeeColors) => {
    TestBed.configureTestingModule({
      providers: [{
        provide: ThemeService,
        useValue: { mempoolFeeColors: palette, themeState$: new BehaviorSubject({ theme: 'default', loading: false }) },
      }],
    });
    return TestBed.createComponent(IsoCubeComponent).componentInstance;
  };

  /** WCAG relative luminance of an `#rrggbb` string. */
  const luminance = (hex: string): number => {
    const channel = (i: number) => {
      const c = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
  };

  it('keeps the brand orange when no fee rate is given', () => {
    const cube = setup();
    cube.feeRate = null;

    expect(cube.topColor).toBeNull();
  });

  it('brightens the palette colour for the top face', () => {
    const cube = setup();
    // 2000 sat/vB is the top fee level, the last colour in the palette.
    cube.feeRate = 2000;

    const raw = '#' + defaultMempoolFeeColors[defaultMempoolFeeColors.length - 1];
    expect(cube.topColor).not.toBe(raw);
    expect(luminance(cube.topColor)).toBeGreaterThan(luminance(raw));
  });

  it('recolours a cube on screen when the theme switches, and stops listening once destroyed', () => {
    const themeState$ = new BehaviorSubject({ theme: 'default', loading: false });
    const theme = { mempoolFeeColors: ['000080'], themeState$ };
    TestBed.configureTestingModule({ providers: [{ provide: ThemeService, useValue: theme }] });
    const fixture = TestBed.createComponent(OnPushHostComponent);
    fixture.detectChanges();
    const host: HTMLElement = fixture.nativeElement.querySelector('app-iso-cube');
    const before = host.style.getPropertyValue('--iso-top');
    expect(before).toMatch(/^#[0-9a-f]{6}$/);

    // ThemeService swaps the palette, then announces the loaded theme.
    theme.mempoolFeeColors = ['800000'];
    themeState$.next({ theme: 'contrast', loading: false });
    fixture.detectChanges();

    const after = host.style.getPropertyValue('--iso-top');
    expect(after).toMatch(/^#[0-9a-f]{6}$/);
    expect(after).not.toBe(before);

    fixture.destroy();
    expect(themeState$.observed).toBe(false);
  });
});

/**
 * The fullness level on the right face: how much of the block is used,
 * drawn from the quantities upstream's block gradients use. The face is 80
 * SVG units tall at every x, so a level at fullness f rises 80 * f from the
 * bottom edge, parallel to it.
 */
describe('IsoCubeComponent fullness', () => {

  it('draws the empty share above the level, parallel to the bottom edge', () => {
    // Half full: the level sits 40 units up at both the centre edge
    // (x=80, bottom at y=160) and the outer edge (x=149.28, bottom at 120).
    expect(IsoCubeComponent.emptyShare(2_000_000, 4_000_000)).toEqual({ points: '80,80 149.28,40 149.28,80 80,120', centreY: 120, outerY: 80 });
  });

  it('draws the whole face as empty for a block with nothing in it', () => {
    expect(IsoCubeComponent.emptyShare(0, 4_000_000)).toEqual({ points: '80,80 149.28,40 149.28,120 80,160', centreY: 160, outerY: 120 });
  });

  it('draws nothing for a full block, or one over a block\'s worth', () => {
    // A merged projected block carries more than one block's vsize.
    expect(IsoCubeComponent.emptyShare(4_000_000, 4_000_000)).toBeNull();
    expect(IsoCubeComponent.emptyShare(9_000_000, 4_000_000)).toBeNull();
  });

  it('draws nothing when either quantity is unknown, rather than a false empty cube', () => {
    expect(IsoCubeComponent.emptyShare(null, 4_000_000)).toBeNull();
    expect(IsoCubeComponent.emptyShare(2_000_000, null)).toBeNull();
    expect(IsoCubeComponent.emptyShare(2_000_000, 0)).toBeNull();
    expect(IsoCubeComponent.emptyShare(Number.NaN, 4_000_000)).toBeNull();
    expect(IsoCubeComponent.emptyShare(-1, 4_000_000)).toBeNull();
    expect(IsoCubeComponent.emptyShare(2_000_000, -4_000_000)).toBeNull();
  });
});
