import { isValidInscriptionId } from 'ordpool-parser';

/**
 * HACK -- Ordpool: the recursion endpoints and what each of them answers.
 *
 * The paths are ord's own, written as in its router (`src/subcommand/server.rs`,
 * ordinals/ord 54cb52c8dd088f995cc81569c673808d37e58e08); the test compares them
 * with the captured list. A path that is not in this table is not forwarded.
 *
 * - `content`: the bytes of the inscription named by the path. Refused when it
 *   is hidden.
 * - `content of sat`: the bytes of an inscription the path does not name. The
 *   ord instance says which one it is, and `/content/<id>` answers.
 * - `open`: ids, numbers and raw chain data, answered by the ord instance.
 */
export type RecursionAnswer = 'content' | 'content of sat' | 'open';

export const RECURSION_ROUTES: Readonly<Record<string, RecursionAnswer>> = {
  '/blockhash': 'open',
  '/blockhash/{height}': 'open',
  '/blockheight': 'open',
  '/blocktime': 'open',
  '/r/block/{query}': 'open',
  '/r/blockhash': 'open',
  '/r/blockhash/{height}': 'open',
  '/r/blockheight': 'open',
  '/r/blockinfo/{query}': 'open',
  '/r/blocktime': 'open',
  '/r/children/{inscription_id}': 'open',
  '/r/children/{inscription_id}/inscriptions': 'open',
  '/r/children/{inscription_id}/inscriptions/{page}': 'open',
  '/r/children/{inscription_id}/{page}': 'open',
  '/r/inscription/{inscription_id}': 'open',
  '/r/metadata/{inscription_id}': 'open',
  '/r/parents/{inscription_id}': 'open',
  '/r/parents/{inscription_id}/inscriptions': 'open',
  '/r/parents/{inscription_id}/inscriptions/{page}': 'open',
  '/r/parents/{inscription_id}/{page}': 'open',
  '/r/sat/{sat_number}': 'open',
  '/r/sat/{sat_number}/at/{index}': 'open',
  '/r/sat/{sat_number}/at/{index}/content': 'content of sat',
  '/r/sat/{sat_number}/{page}': 'open',
  '/r/tx/{txid}': 'open',
  '/r/undelegated-content/{inscription_id}': 'content',
  '/r/utxo/{outpoint}': 'open',
};

export type RecursionTarget =
  | { answer: 'open' }
  /** `path` is the one spelling of this content. */
  | { answer: 'content'; id: string; path: string }
  /** `path` answers which inscription it is. */
  | { answer: 'content of sat'; path: string };

const ROUTES = Object.entries(RECURSION_ROUTES).map(([route, answer]) => ({ answer, segments: route.split('/') }));
const isParameter = (segment: string): boolean => segment.startsWith('{');

/**
 * What a path asks for: undefined when it is no recursion endpoint, 'malformed'
 * when it cannot be read, holds a separator or a control character inside a
 * segment, or names content by something that is no inscription id.
 *
 * Read as ord reads it: split first, then every segment decoded once.
 */
export function readRecursionPath(pathname: string): RecursionTarget | 'malformed' | undefined {
  let segments: string[];
  try {
    segments = pathname.split('/').map(decodeURIComponent);
  } catch {
    return 'malformed';
  }
  // No id, number, sat or outpoint has one of these, and nobody behind us shall read a second path out of a parameter.
  // eslint-disable-next-line no-control-regex
  if (segments.some((s) => /[/\\\x00-\x1f\x7f]/.test(s))) { return 'malformed'; }
  const route = ROUTES.find((r) => r.segments.length === segments.length
    && r.segments.every((s, i) => isParameter(s) ? segments[i] !== '' : s === segments[i]));
  if (!route) { return undefined; }
  if (route.answer === 'open') { return { answer: 'open' }; }

  if (route.answer === 'content of sat') {
    return { answer: route.answer, path: segments.slice(0, -1).map(encodeURIComponent).join('/') };
  }
  const n = route.segments.findIndex(isParameter);
  const id = segments[n].toLowerCase();
  if (!isValidInscriptionId(id)) { return 'malformed'; }
  return { answer: route.answer, id, path: route.segments.map((s, i) => i === n ? id : s).join('/') };
}

/**
 * Whether a content address is written the one way our own pages write it. The
 * same content answers to other spellings (upper case, percent signs, a sat);
 * those are not kept anywhere, so clearing a content clears its address.
 */
export function isOwnSpelling(originalUrl: string): boolean {
  return /^\/(content|preview|stamp-content|atomical-content|r\/undelegated-content)\/[0-9a-f]{64}(i(0|[1-9]\d*))?$/.test(originalUrl.split('?')[0]);
}
