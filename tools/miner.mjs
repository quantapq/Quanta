#!/usr/bin/env node
// Quanta terminal miner: asks a node for work, runs scrypt on every thread you give it, sends back each block it finds.
//   npm run miner -- --address 0x…                      mine on the public testnet (https://quantapq.xyz)
//   npm run miner -- --address 0x… --node http://localhost:4310 --threads 4
// The address is a Quanta address (0x and 64 characters), from the wallet. Testnet coins have no value.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { scryptSync } from 'node:crypto';
import { availableParallelism } from 'node:os';

if (!isMainThread) {
  // a worker: tries nonces from its own start, reports every hash it ran and any that meets the target
  const { header, target, start } = workerData;
  const h = Buffer.from(header, 'hex'), goal = BigInt('0x' + target);
  let nonce = BigInt(start), n = 0;
  for (;;) {
    h.writeBigUInt64BE(nonce, 109);
    const hash = scryptSync(h, h, 32, { N: 4096, r: 8, p: 1 });
    n++;
    if (BigInt('0x' + hash.toString('hex')) <= goal) parentPort.postMessage({ found: h.toString('hex') });
    if (n % 25 === 0) parentPort.postMessage({ tries: 25 });
    nonce++;
  }
}

const args = Object.fromEntries(process.argv.slice(2).join(' ').split(/\s*--/).filter(Boolean).map((s) => { const [k, ...v] = s.split(/\s+/); return [k, v.join(' ') || true]; }));
if (args.help || !args.address) {
  console.log('Quanta terminal miner\n\n  --address 0x…   your Quanta address (required)\n  --node URL      a Quanta node (default https://quantapq.xyz)\n  --threads N     threads to use (default: all but one)');
  process.exit(args.help ? 0 : 1);
}
const NODE = String(args.node || 'https://quantapq.xyz').replace(/\/+$/, '');
const ADDRESS = String(args.address).toLowerCase();
const THREADS = Math.max(1, Number(args.threads) || Math.max(1, availableParallelism() - 1));
if (!/^0x[0-9a-f]{64}$/.test(ADDRESS)) { console.error('That is not a Quanta address: 0x and 64 characters from 0–9 and a–f.'); process.exit(1); }

const api = async (path, body) => {
  const r = await fetch(NODE + '/api/' + path, { method: body ? 'POST' : 'GET', headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
};
const time = () => new Date().toISOString().slice(11, 19);
const say = (s) => console.log(`${time()}  ${s}`);

let workers = [], current = null, tries = 0, found = 0, since = Date.now();
function stop() { workers.forEach((w) => w.terminate()); workers = []; }
function start(work) {
  stop(); current = work;
  for (let i = 0; i < THREADS; i++) {
    const w = new Worker(new URL(import.meta.url), { workerData: { header: work.header, target: work.target, start: String(BigInt(i) * (1n << 56n) + BigInt(Math.floor(Math.random() * 2 ** 40))) } });
    w.on('message', async (m) => {
      if (m.tries) tries += m.tries;
      if (m.found && current === work) {
        current = null;
        try { const r = await api('work', { header: m.found }); found++; say(`block ${r.height} found and accepted · ${found} so far`); }
        catch (e) { say(`block not taken: ${e.message}`); }
        refresh(true);
      }
    });
    w.on('error', (e) => say('worker: ' + e.message));
    workers.push(w);
  }
}
async function refresh(force = false) {
  try {
    const work = await api(`work?miner=${ADDRESS}`);
    if (force || !current || work.height !== current.height) { start(work); if (!force) say(`working on block ${work.height}`); }
  } catch (e) { say(`node: ${e.message}`); }
}

const status = await api('status').catch((e) => { console.error(`Can't reach ${NODE}: ${e.message}`); process.exit(1); });
say(`${status.network} · tip ${status.height} · ${status.peers} peers · node ${NODE}`);
say(`mining to ${ADDRESS.slice(0, 12)}…${ADDRESS.slice(-6)} on ${THREADS} thread${THREADS > 1 ? 's' : ''}`);
await refresh();
setInterval(refresh, 4000); // a new block elsewhere, or new payments: fresh work
setInterval(() => { const s = (Date.now() - since) / 1000; say(`${(tries / s).toFixed(1)} H/s · ${found} blocks found`); tries = 0; since = Date.now(); }, 30000);
process.on('SIGINT', () => { stop(); say(`stopped · ${found} blocks found`); process.exit(0); });
