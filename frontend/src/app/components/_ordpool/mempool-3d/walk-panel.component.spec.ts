import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { WalkPanelComponent, WalkPanelPlace } from './walk-panel.component';

const TXID = '3880d1b53218d21bfc0c4ee6fcda3b82be3ef37f7074f5169f830d9d65814c01';

@Component({
  template: `<app-walk-panel [txid]="txid" [place]="place" (open)="asked.push($event)"><p data-testid="handed-in">{{ txid }}</p></app-walk-panel>`,
  imports: [WalkPanelComponent],
  standalone: true,
})
class HostComponent {
  txid = TXID;
  place: WalkPanelPlace = 'corner';
  asked: boolean[] = [];
}

function render() {
  const f = TestBed.createComponent(HostComponent);
  f.detectChanges();
  const get = (id: string) => (f.nativeElement as HTMLElement).querySelector<HTMLElement>(`[data-testid="${id}"]`);
  return { f, get };
}

describe('the walk panel', () => {
  it('holds what its owner hands in, and names the transaction it is about', () => {
    const { get } = render();
    expect(get('walk-panel-content')?.querySelector('[data-testid="handed-in"]')?.textContent).toBe(TXID);
    expect(get('walk-panel')?.dataset['txid']).toBe(TXID);
  });

  it('asks for the page on a click, with Ctrl in a new tab', () => {
    const { f, get } = render();
    get('walk-panel-open')?.click();
    get('walk-panel-open')?.dispatchEvent(new MouseEvent('click', { ctrlKey: true }));
    expect(f.componentInstance.asked).toEqual([false, true]);
  });

  it('starts another transaction at its top, and stays put while the same one changes', () => {
    const { f, get } = render();
    const content = get('walk-panel-content') as HTMLElement;
    content.scrollTop = 120;
    f.componentInstance.place = 'top';
    f.detectChanges();
    expect(content.scrollTop).toBe(120);
    f.componentInstance.txid = 'ab'.repeat(32);
    f.detectChanges();
    expect(content.scrollTop).toBe(0);
  });
});
