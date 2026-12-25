import { DigitalArtifact, DigitalArtifactsParserService, DigitalArtifactType, ParsedCat21, ParsedInscription, ParsedRunestone } from 'ordpool-parser';
import type { RuneBalance } from 'ordpool-sdk';
import { Transaction } from '@interfaces/electrs.interface';
import { artifactArt } from '@components/_ordpool/cube-world/cube-face-artifact';
import { artifactsShownAt, pickArtifact, protocolOf } from '@components/_ordpool/cube-world/cube-face-content';
import {
  createdRuneName, edictAmountText, edictDestination, edictResultOutputs, effectTense, etchingAmountText, etchingOutcome, isEtchedRuneRef,
  mintEffect, outputReceived, pendingDecisionText, runeAmountText, RuneEntryFacts, TxPosition, UNCOMMON_GOODS_MINT, uncommonGoodsMintEffect,
} from '@components/_ordpool/digital-artifact-viewer/runestone-viewer/runestone-effects';

/** What stands beside the panel's text. */
export type PanelPicture =
  | { kind: 'image'; src: string; pixelated: boolean }
  /** drawn by the shared inscription preview, in its sandbox */
  | { kind: 'inscription'; inscription: ParsedInscription }
  | { kind: 'symbol'; symbol: string };

/** What a transaction carries, in the panel's words. Every string is shown as text. */
export interface PanelContent {
  title: string;
  /** The protocol the panel tells about, as the filter chips label it; the others are named beside it. */
  protocol: string;
  /** What the row "Also carries" says instead of the bare "Rune", for a runestone beside the artifact shown. */
  runeBeside: string | null;
  /** The rune's name. */
  name: string | null;
  lines: string[];
  picture: PanelPicture | null;
  /** Every lookup was answered, and by an index that has the transaction's block: the content is final and can be kept. */
  complete: boolean;
}

/** A rune as our ord instance knows it. */
export interface PanelRune {
  name: string;
  facts: RuneEntryFacts;
}

/** What only an index knows. Each rejects when it gets no answer. */
export interface PanelLookups {
  /** null: no such rune */
  rune(block: bigint, tx: number): Promise<PanelRune | null>;
  ordHeight(): Promise<number>;
  /** null: the transaction etched no rune */
  etching(txid: string): Promise<string | null>;
  outputRunes(outpoint: string): Promise<{ spent: boolean; runes: Record<string, RuneBalance> } | null>;
  /** null: cat21-ord has none for this mint */
  catNumber(txid: string): Promise<number | null>;
  /** a full transaction: a delegate's content is in the witness of its own */
  transaction(txid: string): Promise<Transaction>;
}

/** At most this many edicts or receiving outputs are listed (and looked up); the rest is counted. */
const MAX_ROWS = 2;
/** At most this much of an inscribed text. */
const MAX_TEXT = 120;

type Draft = Omit<PanelContent, 'complete' | 'protocol' | 'runeBeside'> & {
  /** Whether an etching created its rune; undefined while nobody can tell. */
  created?: boolean;
};

/** What `tx` carries, or null when nothing the block's height allows. */
export async function panelContent(tx: Transaction, height: number | null, network: string, lookups: PanelLookups): Promise<PanelContent | null> {
  const list = artifactsShownAt(DigitalArtifactsParserService.parse(tx), height, network);
  const chosen = pickArtifact(list, height, network);
  if (!chosen) return null;
  // In a block, but electrs still calls it unconfirmed: what it says of the block comes later.
  let complete = height === null || !!tx.status?.confirmed;
  const ask = (<T>(answer: Promise<T>): Promise<T | undefined> => answer.catch(() => {
    // No answer is an answer of its own here: the panel says the lookup failed, and asks again next time.
    complete = false;
    return undefined;
  })) as Ask;
  ask.again = () => { complete = false; };
  const { created: _, ...draft } = await describe(chosen, list, tx, lookups, ask);
  const stone = chosen.type === DigitalArtifactType.Runestone ? undefined : list.find((a) => a.type === DigitalArtifactType.Runestone);
  const runeBeside = stone ? await runeBesideText(stone as ParsedRunestone, tx, lookups, ask) : null;
  return { ...draft, protocol: protocolOf(chosen.type), runeBeside, complete };
}

