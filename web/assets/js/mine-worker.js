// One mining thread: tries nonces on the header it was given, with the chain's own scrypt (N=4096, r=8, p=1).
// It reports how many tries it made every half second, and the whole header when one meets the target.
import { scrypt } from '@noble/hashes/scrypt.js';

let job = null, run = 0;
const hexToBytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
const toBig = (b) => b.reduce((v, x) => (v << 8n) | BigInt(x), 0n);

onmessage = ({ data }) => {
  if (data.stop) { job = null; run++; return; }
  job = { header: hexToBytes(data.header), target: BigInt('0x' + data.target), nonce: BigInt(data.start), step: BigInt(data.step) };
  loop(++run);
};

async function loop(me) {
  let tries = 0, last = performance.now();
  while (job && me === run) {
    const h = job.header;
    let v = job.nonce; for (let i = 116; i >= 109; i--) { h[i] = Number(v & 0xffn); v >>= 8n; }
    const hash = scrypt(h, h, { N: 4096, r: 8, p: 1, dkLen: 32 });
    tries++;
    if (toBig(hash) <= job.target) { postMessage({ found: Array.from(h, (x) => x.toString(16).padStart(2, '0')).join('') }); job = null; }
    else job.nonce += job.step;
    const now = performance.now();
    if (now - last > 500) { postMessage({ tries }); tries = 0; last = now; await new Promise((r) => setTimeout(r, 0)); } // let new work in
  }
  if (tries) postMessage({ tries });
}
