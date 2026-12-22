import { MAX_HIGHLIGHTED } from '../code-viewer/highlight-limit';
import { JsonViewerComponent } from './json-viewer.component';

describe('json viewer', () => {
  const show = (text: string) => {
    const viewer = new JsonViewerComponent();
    viewer.text = text;
    return viewer;
  };

  it('indents JSON and has it coloured', () => {
    const viewer = show('{"a":[1]}');
    expect([viewer.formatedText, viewer.highlighted]).toEqual(['{\n  "a": [\n    1\n  ]\n}', true]);
  });

  it('shows deeply nested JSON as it is inscribed', () => {
    const nested = '['.repeat(6000) + ']'.repeat(6000);
    expect(show(nested).formatedText).toBe(nested);
  });

  it('shows JSON above the limit plain and complete, also when only its indented form is above it', () => {
    const long = JSON.stringify(['x'.repeat(MAX_HIGHLIGHTED)]);
    expect([show(long).formatedText === long, show(long).highlighted]).toEqual([true, false]);
    const wide = JSON.stringify(Array(200_000).fill(1));
    expect(wide.length).toBeLessThan(MAX_HIGHLIGHTED);
    expect(show(wide).highlighted).toBe(false);
  });
});
