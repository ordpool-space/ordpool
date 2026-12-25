import { TestBed } from '@angular/core/testing';
import { WalkPanelComponent, WalkPanelPlace, WalkPanelView } from './walk-panel.component';

const TXID = '3880d1b53218d21bfc0c4ee6fcda3b82be3ef37f7074f5169f830d9d65814c01';
const view = (change: Partial<WalkPanelView> = {}): WalkPanelView => ({
  txid: TXID, title: 'Rune', content: null, state: 'ready', rows: [{ label: 'Fee', value: '172 sats', fiat: '$0.09' }, { label: 'Fee rate', value: '1.24 sat/vB' }], ...change,
});

function render(v: WalkPanelView, place: WalkPanelPlace = 'corner') {
  const f = TestBed.createComponent(WalkPanelComponent);
  f.componentRef.setInput('view', v);
  f.componentRef.setInput('place', place);
  f.detectChanges();
  const el = f.nativeElement as HTMLElement;
  return { f, el, get: (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`) };
}

describe('the walk panel', () => {
  it('shows a name from the chain as text, never as HTML', () => {
    const evil = '<img src=x onerror=alert(1)>';
    const { el, get } = render(view({ content: { title: 'Rune mint', protocol: 'Rune', name: evil, lines: [evil], picture: { kind: 'symbol', symbol: '<b>' }, runeBeside: null, complete: true } }));
    expect(get('walk-panel-name')?.textContent).toBe(evil);
    expect(get('walk-panel-line')?.textContent).toBe(evil);
    expect(get('walk-panel-picture')?.textContent?.trim()).toBe('<b>');
    expect(el.querySelectorAll('img, b').length).toBe(0);
  });

  it('shows the fee with its value, and the shortened txid with the whole one in its tooltip', () => {
    const { el, get } = render(view());
    expect([...el.querySelectorAll('[data-testid="walk-panel-row"]')].map((r) => r.textContent?.trim())).toEqual(['Fee 172 sats ($0.09)', 'Fee rate 1.24 sat/vB']);
    expect(get('walk-panel-txid')?.textContent).toBe('3880d1b5…65814c01');
    expect(get('walk-panel-txid')?.title).toBe(TXID);
  });

  it('says that it loads and that loading failed, and shows the summary either way', () => {
    const loading = render(view({ state: 'loading' }));
    expect(loading.get('walk-panel-loading')).toBeTruthy();
    expect(loading.get('walk-panel-title')?.textContent).toBe('Rune');
    const failed = render(view({ state: 'failed' }));
    expect(failed.get('walk-panel-failed')?.textContent).toBe('The details could not be loaded.');
    expect(failed.get('walk-panel-loading')).toBe(null);
  });

  it('asks for the page on a click, with Ctrl in a new tab', () => {
    const { f, get } = render(view());
    const asked: boolean[] = [];
    f.componentInstance.open.subscribe((k) => asked.push(k));
    get('walk-panel-open')?.click();
    get('walk-panel-open')?.dispatchEvent(new MouseEvent('click', { ctrlKey: true }));
    expect(asked).toEqual([false, true]);
  });

  it('draws an inscription only inside the sandbox without the page\'s origin', () => {
    const inscription = { contentType: 'text/html', inscriptionId: `${TXID}i0` } as never;
    const { el } = render(view({ content: { title: 'Inscription', protocol: 'Inscription', name: null, lines: [], picture: { kind: 'inscription', inscription }, runeBeside: null, complete: true } }));
    expect([...el.querySelectorAll('iframe')].map((i) => i.getAttribute('sandbox'))).toEqual(['allow-scripts']);
  });
});
