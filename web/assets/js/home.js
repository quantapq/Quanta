import { boot, api, onChain, $, $$, n, ago, short, hashrate, esc, BRAND } from './site.js';
import { mountAll } from './ribbon.js';
import { sha256 } from '@noble/hashes/sha2.js';

boot();
mountAll();

// ---- live numbers and the chain of recent blocks
const put = (k, v) => $$(`[data-live="${k}"]`).forEach((el) => { if (el.textContent !== v) el.textContent = v; });
let lastTime = 0, shown = new Set();
const chainEl = $('[data-chain]');
async function refresh() {
  const [s, blocks] = await Promise.all([api('/stats'), api('/blocks?limit=12')]);
  put('height', n(s.height)); put('heightLine', `Block ${n(s.height)}`); put('power', hashrate(s.power).replace(' H/s', '')); put('dayPayments', n(s.day.payments)); put('accounts', n(s.accounts));
  lastTime = s.time;
  const next = `<a class="blk next" href="/miner/"><span class="small">Being mined</span><span class="h">${n(s.height + 1)}</span><span class="small">${s.waiting} waiting</span></a>`;
  chainEl.innerHTML = next + blocks.map((b) => `<a class="blk${shown.size && !shown.has(b.id) ? ' new' : ''}" href="/explorer/#/block/${b.height}">
      <span class="small muted">Block</span><span class="h num">${n(b.height)}</span>
      <span class="small muted">${b.payments} payment${b.payments === 1 ? '' : 's'}<br>${ago(b.time)}</span></a>`).join('');
  shown = new Set(blocks.map((b) => b.id));
  $('#network .chain-head [data-live="networkName"]').textContent = BRAND.network.toLowerCase();
}
onChain(() => refresh().catch(() => { ['height', 'power', 'dayPayments', 'accounts'].forEach((k) => put(k, '–')); put('ago', 'The node isn’t answering right now.'); }));
setInterval(() => lastTime && put('ago', `Newest block ${ago(lastTime)}.`), 1000);

// ---- anatomy of a payment
const STEPS = [
  { t: 'The payment is written out', size: 2045, bar: [1, 0, 0], c: ['–', '–'], text: 'Eight fields, each a fixed size: version, both public keys, the address it goes to, amount, fee, counter and expiry. 2,045 bytes, and only one way to write them.' },
  { t: 'ML-DSA-65 signs it', size: 5354, bar: [1, 1, 0], c: ['signed', '–'], text: 'The first signature, built on lattice maths. NIST standard FIPS 204. It adds 3,309 bytes.' },
  { t: 'SLH-DSA signs it', size: 13210, bar: [1, 1, 1], c: ['signed', 'signed'], text: 'The second, built from SHA-256 hashes alone. NIST standard FIPS 205. It adds 7,856 bytes, and a break in lattices leaves it standing.' },
  { t: 'Every node checks both', size: 13210, bar: [1, 1, 1], c: ['valid', 'valid'], ok: [1, 1], text: 'Both signatures cover the same message. Each node checks each one on its own, with the keys the payment carries or the ones the chain keeps.' },
  { t: 'One wrong bit is enough', size: 13210, bar: [1, 1, 2], c: ['valid', 'refused'], ok: [1, 0], text: 'Change a single bit of either signature and its check fails. One of two is not enough: every node refuses the payment.' },
  { t: 'Both pass, into a block', size: 13210, bar: [1, 1, 1], c: ['valid', 'valid'], ok: [1, 1], text: 'Only then can a miner put it in a block. Once the account’s keys are on the chain, later payments leave them out: 11,258 bytes.' },
];
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI'];
const stepsEl = $('[data-steps]');
stepsEl.innerHTML = STEPS.map((s, i) => `<li><button type="button" data-i="${i}"><span class="b">${ROMAN[i]}</span><span class="t">${s.t}</span><span class="b">${s.size.toLocaleString('en')}</span></button></li>`).join('');
const P = (k) => $(`[data-p="${k}"]`);
let step = 0, auto;
function show(i) {
  step = i; const s = STEPS[i];
  $$('button', stepsEl).forEach((b) => b.setAttribute('aria-current', String(Number(b.dataset.i) === i)));
  P('size').textContent = s.size.toLocaleString('en');
  [...P('bar').children].forEach((el, k) => { el.classList.toggle('off', !s.bar[k]); el.classList.toggle('bad', s.bar[k] === 2); el.textContent = s.bar[k] === 2 ? 'SLH-DSA · 1 bit flipped' : ['Payment', 'ML-DSA', 'SLH-DSA'][k]; });
  ['c1', 'c2'].forEach((c, k) => { const el = P(c); el.className = 'check' + (s.ok ? (s.ok[k] ? ' yes' : ' no') : ''); $('b', el).textContent = s.c[k]; });
  P('text').textContent = s.text;
}
stepsEl.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { clearInterval(auto); show(Number(b.dataset.i)); } });
show(0);
new IntersectionObserver(([e]) => { clearInterval(auto); if (e.isIntersecting) auto = setInterval(() => show((step + 1) % STEPS.length), 3800); }).observe($('.anatomy'));

