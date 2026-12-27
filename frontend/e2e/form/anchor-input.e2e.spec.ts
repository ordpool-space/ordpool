import { test, expect } from '@playwright/test';
import { visit } from './form-harness';

/**
 * The page of a transaction that spends an anchor output. electrs calls the
 * type of that script anchor, rbitcoin calls it unknown; the page reads the
 * script itself and shows the same for both.
 */

// Transaction 53114761…7b1b of block 981800 (read from api.ordpool.space, 2026-12-27).
const TXID = '5311476134fdc4d61a2103f9da3c6d7ed100853d44bcd2dbebe6a63220e77b1b';
const anchor = (type: string, value: number) => ({ scriptpubkey: '51024e73', scriptpubkey_asm: 'OP_PUSHNUM_1 OP_PUSHBYTES_2 4e73', scriptpubkey_type: type, scriptpubkey_address: 'bc1pfeessrawgf', value });
const anchorSpend = (type: string) => ({
  txid: TXID, version: 2, locktime: 0, size: 80, weight: 320, sigops: 0, fee: 1,
  vin: [{ txid: 'bc7cdedeab7d7814ebd07b82fcdd9371a4522e07f692f52012b3171fa40315dc', vout: 0, prevout: anchor(type, 257), scriptsig: '', scriptsig_asm: '', is_coinbase: false, sequence: 4294967293 }],
  vout: [anchor(type, 256), { scriptpubkey: '6a5d0414011400', scriptpubkey_asm: 'OP_RETURN OP_PUSHNUM_13 OP_PUSHBYTES_4 14011400', scriptpubkey_type: 'op_return', value: 0 }],
  status: { confirmed: true, block_height: 981800, block_hash: '000000000000000000013124f5766e7b432ad6c605f69c405fd94f5cd4d21294', block_time: 1798353408 },
});

for (const type of ['anchor', 'unknown']) {
  test(`a spent anchor output is standard and named, with the type ${type} from the server`, async ({ page }) => {
    await page.route(`**/api/tx/${TXID}`, (r) => r.fulfill({ json: anchorSpend(type) }));
    await visit(page, `/tx/${TXID}`, { wallet: false });
    await expect(page.locator('tr', { hasText: 'Ordpool Flags' }).locator('.badge')).toHaveText(['Transaction v2', 'RBF enabled', 'OP_RETURN', 'Runes', 'Rune Mint']);

    await page.getByRole('button', { name: 'Details' }).last().click();
    await expect(page.locator('tr', { hasText: 'Previous output type' }).locator('td').last()).toHaveText('ANCHOR');
    await expect(page.getByText('UNKNOWN', { exact: true })).toHaveCount(0);
  });
}
