import { LoopYielder } from './loop-yielder';

describe('LoopYielder', () => {
  it('is not due before the budget is spent, and is due once it is', () => {
    let clock = 1000;
    const yielder = new LoopYielder(20, () => clock);

    // the clock is read only on every CHECK_EVERY-th call
    for (let i = 1; i < LoopYielder.CHECK_EVERY; i++) {
      expect(yielder.due()).toBe(false);
    }
    clock = 1019;
    expect(yielder.due()).toBe(false); // call CHECK_EVERY, 19 ms spent

    for (let i = 1; i < LoopYielder.CHECK_EVERY; i++) {
      yielder.due();
    }
    clock = 1020;
    expect(yielder.due()).toBe(true); // call 2 * CHECK_EVERY, 20 ms spent
  });

  it('starts a fresh budget after yielding', async () => {
    let clock = 0;
    const yielder = new LoopYielder(20, () => clock);
    clock = 50;
    await yielder.yield();

    for (let i = 1; i < LoopYielder.CHECK_EVERY; i++) {
      yielder.due();
    }
    clock = 69;
    expect(yielder.due()).toBe(false);
  });

  it('lets a due timer run before the loop continues, also when the loop runs inside an I/O-style callback', async () => {
    const order: string[] = [];
    await new Promise<void>((done) => {
      // start the loop from an immediate, the phase an I/O callback continues in
      setImmediate(async () => {
        setTimeout(() => order.push('timer'), 0);
        const yielder = new LoopYielder(0, () => 0);
        order.push('before yield');
        await yielder.yield();
        order.push('after yield');
        done();
      });
    });
    expect(order).toEqual(['before yield', 'timer', 'after yield']);
  });
});
