# Quanta

A post-quantum proof-of-work blockchain. Every payment carries two signatures from two different kinds of maths,
**ML-DSA-65** (NIST FIPS 204, lattices) and **SLH-DSA-SHA2-128s** (NIST FIPS 205, hashes), and a node accepts it only
if both check out. The $QNTA token launches on Robinhood Chain first; later, a one-way bridge swaps it for coins on
Quanta's own chain.

Site: https://quantapq.xyz · X: [@quanta_pq](https://x.com/quanta_pq)

## Run it

```sh
npm install
npm run dev          # http://localhost:4310
```

The dev server serves every page and runs a **real devnet** under `/api`: scrypt proof of work, dual-signature
verification, a mempool, a faucet, and work endpoints for the browser miner. Chain data lives in
`dev/data/chain.json`; delete that file to start again from block 0.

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
dev/server.mjs              dev server + devnet (API: status, blocks, payments, accounts, search, faucet, miner work, admin)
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

## Protocol (v1, devnet)

- Address: `0x` + `sha256("Quanta address v1\n" || ML-DSA public key || SLH-DSA public key)`
- Payment v1 (carries the public keys) is 13,210 bytes; v2 (keys already on chain) is 11,258 bytes
- Signed message: `"Quanta payment v1\n" + network name + "\n" + genesis id + fields`
- Block: 117-byte header, `id = sha256("Quanta block v1\n" || header)`, PoW `scrypt(header, header, N=4096, r=8, p=1)`
- 24 words = BIP39 English (256 bits). Keys are derived with `SHA-512("Quanta keys v1\n…")`, no HD path
- Wallet file: scrypt (N=2^16) → AES-256-GCM, stored in the browser's `localStorage`

## Before production

- **A real node.** `dev/server.mjs` is a single process with no peers and simple difficulty. A public testnet needs
  P2P nodes that use Quanta's labels and parameters, with `API_BASE` in `config.js` pointed at them.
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

To update the server: `cd /opt/quanta && git pull && systemctl restart quanta`.
