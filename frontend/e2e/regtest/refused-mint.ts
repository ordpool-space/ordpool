import { expect, type Page } from '@playwright/test';
import { rpc } from 'ordpool-sdk/e2e';

/**
 * The paths this page got a 404 for, in order. Chromium logs a 404 without its
 * address, so a spec that declares one checks here that it was the one it means.
 * Call it on the new page, before it opens anything.
 */
export function pathsNotFound(page: Page): string[] {
  const paths: string[] = [];
  page.on('response', (r) => { if (r.status() === 404) { paths.push(new URL(r.url()).pathname); } });
  return paths;
}

/** Takes the kept mints out of the browser the specs of a file share. Answers how many lists it removed. */
async function forgetMints(page: Page): Promise<number> {
  if (page.isClosed()) { return 0; }
  const removed = await page.evaluate(() => {
    const keys = Object.keys(localStorage).filter((k) => k.startsWith('ordpool-wallet-history-'));
    keys.forEach((k) => localStorage.removeItem(k));
    return keys.length;
  });
  await page.close();
  return removed;
}

/**
 * Runs `mint`, whose send the spec refuses with "bad-txns-inputs-missingorspent".
 * A coin that is gone can also mean the mint went out before, so the page keeps
 * it and asks the node, which answers 404. Checks that this mint, and nothing
 * else, was looked up and is "missing" on the list. The mint is forgotten also
 * when a step fails, or every later page of the file would ask for it again.
 * `notFound` is `pathsNotFound` of this page.
 */
export async function refusedMintIsListed(page: Page, notFound: readonly string[], mint: () => Promise<void>): Promise<void> {
  const sent: string[] = [];
  page.on('request', (q) => { if (q.method() === 'POST' && new URL(q.url()).pathname === '/api/tx') { sent.push(q.postData() ?? ''); } });
  let forgotten = 0;
  try {
    await mint();
    expect(sent).toHaveLength(1);
    const { txid } = JSON.parse(rpc('decoderawtransaction', sent[0])) as { txid: string };
    const missing = page.locator('[data-testid="history-card"][data-finding="missing"]');
    await expect(missing).toHaveCount(1);
    await expect(missing).toHaveAttribute('data-txid', txid);
    expect([...new Set(notFound)]).toEqual([`/api/tx/${txid}`]);
  } finally {
    forgotten = await forgetMints(page);
  }
  expect(forgotten).toBe(1);
}
