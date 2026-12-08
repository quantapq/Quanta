// Quanta protocol, version 1. One module for the browser (wallet, miner, proof) and the dev server.
// Every payment carries two post-quantum signatures: ML-DSA-65 (FIPS 204) and SLH-DSA-SHA2-128s (FIPS 205).
// All numbers are unsigned big-endian. 1 QNTA = 100,000,000 units.
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { scrypt } from '@noble/hashes/scrypt.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';

export const COIN = 100_000_000n;
export const SIZES = { latticeKey: 1952, hashKey: 32, latticeSig: 3309, hashSig: 7856 };
export const SIG_BYTES = SIZES.latticeSig + SIZES.hashSig; // 11,165
export const HEADER_SIZE = 117;
export const SCRYPT = { N: 4096, r: 8, p: 1, dkLen: 32 };
// version -> signed size. 1 carries both public keys, 2 names its sender (keys already on chain)
export const SIGNED_SIZE = { 1: 2045, 2: 93 };
export const SIZE = { 1: 2045 + SIG_BYTES, 2: 93 + SIG_BYTES };
export const FEE_PER_KB = 10_000n; // units per 1,000 bytes
export const minFee = (version) => (BigInt(SIZE[version]) * FEE_PER_KB + 999n) / 1000n;

// ---- bytes
const enc = new TextEncoder();
export const text = (s) => enc.encode(s);
export const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
export const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const fromHex = (h, size) => {
  const s = h.startsWith('0x') ? h.slice(2) : h;
  if (!/^([0-9a-f]{2})*$/.test(s)) throw new Error('Not lowercase hex.');
  if (size !== undefined && s.length !== size * 2) throw new Error(`Expected ${size} bytes.`);
  return Uint8Array.from(s.match(/../g) ?? [], (x) => parseInt(x, 16));
};
export const fromNumber = (n, size) => {
  let v = BigInt(n);
  const out = new Uint8Array(size);
  for (let i = size - 1; i >= 0; i--) { out[i] = Number(v & 0xffn); v >>= 8n; }
  if (v) throw new Error('Number too big for its field.');
  return out;
};
export const toNumber = (b) => b.reduce((v, x) => (v << 8n) | BigInt(x), 0n);
export const equal = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

// ---- amounts
export const formatCoins = (units, digits = 8) => {
  const n = BigInt(units), whole = n / COIN, part = String(n % COIN).padStart(8, '0').slice(0, digits).replace(/0+$/, '');
  return whole.toLocaleString('en') + (part ? '.' + part : '');
};
export const parseCoins = (s) => {
  const m = String(s).trim().match(/^(\d+)(?:\.(\d{1,8}))?$/);
  if (!m) throw new Error('Write the amount as a number, with at most 8 decimals.');
  return BigInt(m[1]) * COIN + BigInt((m[2] ?? '').padEnd(8, '0'));
};

// ---- addresses: 0x + 64 hex, the SHA-256 fingerprint of an account's first pair of public keys
export const ADDRESS = /^0x[0-9a-f]{64}$/;
export const addressOf = (latticeKey, hashKey) => '0x' + toHex(sha256(concat(text('Quanta address v1\n'), latticeKey, hashKey)));
export function addressProblem(raw) {
  const a = String(raw ?? '').trim();
  if (!a) return 'Paste a Quanta address.';
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return 'That looks like a Robinhood Chain address, such as the $QNTA contract. A Quanta address is longer: 0x and 64 characters.';
  if (!a.startsWith('0x')) return 'A Quanta address starts with 0x.';
  if (/[^0-9a-fA-F]/.test(a.slice(2))) return 'Only 0–9 and a–f may follow the 0x.';
  if (a.length !== 66) return `This has ${a.length - 2} characters after 0x. A Quanta address has 64.`;
  return '';
}

// ---- keys
// 24 words = 256 random bits + 8 check bits. Both key pairs come from them by hashing alone.
export function keysFromEntropy(entropy, account = 0, generation = 0) {
  const tag = (kind) => text(`Quanta keys v1\n${account ? `account ${account}\n` : ''}${kind}\n`);
  const g = fromNumber(generation, 4);
  const latticeSeed = sha512(concat(tag('ML-DSA-65'), g, entropy)).slice(0, 32);
  const hashSeed = sha512(concat(tag('SLH-DSA-128s'), g, entropy)).slice(0, 48);
  const lattice = ml_dsa65.keygen(latticeSeed), hash = slh_dsa_sha2_128s.keygen(hashSeed);
  return {
    lattice: { publicKey: lattice.publicKey, secretKey: lattice.secretKey },
    hash: { publicKey: hash.publicKey, secretKey: hash.secretKey },
    address: addressOf(lattice.publicKey, hash.publicKey),
  };
}
export const randomKeys = () => keysFromEntropy(crypto.getRandomValues(new Uint8Array(32)));

