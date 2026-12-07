/**
 * ProofCall Engine Verification Suite (Zero external deps — node:assert/strict)
 * 1. Brier / EMA / Grading / Leaderboard / KV Store unit tests
 * 2. Mock-fetch deterministic full Cron tick (Phase A resolve + A2 backfill + B 5-step + C commit + Analyst->Public fallback)
 * 3. LIVE Public/GeckoTerminal network test across all 3 autonomous agents + live 1m OHLCV check
 */
import assert from 'node:assert/strict';
import {
  BUDGET_LIMITS,
  CANONICAL_MINTS,
  KV_KEYS,
  createInitialCalibrationState,
  isValidSolanaBase58,
  validateCallRecord,
} from '../src/contracts/schema.mjs';
import {
  applyResolutionToCalibration,
  computeBrierScore,
  gradeCallAgainstPrice,
  rankAgents,
  recordNewCallInCalibration,
  updateEmaWeight,
} from '../src/engine/brier.mjs';
import { createCoinGeckoClient } from '../src/clients/coingecko.mjs';
import { createKvStore } from '../src/storage/kv-store.mjs';
import { runAutonomousTick } from '../src/cron/tick.mjs';

let passed = 0;

async function test(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    passed += 1;
    console.log(`PASS [${Date.now() - t0}ms] ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
    throw err;
  }
}

function jsonResponse(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

// ============================================================================
// 1. Unit Tests: Brier, EMA, Grading, Calibration, Leaderboard, KV Store
// ============================================================================
await test('Brier score & EMA weight math + clamping [0.15, 0.65]', async () => {
  assert.equal(computeBrierScore(0.8, 1), 0.04);
  assert.equal(computeBrierScore(0.8, 0), 0.64);
  assert.equal(computeBrierScore(0.5, 1), 0.25);
  assert.equal(computeBrierScore(0.5, 0), 0.25);
  assert.equal(computeBrierScore(1, 1), 0);
  assert.equal(computeBrierScore(0, 1), 1);

  // Neutral Brier (0.25) keeps weight unchanged
  assert.equal(updateEmaWeight(0.36, 0.25), 0.36);

  // Winning call (brier < 0.25) increases weight; losing call decreases weight
  const up = updateEmaWeight(0.36, 0.04, 0.35, 0.15, 0.65);
  const down = updateEmaWeight(0.36, 0.64, 0.35, 0.15, 0.65);
  assert.ok(up > 0.36 && up <= 0.65, `Expected up > 0.36, got ${up}`);
  assert.ok(down < 0.36 && down >= 0.15, `Expected down < 0.36, got ${down}`);

  // Hard clamp boundaries [0.15, 0.65]
  let wHigh = 0.6;
  let wLow = 0.2;
  for (let i = 0; i < 40; i += 1) {
    wHigh = updateEmaWeight(wHigh, 0.0, 0.35, 0.15, 0.65);
    wLow = updateEmaWeight(wLow, 1.0, 0.35, 0.15, 0.65);
  }
  assert.equal(wHigh, 0.65);
  assert.equal(wLow, 0.15);
});

await test('gradeCallAgainstPrice covers LONG WIN/LOSS & SHORT WIN/LOSS', async () => {
  const longCall = {
    id: 'c1',
    agentId: 'rwa-gap-hunter',
    direction: 'LONG',
    entryPriceUsd: 100,
    confidence: 0.75,
    poolAddress: '49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6',
  };
  const longWin = gradeCallAgainstPrice(longCall, 102.5, {
    resolvedAt: '2026-12-07T16:00:00.000Z',
    ohlcvSource: 'geckoterminal-ohlcv-1m',
    candleTimestampSec: 1796659200,
  });
  assert.equal(longWin.outcome, 'WIN');
  assert.equal(longWin.outcomeBinary, 1);
  assert.equal(longWin.returnBps, 250);
  assert.equal(longWin.brierScore, computeBrierScore(0.75, 1));
  assert.equal(longWin.ohlcvCandleTimestamp, 1796659200);

  const longLoss = gradeCallAgainstPrice(longCall, 98.0);
  assert.equal(longLoss.outcome, 'LOSS');
  assert.equal(longLoss.outcomeBinary, 0);
  assert.equal(longLoss.returnBps, -200);
  assert.equal(longLoss.brierScore, computeBrierScore(0.75, 0));

  const shortCall = { ...longCall, id: 'c2', direction: 'SHORT' };
  const shortWin = gradeCallAgainstPrice(shortCall, 97.5);
  assert.equal(shortWin.outcome, 'WIN');
  assert.equal(shortWin.outcomeBinary, 1);
  assert.equal(shortWin.returnBps, -250);
  assert.equal(shortWin.directionalReturnBps, 250);

  const shortLoss = gradeCallAgainstPrice(shortCall, 101.0);
  assert.equal(shortLoss.outcome, 'LOSS');
  assert.equal(shortLoss.outcomeBinary, 0);
  assert.equal(shortLoss.returnBps, 100);
  assert.equal(shortLoss.directionalReturnBps, -100);
});

await test('applyResolutionToCalibration, emaHistory cap (24), and rankAgents', async () => {
  const cal = createInitialCalibrationState();
  const rwaCall = { id: 'r1', agentId: 'rwa-gap-hunter', createdAt: '2026-12-07T10:00:00Z' };
  const smsCall = { id: 's1', agentId: 'smart-money-shadow', createdAt: '2026-12-07T10:00:00Z' };

  recordNewCallInCalibration(cal, rwaCall);
  recordNewCallInCalibration(cal, smsCall);

  applyResolutionToCalibration(cal, rwaCall, {
    outcome: 'WIN',
    brierScore: 0.04,
    resolvedAt: '2026-12-07T14:00:00Z',
  });
  applyResolutionToCalibration(cal, smsCall, {
    outcome: 'LOSS',
    brierScore: 0.5625,
    resolvedAt: '2026-12-07T14:00:00Z',
  });

  assert.equal(cal.agents['rwa-gap-hunter'].wins, 1);
  assert.equal(cal.agents['rwa-gap-hunter'].avgBrier, 0.04);
  assert.equal(cal.agents['smart-money-shadow'].losses, 1);
  assert.equal(cal.agents['smart-money-shadow'].avgBrier, 0.5625);

  const board = rankAgents(cal);
  assert.equal(board[0].agentId, 'rwa-gap-hunter');
  assert.equal(board[0].rank, 1);
  assert.equal(board[1].agentId, 'smart-money-shadow');
  assert.equal(board[2].agentId, 'narrative-contrarian');

  // Stress emaHistory cap at 24 points
  for (let i = 0; i < 30; i += 1) {
    applyResolutionToCalibration(cal, { id: `r_${i}`, agentId: 'rwa-gap-hunter' }, {
      outcome: 'WIN',
      brierScore: 0.09,
      resolvedAt: `2026-12-07T15:${String(i).padStart(2, '0')}:00Z`,
    });
  }
  assert.ok(cal.agents['rwa-gap-hunter'].emaHistory.length <= 24);
});

await test('KV store enforces strictly 3 keys, 60-call trim, and 1-write crowd action', async () => {
  const writtenKeys = new Set();
  const rawStore = new Map();
  const mockKvBinding = {
    async get(key, type) {
      const val = rawStore.get(key);
      if (val === undefined) return null;
      return type === 'json' ? JSON.parse(val) : val;
    },
    async put(key, val) {
      writtenKeys.add(key);
      rawStore.set(key, val);
    },
  };

  const kv = createKvStore(mockKvBinding);
  const { arena, calibration } = await kv.loadAll();
  const manyCalls = Array.from({ length: 75 }, (_, i) => ({
    id: `call_${i}`,
    crowd: { backs: 0, fades: 0, backVolumeUsd: 0, fadeCount: 0, lastActionAt: null },
  }));

  await kv.saveTick({ arena, calls: manyCalls, calibration });
  assert.equal(kv.getWriteCount(), 3);
  assert.deepEqual([...writtenKeys].sort(), Object.values(KV_KEYS).sort());

  const reloaded = await kv.loadAll();
  assert.equal(reloaded.calls.length, BUDGET_LIMITS.maxCallsStored);

  kv.resetWriteCount();
  const updated = await kv.recordCrowdAction('call_0', 'back', 25.5);
  assert.equal(kv.getWriteCount(), 1);
  assert.equal(updated.crowd.backs, 1);
  assert.equal(updated.crowd.backVolumeUsd, 25.5);

  const faded = await kv.recordCrowdAction('call_0', 'fade');
  assert.equal(kv.getWriteCount(), 2);
  assert.equal(faded.crowd.fades, 1);
  assert.equal(faded.crowd.fadeCount, 1);

  const missing = await kv.recordCrowdAction('does_not_exist', 'back', 10);
  assert.equal(missing, null);
  assert.equal(kv.getWriteCount(), 2); // 0 writes for missing call
});

// ============================================================================
// 2. Mock-Fetch Deterministic Full Cron Tick + Analyst Fallback Test
// ============================================================================
await test('Deterministic full tick: Phase A resolve + A2 backfill + B 5-step + C commit + Analyst 401 fallback', async () => {
  const kvStore = createKvStore(null);
  const { arena, calibration } = await kvStore.loadAll();

  const expiredOpenCall = {
    id: 'pc_expired_001',
    agentId: 'smart-money-shadow',
    symbol: 'AVA',
    mint: 'DKu9kykSfbN5LBfFXtNNDPaX35o4Fv6vJ9FKk7pZpump',
    poolAddress: 'GjvW8JQSpKG5ogjyD3zozfaeJSShTajS5ZFrexT8L12k',
    direction: 'LONG',
    horizonMinutes: 60,
    confidence: 0.72,
    entryPriceUsd: 0.0075,
    gapBps: 85,
    status: 'OPEN',
    createdAt: '2026-12-07T12:00:00.000Z',
    expiresAt: '2026-12-07T13:00:00.000Z',
    evidenceHash: 'a'.repeat(64),
    commitmentPayload: 'PROOFCALL|v1|COMMIT|pc_expired_001|smart-money-|AVA|LONG|0.007500|0.72|aaaaaaaaaaaaaaaa',
    commitProof: {
      onchainStatus: 'SIGNED_AWAITING_DEVNET_FAUCET',
      signature: null,
    },
    steps: [1, 2, 3, 4, 5].map((n) => ({
      step: n,
      endpoint: 'mock',
      status: 'OK',
      fetchedAt: '2026-12-07T12:00:00.000Z',
    })),
    crowd: { backs: 0, fades: 0, backVolumeUsd: 0, fadeCount: 0, lastActionAt: null },
  };
  recordNewCallInCalibration(calibration, expiredOpenCall);
  await kvStore.saveTick({ arena, calls: [expiredOpenCall], calibration });
  kvStore.resetWriteCount();

  // Mock fetch that returns 401 on pro-api.coingecko.com (testing automatic Analyst -> Public fallback)
  // and realistic JSON payloads on GeckoTerminal / CoinGecko public endpoints
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.startsWith('https://pro-api.coingecko.com/')) {
      return jsonResponse({ error: 'Invalid API key' }, 401);
    }
    if (u.includes('/ohlcv/minute')) {
      return jsonResponse({
        data: {
          attributes: {
            ohlcv_list: [
              [1796648400, 0.0075, 0.0082, 0.0074, 0.0081, 45000],
              [1796648340, 0.0074, 0.0076, 0.0073, 0.0075, 32000],
            ],
          },
        },
      });
    }
    if (u.includes('/tokens/multi/')) {
      return jsonResponse({
        data: CANONICAL_MINTS.RWA_XSTOCKS.map((x, idx) => ({
          id: `solana_${x.mint}`,
          type: 'token',
          attributes: {
            address: x.mint,
            name: x.name,
            symbol: x.symbol,
            price_usd: String(131.5 + idx * 50),
            total_reserve_in_usd: String(2_500_000 + idx * 300_000),
            volume_usd: { h24: String(5_000_000) },
          },
          relationships: {
            top_pools: {
              data: [{ id: `solana_49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw${idx + 1}`, type: 'pool' }],
            },
          },
        })),
        included: CANONICAL_MINTS.RWA_XSTOCKS.map((x, idx) => ({
          id: `solana_49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw${idx + 1}`,
          type: 'pool',
          attributes: {
            address: `49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw${idx + 1}`,
            name: `${x.symbol} / USDC`,
            base_token_price_usd: String(131.5 + idx * 50),
            reserve_in_usd: String(2_500_000 + idx * 300_000),
            volume_usd: { h24: String(5_000_000) },
            price_change_percentage: { h1: '-0.8', h24: '-4.2' },
            transactions: { h1: { buys: 120, sells: 90 }, h24: { buys: 2100, sells: 1900 } },
          },
        })),
      });
    }
    if (u.includes('/simple/price')) {
      return jsonResponse({
        'nvidia-xstock': { usd: 130.1, usd_24h_change: -4.1 },
        'tesla-xstock': { usd: 181.2, usd_24h_change: -1.2 },
        'gold-xstock': { usd: 231.5, usd_24h_change: 0.2 },
        'apple-xstock': { usd: 281.4, usd_24h_change: 0.4 },
      });
    }
    if (u.includes('/pools?page=1')) {
      return jsonResponse({
        data: [
          {
            id: 'solana_49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw1',
            attributes: {
              address: '49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw1',
              name: 'NVDAx / USDC',
              token_price_usd: '131.5',
              reserve_in_usd: '2500000',
              volume_usd: { h24: '5000000' },
              price_change_percentage: { h1: '-0.8', h24: '-4.2' },
              transactions: { h1: { buys: 120, sells: 90 } },
            },
          },
        ],
      });
    }
    if (u.includes('/search/trending')) {
      return jsonResponse({
        coins: [
          {
            item: {
              id: 'solana',
              slug: 'solana',
              name: 'Solana',
              symbol: 'SOL',
              score: 0,
              data: { price: 61.2, price_change_percentage_24h: { usd: 4.5 } },
            },
          },
        ],
        categories: [
          {
            name: 'Real World Assets',
            slug: 'real-world-assets-rwa',
            data: { market_cap_change_percentage_24h: { usd: 3.2 } },
          },
        ],
      });
    }
    return jsonResponse({}, 404);
  };

  const cgClient = createCoinGeckoClient({
    env: { COINGECKO_API_KEY: 'invalid-test-key' },
    cachesObj: null,
    fetchImpl: mockFetch,
    retryDelayMs: 1,
  });

  const stampMemoFn = async ({ memoText, kind }) => ({
    memoText,
    onchainStatus: 'CONFIRMED_ONCHAIN',
    signature: `mockSig_${kind}_1234567890`,
    explorerUrl: `https://explorer.solana.com/tx/mockSig_${kind}_1234567890?cluster=devnet`,
    signerPublicKey: 'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS',
    balanceLamports: 1_000_000_000,
    stampedAt: '2026-12-07T14:00:00.000Z',
  });
  stampMemoFn.tryBroadcastIfFunded = async () => ({
    onchainStatus: 'CONFIRMED_ONCHAIN',
    signature: 'mockBackfillSig_999',
    signerPublicKey: 'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS',
    balanceLamports: 1_000_000_000,
  });

  const jupiterQuoteFn = async () => ({
    executionPriceUsd: 131.42,
    priceImpactPct: '0.0005',
    endpoint: 'https://api.jup.ag/swap/v1/quote',
    fetchedAt: '2026-12-07T14:00:00.000Z',
  });

  const result = await runAutonomousTick({
    env: {},
    kvStore,
    cgClient,
    stampMemoFn,
    jupiterQuoteFn,
    forceNewCall: true,
    now: new Date('2026-12-07T14:00:00.000Z'),
  });

  assert.equal(cgClient.getTierMode(), 'PUBLIC_FALLBACK');
  assert.equal(result.resolvedCalls.length, 1);
  assert.equal(result.resolvedCalls[0].status, 'RESOLVED');
  assert.equal(result.resolvedCalls[0].resolution.outcome, 'WIN');
  assert.equal(result.resolvedCalls[0].resolution.returnBps, 800);
  assert.equal(result.tickSummary.rebroadcastCount, 1);

  assert.ok(result.newCall, 'Expected newCall');
  const check = validateCallRecord(result.newCall);
  assert.equal(check.valid, true, `validateCallRecord errors: ${check.errors.join(', ')}`);
  assert.equal(result.newCall.agentId, 'rwa-gap-hunter');
  assert.equal(result.newCall.steps.length, 5);
  assert.equal(result.newCall.steps[2].status, 'OK'); // Jupiter quote applied!
  assert.equal(result.newCall.direction, 'SHORT'); // +101 bps DEX premium -> mean-revert SHORT
  assert.ok(result.newCall.commitmentPayload.startsWith('PROOFCALL|v1|COMMIT|'));
  assert.equal(result.newCall.commitProof.onchainStatus, 'CONFIRMED_ONCHAIN');

  assert.ok(result.tickSummary.kvWritesUsed <= BUDGET_LIMITS.maxKvWritesPerTick);
  assert.equal(result.tickSummary.kvWritesUsed, 3);
  assert.ok(
    result.tickSummary.subrequestsUsed <= BUDGET_LIMITS.maxSubrequestsPerTick,
    `Subrequests exceeded budget: ${result.tickSummary.subrequestsUsed}`
  );
  assert.equal(result.heroCall.id, result.newCall.id);
  assert.equal(result.arena.devnetSigner.publicKey, 'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS');
});