// ---- the practice chain: real SHA-256, four zeros of hex... three, so it finds one in a second or two
const ZEROS = '000', hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const enc = new TextEncoder();
const PAYS = ['Ada pays Lin 5', 'Lin pays Sol 2', 'Sol pays Ada 1', 'Kai pays Lin 7', 'Ada pays Kai 3'];
const chain = [];
const hashOf = (b) => hex(sha256(enc.encode(`${b.n}|${b.prev}|${b.data}|${b.nonce}`)));
// the chain keeps its last five blocks; 'base' is the fingerprint of the newest one dropped, which the oldest shown still points at
let base = '0'.repeat(64);
const prevOf = (i) => (i ? chain[i - 1].hash : base);
const practiceEl = $('[data-practice]');
let tries = 0, mining = false;
function draw() {
  practiceEl.innerHTML = chain.map((b, i) => {
    const okWork = b.hash.startsWith(ZEROS), okLink = b.prev === prevOf(i), ok = okWork && okLink;
    return `<div class="pblk${ok ? '' : ' broken'}${b.mining ? ' mining' : ''}" data-i="${i}">
      <div class="row" style="justify-content:space-between"><span class="h-s">Block ${b.n}</span><span class="state">${b.mining ? 'Mining…' : ok ? 'Valid' : !okWork ? 'No proof of work' : 'Broken link'}</span></div>
      <div><div class="k">Payment</div><input value="${esc(b.data)}" aria-label="Payment in block ${b.n}" ${b.mining ? 'disabled' : ''}></div>
      <div><div class="k">Previous fingerprint</div><div class="hash">${b.prev.slice(0, 20)}…</div></div>
      <div><div class="k">Fingerprint · nonce ${b.nonce.toLocaleString('en')}</div><div class="hash"><b>${b.hash.slice(0, ZEROS.length)}</b>${b.hash.slice(ZEROS.length, 40)}…</div></div>
    </div>`;
  }).join('');
  $('[data-tries]').textContent = `${tries.toLocaleString('en')} tries`;
  practiceEl.scrollLeft = practiceEl.scrollWidth;
}
practiceEl.addEventListener('input', (e) => {
  const box = e.target.closest('.pblk'); if (!box) return;
  const b = chain[Number(box.dataset.i)]; b.data = e.target.value; b.hash = hashOf(b);
  const pos = e.target.selectionStart; draw();
  const again = $(`.pblk[data-i="${box.dataset.i}"] input`); again.focus(); again.setSelectionRange(pos, pos);
});
function mine(i) {
  return new Promise((done) => {
    const b = chain[i]; b.prev = prevOf(i); b.nonce = 0; b.mining = true; mining = true;
    const tick = () => {
      for (let k = 0; k < 60; k++) { b.hash = hashOf(b); tries++; if (b.hash.startsWith(ZEROS)) { b.mining = false; mining = false; draw(); return done(); } b.nonce++; }
      draw(); requestAnimationFrame(tick);
    };
    tick();
  });
}
async function addBlock() {
  if (mining) return;
  if (chain.length >= 5) base = chain.shift().hash;
  const nId = (chain.at(-1)?.n ?? 0) + 1;
  chain.push({ n: nId, data: PAYS[(nId - 1) % PAYS.length], prev: '', nonce: 0, hash: '' });
  // a broken block in front must be fixed first: mine everything that isn't valid, oldest first
  for (let i = 0; i < chain.length; i++) if (!(chain[i].hash.startsWith(ZEROS) && chain[i].prev === prevOf(i))) await mine(i);
}
$('[data-mine]').onclick = addBlock;
$('[data-tamper]').onclick = () => {
  if (mining || chain.length < 2) return;
  const b = chain[Math.max(0, chain.length - 3)]; b.data = b.data.replace(/\d+$/, (x) => String(Number(x) * 100)); b.hash = hashOf(b); draw();
};
(async () => { for (let i = 0; i < 3; i++) { chain.push({ n: i + 1, data: PAYS[i], prev: '', nonce: 0, hash: '' }); chain[i].prev = prevOf(i); for (;;) { chain[i].hash = hashOf(chain[i]); if (chain[i].hash.startsWith(ZEROS)) break; chain[i].nonce++; } } draw(); })();
