import { test, expect, Page } from '@playwright/test';
import { FEE_TIER_LABELS, feeTierMarkerPosition, matchFeeTiers, parseFeeRateInput } from 'ordpool-sdk';
import { visit } from './form-harness';
import { BITCOIN_ORANGE, settledPair } from '../shared/contrast';

/**
 * HQ FORM-CONCEPT.md, "Fee rate", measured on the rendered page: the fee tile
 * whose shown rate equals the field's value is selected (filled Bitcoin orange
 * with a white rate, aria-pressed), and the marker on the gradient under the
 * bar sits where the SDK places the field's value, between the tiles too. Both
 * follow the field in both directions: a click on a tile, and a typed rate.
 *
 * The expectations come from the SDK's matchFeeTiers and feeTierMarkerPosition
 * applied to the rates the tiles show, the same placement cubes and cat21.space
 * use; the page has to agree with them within a hundredth of the bar's width.
 */

const FIELDS = [
  { name: 'CAT-21 mint', path: '/cat21-mint', fee: 'cat21-fee-rate' },
  { name: 'inscribe', path: '/inscribe', fee: 'inscribe-fee-rate' },
];

const white = (c: [number, number, number]) => c.every((v) => v >= 250);

async function shownTiers(page: Page) {
  const tiles = page.getByTestId('fee-tile');
  await expect(tiles).toHaveCount(4);
  const shown = { minimumFee: 0 } as Record<(typeof FEE_TIER_LABELS)[number]['key'] | 'minimumFee', number>;
  for (const [i, { key }] of FEE_TIER_LABELS.entries()) {
    shown[key] = Number(((await tiles.nth(i).locator('.mint-fee-rate').textContent()) ?? '').replace(/sat\/vB/, '').trim());
  }
  return shown;
}

async function expectTilesAndMarker(page: Page, text: string, tiers: Awaited<ReturnType<typeof shownTiers>>) {
  const rate = parseFeeRateInput(text);
  const pressed = matchFeeTiers(rate, tiers);
  const tiles = page.getByTestId('fee-tile');
  for (const [i, { key }] of FEE_TIER_LABELS.entries()) {
    await expect(tiles.nth(i), `${key} at "${text}"`).toHaveAttribute('aria-pressed', String(pressed.includes(key)));
  }
  const at = feeTierMarkerPosition(rate, tiers);
  if (at === null) {
    await expect(page.getByTestId('fee-marker'), `no marker at "${text}"`).toHaveCount(0);
    return;
  }
  await expect.poll(async () => {
    const track = await page.getByTestId('fee-track').boundingBox();
    const marker = await page.getByTestId('fee-marker').boundingBox();
    if (!track || !marker) return Number.NaN;
    // The marker's own width comes off the run (calm-form.scss), so its left
    // edge at `at` maps to its middle at `at` along the shortened run.
    const run = track.width - marker.width;
    return Math.abs((marker.x - track.x) / run - at);
  }, { message: `the marker at "${text}" (SDK: ${at})` }).toBeLessThan(0.01);
}

for (const field of FIELDS) {
  test(`${field.name}: tiles and marker follow the fee field both ways`, async ({ page }) => {
    await visit(page, field.path, { wallet: false });
    const input = page.getByTestId(field.fee);
    const tiers = await shownTiers(page);

    // A click on a tile fills the field and selects that tile.
    const tiles = page.getByTestId('fee-tile');
    await tiles.nth(2).click();
    await expect(input).toHaveValue(String(tiers.halfHourFee));
    await expectTilesAndMarker(page, await input.inputValue(), tiers);

    // A typed rate that matches a tile selects it; a comma reads like a dot.
    const hourWithComma = String(tiers.hourFee).replace('.', ',');
    for (const text of [hourWithComma, String(tiers.fastestFee)]) {
      await input.fill(text);
      await expectTilesAndMarker(page, text, tiers);
      expect(await page.locator('[data-testid="fee-tile"][aria-pressed="true"]').count(), `"${text}" selects a tile`).toBeGreaterThan(0);
    }

    // A rate between two tiles, under the relay floor, beyond twice the
    // fastest, and no rate at all: no tile, the marker where the SDK puts it.
    const between = String(Math.round(((tiers.economyFee + tiers.hourFee) / 2) * 100) / 100);
    for (const text of [between, '0,05', String(tiers.fastestFee * 3), '']) {
      await input.fill(text);
      await expectTilesAndMarker(page, text, tiers);
      await expect(page.locator('[data-testid="fee-tile"][aria-pressed="true"]'), `"${text}" selects none`).toHaveCount(0);
    }
  });

  test(`${field.name}: the selected tile is filled orange with a white rate`, async ({ page }) => {
    await visit(page, field.path, { wallet: false });
    const tile = page.getByTestId('fee-tile').nth(3);
    await tile.click();
    await expect(tile).toHaveAttribute('aria-pressed', 'true');
    const pair = await settledPair(tile.locator('.mint-fee-rate'));
    expect(pair.bg.join(), `selected tile ${JSON.stringify(pair)}`).toBe(BITCOIN_ORANGE.join());
    expect(white(pair.fg), `selected tile rate is white ${JSON.stringify(pair)}`).toBe(true);
  });
}
