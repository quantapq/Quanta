// What every page shares: the header, the full-screen menu, the footer, reveals on scroll, the API and formatting.
import { BRAND, API_BASE, MARK, TOKEN } from './config.js';

export { BRAND, MARK };
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---- the API
export async function api(path, { method = 'GET', body, timeout = 20000, token } = {}) {
  const r = await fetch(API_BASE + '/api' + path, {
    method, signal: AbortSignal.timeout(timeout),
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `The node answered ${r.status}.`), { code: r.status });
  return j;
}
// Calls back at once, then every time the chain moves (long poll), with a slow fallback if the node is away.
export function onChain(fn) {
  let stop = false;
  (async () => {
    for (;;) {
      if (stop) return;
      try { await fn(); } catch {}
      try { await api('/wait', { timeout: 30000 }); } catch { await new Promise((r) => setTimeout(r, 8000)); }
      while (document.hidden && !stop) await new Promise((r) => setTimeout(r, 1000));
    }
  })();
  return () => (stop = true);
}

// ---- formatting
const COIN = 100000000n;
export function coins(units, digits = 8) {
  const n = BigInt(units ?? 0), neg = n < 0n, a = neg ? -n : n, part = String(a % COIN).padStart(8, '0').slice(0, digits).replace(/0+$/, '');
  return (neg ? '−' : '') + (a / COIN).toLocaleString('en') + (part ? '.' + part : '');
}
export const amount = (units, digits) => `${coins(units, digits)} <span class="muted">${BRAND.ticker}</span>`;
export const n = (v) => Math.round(Number(v)).toLocaleString('en');
export const short = (s, a = 6, b = 4) => (s && s.length > a + b + 1 ? `${s.slice(0, a)}…${s.slice(-b)}` : s ?? '');
export function ago(t) {
  const s = Math.max(1, Math.round(Date.now() / 1000 - t)), w = (x, u) => `${x} ${u}${x > 1 ? 's' : ''} ago`;
  return s < 60 ? w(s, 'second') : s < 3600 ? w(Math.floor(s / 60), 'minute') : s < 86400 ? w(Math.floor(s / 3600), 'hour') : w(Math.floor(s / 86400), 'day');
}
export const date = (t) => new Date(t * 1000).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export function hashrate(h) {
  const u = ['H/s', 'kH/s', 'MH/s', 'GH/s']; let i = 0; h = Number(h) || 0;
  while (h >= 1000 && i < u.length - 1) { h /= 1000; i++; }
  return `${h < 10 ? h.toFixed(1) : Math.round(h)} ${u[i]}`;
}

// ---- toast
let toastEl, toastT;
export function toast(msg) {
  toastEl ??= document.body.appendChild(Object.assign(document.createElement('div'), { className: 'toast', role: 'status' }));
  toastEl.textContent = msg; toastEl.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => toastEl.classList.remove('show'), 2600);
}
export function copy(text, what = 'Copied') {
  navigator.clipboard?.writeText(text).then(() => toast(`${what} to the clipboard`), () => toast('Your browser wouldn’t copy'));
}
document.addEventListener('click', (e) => { const c = e.target.closest('[data-copy]'); if (c) { e.preventDefault(); copy(c.dataset.copy, c.dataset.what || 'Copied'); } });

// ---- links between the apps
export const LINKS = {
  home: '/', explorer: '/explorer/', wallet: '/wallet/', miner: '/miner/', faucet: '/faucet/', proof: '/proof/',
  testnet: '/#network', how: '/#payment', roadmap: '/#roadmap', faq: '/#faq', token: '/#bridge',
};
const APPS = [
  ['Explorer', LINKS.explorer, 'Look up any block, payment or address'],
  ['Wallet', LINKS.wallet, 'Two keys, made and kept on your device'],
  ['Miner', LINKS.miner, 'Mine in your browser'],
  ['Faucet', LINKS.faucet, 'Free test coins, once a day'],
  ['Break it', LINKS.proof, 'Flip one bit, watch it fail'],
];

