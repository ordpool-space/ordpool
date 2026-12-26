#!/usr/bin/env python3
"""Check mining-pool logos before they are committed.

The logos come from mempool/mining-pool-logos and are served from our own
address. An SVG opened directly is a document: it can run scripts and load
other addresses. This check reads each file with an XML parser and refuses
everything a drawing does not need.

Usage: check-pool-logos.py DIRECTORY
Prints one line per finding and exits 1 if there is any.
"""
import os
import re
import sys
from xml.parsers import expat

# The largest logo in the repository is about half of this.
MAX_BYTES = 256 * 1024
NAME = re.compile(r'[a-z0-9_.-]+\.svg', re.IGNORECASE)
# The one DOCTYPE that passes, only without a part of its own in brackets.
# The parser does not fetch the DTD.
SVG_DOCTYPE = ('svg', 'http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd', '-//W3C//DTD SVG 1.1//EN', 0)
XHTML = 'http://www.w3.org/1999/xhtml'
FORBIDDEN_ELEMENTS = {'script', 'foreignobject', 'handler', 'listener', 'iframe', 'object', 'embed'}
ANIMATIONS = {'set', 'animate', 'animatemotion', 'animatetransform', 'animatecolor'}
# A reference inside the file, or an image carried in the file itself.
# An SVG inside a data: address would escape this check, so only bitmaps pass.
INTERNAL = re.compile(r'#|data:image/(png|jpeg|jpg|gif|webp)[;,]', re.IGNORECASE)
CSS_URL = re.compile(r'url\(\s*["\']?\s*([^"\')]*)', re.IGNORECASE)
CSS_COMMENT = re.compile(r'/\*.*?\*/', re.DOTALL)


def css_findings(css):
    """What a style sheet, a style attribute or a presentation attribute loads."""
    # An escape can spell any forbidden word in a way a search does not see.
    if '\\' in css:
        yield 'a backslash in CSS'
    css = CSS_COMMENT.sub('', css)
    if '@import' in css.lower():
        yield '@import'
    if re.search(r'(image-set|(?<![\w-])src|(?<![\w-])image)\(', css, re.IGNORECASE):
        yield 'a CSS function that loads an address'
    for target in CSS_URL.findall(css):
        if not INTERNAL.match(target.strip()):
            yield f'url() to {target.strip()[:80]!r}'


def svg_findings(data):
    found = []
    style = []
    depth = {'style': 0, 'elements': 0}

    def split(name):
        namespace, _, local = name.rpartition(' ')
        return namespace, local.lower()

    def start(name, attributes):
        namespace, local = split(name)
        if depth['elements'] == 0 and local != 'svg':
            found.append(f'the root element is <{local}>, not <svg>')
        depth['elements'] += 1
        if local in FORBIDDEN_ELEMENTS or namespace == XHTML:
            found.append(f'element <{local}>')
        if local == 'style':
            depth['style'] += 1
        for key, value in attributes.items():
            _, attribute = split(key)
            if attribute.startswith('on'):
                found.append(f'attribute {attribute} on <{local}>')
            elif attribute in ('href', 'src'):
                if not INTERNAL.match(value.strip()):
                    found.append(f'{attribute} to {value.strip()[:80]!r} on <{local}>')
            elif attribute == 'base':
                found.append(f'attribute xml:base on <{local}>')
            elif attribute == 'attributename' and local in ANIMATIONS:
                target = value.strip().lower().rpartition(':')[2]
                if target == 'href' or target.startswith('on'):
                    found.append(f'<{local}> changes {target}')
            else:
                found.extend(f'{f} in {attribute} on <{local}>' for f in css_findings(value))

    def end(name):
        if split(name)[1] == 'style':
            depth['style'] -= 1
            if depth['style'] == 0:
                found.extend(f'{f} in <style>' for f in css_findings(''.join(style)))
                style.clear()

    def text(chunk):
        if depth['style']:
            style.append(chunk)

    def doctype(*declaration):
        if declaration != SVG_DOCTYPE:
            found.append('DOCTYPE')

    parser = expat.ParserCreate(namespace_separator=' ')
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = text
    parser.StartDoctypeDeclHandler = doctype
    parser.EntityDeclHandler = lambda *_: found.append('ENTITY')
    parser.ProcessingInstructionHandler = lambda target, _: found.append(f'processing instruction {target}')
    try:
        parser.Parse(data, True)
    except expat.ExpatError as error:
        found.append(f'not well-formed XML: {error}')
    return found


def check_file(path):
    found = []
    if not NAME.fullmatch(os.path.basename(path)):
        found.append('file name outside [a-z0-9_.-] or without .svg')
    if os.path.islink(path) or not os.path.isfile(path):
        return found + ['not a regular file']
    size = os.path.getsize(path)
    if size == 0 or size > MAX_BYTES:
        return found + [f'size {size} bytes, allowed are 1 to {MAX_BYTES}']
    with open(path, 'rb') as file:
        return found + svg_findings(file.read())


def check_directory(directory):
    names = sorted(n for n in os.listdir(directory) if n != '.gitignore')
    return len(names), {n: f for n in names if (f := check_file(os.path.join(directory, n)))}


def main(arguments):
    if len(arguments) != 1:
        print(__doc__)
        return 2
    count, findings = check_directory(arguments[0])
    for name, found in findings.items():
        for finding in found:
            print(f'REFUSED {name!r}: {finding}')
    print(f'{count} logos checked, {len(findings)} refused')
    return 1 if findings else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
