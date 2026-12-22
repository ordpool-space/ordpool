import { TestBed } from '@angular/core/testing';
import { Highlight, HIGHLIGHT_OPTIONS } from 'ngx-highlightjs';
import { CommonModule } from '@angular/common';
import { CodeViewerComponent } from './code-viewer.component';
import * as layout from './format-code';
import { MAX_HIGHLIGHTED } from './highlight-limit';

/** The code viewer with the real highlighter and its real languages. */
describe('code viewer', () => {
  /** A CommonJS module as webpack's import() hands it out. */
  const loaded = (module: unknown) => Promise.resolve({ default: module });

  async function render(text: string, contentType: string | undefined): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      declarations: [CodeViewerComponent],
      imports: [CommonModule, Highlight],
      providers: [{
        provide: HIGHLIGHT_OPTIONS,
        useValue: {
          coreLibraryLoader: () => loaded(require('highlight.js/lib/core')),
          languages: {
            json: () => loaded(require('highlight.js/lib/languages/json')),
            yaml: () => loaded(require('highlight.js/lib/languages/yaml')),
            javascript: () => loaded(require('highlight.js/lib/languages/javascript')),
            css: () => loaded(require('highlight.js/lib/languages/css')),
          },
        },
      }],
    });
    const fixture = TestBed.createComponent(CodeViewerComponent);
    fixture.componentInstance.textAndContentType = { text, contentType };
    fixture.detectChanges();
    const code = (fixture.nativeElement as HTMLElement).querySelector('code') as HTMLElement;
    // The highlighter sets the code when its languages are there.
    await new Promise<void>((resolve) => {
      if (code.querySelector('span')) return resolve();
      new MutationObserver(() => { if (code.querySelector('span')) resolve(); }).observe(code, { childList: true, subtree: true });
    });
    return code;
  }
  const marked = (code: HTMLElement, kind: string) => [...code.querySelectorAll(`.hljs-${kind}`)].map((e) => e.textContent);

  it('indents a minified script and colours it as JavaScript', async () => {
    const code = await render(`function f(){return "a"}${'f();'.repeat(60)}`, 'text/javascript');
    expect(code.textContent).toMatch(/^function f\(\)\{\n {2}return "a"\n\}\nf\(\);\n/);
    expect(marked(code, 'keyword')).toEqual(['function', 'return']);
    expect(marked(code, 'string')).toEqual(['"a"']);
  });

  it('indents a minified stylesheet and colours it as CSS', async () => {
    const code = await render('p{color:red}'.repeat(20), 'text/css;charset=utf-8');
    expect(code.textContent).toMatch(/^p\{\n {2}color:red\n\}\np\{/);
    expect(marked(code, 'attribute')).toEqual(Array(20).fill('color'));
  });

  it('shows YAML as it is, coloured as YAML', async () => {
    const code = await render('a: "b"', 'application/yaml');
    expect(code.textContent).toBe('a: "b"');
    expect(marked(code, 'attr')).toEqual(['a:']);
  });

  it('lays out a library as long as the three.js inscribed on chain', () => {
    const viewer = new CodeViewerComponent();
    const statement = 'let a=1;';
    viewer.textAndContentType = { text: statement.repeat(Math.ceil(671_193 / statement.length)), contentType: 'text/javascript' };
    expect(viewer.highlighted).toBe(true);
    expect(viewer.formatedText.startsWith('let a=1;\nlet a=1;\n')).toBe(true);
  });

  it('shows text above the limit plain and complete', () => {
    TestBed.configureTestingModule({ declarations: [CodeViewerComponent], imports: [CommonModule, Highlight], providers: [{ provide: HIGHLIGHT_OPTIONS, useValue: {} }] });
    const fixture = TestBed.createComponent(CodeViewerComponent);
    const text = 'a;'.repeat(MAX_HIGHLIGHTED / 2) + 'b';
    fixture.componentInstance.textAndContentType = { text, contentType: 'text/javascript' };
    fixture.detectChanges();
    const code = (fixture.nativeElement as HTMLElement).querySelector('code') as HTMLElement;
    expect(code.textContent === text).toBe(true);
    expect(code.classList).not.toContain('hljs');
  });

  it('shows the inscribed code when laying it out fails, and reports the failure', () => {
    const failure = new Error('layout failed');
    const layOut = jest.spyOn(layout, 'formatCode').mockImplementation(() => { throw failure; });
    const report = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const viewer = new CodeViewerComponent();
    viewer.textAndContentType = { text: 'a;b', contentType: 'text/javascript' };
    expect(viewer.formatedText).toBe('a;b');
    expect(report).toHaveBeenCalledWith(expect.any(String), failure);
    layOut.mockRestore();
    report.mockRestore();
  });
});
