import { Request, Response } from 'express';

import generalOrdpoolRoutes from './ordpool.routes';
import ordpoolInscriptionsApi from './ordpool-inscriptions.api';
import ordpoolStampsApi from './ordpool-stamps.api';
import ordpoolAtomicalsApi from './ordpool-atomicals.api';
import { DigitalArtifactType } from 'ordpool-parser';

// Same factory-mock pattern as ordpool.routes.test.ts: short-circuit the
// module-load chain so the suite boots without a real config file.
jest.mock('../../blocks', () => ({ __esModule: true, default: { getCurrentBlockHeight: jest.fn() } }));
jest.mock('../../ordpool-missing-stats', () => ({ __esModule: true, default: { getLastSuccessAt: jest.fn(), getBlocksPerMinute: jest.fn() } }));
jest.mock('../../ordpool-alkanes-metadata', () => ({ __esModule: true, default: { $getAlkaneMetadata: jest.fn() } }));
jest.mock('../../bitcoin/bitcoin-api-factory', () => ({ __esModule: true, default: { $getBlockHash: jest.fn() } }));
jest.mock('../../../repositories/OrdpoolBlocksRepository', () => ({ __esModule: true, default: {} }));
jest.mock('../../../repositories/OrdpoolSkippedBlocksRepository', () => ({ __esModule: true, default: {} }));
jest.mock('../../../repositories/OrdpoolOtsRepository', () => ({ __esModule: true, default: {} }));
jest.mock('./ordpool-inscriptions.api', () => ({
  __esModule: true,
  default: {
    $getInscriptionOrDelegeate: jest.fn(),
    $getFirstImageInscription: jest.fn(),
  },
}));
jest.mock('./ordpool-stamps.api', () => ({ __esModule: true, default: { $getStamp: jest.fn() } }));
jest.mock('./ordpool-atomicals.api', () => ({ __esModule: true, default: { $getFirstAtomicalImage: jest.fn() } }));
jest.mock('./ordpool-statistics.api', () => ({ __esModule: true, default: {} }));
jest.mock('../../../config', () => ({
  __esModule: true,
  default: {
    MEMPOOL: { NETWORK: 'mainnet', API_URL_PREFIX: '/api/v1/' }, HIDDEN: { INSCRIPTIONS: [] },
    ESPLORA_PROXY: jest.requireActual('../../_ordpool/esplora-proxy-defaults').ESPLORA_PROXY_DEFAULTS,
  },
}));

const TXID = '6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799';

function makeRes() {
  const res: Partial<Response> = {};
  res.setHeader = jest.fn();
  res.status = jest.fn().mockImplementation(() => res);
  res.json = jest.fn().mockImplementation(() => res);
  res.send = jest.fn().mockImplementation(() => res);
  return res as Response & { status: jest.Mock; send: jest.Mock; setHeader: jest.Mock };
}

function fakeInscription(): any {
  return {
    contentType: 'image/png',
    contentSize: 0,
    getContentEncoding: () => undefined,
    getDataRaw: () => new Uint8Array(),
    getDelegates: () => [],
    getDelegate: () => undefined,
    hasBody: true,
  };
}

