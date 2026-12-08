// The wallet page. Keys never leave the key worker (wallet-worker.js); this file draws the screens and talks to the node.
// Saved on this device: the locked wallet file (scrypt + AES-256-GCM), a watched address, settings and who you paid.
import { boot, api, onChain, $, $$, esc, n, ago, short, coins, toast, copy, BRAND } from './site.js';
import { mountAll } from './ribbon.js';
import { renderSVG } from '/node_modules/uqr/dist/index.mjs';

boot({ app: 'Wallet' });
mountAll();

const screen = $('#screen'), tabs = $('#tabs');
const store = {
  get: (k, d = null) => { try { return JSON.parse(localStorage.getItem('quanta.' + k)) ?? d; } catch { return d; } },
  set: (k, v) => (v === null ? localStorage.removeItem('quanta.' + k) : localStorage.setItem('quanta.' + k, JSON.stringify(v))),
};
const FEES = { 1: 132100n, 2: 112580n }; // the lowest fee for each form: 10 units a byte
const COIN = 100000000n;
const MIN_PASSWORD = 12;
const parseCoins = (s) => {
  const m = String(s).trim().replace(/,/g, '').match(/^(\d+)(?:\.(\d{1,8}))?$/);
  if (!m) throw new Error('Write the amount as a number, with at most 8 decimals.');
  return BigInt(m[1]) * COIN + BigInt((m[2] ?? '').padEnd(8, '0'));
};
const addressProblem = (a) => {
  if (!a) return 'Paste the address to pay.';
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return 'That looks like a Robinhood Chain address, such as the $QNTA contract. A Quanta address is longer: 0x and 64 characters. Coins sent there would be lost.';
  if (!/^0x[0-9a-f]{64}$/.test(a)) return 'A Quanta address is 0x and 64 characters from 0–9 and a–f.';
  return '';
};

// ---- the key worker
let worker = null, jobs = new Map(), nextJob = 0;
function ask(job, args) {
  if (!worker) {
    worker = new Worker('/assets/js/wallet-worker.js', { type: 'module' });
    worker.onmessage = ({ data: { id, answer, error } }) => { const j = jobs.get(id); jobs.delete(id); error ? j?.no(new Error(error)) : j?.yes(answer); };
    worker.onerror = (e) => { e.preventDefault?.(); for (const j of jobs.values()) j.no(new Error('The wallet can’t run in this browser. Try a recent one.')); jobs.clear(); worker = null; };
  }
  return new Promise((yes, no) => { jobs.set(++nextJob, { yes, no }); worker.postMessage({ id: nextJob, job, args }); });
}
function endWorker() {
  const w = worker; worker = null;
  for (const j of jobs.values()) j.no(new Error('The wallet was locked.')); jobs.clear();
  if (w) { const end = () => w.terminate(); w.onmessage = end; setTimeout(end, 3000); w.postMessage({ id: 0, job: 'wipe' }); }
}

// ---- state
const S = {
  file: store.get('wallet'), watch: store.get('watch'), unlocked: false, address: null,
  account: null, network: null, settings: store.get('settings', { lockMinutes: 10 }), flow: null,
};
const mine = () => S.address ?? S.watch;
const isOpen = () => S.unlocked || (!S.file && S.watch);

function lockNow(say = true) {
  endWorker(); S.unlocked = false; S.address = null; S.flow = null;
  if (S.file) { go('#/unlock'); if (say) toast('Wallet locked'); }
}
// Lock after a quiet spell, and a minute after the tab is hidden
let idle, hiddenT;
const poke = () => { clearTimeout(idle); if (S.unlocked) idle = setTimeout(() => lockNow(), S.settings.lockMinutes * 60000); };
['pointerdown', 'keydown', 'scroll'].forEach((e) => addEventListener(e, poke, { passive: true }));
addEventListener('visibilitychange', () => { clearTimeout(hiddenT); if (document.hidden && S.unlocked) hiddenT = setTimeout(() => lockNow(false), 60000); });
$('#lock').onclick = () => (S.unlocked ? lockNow() : (store.set('watch', null), (S.watch = null), go('#/welcome')));

