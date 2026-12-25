import { CommonModule } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { ColouredCodeComponent } from '../code-viewer/coloured-code.component';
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

  it('hands the text over as JSON, and above the limit as plain text', () => {
    TestBed.configureTestingModule({ declarations: [JsonViewerComponent], imports: [CommonModule, ColouredCodeComponent] });
    const code = (text: string): HTMLElement => {
      const fixture = TestBed.createComponent(JsonViewerComponent);
      fixture.componentInstance.text = text;
      fixture.detectChanges();
      return fixture.nativeElement.querySelector('code');
    };
    expect([code('[1]').textContent, code('[1]').classList.contains('hljs')]).toEqual(['[\n  1\n]', true]);
    expect(code('x'.repeat(MAX_HIGHLIGHTED + 1)).classList.contains('hljs')).toBe(false);
  });
});
