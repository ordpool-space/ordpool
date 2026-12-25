import hljs from 'highlight.js/lib/core';
import css from 'highlight.js/lib/languages/css';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import yaml from 'highlight.js/lib/languages/yaml';

export type HighlightLanguage = 'css' | 'javascript' | 'json' | 'yaml';

/** What the page asks the highlight worker, and what it answers: coloured HTML, or null for text that stays plain. */
export interface HighlightRequest { text: string; language: HighlightLanguage }
export type HighlightAnswer = string | null;

/**
 * More coloured pieces than this are too many elements for the page to lay
 * out. The three.js library inscribed on chain has 62,127, a stylesheet of
 * 1,000,000 characters made of the shortest rules 166,666.
 */
export const MAX_COLOURED_PIECES = 200_000;

hljs.registerLanguage('css', css);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('yaml', yaml);

/** `text` as HTML with its tokens in `<span class="hljs-…">`, everything else escaped. */
export function highlight({ text, language }: HighlightRequest): HighlightAnswer {
  const html = hljs.highlight(text, { language }).value;
  return html.split('<span').length - 1 > MAX_COLOURED_PIECES ? null : html;
}
