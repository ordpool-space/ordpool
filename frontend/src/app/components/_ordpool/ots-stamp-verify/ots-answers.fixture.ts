import { bytesToBase64, OtsLocalCalendar } from './ots-store.service';

/** Hand-built calendar answers for the specs, in the .ots wire format. */

export const HASH = 'ab'.repeat(32);
export const SHA256 = 0x08;
const PENDING_TAG = [0x00, 0x83, 0xdf, 0xe3, 0x0d, 0x2e, 0xf9, 0x0c, 0x8e];
const BITCOIN_TAG = [0x00, 0x05, 0x88, 0x96, 0x0d, 0x73, 0xd7, 0x19, 0x01];

/** One sha256, then the calendar's "pending" marker with a one-letter URL. */
export const pendingBody = (letter: number): number[] => [SHA256, ...PENDING_TAG, 0x02, 0x01, letter];
/** One sha256, then a Bitcoin attestation for block `height` (below 128). */
export const publishedBody = (height: number): number[] => [SHA256, ...BITCOIN_TAG, 0x01, height];
/** Ends before any attestation. */
export const CUT_OFF = [SHA256];
export const HTML = Array.from('<html>maintenance</html>', (c) => c.charCodeAt(0));

export const base64 = (body: number[]): string => bytesToBase64(new Uint8Array(body));

/** A stored calendar; `proven` is the block its published answer was compared with. */
export function calendar(nickname: string, pending: number[], published: number[] | null, proven?: number): OtsLocalCalendar {
  return {
    nickname, uri: `https://${nickname}.example`, pendingBase64: base64(pending), commitmentHex: 'cd',
    upgradedBase64: published && base64(published), lastCheckedAt: 1, lastResult: published ? 'published' : 'pending', errorMessage: null,
    ...(proven === undefined ? {} : { provenHeight: proven }),
  };
}

/** jsdom's crypto has no `subtle`, which the parser hashes with. Node's stands in for the running describe block. */
export function useNodeCrypto(): void {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  beforeAll(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    Object.defineProperty(globalThis, 'crypto', { value: require('crypto').webcrypto, configurable: true });
  });
  afterAll(() => {
    if (original) Object.defineProperty(globalThis, 'crypto', original);
  });
}
