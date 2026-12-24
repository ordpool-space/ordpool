import {
  assembleOtsFile,
  collectBitcoinAttestations,
  OtsBitcoinAttestation,
  OtsNode,
  parseOtsFile,
} from 'ordpool-parser';

import { base64ToBytes, bestCalendarBytes, hexEncode, OtsLocalCalendar } from './ots-store.service';

/** Starts every sibling but the last one in the .ots format. */
const SIBLING_MARKER = 0xff;

/**
 * Reads one calendar's branch from the file hash on. Throws when it is not a
 * complete branch that can stand beside others in one .ots file. A Bitcoin
 * attestation in the result is only the calendar's claim;
 * `checkBitcoinAttestation` compares it with the block.
 */
export async function readCalendarBranch(
  fileHash: Uint8Array,
  c: Pick<OtsLocalCalendar, 'pendingBase64' | 'upgradedBase64'>,
): Promise<{ bytes: Uint8Array; root: OtsNode; bitcoin: OtsBitcoinAttestation[] }> {
  if (c.upgradedBase64 !== null && base64ToBytes(c.upgradedBase64).length === 0) {
    throw new Error('empty calendar answer');
  }
  const bytes = bestCalendarBytes(c);
  // Behind another marker this byte reads as an unknown op, so such a branch
  // parses alone but breaks a file with several calendars.
  if (bytes[0] === SIBLING_MARKER) throw new Error('calendar answer is not a single branch');
  const parsed = await parseOtsFile(assembleOtsFile(fileHash, [bytes]));
  return { bytes, root: parsed.root, bitcoin: collectBitcoinAttestations(parsed) };
}

export interface BitcoinAttestationCheck {
  blockheight: number;
  expectedMerkleRoot: string;
  blockHash: string | null;
  actualMerkleRoot: string | null;
  blockTime: number | null;
  /** `null`: the block could not be looked up, which says nothing about the receipt. */
  match: boolean | null;
}

/** Compares the Merkle root a receipt claims for a block with the block's own. */
export async function checkBitcoinAttestation(
  apiBase: string,
  { blockheight, expectedMerkleRoot }: OtsBitcoinAttestation,
): Promise<BitcoinAttestationCheck> {
  const expectedDisplayHex = hexEncode(expectedMerkleRoot.slice().reverse());
  try {
    const hashResp = await fetch(apiBase + '/api/block-height/' + blockheight);
    if (!hashResp.ok) throw new Error('block-height ' + hashResp.status);
    const blockHash = (await hashResp.text()).trim();

    const blockResp = await fetch(apiBase + '/api/block/' + blockHash);
    if (!blockResp.ok) throw new Error('block ' + blockResp.status);
    const block = await blockResp.json() as { merkle_root?: string; timestamp?: number };

    const actual = (block.merkle_root || '').toLowerCase();
    return {
      blockheight,
      expectedMerkleRoot: expectedDisplayHex,
      blockHash,
      actualMerkleRoot: actual,
      blockTime: block.timestamp ?? null,
      match: !!actual && actual === expectedDisplayHex,
    };
  } catch {
    return {
      blockheight,
      expectedMerkleRoot: expectedDisplayHex,
      blockHash: null,
      actualMerkleRoot: null,
      blockTime: null,
      match: null,
    };
  }
}