interface Ask {
  <T>(answer: Promise<T>): Promise<T | undefined>;
  /** The answers so far hold for now only: ask again the next time. */
  again(): void;
}

async function describe(chosen: DigitalArtifact, list: DigitalArtifact[], tx: Transaction, lookups: PanelLookups, ask: Ask): Promise<Draft> {
  switch (chosen.type) {
    case DigitalArtifactType.Runestone:
      return runeContent(chosen as ParsedRunestone, tx, lookups, ask);
    case DigitalArtifactType.Inscription: {
      const inscription = chosen as ParsedInscription;
      const count = list.filter((a) => a.type === DigitalArtifactType.Inscription).length;
      const lines = [inscription.contentType?.split(';')[0].trim() || 'Shows the content of another inscription (delegate).'];
      if (count > 1) lines.push(`The first of ${count} inscriptions in this transaction.`);
      const shown = inscription.contentType ? inscription : await delegateOf(inscription, lookups, ask);
      return { title: 'Inscription', name: null, lines, picture: shown ? await inscriptionPicture(shown) : null };
    }
    case DigitalArtifactType.Cat21: {
      const cat = chosen as ParsedCat21;
      // The parser draws the cat, or its placeholder for one that still waits for its block.
      const picture: PanelPicture = { kind: 'image', src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cat.getImage())}`, pixelated: true };
      if (!cat.blockId) return { title: 'Cat', name: null, lines: ['This transaction will mint a cat once it confirms.'], picture };
      const number = await ask(lookups.catNumber(tx.txid));
      // cat21-ord has not indexed the block yet, or did not answer.
      if (number == null) ask.again();
      return { title: number == null ? 'Cat' : `Cat #${number}`, name: null, lines: ['This transaction minted a cat.'], picture };
    }
    default: {
      const art = await artifactArt(chosen, () => Promise.resolve(null));
      const title = protocolOf(chosen.type);
      if (art?.kind === 'image') return { title, name: null, lines: [], picture: { kind: 'image', src: (art.image as HTMLImageElement).src, pixelated: art.pixelated } };
      if (art?.kind === 'text') return { title: art.title, name: null, lines: [art.text.length > MAX_TEXT ? `${art.text.slice(0, MAX_TEXT)}…` : art.text], picture: null };
      if (art?.kind === 'label') return { title: art.title, name: null, lines: art.subtitle ? [art.subtitle] : [], picture: null };
      return { title, name: null, lines: [], picture: null };
    }
  }
}

/** An image comes from the parser as it is; everything else is drawn by the shared preview, in its sandbox. */
async function inscriptionPicture(inscription: ParsedInscription): Promise<PanelPicture> {
  const art = await artifactArt(inscription, () => Promise.resolve(null));
  return art?.kind === 'image'
    ? { kind: 'image', src: (art.image as HTMLImageElement).src, pixelated: art.pixelated }
    : { kind: 'inscription', inscription };
}

/** The inscription whose content `inscription` shows, or null when it cannot be read or has no content of its own. */
async function delegateOf(inscription: ParsedInscription, lookups: PanelLookups, ask: Ask): Promise<ParsedInscription | null> {
  const id = inscription.getDelegate();
  if (!id) return null;
  const tx = await ask(lookups.transaction(id.split('i')[0]));
  const delegate = tx && DigitalArtifactsParserService.parse(tx)
    .find((a) => a.type === DigitalArtifactType.Inscription && (a as ParsedInscription).inscriptionId === id) as ParsedInscription | undefined;
  return delegate?.contentType ? delegate : null;
}

/**
 * A rune's symbol. `null` is ord's answer that the rune has none, which ord
 * shows as ¤; `undefined` means no single rune is known here, and that shows nothing.
 */
function symbolPicture(symbol: string | null | undefined): PanelPicture | null {
  return symbol === undefined ? null : { kind: 'symbol', symbol: symbol || '¤' };
}

/**
 * What a runestone does, in the rules of the runestone viewer
 * (runestone-effects.ts). Only what the transaction and our ord instance
 * settle is said as done; everything else stays an attempt.
 */
