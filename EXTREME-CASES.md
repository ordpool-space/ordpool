# Extreme cases

Real mainnet transactions, blocks and addresses at the edges of what Bitcoin allows: the largest, the widest, the longest histories. Each one opens on ordpool.space. The last section shows the same cases through the WebSocket API.

For the protocols ordpool decodes, see [EXAMPLE-TRANSACTIONS.md](EXAMPLE-TRANSACTIONS.md).

## Transactions

### Size

- [`0301e0480b37…`](https://ordpool.space/tx/0301e0480b374b32851a9462db29dc19fe830a7f7d7a88b81612b9d42099c0ae): inscription that fills most of a block, 3,938,383 bytes, 3,938,665 weight units (block 774,628)
- [`bb41a757f405…`](https://ordpool.space/tx/bb41a757f405890fb0f5856228e23b715702d714d59bf2b1feb70d8b2b4e3e08): legacy transaction of 999,657 bytes, 5,569 inputs, one output; fills almost all of block 364,292 (999,923 bytes, 2 transactions)

### Coinbase special cases

- [`4a5e1e4baab8…`](https://ordpool.space/tx/4a5e1e4baab89f3a32518a88c31bc87f618f76673e2cc77ab2127b7afdeda33b): coinbase of the genesis block (block 0, its only transaction); its output can never be spent
- [`e3bf3d07d4b0…`](https://ordpool.space/tx/e3bf3d07d4b0375638d5f1db5255fe07ba2c4cb067cd81b84ee974b6585fb468): coinbase txid that occurs twice, in blocks 91,722 and 91,880 (the duplicate case BIP 30 rules out)
- [`d5d27987d2a3…`](https://ordpool.space/tx/d5d27987d2a3dfc724e359870c6644b40e497bdc0589a033220fe15429d88599): coinbase txid that occurs twice, in blocks 91,812 and 91,842

### Inputs and outputs

- [`52539a56b1eb…`](https://ordpool.space/tx/52539a56b1eb890504b775171923430f0355eb836a57134ba598170a2f8980c1): 20,000 inputs, one output (block 367,877)
- [`dd9f6bbf80ab…`](https://ordpool.space/tx/dd9f6bbf80ab36b722ca95d93268667a3ea6938288e0d4cf0e7d2e28a7a91ab3): one input, 13,107 outputs (block 391,204)
- [`1af2a846befb…`](https://ordpool.space/tx/1af2a846befbfac4091bf540adad4fd1a86604c26c004066077d5fe22510e99b): rune airdrop (DOG), one input, 2,223 outputs (block 840,656)
- [`0dc6180a7f6a…`](https://ordpool.space/tx/0dc6180a7f6ab204cba382065c06c04f6fdd58846437af2d078b4f48eba25d95): coinjoin (Wasabi 2.x, WabiSabi), many participants in one transaction, 219 inputs, 242 outputs (block 846,116); listed as the last coinjoin of the zkSNACKs coordinator in Svenda et al., [CoinJoin ecosystem insights for Wasabi 1.x, Wasabi 2.x and Whirlpool coordinator-based privacy mixers](https://petsymposium.org/popets/2026/popets-2026-0061.pdf), PoPETs 2026, Table 4

## Blocks

- [774,628](https://ordpool.space/block/0000000000000000000515e202c8ae73c8155fc472422d7593af87aa74f2cf3d): largest block by size on record, 3,955,272 bytes, 63 transactions; the inscription above fills most of it
- [367,853](https://ordpool.space/block/00000000000000001080e6de32add416cd6cda29f35ec9bce694fea4b964c7be): most transactions in one block, 12,239
- [974,961](https://ordpool.space/block/0000000000000000000069905099ab15bfcf4fd27e83e5300291e8ab313862f7): 11,255 transactions

## Addresses

- [`1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa`](https://ordpool.space/address/1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa): the P2PKH address of the public key in the genesis block; the genesis coinbase itself pays that key as P2PK, so its 50 BTC is not part of this address's history
- [`04678afdb0fe…`](https://ordpool.space/address/04678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5f): the genesis public key as a P2PK script; the genesis coinbase pays it 50 BTC, but that output was never added to the set of unspent outputs and can never be spent, so it is neither part of the key's balance nor one of its unspent outputs (recorded 2026-12-16)
- [`bc1qcq2uv5nk6hec6kvag3wyevp6574qmsm9scjxc2`](https://ordpool.space/address/bc1qcq2uv5nk6hec6kvag3wyevp6574qmsm9scjxc2): once held an extremely large number of unspent outputs at the same time, and holds a single one today; as of 2026-12-16, 1,519,005 transactions and 1,516,816 received outputs, 1 of them unspent
- [`bc1qacy7lqlr7nckw8m4etpew45f23g0schavt47cv`](https://ordpool.space/address/bc1qacy7lqlr7nckw8m4etpew45f23g0schavt47cv): receives several outputs per transaction, so it has more received outputs than transactions
- [`bc1qm34lsc65zpw79lxes69zkqmk6ee3ewf0j77s3h`](https://ordpool.space/address/bc1qm34lsc65zpw79lxes69zkqmk6ee3ewf0j77s3h): exchange hot wallet (public label), a steady stream of transactions
- [`3M219KR5vEneNb47ewrPfWyb5jQ2DjxRP6`](https://ordpool.space/address/3M219KR5vEneNb47ewrPfWyb5jQ2DjxRP6): exchange wallet (public label) that moved a large amount through it; as of 2026-12-16, 738 transactions and 649 received outputs, every one of them spent again

## WebSocket API

The endpoint is `wss://api.ordpool.space/api/v1/ws`. Each case is one JSON message the client sends; the answers arrive on the same connection.

Follow an address with a very long history:

```json
{"track-address": "bc1qm34lsc65zpw79lxes69zkqmk6ee3ewf0j77s3h"}
```

Follow several of the addresses above in one message:

```json
{"track-addresses": ["bc1qm34lsc65zpw79lxes69zkqmk6ee3ewf0j77s3h", "3M219KR5vEneNb47ewrPfWyb5jQ2DjxRP6", "bc1qacy7lqlr7nckw8m4etpew45f23g0schavt47cv"]}
```

Follow the genesis public key as a raw P2PK script (it has no address):

```json
{"track-scriptpubkeys": ["4104678afdb0fe5548271967f1a67130b7105cd6a828e03909a67962e0ea1f61deb649f6bc3f4cef38c4f35504e51ec112de5c384df7ba0b8d578a4c702b6bf11d5fac"]}
```

Follow the transaction with 20,000 inputs, and the inscription that fills most of a block:

```json
{"track-tx": "52539a56b1eb890504b775171923430f0355eb836a57134ba598170a2f8980c1"}
```

```json
{"track-txs": ["0301e0480b374b32851a9462db29dc19fe830a7f7d7a88b81612b9d42099c0ae", "52539a56b1eb890504b775171923430f0355eb836a57134ba598170a2f8980c1", "dd9f6bbf80ab36b722ca95d93268667a3ea6938288e0d4cf0e7d2e28a7a91ab3"]}
```

The whole mempool, every replacement, the next projected block:

```json
{"track-mempool": true}
```

```json
{"track-rbf": "all"}
```

```json
{"track-mempool-block": 0}
```

Every live feed at once:

```json
{"action": "want", "data": ["blocks", "mempool-blocks", "live-2h-chart", "stats", "tomahawk"]}
```
