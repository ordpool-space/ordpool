import { test, expect, Page } from '@playwright/test';
import * as path from 'node:path';
import { INSCRIBED_COIN_INSCRIPTION, SECOND_INSCRIPTION, textFile, visit } from './form-harness';

/**
 * What the paying coin carries changes between the tick and the click: the
 * SDK reads the coin again before it signs, so the wallet is not asked. The
 * page then has to say so and show what goes along now, unticked, and the next
 * tick and click have to reach the wallet: whoever confirms again is not sent
 * round in circles.
 */

/** The SDK's sentence for it (`src/cat21-core/asset-consent.ts`, `consentStaleOf`). */
const WHY = 'What goes along with this transaction changed after you confirmed it. Read the list below again and confirm what goes along.';
const SHOTS = path.resolve(__dirname, '../../test-results/consent-changed');

const FORMS = [
  { name: 'mint', path: '/cat21-mint', button: 'mint-cat-button', prepare: async (_page: Page) => undefined },
  { name: 'inscribe', path: '/inscribe', button: 'inscribe-btn', prepare: async (page: Page) => page.getByTestId('inscribe-file-input').setInputFiles(textFile('its-coin-changes.txt')) },
];

for (const form of FORMS) {
  test(`${form.name}: a coin that changed after the tick is shown as it is now, and the next tick and click reach the wallet`, async ({ page }) => {
    let changed = false;
    await page.setViewportSize({ width: 390, height: 1000 });
    await page.addInitScript(() => {
      const w = window as unknown as { asked: string[]; LeatherProvider: unknown };
      w.asked = [];
      w.LeatherProvider = { request: (method: string) => { w.asked.push(method); return new Promise(() => undefined); } };
    });
    const asked = (): Promise<string[]> => page.evaluate(() => (window as unknown as { asked: string[] }).asked);
    await visit(page, form.path, { wallet: true, coins: 'inscribed-fee', hasSecondInscription: () => changed });
    await form.prepare(page);

    const box = page.locator('app-asset-consent');
    const check = page.getByTestId(`${form.name}-consent-check-0`);
    const button = page.getByTestId(form.button);
    // The statements shorten an id; the links beside them carry the full one.
    const named = (): Promise<string[]> => box.getByTestId(`${form.name}-consent-0`).locator('[data-testid="asset-list"] li a').evaluateAll((links) => links.map((a) => (a as HTMLAnchorElement).title).sort());
    await expect.poll(named).toEqual([INSCRIBED_COIN_INSCRIPTION]);
    await check.check();
    await expect(button).toBeEnabled();

    changed = true;
    await button.click();
    await expect.poll(named).toEqual([SECOND_INSCRIPTION, INSCRIBED_COIN_INSCRIPTION].sort());
    await expect(check).not.toBeChecked();
    await expect(button).toBeDisabled();
    await expect(box.getByTestId(`${form.name}-consent-lead`)).toHaveText(WHY);
    expect(await asked()).toEqual([]);
    await page.screenshot({ path: `${SHOTS}/${form.name}-changed-390.png`, fullPage: true });

    for (const c of await page.locator(`[data-testid^="${form.name}-consent-check-"]`).all()) { await c.check(); }
    await expect(button).toBeEnabled();
    await expect(page.getByText(WHY)).toHaveCount(0);
    await button.click();
    await expect.poll(asked).toEqual(['signPsbt']);
  });
}
