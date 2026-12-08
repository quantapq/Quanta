# Quanta

A post-quantum proof-of-work blockchain. Every payment carries two signatures from two different kinds of maths,
**ML-DSA-65** (NIST FIPS 204, lattices) and **SLH-DSA-SHA2-128s** (NIST FIPS 205, hashes), and a node accepts it only
if both check out. The $QNTA token launches on Robinhood Chain first; later, a one-way bridge swaps it for coins on
Quanta's own chain.

Site: https://quantapq.xyz · X: [@quanta_pq](https://x.com/quanta_pq)

## Run it

Node.js 22 or later.

```sh
npm install
npm run dev          # a testnet node and the site, at http://localhost:4310
```

`npm run dev` starts a **node of the public testnet**: it finds the seed at `https://quantapq.xyz`, downloads the
chain and checks every block itself (proof of work, the header, sizes, times, balances and both signatures of every
payment), then keeps up with its peers. It also serves every page, so the wallet, explorer and miner run against your
own node. Chain data lives in `dev/data/testnet-chain.json`; delete that file to download the chain again.

`NETWORK=devnet npm run dev` runs the old single-node devnet instead (`dev/data/chain.json`), with no peers.

### Mine from a terminal

```sh
npm run miner -- --address 0x…                                   # mine on quantapq.xyz
npm run miner -- --address 0x… --node http://localhost:4310 --threads 4
```

The address is a Quanta address (0x and 64 characters) from the wallet. The miner asks the node for work, runs
scrypt on every thread you give it and sends back each block it finds. Testnet coins have no value.

### Run a public node

Give the node its public address so other nodes can push blocks to it, and open it to the internet (directly, or
behind nginx as in `deploy/`):

```sh
HOST=0.0.0.0 SELF_URL=https://node.example.com npm run dev
```

| Setting | What it does |
|---|---|
| `NETWORK` | `testnet` (default) or `devnet` |
| `PEERS` | nodes to start from, comma-separated (default: the seed, `https://quantapq.xyz`) |
| `SELF_URL` | this node's public address, told to peers. Without it the node still keeps up, by asking its peers |
| `FAUCET=1` | run a faucet; on the testnet its coins come from this node's own mining |
| `HOUSE_MINER=1`, `MINER_ADDRESS` | mine a few tries a second on the node itself |
| `DATA_DIR` | where the chain, keys and settings are kept (default `dev/data`) |
| `ALLOW_PRIVATE_PEERS=1` | accept peers on localhost or private addresses, to run several nodes on one machine |

How nodes talk: plain HTTP(S) JSON under `/api/p2p/` (`hello`, `peers`, `announce`, `locate`, `blocks`, `block`,
`branch`, `payment`, `waiting`). A node greets its peers every few seconds. If a peer holds more work it finds where
the two chains meet (a block locator), takes the peer's blocks from there and checks each one; a heavier branch
replaces its own chain, at most 1,000 blocks back. If a peer holds less, it pushes its blocks to that peer, so a node
that can't be reached still gets its blocks out. New blocks and payments are passed on to every peer. A peer that
sends an invalid block is ignored for an hour.

| Page | URL | What it does |
|---|---|---|
| Home | `/` | Hero, live stats, live block chain, anatomy of a payment, practice PoW chain, principles, roadmap, token, FAQ |
| Explorer | `/explorer/` | Overview, blocks, payments, addresses, instant search (`/` to focus) |
| Wallet | `/wallet/` | Create (24 words + 3-word check), restore, watch-only, send, receive (QR + link), activity, settings, auto-lock |
| Faucet | `/faucet/` | 2 QNTA once a day per address, with a 7-confirmation receipt |
| Miner | `/miner/` | scrypt mining in Web Workers, thread count, hashrate, log |
| Break it | `/proof/` | Take a real payment, verify both signatures, flip one bit, verify again |

## Layout

```
dev/server.mjs              the node: site, chain, peers (API: status, blocks, payments, accounts, search, faucet, miner work, p2p, admin)
tools/miner.mjs             terminal miner (worker threads, any node)
web/
  index.html                home page
  explorer/ faucet/ miner/ proof/ wallet/ admin/
  assets/css/kit.css        design system (tokens, type, section labels, links, buttons, forms, tables, dark sections)
  assets/css/home.css app.css wallet.css
  assets/js/config.js       name, ticker, links and token settings: change the brand here
  assets/js/site.js         header, full-screen menu, footer, entry loader, reveal animations, API and format helpers
  assets/js/ribbon.js       WebGL art: strands, streaks (light on dark), vortex, rings (raymarched linked rings)
  assets/js/protocol.js     the Quanta protocol: addresses, payments v1/v2, signatures, block headers, PoW
  assets/js/wallet-worker.js  private keys live only here (wiped on lock)
  assets/js/mine-worker.js proof-worker.js
deploy/                     systemd service and nginx config for the VPS
```

