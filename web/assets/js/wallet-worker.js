// The key worker. The 24-word secret and both secret keys live here and nowhere else: the page only ever gets
// the address, the 24 words when they're being written down, the locked file, and signed payments.
// 'wipe' zeroes everything, and the page ends the worker when it locks.
import { entropyToMnemonic, mnemonicToEntropy, validateMnemonic } from '@scure/bip39/index.js';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { keysFromEntropy, signPayment, toHex, fromHex } from './protocol.js';

const KDF = { N: 2 ** 16, r: 8, p: 1, dkLen: 32 }; // ~64 MB and a second or two: each password guess is slow
let entropy = null, keys = null;

function wipe() {
  entropy?.fill(0); entropy = null;
  if (keys) { keys.lattice.secretKey.fill(0); keys.hash.secretKey.fill(0); keys = null; }
}
const set = (e) => { wipe(); entropy = e; keys = keysFromEntropy(entropy); return { address: keys.address }; };
const tidyWords = (text) => text.toLowerCase().replace(/[^a-z\s]/g, ' ').trim().split(/\s+/)
  .map((w) => (w.length >= 4 ? wordlist.find((x) => x.startsWith(w.slice(0, 4)) && (w.length === 4 || x === w)) ?? w : w)).join(' ');

async function keyFrom(password, salt, kdf = KDF) {
  const raw = await scryptAsync(new TextEncoder().encode(password.normalize('NFKC')), salt, { ...kdf, asyncTick: 20 });
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}
async function lock(password, address) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(address) }, await keyFrom(password, salt), entropy));
  return { version: 1, kind: 'quanta-wallet', address, kdf: { name: 'scrypt', N: KDF.N, r: KDF.r, p: KDF.p }, salt: toHex(salt), iv: toHex(iv), data: toHex(data), created: new Date().toISOString() };
}
async function open(file, password) {
  let plain;
  try {
    const key = await keyFrom(password, fromHex(file.salt), { N: file.kdf.N, r: file.kdf.r, p: file.kdf.p, dkLen: 32 });
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromHex(file.iv), additionalData: new TextEncoder().encode(file.address) }, key, fromHex(file.data)));
  } catch { throw new Error('That password doesn’t open this wallet.'); }
  return plain;
}

const jobs = {
  // A new wallet: 32 random bytes, shown as 24 words. Keys are made at once, while the words are written down.
  create() { const r = set(crypto.getRandomValues(new Uint8Array(32))); return { ...r, words: entropyToMnemonic(entropy, wordlist).split(' ') }; },
  restore({ words }) {
    const text = tidyWords(words), count = text.split(' ').length;
    if (count !== 24) throw new Error(`That’s ${count} word${count === 1 ? '' : 's'}. The backup is 24.`);
    const bad = text.split(' ').filter((w) => !wordlist.includes(w));
    if (bad.length) throw new Error(`Not on the word list: ${bad.slice(0, 3).join(', ')}${bad.length > 3 ? '…' : ''}. Check the spelling.`);
    if (!validateMnemonic(text, wordlist)) throw new Error('These words don’t check out: one is wrong or out of order.');
    return set(mnemonicToEntropy(text, wordlist));
  },
  async lockFile({ password }) { if (!entropy) throw new Error('No wallet is open.'); return lock(password, keys.address); },
  async unlock({ file, password }) { const e = await open(file, password); const r = set(e); if (r.address !== file.address) { wipe(); throw new Error('This file is damaged.'); } return r; },
  async reveal({ file, password }) { const e = await open(file, password); const words = entropyToMnemonic(e, wordlist).split(' '); e.fill(0); return { words }; },
  sign({ network, fields }) {
    if (!keys) throw new Error('The wallet is locked.');
    const t = performance.now();
    const bytes = signPayment(network, { ...fields, from: keys.address, amount: BigInt(fields.amount), fee: BigInt(fields.fee), counter: BigInt(fields.counter) }, keys);
    return { payment: toHex(bytes), ms: Math.round(performance.now() - t) };
  },
  wipe() { wipe(); return {}; },
};

onmessage = async ({ data: { id, job, args } }) => {
  try { postMessage({ id, answer: await jobs[job](args ?? {}) }); }
  catch (e) { postMessage({ id, error: e.message || String(e) }); }
};
