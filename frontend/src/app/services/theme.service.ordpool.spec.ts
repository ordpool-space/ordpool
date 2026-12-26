import { ThemeService } from './theme.service';
import { defaultMempoolFeeColors } from '@app/app.constants';

/** ordpool.space has one colour scheme: no date, no stored value and no call loads another. */
describe('ThemeService', () => {
  const build = (stored: Record<string, string> = {}) => {
    const storage = {
      getValue: (key: string) => stored[key] ?? null,
      setValue: (key: string, value: string) => { stored[key] = value; },
      removeItem: (key: string) => { delete stored[key]; },
    };
    return new ThemeService(storage as never, { env: {} } as never);
  };
  const expectOwnScheme = (service: ThemeService) => {
    expect(service.themeState$.value).toEqual({ theme: 'default', loading: false });
    expect(service.mempoolFeeColors).toBe(defaultMempoolFeeColors);
    expect(document.head.querySelectorAll('link[rel="stylesheet"]')).toHaveLength(0);
  };

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    document.head.querySelectorAll('link').forEach((link) => link.remove());
  });

  it.each([[new Date(2027, 2, 31)], [new Date(2027, 3, 1)], [new Date(2027, 3, 2)]])('keeps the scheme on %s', (now) => {
    jest.setSystemTime(now);
    expectOwnScheme(build());
    expectOwnScheme(build({ 'april-theme': 'active', 'april-theme-backup': 'contrast' }));
  });

  it.each(['nymkappa', 'contrast', 'softsimon', 'bukele'])('does not load the stored scheme %s', (theme) => {
    expectOwnScheme(build({ 'theme-preference': theme }));
  });

  it('does not load a scheme it is asked for', () => {
    const service = build();
    service.setTheme('nymkappa');
    expectOwnScheme(service);
  });
});
