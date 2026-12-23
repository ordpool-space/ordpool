import { Pipe, PipeTransform } from '@angular/core';
import { formatCount, formatFeeRateLabel, shortenIdentifier } from 'ordpool-sdk';

/**
 * FAMILY_UX.md "One format per kind of value, from the SDK", for templates.
 * A value that is not there yet shows as nothing.
 */

/** A txid, inscription id or address: `6fb976ab…442799i0`. The element carries the full value in its `title`. */
@Pipe({ name: 'ordpoolShortId', standalone: true })
export class OrdpoolShortIdPipe implements PipeTransform {
  transform(value: string | null | undefined): string {
    return value ? shortenIdentifier(value) : '';
  }
}

/**
 * How many of something there are, grouped with no-break spaces: `63 786`.
 * Never for a block height, a cat number or a sat number: those are names and
 * stay ungrouped. A fraction (a virtual size in quarters) keeps at most two decimals.
 */
@Pipe({ name: 'ordpoolCount', standalone: true })
export class OrdpoolCountPipe implements PipeTransform {
  transform(value: number | bigint | null | undefined): string {
    if (value === null || value === undefined) { return ''; }
    if (typeof value === 'bigint' || Number.isSafeInteger(value)) { return formatCount(value); }
    const [whole, decimals] = String(Math.round(value * 100) / 100).split('.');
    return Number.isSafeInteger(Number(whole)) ? formatCount(Number(whole)) + (decimals ? `.${decimals}` : '') : String(value);
  }
}

/** A fee rate with at most two decimals and its unit: `2.79 sat/vB`. */
@Pipe({ name: 'ordpoolFeeRate', standalone: true })
export class OrdpoolFeeRatePipe implements PipeTransform {
  transform(value: number | string | null | undefined): string {
    // A DECIMAL column of the backend arrives as text ("2.79").
    return value === null || value === undefined || value === '' ? '' : formatFeeRateLabel(Number(value));
  }
}

/** All of them, for a module or a test bed to import. */
export const ORDPOOL_FORMAT_PIPES = [OrdpoolCountPipe, OrdpoolFeeRatePipe, OrdpoolShortIdPipe];
