import { bitmapClaimFitsHeight, bitmapClaimNumber } from './bitmap-claim';

const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);

// OPI crates/opi-bitmap/src/rules.rs:13-28 and :79 (mapping BMP-04)
describe('bitmapClaimNumber follows OPI bitmap_number and is_valid_bitmap', () => {
  it('BMP-04: reads <digits>.bitmap from a text/plain body', () => {
    expect(bitmapClaimNumber('text/plain;charset=utf-8', bytes('840000.bitmap'))).toBe(840000);
    expect(bitmapClaimNumber('text/plain', bytes('0.bitmap'))).toBe(0);
  });

  it('ignores any other content type', () => {
    expect(bitmapClaimNumber('text/html', bytes('840000.bitmap'))).toBeNull();
    expect(bitmapClaimNumber(undefined, bytes('840000.bitmap'))).toBeNull();
  });

  it('rejects a leading zero, whitespace and non-ASCII digits', () => {
    expect(bitmapClaimNumber('text/plain', bytes('0840000.bitmap'))).toBeNull();
    expect(bitmapClaimNumber('text/plain', bytes('840000.bitmap\n'))).toBeNull();
    expect(bitmapClaimNumber('text/plain', bytes('８４.bitmap'))).toBeNull();
  });

  it('reads the raw body: invalid UTF-8 is no claim', () => {
    expect(bitmapClaimNumber('text/plain', new Uint8Array([0xff, 0x2e]))).toBeNull();
  });
});

describe('bitmapClaimFitsHeight', () => {
  it('drops a claim above the inscribing block\'s height', () => {
    expect(bitmapClaimFitsHeight(840001, 840000)).toBe(false);
    expect(bitmapClaimFitsHeight(840000, 840000)).toBe(true);
  });

  it('keeps it while unconfirmed or when the height is unknown', () => {
    expect(bitmapClaimFitsHeight(840001, 'unconfirmed')).toBe(true);
    expect(bitmapClaimFitsHeight(840001, null)).toBe(true);
  });
});
