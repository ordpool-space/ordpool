import { DigitalArtifactAnalyserService } from 'ordpool-parser';
import { Transaction } from '@interfaces/electrs.interface';
import { TransactionComponent } from './transaction.component';
import { TransactionRawComponent } from './transaction-raw.component';
import { PLAIN_P2PKH_TX } from '@app/shared/transaction.utils.fixtures';

// The flags of a transaction are read asynchronously. Whoever leaves for another
// transaction, or clears the page, meanwhile sees nothing of the one before.

const RBF = 1n;
const NO_RBF = 2n;

/** The fixture as a transaction of its own; the first flag bit tells the two apart. */
const txOf = (digit: string, rbf: boolean): Transaction => {
  const tx = JSON.parse(JSON.stringify(PLAIN_P2PKH_TX)) as Transaction;
  tx.txid = digit.repeat(64);
  for (const vin of tx.vin) { vin.sequence = rbf ? 0 : 0xffffffff; }
  return tx;
};
const filtersOf = (page: { filters: { key: string }[] }): string[] => page.filters.map(({ key }) => key).filter((key) => key === 'rbf' || key === 'no_rbf');

const stateService = { network: 'mainnet', latestBlockHeight: 900_000, markBlock$: { next: jest.fn() }, env: {} };
const otsKnowledge = { isOtsCommit: async () => false };

/** Holds the parser's answers back; `finish(0)` lets the first one go. */
function slowParser(): { finish: (i: number) => Promise<void> } {
  const waiting: (() => void)[] = [];
  jest.spyOn(DigitalArtifactAnalyserService, 'analyseTransaction').mockImplementation((_tx, flags) =>
    new Promise((resolve) => waiting.push(() => resolve(flags ?? 0n))));
  return { finish: async (i) => { waiting[i](); await new Promise((r) => setTimeout(r, 0)); } };
}

afterEach(() => { jest.restoreAllMocks(); });

describe('the transaction page while flags are read', () => {
  type Page = Pick<TransactionComponent, 'tx' | 'filters' | 'setFeatures' | 'featuresEnabled'> & { applyArtifactDeepLink: jest.Mock };
  const open = (): Page => Object.assign(Object.create(TransactionComponent.prototype), {
    stateService, otsKnowledge, filters: [], applyArtifactDeepLink: jest.fn(),
  });

  it('shows the flags of the transaction', async () => {
    const parser = slowParser();
    const page = open();
    page.tx = txOf('a', true);
    const run = page.setFeatures();
    await parser.finish(0);
    await run;
    expect(filtersOf(page)).toEqual(['rbf']);
    expect(page.applyArtifactDeepLink).toHaveBeenCalledTimes(1);
  });

  it('ends quietly when the page was cleared', async () => {
    const parser = slowParser();
    const page = open();
    page.tx = txOf('a', true);
    const run = page.setFeatures();
    page.tx = null;
    await parser.finish(0);
    await expect(run).resolves.toBeUndefined();
    expect(page.filters).toEqual([]);
    expect(page.applyArtifactDeepLink).not.toHaveBeenCalled();
  });

  it('leaves everything to the run of the next transaction, whichever ends first', async () => {
    for (const order of [[0, 1], [1, 0]]) {
      const parser = slowParser();
      const page = open();
      const [first, second] = [txOf('a', true), txOf('b', false)];
      page.tx = first;
      const runs = [page.setFeatures()];
      page.tx = second;
      runs.push(page.setFeatures());
      for (const i of order) {
        await parser.finish(i);
        expect([order, i, page.applyArtifactDeepLink.mock.calls.length]).toEqual([order, i, i === 1 || order[0] === 1 ? 1 : 0]);
      }
      await Promise.all(runs);
      expect(filtersOf(page)).toEqual(['no_rbf']);
      expect(BigInt(first.flags) & (RBF | NO_RBF)).toBe(RBF);
      expect(BigInt(second.flags) & (RBF | NO_RBF)).toBe(NO_RBF);
      jest.restoreAllMocks();
    }
  });
});

describe('the preview of a raw transaction while flags are read', () => {
  const open = (): TransactionRawComponent & { setupGraph: jest.Mock } => Object.assign(Object.create(TransactionRawComponent.prototype), {
    stateService, otsKnowledge, filters: [], router: { navigate: jest.fn() }, getCurrentFragments: () => '', setupGraph: jest.fn(),
  });

  it('ends quietly when the form was cleared, and draws nothing', async () => {
    const parser = slowParser();
    const page = open();
    const run = page.processTransaction(txOf('a', true), '', '');
    page.transaction = null;
    await parser.finish(0);
    await expect(run).resolves.toBeUndefined();
    expect(page.filters).toEqual([]);
    expect(page.setupGraph).not.toHaveBeenCalled();
  });
});
