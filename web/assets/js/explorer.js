// The explorer: overview, blocks, payments, one block, one payment, one address. Routes live in the hash (#/block/12).
import { boot, api, onChain, $, $$, esc, n, ago, date, short, coins, amount, hashrate, BRAND, watchReveals } from './site.js';

boot({ app: 'Explorer' });
const view = $('#view');
let route = { name: 'overview', live: true }, rendering = 0;

// ---- pieces
const blockLink = (h) => `<a href="#/block/${h}" class="num">${n(h)}</a>`;
const addrLink = (a, full = false) => `<a href="#/address/${a}" class="mono">${full ? a : short(a, 8, 6)}</a>`;
const payLink = (id, full = false) => `<a href="#/payment/${id}" class="mono">${full ? id : short(id, 8, 6)}</a>`;
const status = (p) => (p.status === 'waiting' ? '<span class="pill wait">Waiting</span>' : p.confirmations >= 7 ? '<span class="pill ok">Final</span>' : `<span class="pill">${p.confirmations} of 7</span>`);
const head = (label, title, sub = '') => `<span class="label left">${label}</span><h1 class="d-m break" style="margin-bottom:${sub ? 16 : 48}px">${title}</h1>${sub ? `<p class="body" style="margin-bottom:48px">${sub}</p>` : ''}`;
const blocksTable = (list) => list.length ? `<div class="scroll-x"><table class="table"><thead><tr><th>Block</th><th>Age</th><th>Miner</th><th class="r">Payments</th><th class="r">Size</th></tr></thead><tbody>
  ${list.map((b) => `<tr class="go" data-href="#/block/${b.height}"><td>${blockLink(b.height)}</td><td class="muted">${ago(b.time)}</td><td>${addrLink(b.miner)}</td><td class="r num">${b.payments}</td><td class="r num muted">${n(b.size)} B</td></tr>`).join('')}
  </tbody></table></div>` : '<div class="empty">No blocks yet.</div>';
const paymentsTable = (list, me) => list.length ? `<div class="scroll-x"><table class="table"><thead><tr><th>Payment</th><th>From</th><th>To</th><th class="r">Amount</th><th>Status</th></tr></thead><tbody>
  ${list.map((p) => `<tr class="go" data-href="#/payment/${p.id}"><td>${payLink(p.id)}</td><td>${p.from === me ? '<span class="muted">This address</span>' : addrLink(p.from)}</td><td>${p.to === me ? '<span class="muted">This address</span>' : addrLink(p.to)}</td>
    <td class="r num">${me && p.from === me ? '−' : ''}${amount(p.amount, 4)}</td><td>${status(p)}</td></tr>`).join('')}
  </tbody></table></div>` : '<div class="empty">No payments yet.</div>';
const skeleton = () => `<span class="label left"><span class="skel">Loading</span></span><h1 class="d-m"><span class="skel">Loading the chain</span></h1>`;
const notFound = (what) => `${head('Not found', 'Nothing like this on the chain')}<p class="body">${esc(what)} isn’t a block number, block id, payment id or address the node knows. Payments only appear once the node has them.</p><p style="margin-top:32px"><a class="link" href="#/">Back to the overview</a></p>`;