// ---- header, menu and footer
function header(app) {
  const h = $('header[data-site]'); if (!h) return;
  h.className = 'site-head';
  h.innerHTML = `
    <a class="brand" href="${LINKS.home}" aria-label="${BRAND.name} home">${MARK}<span>${BRAND.name}${app ? ` <span class="app">${esc(app)}</span>` : ''}</span></a>
    <button class="menu-btn" type="button" aria-expanded="false" aria-controls="menu">Menu</button>
    <div class="head-r">
      <span class="net" title="Node status"><span class="dot" data-net-dot></span><span class="net-word" data-net-word>${BRAND.network}</span></span>
      ${app === 'Wallet' ? '' : `<a class="btn small hide-s" href="${LINKS.wallet}">Open wallet</a>`}
    </div>`;
  const menu = document.body.appendChild(Object.assign(document.createElement('nav'), { id: 'menu', className: 'menu', ariaLabel: 'Menu' }));
  menu.setAttribute('aria-hidden', 'true');
  menu.innerHTML = `
    <div class="bar"><a class="brand" href="${LINKS.home}">${MARK}<span>${BRAND.name}</span></a><button class="menu-btn" type="button" data-close>Close</button><span></span></div>
    <div class="menu-grid">
      <div class="menu-big">${[['Home', LINKS.home], ['How it works', LINKS.how], ['Network', LINKS.testnet], ['Roadmap', LINKS.roadmap], [`$${BRAND.ticker}`, LINKS.token]]
        .map(([t, u], i) => `<a href="${u}" style="transition-delay:${0.15 + i * 0.05}s">${t}</a>`).join('')}</div>
      <div class="menu-col"><h4>Apps</h4>${APPS.map(([t, u, d]) => `<a href="${u}"><span>${t}</span><span class="muted small">${d}</span></a>`).join('')}</div>
      <div class="menu-col"><h4>Project</h4>
        <a href="${LINKS.faq}"><span>Questions</span></a><a href="${BRAND.github}" target="_blank" rel="noopener"><span>GitHub</span><span>↗</span></a>
        <a href="${BRAND.x}" data-x target="_blank" rel="noopener"><span>X</span><span>↗</span></a><a href="mailto:${BRAND.email}"><span>Contact</span></a></div>
    </div>
    <div class="menu-foot"><span>${BRAND.tagline}</span><span>The ${BRAND.network.toLowerCase()} coins have no value.</span></div>`;
  const open = (on) => {
    menu.classList.toggle('open', on); menu.setAttribute('aria-hidden', String(!on)); document.body.classList.toggle('locked', on);
    $('.menu-btn', h).setAttribute('aria-expanded', String(on));
    if (on) $('[data-close]', menu).focus(); else $('.menu-btn', h).focus({ preventScroll: true });
  };
  $('.menu-btn', h).onclick = () => open(true);
  $('[data-close]', menu).onclick = () => open(false);
  menu.addEventListener('click', (e) => { if (e.target.closest('a')) open(false); });
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && menu.classList.contains('open')) open(false); });

  // Solid once scrolled, hidden while scrolling down, and dark-on-light or light-on-dark by what's under it
  let lastY = scrollY;
  const tick = () => {
    const y = scrollY;
    h.classList.toggle('solid', y > 40);
    h.classList.toggle('hide', y > 400 && y > lastY + 4 && !menu.classList.contains('open'));
    if (y < lastY - 4 || y < 400) h.classList.remove('hide');
    lastY = y;
    const under = document.elementsFromPoint(innerWidth / 2, (h.offsetHeight || 80) / 2).find((el) => !h.contains(el) && el !== h);
    h.classList.toggle('dark', Boolean(under?.closest('.dark')));
  };
  addEventListener('scroll', () => requestAnimationFrame(tick), { passive: true }); tick();

  // A dot for the node: green when it answers
  const dot = $('[data-net-dot]', h), word = $('[data-net-word]', h);
  const ping = async () => {
    try { const s = await api('/status', { timeout: 8000 }); dot.className = 'dot live'; dot.parentElement.title = `${s.network} · block ${n(s.height)}`; word.textContent = s.label || BRAND.network; }
    catch { dot.className = 'dot down'; dot.parentElement.title = 'The node isn’t answering'; word.textContent = 'Offline'; }
  };
  ping(); setInterval(() => !document.hidden && ping(), 20000);
}

function footer() {
  const f = $('footer[data-site]'); if (!f) return;
  f.className = 'site-foot';
  f.innerHTML = `<div class="wrap">
    <div class="foot-grid">
      <div class="foot-big">${[['Home', LINKS.home], ['How it works', LINKS.how], ['Network', LINKS.testnet], ['Roadmap', LINKS.roadmap]].map(([t, u]) => `<a href="${u}">${t}</a>`).join('')}</div>
      <div class="foot-cols">
        <div>${APPS.map(([t, u]) => `<a href="${u}">${t}</a>`).join('')}</div>
        <div><a href="${LINKS.token}">$${BRAND.ticker}</a><a href="${LINKS.faq}">Questions</a><a href="${BRAND.github}" target="_blank" rel="noopener">GitHub ↗</a><a href="${BRAND.x}" data-x target="_blank" rel="noopener">X ↗</a><a href="mailto:${BRAND.email}">Contact</a></div>
      </div>
    </div>
    <div class="foot-legal">
      <p>${BRAND.name} is experimental software on a public ${BRAND.network.toLowerCase()}. ${BRAND.network} coins have no value and can be reset. Nothing on this website is an offer or solicitation to buy or sell any asset, or financial advice. The code has not had an outside review yet: don't use it to hold anything of value.</p>
      <div class="row"><span>© ${new Date().getFullYear()} ${BRAND.name}</span><span>ML-DSA-65 · SLH-DSA-SHA2-128s</span><a href="${BRAND.github}" target="_blank" rel="noopener">Open source ↗</a></div>
    </div>
    <div class="foot-mark" aria-hidden="true"><span class="w">${BRAND.name}</span>${MARK}<span class="w">$${BRAND.ticker}</span></div>
  </div>`;
}

