import { formatCode } from './format-code';

/** Pads code past the length up to which a line counts as readable, with a comment the formatter copies. */
const long = (code: string) => `${code}/*${'x'.repeat(200)}*/`;
const js = (code: string) => formatCode(long(code), 'javascript').replace(/\s*\/\*x+\*\/\n$/, '');
const css = (code: string) => formatCode(long(code), 'css').replace(/\s*\/\*x+\*\/\n$/, '');
const bare = (code: string) => code.replace(/\s+/g, '');

describe('format code: what stays as it is', () => {
  it('leaves code alone whose lines are readable', () => {
    const code = 'const a={b:1};\n\n\tif(a){ go() }';
    expect(formatCode(code, 'javascript')).toBe(code);
  });

  it('copies strings, templates, regular expressions and comments whole', () => {
    expect(js(`a="x;{y}";b='it\\'s;{';c`)).toBe(`a="x;{y}";\nb='it\\'s;{';\nc`);
    expect(js('a=`p;{${f({x:`;}`},"}")}  q`;b')).toBe('a=`p;{${f({x:`;}`},"}")}  q`;\nb');
    expect(js('a=/[/;]\\/{2}"/g;b=c/d;e=f/g')).toBe('a=/[/;]\\/{2}"/g;\nb=c/d;\ne=f/g');
    expect(js('function f(){return/;}/.test(x)}')).toBe('function f(){\n  return/;}/.test(x)\n}');
    expect(js('a;/* b;{ */c')).toBe('a;\n/* b;{ */c');
  });

  it('keeps every character but white space, also of code that does not parse', () => {
    for (const code of ['}})){{[;', 'const = {', 'a="open', 'a=`open ${b', 'x=/open', '/* open', '{'.repeat(50)]) {
      const source = `${code}${' '.repeat(3)}${'y;'.repeat(150)}`;
      expect(bare(formatCode(source, 'javascript'))).toBe(bare(source));
      expect(bare(formatCode(source, 'css'))).toBe(bare(source));
    }
  });
});

describe('format code: JavaScript', () => {
  it('gives each statement and entry a line, indented by its braces', () => {
    expect(js('function f(a,b){var c={d:1,e:[1,2]};return c}f(1,2);')).toBe(
      'function f(a,b){\n  var c={\n    d:1,\n    e:[1,2]\n  };\n  return c\n}\nf(1,2);');
  });

  it('keeps a loop head, a chained call and an else on their line', () => {
    expect(js('for(var i=0;i<3;i++){go(i)}')).toBe('for(var i=0;i<3;i++){\n  go(i)\n}');
    expect(js('if(a){b()}else{c()}')).toBe('if(a){\n  b()\n} else{\n  c()\n}');
    expect(js('(function(){a()})().then(b)')).toBe('(function(){\n  a()\n})().then(b)');
    expect(js('var a={};b={ }')).toBe('var a={};\nb={}');
  });

  it('ends a line after a line comment, whose text would swallow the code', () => {
    expect(js('a;//b{;\nc;d')).toBe('a;\n//b{;\nc;\nd');
  });
});

describe('format code: CSS', () => {
  it('gives each rule and declaration a line', () => {
    expect(css('body{color:red;margin:0}#a,#b{top:0}@media (min-width:1px){p{left:0}}')).toBe(
      'body{\n  color:red;\n  margin:0\n}\n#a,#b{\n  top:0\n}\n@media (min-width:1px){\n  p{\n    left:0\n  }\n}');
  });

  it('keeps a data address and a double slash in an address together', () => {
    expect(css('a{b:url(data:image/png;base64,AA);c:url(//d.e/f)}')).toBe('a{\n  b:url(data:image/png;base64,AA);\n  c:url(//d.e/f)\n}');
  });
});

describe('format code: text no reader could follow', () => {
  it('returns code as it is that is nested so deeply that indentation would outgrow it', () => {
    for (const language of ['javascript', 'css'] as const) {
      const nested = '{'.repeat(20_000);
      expect(formatCode(nested, language)).toBe(nested);
      const wide = '{'.repeat(300) + 'a;'.repeat(5_000);
      expect(formatCode(wide, language)).toBe(wide);
    }
  });

  it('lays out code nested as deeply as real bundles are', () => {
    const depth = 12;
    const code = `${'if(a){'.repeat(depth)}${'call(argument,other);'.repeat(20)}${'}'.repeat(depth)}`;
    expect(formatCode(code, 'javascript').split('\n')).toContain(`${'  '.repeat(depth)}call(argument,other);`);
  });

  it('gives up on regular expressions once many slashes were read in vain, so reading stays linear', () => {
    const vain = '=/['.repeat(200);
    const regex = '\nd=/x;{/g;';
    const formatted = formatCode(vain + regex, 'javascript');
    expect(bare(formatted)).toBe(bare(vain + regex));
    // The slash counts as a division by then, so the semicolon and the brace behind it break the line.
    expect(formatted).toContain('d=/x;{\n');
    expect(formatCode('=/['.repeat(3) + regex, 'javascript')).toContain('d=/x;{/g;');
  });

  it('still finds a regular expression after slashes that opened none', () => {
    expect(js('a=/[b\n];c;d=/x;{/g;e')).toContain('c;\nd=/x;{/g;\ne');
  });
});
