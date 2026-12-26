import { paintFlow } from './cube-face-painter';

/** jsdom has no 2D canvas: a stand-in context that keeps the written texts. */
function writtenTexts(paint: () => void): string[] {
  const texts: string[] = [];
  const context = new Proxy({} as Record<string, unknown>, {
    get: (own, key: string) => key === 'fillText' ? (text: string) => texts.push(text) : own[key] ?? (() => undefined),
    set: (own, key: string, value) => { own[key] = value; return true; },
  });
  const getContext = jest.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
  try { paint(); } finally { getContext.mockRestore(); }
  return texts;
}

describe('paintFlow', () => {
  it('groups the input and output counts with a no-break space', () => {
    const flow = { inputs: { count: 834, shares: [1] }, outputs: { count: 2570, shares: [1] } };
    expect(writtenTexts(() => paintFlow(256, 'sans-serif', flow as never))).toEqual(['834 in', '2\u00a0570 out']);
  });

  it('names the sides without a count until the transaction is loaded', () => {
    expect(writtenTexts(() => paintFlow(256, 'sans-serif', null))).toEqual(['in', 'out']);
  });
});