async function runeContent(parsed: ParsedRunestone, tx: Transaction, lookups: PanelLookups, ask: Ask): Promise<Draft> {
  const position: TxPosition = {
    height: tx.status?.confirmed ? tx.status.block_height ?? null : 'unconfirmed',
    ordHeight: await ask(lookups.ordHeight()) ?? null,
  };
  // Until ord has indexed the transaction's block, whatever it says of its runes can still change.
  if (typeof position.height !== 'number' || position.ordHeight === null || position.ordHeight < position.height) ask.again();
  const done = effectTense(position) === 'done';
  if (parsed.cenotaph) {
    return {
      title: 'Cenotaph', name: null, picture: null,
      lines: [done ? 'A malformed runestone: all runes in this transaction were burned.' : 'A malformed runestone: all runes in this transaction will be burned once it confirms.'],
    };
  }
  const stone = parsed.runestone;
  if (stone?.etching) return etchingContent(stone.etching, position, tx, lookups, ask);
  if (stone?.mint) return mintContent(stone.mint, position, lookups, ask);
  return transferContent(stone?.edicts ?? [], stone?.pointer, position, tx, lookups, ask);
}

/**
 * The rune of a runestone beside another artifact. "New rune" only when ord
 * says this transaction created it; null when there is no name to tell.
 */
async function runeBesideText(parsed: ParsedRunestone, tx: Transaction, lookups: PanelLookups, ask: Ask): Promise<string | null> {
  const etching = parsed.cenotaph ? undefined : parsed.runestone?.etching;
  const { name, created } = await runeContent(parsed, tx, lookups, ask);
  // An id in place of a name: the rune is unknown.
  if (!name || /^\d+:\d+$/.test(name)) return null;
  if (!etching) return `Rune: ${name}`;
  if (created === false) return null;
  return created ? `New rune: ${name}` : `Rune etching: ${name}`;
}

async function etchingContent(etching: NonNullable<NonNullable<ParsedRunestone['runestone']>['etching']>, position: TxPosition, tx: Transaction, lookups: PanelLookups, ask: Ask): Promise<Draft> {
  const outcome = etchingOutcome(await ask(lookups.etching(tx.txid)), position);
  const lines: string[] = [];
  switch (outcome.kind) {
    case 'created':
      lines.push('This transaction created the rune.');
      if (etching.premine) lines.push(`Premined: ${etchingAmountText(etching.premine, etching.divisibility, etching.symbol)}`);
      break;
    case 'rejected':
      lines.push('The protocol rejected the etching: it created no rune.');
      break;
    case 'unknown':
      lines.push(pendingDecisionText(outcome.reason, 'etching'));
  }
  return { title: 'New rune (etching)', name: createdRuneName(outcome) ?? etching.runeName ?? null, lines, picture: symbolPicture(etching.symbol ?? null), created: outcome.kind === 'unknown' ? undefined : outcome.kind === 'created' };
}

/** Exported for its test: a mint of a rune with a cap, which no captured transaction here is. */
export async function mintContent(mint: { block: bigint; tx: number }, position: TxPosition, lookups: PanelLookups, ask: Ask): Promise<Draft> {
  const goods = mint.block === 1n && mint.tx === 0;
  const rune = await ask(lookups.rune(mint.block, mint.tx));
  const effect = goods ? uncommonGoodsMintEffect(position) : mintEffect(rune === undefined ? undefined : rune?.facts ?? null, position);
  const amount = goods
    // Without ord's answer the amount still holds, the symbol is left out.
    ? rune ? runeAmountText(BigInt(UNCOMMON_GOODS_MINT.amountText), 0, rune.facts.symbol) : UNCOMMON_GOODS_MINT.amountText
    : rune ? runeAmountText(rune.facts.terms?.amount ?? 0n, rune.facts.divisibility, rune.facts.symbol) : null;
  const line = ((): string => {
    switch (effect.kind) {
      case 'credited': return `Minted: ${amount ?? 'an amount too large to show exactly'}`;
      case 'will-credit': return `Will mint ${amount} once the transaction confirms in a block before ${effect.end}.`;
      case 'no-such-rune': return 'No effect: there was no rune with this id.';
      case 'not-mintable': return 'No effect: this rune had no open mint.';
      case 'not-open-yet': return `No effect: the mint opens at block ${effect.start}.`;
      case 'closed': return `No effect: the mint had closed at block ${effect.end}.`;
      case 'cap-zero': return 'No effect: this rune allowed no mints.';
      case 'unknown': return pendingDecisionText(effect.reason, 'mint');
    }
  })();
  const title = effect.kind === 'credited' ? 'Rune mint' : 'Rune mint attempt';
  return { title, name: rune?.name ?? (goods ? 'UNCOMMON•GOODS' : `${mint.block}:${mint.tx}`), lines: [line], picture: symbolPicture(rune?.facts.symbol) };
}