## Protocol (v1, testnet and devnet)

- Networks: `quanta-testnet-1` (block 0 fixed in time, nothing allocated before block 1) and `quanta-devnet-1`
  (one node; its faucet holds 5,000 QNTA from block 0). The network name and block 0's id are in every signed
  message, so a payment for one network is refused on the other.

- Address: `0x` + `sha256("Quanta address v1\n" || ML-DSA public key || SLH-DSA public key)`
- Payment v1 (carries the public keys) is 13,210 bytes; v2 (keys already on chain) is 11,258 bytes
- Signed message: `"Quanta payment v1\n" + network name + "\n" + genesis id + fields`
- Block: 117-byte header, `id = sha256("Quanta block v1\n" || header)`, PoW `scrypt(header, header, N=4096, r=8, p=1)`
- 24 words = BIP39 English (256 bits). Keys are derived with `SHA-512("Quanta keys v1\n…")`, no HD path
- Wallet file: scrypt (N=2^16) → AES-256-GCM, stored in the browser's `localStorage`

## Before production

- **Node links.** Testnet nodes talk over plain HTTP(S). Before mainnet, links between nodes move to the encrypted,
  post-quantum transport on the roadmap (ML-KEM-768 with X25519), and peer handling gets limits per peer.
- **Mining.** Proof of work is still scrypt with a simple difficulty rule; RandomX comes before mainnet.
- **Bundling.** The dev server rewrites `@noble/…` imports to `/node_modules/…`. For production, bundle
  `web/assets/js/*.js` (workers included) with esbuild or Vite and host the result as a static site.
- **Review.** The wallet and protocol code have not been reviewed by an outside party yet.

## Admin panel (X link and contract address)

$QNTA launches on **Robinhood Chain**. The X link and the contract address (CA) are changed from the admin panel,
with no code edits:

- Open `/admin/` and sign in with the admin password.
- Password: set the `QUANTA_ADMIN_PASSWORD` environment variable when starting the server. If it is not set, the
  server generates a random one and saves it to `dev/data/admin-password.txt` (the path is printed at start).
- Values are saved to `dev/data/site.json` and used by every page through `GET /api/site`:
  - the X link in the menu and footer
  - the CA, with a Copy button, in the hero and the $QNTA section
- While the CA is empty, the home page shows "Contract address announced at launch".
- Security:
  - At most 5 failed sign-ins per 15 minutes per IP.
  - Sessions last 2 hours; the token is kept only in that browser tab.
  - Input is validated on the server: X must be an `x.com`/`twitter.com` link or an `@handle`, and the CA must be
    `0x` + 40 hex characters.
- If the node cannot be reached (for example, the site is hosted statically), the fallbacks in
  `web/assets/js/config.js` are used (`BRAND.x`, `TOKEN.address`).
- In production, serve the admin panel only over HTTPS and use a strong password.

## Deploy (VPS)

Production uses the files in `deploy/`:

- `quanta.service`: a systemd service. It runs as user `quanta` from `/opt/quanta`, listening only on
  `127.0.0.1:4310`, and reads the admin password from `/etc/quanta.env`.
- `nginx-quantapq.xyz.conf`: the reverse proxy for `quantapq.xyz` and `www`. HTTPS is added with
  `certbot --nginx -d quantapq.xyz -d www.quantapq.xyz` once DNS points at the server.

The service runs the **testnet seed**: `NETWORK=testnet FAUCET=1 SELF_URL=https://quantapq.xyz`. Its faucet starts
empty and fills from its own house miner (10 QNTA a block). nginx allows bodies up to 4 MB on `/api/p2p/`, where
other nodes push blocks.

To update the server: `cd /opt/quanta && git pull && systemctl daemon-reload && systemctl restart quanta`, and after
changing the nginx file, `nginx -t && systemctl reload nginx`. The devnet's chain (`dev/data/chain.json`) is kept and
not used by the testnet.