describe('getInscriptionContent route handler dispatch', () => {
  // isValidTxid lives in ordpool-parser and has its own dedicated unit test in
  // inscription-parser.service.helper.spec.ts. Here we verify the route handler
  // dispatches on it correctly.

  beforeEach(() => {
    jest.resetAllMocks();
    // The fragment shader / atlas test plan: bare txid path must reach
    // $getFirstImageInscription, full inscription-id path must reach the
    // existing $getInscriptionOrDelegeate. Each test verifies one branch.
  });

  it('routes a bare txid to $getFirstImageInscription', async () => {
    (ordpoolInscriptionsApi.$getFirstImageInscription as jest.Mock).mockResolvedValue(fakeInscription());
    const req = { params: { inscriptionId: TXID } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getInscriptionContent(req, res);

    expect(ordpoolInscriptionsApi.$getFirstImageInscription).toHaveBeenCalledWith(TXID);
    expect(ordpoolInscriptionsApi.$getInscriptionOrDelegeate).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('routes a txid+iN to $getInscriptionOrDelegeate', async () => {
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue(fakeInscription());
    const req = { params: { inscriptionId: `${TXID}i0` } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getInscriptionContent(req, res);

    expect(ordpoolInscriptionsApi.$getInscriptionOrDelegeate).toHaveBeenCalledWith(`${TXID}i0`);
    expect(ordpoolInscriptionsApi.$getFirstImageInscription).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('routes txid+i37 to $getInscriptionOrDelegeate (multi-digit indices stay on the inscription path)', async () => {
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue(fakeInscription());
    const req = { params: { inscriptionId: `${TXID}i37` } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getInscriptionContent(req, res);

    expect(ordpoolInscriptionsApi.$getInscriptionOrDelegeate).toHaveBeenCalledWith(`${TXID}i37`);
    expect(ordpoolInscriptionsApi.$getFirstImageInscription).not.toHaveBeenCalled();
  });

  it('returns 404 when first-image lookup yields nothing', async () => {
    (ordpoolInscriptionsApi.$getFirstImageInscription as jest.Mock).mockResolvedValue(undefined);
    const req = { params: { inscriptionId: TXID } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getInscriptionContent(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.send).toHaveBeenCalledWith('Transaction or inscription not found.');
  });

  it('returns 404 when inscription-id lookup yields nothing', async () => {
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue(undefined);
    const req = { params: { inscriptionId: `${TXID}i0` } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getInscriptionContent(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 400 when no id is supplied at all', async () => {
    const req = { params: {} } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getInscriptionContent(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(ordpoolInscriptionsApi.$getFirstImageInscription).not.toHaveBeenCalled();
    expect(ordpoolInscriptionsApi.$getInscriptionOrDelegeate).not.toHaveBeenCalled();
  });

  it('returns 500 with a generic body when the resolver throws, never the upstream error string', async () => {
    // Load-bearing: the catch must NOT leak the error into the public body.
    // Reverting it to `'Internal server error: ' + error` sends
    // 'Internal server error: Error: boom' and fails this exact-body assertion.
    (ordpoolInscriptionsApi.$getFirstImageInscription as jest.Mock).mockRejectedValue(new Error('boom'));
    const req = { params: { inscriptionId: TXID } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getInscriptionContent(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith('Internal server error.');
    expect(res.send).not.toHaveBeenCalledWith(expect.stringContaining('boom'));
  });
});

describe('getInscriptionPreview route handler', () => {
  beforeEach(() => jest.resetAllMocks());

  it('returns 404 when the lookup yields nothing', async () => {
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue(undefined);
    const req = { params: { inscriptionId: `${TXID}i0` } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getInscriptionPreview(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.send).toHaveBeenCalledWith('Transaction or inscription not found.');
  });

  it('returns 500 with a generic body when the resolver throws, never the upstream error string', async () => {
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockRejectedValue(new Error('boom'));
    const req = { params: { inscriptionId: `${TXID}i0` } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getInscriptionPreview(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith('Internal server error.');
    expect(res.send).not.toHaveBeenCalledWith(expect.stringContaining('boom'));
  });
});

describe('getStampContent route handler', () => {

  const fakeStamp: any = {
    type: DigitalArtifactType.Stamp,
    contentType: 'image/png',
    contentSize: 4,
    getDataRaw: () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    getContent: () => '',
    getDataUri: () => 'data:image/png;base64,...',
  };

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('serves the stamp bytes with its content-type when found', async () => {
    (ordpoolStampsApi.$getStamp as jest.Mock).mockResolvedValue(fakeStamp);
    const req = { params: { txid: TXID } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getStampContent(req, res);

    expect(ordpoolStampsApi.$getStamp).toHaveBeenCalledWith(TXID);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'image/png');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Length', 4);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 400 for an invalid txid', async () => {
    const req = { params: { txid: 'not-a-txid' } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getStampContent(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(ordpoolStampsApi.$getStamp).not.toHaveBeenCalled();
  });

  it('returns 400 for an inscription-shaped id (must be bare txid)', async () => {
    const req = { params: { txid: `${TXID}i0` } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getStampContent(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(ordpoolStampsApi.$getStamp).not.toHaveBeenCalled();
  });

  it('returns 404 when the txid carries no stamp', async () => {
    (ordpoolStampsApi.$getStamp as jest.Mock).mockResolvedValue(undefined);
    const req = { params: { txid: TXID } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getStampContent(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 500 with a generic body when the resolver throws, never the upstream error string', async () => {
    (ordpoolStampsApi.$getStamp as jest.Mock).mockRejectedValue(new Error('boom'));
    const req = { params: { txid: TXID } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getStampContent(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith('Internal server error.');
    expect(res.send).not.toHaveBeenCalledWith(expect.stringContaining('boom'));
  });
});

describe('getAtomicalContent route handler', () => {

  const fakeFile: any = {
    name: 'image.png',
    contentType: 'image/png',
    data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    getContent: () => '',
    getData: () => '',
    getDataUri: () => 'data:image/png;base64,...',
  };

  beforeEach(() => {
    jest.resetAllMocks();
  });

  it('serves the first image-bearing file when one is found', async () => {
    (ordpoolAtomicalsApi.$getFirstAtomicalImage as jest.Mock).mockResolvedValue(fakeFile);
    const req = { params: { txid: TXID } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getAtomicalContent(req, res);

    expect(ordpoolAtomicalsApi.$getFirstAtomicalImage).toHaveBeenCalledWith(TXID);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'image/png');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Length', 4);
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('returns 400 for an invalid txid', async () => {
    const req = { params: { txid: 'nope' } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getAtomicalContent(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(ordpoolAtomicalsApi.$getFirstAtomicalImage).not.toHaveBeenCalled();
  });

  it('returns 404 when no image-bearing file exists in the atomical', async () => {
    (ordpoolAtomicalsApi.$getFirstAtomicalImage as jest.Mock).mockResolvedValue(undefined);
    const req = { params: { txid: TXID } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getAtomicalContent(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('returns 500 with a generic body when the resolver throws, never the upstream error string', async () => {
    (ordpoolAtomicalsApi.$getFirstAtomicalImage as jest.Mock).mockRejectedValue(new Error('boom'));
    const req = { params: { txid: TXID } } as unknown as Request;
    const res = makeRes();

    await (generalOrdpoolRoutes as any).getAtomicalContent(req, res);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith('Internal server error.');
    expect(res.send).not.toHaveBeenCalledWith(expect.stringContaining('boom'));
  });
});

describe('served content carries the ord-compatible Content-Security-Policy', () => {
  // Attacker-inscribed HTML is served on the cookieless api.ordpool.space
  // origin; the CSP mirrors ord's content CSP so the content may inline-script
  // / eval / use data: + blob: (as on ord) but cannot reach an arbitrary
  // external host. https://ord.ordpool.space is allowed for cross-origin /r/*
  // recursion (api.ordpool.space 301-redirects /r/* there); https://ordinals.com
  // for content that references it by absolute URL.
  const CSP =
    "default-src 'self' https://ord.ordpool.space https://ordinals.com 'unsafe-eval' 'unsafe-inline' data: blob:";

  beforeEach(() => jest.resetAllMocks());

  it('sets the CSP when serving inscription content', async () => {
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue(fakeInscription());
    const req = { params: { inscriptionId: `${TXID}i0` } } as unknown as Request;
    const res = makeRes();
    await (generalOrdpoolRoutes as any).getInscriptionContent(req, res);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Security-Policy', CSP);
  });

  it('sets the CSP when serving a stamp', async () => {
    (ordpoolStampsApi.$getStamp as jest.Mock).mockResolvedValue({
      type: DigitalArtifactType.Stamp,
      contentType: 'image/png',
      contentSize: 4,
      getDataRaw: () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    } as any);
    const req = { params: { txid: TXID } } as unknown as Request;
    const res = makeRes();
    await (generalOrdpoolRoutes as any).getStampContent(req, res);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Security-Policy', CSP);
  });

  it('sets the CSP when serving an atomical file', async () => {
    (ordpoolAtomicalsApi.$getFirstAtomicalImage as jest.Mock).mockResolvedValue({
      name: 'image.png',
      contentType: 'image/png',
      data: new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    } as any);
    const req = { params: { txid: TXID } } as unknown as Request;
    const res = makeRes();
    await (generalOrdpoolRoutes as any).getAtomicalContent(req, res);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Security-Policy', CSP);
  });
});

// A malformed id is a client error: 400 before any lookup, so it never reaches
// the 500 branch that writes to the error log.
describe('malformed inscription ids on /content and /preview', () => {
  beforeEach(() => jest.resetAllMocks());

  it.each(['not-an-id', `${TXID}x0`, `${TXID}i`, TXID.slice(1)])('/content answers 400 for %j', async (inscriptionId) => {
    const res = makeRes();
    await (generalOrdpoolRoutes as any).getInscriptionContent({ params: { inscriptionId } } as unknown as Request, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith('Invalid inscription ID.');
    expect(ordpoolInscriptionsApi.$getInscriptionOrDelegeate).not.toHaveBeenCalled();
    expect(ordpoolInscriptionsApi.$getFirstImageInscription).not.toHaveBeenCalled();
  });

  it.each(['not-an-id', TXID, `${TXID}i`])('/preview answers 400 for %j', async (inscriptionId) => {
    const res = makeRes();
    await (generalOrdpoolRoutes as any).getInscriptionPreview({ params: { inscriptionId } } as unknown as Request, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith('Invalid inscription ID.');
    expect(ordpoolInscriptionsApi.$getInscriptionOrDelegeate).not.toHaveBeenCalled();
  });
});

describe('content encoding negotiation on /content and direct /preview (mapping FLD-10)', () => {
  beforeEach(() => jest.resetAllMocks());

  // text/html is a type ord's /preview serves through content_response
  // (getPreviewIframe in the parser's preview table: renderDirectly)
  function encoded(encoding: string | undefined): any {
    return { ...fakeInscription(), contentType: 'text/html;charset=utf-8', contentSize: 3, getContent: async () => '<p>', getDataRaw: () => new Uint8Array([1, 2, 3]), getContentEncoding: () => encoding };
  }

  async function serve(handler: string, encoding: string | undefined, acceptEncoding: string | undefined) {
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue(encoded(encoding));
    const headers = acceptEncoding === undefined ? {} : { 'accept-encoding': acceptEncoding };
    const req = { params: { inscriptionId: `${TXID}i0` }, headers } as unknown as Request;
    const res = makeRes();
    await (generalOrdpoolRoutes as any)[handler](req, res);
    return res;
  }

  it('answers 406 with ord\'s message for an encoding the request does not accept', async () => {
    const res = await serve('getInscriptionContent', 'text/plain', 'br, gzip');
    expect(res.status).toHaveBeenCalledWith(406);
    expect(res.send).toHaveBeenCalledWith('inscription content encoding `text/plain` is not acceptable. `Accept-Encoding` header: `br, gzip`');
    expect(res.setHeader).not.toHaveBeenCalledWith('Content-Encoding', expect.anything());
  });

  it('forwards an accepted encoding with status 200', async () => {
    const res = await serve('getInscriptionContent', 'br', 'br, gzip');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Encoding', 'br');
  });

  it('answers 406 when the request sends no Accept-Encoding at all', async () => {
    const res = await serve('getInscriptionContent', 'br', undefined);
    expect(res.status).toHaveBeenCalledWith(406);
    expect(res.send).toHaveBeenCalledWith('inscription content encoding `br` is not acceptable. `Accept-Encoding` header not present');
  });

  it('serves an unencoded inscription with status 200 and no encoding header', async () => {
    const res = await serve('getInscriptionContent', undefined, 'br, gzip');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.setHeader).not.toHaveBeenCalledWith('Content-Encoding', expect.anything());
  });

  it('applies the same rule when /preview renders the content directly', async () => {
    const res = await serve('getInscriptionPreview', 'text/plain', 'br, gzip');
    expect(res.status).toHaveBeenCalledWith(406);
  });
});

describe('body and content type on /content, as ord r.rs:302-308 and :333-335 (mapping FLD-02, FLD-26)', () => {
  beforeEach(() => jest.resetAllMocks());

  async function serve(fields: { contentType?: string; hasBody: boolean; bytes?: number[] }) {
    const bytes = new Uint8Array(fields.bytes ?? []);
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue({
      ...fakeInscription(), contentType: fields.contentType, hasBody: fields.hasBody, contentSize: bytes.length, getDataRaw: () => bytes,
    });
    const req = { params: { inscriptionId: `${TXID}i0` }, headers: { 'accept-encoding': 'br, gzip' } } as unknown as Request;
    const res = makeRes();
    await (generalOrdpoolRoutes as any).getInscriptionContent(req, res);
    return res;
  }

  it('FLD-02: content type, no body: 404 no-store (live 60d10f6b..492ai0, model/gltf-binary)', async () => {
    const res = await serve({ contentType: 'model/gltf-binary', hasBody: false });
    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.send).toHaveBeenCalledWith(`inscription ${TXID}i0 content not found`);
    expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  it('no content type, no body: 404 (live 16a230cb..e448i0)', async () => {
    const res = await serve({ hasBody: false });
    expect(res.status).toHaveBeenCalledWith(404);
  });

  it('no content type, empty body: 200 application/octet-stream with no bytes', async () => {
    const res = await serve({ hasBody: true });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/octet-stream');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Length', 0);
  });

  it('content type, empty body: 200 with that type', async () => {
    const res = await serve({ contentType: 'text/plain', hasBody: true });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/plain');
  });

  it('FLD-26: no content type with bytes: 200 application/octet-stream (live 4b9a822a..7553i0)', async () => {
    const res = await serve({ hasBody: true, bytes: [1, 2, 3] });
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/octet-stream');
  });

  it('a content type that is no header value falls back to application/octet-stream', async () => {
    const res = await serve({ contentType: 'text/plain\n', hasBody: true, bytes: [1] });
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'application/octet-stream');
  });

  it('a non-ASCII content type goes out as its UTF-8 bytes', async () => {
    const res = await serve({ contentType: 'text/ü', hasBody: true, bytes: [1] });
    const sent = (res.setHeader as jest.Mock).mock.calls.find(([name]) => name === 'Content-Type')[1] as string;
    expect(Buffer.from(sent, 'latin1')).toEqual(Buffer.from('text/ü', 'utf8'));
  });
});

// ord's /preview serves an iframe type (html, svg with a body) through
// content_response, so the encoding rule decides before anything is decoded
// (mapping FLD-10; ordpool-parser rendersDirectly, d8caafa). A real envelope
// through the real parser: text/html, content-encoding br, a body that is no
// brotli stream.
describe('/preview of a directly rendered type with an encoding (mapping FLD-10)', () => {
  const { InscriptionParserService } = jest.requireActual('ordpool-parser');
  const hex = (s: string): string => Buffer.from(s, 'utf8').toString('hex');
  const push = (h: string): string => (h.length / 2).toString(16).padStart(2, '0') + h;
  const script = '0063' + push(hex('ord')) + '0101' + push(hex('text/html')) + '0109' + push(hex('br')) + '00' + push('deadbeef') + '68';
  const inscription = InscriptionParserService.parse({ txid: TXID, vin: [{ witness: [script, 'c0' + '11'.repeat(32)] }], vout: [] })[0];

  beforeEach(() => jest.resetAllMocks());

  async function preview(acceptEncoding: string) {
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue(inscription);
    const req = { params: { inscriptionId: `${TXID}i0` }, headers: { 'accept-encoding': acceptEncoding } } as unknown as Request;
    const res = makeRes();
    await (generalOrdpoolRoutes as any).getInscriptionPreview(req, res);
    return res;
  }

  it('FLD-10b: answers 406 when the request does not accept the encoding, instead of a decode-failure page', async () => {
    const res = await preview('gzip');
    expect(res.status).toHaveBeenCalledWith(406);
    expect(res.send).toHaveBeenCalledWith('inscription content encoding `br` is not acceptable. `Accept-Encoding` header: `gzip`');
  });

  it('forwards the raw body with its encoding when the request accepts it', async () => {
    const res = await preview('br, gzip');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.setHeader).toHaveBeenCalledWith('Content-Encoding', 'br');
    expect(res.setHeader).toHaveBeenCalledWith('Content-Type', 'text/html');
  });
});

// The Cloudflare edge caches these four paths with respect-origin TTLs, so the
// header decides what the edge keeps: a served answer a year at the edge and a
// day in the browser (a purge reaches only the edge), every other answer nothing.
describe('cache-control on /content, /preview, /stamp-content and /atomical-content', () => {
  const SERVED = 'public, max-age=86400, s-maxage=31536000, no-transform';
  const OTHER_TXID = 'ab'.repeat(32);
  const hiddenList: string[] = jest.requireMock('../../../config').default.HIDDEN.INSCRIPTIONS;

  /** A response that keeps the last value per header, as express does. */
  function headerRes() {
    const headers: Record<string, unknown> = {};
    const res: any = {};
    res.setHeader = (k: string, v: unknown) => { headers[k.toLowerCase()] = v; return res; };
    res.status = jest.fn().mockImplementation(() => res);
    res.send = jest.fn().mockImplementation(() => res);
    res.json = jest.fn().mockImplementation(() => res);
    return { res, headers };
  }

  async function call(handler: string, params: Record<string, string>, acceptEncoding = 'br, gzip') {
    const { res, headers } = headerRes();
    await (generalOrdpoolRoutes as any)[handler]({ params, headers: { 'accept-encoding': acceptEncoding } } as unknown as Request, res);
    return { status: (res.status as jest.Mock).mock.calls.at(-1)?.[0], cacheControl: headers['cache-control'] };
  }

  beforeEach(() => {
    jest.resetAllMocks();
    hiddenList.length = 0;
  });
  afterAll(() => { hiddenList.length = 0; });

  it('a served answer is a year at the edge, a day in the browser, never immutable, never transformed', async () => {
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue({ ...fakeInscription(), contentType: 'text/plain' });
    (ordpoolStampsApi.$getStamp as jest.Mock).mockResolvedValue({ contentType: 'image/png', getDataRaw: () => new Uint8Array([1]) });
    (ordpoolAtomicalsApi.$getFirstAtomicalImage as jest.Mock).mockResolvedValue({ contentType: 'image/png', data: new Uint8Array([1]) });
    expect(await call('getInscriptionContent', { inscriptionId: `${TXID}i0` })).toEqual({ status: 200, cacheControl: SERVED });
    // /preview through its HTML template (an image) and rendered directly (text/html)
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue({ ...fakeInscription(), getContent: async () => '', getDataUri: async () => 'data:image/png;base64,' });
    expect(await call('getInscriptionPreview', { inscriptionId: `${TXID}i0` })).toEqual({ status: 200, cacheControl: SERVED });
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue({ ...fakeInscription(), contentType: 'text/html;charset=utf-8', getContent: async () => '<p>' });
    expect(await call('getInscriptionPreview', { inscriptionId: `${TXID}i0` })).toEqual({ status: 200, cacheControl: SERVED });
    expect(await call('getStampContent', { txid: TXID })).toEqual({ status: 200, cacheControl: SERVED });
    expect(await call('getAtomicalContent', { txid: TXID })).toEqual({ status: 200, cacheControl: SERVED });
  });

  it('400, 404, 406, 451 and 500 are no-store on all four paths', async () => {
    const results: Array<[string, unknown, unknown]> = [];
    const record = async (label: string, handler: string, params: Record<string, string>, acceptEncoding?: string) => {
      const r = await call(handler, params, acceptEncoding);
      results.push([label, r.status, r.cacheControl]);
    };

    await record('content 400', 'getInscriptionContent', { inscriptionId: 'nope' });
    await record('preview 400', 'getInscriptionPreview', { inscriptionId: 'nope' });
    await record('stamp 400', 'getStampContent', { txid: 'nope' });
    await record('atomical 400', 'getAtomicalContent', { txid: 'nope' });

    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue(undefined);
    (ordpoolStampsApi.$getStamp as jest.Mock).mockResolvedValue(undefined);
    (ordpoolAtomicalsApi.$getFirstAtomicalImage as jest.Mock).mockResolvedValue(undefined);
    await record('content 404', 'getInscriptionContent', { inscriptionId: `${TXID}i0` });
    await record('preview 404', 'getInscriptionPreview', { inscriptionId: `${TXID}i0` });
    await record('stamp 404', 'getStampContent', { txid: TXID });
    await record('atomical 404', 'getAtomicalContent', { txid: TXID });

    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockResolvedValue({ ...fakeInscription(), getContentEncoding: () => 'br' });
    await record('content 406', 'getInscriptionContent', { inscriptionId: `${TXID}i0` }, 'gzip');

    hiddenList.push(OTHER_TXID);
    await record('content 451', 'getInscriptionContent', { inscriptionId: `${OTHER_TXID}i0` });
    await record('preview 451', 'getInscriptionPreview', { inscriptionId: `${OTHER_TXID}i0` });
    await record('stamp 451', 'getStampContent', { txid: OTHER_TXID });
    await record('atomical 451', 'getAtomicalContent', { txid: OTHER_TXID });
    hiddenList.length = 0;

    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockRejectedValue(new Error('down'));
    (ordpoolStampsApi.$getStamp as jest.Mock).mockRejectedValue(new Error('down'));
    (ordpoolAtomicalsApi.$getFirstAtomicalImage as jest.Mock).mockRejectedValue(new Error('down'));
    await record('content 500', 'getInscriptionContent', { inscriptionId: `${TXID}i0` });
    await record('preview 500', 'getInscriptionPreview', { inscriptionId: `${TXID}i0` });
    await record('stamp 500', 'getStampContent', { txid: TXID });
    await record('atomical 500', 'getAtomicalContent', { txid: TXID });

    expect(results).toEqual(results.map(([label]) => [label, Number(label.split(' ')[1]), 'no-store']));
  });
});

// A content route whose Esplora read got no slot of the shared limiter in time.
describe('busy Esplora on the content routes', () => {
  const { EsploraBusyError } = jest.requireActual('../../_ordpool/esplora-proxy-limits');

  it.each([
    ['getInscriptionContent', { inscriptionId: `${TXID}i0` }],
    ['getInscriptionPreview', { inscriptionId: `${TXID}i0` }],
    ['getStampContent', { txid: TXID }],
    ['getAtomicalContent', { txid: TXID }],
  ])('%s answers 503 with Retry-After and no-store', async (handler, params) => {
    jest.resetAllMocks();
    const busy = new EsploraBusyError('tx');
    (ordpoolInscriptionsApi.$getInscriptionOrDelegeate as jest.Mock).mockRejectedValue(busy);
    (ordpoolStampsApi.$getStamp as jest.Mock).mockRejectedValue(busy);
    (ordpoolAtomicalsApi.$getFirstAtomicalImage as jest.Mock).mockRejectedValue(busy);
    const headers: Record<string, unknown> = {};
    const res: any = {};
    res.setHeader = (k: string, v: unknown) => { headers[k.toLowerCase()] = v; return res; };
    res.status = jest.fn().mockImplementation(() => res);
    res.type = jest.fn().mockImplementation(() => res);
    res.send = jest.fn().mockImplementation(() => res);
    await (generalOrdpoolRoutes as any)[handler]({ params, headers: { 'accept-encoding': 'br' } } as unknown as Request, res);
    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.send).toHaveBeenCalledWith('busy, retry shortly');
    expect([headers['retry-after'], headers['cache-control']]).toEqual(['5', 'no-store']);
  });
});
