import { Pipe, PipeTransform } from '@angular/core';

/**
 * The `rounding` (digitsInfo) a median fee rate uses in a block or mempool cell:
 * whole sat/vB at 10 and above, and `null` below so the FeeRoundingPipe applies
 * its sub-10 default of two decimals. A sub-10 rate such as 0.17 sat/vB keeps
 * its decimals instead of rounding to a misleading "0", while a busy-chain rate
 * like 38 sat/vB reads as a clean whole number. `null` means "let the
 * FeeRoundingPipe pick the digits by magnitude".
 */
export function medianFeeRoundingMode(fee: number): string | null {
  return fee >= 10 ? '1.0-0' : null;
}

@Pipe({
  name: 'medianFeeRounding',
  standalone: false,
})
export class MedianFeeRoundingPipe implements PipeTransform {
  transform(fee: number): string | null {
    return medianFeeRoundingMode(fee);
  }
}
