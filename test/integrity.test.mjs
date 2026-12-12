import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker.mjs';
import { createCoinGeckoClient } from '../src/clients/coingecko.mjs';
import { gradeCallAgainstPrice } from '../src/engine/brier.mjs';
import { runAutonomousTick } from '../src/cron/tick.mjs';
import { createKvStore } from '../src/storage/kv-store.mjs';

const pool = 'GjvW8JQSpKG5ogjyD3zozfaeJSShTajS5ZFrexT8L12k';
const expiry = 1796648400;
const mkClient = candles => createCoinGeckoClient({
  env: {}, cachesObj: null,
  fetchImpl: async () => Response.json({ data: { attributes: { ohlcv_list: candles } } })
});

test('a historical grade never borrows a future or stale candle', async () => {
  const sample = t => [t, 1, 1.2, 0.5, 1.1, 100];
  for (const t of [expiry + 60, expiry - 600]) {
    const row = await mkClient([sample(t)]).getPoolMinuteOhlcv(pool, expiry, null, null, { settlement: true });
    assert.equal(row, null);
  }
  const exact = await mkClient([sample(expiry)]).getPoolMinuteOhlcv(pool, expiry + 3, null, null, { settlement: true });
  assert.equal(exact.candleTimestampSec, expiry);
});

test('unresolved calls keep their original odds when only a later spot quote is available', async () => {
  const kvStore = createKvStore(null);
  const { arena, calibration } = await kvStore.loadAll();
  const now = new Date((expiry + 120) * 1000);
  const agentId = 'rwa-gap-hunter';
  calibration.agents[agentId].lastCallAt = now.toISOString();
  const draft = { id: 'pc_grade_01', agentId, status: 'OPEN', entryPriceUsd: 1,
    confidence: 0.75, direction: 'LONG', poolAddress: pool, expiresAt: new Date(expiry * 1000).toISOString() };
  await kvStore.saveTick({ arena, calls: [draft], calibration });
  const cgClient = { getPoolMinuteOhlcv: async () => ({ closePriceUsd: 2, candleTimestampSec: expiry + 120,
    ohlcvSource: 'geckoterminal-token-spot-fallback' }) };
  const result = await runAutonomousTick({ kvStore, agentId, cgClient, now, forceNewCall: false });
  assert.equal(result.calls[0].status, 'OPEN');
  assert.equal(result.calibration.agents[agentId].resolvedCalls, 0);
  assert.equal(result.tickSummary.resolveErrors.length, 1);
});

test('tiny prices retain positive precision and malformed predictions cannot score', () => {
  const call = { entryPriceUsd: 1e-10, direction: 'LONG', confidence: 0.7 };
  assert.equal(gradeCallAgainstPrice(call, 1.5e-10).exitPriceUsd, 1.5e-10);
  assert.throws(() => gradeCallAgainstPrice({ ...call, direction: 'SIDEWAYS' }, 1), /direction/i);
  assert.throws(() => gradeCallAgainstPrice({ ...call, confidence: 7 }, 1), /confidence/i);
});

test('the main page and HEAD enforce the same browser protections', async () => {
  const env = { ASSETS: { fetch: async () => new Response('<main></main>', {
    headers: { 'content-type': 'text/html' }
  }) } };
  for (const method of ['GET', 'HEAD']) {
    const res = await worker.fetch(new Request('https://local.test/', { method }), env, {});
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(res.headers.has('referrer-policy'));
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(res.headers.get('content-security-policy'), /script-src 'self'/);
    if (method === 'HEAD') assert.equal(await res.text(), '');
  }
});

test('invalid requests cannot run a cycle or silently change order size', async (t) => {
  let hits = 0;
  t.mock.method(globalThis, 'fetch', async () => { hits++; throw Error('Unexpected network'); });
  for (const body of ['{', '[]', 'false', 'null', '{"forceNewCall":42}', '{"agentId":false}']) {
    const res = await worker.fetch(new Request('https://local.test/api/tick', { method: 'POST', body }), {}, {});
    assert.equal(res.status, 400, body);
  }
  const { buildAndSimulateBackSwap } = await import('../src/solana/jupiter.mjs');
  for (const bad of [{ amountSol: -1 }, { amountSol: 3 }, { amountSol: true }, { amountSol: '0.1234567891' },
                     { slippageBps: 0 }, { slippageBps: -10 }, { slippageBps: '1e3' }, { userPublicKey: false }]) {
    await assert.rejects(buildAndSimulateBackSwap({ call: { direction: 'SHORT' }, ...bad }), /invalid/i);
  }
  assert.equal(hits, 0);
});

test('quote fetches keep atomic units exact, respect Retry-After and recover after expiry', async t => {
  const { getJupiterQuote } = await import('../src/solana/jupiter.mjs');
  const inputMint = 'So11111111111111111111111111111111111111112';
  const order = { inputMint, outputMint: pool, amountAtomic: '9007199254740993', slippageBps: 12 };
  let now = Date.now(), calls = 0;
  t.mock.method(Date, 'now', () => now);
  const fetchImpl = async url => {
    calls++;
    if (calls < 3) return new Response(null, { status: 429, headers: { 'Retry-After': calls === 1 ? '90' : new Date(now + 120000).toUTCString() } });
    const q = new URL(url).searchParams;
    return Response.json({ inputMint, outputMint: pool, inAmount: q.get('amount'), outAmount: '123', slippageBps: 12 });
  };
  const load = () => getJupiterQuote({ ...order, fetchImpl });
  await assert.rejects(load, err => err.retryAfterSec === 90);
  now += 30000;
  await assert.rejects(load, err => err.retryAfterSec === 60);
  assert.equal(calls, 2);
  now += 61000;
  const received = await load();
  assert.equal(received.inAmount, order.amountAtomic);
  assert.equal(received.priceImpactPct, null);
  assert.equal(calls, 3);
  for (const amountAtomic of ['1e9', 1.1, 0, -1, '18446744073709551616']) {
    await assert.rejects(getJupiterQuote({ ...order, amountAtomic, fetchImpl }));
  }
  assert.equal(calls, 3);
});

test('local preview runs the Worker without credentials and serves only public assets', async t => {
  const { startPreview } = await import('../src/local.mjs');
  const { origin, server } = await startPreview(0);
  t.after(() => server.close());
  const r = await fetch(origin);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await r.text(), /app\.js/);
  assert.equal((await fetch(origin + '/api/health')).status, 200);
  assert.equal((await fetch(origin + '/app.js')).status, 200);
  for (const path of ['/package.json', '/.env.example', '/src/worker.mjs', '/%2e%2e%2f.env']) {
    assert.equal((await fetch(origin + path)).status, 404);
  }
  const offsite = await fetch(origin + '/', { method: 'POST', headers: { Origin: 'https://unknown.invalid' } });
  assert.equal(offsite.status, 403);
});

test('asset-first responses and the Worker use identical browser protections', async () => {
  const { readFile } = await import('node:fs/promises');
  const lines = (await readFile(new URL('../public/_headers', import.meta.url), 'utf8')).trim().split(/\r?\n/);
  assert.equal(lines.shift(), '/*');
  const actual = new Map(lines.map(line => {
    const at = line.indexOf(':');
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
  }));
  const { headers } = await worker.fetch(new Request('https://local.test/api/health'), {}, {});
  for (const name of ['Content-Security-Policy', 'X-Frame-Options', 'Referrer-Policy', 'Permissions-Policy', 'X-Content-Type-Options']) {
    assert.equal(actual.get(name), headers.get(name), name);
  }
});