// ---- settings the admin panel changes: the X account and the $QNTA contract address (CA) on Robinhood Chain.
// Read from the node; if it can't be reached, the values in config.js stand.
export const siteSettings = api('/site', { timeout: 8000 }).then((s) => ({ x: s.x || BRAND.x, ca: s.ca || TOKEN.address, chain: s.chain || TOKEN.chain }), () => ({ x: BRAND.x, ca: TOKEN.address, chain: TOKEN.chain }));
export function applySite(s) {
  $$('a[data-x]').forEach((a) => (a.href = s.x));
  $$('a[data-github]').forEach((a) => (a.href = BRAND.github));
  $$('[data-ca]').forEach((el) => {
    // data-ca-always (the hero): stays in view before launch and says so; the others only appear once there is an address
    const always = el.hasAttribute('data-ca-always');
    el.hidden = !s.ca && !always; el.classList.toggle('pending', !s.ca);
    $$('[data-ca-text]', el).forEach((t) => (t.textContent = !s.ca ? 'Announced at launch' : t.dataset.caText === 'short' ? short(s.ca, 6, 4) : s.ca));
    $$('[data-ca-copy]', el).forEach((b) => { b.dataset.copy = s.ca; b.hidden = !s.ca; });
  });
  $$('[data-ca-none]').forEach((el) => (el.hidden = Boolean(s.ca)));
  $$('[data-chain-name]').forEach((el) => (el.textContent = s.chain));
}

// ---- reveals
function reveals() {
  // Display lines rise into place: wrap each <br>-separated line of .lines
  $$('.lines').forEach((el) => {
    if (el.dataset.split) return; el.dataset.split = 1;
    el.innerHTML = el.innerHTML.split(/<br\s*\/?>/i).map((l) => `<span><span>${l.trim()}</span></span>`).join('');
  });
  // While the opening plays, nothing rises yet: the page arrives when the overlay lifts
  entered.then(() => {
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px' });
    $$('.reveal, .lines').forEach((el) => io.observe(el));
  });
}
export const watchReveals = reveals;

// ---- the opening (homepage only; set up by the inline script in <head>, which also gives up on it after 6 s)
// 1. two words come out of the centre and part, the mark fades in between them   (CSS, ~2.4 s)
// 2. the mark flies to the header's mark; the words fade and the white lifts away  (800 ms)
// 3. the header's own mark takes over, and the page's reveals start
let enter;
export const entered = new Promise((r) => (enter = r));
window.__entered = entered; // the hero art waits for it to start its entrance
async function entry() {
  const root = document.documentElement, box = $('.entry');
  if (!root.hasAttribute('data-entry') || !box) { root.removeAttribute('data-entry'); root.removeAttribute('data-entry-brand'); box?.remove(); return enter(); }
  const words = $$('.word', box);
  if (words.length === 2) { words[0].textContent = BRAND.name; words[1].textContent = `$${BRAND.ticker}`; }
  const done = () => { root.removeAttribute('data-entry'); root.removeAttribute('data-entry-brand'); box.remove(); enter(); };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { box.setAttribute('data-leaving', ''); root.removeAttribute('data-entry-brand'); await wait(400); return done(); }
  await Promise.race([document.fonts?.ready, wait(1200)]);
  box.setAttribute('data-live', '');
  await wait(2300); // the words have parted
  const from = $('.dock svg', box).getBoundingClientRect(), to = $('.site-head .brand svg')?.getBoundingClientRect();
  if (to && to.width) {
    box.style.setProperty('--dock-x', `${to.left + to.width / 2 - (from.left + from.width / 2)}px`);
    box.style.setProperty('--dock-y', `${to.top + to.height / 2 - (from.top + from.height / 2)}px`);
    box.style.setProperty('--dock-scale', String(to.width / from.width));
  }
  box.setAttribute('data-docking', ''); box.setAttribute('data-leaving', '');
  enter(); // the page starts rising under the lifting white
  await wait(800);
  box.setAttribute('data-swapping', ''); root.removeAttribute('data-entry-brand');
  await wait(250);
  done();
}

export function boot({ app = '' } = {}) {
  document.title ||= BRAND.name;
  header(app); footer(); reveals(); entry(); siteSettings.then(applySite);
  $$('[data-brand]').forEach((el) => (el.textContent = BRAND[el.dataset.brand]));
}
