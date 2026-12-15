import { Interval } from './ordpool-statistics-interface';

/**
 * The time bound of a chart window on `column`, measured back from `anchor`
 * (`NOW()` for block timestamps, `CURDATE()` for rollup days).
 *
 * `all` has no time bound: its window starts at the first inscription's block
 * and grows with the chain. Every statistics query and every daily rollup is
 * already bounded by height, `b.height >= getFirstInscriptionHeight(network)`
 * (ordpool-parser, 767430 on mainnet), and that bound is the window's start.
 */
export function windowCondition(interval: Interval, column: string, anchor: 'NOW()' | 'CURDATE()'): string {
  if (interval === 'all') {
    return 'TRUE';
  }
  return `${column} >= DATE_SUB(${anchor}, INTERVAL ${getSqlInterval(interval)})`;
}

export function getSqlInterval(interval: Interval): string {

  if (!interval || typeof interval !== 'string') {
    throw new Error(`Invalid interval: ${interval}`);
  }

  const match = interval.match(/^(\d+)([hwdmy])$/);

  if (!match) {
    throw new Error(`Invalid interval: ${interval}`);
  }

  const amount = match[1];
  const unit = match[2];

  switch (unit) {
    case 'h': return `${amount} HOUR`;   // Hours
    case 'd': return `${amount} DAY`;    // Days
    case 'w': return `${amount} WEEK`;   // Weeks
    case 'm': return `${amount} MONTH`;  // Months
    case 'y': return `${amount} YEAR`;   // Years
    default: throw new Error(`Unsupported interval unit: ${unit}`);
  }
}