// ============================================================================
// 3. LIVE Public/GeckoTerminal Network Test Across All 3 Agents + Live OHLCV
// ============================================================================
await test('LIVE Public/GeckoTerminal network test: all 3 agents + live OHLCV', async () => {
  const kvStore = createKvStore(null);
  const cgClient = createCoinGeckoClient({ env: {}, cachesObj: null });

  const agentOrder = ['rwa-gap-hunter', 'smart-money-shadow', 'narrative-contrarian'];
  const liveSummary = [];

  for (const agentId of agentOrder) {
    kvStore.resetWriteCount();
    const tick = await runAutonomousTick({
      env: {},
      kvStore,
      cgClient,
      agentId,
      forceNewCall: true,
      now: new Date(),
    });

    const call = tick.newCall;
    assert.ok(call, `Expected live call from ${agentId}`);
    const validation = validateCallRecord(call);
    assert.equal(
      validation.valid,
      true,
      `Live call validation failed for ${agentId}: ${validation.errors.join(', ')}`
    );
    assert.ok(call.entryPriceUsd > 0, `entryPriceUsd must be > 0 for ${agentId}`);
    assert.equal(call.steps.length, 5, `Must have 5 steps for ${agentId}`);
    assert.equal(isValidSolanaBase58(call.mint), true, `Invalid Solana mint for ${agentId}: ${call.mint}`);
    assert.equal(
      isValidSolanaBase58(call.poolAddress),
      true,
      `Invalid Solana poolAddress for ${agentId}: ${call.poolAddress}`
    );
    assert.match(call.evidenceHash, /^[a-f0-9]{64}$/);
    assert.ok(call.commitmentPayload.startsWith('PROOFCALL|v1|COMMIT|'));
    assert.ok(
      tick.tickSummary.subrequestsUsed <= BUDGET_LIMITS.maxSubrequestsPerTick,
      `${agentId} subrequests=${tick.tickSummary.subrequestsUsed} > ${BUDGET_LIMITS.maxSubrequestsPerTick}`
    );
    assert.ok(
      tick.tickSummary.kvWritesUsed <= BUDGET_LIMITS.maxKvWritesPerTick,
      `${agentId} kvWrites=${tick.tickSummary.kvWritesUsed} > ${BUDGET_LIMITS.maxKvWritesPerTick}`
    );

    liveSummary.push({
      agentId,
      symbol: call.symbol,
      mint: call.mint,
      coingeckoId: call.coingeckoId,
      direction: call.direction,
      entryPriceUsd: call.entryPriceUsd,
      confidence: call.confidence,
      gapBps: call.gapBps,
      poolAddress: call.poolAddress,
      subrequests: tick.tickSummary.subrequestsUsed,
      kvWrites: tick.tickSummary.kvWritesUsed,
      thesis: call.thesis,
    });
  }

  // Also verify live 1m OHLCV grading on the first live call's pool
  const sampleRow = liveSummary[0];
  const ohlcv = await cgClient.getPoolMinuteOhlcv(
    sampleRow.poolAddress,
    Math.floor(Date.now() / 1000),
    sampleRow.mint,
    sampleRow.coingeckoId
  );
  assert.ok(ohlcv.closePriceUsd > 0, 'Live OHLCV closePriceUsd must be > 0');
  assert.ok(ohlcv.candles.length >= 1, 'Live OHLCV must return at least 1 candle');

  console.log('\n--- LIVE AGENT TELEMETRY ---');
  for (const row of liveSummary) {
    console.log(
      `[${row.agentId}] ${row.direction} ${row.symbol} @ $${row.entryPriceUsd} (conf=${row.confidence}, gapBps=${row.gapBps}) | subreq=${row.subrequests}, kvWrites=${row.kvWrites}`
    );
    console.log(`   thesis: ${row.thesis}`);
  }
  console.log(
    `[LIVE OHLCV] pool=${sampleRow.poolAddress} source=${ohlcv.ohlcvSource} close=$${ohlcv.closePriceUsd} candles=${ohlcv.candles.length} totalLiveSubrequests=${cgClient.getSubrequestCount()}`
  );
});

console.log(`\nALL ENGINE TESTS PASSED (${passed} suites).`);
