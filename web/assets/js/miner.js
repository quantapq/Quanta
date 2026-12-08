// The browser miner: GET /api/work for a header and target, mine it in web workers, POST /api/work with a header that meets it.
import { boot, api, onChain, $, esc, n, short, hashrate, ago, BRAND } from './site.js';
import { mountAll } from './ribbon.js';

boot({ app: 'Miner' });
mountAll();

const KEY = 'quanta.miner', CORES = Math.max(1, Math.min(32, navigator.hardwareConcurrency || 2));
const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } })();
const addr = $('#addr'), err = $('#err'), go = $('#go');
let threads = Math.min(CORES, Math.max(1, saved.threads || Math.max(1, Math.floor(CORES / 2))));
addr.value = new URLSearchParams(location.search).get('address') || saved.address || '';
$('#keep').checked = saved.keep !== false;
$('#cores').textContent = `This device has ${CORES} thread${CORES > 1 ? 's' : ''}. Leave one free to keep it responsive.`;
const keep = () => localStorage.setItem(KEY, JSON.stringify({ address: addr.value.trim(), threads, keep: $('#keep').checked }));
const showThreads = () => { $('#threads').textContent = threads; $('#less').disabled = threads <= 1; $('#more').disabled = threads >= CORES; };
$('#less').onclick = () => { threads = Math.max(1, threads - 1); showThreads(); keep(); if (on) restart(); };
$('#more').onclick = () => { threads = Math.min(CORES, threads + 1); showThreads(); keep(); if (on) restart(); };
$('#keep').onchange = keep;
showThreads();

function problem(a) {
  if (!a) return 'Paste your Quanta address to begin. The wallet makes one.';
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return 'That looks like a Robinhood Chain address, such as the $QNTA contract. A Quanta address is longer: 0x and 64 characters.';
  if (!/^0x[0-9a-fA-F]{64}$/.test(a)) return 'A Quanta address is 0x and 64 characters from 0–9 and a–f.';
  return '';
}

// ---- state
let on = false, workers = [], work = null, started = 0, counted = 0, total = 0, found = [], history = Array(60).fill(0), speed = 0, diff = 0, netPower = 0;
const log = (html, cls = '') => { const el = $('#log'); el.insertAdjacentHTML('afterbegin', `<div class="${cls}"><b>${new Date().toLocaleTimeString('en-GB')}</b> ${html}</div>`); while (el.children.length > 60) el.lastChild.remove(); };

async function fetchWork() {
  const w = await api(`/work?miner=${addr.value.trim().toLowerCase()}`);
  const fresh = !work || w.height !== work.height || w.header.slice(10, 74) !== work.header.slice(10, 74);
  work = w;
  $('#height').textContent = `Block ${n(w.height)}`;
  const start = BigInt(Math.floor(Math.random() * 2 ** 48));
  workers.forEach((wk, i) => wk.postMessage({ header: w.header, target: w.target, start: String(start + BigInt(i)), step: String(workers.length) }));
  if (fresh) log(`New work: block ${n(w.height)}`);
}
async function onFound(header) {
  workers.forEach((w) => w.postMessage({ stop: true }));
  try {
    const r = await api('/work', { method: 'POST', body: { header } });
    found.unshift({ height: r.height, id: r.id, time: Date.now() / 1000 });
    log(`Found block <b>${n(r.height)}</b>: 10 ${BRAND.ticker} to you`, 'ok');
    drawFound();
  } catch (e) { log(esc(e.message)); }
  fetchWork().catch((e) => log(esc(e.message)));
}
function startWorkers() {
  workers = Array.from({ length: threads }, () => {
    const w = new Worker('/assets/js/mine-worker.js', { type: 'module' });
    w.onmessage = ({ data }) => { if (data.tries) { counted += data.tries; total += data.tries; } if (data.found) onFound(data.found); };
    w.onerror = () => { err.textContent = 'Mining doesn’t work in this browser. Try a recent Chrome, Edge, Firefox or Safari.'; stop(); };
    return w;
  });
}
async function start() {
  const a = addr.value.trim().toLowerCase(), p = problem(a);
  if (p) { err.textContent = p; addr.setAttribute('aria-invalid', 'true'); return; }
  addr.value = a; err.textContent = ''; addr.removeAttribute('aria-invalid'); keep();
  on = true; started = Date.now(); total = 0; history.fill(0); work = null;
  go.textContent = 'Stop mining'; addr.disabled = true;
  $('#dot').className = 'dot live'; $('#state').textContent = 'Mining';
  startWorkers();
  try { await fetchWork(); log(`Started with ${threads} thread${threads > 1 ? 's' : ''}`); }
  catch (e) { err.textContent = e.message || 'The node isn’t answering.'; stop(); }
}
function stop() {
  on = false; workers.forEach((w) => w.terminate()); workers = [];
  go.textContent = 'Start mining'; addr.disabled = false;
  $('#dot').className = 'dot'; $('#state').textContent = 'Not mining'; speed = 0; draw();
  log('Stopped');
}
function restart() { workers.forEach((w) => w.terminate()); startWorkers(); if (work) fetchWork().catch(() => {}); log(`Now ${threads} thread${threads > 1 ? 's' : ''}`); }
$('#form').addEventListener('submit', (e) => { e.preventDefault(); on ? stop() : start(); });
addEventListener('visibilitychange', () => { if (document.hidden && on && !$('#keep').checked) stop(); });

// fresh work when the chain moves (someone else found the block) and every 20 s for new payments and time
onChain(async () => {
  const s = await api('/status'); diff = Number(s.difficulty);
  const st = await api('/stats'); netPower = st.power;
  $('#diff').textContent = `${n(diff)} tries a block, on average`;
  if (on && work && s.height + 1 !== work.height) await fetchWork();
});
setInterval(() => on && fetchWork().catch(() => {}), 20000);

// ---- numbers
function draw() {
  $('#speed').innerHTML = `${hashrate(speed).replace(/ (\S+)$/, '<small>$1</small>')}`;
  $('#tries').textContent = n(total);
  $('#blocks').textContent = n(found.length);
  $('#eta').textContent = speed > 0 && diff ? span(diff / speed) : '–';
  $('#share').textContent = speed > 0 && netPower ? `${Math.min(100, (speed / Math.max(netPower, speed)) * 100).toFixed(1)}% of the network` : '–';
  const s = Math.floor((on ? Date.now() - started : 0) / 1000);
  $('#clock').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const max = Math.max(1, ...history), pts = history.map((v, i) => `${i},${100 - (v / max) * 92}`);
  $('#line').setAttribute('d', `M${pts.join(' L')}`); $('#area').setAttribute('d', `M0,100 L${pts.join(' L')} L59,100 Z`);
}
const span = (s) => (s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} days`);
function drawFound() {
  $('#found').innerHTML = found.length ? found.map((f) => `<a class="found" href="/explorer/#/block/${f.height}"><span>Block ${n(f.height)}</span><span class="mono muted">${short(f.id, 8, 6)}</span><span class="muted">${ago(f.time)}</span></a>`).join('') : '';
}
let lastTick = performance.now();
setInterval(() => {
  const now = performance.now(), rate = (counted / (now - lastTick)) * 1000; counted = 0; lastTick = now;
  speed = on ? (speed ? speed * 0.6 + rate * 0.4 : rate) : 0;
  history.push(speed); history.shift();
  draw();
}, 1000);
draw();
