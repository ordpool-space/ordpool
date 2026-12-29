/**
 * @test-kind unit
 * Real:   every template and script of the app as it is on disk, the templates read by Angular's own parser
 * Faked:  nothing
 * Proves: a page inside ordpool.space may run scripts and nothing else, so an inscription never reads the browser storage of ordpool.space, where the history lies; a new frame without that sandbox fails here
 * Not:    the headers of /content and /preview (backend: content-policy.test.ts), the frame a browser really builds (bitmap-3d-faces.e2e, mempool-3d.e2e)
 */
import { parseTemplate } from '@angular/compiler';
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import * as ts from 'typescript';

const app = __dirname;
const LOCKED = 'allow-scripts';

/** The frames that show no inscription. Both are mempool's, and neither is on a page of ordpool.space. */
const OTHER: Record<string, string | null> = {
  // The embed of X, on its own host.
  'components/twitter-widget/twitter-widget.component.html': 'allow-scripts allow-presentation',
  // The status page of each server of the operator.
  'components/server-health/server-status.component.html': null,
};

const files = (readdirSync(app, { recursive: true }) as string[]).map((f) => f.split('\\').join('/')).sort();
const templates = files.filter((f) => f.endsWith('.html'));
const scripts = files.filter((f) => /\.(ts|js)$/.test(f) && !/\.spec\.ts$/.test(f));

type Node = Record<string, unknown>;
type Frame = { file: string; tag: string; sandbox: string | null };

/** What can hold a page of its own. */
const TAGS = ['iframe', 'frame', 'embed', 'object'];

/** The frames of one template. A bound sandbox counts as none: its value is not known here. */
function framesOf(file: string, text: string): Frame[] {
  const { nodes, errors } = parseTemplate(text, file);
  if (errors?.length) { throw new Error(`${file}: ${errors[0].msg}`); }
  const found: Frame[] = [];
  const seen = new Set<unknown>();
  const walk = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) { return; }
    seen.add(value);
    if (Array.isArray(value)) { value.forEach(walk); return; }
    const node = value as Node;
    if (typeof node['name'] === 'string' && Array.isArray(node['children']) && TAGS.includes(node['name'])) {
      const own = (node['attributes'] as { name: string; value: string }[]).find((a) => a.name === 'sandbox');
      found.push({ file, tag: node['name'], sandbox: own ? own.value : null });
    }
    // The spans point back at the whole source and hold no elements.
    Object.entries(node).forEach(([key, child]) => { if (!/span$/i.test(key)) { walk(child); } });
  };
  walk(nodes);
  return found;
}

/** The frames a script builds: the ones it creates, and the ones in any text it carries, an inline template included. */
function framesOfScript(file: string, text: string): Frame[] {
  if (!TAGS.some((tag) => text.includes(tag))) { return []; }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: Frame[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && /^createElement(NS)?$/.test(node.expression.name.text)) {
      const tag = node.arguments[node.arguments.length - 1];
      if (tag && ts.isStringLiteralLike(tag) && TAGS.includes(tag.text.toLowerCase())) {
        found.push({ file, tag: tag.text.toLowerCase(), sandbox: sandboxSetIn(node) });
      }
    }
    if ((ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) && new RegExp(`<(${TAGS.join('|')})[\\s>]`, 'i').test(node.getText())) {
      found.push(...framesOf(file, node.getText().slice(1, -1)));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** What the function that creates the element sets as its sandbox; two values or a computed one count as none. */
function sandboxSetIn(created: ts.Node): string | null {
  let scope = created;
  while (scope.parent && !ts.isFunctionLike(scope)) { scope = scope.parent; }
  const values: (string | null)[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'setAttribute') {
      const [name, value] = node.arguments;
      if (ts.isStringLiteralLike(name) && name.text === 'sandbox') { values.push(ts.isStringLiteralLike(value) ? value.text : null); }
    }
    // el.sandbox = …, el.sandbox.add(…)
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'sandbox') { values.push(null); }
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return values.length === 1 ? values[0] : null;
}

const read = (file: string): string => readFileSync(join(app, file), 'utf8');
const frames = [
  ...templates.flatMap((f) => framesOf(f, read(f))),
  ...scripts.flatMap((f) => framesOfScript(f, read(f))),
];

describe('the frames of the app', () => {
  it('finds every place that shows an inscription', () => {
    const viewer = 'components/_ordpool/digital-artifact-viewer';
    expect(frames.filter((f) => !(f.file in OTHER)).map((f) => f.file).sort()).toEqual(expect.arrayContaining([
      'components/_ordpool/cube-world/cube-frames.ts',
      `${viewer}/inscription-viewer/mini-inscription-viewer.component.html`,
      `${viewer}/preview-viewer/preview-viewer.component.html`,
      `${viewer}/preview-viewer/preview-viewer.component.html`,
      'components/_ordpool/inscribe-mint/inscribe-mint.component.html',
    ]));
  });

  it('may run scripts and nothing else', () => {
    expect(frames.filter((f) => !(f.file in OTHER) && f.sandbox !== LOCKED)).toEqual([]);
  });

  it('the two frames without an inscription are as they are listed', () => {
    expect(Object.fromEntries(frames.filter((f) => f.file in OTHER).map((f) => [f.file, f.sandbox]))).toEqual(OTHER);
  });

  it.each([
    ['none', '<iframe [src]="a"></iframe>', null],
    ['one more right', '<iframe sandbox="allow-scripts allow-same-origin"></iframe>', 'allow-scripts allow-same-origin'],
    ['a bound one', '<iframe [attr.sandbox]="a"></iframe>', null],
    ['deep in a block', '@if (a) { <div *ngIf="b"><iframe sandbox="allow-scripts"></iframe></div> }', LOCKED],
    ['in the else', '@if (a) { x } @else { <iframe></iframe> }', null],
  ])('reads the sandbox of a frame in a template: %s', (_, html, sandbox) => {
    expect(framesOf('a.html', html)).toEqual([{ file: 'a.html', tag: 'iframe', sandbox }]);
  });

  it.each([
    ['none', `function a() { const el = document.createElement('iframe'); }`, null],
    ['set', `function a() { const el = document.createElement('iframe'); el.setAttribute('sandbox', 'allow-scripts'); }`, LOCKED],
    ['set in another function', `function a() { document.createElement('iframe'); } function b(el) { el.setAttribute('sandbox', 'allow-scripts'); }`, null],
    ['widened afterwards', `function a() { const el = document.createElement('iframe'); el.setAttribute('sandbox', 'allow-scripts'); el.sandbox.add(b); }`, null],
    ['an inline template', 'const c = { template: `<p></p><iframe sandbox="allow-scripts"></iframe>` };', LOCKED],
  ])('reads the sandbox of a frame a script builds: %s', (_, code, sandbox) => {
    expect(framesOfScript('a.ts', code)).toEqual([{ file: 'a.ts', tag: 'iframe', sandbox }]);
  });
});
