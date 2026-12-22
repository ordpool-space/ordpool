import { readFileSync } from 'fs';
import { resolve } from 'path';

/** The routes of the graphs module as compiled: comments are taken out first. */
const source = readFileSync(resolve(__dirname, 'graphs.routing.module.ts'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

describe('graphs routes', () => {
  it('serves the script hash page the transaction list links to', () => {
    expect(source).toContain("path: 'scripthash/:id'");
  });

  it('serves neither the wallet page nor the goggles graph', () => {
    expect(source.match(/path: '(wallet\/:wallet|goggles)'/g)).toBeNull();
  });
});
