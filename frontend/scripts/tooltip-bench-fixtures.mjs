// Builds src/resources/tooltip-bench/txs.json, the transactions the tooltip
// test bench (/dev/tooltip-bench) renders. Every transaction is a real mainnet
// transaction from ordpool-parser's captured test data (Esplora JSON); its
// ordpool flags are computed here with the parser's own analyser, as the
// backend does. Run from frontend/:
//
//   node scripts/tooltip-bench-fixtures.mjs ../../ordpool-parser/testdata [--capture]
//
// and commit the output together with the parser commit it came from.
//
// With --capture it also writes src/resources/tooltip-bench/ord.json: the
// answers of our ord instance (ord.ordpool.space) the rune viewers ask for,
// captured raw (ord writes u128 as bare JSON numbers; the bench parses them
// losslessly like OrdApiService does): /rune/<id> for every rune id the cases
// name, the reserved-name rune etched by 8993278dc19d (its 27-letter name),
// /tx/<txid> `etching` for every etching case, and /blockheight; and
// src/resources/tooltip-bench/delegates.json: the transactions the cases'
// inscriptions delegate to, from our backend (api.ordpool.space/api/tx/<id>);
// and e2e/tooltip/fixtures/previews.json: our backend's /preview/<id> answer
// for every inscription whose viewer loads a preview, plus every /content/<id>
// and /preview/<id> those answers load in turn (the E2E answers them from it,
// as production does through the /preview/* and /content/* redirects).

import { execSync } from 'child_process';
import fs from 'fs';
import { createRequire } from 'module';
import path from 'path';

const require = createRequire(path.resolve('package.json'));
const { DigitalArtifactAnalyserService } = require('ordpool-parser');

const testdata = path.resolve(process.argv[2] ?? '../../ordpool-parser/testdata');

/** [txid prefix, what the case shows]. The order is the bench's order. */
const CASES = [
  ['86c88168e0b6', 'Rune etching: 26-letter name, divisibility 18, huge premine and terms; SVG inscription'],
  ['8993278dc19d', 'Rune etching without a name (reserved name); WebP inscription'],
  ['d60988aec4c3', 'Rune etching: long spaced name DOG•DOG•…; inscription'],
  ['2bb85f4b004b', 'Rune etching with mint terms; inscription'],
  ['1b37f19c0a50', 'Rune etching with emoji symbol, turbo; empty inscription'],
  ['795e09306dba', 'Rune transfer with 13 edicts'],
  ['bc668122adc8', 'Rune transfer with one edict'],
  ['1ec45028e1f3', 'Rune mint and edict'],
  ['7f4c516ca5b7', 'Rune mint'],
  ['25d919c2f02c', 'Rune cenotaph with flaws'],
  ['0b2054579064', 'CAT-21 mint and rune mint'],
  ['430901147831', 'Inscription: short text'],
  ['511260af1f9c', 'Inscription: long text (1674 bytes)'],
  ['4b8306eb3db3', 'Inscription: JSON'],
  ['47311be09e0d', 'Inscription: HTML'],
  ['4c83f2e1d12d', 'Inscription: SVG (6 kB)'],
  ['6dc2c16a74de', 'Inscription: JavaScript'],
  ['77d65876e2e3', 'Inscription: glTF model'],
  ['60d10f6b7b6f', 'Inscription: two glTF envelopes without a body'],
  ['6b6f65ba4bc2', 'Inscription: delegate without content type or body (to an SVG)'],
  ['2e22a58a9acc', 'Inscription: AVIF image'],
  ['4e70e93bbe5a', 'Ten inscriptions in one transaction'],
  ['08c9d06afba8', 'CAT-21 mint'],
  ['08770f28ab15', 'CAT-21 mint and a long text inscription'],
  ['054cc18a8162', 'Atomical'],
  ['d8c96e3920f1', 'Atomical (small)'],
  ['914a3f3575a1', 'Atomical'],
  ['172160b29c53', 'Counterparty'],
  ['58de8f604b56', 'Counterparty (larger message)'],
  ['085e0ccbf674', 'Stamp: SVG'],
  ['9dbdb2ef0f84', 'Stamp: GIF'],
  ['da9f7bc49861', 'Stamp: application/octet-stream'],
  ['04460b129b97', 'SRC-20'],
  ['50aeb77245a9', 'SRC-20'],
  ['b74313d30090', 'SRC-721'],
  ['c18be47b3dc5', 'SRC-101'],
  ['5a15dabc8f0c', 'Labitbu'],
];

const files = fs.readdirSync(testdata);
const parserCommit = execSync('git rev-parse HEAD', { cwd: testdata }).toString().trim();
const out = { source: `ordpool-parser@${parserCommit}:testdata (captured mainnet transactions, Esplora JSON)`, cases: [] };

for (const [prefix, label] of CASES) {
  const file = files.find((f) => f.startsWith(`tx_${prefix}`) && f.endsWith('.json'));
  if (!file) { throw new Error(`no test data for ${prefix}`); }
  const tx = JSON.parse(fs.readFileSync(path.join(testdata, file), 'utf8'));
  const flags = await DigitalArtifactAnalyserService.analyseTransaction(tx, 0n);
  out.cases.push({ id: prefix, label, ordpoolFlags: flags.toString(), tx });
}

