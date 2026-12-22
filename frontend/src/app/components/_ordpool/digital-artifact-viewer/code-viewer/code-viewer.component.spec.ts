import { TestBed } from '@angular/core/testing';
import { Highlight, HIGHLIGHT_OPTIONS } from 'ngx-highlightjs';
import { CommonModule } from '@angular/common';
import { CodeViewerComponent } from './code-viewer.component';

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
});
