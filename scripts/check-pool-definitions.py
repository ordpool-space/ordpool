#!/usr/bin/env python3
"""Check the mining-pool definitions before they are committed.

The file comes from mempool/mining-pools. The backend writes it into its
database at every start and gives a block to the pool whose address or tag is
in the coinbase. This check refuses an entry the database cannot hold and a tag
that is found in the coinbase of other miners too.

Usage: check-pool-definitions.py FILE
Prints one line per finding and exits 1 if there is any.
"""
import json
import re
import sys

KEYS = {'id', 'name', 'addresses', 'tags', 'link'}
# The columns of the table `pools`.
NAME_MAX = 50
LINK_MAX = 255
LIST_MAX_BYTES = 65535
MAX_ENTRY = 100
# The shortest tag in use is `EMC `.
TAG_MIN_BYTES = 3
ADDRESS = re.compile(r'[A-Za-z0-9]{26,90}')
# Control characters and halves of a character, which no database text holds.
UNUSABLE = re.compile(r'[\x00-\x1f\x7f\ud800-\udfff]')
# What miners of any kind write into a coinbase. A tag inside one of these
# texts names nobody.
ORDINARY = [
    'https://www.', 'http://www.', '.com/', '.org/', '.net/', '/pool/', 'mining pool', 'mined by ', 'solo mined',
    'bitcoin', 'block height', 'coinbase', 'miner', '/p2sh/', '/nya/', '/segwit2x/', '/segwit/', '/taproot/',
    '/eb1/ad6/', '/eb16/ad12/', '/bip100/', '/bip101/', '/bip148/', '/bip91/', '/buip001/', '0123456789',
]


def text_finding(value, most):
    if not isinstance(value, str):
        return 'is not a text'
    if len(value) > most:
        return f'is longer than {most} characters'
    if UNUSABLE.search(value):
        return 'has a character no text holds'
    return None


def tag_finding(tag):
    finding = text_finding(tag, MAX_ENTRY)
    if finding:
        return finding
    if len(tag.strip().encode()) < TAG_MIN_BYTES:
        return f'has fewer than {TAG_MIN_BYTES} bytes without the spaces around it'
    if not any(c.isalnum() or not c.isascii() for c in tag):
        return 'has no letter and no digit'
    if any(tag.strip().lower() in text for text in ORDINARY):
        return 'is in the coinbase of many miners'
    return None


def address_finding(address):
    return None if isinstance(address, str) and ADDRESS.fullmatch(address) else 'is not an address'


def entry_findings(pool):
    if not isinstance(pool, dict):
        yield 'is not an object'
        return
    if set(pool) != KEYS:
        yield f'has the keys {sorted(pool)}, not {sorted(KEYS)}'
        return
    if type(pool['id']) is not int or not 0 < pool['id'] < 2**31:
        yield f"id {pool['id']!r} is not a positive whole number"
    finding = text_finding(pool['name'], NAME_MAX)
    # The address of a pool's page is made of these characters.
    if finding or not re.search(r'[a-z0-9]', pool['name'], re.IGNORECASE):
        yield f"name {finding or 'has no letter from a to z and no digit'}"
    finding = text_finding(pool['link'], LINK_MAX)
    if finding:
        yield f'link {finding}'
    for key, check in (('tags', tag_finding), ('addresses', address_finding)):
        values = pool[key]
        if not isinstance(values, list):
            yield f'{key} is not a list'
            continue
        if len(json.dumps(values)) > LIST_MAX_BYTES:
            yield f'{key} is longer than {LIST_MAX_BYTES} bytes'
        for value in values:
            finding = check(value)
            if finding:
                yield f'{key}: {ascii(value)[:120]} {finding}'
    if not pool['tags'] and not pool['addresses']:
        yield 'has neither a tag nor an address'


def findings(pools):
    if not isinstance(pools, list) or not pools:
        return ['the file is not a list of pools']
    found = [f'entry {i}: {finding}' for i, pool in enumerate(pools) for finding in entry_findings(pool)]
    if found:
        return found
    seen = {}
    for i, pool in enumerate(pools):
        if pool['id'] in seen:
            found.append(f"entry {i}: id {pool['id']} is that of entry {seen[pool['id']]}")
        seen.setdefault(pool['id'], i)
    return found


def main(arguments):
    if len(arguments) != 1:
        print(__doc__)
        return 2
    with open(arguments[0], encoding='utf-8') as file:
        pools = json.load(file)
    found = findings(pools)
    for finding in found:
        print(f'REFUSED {finding}')
    print(f'{len(pools)} pools checked, {len(found)} findings')
    return 1 if found else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