// ---- pages
const pages = {
  async overview() {
    const [s, blocks, pays, chart, net] = await Promise.all([api('/stats'), api('/blocks?limit=8'), api('/payments?limit=8'), api('/charts/day'), api('/network')]);
    const max = Math.max(1, ...chart.buckets.map((b) => b.payments));
    return `${head(net.name, `Block ${n(s.height)}`, `Newest block ${ago(s.time)}. ${s.waiting} payment${s.waiting === 1 ? '' : 's'} waiting for a block.`)}
      <div class="cols-4">
        <div class="stat item"><div class="v num">${hashrate(s.power)}</div><div class="k">Network hashrate</div></div>
        <div class="stat item"><div class="v num">${Math.round(s.blockTime)} s</div><div class="k">Between blocks, lately</div></div>
        <div class="stat item"><div class="v num">${n(s.payments)}</div><div class="k">Payments on the chain</div></div>
        <div class="stat item"><div class="v num">${coins(s.mined, 0)}</div><div class="k">${BRAND.ticker} mined so far</div></div>
      </div>
      <div class="spacer-m"></div>
      <div class="list-head"><h2 class="h-l">Payments, last 24 hours</h2><span class="muted small">${n(s.day.payments)} payments · ${n(s.day.blocks)} blocks · ${n(s.day.miners)} miners</span></div>
      <div class="bars" aria-label="Payments each hour">${chart.buckets.map((b) => `<span class="${b.payments ? '' : 'zero'}" style="height:${(b.payments / max) * 100}%" title="${new Date(b.time * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}: ${b.payments} payments, ${b.blocks} blocks"></span>`).join('')}</div>
      <div class="axis"><span>24 hours ago</span><span>Now</span></div>
      <div class="spacer-m"></div>
      <div class="two">
        <div><div class="list-head"><h2 class="h-l">Newest blocks</h2><a class="more" href="#/blocks">All blocks →</a></div>${blocksTable(blocks)}</div>
        <div><div class="list-head"><h2 class="h-l">Newest payments</h2><a class="more" href="#/payments">All payments →</a></div>${paymentsTable([...pays.waiting, ...pays.payments].slice(0, 8))}</div>
      </div>
      <div class="spacer-m"></div>
      <div class="list-head"><h2 class="h-l">Top miners</h2></div>
      ${s.miners.length ? `<div class="scroll-x"><table class="table"><thead><tr><th>Miner</th><th class="r">Blocks</th><th class="r">Share</th><th class="r">Earned</th><th>Last block</th></tr></thead><tbody>
        ${s.miners.map((m) => `<tr class="go" data-href="#/address/${m.address}"><td>${addrLink(m.address)}${m.address === net.faucet ? ' <span class="tag">Faucet</span>' : ''}</td><td class="r num">${n(m.blocks)}</td><td class="r num">${((m.blocks / s.height) * 100).toFixed(1)}%</td><td class="r num">${amount(m.earned, 2)}</td><td class="muted">${ago(m.last)}</td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">No miners yet.</div>'}`;
  },
  async blocks() {
    const before = Number(route.arg) || undefined, list = await api(`/blocks?limit=25${before ? `&before=${before}` : ''}`);
    const older = list.length ? list.at(-1).height : 0;
    return `${head('Blocks', 'Every block', 'Newest first. Each one carries the fingerprint of the one before it.')}${blocksTable(list)}
      <div class="row" style="margin-top:32px;justify-content:space-between">${before ? '<a class="link" href="#/blocks">Newest</a>' : '<span></span>'}${older > 1 ? `<a class="link" href="#/blocks/${older}">Older <span class="arr">→</span></a>` : ''}</div>`;
  },
  async payments() {
    const p = await api('/payments?limit=50');
    return `${head('Payments', 'Every payment', `${n(p.total)} on the chain, ${p.waiting.length} waiting. Every one carries two post-quantum signatures.`)}
      ${p.waiting.length ? `<h2 class="h-m" style="margin-bottom:16px">Waiting for a block</h2>${paymentsTable(p.waiting)}<div class="spacer-s"></div><h2 class="h-m" style="margin-bottom:16px">In blocks</h2>` : ''}${paymentsTable(p.payments)}`;
  },
  async block() {
    const b = await api(`/blocks/${encodeURIComponent(route.arg)}`).catch((e) => { if (e.code === 404) return null; throw e; });
    if (!b) return notFound(route.arg);
    return `<div class="crumbs"><a href="#/">Overview</a>/<a href="#/blocks">Blocks</a>/<span>${n(b.height)}</span></div>
      ${head(`${b.confirmations} confirmation${b.confirmations === 1 ? '' : 's'}`, `Block ${n(b.height)}`)}
      <div class="row" style="margin:-24px 0 40px;gap:24px"><a class="link" href="#/block/${b.height - 1}">← Previous</a>${b.confirmations > 1 ? `<a class="link" href="#/block/${b.height + 1}">Next →</a>` : ''}</div>
      <dl class="kv">
        <dt>Id</dt><dd class="mono break">${b.id}</dd>
        <dt>Previous block</dt><dd class="mono break">${b.height > 1 ? `<a href="#/block/${b.height - 1}">${b.prev}</a>` : b.prev + ' <span class="tag">Genesis</span>'}</dd>
        <dt>Time</dt><dd>${date(b.time)} <span class="muted">· ${ago(b.time)}</span></dd>
        <dt>Mined by</dt><dd>${addrLink(b.miner, true)}</dd>
        <dt>Reward and fees</dt><dd>${amount(b.reward)} + ${amount(b.fees)}</dd>
        <dt>Difficulty</dt><dd class="num">${n(b.difficulty)} tries on average</dd>
        <dt>Nonce</dt><dd class="num">${b.nonce}</dd>
        <dt>Size</dt><dd class="num">${n(b.size)} bytes</dd>
      </dl>
      <div class="spacer-s"></div><h2 class="h-l" style="margin-bottom:20px">${b.payments.length} payment${b.payments.length === 1 ? '' : 's'}</h2>${paymentsTable(b.payments)}`;
  },
  async payment() {
    const p = await api(`/payments/${encodeURIComponent(route.arg)}`).catch((e) => { if (e.code === 404) return null; throw e; });
    if (!p) return notFound(route.arg);
    return `<div class="crumbs"><a href="#/">Overview</a>/<a href="#/payments">Payments</a>/<span class="mono">${short(p.id, 8, 6)}</span></div>
      ${head(p.status === 'waiting' ? 'Waiting for a block' : p.confirmations >= 7 ? 'Final' : `${p.confirmations} of 7 confirmations`, `${coins(p.amount)} ${BRAND.ticker}`)}
      <dl class="kv">
        <dt>Id</dt><dd class="mono break">${p.id}</dd>
        <dt>Status</dt><dd>${status(p)}</dd>
        <dt>Block</dt><dd>${p.block ? blockLink(p.block) + ` <span class="muted">· ${date(p.time)}</span>` : '<span class="muted">Not yet in a block</span>'}</dd>
        <dt>From</dt><dd>${addrLink(p.from, true)}</dd>
        <dt>To</dt><dd>${addrLink(p.to, true)}</dd>
        <dt>Amount</dt><dd>${amount(p.amount)}</dd>
        <dt>Fee</dt><dd>${amount(p.fee)} <span class="muted">· to the miner</span></dd>
        <dt>Counter</dt><dd class="num">${p.counter}</dd>
        <dt>Form</dt><dd>${p.version === 1 ? 'Carries both public keys (the account’s first payment)' : 'Short form: the keys are already on the chain'} <span class="muted">· ${n(p.size)} bytes</span></dd>
        <dt>Signatures</dt><dd>ML-DSA-65 (3,309 bytes) and SLH-DSA-SHA2-128s (7,856 bytes). <a class="link" href="/proof/#${p.id}" style="padding:0">Check them yourself →</a></dd>
      </dl>`;
  },
  async address() {
    const a = await api(`/accounts/${encodeURIComponent(route.arg)}`).catch((e) => { if (e.code === 400 || e.code === 404) return null; throw e; });
    if (!a) return notFound(route.arg);
    return `<div class="crumbs"><a href="#/">Overview</a>/<span>Address</span></div>
      <span class="label left">Address</span>
      <h1 class="h-l mono break" style="margin-bottom:12px"><span data-copy="${a.address}" data-what="Address copied" class="copy">${a.address}</span></h1>
      <p class="muted small" style="margin-bottom:48px">${a.keysStored ? 'Its keys are on the chain, so its payments use the short form.' : 'Its keys stay off the chain until its first payment.'}</p>
      <div class="cols-4">
        <div class="stat item"><div class="v num">${coins(a.balance, 4)}</div><div class="k">${BRAND.ticker} balance</div></div>
        <div class="stat item"><div class="v num">${n(a.count)}</div><div class="k">Payments</div></div>
        <div class="stat item"><div class="v num">${n(a.mined.count)}</div><div class="k">Blocks mined</div></div>
        <div class="stat item"><div class="v num">${a.nonce}</div><div class="k">Payments sent (counter)</div></div>
      </div>
      <div class="spacer-m"></div><h2 class="h-l" style="margin-bottom:20px">Payments</h2>${paymentsTable(a.payments, a.address)}
      ${a.mined.count ? `<div class="spacer-m"></div><h2 class="h-l" style="margin-bottom:20px">Blocks mined</h2>${blocksTable(a.mined.blocks)}` : ''}`;
  },
};

// ---- routing
function parse() {
  const [, name = '', arg = ''] = location.hash.split('/');
  const map = { '': 'overview', blocks: 'blocks', payments: 'payments', block: 'block', payment: 'payment', tx: 'payment', address: 'address' };
  return { name: map[name] ?? 'overview', arg: decodeURIComponent(arg), live: ['overview', 'blocks', 'payments', 'address', 'payment'].includes(map[name] ?? 'overview') };
}
async function render(first = false) {
  const me = ++rendering;
  if (first) view.innerHTML = skeleton();
  try {
    const html = await pages[route.name]();
    if (me !== rendering) return;
    // someone reading a table or typing shouldn't have the page jump: keep the scroll
    view.innerHTML = html;
  } catch (e) {
    if (me !== rendering) return;
    view.innerHTML = `${head('Offline', 'The node isn’t answering')}<p class="body">${esc(e.message)} The page tries again when the chain moves.</p>`;
  }
  document.title = `${route.name === 'overview' ? 'Explorer' : route.name[0].toUpperCase() + route.name.slice(1)} — ${BRAND.name}`;
}
addEventListener('hashchange', () => { route = parse(); scrollTo({ top: 0 }); render(true); });
view.addEventListener('click', (e) => { const tr = e.target.closest('tr[data-href]'); if (tr && !e.target.closest('a')) location.hash = tr.dataset.href; });
route = parse();
render(true);
onChain(() => (route.live ? render() : null));

// ---- search: suggestions while typing, Enter goes straight to the page
const q = $('#q'), box = $('#suggest');
let st, pick = -1;
const go = async (text) => {
  text = text.trim(); if (!text) return;
  if (/^\d+$/.test(text)) return (location.hash = `#/block/${text}`);
  if (/^0x[0-9a-fA-F]{64}$/.test(text)) {
    const hits = await api(`/search?q=${encodeURIComponent(text)}`).catch(() => []);
    return (location.hash = hits[0]?.kind === 'payment' ? `#/payment/${text.slice(2).toLowerCase()}` : `#/address/${text.toLowerCase()}`);
  }
  if (/^[0-9a-fA-F]{64}$/.test(text)) {
    const hits = await api(`/search?q=${text}`).catch(() => []);
    return (location.hash = hits[0] ? `#/${hits[0].kind === 'address' ? 'address' : hits[0].kind}/${hits[0].key}` : `#/payment/${text.toLowerCase()}`);
  }
  const hits = await api(`/search?q=${encodeURIComponent(text)}`).catch(() => []);
  location.hash = hits[0] ? `#/${hits[0].kind}/${hits[0].key}` : `#/payment/${encodeURIComponent(text)}`;
  box.innerHTML = ''; q.blur();
};
q.addEventListener('input', () => {
  clearTimeout(st); pick = -1;
  const text = q.value.trim(); if (text.length < 1) return (box.innerHTML = '');
  st = setTimeout(async () => {
    const hits = await api(`/search?q=${encodeURIComponent(text)}`).catch(() => []);
    box.innerHTML = hits.map((h) => `<a href="#/${h.kind}/${h.key}"><span>${esc(h.label)}</span><span class="mono muted">${esc(short(h.key, 10, 6))}</span></a>`).join('');
  }, 180);
});
q.addEventListener('keydown', (e) => {
  const items = $$('a', box);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); pick = (pick + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length); items.forEach((a, i) => a.classList.toggle('on', i === pick)); }
  else if (e.key === 'Enter') { e.preventDefault(); if (items[pick]) { items[pick].click(); box.innerHTML = ''; } else go(q.value); }
  else if (e.key === 'Escape') box.innerHTML = '';
});
$('#go').onclick = () => go(q.value);
document.addEventListener('click', (e) => { if (!e.target.closest('.search')) box.innerHTML = ''; else if (e.target.closest('#suggest a')) { box.innerHTML = ''; q.value = ''; } });
addEventListener('keydown', (e) => { if (e.key === '/' && document.activeElement !== q && !e.target.closest('input,textarea')) { e.preventDefault(); q.focus(); } });