type Edict = NonNullable<NonNullable<ParsedRunestone['runestone']>['edicts']>[number];

async function transferContent(edicts: readonly Edict[], pointer: number | undefined, position: TxPosition, tx: Transaction, lookups: PanelLookups, ask: Ask): Promise<Draft> {
  const opReturns = new Set(tx.vout.flatMap((v, i) => (v.scriptpubkey_type === 'op_return' ? [i] : [])));
  // Runes no edict names go to the pointer's output, else to the first one that is no OP_RETURN.
  const rest = pointer ?? tx.vout.findIndex((_, i) => !opReturns.has(i));
  const { height, ordHeight } = position;
  if (typeof height === 'number' && ordHeight !== null && ordHeight >= height) {
    const { vouts } = edictResultOutputs([...edicts], tx.vout.length, opReturns);
    const wanted = [...new Set([...vouts, ...(rest >= 0 && !opReturns.has(rest) ? [rest] : [])])].slice(0, MAX_ROWS + 1);
    const answers = await Promise.all(wanted.map(async (vout) => ({ vout, answer: await ask(lookups.outputRunes(`${tx.txid}:${vout}`)) })));
    const piles = answers.flatMap(({ vout, answer }) => {
      const got = outputReceived(vout, answer);
      return got.kind === 'received' ? got.piles.map((p) => ({ ...p, vout, symbol: answer?.runes[p.name]?.symbol })) : [];
    });
    if (piles.length) {
      const one = new Set(piles.map((p) => p.name)).size === 1;
      const lines = piles.slice(0, MAX_ROWS).map((p) => `Output ${p.vout} received ${p.amount}${one ? '' : ` ${p.name}`}`);
      if (piles.length > MAX_ROWS || vouts.length > wanted.length) lines.push('More outputs received runes.');
      return { title: 'Rune transfer', name: one ? piles[0].name : null, lines, picture: symbolPicture(one ? piles[0].symbol : undefined) };
    }
    if (answers.length && vouts.length <= MAX_ROWS && answers.every(({ vout, answer }) => outputReceived(vout, answer).kind === 'none')) {
      return { title: 'Runestone', name: null, picture: null, lines: ['No output received runes.'] };
    }
  }
  if (!edicts.length) {
    const target = pointer === undefined ? 'the first output that is not an OP_RETURN' : `output ${pointer}`;
    return {
      title: 'Runestone', name: null, picture: null,
      lines: [typeof height === 'number' ? `Any runes in the inputs moved to ${target}.` : `Any runes in the inputs will move to ${target} once the transaction confirms.`],
    };
  }
  // Spent since, not indexed or not confirmed: the instructions are certain, what they moved is not.
  const shown = await Promise.all(edicts.slice(0, MAX_ROWS).map(async (edict) => ({
    edict, rune: isEtchedRuneRef(edict.id) ? null : await ask(lookups.rune(BigInt(edict.id.block), edict.id.tx)),
  })));
  const one = edicts.every((e) => e.id.block === edicts[0].id.block && e.id.tx === edicts[0].id.tx) ? shown[0].rune : undefined;
  const lines = shown.map(({ edict, rune }) => {
    if (rune === null) return 'Ignored: no such rune';
    const destination = edictDestination(edict.output, tx.vout.length);
    const to = destination.kind === 'all-outputs' ? 'every output except OP_RETURN' : `output ${edict.output}`;
    const name = one ? '' : ` ${rune?.name ?? `${edict.id.block}:${edict.id.tx}`}`;
    return `${edictAmountText(edict.amount, rune?.facts ?? null)}${name} to ${to}`;
  });
  if (edicts.length > MAX_ROWS) lines.push(`And ${edicts.length - MAX_ROWS} more.`);
  if (height === 'unconfirmed') lines.push('Nothing moves before the transaction confirms.');
  return { title: 'Rune transfer instructions', name: one?.name ?? null, lines, picture: symbolPicture(one?.facts.symbol) };
}
