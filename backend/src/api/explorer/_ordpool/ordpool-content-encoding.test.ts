import { decideContentEncoding, isAcceptableEncoding, notAcceptableMessage } from './ordpool-content-encoding';

// Cases from ord's own suite (cat21-ord f11b6073,
// src/subcommand/server/accept_encoding.rs tests) plus the branches of
// `content_encoding()` and `content_response` they do not cover.
describe('isAcceptableEncoding follows ord AcceptEncoding::is_acceptable', () => {
  it.each([
    ['deflate;q=0.5, gzip;q=1.0, br;q=0.8', 'deflate', true],
    ['deflate;q=0.5, gzip;q=1.0, br;q=0.8', 'gzip', true],
    ['deflate;q=0.5, gzip;q=1.0, br;q=0.8', 'br', true],
    ['deflate;q=0.5, gzip;q=1.0, br;q=0.8', 'bzip2', false],
    ['gzip, deflate, br', 'deflate', true],
    ['gzip, deflate, br', 'bzip2', false],
    // Cloudflare's origin request header (developers.cloudflare.com, compression)
    ['br, gzip', 'br', true],
    ['br, gzip', 'gzip', true],
    ['br, gzip', 'text/plain', false],
    // case-sensitive compare
    ['br, gzip', 'BR', false],
    // a missing request header is the empty string, which only "" matches
    [undefined, 'br', false],
    [undefined, '', true],
    ['br, gzip', '', false],
    // not visible ASCII: HeaderValue::to_str fails, never acceptable
    ['br, gzip, brü', 'brü', false],
  ])('Accept-Encoding %p, encoding %p -> %p', (accept, encoding, expected) => {
    expect(isAcceptableEncoding(accept, encoding)).toBe(expected);
  });
});

describe('decideContentEncoding follows ord content_response', () => {
  it('serves without an encoding header when the inscription has none', () => {
    expect(decideContentEncoding(undefined, 'br, gzip')).toEqual({ kind: 'none' });
  });

  it('forwards an encoding the request accepts', () => {
    expect(decideContentEncoding('br', 'br, gzip')).toEqual({ kind: 'forward', encoding: 'br' });
  });

  it('FLD-10: answers 406 for an encoding the request does not accept (live case 4e70e93b..2030i8, encoding text/plain)', () => {
    expect(decideContentEncoding('text/plain', 'br, gzip')).toEqual({ kind: 'not-acceptable', encoding: 'text/plain' });
  });

  it('answers 406 for an empty encoding when the request lists encodings', () => {
    expect(decideContentEncoding('', 'br, gzip')).toEqual({ kind: 'not-acceptable', encoding: '' });
  });

  it('treats an encoding with a control character as absent, because HeaderValue::from_str rejects it', () => {
    expect(decideContentEncoding('b\nr', 'br, gzip')).toEqual({ kind: 'none' });
  });
});

describe('notAcceptableMessage matches ord ServerError::NotAcceptable', () => {
  it('names the request header when present', () => {
    expect(notAcceptableMessage('text/plain', 'br, gzip'))
      .toBe('inscription content encoding `text/plain` is not acceptable. `Accept-Encoding` header: `br, gzip`');
  });

  it('says the header is missing when absent', () => {
    expect(notAcceptableMessage('br', undefined))
      .toBe('inscription content encoding `br` is not acceptable. `Accept-Encoding` header not present');
  });
});
