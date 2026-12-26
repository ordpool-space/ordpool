import { Transaction } from '@interfaces/electrs.interface';
import { cachedTransactions } from './cached-transactions';

describe('cachedTransactions', () => {
  it('asks once per transaction, again after a failure, and forgets the oldest', async () => {
    const asked: string[] = [];
    let fail = true;
    const load = cachedTransactions(async (txid) => {
      asked.push(txid);
      if (txid === 'bad' && fail) throw new Error('down');
      return { txid } as Transaction;
    }, undefined, 2);
    await Promise.all([load('a'), load('a')]);
    expect(asked).toEqual(['a']);
    await expect(load('bad')).rejects.toThrow('down');
    fail = false;
    expect((await load('bad')).txid).toBe('bad');
    expect(asked).toEqual(['a', 'bad', 'bad']);
    await load('c');
    await load('a');
    expect(asked).toEqual(['a', 'bad', 'bad', 'c', 'a']);
  });
});
