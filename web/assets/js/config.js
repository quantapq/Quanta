// Brand and network settings. Change the name, ticker and links here: every page reads them.
export const BRAND = {
  domain: 'quantapq.xyz',
  name: 'Quanta',
  ticker: 'QNTA',
  unit: 'Q', // short symbol next to amounts
  tagline: 'The post-quantum blockchain',
  network: 'Testnet', // shown in tags: Devnet, Testnet, Mainnet (the node's own label wins once it answers)
  email: 'hello@quantapq.xyz',
  x: 'https://x.com/quanta_pq', // fallback; the admin panel's value wins
  github: 'https://github.com/quantapq/Quanta', // the code
};

// Where the node's API answers. Empty = the same site (the dev server serves both). For a separate node:
// 'https://node.example.com'
export const API_BASE = '';

// $QNTA launches as a token on Robinhood Chain, before the bridge to Quanta's own chain.
// The contract address (CA) and the X link are set in the admin panel (/admin/); these are only the fallbacks
// for when the node can't be reached.
export const TOKEN = { address: '', chain: 'Robinhood Chain' };

// The two overlapping rings: two signatures, two kinds of maths, one payment.
export const MARK = `<svg viewBox="0 0 48 32" fill="none" aria-hidden="true"><circle cx="16" cy="16" r="11.5" stroke="currentColor" stroke-width="5"/><circle cx="32" cy="16" r="11.5" stroke="currentColor" stroke-width="5"/></svg>`;
