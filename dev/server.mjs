// Quanta node: serves web/ and runs a real chain behind /api, on its own or with peers.
// Real scrypt proof of work, real ML-DSA-65 + SLH-DSA signatures, a mempool, a faucet, work for miners, and P2P sync.
//   npm run dev                         -> a testnet node at http://localhost:4310 (peers: the seed, quantapq.xyz)
//   NETWORK=devnet npm run dev          -> the old single-node devnet, no peers
//   PORT=5000 npm run dev
//   HOST=0.0.0.0 TRUST_PROXY=1 …        (see the comments by HOST below)
//   QUANTA_ADMIN_PASSWORD=… npm run dev (the admin panel at /admin/; without it a password is made and saved in the data folder)
// Testnet settings (all optional):
//   PEERS=https://a.example,https://b.example   nodes to start from (default: the seed, https://quantapq.xyz)
//   SELF_URL=https://node.example               this node's public address, told to peers so they can push blocks to it
//   FAUCET=1                                    run a faucet (its coins come from this node's own mining)
//   HOUSE_MINER=1  MINER_ADDRESS=0x…            mine a few tries a second on the node itself
//   DATA_DIR=./somewhere                        where chain, keys and settings are kept (default dev/data)
//   ALLOW_PRIVATE_PEERS=1                       accept peers on localhost / private addresses (for testing on one machine)
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, stat, rename } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { scrypt as scryptCb, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { join, extname, normalize, dirname, resolve } from 'node:path';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { sha256 } from '@noble/hashes/sha2.js';
import * as Q from '../web/assets/js/protocol.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WEB = join(ROOT, 'web'), MODULES = join(ROOT, 'node_modules');
const DATA = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : join(ROOT, 'dev', 'data');
const PORT = Number(process.env.PORT) || 4310;
// Listens on this machine only by default; a reverse proxy (nginx) faces the internet. HOST=0.0.0.0 to open it up.
const HOST = process.env.HOST || '127.0.0.1';
// Behind nginx every request comes from 127.0.0.1: with TRUST_PROXY=1 the visitor's address is read from X-Real-IP,
// which nginx sets, so the faucet's daily limit and the admin login limit apply per visitor.
const clientIp = (req) => (process.env.TRUST_PROXY && req.headers['x-real-ip']) || req.socket.remoteAddress;
const flag = (name, otherwise) => (process.env[name] === undefined ? otherwise : process.env[name] === '1');

// ---- the network
const BLOCK_SECONDS = 20, WINDOW = 12, REWARD = 10n * Q.COIN, GIFT = 2n * Q.COIN;
const MAX_BLOCK = 1_000_000, TWO256 = 1n << 256n, MAX_REORG = 1000;
const EASIEST = TWO256 / 60n - 1n; // about 60 tries a block at the start
const NETWORKS = {
  // one node, no peers; its faucet holds a reserve from block 0
  devnet: { name: 'quanta-devnet-1', label: 'Devnet', premine: 5_000n * Q.COIN, genesisTime: null, seeds: [], faucet: true, houseMiner: true },
  // many nodes: nothing exists before block 1, and block 0's time is fixed so every node agrees on it
  testnet: { name: 'quanta-testnet-1', label: 'Testnet', premine: 0n, genesisTime: 1796688000, seeds: ['https://quantapq.xyz'], faucet: false, houseMiner: false },
};
const KIND = process.env.NETWORK || 'testnet';
const NET = NETWORKS[KIND];
if (!NET) throw new Error(`NETWORK must be one of: ${Object.keys(NETWORKS).join(', ')}`);
const params = `${NET.name}\n${BLOCK_SECONDS}\n${EASIEST}\n${REWARD}`;
const network = { name: NET.name, genesis: Q.toHex(sha256(Q.concat(Q.text('Quanta genesis v1\n'), Q.text(params)))) };
const CHAIN_FILE = join(DATA, KIND === 'devnet' ? 'chain.json' : `${KIND}-chain.json`);
const KEYS_FILE = join(DATA, `${KIND}-faucet.json`);
const FAUCET_ON = flag('FAUCET', NET.faucet);
const HOUSE_ON = flag('HOUSE_MINER', NET.houseMiner || FAUCET_ON);
const SELF_URL = (process.env.SELF_URL || '').replace(/\/+$/, '');
const ALLOW_PRIVATE = flag('ALLOW_PRIVATE_PEERS', false);

const workOf = (target) => TWO256 / (target + 1n);
const scryptAsync = (h) => new Promise((ok, no) => scryptCb(h, h, 32, { N: 4096, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? no(e) : ok(new Uint8Array(k)))));
const problem = (code, message) => Object.assign(new Error(message), { code });

// ---- the chain: blocks and the accounts they add up to. A node keeps one live chain; a branch from a peer is
// built as a second Chain and replaces the live one only if it is valid and holds more work.
class Chain {
  constructor() {
    this.blocks = []; // { height, id, header, h (decoded), payments: [{ bytes, p, id }], size, target, fees, reward }
    this.accounts = new Map(); // address -> { balance, nonce, keys, payments: [id], mined: [height] }
    this.located = new Map(); // payment id -> { height, index }
    this.ids = new Map(); // block id -> height
    this.work = 0n; // total work of every block after block 0
  }
  static start(allocation) {
    const c = new Chain();
    const time = NET.genesisTime ?? Math.floor(Date.now() / 1000) - BLOCK_SECONDS;
    c.blocks.push({ height: 0, id: network.genesis, h: { time }, target: EASIEST, payments: [] });
    c.ids.set(network.genesis, 0);
    if (allocation) c.account(allocation.address).balance = allocation.amount;
    return c;
  }
  account(a) { if (!this.accounts.has(a)) this.accounts.set(a, { balance: 0n, nonce: 0n, keys: null, payments: [], mined: [] }); return this.accounts.get(a); }
  tip() { return this.blocks.at(-1); }
  // the same blocks up to `height`, with their accounts rebuilt (blocks there were checked when they first came)
  prefix(height, allocation) {
    const c = Chain.start(allocation);
    c.blocks[0] = this.blocks[0];
    for (const b of this.blocks.slice(1, height + 1)) c.apply(b);
    return c;
  }

  nextTarget() {
    const recent = this.blocks.slice(-WINDOW - 1).filter((b) => b.height > 0);
    if (recent.length < 3) return EASIEST;
    const span = Math.max(1, recent.at(-1).h.time - recent[0].h.time), count = recent.length - 1;
    const avgWork = recent.slice(1).reduce((s, b) => s + workOf(b.target), 0n) / BigInt(count);
    let want = (avgWork * BigInt(BLOCK_SECONDS * count)) / BigInt(span); // tries a block should take
    const last = workOf(this.tip().target);
    if (want > last * 2n) want = last * 2n;
    if (want < last / 2n) want = last / 2n;
    const t = TWO256 / (want > 1n ? want : 1n) - 1n;
    return t > EASIEST ? EASIEST : t;
  }

  // Checks one payment against an account snapshot. `pending` holds what earlier payments in the same batch changed.
  check(p, pending = new Map(), { signatures = true } = {}) {
    const base = this.account(p.from), view = pending.get(p.from) ?? { balance: base.balance, nonce: base.nonce, keys: base.keys };
    if (p.counter !== view.nonce) throw problem(409, `The counter should be ${view.nonce}, not ${p.counter}.`);
    if (p.expires && p.expires < this.tip().height + 1) throw problem(409, 'This payment has expired.');
    if (view.balance < p.amount + p.fee) throw problem(409, 'There isn’t enough QNTA for this amount and its fee.');
    let keys = view.keys;
    if (p.version === 1) {
      const carried = { lattice: p.latticeKey, hash: p.hashKey };
      if (keys && !(Q.equal(keys.lattice, carried.lattice) && Q.equal(keys.hash, carried.hash))) throw problem(409, 'These keys are not this account’s keys.');
      keys = carried;
    } else if (!keys) throw problem(409, 'This account’s keys aren’t on the chain yet: its first payment must carry them.');
    if (signatures) {
      const v = Q.verifyPayment(network, p, keys.lattice, keys.hash);
      if (!v.ok) throw problem(400, `Refused: ${v.lattice ? '' : 'the ML-DSA signature fails'}${!v.lattice && !v.hash ? ' and ' : ''}${v.hash ? '' : 'the SLH-DSA signature fails'}.`);
    }
    pending.set(p.from, { balance: view.balance - p.amount - p.fee, nonce: view.nonce + 1n, keys });
    return pending;
  }

  // Every rule a block on top of the tip must meet. Returns the block, ready for apply(); changes nothing.
  async validate(headerBytes, items, { pow = true, signatures = true, times = true, now = Date.now() / 1000 } = {}) {
    let h;
    try { h = Q.decodeHeader(headerBytes); } catch (e) { throw problem(400, e.message); }
    const tip = this.tip();
    if (h.prev !== tip.id || h.height !== tip.height + 1) throw problem(409, 'Stale: this block doesn’t build on the tip.');
    if (times && (h.time > now + 600 || h.time <= tip.h.time - 600)) throw problem(400, 'The block’s time is off.');
    if (!Q.ADDRESS.test(h.miner)) throw problem(400, 'The miner’s address is malformed.');
    if (h.paymentsHash !== Q.paymentsHashOf(items.map((x) => x.bytes))) throw problem(400, 'The payments don’t match the header.');
    const size = Q.HEADER_SIZE + items.reduce((s, x) => s + x.bytes.length, 0);
    if (size > MAX_BLOCK) throw problem(400, 'The block is too big.');
    const target = this.nextTarget();
    if (pow && !Q.meetsTarget(await scryptAsync(headerBytes), target)) throw problem(400, 'This header doesn’t meet the target.');
    const pending = new Map(), seen = new Set();
    for (const x of items) {
      if (seen.has(x.id) || this.located.has(x.id)) throw problem(400, 'A payment appears twice.');
      if (x.p.fee < Q.minFee(x.p.version)) throw problem(400, 'A payment’s fee is too low.');
      seen.add(x.id);
      this.check(x.p, pending, { signatures });
    }
    return { height: h.height, id: Q.blockId(headerBytes), header: headerBytes, h, payments: items, target, size,
      fees: items.reduce((s, x) => s + x.p.fee, 0n), reward: REWARD };
  }

  apply(block) {
    block.payments.forEach(({ p, id }, index) => {
      const from = this.account(p.from), to = this.account(p.to);
      if (!from.keys) from.keys = { lattice: p.latticeKey, hash: p.hashKey };
      from.balance -= p.amount + p.fee; from.nonce += 1n; to.balance += p.amount;
      from.payments.push(id); if (p.to !== p.from) to.payments.push(id);
      this.located.set(id, { height: block.height, index });
    });
    const miner = this.account(block.h.miner);
    miner.balance += block.reward + block.fees; miner.mined.push(block.height);
    this.blocks.push(block); this.ids.set(block.id, block.height);
    this.work += workOf(block.target);
  }
}

const itemOf = (bytes) => { const p = Q.decodePayment(bytes); return { bytes, p, id: Q.paymentId(network, p.signed) }; };

// ---- node state
let chain; // the live chain
let faucet; // { seed, keys, address } when this node holds faucet keys
let allocation = null; // devnet only: the faucet's reserve at block 0
const mempool = new Map(); // id -> { bytes, p, id, time }
const faucetLog = { address: new Map(), visitor: new Map() };
const waiters = [];
const tip = () => chain.tip();
const account = (a) => chain.account(a);
const blocks = () => chain.blocks;

// Payments that no longer fit the chain (a counter already used, say) leave the queue.
function tidyMempool() {
  const pending = new Map();
  for (const [id, m] of [...mempool].sort((a, b) => Number(a[1].p.counter - b[1].p.counter))) {
    if (chain.located.has(id)) { mempool.delete(id); continue; }
    try { chain.check(m.p, pending, { signatures: false }); } catch { mempool.delete(id); }
  }
}

// A checked block joins the live chain: the queue is tidied, pages waiting are told, peers hear of it.
function accept(block, { relay = true, except } = {}) {
  chain.apply(block);
  templates.clear();
  tidyMempool();
  persist();
  waiters.splice(0).forEach((w) => w());
  if (relay) gossip('block', { header: Q.toHex(block.header), payments: block.payments.map((x) => Q.toHex(x.bytes)) }, except);
}

// A heavier branch replaces the live chain. Payments only the old branch had go back in the queue.
function adopt(next, why) {
  const old = chain, fork = commonHeight(old, next);
  const dropped = old.blocks.slice(fork + 1).flatMap((b) => b.payments).filter((x) => !next.located.has(x.id));
  chain = next;
  templates.clear();
  for (const x of dropped) if (!mempool.has(x.id)) mempool.set(x.id, { ...x, time: Math.floor(Date.now() / 1000) });
  tidyMempool();
  persist();
  waiters.splice(0).forEach((w) => w());
  log(`switched to a heavier chain (${why}): fork at ${fork}, ${old.tip().height - fork} blocks replaced, tip ${chain.tip().height}`);
}
const commonHeight = (a, b) => { let h = Math.min(a.tip().height, b.tip().height); while (h > 0 && a.blocks[h].id !== b.blocks[h].id) h--; return h; };

// Payments for the next block: best fee per byte first, each sender's counters in order, by bytes.
function pickPayments() {
  const pending = new Map(), out = [];
  let size = Q.HEADER_SIZE;
  const list = [...mempool.values()].sort((a, b) => (a.p.counter === b.p.counter ? Number(b.p.fee * 1000n / BigInt(b.bytes.length) - a.p.fee * 1000n / BigInt(a.bytes.length)) : Number(a.p.counter - b.p.counter)));
  for (const m of list) {
    if (size + m.bytes.length > MAX_BLOCK) continue;
    try { chain.check(m.p, pending, { signatures: false }); out.push(m); size += m.bytes.length; } catch {}
  }
  return out;
}

// ---- work for miners
const templates = new Map(); // paymentsHash + tip id -> items
function template(miner) {
  const items = pickPayments(), paymentsHash = Q.paymentsHashOf(items.map((x) => x.bytes));
  if (templates.size > 200) templates.clear();
  templates.set(paymentsHash + tip().id, items);
  const time = Math.max(Math.floor(Date.now() / 1000), tip().h.time + 1);
  return { header: Q.encodeHeader({ height: tip().height + 1, prev: tip().id, paymentsHash, miner, time, nonce: 0 }), target: chain.nextTarget() };
}
async function take(headerBytes, { fromHouse = false } = {}) {
  let h; try { h = Q.decodeHeader(headerBytes); } catch (e) { throw problem(400, e.message); }
  if (h.prev !== tip().id || h.height !== tip().height + 1) throw problem(409, 'Stale: another block was found first. Ask for new work.');
  const items = templates.get(h.paymentsHash + h.prev);
  if (!items) throw problem(409, 'Unknown work. Ask for new work.');
  // payments in a template were checked, signatures too, when they joined the queue
  const block = await chain.validate(headerBytes, items, { signatures: false });
  if (block.h.prev !== tip().id) throw problem(409, 'Stale: another block was found first.');
  accept(block);
  log(`block ${block.height} by ${fromHouse ? 'house miner' : h.miner.slice(0, 10) + '…'} · ${items.length} payments`);
  return { height: block.height, id: block.id };
}

// The house miner keeps a quiet network moving: a few tries a second, so other miners can win blocks too.
let houseTries = 0;
async function houseMiner(address) {
  for (;;) {
    try {
      const { header } = template(address);
      const nonce0 = BigInt(Math.floor(Math.random() * 2 ** 40));
      for (let i = 0n; i < 400n; i++) {
        const tryHeader = header.slice(); tryHeader.set(Q.fromNumber(nonce0 + i, 8), 109);
        if (Q.decodeHeader(tryHeader).prev !== tip().id) break;
        houseTries++;
        const hash = await scryptAsync(tryHeader);
        if (Q.meetsTarget(hash, chain.nextTarget())) { await take(tryHeader, { fromHouse: true }).catch(() => {}); break; }
        await sleep(25);
      }
    } catch (e) { log('house miner: ' + e.message); await sleep(1000); }
  }
}

// ---- the faucet
async function give(address, who) {
  if (!faucet) throw problem(503, `This node has no faucet. Use the one at ${NET.seeds[0] || 'the seed node'}/faucet/.`);
  const p = Q.addressProblem(address); if (p) throw problem(400, p);
  address = address.toLowerCase();
  const day = 86_400_000, now = Date.now();
  if (now - (faucetLog.address.get(address) ?? 0) < day) {
    const left = Math.ceil((day - (now - faucetLog.address.get(address))) / 3_600_000);
    throw problem(429, `This address had its gift today. Try again in about ${left} hours.`);
  }
  const visits = (faucetLog.visitor.get(who) ?? []).filter((t) => now - t < day);
  if (visits.length >= 3) throw problem(429, 'Three gifts a day from one place. Try again tomorrow.');
  const f = account(faucet.address), queued = [...mempool.values()].filter((m) => m.p.from === faucet.address);
  const spare = f.balance - queued.reduce((s, m) => s + m.p.amount + m.p.fee, 0n);
  if (spare < GIFT + Q.minFee(1)) throw problem(503, 'The faucet is empty for now: it fills as its node mines blocks. Try again soon.');
  const counter = f.nonce + BigInt(queued.length);
  const version = f.keys ? 2 : 1, fee = Q.minFee(version);
  const bytes = Q.signPayment(network, { version, from: faucet.address, to: address, amount: GIFT, fee, counter }, faucet.keys);
  const { id } = submit(bytes);
  faucetLog.address.set(address, now); faucetLog.visitor.set(who, [...visits, now]);
  return { id, amount: String(GIFT) };
}

function submit(bytes, { relay = true, except } = {}) {
  let x;
  try { x = itemOf(bytes); } catch (e) { throw problem(400, e.message); }
  const { p, id } = x;
  if (mempool.has(id) || chain.located.has(id)) throw problem(409, 'This payment is already known.');
  if (p.fee < Q.minFee(p.version)) throw problem(400, `The fee is too low: at least ${Q.formatCoins(Q.minFee(p.version))} QNTA.`);
  if (mempool.size >= 1000) throw problem(503, 'The queue is full. Try a higher fee later.');
  // checked against the chain plus the sender's payments already waiting
  const pending = new Map();
  for (const m of [...mempool.values()].filter((m) => m.p.from === p.from).sort((a, b) => Number(a.p.counter - b.p.counter))) chain.check(m.p, pending, { signatures: false });
  chain.check(p, pending);
  mempool.set(id, { bytes, p, id, time: Math.floor(Date.now() / 1000) });
  waiters.splice(0).forEach((w) => w());
  if (relay) gossip('payment', { payment: Q.toHex(bytes) }, except);
  return { id };
}

// ---- peers. Nodes talk plain HTTP(S) JSON under /api/p2p/. A node with SELF_URL tells peers where to push;
// one without it still keeps up, by asking its peers every few seconds.
const MAX_PEERS = 24, PEER_TIMEOUT = 8000;
const peers = new Map(); // url -> { url, height, work, seen, fails, bannedUntil, inbound }
let syncing = false;

function peerUrlProblem(raw) {
  let u; try { u = new URL(String(raw)); } catch { return 'not a URL'; }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return 'only plain http(s) URLs';
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const priv = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') ||
    (isIP(host) === 4 && /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) ||
    (isIP(host) === 6 && /^(::1?$|f[cd]|fe80)/i.test(host));
  if (priv && !ALLOW_PRIVATE) return 'private addresses are not accepted';
  return '';
}
const cleanPeerUrl = (raw) => { const u = new URL(String(raw)); return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`; };

async function peerCall(url, path, body) {
  const res = await fetch(url + '/api/p2p/' + path, {
    method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(PEER_TIMEOUT), redirect: 'error',
    headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  const buf = await res.arrayBuffer();
  if (buf.byteLength > 12 * 1024 * 1024) throw new Error('reply too big');
  const j = JSON.parse(Buffer.from(buf).toString('utf8') || 'null');
  if (!res.ok) throw Object.assign(new Error(j?.error || `HTTP ${res.status}`), { status: res.status });
  return j;
}
function ban(url, why) {
  const p = peers.get(url); if (!p) return;
  p.bannedUntil = Date.now() + 3600_000;
  log(`peer ${url} banned for an hour: ${why}`);
}
const usable = (p) => !(p.bannedUntil > Date.now());
function addPeer(raw, { inbound = false } = {}) {
  if (peerUrlProblem(raw)) return null;
  const url = cleanPeerUrl(raw);
  if (url === SELF_URL || peers.has(url) || peers.size >= MAX_PEERS) return peers.get(url) ?? null;
  const p = { url, height: 0, work: 0n, seen: 0, fails: 0, bannedUntil: 0, inbound };
  peers.set(url, p);
  return p;
}

function gossip(kind, body, except) {
  for (const p of peers.values()) {
    if (!usable(p) || p.url === except || !p.seen) continue;
    peerCall(p.url, kind, { ...body, from: SELF_URL || undefined }).catch(() => {});
  }
}

const hello = () => ({ network: network.name, genesis: network.genesis, height: tip().height, tip: tip().id, work: String(chain.work), waiting: mempool.size, url: SELF_URL || null });
// Our block ids from the tip back to block 0, close together at first, then further and further apart.
function locator() {
  const ids = [];
  for (let h = tip().height, step = 1; h > 0; h -= step) { ids.push(chain.blocks[h].id); if (ids.length > 10) step *= 2; }
  ids.push(network.genesis);
  return ids;
}
const wire = (b) => ({ header: Q.toHex(b.header), payments: b.payments.map((x) => Q.toHex(x.bytes)) });

async function greet(p) {
  try {
    const s = await peerCall(p.url, 'hello');
    if (s.genesis !== network.genesis) { peers.delete(p.url); log(`peer ${p.url} is on another network (${s.network}); dropped`); return; }
    p.height = Number(s.height); p.work = BigInt(s.work); p.seen = Date.now(); p.fails = 0;
    if (SELF_URL && !p.told) { p.told = true; peerCall(p.url, 'announce', { url: SELF_URL }).catch(() => {}); }
    if (p.work > chain.work) await syncFrom(p);
    else if (p.work < chain.work) await pushTo(p);
    if (s.waiting > 0) await pullWaiting(p);
  } catch (e) {
    if (++p.fails >= 6 && p.inbound) peers.delete(p.url);
  }
}

// Finds where the peer's chain and ours meet, then takes the peer's blocks from there, checking each one.
async function syncFrom(p) {
  if (syncing || !usable(p)) return;
  syncing = true;
  try {
    const { height: fork } = await peerCall(p.url, 'locate', { ids: locator() });
    if (!Number.isInteger(fork) || fork < 0 || fork > tip().height) return ban(p.url, 'no common block');
    if (tip().height - fork > MAX_REORG) return log(`peer ${p.url} forks ${tip().height - fork} blocks back; ignored`);
    let branch = fork === tip().height ? null : chain.prefix(fork, allocation);
    let from = fork + 1, taken = 0;
    for (;;) {
      const batch = await peerCall(p.url, `blocks?from=${from}&limit=50`);
      if (!Array.isArray(batch) || !batch.length) break;
      for (const b of batch) {
        let block;
        try {
          const items = b.payments.map((hex) => itemOf(Q.fromHex(hex)));
          block = await (branch ?? chain).validate(Q.fromHex(b.header, Q.HEADER_SIZE), items);
        } catch (e) {
          if (!branch && e.code === 409 && tip().height >= from) return; // our tip moved on meanwhile; try again next round
          return ban(p.url, `sent a bad block at ${from}: ${e.message}`);
        }
        if (branch) branch.apply(block);
        else { if (block.h.prev !== tip().id) return; accept(block, { relay: false }); }
        from++; taken++;
      }
      if (batch.length < 50) break;
    }
    if (branch && branch.work > chain.work) adopt(branch, `from ${p.url}`);
    else if (taken && !branch) log(`synced ${taken} blocks from ${p.url}, tip ${tip().height}`);
  } catch (e) {
    p.fails++;
  } finally { syncing = false; }
}

// A peer behind us, or on a lighter branch: we send it our blocks from where our chains meet. This is how a node that
// can't be reached (a home miner behind a router, say) still gets its blocks to the rest of the network.
async function pushTo(p) {
  try {
    const { height: fork } = await peerCall(p.url, 'locate', { ids: locator() });
    if (!Number.isInteger(fork) || fork >= tip().height) return;
    const out = []; let bytes = 0;
    for (const b of chain.blocks.slice(fork + 1, fork + 501)) { out.push(wire(b)); bytes += b.size * 2; if (bytes > 3_500_000) break; }
    await peerCall(p.url, 'branch', { blocks: out });
  } catch {}
}
// Payments waiting at a peer that we haven't seen yet.
async function pullWaiting(p) {
  try {
    for (const hex of (await peerCall(p.url, 'waiting')).slice(0, 100)) {
      try { submit(Q.fromHex(hex), { except: p.url }); } catch {}
    }
  } catch {}
}

async function peerLoop() {
  for (const s of (process.env.PEERS ? process.env.PEERS.split(',') : NET.seeds)) {
    const why = peerUrlProblem(s.trim());
    if (why) log(`peer ${s}: ${why}`); else addPeer(s.trim());
  }
  if (!peers.size && KIND !== 'devnet') log('no peers: this node runs on its own until one connects');
  for (let round = 0; ; round++) {
    await Promise.all([...peers.values()].filter(usable).map(greet));
    // every minute, learn the peers' peers
    if (round % 8 === 0 && peers.size < MAX_PEERS) {
      for (const p of [...peers.values()].filter((p) => usable(p) && p.seen)) {
        try { for (const u of (await peerCall(p.url, 'peers')).slice(0, 32)) addPeer(u); } catch {}
      }
    }
    await sleep(7000);
  }
}

// What a peer may ask
const p2p = {
  'GET hello': () => hello(),
  'GET peers': () => [...peers.values()].filter((p) => usable(p) && p.seen && Date.now() - p.seen < 120_000).map((p) => p.url).concat(SELF_URL ? [SELF_URL] : []),
  'POST announce': async (q, body) => {
    const why = peerUrlProblem(body.url); if (why) throw problem(400, `Peer URL: ${why}.`);
    const p = addPeer(body.url, { inbound: true });
    if (p && !p.seen) greet(p);
    return { ok: Boolean(p) };
  },
  'POST locate': (q, body) => {
    if (!Array.isArray(body.ids)) throw problem(400, 'Send { "ids": [...] }.');
    for (const id of body.ids.slice(0, 64)) if (chain.ids.has(id)) return { height: chain.ids.get(id) };
    return { height: null };
  },
  'GET blocks': (q) => {
    const from = Math.max(1, Number(q.get('from')) || 1), limit = Math.min(Number(q.get('limit')) || 50, 50), out = [];
    let bytes = 0;
    for (const b of chain.blocks.slice(from, from + limit)) {
      out.push({ header: Q.toHex(b.header), payments: b.payments.map((x) => Q.toHex(x.bytes)) });
      bytes += b.size; if (bytes > 4_000_000) break;
    }
    return out;
  },
  'POST block': async (q, body, req) => {
    let header, items;
    try { header = Q.fromHex(body.header, Q.HEADER_SIZE); items = body.payments.map((hex) => itemOf(Q.fromHex(hex))); } catch (e) { throw problem(400, 'A block is { header, payments: [hex] }.'); }
    const id = Q.blockId(header);
    if (chain.ids.has(id)) return { ok: true, known: true };
    const sender = body.from && peers.get(cleanPeerUrl(body.from));
    let prev; try { prev = Q.decodeHeader(header).prev; } catch (e) { throw problem(400, e.message); }
    if (prev !== tip().id) { if (sender) syncFrom(sender); return { ok: true, syncing: Boolean(sender) }; }
    const block = await chain.validate(header, items);
    if (block.h.prev !== tip().id) return { ok: true, stale: true };
    accept(block, { except: sender?.url });
    log(`block ${block.height} from a peer · ${items.length} payments`);
    return { ok: true };
  },
  'GET waiting': () => [...mempool.values()].slice(0, 100).map((m) => Q.toHex(m.bytes)),
  // A run of blocks from a peer that may not be reachable itself: they extend our tip, or make a branch from an older block.
  'POST branch': async (q, body) => {
    if (!Array.isArray(body.blocks) || !body.blocks.length || body.blocks.length > 500) throw problem(400, 'Send { "blocks": [{ header, payments }] }, at most 500.');
    let list;
    try { list = body.blocks.map((b) => ({ header: Q.fromHex(b.header, Q.HEADER_SIZE), items: b.payments.map((hex) => itemOf(Q.fromHex(hex))) })); } catch { throw problem(400, 'A block is { header, payments: [hex] }.'); }
    let prev; try { prev = Q.decodeHeader(list[0].header).prev; } catch (e) { throw problem(400, e.message); }
    const fork = chain.ids.get(prev);
    if (fork === undefined) throw problem(409, 'The first block’s parent is unknown here.');
    if (tip().height - fork > MAX_REORG) throw problem(409, 'That branch starts too far back.');
    if (syncing) throw problem(503, 'Busy syncing. Try again.');
    syncing = true;
    try {
      const branch = fork === tip().height ? null : chain.prefix(fork, allocation);
      let added = 0;
      for (const { header, items } of list) {
        if (chain.ids.has(Q.blockId(header)) && !branch) continue;
        const block = await (branch ?? chain).validate(header, items);
        if (branch) branch.apply(block);
        else { if (block.h.prev !== tip().id) break; accept(block); }
        added++;
      }
      if (branch && branch.work > chain.work) adopt(branch, 'pushed by a peer');
      else if (added && !branch) log(`took ${added} pushed blocks, tip ${tip().height}`);
      return { ok: true, height: tip().height };
    } finally { syncing = false; }
  },
  'POST payment': (q, body) => {
    if (typeof body.payment !== 'string') throw problem(400, 'Send { "payment": "<hex>" }.');
    const sender = body.from && peers.get(cleanPeerUrl(body.from));
    try { return submit(Q.fromHex(body.payment), { except: sender?.url }); } catch (e) { if (e.code === 409) return { ok: true, known: true }; throw e; }
  },
};

// ---- views
const paymentView = ({ p, id, time }) => {
  const at = chain.located.get(id), block = at && blocks()[at.height];
  return {
    id, version: p.version, from: p.from, to: p.to, amount: String(p.amount), fee: String(p.fee), counter: String(p.counter), size: p.size,
    expires: p.expires, block: at ? at.height : null, time: block ? block.h.time : time,
    status: at ? 'confirmed' : 'waiting', confirmations: at ? tip().height - at.height + 1 : 0,
  };
};
const blockView = (b) => ({
  height: b.height, id: b.id, prev: b.h.prev, time: b.h.time, miner: b.h.miner, nonce: String(b.h.nonce), payments: b.payments.length,
  size: b.size, reward: String(b.reward), fees: String(b.fees), difficulty: String(workOf(b.target)), confirmations: tip().height - b.height + 1,
});
const findPayment = (id) => mempool.get(id) ?? (chain.located.has(id) ? blocks()[chain.located.get(id).height].payments[chain.located.get(id).index] : null);
const livePeers = () => [...peers.values()].filter((p) => usable(p) && p.seen && Date.now() - p.seen < 60_000);

function stats() {
  const all = blocks(), now = Math.floor(Date.now() / 1000), dayBlocks = all.filter((b) => b.height > 0 && now - b.h.time < 86400);
  const recent = all.slice(-WINDOW - 1).filter((b) => b.height > 0);
  const span = recent.length > 1 ? recent.at(-1).h.time - recent[0].h.time : 0;
  const power = span > 0 ? Number(recent.slice(1).reduce((s, b) => s + workOf(b.target), 0n)) / span : 0;
  const miners = new Map();
  for (const b of all.slice(1)) { const m = miners.get(b.h.miner) ?? { address: b.h.miner, blocks: 0, earned: 0n, last: 0 }; m.blocks++; m.earned += b.reward + b.fees; m.last = b.h.time; miners.set(b.h.miner, m); }
  return {
    height: tip().height, time: tip().h.time, waiting: mempool.size, power: Math.round(power * 10) / 10,
    blockTime: span > 0 ? span / (recent.length - 1) : BLOCK_SECONDS, peers: livePeers().length,
    day: { blocks: dayBlocks.length, payments: dayBlocks.reduce((s, b) => s + b.payments.length, 0), miners: new Set(dayBlocks.map((b) => b.h.miner)).size, fees: String(dayBlocks.reduce((s, b) => s + b.fees, 0n)) },
    accounts: [...chain.accounts.values()].filter((a) => a.balance > 0n || a.nonce > 0n).length,
    payments: chain.located.size, mined: String(BigInt(all.length - 1) * REWARD),
    miners: [...miners.values()].sort((a, b) => b.blocks - a.blocks).slice(0, 10).map((m) => ({ ...m, earned: String(m.earned) })),
    dots: { from: Math.max(1, all.length - 120), payments: all.slice(Math.max(1, all.length - 120)).map((b) => b.payments.length) },
  };
}

function charts(span) {
  const now = Math.floor(Date.now() / 1000), hours = span === 'week' ? 168 : 24, step = span === 'week' ? 6 * 3600 : 3600;
  const buckets = Array.from({ length: hours * 3600 / step }, (_, i) => ({ time: now - (hours * 3600) + i * step, blocks: 0, payments: 0 }));
  for (const b of blocks().slice(1)) {
    const i = Math.floor((b.h.time - (now - hours * 3600)) / step);
    if (i >= 0 && i < buckets.length) { buckets[i].blocks++; buckets[i].payments += b.payments.length; }
  }
  return { span, step, buckets };
}

function search(q) {
  q = q.trim().toLowerCase();
  const all = blocks();
  if (/^\d{1,10}$/.test(q) && all[Number(q)]) return [{ kind: 'block', key: q, label: `Block ${Number(q).toLocaleString('en')}` }];
  const bare = q.replace(/^0x/, '');
  if (/^[0-9a-f]{64}$/.test(bare)) {
    const out = [];
    if (chain.ids.has(bare)) out.push({ kind: 'block', key: String(chain.ids.get(bare)), label: `Block ${chain.ids.get(bare)}` });
    if (findPayment(bare)) out.push({ kind: 'payment', key: bare, label: 'Payment' });
    if (chain.accounts.has('0x' + bare)) out.push({ kind: 'address', key: '0x' + bare, label: 'Address' });
    return out;
  }
  if (bare.length >= 4 && /^[0-9a-f]+$/.test(bare)) {
    const out = [];
    for (const a of chain.accounts.keys()) if (a.slice(2).startsWith(bare) && out.length < 5) out.push({ kind: 'address', key: a, label: 'Address' });
    for (const b of all.slice(1).reverse()) if (b.id.startsWith(bare) && out.length < 8) out.push({ kind: 'block', key: String(b.height), label: `Block ${b.height}` });
    for (const id of chain.located.keys()) if (id.startsWith(bare) && out.length < 10) out.push({ kind: 'payment', key: id, label: 'Payment' });
    return out;
  }
  return [];
}

// ---- site settings (the admin panel): the X account and the $QNTA contract address on Robinhood Chain
const SITE_FILE = join(DATA, 'site.json');
const site = { x: '', ca: '', updated: 0, ...(existsSync(SITE_FILE) ? JSON.parse(readFileSync(SITE_FILE, 'utf8')) : {}) };
const ADMIN = (() => {
  if (process.env.QUANTA_ADMIN_PASSWORD) return { password: process.env.QUANTA_ADMIN_PASSWORD, from: 'QUANTA_ADMIN_PASSWORD' };
  const file = join(DATA, 'admin-password.txt');
  if (!existsSync(file)) { mkdirSync(DATA, { recursive: true }); writeFileSync(file, randomBytes(12).toString('base64url') + '\n', { mode: 0o600 }); }
  return { password: readFileSync(file, 'utf8').trim(), from: file };
})();
const sessions = new Map(); // token -> expiry (ms)
const tries = new Map(); // ip -> { n, since }
const SESSION_MS = 2 * 3600_000;
const digest = (x) => createHash('sha256').update(String(x)).digest();
function login(password, ip) {
  const t = tries.get(ip) ?? { n: 0, since: Date.now() };
  if (Date.now() - t.since > 15 * 60_000) { t.n = 0; t.since = Date.now(); }
  if (t.n >= 5) throw problem(429, 'Too many wrong passwords. Wait 15 minutes.');
  if (!timingSafeEqual(digest(password), digest(ADMIN.password))) { t.n++; tries.set(ip, t); throw problem(401, 'That password is wrong.'); }
  tries.delete(ip);
  const token = randomBytes(32).toString('hex'); sessions.set(token, Date.now() + SESSION_MS);
  return { token, expires: Date.now() + SESSION_MS };
}
function admin(req) {
  const token = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.authorization ?? '')?.[1], until = token && sessions.get(token);
  if (!until || until < Date.now()) { if (token) sessions.delete(token); throw problem(401, 'Sign in again.'); }
  return token;
}
function cleanX(raw) {
  let v = String(raw ?? '').trim();
  if (!v) return '';
  if (/^@?[A-Za-z0-9_]{1,15}$/.test(v)) return 'https://x.com/' + v.replace(/^@/, '');
  let u; try { u = new URL(v); } catch { throw problem(400, 'X: paste a link like https://x.com/name, or just @name.'); }
  const host = u.hostname.replace(/^www\./, ''), handle = u.pathname.split('/')[1] ?? '';
  if (u.protocol !== 'https:' || !['x.com', 'twitter.com'].includes(host) || !/^[A-Za-z0-9_]{1,15}$/.test(handle)) throw problem(400, 'X: paste a link like https://x.com/name, or just @name.');
  return 'https://x.com/' + handle;
}
function cleanCa(raw) {
  const v = String(raw ?? '').trim();
  if (!v) return '';
  if (!/^0x[0-9a-fA-F]{40}$/.test(v)) throw problem(400, 'Contract address: 0x and 40 characters from 0–9 and a–f, as Robinhood Chain shows it.');
  return v;
}
const siteView = () => ({ x: site.x, ca: site.ca, chain: 'Robinhood Chain', updated: site.updated });

// ---- the API
const routes = {
  'GET status': () => ({
    network: network.name, kind: KIND, label: NET.label, genesis: network.genesis, height: tip().height, tip: tip().id, difficulty: String(workOf(chain.nextTarget())),
    peers: livePeers().length, synced: !syncing && !livePeers().some((p) => p.work > chain.work), miningPaused: false, waiting: mempool.size,
    minFee: String(Q.minFee(1)), feePerKB: String(Q.FEE_PER_KB),
    features: { send: true, faucet: Boolean(faucet), mining: true, signedPayments: true, keysOnce: true },
  }),
  'GET network': () => ({
    name: `Quanta ${NET.label.toLowerCase()}`, id: network.name, genesis: network.genesis, prefix: '0x', blockTime: `About ${BLOCK_SECONDS} seconds`,
    mining: 'Proof of work, scrypt (N=4096, r=8, p=1)', reward: `${Q.formatCoins(REWARD)} QNTA a block`,
    fees: `At least ${Q.formatCoins(Q.FEE_PER_KB)} QNTA for each 1,000 bytes, all to the miner`,
    signatures: 'ML-DSA-65 and SLH-DSA-SHA2-128s', unit: '0.00000001 QNTA', blockSize: '1 MB', faucet: faucet?.address ?? null,
    peers: livePeers().map((p) => ({ url: p.url, height: p.height })),
  }),
  'GET stats': () => stats(),
  'GET charts': (key = 'day') => { if (!['day', 'week'].includes(key)) throw problem(404, 'Choose day or week.'); return charts(key); },
  'GET blocks': (key, q) => {
    const all = blocks();
    if (key === undefined) {
      const before = Math.min(Number(q.get('before')) || all.length, all.length), limit = Math.min(Number(q.get('limit')) || 20, 100);
      return all.slice(Math.max(1, before - limit), before).reverse().map(blockView);
    }
    const b = /^\d+$/.test(key) ? all[Number(key)] : all[chain.ids.get(key)];
    if (!b || !b.height) throw problem(404, 'There is no block like this.');
    return { ...blockView(b), payments: b.payments.map((x) => paymentView(x)) };
  },
  'GET payments': (id, q) => {
    if (id === undefined) {
      const all = blocks(), limit = Math.min(Number(q.get('limit')) || 20, 100), list = [];
      for (let i = all.length - 1; i > 0 && list.length < limit; i--) for (const x of [...all[i].payments].reverse()) if (list.length < limit) list.push(paymentView(x));
      return { total: chain.located.size, waiting: [...mempool.values()].reverse().map(paymentView), payments: list };
    }
    const x = findPayment(id); if (!x) throw problem(404, 'There is no payment like this.');
    return paymentView(x);
  },
  'GET signed': (id) => {
    const x = findPayment(id); if (!x) throw problem(404, 'There is no payment like this.');
    const out = { payment: Q.toHex(x.bytes), network };
    if (x.p.version !== 1) { const k = account(x.p.from).keys; out.keys = k && { lattice: Q.toHex(k.lattice), hash: Q.toHex(k.hash) }; }
    return out;
  },
  'GET accounts': (address, q) => {
    if (address === undefined) {
      const list = [...chain.accounts.entries()].filter(([, a]) => a.balance > 0n).sort((a, b) => (b[1].balance > a[1].balance ? 1 : -1));
      return { total: list.length, accounts: list.slice(0, Math.min(Number(q.get('limit')) || 50, 100)).map(([address, a]) => ({ address, balance: String(a.balance), payments: a.payments.length, mined: a.mined.length })) };
    }
    const p = Q.addressProblem(address); if (p) throw problem(400, p);
    const a = account(address.toLowerCase()), waiting = [...mempool.values()].filter((m) => m.p.from === address || m.p.to === address);
    const outgoing = waiting.filter((m) => m.p.from === address);
    return {
      address, balance: String(a.balance), spendable: String(a.balance - outgoing.reduce((s, m) => s + m.p.amount + m.p.fee, 0n)),
      nonce: String(a.nonce), nextNonce: String(a.nonce + BigInt(outgoing.length)), keysStored: Boolean(a.keys),
      payments: [...waiting.reverse().map(paymentView), ...a.payments.slice(-50).reverse().map((id) => paymentView(findPayment(id)))],
      count: a.payments.length, mined: { count: a.mined.length, blocks: a.mined.slice(-20).reverse().map((h) => blockView(blocks()[h])) },
    };
  },
  'GET search': (key, q) => search(q.get('q') ?? ''),
  'POST payments': async (key, q, req) => {
    const body = JSON.parse(await readBody(req) || '{}');
    if (typeof body.payment !== 'string') throw problem(400, 'Send JSON like { "payment": "<hex>" }.');
    return submit(Q.fromHex(body.payment));
  },
  'GET work': (key, q) => {
    const miner = q.get('miner') ?? '';
    if (!Q.ADDRESS.test(miner)) throw problem(400, 'Ask with ?miner=0x… (your Quanta address).');
    const { header, target } = template(miner);
    return { header: Q.toHex(header), target: Q.toHex(Q.fromNumber(target, 32)), height: tip().height + 1 };
  },
  'POST work': async (key, q, req) => {
    let header;
    try { header = Q.fromHex(JSON.parse(await readBody(req)).header, Q.HEADER_SIZE); } catch { throw problem(400, 'Send JSON like { "header": "<hex>" }.'); }
    return take(header);
  },
  'POST faucet': async (key, q, req) => {
    if (!req.headers['content-type']?.startsWith('application/json')) throw problem(400, 'Send JSON like { "address": "0x…" }.');
    const { address } = JSON.parse(await readBody(req) || '{}');
    return give(String(address ?? ''), clientIp(req));
  },
  'GET site': () => siteView(),
  'POST admin': async (key, q, req) => {
    const body = JSON.parse(await readBody(req) || '{}');
    if (key === 'login') return login(String(body.password ?? ''), clientIp(req));
    const token = admin(req);
    if (key === 'logout') { sessions.delete(token); return { ok: true }; }
    if (key === 'site') {
      const next = { x: cleanX(body.x), ca: cleanCa(body.ca), updated: Date.now() };
      Object.assign(site, next);
      await mkdir(DATA, { recursive: true }); await writeFile(SITE_FILE, JSON.stringify(site, null, 2));
      log(`admin: site settings saved (x=${site.x || '–'}, ca=${site.ca || '–'})`);
      return siteView();
    }
    throw problem(404, 'This address doesn’t exist.');
  },
  'GET admin': (key, q, req) => { admin(req); return { ok: true, ...siteView() }; },
  // Long poll: answers when a block or payment arrives, or after 25 s. Pages use it to update at once.
  'GET wait': () => new Promise((ok) => { const t = setTimeout(() => ok({ height: tip().height }), 25000); waiters.push(() => { clearTimeout(t); ok({ height: tip().height }); }); }),
  'GET p2p': (key, q, req) => { const r = KIND !== 'devnet' && p2p[`GET ${key}`]; if (!r) throw problem(404, 'This address doesn’t exist.'); return r(q, {}, req); },
  'POST p2p': async (key, q, req) => {
    const r = KIND !== 'devnet' && p2p[`POST ${key}`]; if (!r) throw problem(404, 'This address doesn’t exist.');
    let body; try { body = JSON.parse(await readBody(req, 4 * 1024 * 1024) || '{}'); } catch (e) { throw e.code ? e : problem(400, 'Send JSON.'); }
    return r(q, body ?? {}, req);
  },
};

const readBody = (req, max = 64 * 1024) => new Promise((ok, no) => {
  let size = 0; const parts = [];
  req.on('data', (c) => { size += c.length; if (size > max) { no(problem(413, 'Too big.')); req.destroy(); } else parts.push(c); });
  req.on('end', () => ok(Buffer.concat(parts).toString('utf8')));
});
const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(body, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
};

// ---- static files
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon', '.mp4': 'video/mp4' };
async function serveFile(res, path) {
  const base = path.startsWith('/node_modules/') ? MODULES : WEB, rel = path.startsWith('/node_modules/') ? path.slice('/node_modules/'.length) : path;
  let file = normalize(join(base, decodeURIComponent(rel)));
  if (!file.startsWith(base)) return json(res, 403, { error: 'No.' });
  try { if ((await stat(file)).isDirectory()) file = join(file, 'index.html'); } catch { if (!extname(file)) file += '.html'; }
  try {
    let body = await readFile(file);
    // Bare imports (@noble/…, @scure/…) become paths, so modules also load inside web workers, where import maps don't apply.
    // A production build does the same with a bundler.
    if (/\.(m?js)$/.test(file)) body = body.toString('utf8').replace(/((?:from|import)\s*\(?\s*)(['"])(@noble|@scure)\//g, '$1$2/node_modules/$3/');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  } catch { res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' }); res.end(await readFile(join(WEB, '404.html')).catch(() => 'Not found')); }
}

// ---- saving and loading
function persist() {
  clearTimeout(persist.t);
  persist.t = setTimeout(async () => {
    await mkdir(DATA, { recursive: true });
    const saved = { network: network.name, genesis: network.genesis, blocks: chain.blocks.slice(1).map((b) => ({ header: Q.toHex(b.header), payments: b.payments.map((x) => Q.toHex(x.bytes)) })) };
    if (KIND === 'devnet') saved.faucet = faucet.seed; // the devnet keeps its faucet with its chain, as before
    await writeFile(CHAIN_FILE + '.tmp', JSON.stringify(saved));
    await rename(CHAIN_FILE + '.tmp', CHAIN_FILE);
  }, 500);
}
async function load() {
  const saved = existsSync(CHAIN_FILE) ? JSON.parse(readFileSync(CHAIN_FILE, 'utf8')) : null;
  const ok = saved && saved.genesis === network.genesis;
  if (FAUCET_ON) {
    let seed;
    if (KIND === 'devnet') seed = ok && saved.faucet ? Q.fromHex(saved.faucet) : null;
    else if (existsSync(KEYS_FILE)) seed = Q.fromHex(JSON.parse(readFileSync(KEYS_FILE, 'utf8')).seed);
    seed ??= crypto.getRandomValues(new Uint8Array(32));
    if (KIND !== 'devnet' && !existsSync(KEYS_FILE)) { mkdirSync(DATA, { recursive: true }); writeFileSync(KEYS_FILE, JSON.stringify({ seed: Q.toHex(seed) }), { mode: 0o600 }); }
    log('making the faucet’s keys…');
    faucet = { seed: Q.toHex(seed), keys: Q.keysFromEntropy(seed) }; faucet.address = faucet.keys.address;
  }
  if (NET.premine) allocation = { address: faucet.address, amount: NET.premine }; // the devnet's only allocation: the faucet's reserve
  chain = Chain.start(allocation);
  if (ok) {
    // our own file: blocks were checked when they came, so they are replayed without checking signatures again
    for (const b of saved.blocks) {
      const block = await chain.validate(Q.fromHex(b.header), b.payments.map((hex) => itemOf(Q.fromHex(hex))), { pow: false, signatures: false, times: false }).catch(() => null);
      if (!block) { log(`saved chain stops being valid at ${chain.tip().height + 1}; kept the blocks before it`); break; }
      chain.apply(block);
    }
    log(`loaded ${chain.tip().height} blocks`);
  }
  persist();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function log(s) { console.log(`${new Date().toISOString().slice(11, 19)}  ${s}`); }

await load();
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type, authorization', 'access-control-allow-methods': 'GET, POST' }); return res.end(); }
  if (!url.pathname.startsWith('/api/')) return serveFile(res, url.pathname);
  const [, , name, key, ...rest] = url.pathname.split('/');
  const route = routes[`${req.method} ${name}`];
  try {
    if (!route || rest.length) throw problem(404, 'This address doesn’t exist.');
    json(res, 200, await route(key, url.searchParams, req));
  } catch (e) {
    if (!e.code || typeof e.code !== 'number') log('error: ' + (e.stack ?? e));
    json(res, typeof e.code === 'number' ? e.code : 500, { error: typeof e.code === 'number' ? e.message : 'Something went wrong on the node.' });
  }
}).listen(PORT, HOST, () => {
  log(`Quanta ${NET.label.toLowerCase()} ${network.name} at http://localhost:${PORT} · tip ${tip().height}`);
  log(`faucet ${faucet ? 'on, ' + faucet.address.slice(0, 12) + '…' : 'off'} · house miner ${HOUSE_ON ? 'on' : 'off'}${SELF_URL ? ' · public at ' + SELF_URL : ''}`);
  log(`admin panel: http://localhost:${PORT}/admin/ (password from ${ADMIN.from})`);
});

if (HOUSE_ON) {
  const to = process.env.MINER_ADDRESS || faucet?.address;
  if (!to || !Q.ADDRESS.test(to)) log('house miner: set MINER_ADDRESS=0x… (or FAUCET=1) to give it an address; not mining');
  else houseMiner(to);
}
if (KIND !== 'devnet') peerLoop();
