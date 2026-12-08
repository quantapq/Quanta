// Break it: take a real payment, check both signatures here, flip bits, check again.
import { boot, api, $, esc, n, short, coins, BRAND } from './site.js';

boot({ app: 'Break it' });

const SIG = { lattice: 3309, hash: 7856 }, SIGNED = { 1: 2045, 2: 93 };
const worker = new Worker('/assets/js/proof-worker.js', { type: 'module' });
const jobs = new Map(); let nextJob = 0;
worker.onmessage = ({ data }) => { jobs.get(data.id)?.(data); jobs.delete(data.id); };
const check = (payment, network, keys) => new Promise((r) => { jobs.set(++nextJob, r); worker.postMessage({ id: nextJob, payment, network, keys }); });

let original, bytes, network, keys, meta, seen = new Set(), flipped = new Map(); // byte index -> original value
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));

// ---- the grids (wider rows on big screens, so the two grids come out about the same height)
const WIDE = matchMedia('(min-width: 1000px)').matches;
const grids = [
  { canvas: $('#g1'), cols: WIDE ? 64 : 48, key: 'lattice', start: () => SIGNED[bytes[0]], size: SIG.lattice, list: $('#f1') },
  { canvas: $('#g2'), cols: WIDE ? 128 : 80, key: 'hash', start: () => SIGNED[bytes[0]] + SIG.lattice, size: SIG.hash, list: $('#f2') },
];
const CELL = 7, GAP = 1;
function drawGrid(g) {
  const rows = Math.ceil(g.size / g.cols), c = g.canvas;
  c.width = g.cols * (CELL + GAP); c.height = rows * (CELL + GAP);
  const ctx = c.getContext('2d'), s = g.start();
  for (let i = 0; i < g.size; i++) {
    const at = s + i, v = bytes[at], x = (i % g.cols) * (CELL + GAP), y = Math.floor(i / g.cols) * (CELL + GAP);
    ctx.fillStyle = flipped.has(at) ? '#e60000' : `rgb(${(t => [t, t, t + 8])(178 + Math.round((v / 255) * 62)).join(',')})`;
    ctx.fillRect(x, y, CELL, CELL);
  }
  const mine = [...flipped.keys()].filter((at) => at >= s && at < s + g.size);
  g.list.textContent = mine.length ? mine.map((at) => `byte ${n(at - s)}: ${flipped.get(at).toString(16).padStart(2, '0')} → ${bytes[at].toString(16).padStart(2, '0')}`).join(' · ') : 'Untouched';
}
const drawAll = () => grids.forEach(drawGrid);
grids.forEach((g) => g.canvas.addEventListener('click', (e) => {
  if (!bytes) return;
  const r = g.canvas.getBoundingClientRect(), sx = g.canvas.width / r.width;
  const col = Math.floor(((e.clientX - r.left) * sx) / (CELL + GAP)), row = Math.floor(((e.clientY - r.top) * sx) / (CELL + GAP)), i = row * g.cols + col;
  if (col >= g.cols || i >= g.size) return;
  flip(g.start() + i, 1 << Math.floor(Math.random() * 8));
}));

function flip(at, mask) {
  if (!flipped.has(at)) flipped.set(at, original[at]);
  bytes[at] ^= mask;
  if (bytes[at] === flipped.get(at)) flipped.delete(at);
  drawAll(); run();
}
$('#flip').onclick = () => {
  // prefer the signature that's still untouched, so pressing twice shows both failing
  const touched = grids.map((g) => [...flipped.keys()].some((at) => at >= g.start() && at < g.start() + g.size));
  const g = grids[touched[0] && !touched[1] ? 1 : !touched[0] && touched[1] ? 0 : Math.random() < 0.5 ? 0 : 1];
  flip(g.start() + Math.floor(Math.random() * g.size), 1 << Math.floor(Math.random() * 8));
};
$('#undo').onclick = () => { bytes = original.slice(); flipped.clear(); drawAll(); run(); };
$('#other').onclick = () => take();

// ---- checking
let runs = 0;
async function run() {
  const me = ++runs;
  $('#v1').innerHTML = $('#v2').innerHTML = '<span class="muted">…</span>';
  $('#say').textContent = 'Checking both signatures…';
  const r = await check(hex(bytes), network, keys);
  if (me !== runs) return;
  if (r.error) { $('#say').textContent = r.error; return; }
  $('#v1').innerHTML = r.lattice ? '<span class="ok">Valid</span>' : '<span class="bad">Fails</span>';
  $('#v2').innerHTML = r.hash ? '<span class="ok">Valid</span>' : '<span class="bad">Fails</span>';
  const good = Number(r.lattice) + Number(r.hash);
  $('#say').textContent = good === 2 ? '2 of 2: every node accepts it.' : `${good} of 2: every node refuses it.`;
  $('#meta').innerHTML = `${meta} · checked in ${r.ms} ms`;
  $('#undo').disabled = !flipped.size;
}

// ---- taking a payment
async function take() {
  $('#flip').disabled = true; $('#undo').disabled = true; $('#say').textContent = 'Taking a payment from the chain…'; $('#meta').textContent = '';
  try {
    const wanted = location.hash.slice(1);
    let id = /^[0-9a-f]{64}$/.test(wanted) && !seen.size ? wanted : null;
    if (!id) {
      const list = await api('/payments?limit=50'), all = [...list.payments, ...list.waiting];
      if (!all.length) { $('#say').textContent = 'No payments on the chain yet. Ask the faucet for coins, then come back.'; return; }
      const fresh = all.filter((p) => !seen.has(p.id)); if (!fresh.length) seen.clear();
      const pick = (fresh.length ? fresh : all); id = pick[Math.floor(Math.random() * Math.min(pick.length, 10))].id;
    }
    seen.add(id);
    const [s, p] = await Promise.all([api(`/signed/${id}`), api(`/payments/${id}`)]);
    original = fromHex(s.payment); bytes = original.slice(); network = s.network; keys = s.keys; flipped.clear();
    meta = `<a href="/explorer/#/payment/${id}" class="mono">${short(id, 8, 6)}</a> · ${coins(p.amount)} ${BRAND.ticker} · ${n(original.length)} bytes`;
    drawAll(); $('#flip').disabled = false;
    await run();
  } catch (e) { $('#say').textContent = e.code ? e.message : 'The node isn’t answering. Try again in a minute.'; }
}
take();
