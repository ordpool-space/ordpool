export type CodeLanguage = 'javascript' | 'css';

/** Code with no line longer than this is laid out by its author already. */
const READABLE_LINE = 200;
const INDENT = '  ';
/** Laid-out code stays well below this many times its source; what would grow further is mostly indentation nobody can read. */
const MAX_GROWTH = 5;
/** Searches for the end of a regular expression that found none may read this many times the code's length in all. */
const REGEX_READS = 10;
/** After one of these words a slash starts a regular expression, not a division. */
const BEFORE_REGEX = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void', 'throw', 'new', 'else', 'do', 'instanceof', 'yield', 'await']);
/** These words stay on the line of the brace before them. */
const AFTER_BRACE = /^(?:else|catch|finally|while|from|as|of|in|instanceof)\b/;
const CLOSER: Record<string, string> = { '{': '}', '(': ')', '[': ']' };

/** The end of the quoted text starting at `i` (its quote), or of the line for a quote left open. */
function endOfString(s: string, i: number): number {
  const quote = s[i];
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === quote) return j + 1;
    else if (s[j] === '\n') return j;
  }
  return s.length;
}

/** The end of the template literal starting at `i`, across its `${…}` parts and the literals inside them. */
function endOfTemplate(s: string, i: number): number {
  // One entry per open template or `${`: the braces open inside the latter, or null for template text.
  const open: Array<number | null> = [null];
  let j = i + 1;
  while (j < s.length) {
    const top = open[open.length - 1];
    const c = s[j];
    if (top === null) {
      if (c === '\\') j++;
      else if (c === '`') {
        open.pop();
        if (!open.length) return j + 1;
      } else if (c === '$' && s[j + 1] === '{') {
        open.push(0);
        j++;
      }
    } else if (c === '`') {
      open.push(null);
    } else if (c === '"' || c === "'") {
      j = endOfString(s, j);
      continue;
    } else if (c === '{') {
      open[open.length - 1] = top + 1;
    } else if (c === '}') {
      if (top === 0) open.pop();
      else open[open.length - 1] = top - 1;
    }
    j++;
  }
  return s.length;
}

/**
 * The end of the regular expression starting at `i`, or -1 when the line ends
 * first: then it was a division. `reads` counts the characters such searches
 * read in vain; once it is used up, every further slash is a division, so
 * many slashes on one long line cannot each read to its end.
 */
function endOfRegex(s: string, i: number, reads: { left: number }): number {
  let inClass = false;
  let j = i + 1;
  for (; j < s.length && s[j] !== '\n' && j - i <= reads.left; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === '[') inClass = true;
    else if (s[j] === ']') inClass = false;
    else if (s[j] === '/' && !inClass) return j + 1;
  }
  reads.left -= j - i;
  return -1;
}

/**
 * Breaks minified JavaScript or CSS into indented lines, for reading: a line
 * per statement, declaration and list entry, one step in per brace. Code that
 * has readable lines is returned as it is.
 *
 * It adds and drops white space between tokens and nothing else, so the
 * reader sees the inscribed code: strings, templates, comments and regular
 * expressions are copied whole, and code that does not parse still comes out
 * complete. It is no parser: a slash it takes for a division only costs a
 * line break in an odd place. Code nested so deeply that its indentation would
 * outgrow it (MAX_GROWTH) is returned as it is.
 */
export function formatCode(source: string, language: CodeLanguage): string {
  if (!source.split('\n').some((line) => line.length > READABLE_LINE)) return source;
  const js = language === 'javascript';
  const out: string[] = [];
  /** The brackets open now. */
  const open: string[] = [];
  let braces = 0;
  /** A line break is due before the next token. */
  let lineDue = false;
  /** White space of the source, to keep as one blank unless a break takes its place. */
  let blankDue = false;
  /** The last token that is no comment, to tell a regular expression from a division. */
  let last = '';
  const reads = { left: source.length * REGEX_READS };
  /** White space added so far. */
  let added = 0;

  const put = (token: string) => {
    if (out.length && lineDue) {
      out.push('\n', INDENT.repeat(braces));
      added += 1 + braces * INDENT.length;
    }
    else if (out.length && blankDue) out.push(' ');
    lineDue = blankDue = false;
    out.push(token);
  };
  const inner = () => open[open.length - 1];
  const nextAfter = (i: number) => {
    while (i < source.length && /\s/.test(source[i])) i++;
    return i;
  };

  let i = 0;
  while (i < source.length) {
    if (added > source.length * MAX_GROWTH) return source;
    const c = source[i];
    if (/\s/.test(c)) {
      if (c === '\n') lineDue = true;
      blankDue = true;
      i++;
      continue;
    }

    let end = i + 1;
    const two = source.substr(i, 2);
    if (two === '/*' || (js && two === '//')) {
      const close = two === '/*' ? source.indexOf('*/', i + 2) : source.indexOf('\n', i);
      end = close < 0 ? source.length : close + (two === '/*' ? 2 : 0);
      put(source.slice(i, end));
      i = end;
      continue;
    }
    if (c === '"' || c === "'") end = endOfString(source, i);
    else if (js && c === '`') end = endOfTemplate(source, i);
    else if (js && c === '/' && (!last || /[(,=:[!&|?{};+\-*%~^<>]$/.test(last) || BEFORE_REGEX.has(last))) end = Math.max(end, endOfRegex(source, i, reads));
    else if (/[\w$]/.test(c)) while (end < source.length && /[\w$]/.test(source[end])) end++;
    const token = source.slice(i, end);

    if (CLOSER[c]) {
      put(token);
      open.push(c);
      if (c === '{') {
        braces++;
        lineDue = true;
      }
    } else if (c === '}' || c === ')' || c === ']') {
      const matches = inner() !== undefined && CLOSER[inner()] === c;
      if (matches) open.pop();
      if (c === '}') {
        if (matches) braces--;
        // `{}` stays together.
        lineDue = last !== '{';
        if (last === '{') blankDue = false;
      }
      put(token);
      if (c === '}') {
        const rest = source.substr(nextAfter(end), 12);
        if (js && AFTER_BRACE.test(rest)) {
          blankDue = true;
          i = nextAfter(end);
          last = token;
          continue;
        }
        lineDue = !js || /^(?:[\w$@#!{]|\/[/*])/.test(rest);
      }
    } else {
      put(token);
      const between = inner() !== '(' && inner() !== '[';
      if (between && (c === ';' || (js && c === ','))) lineDue = true;
    }
    last = token;
    i = end;
  }
  return out.join('') + '\n';
}
