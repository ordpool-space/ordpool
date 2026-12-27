import { test, expect } from '@playwright/test';
import { visit } from './form-harness';

/** The page of a transaction whose Taproot script path spend carries a stack item above 80 bytes: Bitcoin Core does not relay it. */

// Transaction 82db047d...c63b of block 971894 (read from api.ordpool.space, 2026-12-27), its stack item has 208 bytes.
const TXID = '82db047db6f70c22edcb36b824ac30701bc3d7342e9e09c7945714b4d570c63b';
const transaction = {
  txid: TXID, version: 2, locktime: 0, size: 609, weight: 1071, sigops: 1, fee: 500,
  vin: [
    { inner_witnessscript_asm: 'OP_DROP OP_PUSHBYTES_32 56d83973fa7b029bd394ebe658140db37edddcd994555c6727d70a3f4647bc5d OP_CHECKSIG', is_coinbase: false, prevout: { scriptpubkey: '5120f3f686d774b3462ddf7e4bb2d97b456f08028ee2d2a2012596ecbad34e1bd6c3', scriptpubkey_address: 'bc1p70mgd4m5kdrzmhm7fwedj769duyq9rhz623qzfvkajadxnsm6mps9pscz4', scriptpubkey_asm: 'OP_PUSHNUM_1 OP_PUSHBYTES_32 f3f686d774b3462ddf7e4bb2d97b456f08028ee2d2a2012596ecbad34e1bd6c3', scriptpubkey_type: 'v1_p2tr', value: 546 }, scriptsig: '', scriptsig_asm: '', sequence: 4294967293, txid: '958100d45ab35252199e21582b4b76a2b7342a251e858d18d0312df21971a2b1', vout: 0, witness: ['87d8e050ee8e1a946100ecda3f6a06083837f85f8326988a8aac2fe722ae6908ed4d9ddb9f4c11c138576f1f6039c7f0475f65012583bdc916139e31db3742ca', '2056d83973fa7b029bd394ebe658140db37edddcd994555c6727d70a3f4647bc5dac006305544143495401014ca12bf0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b0000000000000000000000000000000000000000000000000000000000000000aadfa59073ea2526ef4a4f46876134afd8837225e18c5fc2149067781d26f350ffd2d7daebdc3f3fa6ba539a006dfbe5c2b16219085ca834c8b420093c3f0f00382a65d3346ea90bb5b04bdf874faee0aa05767e9b05b3827423ac3c1fe6c73d68', '752056d83973fa7b029bd394ebe658140db37edddcd994555c6727d70a3f4647bc5dac', 'c050929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0'] },
    { is_coinbase: false, prevout: { scriptpubkey: '001447fa861afe14a66b78b351cdac3c16c42a32e274', scriptpubkey_address: 'bc1qglagvxh7zjnxk79n28x6c0qkcs4r9cn50r3eut', scriptpubkey_asm: 'OP_0 OP_PUSHBYTES_20 47fa861afe14a66b78b351cdac3c16c42a32e274', scriptpubkey_type: 'v0_p2wpkh', value: 15255 }, scriptsig: '', scriptsig_asm: '', sequence: 4294967293, txid: 'ebeb41ed0509de78ea9e4f504c9fdcb00524c971a8ef028ec60585c970870871', vout: 1, witness: ['3045022100902892817f29cce910edec3dc33bd3235e027fd773368caaea91e7b7ba93d1ea02204dc088f9d37beabf43ba6a79f935fc7b37bbb621d9f2afa6be5f2d9fec3db6f901', '03787f38658483e873fa3ef60a5d7b78746c217806b3559594d4023dbc1d6c449b'] },
  ],
  vout: [
    { scriptpubkey: '001447fa861afe14a66b78b351cdac3c16c42a32e274', scriptpubkey_address: 'bc1qglagvxh7zjnxk79n28x6c0qkcs4r9cn50r3eut', scriptpubkey_asm: 'OP_0 OP_PUSHBYTES_20 47fa861afe14a66b78b351cdac3c16c42a32e274', scriptpubkey_type: 'v0_p2wpkh', value: 546 },
    { scriptpubkey: '001447fa861afe14a66b78b351cdac3c16c42a32e274', scriptpubkey_address: 'bc1qglagvxh7zjnxk79n28x6c0qkcs4r9cn50r3eut', scriptpubkey_asm: 'OP_0 OP_PUSHBYTES_20 47fa861afe14a66b78b351cdac3c16c42a32e274', scriptpubkey_type: 'v0_p2wpkh', value: 14755 },
  ],
  status: { block_hash: '000000000000000000008bf86719e6e8d787980a3d3a48f65cdf9ad3f8c5436c', block_height: 971894, block_time: 1792259560, confirmed: true },
};

test('a stack item above 80 bytes makes the transaction non-standard', async ({ page }) => {
  await page.route(`**/api/tx/${TXID}`, (r) => r.fulfill({ json: transaction }));
  await visit(page, `/tx/${TXID}`, { wallet: false });
  await expect(page.locator('tr', { hasText: 'Ordpool Flags' }).locator('.badge', { hasText: /^\s*Non-Standard\s*$/ })).toHaveCount(1);
});
