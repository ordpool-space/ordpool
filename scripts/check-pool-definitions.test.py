"""Tests for check-pool-definitions.py. Run: python3 scripts/check-pool-definitions.test.py"""
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest

# Loading the script by path must not leave a __pycache__ in the tree.
sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, 'check-pool-definitions.py')
LIST = os.path.join(HERE, '..', 'backend', 'src', 'tasks', '_ordpool', 'pools-v2.json')
spec = importlib.util.spec_from_file_location('check_pool_definitions', SCRIPT)
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)

ADDRESS = '1' + 'A' * 33


def pool(**changes):
    return {'id': 7, 'name': 'A Pool', 'link': '', 'tags': ['/A Pool/'], 'addresses': [], **changes}


REFUSED = {
    'no object': (None, 'is not an object'),
    'a key too many': (pool(regexes=[]), 'has the keys'),
    'a key too few': ({'id': 7, 'tags': ['/A Pool/']}, 'has the keys'),
    'id 0': (pool(id=0), 'id 0 is not'),
    'an id as text': (pool(id='7'), "id '7' is not"),
    'an id that is true': (pool(id=True), 'id True is not'),
    'an id the column does not hold': (pool(id=2**31), 'is not a positive whole number'),
    'an empty name': (pool(name=''), 'name has no letter'),
    'no name': (pool(name=None), 'name is not a text'),
    'a name the column does not hold': (pool(name='a' * 51), 'name is longer than 50'),
    'a link the column does not hold': (pool(link='a' * 256), 'link is longer than 255'),
    'a link that is no text': (pool(link=None), 'link is not a text'),
    'tags as text': (pool(tags='/A Pool/'), 'tags is not a list'),
    'an empty tag': (pool(tags=['']), 'has fewer than 3 bytes'),
    'a tag of spaces': (pool(tags=['     ']), 'has fewer than 3 bytes'),
    'a tag that is no text': (pool(tags=[7]), 'tags: 7 is not a text'),
    'a tag of signs': (pool(tags=['/.*/']), 'has no letter and no digit'),
    'a line break in a tag': (pool(tags=['/A\nPool/']), 'has a character no text holds'),
    'half a character': (pool(tags=['/A Pool/\ud83d']), 'has a character no text holds'),
    'a tag of many miners': (pool(tags=['Mined by']), 'is in the coinbase of many miners'),
    'a part of such a tag': (pool(tags=['.COM/']), 'is in the coinbase of many miners'),
    'a tag that is too long': (pool(tags=['a' * 101]), 'is longer than 100'),
    'no address': (pool(addresses=['a b']), 'is not an address'),
    'an address that is no text': (pool(addresses=[None]), 'is not an address'),
    'a list the column does not hold': (pool(addresses=[ADDRESS] * 2000), 'addresses is longer than 65535'),
    'neither tag nor address': (pool(tags=[]), 'has neither a tag nor an address'),
}

ACCEPTED = {
    'a tag': pool(),
    'an address': pool(tags=[], addresses=[ADDRESS]),
    'an emoji': pool(tags=['\U0001f41f']),
    'a short tag with a space': pool(tags=['EMC ']),
    'signs of a pattern in a tag': pool(tags=['/$Mined by (a+)+ pool.com/']),
    'the longest name and link': pool(name='a' * 50, link='a' * 255),
}


class PoolDefinitions(unittest.TestCase):
    def test_refused(self):
        for name, (entry, finding) in REFUSED.items():
            with self.subTest(name):
                found = check.findings([entry])
                self.assertTrue(found and all(f.startswith('entry 0: ') for f in found), found)
                self.assertIn(finding, ' '.join(found))

    def test_accepted(self):
        for name, entry in ACCEPTED.items():
            with self.subTest(name):
                self.assertEqual(check.findings([entry]), [])

    def test_two_entries_never_share_an_id(self):
        other = pool(id=8, name='B Pool')
        self.assertEqual(check.findings([pool(), other]), [])
        self.assertEqual(check.findings([pool(), pool(name='B Pool')]), ['entry 1: id 7 is that of entry 0'])

    def test_the_file_is_a_list(self):
        for content in ({}, [], None, 'a'):
            self.assertEqual(check.findings(content), ['the file is not a list of pools'])

    def test_one_refused_entry_fails_the_run(self):
        for entries, code, last in (([pool()], 0, '1 pools checked, 0 findings'), ([pool(), None], 1, '2 pools checked, 1 findings')):
            with tempfile.TemporaryDirectory() as directory:
                path = os.path.join(directory, 'pools.json')
                with open(path, 'w', encoding='utf-8') as file:
                    json.dump(entries, file)
                result = subprocess.run([sys.executable, '-I', SCRIPT, path], capture_output=True, text=True)
            self.assertEqual((result.returncode, result.stdout.splitlines()[-1]), (code, last))

    def test_the_list_in_the_repository_passes(self):
        with open(LIST, encoding='utf-8') as file:
            self.assertEqual(check.findings(json.load(file)), [])


if __name__ == '__main__':
    unittest.main()
