// The faucet: check the address, ask the node for a gift, then follow it to seven confirmations.
// Nothing is stored in the browser except the last address typed, and only the address is sent.
import { boot, api, onChain, $, $$, esc, n, ago, short, coins, BRAND } from './site.js';
import { mountAll } from './ribbon.js';

boot({ app: 'Faucet' });
mountAll();

const GIFT = 200000000n, FULL = 5000n * 100000000n;
const form = $('#form'), addr = $('#addr'), err = $('#err'), send = $('#send');
const tidy = (s) => { s = s.replace(/\s+/g, '').toLowerCase(); return /^[0-9a-f]{64}$/.test(s) ? '0x' + s : s; };
function problem(a) {
  if (!a) return 'Paste your Quanta address. The wallet makes one in a minute.';
  if (/^0x[0-9a-f]{40}$/.test(a)) return 'That looks like a Robinhood Chain address, such as the $QNTA contract. A Quanta address is longer: 0x and 64 characters. Coins sent there would be lost.';
  if (!a.startsWith('0x')) return 'A Quanta address starts with 0x.';
  if (/[^0-9a-f]/.test(a.slice(2))) return 'Only the digits 0–9 and letters a–f may follow the 0x.';
  if (a.length !== 66) return `This has ${a.length - 2} characters after 0x. A Quanta address has 64.`;
  return '';
}
const params = new URLSearchParams(location.search);
addr.value = params.get('address') || localStorage.getItem('quanta.faucet') || '';
addr.addEventListener('input', () => { err.textContent = ''; addr.removeAttribute('aria-invalid'); });

let pending = null; // { id, to }
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const a = tidy(addr.value), p = problem(a);
  addr.value = a;
  if (p) { err.textContent = p; addr.setAttribute('aria-invalid', 'true'); addr.focus(); return; }
  send.classList.add('busy'); err.textContent = '';
  try {
    const r = await api('/faucet', { method: 'POST', body: { address: a }, timeout: 60000 });
    localStorage.setItem('quanta.faucet', a);
    pending = { id: r.id, to: a };
    $('#r-to').textContent = short(a, 8, 6);
    $('#r-link').href = `/explorer/#/payment/${r.id}`;
    $('#r-wallet').href = '/wallet/';
    $('#receipt').classList.add('show');
    follow();
    refresh();
  } catch (e2) {
    err.textContent = e2.code === 429 ? e2.message : e2.code ? e2.message : 'The faucet isn’t answering. Try again in a minute.';
  } finally { send.classList.remove('busy'); }
});

async function follow() {
  if (!pending) return;
  const p = await api(`/payments/${pending.id}`).catch(() => null); if (!p) return;
  const c = Math.min(7, p.confirmations);
  $$('#stones i').forEach((s, i) => s.classList.toggle('on', i < c));
  $('#r-title').textContent = c >= 7 ? 'Final' : c ? `${c} of 7 confirmations` : 'On its way';
  $('#r-say').textContent = c >= 7 ? 'Seven blocks deep: this payment is final. The coins are yours to spend.'
    : c ? `In block ${n(p.block)}. Each new block adds a confirmation; seven make it final.` : 'Signed twice and waiting for the next block. Seven confirmations make it final.';
  if (c >= 7) pending = null;
}

let tipTime = 0, blockSeconds = 20;
async function refresh() {
  const [net, s] = await Promise.all([api('/network'), api('/stats')]);
  const f = await api(`/accounts/${net.faucet}`);
  blockSeconds = parseInt(net.blockTime.replace(/\D+/g, ''), 10) || 20; tipTime = s.time;
  $('#f-bal').innerHTML = `${coins(f.balance, 0)} <small class="muted" style="font-size:.4em">${BRAND.ticker}</small>`;
  $('#f-level').style.width = `${Math.min(100, Number((BigInt(f.balance) * 100n) / FULL))}%`;
  const a = $('#f-addr'); a.textContent = short(net.faucet, 8, 6); a.href = `/explorer/#/address/${net.faucet}`;
  const gifts = f.payments.filter((p) => p.from === net.faucet && BigInt(p.amount) === GIFT);
  $('#f-gifts').textContent = n(gifts.filter((p) => Date.now() / 1000 - p.time < 86400).length);
  $('#f-list').innerHTML = gifts.length ? gifts.slice(0, 8).map((p) => `<a class="gift" href="/explorer/#/payment/${p.id}"><span class="mono muted">${short(p.to, 8, 6)}</span><span class="muted">${p.status === 'waiting' ? 'Waiting' : ago(p.time)}</span></a>`).join('') : '<div class="empty">No gifts yet. Be the first.</div>';
  $$('[data-gift]').forEach((el) => (el.textContent = coins(GIFT)));
}
onChain(async () => { await refresh().catch(() => { $('#f-bal').textContent = '–'; $('#f-next').textContent = 'The node isn’t answering'; }); await follow(); });
setInterval(() => {
  if (!tipTime) return;
  const left = Math.round(tipTime + blockSeconds - Date.now() / 1000);
  $('#f-next').textContent = left > 0 ? `In about ${left} s` : left > -60 ? 'Any moment now' : `Late: the last one came ${ago(tipTime)}`;
}, 1000);
