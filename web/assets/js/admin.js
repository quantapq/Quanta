// Admin panel: sign in with the admin password, then change the X account and the $QNTA contract address.
// The node checks the password and keeps the values (dev/data/site.json); the session token lives only in this tab.
import { boot, $, api, toast, date } from './site.js';

boot({ app: 'Admin' });
const KEY = 'quanta.admin';
let token = sessionStorage.getItem(KEY);

// The same rules the node uses, so mistakes show while typing
const xProblem = (v) => !v || /^@?[A-Za-z0-9_]{1,15}$/.test(v) || /^https:\/\/(www\.)?(x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/?(\?.*)?$/.test(v) ? '' : 'Paste a link like https://x.com/name, or just @name.';
const caProblem = (v) => !v || /^0x[0-9a-fA-F]{40}$/.test(v) ? '' : v.length === 66 && v.startsWith('0x') ? 'That is a Quanta address (64 characters). The contract on Robinhood Chain is 0x and 40 characters.' : 'Use 0x and 40 characters from 0–9 and a–f.';
const xLink = (v) => (!v ? '' : v.startsWith('http') ? v : `https://x.com/${v.replace(/^@/, '')}`);

function show(signedIn) { $('#signin').hidden = signedIn; $('#panel').hidden = !signedIn; (signedIn ? $('#x') : $('#pw')).focus(); }
function fill(s) {
  $('#x').value = s.x; $('#ca').value = s.ca;
  $('#saved').textContent = s.updated ? `Last saved ${date(s.updated / 1000)}.` : 'Not saved yet: the site uses the defaults in config.js.';
  preview();
}
function preview() {
  const x = $('#x').value.trim(), ca = $('#ca').value.trim();
  $('#x-err').textContent = xProblem(x); $('#ca-err').textContent = caProblem(ca);
  $('#x').setAttribute('aria-invalid', String(Boolean(xProblem(x)))); $('#ca').setAttribute('aria-invalid', String(Boolean(caProblem(ca))));
  $('#pv-ca').hidden = !ca; $('#pv-none').hidden = Boolean(ca); $('#pv-ca-v').textContent = ca;
  const link = xLink(x); $('#pv-x').textContent = link || 'none (config.js default)'; link ? ($('#pv-x').href = link) : $('#pv-x').removeAttribute('href');
}
$('#x').oninput = preview; $('#ca').oninput = preview;

async function start() {
  if (!token) return show(false);
  try { fill(await api('/admin', { token })); show(true); }
  catch { sessionStorage.removeItem(KEY); token = null; show(false); }
}

$('#login-form').onsubmit = async (e) => {
  e.preventDefault(); const b = $('#login-btn'); b.classList.add('busy'); $('#login-err').textContent = '';
  try {
    ({ token } = await api('/admin/login', { method: 'POST', body: { password: $('#pw').value } }));
    sessionStorage.setItem(KEY, token); $('#pw').value = ''; await start();
  } catch (err) { $('#login-err').textContent = err.message; $('#pw').select(); }
  finally { b.classList.remove('busy'); }
};

$('#site-form').onsubmit = async (e) => {
  e.preventDefault(); $('#save-err').textContent = '';
  const x = $('#x').value.trim(), ca = $('#ca').value.trim();
  if (xProblem(x) || caProblem(ca)) return ($('#save-err').textContent = 'Fix the field marked in red first.');
  const b = $('#save'); b.classList.add('busy');
  try {
    const s = await api('/admin/site', { method: 'POST', body: { x, ca }, token });
    fill(s); toast('Saved. Every page shows it now.');
  } catch (err) {
    if (err.code === 401) { sessionStorage.removeItem(KEY); token = null; show(false); $('#login-err').textContent = 'Your session ended. Sign in again, then save.'; }
    else $('#save-err').textContent = err.message;
  } finally { b.classList.remove('busy'); }
};

$('#logout').onclick = async () => {
  try { await api('/admin/logout', { method: 'POST', body: {}, token }); } catch {}
  sessionStorage.removeItem(KEY); token = null; show(false); toast('Signed out');
};

start();