// ---- routing
const go = (h) => (location.hash === h ? route() : (location.hash = h));
const query = () => new URLSearchParams(location.hash.split('?')[1] ?? '');
function route() {
  const name = location.hash.split('?')[0].replace(/^#\/?/, '') || '';
  const open = isOpen();
  let page = name;
  if (!open) page = S.file ? (['restore'].includes(name) ? name : 'unlock') : (['create', 'restore', 'watch'].includes(name) ? name : 'welcome');
  else if (!SCREENS[name] || ['welcome', 'create', 'restore', 'watch', 'unlock'].includes(name)) page = S.flow && name === 'create' ? 'create' : 'overview';
  // a payment link opened while locked comes back to Send after unlocking
  if (!open && name === 'send') sessionStorage.setItem('quanta.after', location.hash);
  tabs.hidden = !open || (name === 'create' && S.flow);
  $('#lock').textContent = S.unlocked ? 'Lock' : 'Stop watching';
  $$('a', tabs).forEach((a) => a.setAttribute('aria-current', a.getAttribute('href') === `#/${page}` ? 'page' : 'false'));
  $$('a[href="#/send"]', tabs).forEach((a) => (a.hidden = !S.unlocked));
  SCREENS[page]();
  scrollTo({ top: 0 });
}
addEventListener('hashchange', route);

// ---- the node
async function loadNetwork() { const s = await api('/status'); S.network = { name: s.network, genesis: s.genesis }; }
async function loadAccount() {
  if (!mine()) return;
  S.account = await api(`/accounts/${mine()}`);
  const live = location.hash.split('?')[0];
  if (['#/overview', '#/activity', ''].includes(live) || live === '#/') refreshNumbers();
}

// ---- pieces
const set = (html) => { screen.innerHTML = html; };
const field = (id, label, attrs = '') => `<label class="field"><span>${label}</span><input class="input" id="${id}" ${attrs}></label><div class="err" id="${id}-err"></div>`;
function txRow(p) {
  const out = p.from === mine() && p.to !== mine(), self = p.from === p.to;
  const who = self ? 'Yourself' : short(out ? p.to : p.from, 8, 6);
  const state = p.status === 'waiting' ? '<span class="wait">Waiting</span>' : p.confirmations >= 7 ? 'Final' : `${p.confirmations} of 7`;
  return `<a class="tx" href="/explorer/#/payment/${p.id}"><span class="ic" aria-hidden="true">${out ? '↗' : '↙'}</span>
    <span>${out ? 'Sent to' : 'Received from'} <span class="mono">${esc(who)}</span></span><span class="amt">${out ? '−' : '+'}${coins(p.amount, 4)}</span>
    <span class="sub"><span>${state}</span><span>${p.status === 'waiting' ? 'just now' : ago(p.time)}</span></span></a>`;
}

// ---- screens
const SCREENS = {
  welcome() {
    set(`<div class="start">
      <div><span class="label left">Wallet</span><h1 class="d-xl lines">Two keys.<br>One address.<br>Only yours.</h1>
        <p class="body reveal in" style="margin-top:28px">Both post-quantum keys, ML-DSA and SLH-DSA, are made in this browser and locked with your password. The node never sees them.</p></div>
      <div class="choices">
        <a href="#/create"><span class="h-m">Make a new wallet</span><span class="more">Start →</span><span class="body">24 words to write down, then a password for this device.</span></a>
        <a href="#/restore"><span class="h-m">I have 24 words</span><span class="more">Restore →</span><span class="body">Bring back a wallet on this device.</span></a>
        <a href="#/watch"><span class="h-m">Watch an address</span><span class="more">Watch →</span><span class="body">Follow a balance with no keys here. Nothing can be spent.</span></a>
      </div></div>`);
    requestAnimationFrame(() => $$('.lines', screen).forEach((el) => { el.innerHTML = el.innerHTML.split(/<br\s*\/?>/i).map((l) => `<span><span>${l}</span></span>`).join(''); requestAnimationFrame(() => el.classList.add('in')); }));
  },

  async create() {
    if (!S.flow) {
      set(`<div class="flow"><div class="stepno">Step 1 of 3</div><h1 class="d-m">Making your keys…</h1><p class="body">32 random bytes become 24 words, then both key pairs. This takes a moment.</p></div>`);
      try { const r = await ask('create'); S.flow = { kind: 'create', words: r.words, address: r.address, step: 'show', shown: false }; }
      catch (e) { set(`<div class="flow"><h1 class="d-m">That didn’t work</h1><p class="body">${esc(e.message)}</p><a class="link" href="#/welcome">Back</a></div>`); return; }
    }
    const f = S.flow;
    if (f.step === 'show') {
      set(`<div class="flow"><div class="stepno">Step 1 of 3</div><h1 class="d-m">Write these 24 words down</h1>
        <p class="body">On paper, in order. They are the only way back to this wallet if this device is lost or the password forgotten. Anyone who sees them can spend your coins.</p>
        <ol class="words${f.shown ? '' : ' hidden'}" id="words">${f.words.map((w) => `<li><span>${w}</span></li>`).join('')}${f.shown ? '' : '<div class="veil"><button class="btn" id="show" type="button">Show the words</button></div>'}</ol>
        <p class="note" style="margin-top:16px">There’s no copy button on purpose: other apps can read the clipboard.</p>
        <label class="check-line" style="margin-top:32px"><input type="checkbox" id="wrote"> I wrote all 24 words down, in order</label>
        <div class="row" style="margin-top:32px;gap:24px"><button class="btn" id="next" type="button" disabled>Next</button><button class="link" id="cancel" type="button">Cancel</button></div></div>`);
      $('#show')?.addEventListener('click', () => { f.shown = true; SCREENS.create(); });
      $('#wrote').onchange = (e) => ($('#next').disabled = !e.target.checked || !f.shown);
      $('#next').onclick = () => { f.step = 'quiz'; f.quiz = [...Array(24).keys()].sort(() => Math.random() - 0.5).slice(0, 3).sort((a, b) => a - b); SCREENS.create(); };
    } else if (f.step === 'quiz') {
      set(`<div class="flow"><div class="stepno">Step 2 of 3</div><h1 class="d-m">Check three of them</h1><p class="body">So we both know they’re written down correctly.</p>
        <div class="quiz">${f.quiz.map((i) => field(`q${i}`, `Word ${i + 1}`, 'autocomplete="off" autocapitalize="none" spellcheck="false"')).join('')}</div>
        <div class="row" style="margin-top:32px;gap:24px"><button class="btn" id="next" type="button">Check</button><button class="link" id="back" type="button">See the words again</button></div></div>`);
      $(`#q${f.quiz[0]}`).focus();
      $('#back').onclick = () => { f.step = 'show'; SCREENS.create(); };
      $('#next').onclick = () => {
        let ok = true;
        f.quiz.forEach((i) => { const v = $(`#q${i}`).value.trim().toLowerCase(), good = v === f.words[i]; $(`#q${i}-err`).textContent = good ? '' : 'That’s not this word.'; ok &&= good; });
        if (ok) { f.step = 'password'; SCREENS.create(); }
      };
      screen.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#next')?.click(); });
    } else passwordStep('Step 3 of 3');
  },

  restore() {
    S.flow = null;
    set(`<div class="flow"><span class="label left">Restore</span><h1 class="d-m">Bring back a wallet</h1>
      <p class="body">Type your 24 words in order, separated by spaces. The first four letters of each are enough.</p>
      <label class="field"><span>Your 24 words</span><textarea class="input" id="words" rows="4" autocomplete="off" autocapitalize="none" spellcheck="false"></textarea></label><div class="err" id="words-err"></div>
      ${S.file ? `<div class="warn-box">This replaces the wallet saved on this device${S.file.address ? ` (<span class="mono">${short(S.file.address, 8, 6)}</span>)` : ''}. Its coins stay safe at its address, and its 24 words still open it.</div>` : ''}
      <div class="row" style="margin-top:24px;gap:24px"><button class="btn" id="next" type="button">Continue</button><a class="link" href="#/${S.file ? 'unlock' : 'welcome'}">Back</a></div></div>`);
    $('#words').focus();
    $('#next').onclick = async () => {
      const b = $('#next'); b.classList.add('busy'); $('#words-err').textContent = '';
      try { const r = await ask('restore', { words: $('#words').value }); $('#words').value = ''; S.flow = { kind: 'restore', address: r.address, step: 'password' }; passwordStep('Last step'); }
      catch (e) { $('#words-err').textContent = e.message; }
      finally { b.classList.remove('busy'); }
    };
  },

  watch() {
    set(`<div class="flow"><span class="label left">Watch</span><h1 class="d-m">Watch an address</h1><p class="body">See its balance and payments here, with no keys on this device. Nothing can be sent.</p>
      ${field('addr', 'Quanta address', 'class="input mono" autocomplete="off" spellcheck="false" placeholder="0x…"')}
      <div class="row" style="margin-top:24px;gap:24px"><button class="btn" id="next" type="button">Watch it</button><a class="link" href="#/welcome">Back</a></div></div>`);
    $('#addr').className = 'input mono';
    $('#next').onclick = () => {
      const a = $('#addr').value.trim().toLowerCase(), p = addressProblem(a);
      if (p) return ($('#addr-err').textContent = p);
      S.watch = a; store.set('watch', a); go('#/overview'); loadAccount();
    };
  },

  unlock() {
    set(`<div class="start"><div><span class="label left">Locked</span><h1 class="d-l">Welcome back</h1>
        <p class="body" style="margin-top:20px">Wallet <span class="mono">${short(S.file.address, 8, 6)}</span>, saved on this device.</p></div>
      <form class="stack" id="form">${field('pw', 'Password', 'type="password" autocomplete="current-password"')}
        <div class="row" style="gap:24px"><button class="btn" id="open" type="submit">Unlock</button><a class="link" href="#/restore">Forgot it? Use your 24 words</a></div></form></div>`);
    $('#pw').focus();
    $('#form').onsubmit = async (e) => {
      e.preventDefault(); const b = $('#open'); b.classList.add('busy'); $('#pw-err').textContent = '';
      try {
        const r = await ask('unlock', { file: S.file, password: $('#pw').value });
        S.unlocked = true; S.address = r.address; poke();
        const after = sessionStorage.getItem('quanta.after'); sessionStorage.removeItem('quanta.after');
        go(after || '#/overview'); loadAccount();
      } catch (e2) { $('#pw-err').textContent = e2.message; $('#pw').select(); }
      finally { b.classList.remove('busy'); }
    };
  },

  overview() {
    set(`<div class="over-grid"><div>
        <span class="label left">${S.unlocked ? 'Balance' : 'Watching'}</span>
        <div class="balance" id="bal"><span class="skel">0.0000</span><small>${BRAND.ticker}</small></div>
        <div class="muted small" id="bal-sub" style="margin-top:12px"></div>
        <div class="addr-line"><span class="mono small break">${mine()}</span><button class="btn ghost small" data-copy="${mine()}" data-what="Address copied" type="button">Copy</button></div>
        <div class="actions">${S.unlocked ? '<a class="btn" href="#/send">Send</a>' : ''}<a class="btn ghost" href="#/receive">Receive</a>
          <a class="btn ghost" href="/faucet/?address=${mine()}">Get testnet coins</a><a class="btn ghost" href="/miner/?address=${mine()}">Mine to it</a></div>
      </div>
      <div><div class="list-head"><h2 class="h-m">Recent activity</h2><a class="more" href="#/activity">All →</a></div><div id="recent"><div class="empty"><span class="skel">Loading</span></div></div></div></div>`);
    refreshNumbers();
  },

  activity() {
    set(`<span class="label left">Activity</span><h1 class="d-m" style="margin-bottom:40px">Every payment</h1><div id="all"><div class="empty"><span class="skel">Loading</span></div></div>`);
    refreshNumbers();
  },

  receive() {
    const amt = query().get('amount') ?? '';
    set(`<div class="over-grid"><div class="flow"><span class="label left">Receive</span><h1 class="d-m">Your address</h1>
        <p class="body">Anyone can pay this address. It never changes, even if you change your keys later.</p>
        <p class="mono break" style="font-size:1.125rem;margin-bottom:20px">${mine()}</p>
        <div class="row" style="gap:12px"><button class="btn" data-copy="${mine()}" data-what="Address copied" type="button">Copy address</button><button class="btn ghost" id="share" type="button">Copy a payment link</button></div>
        <div style="margin-top:40px;max-width:320px">${field('amt', `Ask for an amount (optional, ${BRAND.ticker})`, `inputmode="decimal" autocomplete="off" value="${esc(amt)}" placeholder="0"`)}</div></div>
      <div><div class="qr" id="qr"></div><p class="note" style="margin-top:12px">Scan with a Quanta wallet.</p></div></div>`);
    const link = () => { const a = $('#amt').value.trim(); return `${location.origin}/wallet/#/send?to=${mine()}${a ? `&amount=${encodeURIComponent(a)}` : ''}`; };
    const draw = () => { $('#qr').innerHTML = renderSVG(`quanta:${mine()}${$('#amt').value.trim() ? `?amount=${$('#amt').value.trim()}` : ''}`, { border: 0, ecc: 'M', pixelSize: 8 }); };
    $('#amt').oninput = draw; draw();
    $('#share').onclick = () => copy(link(), 'Payment link copied');
  },

  send() {
    const q = query(), acc = S.account;
    const version = acc?.keysStored ? 2 : 1, fee = FEES[version];
    set(`<div class="flow"><span class="label left">Send</span><h1 class="d-m">Send ${BRAND.ticker}</h1>
      <p class="body">Every payment is signed twice on this device, with ML-DSA and SLH-DSA. Spendable now: <b class="num" style="color:var(--fg)">${acc ? coins(acc.spendable) : '–'}</b> ${BRAND.ticker}.</p>
      <form class="stack" id="form" novalidate>
        <label class="field"><span>To</span><input class="input mono" id="to" autocomplete="off" spellcheck="false" placeholder="0x…" value="${esc(q.get('to') ?? '')}"></label><div class="err" id="to-err"></div><div id="to-note"></div>
        <div class="row" style="align-items:end;gap:16px"><div style="flex:1;min-width:200px">${field('amount', `Amount (${BRAND.ticker})`, `inputmode="decimal" autocomplete="off" placeholder="0.00" value="${esc(q.get('amount') ?? '')}"`)}</div><button class="btn ghost small" id="max" type="button" style="margin-bottom:34px">Max</button></div>
        <p class="note">Fee: ${coins(fee)} ${BRAND.ticker}, the lowest for this ${version === 1 ? 'first payment (it carries your public keys, 13,210 bytes)' : 'payment (11,258 bytes)'}. It goes to the miner.</p>
        <div class="row" style="gap:24px;margin-top:16px"><button class="btn" type="submit">Review</button><a class="link" href="#/overview">Cancel</a></div>
      </form></div>`);
    const book = store.get('book', []);
    const note = () => { const a = $('#to').value.trim().toLowerCase(); $('#to-note').innerHTML = !addressProblem(a) && !book.includes(a) ? '<div class="warn-box">You haven’t paid this address before. Check the first and last few characters with the person you’re paying.</div>' : ''; };
    $('#to').oninput = note; note();
    $('#max').onclick = () => { if (!acc) return; const m = BigInt(acc.spendable) - fee; $('#amount').value = m > 0n ? coins(m).replace(/,/g, '') : '0'; };
    $('#form').onsubmit = (e) => {
      e.preventDefault();
      const to = $('#to').value.trim().toLowerCase(), tp = addressProblem(to);
      $('#to-err').textContent = tp || (to === mine() ? 'That’s this wallet’s own address.' : '');
      let amount = 0n;
      try { amount = parseCoins($('#amount').value); if (amount <= 0n) throw new Error('Send more than zero.'); $('#amount-err').textContent = ''; } catch (e2) { $('#amount-err').textContent = e2.message; return; }
      if (tp || to === mine()) return;
      if (!acc || BigInt(acc.spendable) < amount + fee) return ($('#amount-err').textContent = `Not enough: this needs ${coins(amount + fee)} with the fee, and ${coins(acc?.spendable ?? 0)} is spendable.`);
      review({ to, amount, fee, version, counter: acc.nextNonce });
    };
  },

  settings() {
    set(`<div class="flow"><span class="label left">Settings</span><h1 class="d-m" style="margin-bottom:40px">Settings</h1>
      <dl class="kv">
        <dt>Address</dt><dd class="mono break">${mine()}</dd>
        <dt>Network</dt><dd>${esc(S.network?.name ?? '–')}</dd>
        <dt>Genesis</dt><dd class="mono break small">${esc(S.network?.genesis ?? '–')}</dd>
        <dt>Signatures</dt><dd>ML-DSA-65 and SLH-DSA-SHA2-128s</dd>
        <dt>Kept on this device</dt><dd>${S.file ? 'The locked wallet file (scrypt + AES-256-GCM)' : 'Only the watched address'}</dd>
      </dl>
      ${S.unlocked ? `<div style="margin-top:48px;max-width:320px"><label class="field"><span>Lock after this long without use</span>
        <select class="input" id="lockmin">${[5, 10, 30, 60].map((m) => `<option value="${m}" ${S.settings.lockMinutes === m ? 'selected' : ''}>${m} minutes</option>`).join('')}</select></label></div>
      <div class="danger"><h2 class="h-m" style="margin-bottom:12px">Your 24 words</h2><p class="body" style="margin-bottom:20px">Show them again to check your paper copy. Your password is asked first.</p>
        <form class="row" id="reveal" style="align-items:end;gap:16px"><div style="flex:1;min-width:240px">${field('rpw', 'Password', 'type="password" autocomplete="current-password"')}</div><button class="btn ghost" type="submit" style="margin-bottom:34px">Show words</button></form><div id="revealed"></div></div>
      <div class="danger"><h2 class="h-m" style="margin-bottom:12px">Download the locked file</h2><p class="body" style="margin-bottom:20px">A copy of the wallet as it’s saved here, locked with your password. Useful if this browser clears its storage.</p><button class="btn ghost" id="dl" type="button">Download</button></div>` : ''}
      <div class="danger"><h2 class="h-m" style="margin-bottom:12px">${S.file ? 'Remove this wallet from this device' : 'Stop watching'}</h2>
        <p class="body" style="margin-bottom:20px">${S.file ? 'The coins stay at the address. Only your 24 words can bring the wallet back afterwards.' : 'Nothing is lost: it’s only an address.'}</p>
        <button class="btn ghost" id="remove" type="button" style="color:var(--bad)">${S.file ? 'Remove wallet' : 'Stop watching'}</button></div></div>`);
    $('#lockmin')?.addEventListener('change', (e) => { S.settings.lockMinutes = Number(e.target.value); store.set('settings', S.settings); poke(); toast('Saved'); });
    $('#reveal')?.addEventListener('submit', async (e) => {
      e.preventDefault(); $('#rpw-err').textContent = '';
      try { const { words } = await ask('reveal', { file: S.file, password: $('#rpw').value }); $('#rpw').value = '';
        $('#revealed').innerHTML = `<ol class="words" style="margin-top:24px">${words.map((w) => `<li><span>${w}</span></li>`).join('')}</ol><p class="note" style="margin-top:12px">They hide again when you leave this page.</p>`;
      } catch (e2) { $('#rpw-err').textContent = e2.message; }
    });
    $('#dl')?.addEventListener('click', () => {
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([JSON.stringify(S.file, null, 2)], { type: 'application/json' })), download: `quanta-wallet-${S.file.address.slice(2, 10)}.json` });
      a.click(); URL.revokeObjectURL(a.href);
    });
    $('#remove').onclick = () => {
      if (S.file && !confirm('Remove this wallet from this device? Make sure your 24 words are written down. Without them, the coins can’t be reached again.')) return;
      if (S.file) { store.set('wallet', null); S.file = null; lockNow(false); }
      store.set('watch', null); S.watch = null; S.account = null; go('#/welcome'); toast('Removed from this device');
    };
  },
};

