import { shortenId } from 'ordpool-sdk';

/**
 * A funding-reconfirm notice, split around the outpoint it names, so the
 * template can show the outpoint shortened with the full value in its title
 * (FAMILY_UX, "A long identifier is shortened in the middle"). The message is
 * the SDK's `FundingSelectionChangedError.message`, which names the dropped
 * coin in its own short form, `shortenId("<txid>:<vout>")`; the full outpoint
 * comes from `droppedSelection`, never from the text.
 */
export interface FundingReconfirmNotice {
  before: string;
  /** The dropped outpoint, or null when the message does not name it. */
  outpoint: { txid: string; vout: number } | null;
  after: string;
}

export function fundingReconfirmNotice(message: string, dropped: { txid: string; vout: number }): FundingReconfirmNotice {
  const named = shortenId(`${dropped.txid}:${dropped.vout}`);
  const at = message.indexOf(named);
  if (at === -1) {
    return { before: message, outpoint: null, after: '' };
  }
  return {
    before: message.slice(0, at),
    outpoint: { txid: dropped.txid, vout: dropped.vout },
    after: message.slice(at + named.length),
  };
}
