import { expect, test } from '@playwright/test';
import { ADDRESS, setUpPaging, shownTxids } from './paging-harness';

/**
 * The CAT-21 note in a transaction row's header ("This transaction mints a
 * CAT-21 ordinal! Click here to see it.") stays inside its row on a phone: it
 * wraps instead of running past the right edge. Every harness row is a CAT-21
 * mint (the template transaction has nLockTime 21), so the address page's
 * list shows the note on each row. The whole page is checked for sideways
 * scroll at 390 px; at 320 px the header and the address summary are wider
 * than the screen on their own, so there only the rows are checked.
 */

for (const width of [390, 320]) {
  test(`the CAT-21 note wraps inside its row at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await setUpPaging(page, { paging: false });
    await page.goto(`/address/${ADDRESS}`);
    await expect.poll(() => shownTxids(page)).not.toEqual([]);
    const notes = page.getByTestId('tx-cat21-note');
    await expect(notes.first()).toHaveText('😸 This transaction mints a CAT-21 ordinal! Click here to see it.');
    const overflow = await notes.evaluateAll((els) => els.map((el) => {
      const row = el.closest('.tx-page-container') as HTMLElement;
      const note = el.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return { right: Math.round(note.right), rowRight: Math.round(box.right), rowScroll: row.scrollWidth - row.clientWidth };
    }));
    expect(overflow.length).toBeGreaterThan(0);
    for (const o of overflow) {
      expect(o.right, JSON.stringify(o)).toBeLessThanOrEqual(o.rowRight);
      expect(o.rowScroll, JSON.stringify(o)).toBe(0);
    }
    if (width === 390) {
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 'no sideways scroll').toBe(0);
    }
  });
}
