"""Tests for check-pool-logos.py. Run: python3 scripts/check-pool-logos.test.py"""
import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest

# Loading the script by path must not leave a __pycache__ in the tree.
sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, 'check-pool-logos.py')
LOGOS = os.path.join(HERE, '..', 'frontend', 'src', 'resources', 'mining-pools')
spec = importlib.util.spec_from_file_location('check_pool_logos', SCRIPT)
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)

PUBLIC = '<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"'
NAMESPACES = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"'


def svg(body='', attributes='', before=''):
    return f'{before}<svg {NAMESPACES} {attributes}>{body}</svg>'.encode()


REFUSED = {
    'script': (svg('<script>alert(1)</script>'), 'element <script>'),
    'script under another prefix': (svg('<s:script xmlns:s="http://www.w3.org/2000/svg">alert(1)</s:script>'), 'element <script>'),
    'foreignObject': (svg('<foreignObject/>'), 'element <foreignobject>'),
    'an HTML element': (svg('<h:img xmlns:h="http://www.w3.org/1999/xhtml"/>'), 'element <img>'),
    'an event attribute': (svg(attributes='onload="alert(1)"'), 'attribute onload on <svg>'),
    'an event attribute in capitals': (svg('<path ONCLICK="alert(1)"/>'), 'attribute onclick on <path>'),
    'href to another address': (svg('<image href="https://example.com/a.png"/>'), "href to 'https://example.com/a.png' on <image>"),
    'xlink:href to another address': (svg('<use xlink:href="//example.com/a.svg#x"/>'), "href to '//example.com/a.svg#x' on <use>"),
    'a script address': (svg('<a href="java&#115;cript:alert(1)"/>'), "href to 'javascript:alert(1)' on <a>"),
    'an SVG inside a data address': (svg('<image href="data:image/svg+xml,x"/>'), "href to 'data:image/svg+xml,x' on <image>"),
    'an animation that sets href': (svg('<a><set attributeName="xlink:href" to="x"/></a>'), '<set> changes href'),
    'url() in an attribute': (svg('<path fill="url(https://example.com/a#b)"/>'), "url() to 'https://example.com/a#b' in fill on <path>"),
    'url() in a style attribute': (svg('<path style="fill:url( \'//example.com/a\' )"/>'), "url() to '//example.com/a' in style on <path>"),
    'url() in a style element': (svg('<style><![CDATA[a{fill:URL(http://example.com)}]]></style>'), "url() to 'http://example.com' in <style>"),
    '@import': (svg('<style>@import "https://example.com/a.css";</style>'), '@import in <style>'),
    'an escaped @import': (svg('<style>@\\69mport "https://example.com/a.css";</style>'), 'a backslash in CSS in <style>'),
    'image-set()': (svg('<style>a{cursor:image-set("https://example.com/a" 1x)}</style>'), 'a CSS function that loads an address in <style>'),
    'xml:base': (svg(attributes='xml:base="https://example.com/"'), 'attribute xml:base on <svg>'),
    'a style sheet instruction': (svg(before='<?xml-stylesheet href="https://example.com/a.css"?>'), 'processing instruction xml-stylesheet'),
    'another DOCTYPE': (svg(before='<!DOCTYPE svg SYSTEM "https://example.com/a.dtd">'), 'DOCTYPE'),
    'the SVG DOCTYPE with a part of its own': (svg(before=PUBLIC + ' [<!ATTLIST svg a CDATA "b">]>'), 'DOCTYPE'),
    'the SVG DOCTYPE with an empty part of its own': (svg(before=PUBLIC + ' []>'), 'DOCTYPE'),
    'the SVG DOCTYPE with an entity': (svg(before=PUBLIC + ' [<!ENTITY a "b">]>'), 'ENTITY'),
    'the SVG DOCTYPE with another address': (svg(before=PUBLIC.replace('www.w3.org', 'example.com') + '>'), 'DOCTYPE'),
    'the SVG DOCTYPE with another identifier': (svg(before=PUBLIC.replace('SVG 1.1//', 'SVG 1.0//') + '>'), 'DOCTYPE'),
    'ENTITY': (svg(before='<!DOCTYPE svg [<!ENTITY a "b">]>'), 'ENTITY'),
    'broken XML': (b'<svg><path></svg>', 'not well-formed XML: mismatched tag: line 1, column 13'),
    'an HTML file': (b'<html></html>', 'the root element is <html>, not <svg>'),
}

ACCEPTED = {
    'a plain drawing': svg('<path d="M0 0h1" style="fill:#fff"/>'),
    'references inside the file': svg('<g id="a"/><use xlink:href="#a"/><path fill="url(#a)"/><style>.a{fill:url("#a")}</style>'),
    'the SVG 1.1 DOCTYPE': svg(before=PUBLIC + '>'),
    'a bitmap in the file': svg('<image href="data:image/png;base64,AAAA"/>'),
}


class CheckPoolLogos(unittest.TestCase):
    def test_refuses(self):
        for name, (data, finding) in REFUSED.items():
            with self.subTest(name):
                self.assertIn(finding, check.svg_findings(data))

    def test_accepts(self):
        for name, data in ACCEPTED.items():
            with self.subTest(name):
                self.assertEqual(check.svg_findings(data), [])

    def run_on(self, files):
        with tempfile.TemporaryDirectory() as directory:
            for name, data in files.items():
                with open(os.path.join(directory, name), 'wb') as file:
                    file.write(data)
            return subprocess.run([sys.executable, '-I', SCRIPT, directory], capture_output=True, text=True)

    def test_file_names(self):
        for name in ('a b.svg', 'ä.svg', 'a$(id).svg', 'a.html'):
            with self.subTest(name):
                result = self.run_on({name: svg()})
                self.assertEqual(result.returncode, 1)
                self.assertIn('file name outside', result.stdout)
        self.assertEqual(self.run_on({'Pool_1.light-2.SVG': svg()}).returncode, 0)

    def test_size(self):
        largest = svg() + b' ' * (check.MAX_BYTES - len(svg()))
        self.assertEqual(self.run_on({'a.svg': largest}).returncode, 0)
        for data in (largest + b' ', b''):
            result = self.run_on({'a.svg': data})
            self.assertEqual(result.returncode, 1)
            self.assertIn(f'size {len(data)} bytes', result.stdout)

    def test_one_bad_logo_fails_the_whole_run(self):
        result = self.run_on({'good.svg': svg(), 'bad.svg': svg('<script/>')})
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "REFUSED 'bad.svg': element <script>\n2 logos checked, 1 refused\n")

    def test_every_logo_in_the_repository_passes(self):
        count, findings = check.check_directory(LOGOS)
        self.assertGreater(count, 0)
        self.assertEqual(findings, {})


if __name__ == '__main__':
    unittest.main()
