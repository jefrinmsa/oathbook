// Read-only Sepolia JSON-RPC for the static pages, spread over the public endpoints that allow browser calls (CORS)
// and 5,000-block log queries (checked 6 December). At most four requests are in flight, so a page never bursts an
// endpoint into rate limiting. A rate limit, server error or timeout rests that endpoint briefly and the request
// moves to the next, retrying with growing pauses, so a busy shared endpoint slows a page down instead of blanking it.
// Test hook: ?rpc=<loopback anvil> pins every read to that one URL, as before.
const query = new URLSearchParams(location.search);
const LOOPBACK = /^http:\/\/127\.0\.0\.1:\d+$/.test(query.get('rpc') ?? '') ? query.get('rpc') : null;
export const ENDPOINTS = LOOPBACK ? [LOOPBACK] : ['https://ethereum-sepolia-rpc.publicnode.com', 'https://sepolia.gateway.tenderly.co'];
const MAX_IN_FLIGHT = 4;
const ATTEMPTS = 6;
const restingUntil = new Map();
// Visitors start on different endpoints, so many judges at once do not all queue on the same one.
let next = Math.floor(Math.random() * ENDPOINTS.length);
let id = 0;
let inFlight = 0;
const waiting = [];
const BUSY = /rate limit|too many|exceeded|capacity|try again|timeout|throttl/i;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function slot(work) {
  if (inFlight >= MAX_IN_FLIGHT) await new Promise(resolve => waiting.push(resolve));
  inFlight++;
  try { return await work(); } finally { inFlight--; waiting.shift()?.(); }
}

function pick() {
  const now = Date.now();
  const order = ENDPOINTS.map((_, i) => ENDPOINTS[(next + i) % ENDPOINTS.length]);
  const ready = order.find(u => (restingUntil.get(u) ?? 0) <= now);
  if (ready) return { url: ready, wait: 0 };
  // Everything is resting: wait for whichever endpoint comes back first.
  const soonest = order.reduce((a, b) => ((restingUntil.get(a) ?? 0) <= (restingUntil.get(b) ?? 0) ? a : b));
  return { url: soonest, wait: Math.min(8_000, (restingUntil.get(soonest) ?? 0) - now) };
}

/** One JSON-RPC request; returns `result`, or throws the node's own error (a revert, a bad call) at once. */
export function rpcRequest(method, params, { timeout = 12_000 } = {}) {
  return slot(async () => {
    let lastError;
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const { url, wait } = pick();
      if (wait > 0) await sleep(wait);
      try {
        const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: AbortSignal.timeout(timeout) });
        if (response.status === 429 || response.status >= 500) throw Object.assign(Error(`HTTP ${response.status}`), { busy: true });
        const body = await response.json();
        if (body.error) {
          if (BUSY.test(body.error.message ?? '')) throw Object.assign(Error(body.error.message), { busy: true });
          throw Object.assign(Error(body.error.message), { final: true }); // a real answer (e.g. a revert): don't retry
        }
        next = ENDPOINTS.indexOf(url); // stay on an endpoint that answers
        return body.result;
      } catch (error) {
        if (error.final) throw error;
        lastError = error;
        restingUntil.set(url, Date.now() + 1_500 * 2 ** Math.min(attempt, 3)); // 1.5 s, 3 s, 6 s, 12 s
        next = (ENDPOINTS.indexOf(url) + 1) % ENDPOINTS.length;
      }
    }
    throw Error(`Sepolia RPC unavailable (${lastError?.message ?? 'no answer'}). Please retry in a moment.`);
  });
}
