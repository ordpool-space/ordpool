/**
 * HACK -- Ordpool: ord's content-encoding negotiation for `/content` and
 * directly rendered `/preview`, ported from ordinals/ord 0.27.0
 * (cat21-ord f11b6073):
 *
 * - `Inscription::content_encoding` (src/inscriptions/inscription.rs:263-265)
 *   is `HeaderValue::from_str(..).ok()`: a value with a control character is
 *   no header value, so ord serves the body as if no encoding were set.
 * - `AcceptEncoding::is_acceptable` (src/subcommand/server/accept_encoding.rs:27-38)
 *   splits the request's `Accept-Encoding` on `,`, drops `;q=...`, trims and
 *   compares case-sensitively. A missing request header counts as `""`. A
 *   value that is not visible ASCII (`HeaderValue::to_str`) never matches.
 * - `content_response` (src/subcommand/server/r.rs:310-331) forwards the
 *   encoding when it is acceptable, otherwise answers 406. ord's `--decompress`
 *   branch is off by default and stays off here: we never decompress on the
 *   server (decompression bombs, see `sendInscription`).
 *
 * Behind Cloudflare the request header seen here is Cloudflare's own
 * `accept-encoding: br, gzip`, not the visitor's, so `br` and `gzip` are
 * always acceptable on api.ordpool.space and every other encoding gets 406.
 * Mapping row FLD-10 in `docs/ord-envelope-mapping.md`.
 */

export type ContentEncodingDecision =
  | { kind: 'none' }
  | { kind: 'forward'; encoding: string }
  | { kind: 'not-acceptable'; encoding: string };

/** `http::HeaderValue::from_str`: rejects bytes below 0x20 except tab, and 0x7f. */
function isHeaderValue(value: string): boolean {
  for (const byte of Buffer.from(value, 'utf8')) {
    if ((byte < 0x20 && byte !== 0x09) || byte === 0x7f) {
      return false;
    }
  }
  return true;
}

/** `http::HeaderValue::to_str`: succeeds only for visible ASCII and tab. */
function isVisibleAscii(value: string): boolean {
  for (const byte of Buffer.from(value, 'utf8')) {
    if (!(byte === 0x09 || (byte >= 0x20 && byte < 0x7f))) {
      return false;
    }
  }
  return true;
}

export function isAcceptableEncoding(acceptEncoding: string | undefined, encoding: string): boolean {
  if (!isVisibleAscii(encoding)) {
    return false;
  }
  return (acceptEncoding ?? '')
    .split(',')
    .some((value) => value.split(';')[0].trim() === encoding);
}

export function decideContentEncoding(
  contentEncoding: string | undefined,
  acceptEncoding: string | undefined,
): ContentEncodingDecision {
  if (contentEncoding === undefined || !isHeaderValue(contentEncoding)) {
    return { kind: 'none' };
  }
  if (isAcceptableEncoding(acceptEncoding, contentEncoding)) {
    return { kind: 'forward', encoding: contentEncoding };
  }
  return { kind: 'not-acceptable', encoding: contentEncoding };
}

/** ord's 406 body (src/subcommand/server/error.rs, `NotAcceptable`). */
export function notAcceptableMessage(encoding: string, acceptEncoding: string | undefined): string {
  let message = `inscription content encoding \`${encoding}\` is not acceptable.`;
  if (acceptEncoding !== undefined) {
    message += ` \`Accept-Encoding\` header: \`${acceptEncoding}\``;
  } else {
    message += ' `Accept-Encoding` header not present';
  }
  return message;
}

/**
 * Node joins repeated `Accept-Encoding` lines into one string already; the
 * array arm only exists in the header type.
 */
export function requestAcceptEncoding(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value.join(', ') : value;
}
