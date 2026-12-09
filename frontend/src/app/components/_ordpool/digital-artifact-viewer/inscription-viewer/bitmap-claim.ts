import { parseBitmapHeight } from 'ordpool-parser';

/**
 * The bitmap number an inscription claims, by the content rules of the OPI
 * bitmap indexer (bestinslot-xyz/OPI, crates/opi-bitmap/src/rules.rs:13-28):
 * content type starting with `text/plain`, the RAW body (no decompression)
 * as strict UTF-8, exactly `<digits>.bitmap` without a leading zero.
 *
 * Whether the claim is the valid bitmap for that number (the first
 * non-cursed inscription of it, rules.rs:64-95) is index state; ordpool runs
 * no bitmap index, so the viewer never says so. Mapping BMP-04 / B-60.
 */
export function bitmapClaimNumber(contentType: string | undefined, raw: Uint8Array): number | null {
  if (!contentType?.startsWith('text/plain')) return null;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return null;
  }
  return parseBitmapHeight(text);
}

/**
 * OPI drops a claim above the height of the block that inscribes it
 * (rules.rs:79). Unconfirmed: the claim is kept, the backend's bitmap route
 * renders nothing for a block above the tip. `null` height (our backend did
 * not answer) keeps it as well; the label already says validity is unknown.
 */
export function bitmapClaimFitsHeight(claim: number, height: number | 'unconfirmed' | null): boolean {
  return typeof height !== 'number' || claim <= height;
}