// Step 3 of a new or restored wallet: a password for this device, then save the locked file.
function passwordStep(stepLabel) {
  const f = S.flow;
  set(`<div class="flow"><div class="stepno">${stepLabel}</div><h1 class="d-m">Choose a password</h1>
    <p class="body">It locks the wallet on this device. Your 24 words still work without it.</p>
    <form class="stack" id="form" style="max-width:480px">${field('pw', `Password, at least ${MIN_PASSWORD} characters`, 'type="password" autocomplete="new-password"')}${field('pw2', 'The same again', 'type="password" autocomplete="new-password"')}
    <div class="row" style="gap:24px;margin-top:16px"><button class="btn" id="save" type="submit">Save the wallet</button><button class="link" type="button" id="cancel">Cancel</button></div>
    <p class="note">Locking takes a second or two on purpose: it makes every password guess slow.</p></form></div>`);
  $('#pw').focus();
  $('#cancel').onclick = () => { S.flow = null; endWorker(); go(S.file ? '#/unlock' : '#/welcome'); };
  $('#form').onsubmit = async (e) => {
    e.preventDefault();
    const pw = $('#pw').value, pw2 = $('#pw2').value;
    $('#pw-err').textContent = pw.trim().length < MIN_PASSWORD ? `Use at least ${MIN_PASSWORD} characters.` : /^(.)\1+$/.test(pw) ? 'Use more than one kind of character.' : '';
    $('#pw2-err').textContent = !$('#pw-err').textContent && pw !== pw2 ? 'The two don’t match.' : '';
    if ($('#pw-err').textContent || $('#pw2-err').textContent) return;
    const b = $('#save'); b.classList.add('busy');
    try {
      const file = await ask('lockFile', { password: pw });
      store.set('wallet', file); store.set('watch', null);
      S.file = file; S.watch = null; S.unlocked = true; S.address = f.address; S.flow = null; poke();
      navigator.storage?.persist?.().then((ok) => { if (!ok) toast('This browser may clear saved data. Keep your 24 words safe.'); });
      go('#/overview'); loadAccount(); toast('Wallet saved on this device');
    } catch (e2) { $('#pw-err').textContent = e2.message; }
    finally { b.classList.remove('busy'); }
  };
}