const target = path.resolve('src/resources/tooltip-bench/txs.json');
fs.mkdirSync(path.dirname(target), { recursive: true });
fs.writeFileSync(target, JSON.stringify(out));
console.log(`${out.cases.length} cases, ${fs.statSync(target).size} bytes -> ${target}`);

if (process.argv.includes('--capture')) {
  const ORD = 'https://ord.ordpool.space';
  const { DigitalArtifactsParserService } = require('ordpool-parser');
  const get = async (p) => {
    const r = await fetch(ORD + p, { headers: { Accept: 'application/json' } });
    return { status: r.status, body: await r.text() };
  };
  const runeIds = new Set();
  const etchingTxids = [];
  for (const c of out.cases) {
    for (const a of DigitalArtifactsParserService.parse(c.tx)) {
      if (a.type !== 'Runestone') { continue; }
      const r = a.runestone ?? {};
      for (const e of r.edicts ?? []) { runeIds.add(`${e.id.block}:${e.id.tx}`); }
      if (r.mint) { runeIds.add(`${r.mint.block}:${r.mint.tx}`); }
      if (r.etching || a.cenotaph?.etching) { etchingTxids.push(c.tx.txid); }
    }
  }
  const ord = { source: `${ORD}, captured ${new Date().toISOString()}`, rune: {}, txEtching: {}, blockheight: null };
  for (const id of runeIds) { ord.rune[id] = await get(`/rune/${id}`); }
  const reserved = await get('/rune/AAAAAAAAAAAAAAABDUSSSGDWRKP');
  ord.reservedRune = reserved;
  const reservedId = JSON.parse(reserved.body).id;
  ord.rune[reservedId] = reserved;
  for (const txid of etchingTxids) {
    const r = await get(`/tx/${txid}`);
    ord.txEtching[txid] = r.status === 200 ? (JSON.parse(r.body).etching ?? null) : null;
  }
  ord.blockheight = Number((await get('/blockheight')).body);
  const ordTarget = path.resolve('src/resources/tooltip-bench/ord.json');
  fs.writeFileSync(ordTarget, JSON.stringify(ord));
  console.log(`ord: ${Object.keys(ord.rune).length} runes, ${etchingTxids.length} etchings, reserved ${reservedId}, height ${ord.blockheight} -> ${ordTarget}`);

  const BACKEND = 'https://api.ordpool.space';
  const API = `${BACKEND}/api`;
  const delegates = { source: `${API}/tx/<txid>, captured ${new Date().toISOString()}`, txs: {} };
  // The tooltip shows a transaction's first artifact only ("+ N more digital artifacts").
  for (const c of out.cases) {
    const a = DigitalArtifactsParserService.parse(c.tx)[0];
    const d = a?.type === 'Inscription' ? a.getDelegate() : undefined;
    if (!d) { continue; }
    const txid = d.split('i')[0];
    if (out.cases.some((x) => x.tx.txid === txid)) { continue; }
    const r = await fetch(`${API}/tx/${txid}`);
    if (!r.ok) { throw new Error(`delegate ${txid}: ${r.status}`); }
    delegates.txs[txid] = await r.json();
  }
  const delegatesTarget = path.resolve('src/resources/tooltip-bench/delegates.json');
  fs.writeFileSync(delegatesTarget, JSON.stringify(delegates));
  console.log(`delegates: ${Object.keys(delegates.txs).length} transactions -> ${delegatesTarget}`);

  // The viewers load /preview/<id> for these content types (inscription-viewer).
  const PREVIEWED = /^(text\/html|image\/svg|model\/|image\/avif)/;
  const queue = [];
  const seen = new Set();
  const enqueue = (kind, id) => { const k = `${kind}/${id}`; if (!seen.has(k)) { seen.add(k); queue.push([kind, id]); } };
  // The tooltip shows a transaction's first artifact only ("+ N more digital artifacts").
  for (const c of out.cases) {
    const a = DigitalArtifactsParserService.parse(c.tx)[0];
    if (a?.type !== 'Inscription') { continue; }
    if (PREVIEWED.test(a.contentType ?? '')) { enqueue('preview', a.inscriptionId); }
    const d = a.getDelegate();
    if (d) { enqueue('preview', d); }
  }
  const previews = { source: `${BACKEND}/{preview,content}/<id>, captured ${new Date().toISOString()}`, responses: {} };
  while (queue.length) {
    const [kind, id] = queue.shift();
    const r = await fetch(`${BACKEND}/${kind}/${id}`);
    const body = Buffer.from(await r.arrayBuffer());
    previews.responses[`${kind}/${id}`] = { status: r.status, contentType: r.headers.get('content-type'), body: body.toString('base64') };
    const type = r.headers.get('content-type') ?? '';
    if (/html|svg|javascript|css|json|text/.test(type)) {
      for (const m of body.toString('utf8').matchAll(/\/(content|preview)\/([0-9a-f]{64}i\d+)/g)) { enqueue(m[1], m[2]); }
    }
  }
  const previewsTarget = path.resolve('e2e/tooltip/fixtures/previews.json');
  fs.mkdirSync(path.dirname(previewsTarget), { recursive: true });
  fs.writeFileSync(previewsTarget, JSON.stringify(previews));
  console.log(`previews: ${Object.keys(previews.responses).length} responses, ${fs.statSync(previewsTarget).size} bytes -> ${previewsTarget}`);
}
