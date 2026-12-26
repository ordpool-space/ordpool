import { BehaviorSubject, Subject } from 'rxjs';
import { of } from 'rxjs';
import {
  DEPLOY_RELOAD_MIN_MS, DEPLOY_RELOAD_SPREAD_MS, RECONNECT_BASE_MS, RECONNECT_MAX_MS, deployReloadDelayMs, reconnectDelayMs,
} from './websocket-backoff.ordpool';
import { WebsocketService } from './websocket.service';

describe('websocket backoff', () => {
  test('the values', () => {
    expect([RECONNECT_BASE_MS, RECONNECT_MAX_MS, DEPLOY_RELOAD_MIN_MS, DEPLOY_RELOAD_SPREAD_MS]).toEqual([2_000, 60_000, 60_000, 540_000]);
  });

  test('reconnect delays double from 2 s up to a minute, half fixed and half random', () => {
    const low = [0, 1, 2, 3, 4, 5, 6, 10].map((a) => reconnectDelayMs(a, () => 0));
    const high = [0, 1, 2, 3, 4, 5, 6, 10].map((a) => reconnectDelayMs(a, () => 1));
    expect(low).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
    expect(high).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
    expect(reconnectDelayMs(-3, () => 1)).toBe(2_000);
  });

  test('a deploy reload comes 1 to 10 minutes later', () => {
    expect([deployReloadDelayMs(() => 0), deployReloadDelayMs(() => 0.5), deployReloadDelayMs(() => 0.999999)]).toEqual([60_000, 330_000, 599_999]);
  });
});

// The service built without a browser (no socket opens); goOffline and the
// backend-info handling are called directly, the timers they set are read.
describe('WebsocketService uses the backoff', () => {
  function service() {
    const stateService: any = {
      isBrowser: false,
      connectionState$: new BehaviorSubject(2),
      backendInfo$: new Subject(),
      isLoadingWebSocket$: new Subject(),
    };
    const apiService: any = { getInitData$: () => new Subject() };
    const s = new WebsocketService(stateService, apiService, {} as any, {} as any, { applyBlocksMinerDetails$: (b: unknown) => of(b), applyBlockMinerDetails$: (b: unknown) => of(b) } as any);
    jest.spyOn(s, 'reconnectWebsocket').mockImplementation(() => undefined);
    return s;
  }

  beforeEach(() => jest.spyOn(Math, 'random').mockReturnValue(1));
  afterEach(() => jest.restoreAllMocks());

  test('each failed reconnect waits longer, up to a minute', () => {
    const timeouts = jest.spyOn(window, 'setTimeout').mockImplementation((() => 0) as any);
    const s = service();
    for (let i = 0; i < 7; i++) { s.goOffline(); }
    expect(timeouts.mock.calls.map((c) => c[1])).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
  });

  test('a new backend version reloads the tab after 1 to 10 minutes', () => {
    (Math.random as jest.Mock).mockReturnValue(0.5);
    const timeouts = jest.spyOn(window, 'setTimeout').mockImplementation((() => 0) as any);
    const s = service();
    s.handleResponse({ backendInfo: { gitCommit: 'aaaa' } } as any);
    s.handleResponse({ backendInfo: { gitCommit: 'bbbb' } } as any);
    expect(timeouts.mock.calls.map((c) => c[1])).toEqual([330_000]);
  });
});