// ---- payments
const LABEL = 'Quanta payment v1';
export const messageOf = (network, signed) => concat(text(`${LABEL}\n${network.name}\n`), fromHex(network.genesis, 32), signed);

export function encodeSigned({ version, keys, from, to, amount, fee, counter, expires = 0 }) {
  const tail = concat(fromHex(to, 32), fromNumber(amount, 8), fromNumber(fee, 8), fromNumber(counter, 8), fromNumber(expires, 4));
  if (version === 1) return concat(Uint8Array.of(1), keys.lattice.publicKey, keys.hash.publicKey, tail);
  if (version === 2) return concat(Uint8Array.of(2), fromHex(from, 32), tail);
  throw new Error('Unknown payment version.');
}

// Signs with both keys. ML-DSA is quick; SLH-DSA-128s takes a second or more in a browser.
export function signPayment(network, fields, keys) {
  const signed = encodeSigned({ ...fields, keys });
  const message = messageOf(network, signed);
  const latticeSig = ml_dsa65.sign(message, keys.lattice.secretKey);
  const hashSig = slh_dsa_sha2_128s.sign(message, keys.hash.secretKey);
  return concat(signed, latticeSig, hashSig);
}

export function decodePayment(bytes) {
  const version = bytes[0];
  if (!SIZE[version] || bytes.length !== SIZE[version]) throw new Error('A payment has the wrong size for its version.');
  const s = SIGNED_SIZE[version];
  let at = 1;
  const take = (n) => bytes.slice(at, (at += n));
  const p = { version, size: bytes.length };
  if (version === 1) {
    p.latticeKey = take(SIZES.latticeKey); p.hashKey = take(SIZES.hashKey);
    p.from = addressOf(p.latticeKey, p.hashKey);
  } else p.from = '0x' + toHex(take(32));
  p.to = '0x' + toHex(take(32));
  p.amount = toNumber(take(8)); p.fee = toNumber(take(8)); p.counter = toNumber(take(8)); p.expires = Number(toNumber(take(4)));
  p.signed = bytes.slice(0, s);
  p.latticeSig = bytes.slice(s, s + SIZES.latticeSig);
  p.hashSig = bytes.slice(s + SIZES.latticeSig);
  if (p.amount <= 0n) throw new Error('A payment must move more than zero.');
  return p;
}

export const paymentId = (network, signed) => toHex(sha256(messageOf(network, signed)));

// Both checks, reported separately so a page can show "1 of 2".
export function verifyPayment(network, p, latticeKey = p.latticeKey, hashKey = p.hashKey) {
  const message = messageOf(network, p.signed);
  let lattice = false, hash = false;
  try { lattice = ml_dsa65.verify(p.latticeSig, message, latticeKey); } catch {}
  try { hash = slh_dsa_sha2_128s.verify(p.hashSig, message, hashKey); } catch {}
  return { lattice, hash, ok: lattice && hash };
}

// ---- blocks
export function encodeHeader({ height, prev, paymentsHash, miner, time, nonce }) {
  return concat(Uint8Array.of(1), fromNumber(height, 4), fromHex(prev, 32), fromHex(paymentsHash, 32), fromHex(miner, 32), fromNumber(time, 8), fromNumber(nonce, 8));
}
export function decodeHeader(h) {
  if (h.length !== HEADER_SIZE || h[0] !== 1) throw new Error('A header is 117 bytes, version 1.');
  return {
    height: Number(toNumber(h.slice(1, 5))), prev: toHex(h.slice(5, 37)), paymentsHash: toHex(h.slice(37, 69)),
    miner: '0x' + toHex(h.slice(69, 101)), time: Number(toNumber(h.slice(101, 109))), nonce: toNumber(h.slice(109, 117)),
  };
}
export const blockId = (header) => toHex(sha256(concat(text('Quanta block v1\n'), header)));
export const paymentsHashOf = (payments) => toHex(sha256(concat(text('Quanta block payments v1\n'), ...payments)));
export const powHash = (header) => scrypt(header, header, SCRYPT);
export const meetsTarget = (hash, target) => toNumber(hash) <= target;
