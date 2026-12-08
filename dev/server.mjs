// Quanta dev server: serves web/ and runs a small, real devnet behind /api.
// Real scrypt proof of work, real ML-DSA-65 + SLH-DSA signatures, a mempool, a faucet and work for web miners.
// Not the production node: one process, no peers, simple difficulty. State is kept in dev/data/chain.json.
//   npm run dev            -> http://localhost:4310
//   PORT=5000 npm run dev
//   HOST=0.0.0.0 TRUST_PROXY=1 …    (see the comments by HOST below)
//   QUANTA_ADMIN_PASSWORD=… npm run dev   (the admin panel at /admin/; without it a password is made and saved in dev/data/admin-password.txt)
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { scrypt as scryptCb, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from '@noble/hashes/sha2.js';
import * as Q from '../web/assets/js/protocol.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WEB = join(ROOT, 'web'), MODULES = join(ROOT, 'node_modules'), DATA = join(ROOT, 'dev', 'data');
const PORT = Number(process.env.PORT) || 4310;
// Listens on this machine only by default; a reverse proxy (nginx) faces the internet. HOST=0.0.0.0 to open it up.
const HOST = process.env.HOST || '127.0.0.1';
// Behind nginx every request comes from 127.0.0.1: with TRUST_PROXY=1 the visitor's address is read from X-Real-IP,
// which nginx sets, so the faucet's daily limit and the admin login limit apply per visitor.
const clientIp = (req) => (process.env.TRUST_PROXY && req.headers['x-real-ip']) || req.socket.remoteAddress;

// ---- the network
const BLOCK_SECONDS = 20, WINDOW = 12, REWARD = 10n * Q.COIN, PREMINE = 5_000n * Q.COIN, GIFT = 2n * Q.COIN;
const MAX_BLOCK = 1_000_000, TWO256 = 1n << 256n;
const EASIEST = TWO256 / 60n - 1n; // about 60 tries a block at the start
const params = `quanta-devnet-1\n${BLOCK_SECONDS}\n${EASIEST}\n${REWARD}`;
const network = { name: 'quanta-devnet-1', genesis: Q.toHex(sha256(Q.concat(Q.text('Quanta genesis v1\n'), Q.text(params)))) };
const workOf = (target) => TWO256 / (target + 1n);
const scryptAsync = (h) => new Promise((ok, no) => scryptCb(h, h, 32, { N: 4096, r: 8, p: 1 }, (e, k) => (e ? no(e) : ok(new Uint8Array(k)))));

// ---- state
const blocks = []; // { height, id, header, h (decoded), payments: [{ bytes, p, id }], size, target, fees, reward }
const accounts = new Map(); // address -> { balance, nonce, keys, payments: [id], mined: [height] }
const located = new Map(); // payment id -> { height, index }
const mempool = new Map(); // id -> { bytes, p, id, time }
const faucetLog = { address: new Map(), visitor: new Map() };
let faucet; // { keys, address }

const account = (a) => { if (!accounts.has(a)) accounts.set(a, { balance: 0n, nonce: 0n, keys: null, payments: [], mined: [] }); return accounts.get(a); };
const tip = () => blocks.at(-1);
const genesisEntry = () => ({ height: 0, id: network.genesis, h: { time: Math.floor(Date.now() / 1000) - BLOCK_SECONDS }, target: EASIEST, payments: [] });

function nextTarget() {
  const recent = blocks.slice(-WINDOW - 1).filter((b) => b.height > 0);
  if (recent.length < 3) return EASIEST;
  const span = Math.max(1, recent.at(-1).h.time - recent[0].h.time), count = recent.length - 1;
  const avgWork = recent.slice(1).reduce((s, b) => s + workOf(b.target), 0n) / BigInt(count);
  let want = (avgWork * BigInt(BLOCK_SECONDS * count)) / BigInt(span); // tries a block should take
  const last = workOf(tip().target);
  if (want > last * 2n) want = last * 2n;
  if (want < last / 2n) want = last / 2n;
  const t = TWO256 / (want > 1n ? want : 1n) - 1n;
  return t > EASIEST ? EASIEST : t;
}

// Checks one payment against an account snapshot. `pending` holds what earlier payments in the same batch changed.
function check(p, pending = new Map(), { signatures = true } = {}) {
  const base = account(p.from), view = pending.get(p.from) ?? { balance: base.balance, nonce: base.nonce, keys: base.keys };
  if (p.counter !== view.nonce) throw problem(409, `The counter should be ${view.nonce}, not ${p.counter}.`);
  if (p.expires && p.expires < tip().height + 1) throw problem(409, 'This payment has expired.');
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

function apply(block, { save = true } = {}) {
  block.payments.forEach(({ p, id }, index) => {
    const from = account(p.from), to = account(p.to);
    if (!from.keys) from.keys = { lattice: p.latticeKey, hash: p.hashKey };
    from.balance -= p.amount + p.fee; from.nonce += 1n; to.balance += p.amount;
    from.payments.push(id); if (p.to !== p.from) to.payments.push(id);
    located.set(id, { height: block.height, index });
    mempool.delete(id);
  });
  const miner = account(block.h.miner);
  miner.balance += block.reward + block.fees; miner.mined.push(block.height);
  blocks.push(block);
  // payments that no longer fit (a counter already used, say) leave the queue
  const pending = new Map();
  for (const [id, m] of [...mempool]) { try { check(m.p, pending, { signatures: false }); } catch { mempool.delete(id); } }
  if (save) persist();
  waiters.splice(0).forEach((w) => w());
}

function makeBlock(headerBytes, items) {
  const h = Q.decodeHeader(headerBytes), fees = items.reduce((s, x) => s + x.p.fee, 0n);
  return { height: h.height, id: Q.blockId(headerBytes), header: headerBytes, h, payments: items, target: nextTarget(), fees, reward: REWARD,
    size: Q.HEADER_SIZE + items.reduce((s, x) => s + x.bytes.length, 0) };
}

// Payments for the next block: best fee per byte first, each sender's counters in order, by bytes.
function pickPayments() {
  const pending = new Map(), out = [];
  let size = Q.HEADER_SIZE;
  const list = [...mempool.values()].sort((a, b) => (a.p.counter === b.p.counter ? Number(b.p.fee * 1000n / BigInt(b.bytes.length) - a.p.fee * 1000n / BigInt(a.bytes.length)) : Number(a.p.counter - b.p.counter)));
  for (const m of list) {
    if (size + m.bytes.length > MAX_BLOCK) continue;
    try { check(m.p, pending, { signatures: false }); out.push(m); size += m.bytes.length; } catch {}
  }
  return out;
}

// ---- work for miners
const templates = new Map(); // paymentsHash -> items, for the current tip
function template(miner) {
  const items = pickPayments(), paymentsHash = Q.paymentsHashOf(items.map((x) => x.bytes));
  if (templates.size > 200) templates.clear();
  templates.set(paymentsHash + tip().id, items);
  const time = Math.max(Math.floor(Date.now() / 1000), tip().h.time + 1);
  return { header: Q.encodeHeader({ height: tip().height + 1, prev: tip().id, paymentsHash, miner, time, nonce: 0 }), target: nextTarget() };
}
async function take(headerBytes, { fromHouse = false } = {}) {
  const h = Q.decodeHeader(headerBytes);
  if (h.prev !== tip().id || h.height !== tip().height + 1) throw problem(409, 'Stale: another block was found first. Ask for new work.');
  const items = templates.get(h.paymentsHash + h.prev);
  if (!items) throw problem(409, 'Unknown work. Ask for new work.');
  if (h.time > Date.now() / 1000 + 600 || h.time <= tip().h.time - 600) throw problem(400, 'The block’s time is off.');
  const hash = await scryptAsync(headerBytes);
  if (!Q.meetsTarget(hash, nextTarget())) throw problem(400, 'This header doesn’t meet the target.');
  if (h.prev !== tip().id) throw problem(409, 'Stale: another block was found first.');
  const block = makeBlock(headerBytes, items);
  apply(block);
  log(`block ${block.height} by ${fromHouse ? 'house miner' : h.miner.slice(0, 10) + '…'} · ${items.length} payments`);
  return { height: block.height, id: block.id };
}

// The house miner keeps the devnet moving: a few tries a second, so web miners can win blocks too.
let houseTries = 0;
async function houseMiner() {
  for (;;) {
    try {
      const { header } = template(faucet.address);
      const nonce0 = BigInt(Math.floor(Math.random() * 2 ** 40));
      for (let i = 0n; i < 400n; i++) {
        const tryHeader = header.slice(); tryHeader.set(Q.fromNumber(nonce0 + i, 8), 109);
        if (Q.decodeHeader(tryHeader).prev !== tip().id) break;
        houseTries++;
        const hash = await scryptAsync(tryHeader);
        if (Q.meetsTarget(hash, nextTarget())) { await take(tryHeader, { fromHouse: true }).catch(() => {}); break; }
        await sleep(25);
      }
    } catch (e) { log('house miner: ' + e.message); await sleep(1000); }
  }
}

// ---- the faucet
async function give(address, who) {
  const p = Q.addressProblem(address); if (p) throw problem(400, p);
  address = address.toLowerCase();
  const day = 86_400_000, now = Date.now();
  if (now - (faucetLog.address.get(address) ?? 0) < day) {
    const left = Math.ceil((day - (now - faucetLog.address.get(address))) / 3_600_000);
    throw problem(429, `This address had its gift today. Try again in about ${left} hours.`);
  }
  const visits = (faucetLog.visitor.get(who) ?? []).filter((t) => now - t < day);
  if (visits.length >= 3) throw problem(429, 'Three gifts a day from one place. Try again tomorrow.');
  const f = account(faucet.address), counter = f.nonce + BigInt([...mempool.values()].filter((m) => m.p.from === faucet.address).length);
  const version = f.keys ? 2 : 1, fee = Q.minFee(version);
  const bytes = Q.signPayment(network, { version, from: faucet.address, to: address, amount: GIFT, fee, counter }, faucet.keys);
  const { id } = submit(bytes);
  faucetLog.address.set(address, now); faucetLog.visitor.set(who, [...visits, now]);
  return { id, amount: String(GIFT) };
}

function submit(bytes) {
  let p;
  try { p = Q.decodePayment(bytes); } catch (e) { throw problem(400, e.message); }
  const id = Q.paymentId(network, p.signed);
  if (mempool.has(id) || located.has(id)) throw problem(409, 'This payment is already known.');
  if (p.fee < Q.minFee(p.version)) throw problem(400, `The fee is too low: at least ${Q.formatCoins(Q.minFee(p.version))} QNTA.`);
  if (mempool.size >= 1000) throw problem(503, 'The queue is full. Try a higher fee later.');
  // checked against the chain plus the sender's payments already waiting
  const pending = new Map();
  for (const m of [...mempool.values()].filter((m) => m.p.from === p.from).sort((a, b) => Number(a.p.counter - b.p.counter))) check(m.p, pending, { signatures: false });
  check(p, pending);
  mempool.set(id, { bytes, p, id, time: Math.floor(Date.now() / 1000) });
  waiters.splice(0).forEach((w) => w());
  return { id };
}

// ---- views
const paymentView = ({ p, id, time }) => {
  const at = located.get(id), block = at && blocks[at.height];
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
const findPayment = (id) => mempool.get(id) ?? (located.has(id) ? blocks[located.get(id).height].payments[located.get(id).index] : null);

function stats() {
  const now = Math.floor(Date.now() / 1000), dayBlocks = blocks.filter((b) => b.height > 0 && now - b.h.time < 86400);
  const recent = blocks.slice(-WINDOW - 1).filter((b) => b.height > 0);
  const span = recent.length > 1 ? recent.at(-1).h.time - recent[0].h.time : 0;
  const power = span > 0 ? Number(recent.slice(1).reduce((s, b) => s + workOf(b.target), 0n)) / span : 0;
  const miners = new Map();
  for (const b of blocks.slice(1)) { const m = miners.get(b.h.miner) ?? { address: b.h.miner, blocks: 0, earned: 0n, last: 0 }; m.blocks++; m.earned += b.reward + b.fees; m.last = b.h.time; miners.set(b.h.miner, m); }
  return {
    height: tip().height, time: tip().h.time, waiting: mempool.size, power: Math.round(power * 10) / 10,
    blockTime: span > 0 ? span / (recent.length - 1) : BLOCK_SECONDS,
    day: { blocks: dayBlocks.length, payments: dayBlocks.reduce((s, b) => s + b.payments.length, 0), miners: new Set(dayBlocks.map((b) => b.h.miner)).size, fees: String(dayBlocks.reduce((s, b) => s + b.fees, 0n)) },
    accounts: [...accounts.values()].filter((a) => a.balance > 0n || a.nonce > 0n).length,
    payments: located.size, mined: String(BigInt(blocks.length - 1) * REWARD),
    miners: [...miners.values()].sort((a, b) => b.blocks - a.blocks).slice(0, 10).map((m) => ({ ...m, earned: String(m.earned) })),
    dots: { from: Math.max(1, blocks.length - 120), payments: blocks.slice(Math.max(1, blocks.length - 120)).map((b) => b.payments.length) },
  };
}

function charts(span) {
  const now = Math.floor(Date.now() / 1000), hours = span === 'week' ? 168 : 24, step = span === 'week' ? 6 * 3600 : 3600;
  const buckets = Array.from({ length: hours * 3600 / step }, (_, i) => ({ time: now - (hours * 3600) + i * step, blocks: 0, payments: 0 }));
  for (const b of blocks.slice(1)) {
    const i = Math.floor((b.h.time - (now - hours * 3600)) / step);
    if (i >= 0 && i < buckets.length) { buckets[i].blocks++; buckets[i].payments += b.payments.length; }
  }
  return { span, step, buckets };
}

function search(q) {
  q = q.trim().toLowerCase();
  if (/^\d{1,10}$/.test(q) && blocks[Number(q)]) return [{ kind: 'block', key: q, label: `Block ${Number(q).toLocaleString('en')}` }];
  const bare = q.replace(/^0x/, '');
  if (/^[0-9a-f]{64}$/.test(bare)) {
    const out = [];
    const b = blocks.find((x) => x.id === bare); if (b) out.push({ kind: 'block', key: String(b.height), label: `Block ${b.height}` });
    if (findPayment(bare)) out.push({ kind: 'payment', key: bare, label: 'Payment' });
    if (accounts.has('0x' + bare)) out.push({ kind: 'address', key: '0x' + bare, label: 'Address' });
    return out;
  }
  if (bare.length >= 4 && /^[0-9a-f]+$/.test(bare)) {
    const out = [];
    for (const a of accounts.keys()) if (a.slice(2).startsWith(bare) && out.length < 5) out.push({ kind: 'address', key: a, label: 'Address' });
    for (const b of blocks.slice(1).reverse()) if (b.id.startsWith(bare) && out.length < 8) out.push({ kind: 'block', key: String(b.height), label: `Block ${b.height}` });
    for (const id of located.keys()) if (id.startsWith(bare) && out.length < 10) out.push({ kind: 'payment', key: id, label: 'Payment' });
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
const problem = (code, message) => Object.assign(new Error(message), { code });
const waiters = [];
const routes = {
  'GET status': () => ({
    network: network.name, genesis: network.genesis, height: tip().height, tip: tip().id, difficulty: String(workOf(nextTarget())),
    peers: 0, synced: true, miningPaused: false, waiting: mempool.size, minFee: String(Q.minFee(1)), feePerKB: String(Q.FEE_PER_KB),
    features: { send: true, faucet: true, mining: true, signedPayments: true, keysOnce: true },
  }),
  'GET network': () => ({
    name: 'Quanta devnet', id: network.name, genesis: network.genesis, prefix: '0x', blockTime: `About ${BLOCK_SECONDS} seconds`,
    mining: 'Proof of work, scrypt (N=4096, r=8, p=1)', reward: `${Q.formatCoins(REWARD)} QNTA a block`,
    fees: `At least ${Q.formatCoins(Q.FEE_PER_KB)} QNTA for each 1,000 bytes, all to the miner`,
    signatures: 'ML-DSA-65 and SLH-DSA-SHA2-128s', unit: '0.00000001 QNTA', blockSize: '1 MB', faucet: faucet.address,
  }),
  'GET stats': () => stats(),
  'GET charts': (key = 'day') => { if (!['day', 'week'].includes(key)) throw problem(404, 'Choose day or week.'); return charts(key); },
  'GET blocks': (key, q) => {
    if (key === undefined) {
      const before = Math.min(Number(q.get('before')) || blocks.length, blocks.length), limit = Math.min(Number(q.get('limit')) || 20, 100);
      return blocks.slice(Math.max(1, before - limit), before).reverse().map(blockView);
    }
    const b = /^\d+$/.test(key) ? blocks[Number(key)] : blocks.find((x) => x.id === key);
    if (!b || !b.height) throw problem(404, 'There is no block like this.');
    return { ...blockView(b), payments: b.payments.map((x) => paymentView(x)) };
  },
  'GET payments': (id, q) => {
    if (id === undefined) {
      const limit = Math.min(Number(q.get('limit')) || 20, 100), list = [];
      for (let i = blocks.length - 1; i > 0 && list.length < limit; i--) for (const x of [...blocks[i].payments].reverse()) if (list.length < limit) list.push(paymentView(x));
      return { total: located.size, waiting: [...mempool.values()].reverse().map(paymentView), payments: list };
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
      const list = [...accounts.entries()].filter(([, a]) => a.balance > 0n).sort((a, b) => (b[1].balance > a[1].balance ? 1 : -1));
      return { total: list.length, accounts: list.slice(0, Math.min(Number(q.get('limit')) || 50, 100)).map(([address, a]) => ({ address, balance: String(a.balance), payments: a.payments.length, mined: a.mined.length })) };
    }
    const p = Q.addressProblem(address); if (p) throw problem(400, p);
    const a = account(address.toLowerCase()), waiting = [...mempool.values()].filter((m) => m.p.from === address || m.p.to === address);
    const outgoing = waiting.filter((m) => m.p.from === address);
    return {
      address, balance: String(a.balance), spendable: String(a.balance - outgoing.reduce((s, m) => s + m.p.amount + m.p.fee, 0n)),
      nonce: String(a.nonce), nextNonce: String(a.nonce + BigInt(outgoing.length)), keysStored: Boolean(a.keys),
      payments: [...waiting.reverse().map(paymentView), ...a.payments.slice(-50).reverse().map((id) => paymentView(findPayment(id)))],
      count: a.payments.length, mined: { count: a.mined.length, blocks: a.mined.slice(-20).reverse().map((h) => blockView(blocks[h])) },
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
};

const readBody = (req) => new Promise((ok, no) => {
  let size = 0; const parts = [];
  req.on('data', (c) => { size += c.length; if (size > 64 * 1024) { no(problem(413, 'Too big.')); req.destroy(); } else parts.push(c); });
  req.on('end', () => ok(Buffer.concat(parts).toString('utf8')));
});
const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(body, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
};

// ---- static files
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon' };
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
}).listen(PORT, HOST, () => { log(`Quanta devnet ${network.name} at http://localhost:${PORT}`); log(`admin panel: http://localhost:${PORT}/admin/ (password from ${ADMIN.from})`); });

// ---- saving and loading
function persist() {
  clearTimeout(persist.t);
  persist.t = setTimeout(async () => {
    await mkdir(DATA, { recursive: true });
    await writeFile(join(DATA, 'chain.json'), JSON.stringify({ network: network.name, genesis: network.genesis, faucet: faucet.seed,
      blocks: blocks.slice(1).map((b) => ({ header: Q.toHex(b.header), payments: b.payments.map((x) => Q.toHex(x.bytes)) })) }));
  }, 500);
}
function load() {
  const file = join(DATA, 'chain.json');
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  const ok = saved && saved.genesis === network.genesis;
  const seed = ok ? Q.fromHex(saved.faucet) : crypto.getRandomValues(new Uint8Array(32));
  log('making the faucet’s keys…');
  faucet = { seed: Q.toHex(seed), keys: Q.keysFromEntropy(seed) }; faucet.address = faucet.keys.address;
  blocks.push(genesisEntry());
  account(faucet.address).balance = PREMINE; // the devnet's only allocation: the faucet's reserve
  if (ok) {
    for (const b of saved.blocks) {
      const items = b.payments.map((hex) => { const bytes = Q.fromHex(hex), p = Q.decodePayment(bytes); return { bytes, p, id: Q.paymentId(network, p.signed) }; });
      apply(makeBlock(Q.fromHex(b.header), items), { save: false });
    }
    log(`loaded ${saved.blocks.length} blocks`);
  }
  persist();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function log(s) { console.log(`${new Date().toISOString().slice(11, 19)}  ${s}`); }

load();
houseMiner();