// Review, then sign in the worker (ML-DSA, then SLH-DSA), then send to the node.
function review(t) {
  set(`<div class="flow"><span class="label left">Review</span><h1 class="d-m">${coins(t.amount)} ${BRAND.ticker}</h1>
    <dl class="kv review"><dt>To</dt><dd class="mono break">${t.to}</dd><dt>Amount</dt><dd>${coins(t.amount)} ${BRAND.ticker}</dd><dt>Fee</dt><dd>${coins(t.fee)} ${BRAND.ticker}</dd>
      <dt>Total</dt><dd><b style="font-weight:500">${coins(t.amount + t.fee)} ${BRAND.ticker}</b></dd><dt>Form</dt><dd>${t.version === 1 ? 'First payment: carries both public keys' : 'Short form'} · counter ${t.counter}</dd></dl>
    <div class="signing" id="signing" hidden><div id="s1"><span>ML-DSA-65 signature</span><b>waiting</b></div><div id="s2"><span>SLH-DSA signature</span><b>waiting</b></div><div id="s3"><span>Sent to the node</span><b>waiting</b></div></div>
    <div class="err" id="err"></div>
    <div class="row" style="gap:24px" id="btns"><button class="btn" id="sign" type="button">Sign and send</button><button class="link" id="edit" type="button">Change something</button></div></div>`);
  $('#edit').onclick = () => go(`#/send?to=${t.to}&amount=${coins(t.amount).replace(/,/g, '')}`);
  $('#sign').onclick = async () => {
    const b = $('#sign'); b.classList.add('busy'); $('#edit').hidden = true; $('#signing').hidden = false; $('#err').textContent = '';
    const mark = (id, cls, word) => { $(`#${id}`).className = cls; $(`#${id} b`).textContent = word; };
    mark('s1', 'now', 'signing…'); mark('s2', 'now', 'signing… (a few seconds)');
    try {
      if (!S.network) await loadNetwork();
      const r = await ask('sign', { network: S.network, fields: { version: t.version, to: t.to, amount: String(t.amount), fee: String(t.fee), counter: String(t.counter) } });
      mark('s1', 'done', 'done'); mark('s2', 'done', `done · ${(r.ms / 1000).toFixed(1)} s for both`); mark('s3', 'now', 'sending…');
      const sent = await api('/payments', { method: 'POST', body: { payment: r.payment } });
      mark('s3', 'done', 'accepted');
      const book = store.get('book', []); if (!book.includes(t.to)) store.set('book', [t.to, ...book].slice(0, 200));
      $('#btns').innerHTML = `<a class="btn" href="/explorer/#/payment/${sent.id}">See it in the explorer</a><a class="link" href="#/overview">Done</a>`;
      $('h1', screen).textContent = 'Sent'; toast('Payment sent: it lands in the next block');
      loadAccount();
    } catch (e) {
      $('#err').textContent = e.message; b.classList.remove('busy'); $('#edit').hidden = false;
      $$('#signing > div').forEach((d) => d.className !== 'done' && (d.className = ''));
    }
  };
}

