// Checks both signatures of a payment, off the page's thread. Uses the same protocol code as the wallet and the node.
import { decodePayment, verifyPayment, fromHex } from './protocol.js';

onmessage = ({ data: { id, payment, network, keys } }) => {
  try {
    const t = performance.now(), p = decodePayment(fromHex(payment));
    const r = keys ? verifyPayment(network, p, fromHex(keys.lattice), fromHex(keys.hash)) : verifyPayment(network, p);
    postMessage({ id, ...r, ms: Math.round(performance.now() - t) });
  } catch (e) { postMessage({ id, error: e.message }); }
};