function refreshNumbers() {
  const a = S.account; if (!a) return;
  const bal = $('#bal');
  if (bal) {
    const [w, p = ''] = coins(a.balance).split('.');
    bal.innerHTML = `${w}<span class="muted">${p ? '.' + p : ''}</span><small>${BRAND.ticker}</small>`;
    const waiting = BigInt(a.balance) - BigInt(a.spendable);
    $('#bal-sub').textContent = waiting > 0n ? `${coins(waiting)} on its way out, waiting for a block` : `${n(a.count)} payment${a.count === 1 ? '' : 's'} · ${a.mined.count ? `${n(a.mined.count)} blocks mined · ` : ''}keys ${a.keysStored ? 'on the chain' : 'not on the chain yet'}`;
  }
  const list = a.payments;
  if ($('#recent')) $('#recent').innerHTML = list.length ? list.slice(0, 6).map(txRow).join('') : `<div class="empty">No payments yet. <a class="link" href="/faucet/?address=${mine()}">Ask the faucet</a></div>`;
  if ($('#all')) $('#all').innerHTML = list.length ? list.map(txRow).join('') : '<div class="empty">No payments yet.</div>';
}

// ---- start
loadNetwork().catch(() => {});
onChain(() => loadAccount());
if (!S.file && !S.watch && !location.hash) location.hash = '#/welcome';
route();
