/**
 * ProofCall Shared Contracts & SSOT Schema (Phase 0 Frozen)
 * All W1/W2/W3 modules import constants, canonical mints, KV keys, and helpers from here.
 */

export const APP_META = Object.freeze({
  name: 'ProofCall',
  version: '1.0.0',
  tagline: 'Autonomous Pre-Move Solana Prediction Arena',
  attribution: Object.freeze({
    text: 'Data powered by CoinGecko',
    url: 'https://www.coingecko.com/en/api',
  }),
});

export const KV_KEYS = Object.freeze({
  ARENA: 'state:arena',
  CALLS: 'state:calls',
  CALIBRATION: 'state:calibration',
});

export const BUDGET_LIMITS = Object.freeze({
  maxKvWritesPerTick: 3,
  maxSubrequestsPerTick: 22,
  cacheTtlSeconds: 120,
  maxCallsStored: 60,
  cronSchedule: '*/15 * * * *',
  ticksPerDay: 96,
  dailyKvWritesEstimate: 288,
  freeKvDailyLimit: 1000,
});

export const SOLANA_NETWORKS = Object.freeze({
  MAINNET_CAIP2: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
  DEVNET_CAIP2: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1',
  DEFAULT_MAINNET_RPC: 'https://solana-rpc.publicnode.com',
  DEFAULT_DEVNET_RPC: 'https://api.devnet.solana.com',
  FALLBACK_DEVNET_RPCS: Object.freeze([
    'https://devnet.rpcpool.com',
    'https://solana-devnet.api.onfinality.io/public',
    'https://solana-devnet.gateway.tatum.io',
  ]),
  // Verified active public Mainnet wallet with SOL balance for free simulateTransaction dry-runs
  DEMO_SIM_WALLET: 'H8sMJSCQxfKiFTCfDR3DUMLPwcRbM61LGFJ8N4dK3WjS',
  DEMO_SIM_WALLET_FALLBACK: 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg',
});

export const CANONICAL_MINTS = Object.freeze({
  SOL: 'So11111111111111111111111111111111111111112',
  USDC: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  DEVNET_USDC: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU',
  MEMO_PROGRAM: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
  RWA_XSTOCKS: Object.freeze([
    Object.freeze({
      symbol: 'NVDAx',
      name: 'NVIDIA xStock',
      mint: 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh',
      decimals: 8,
      coingeckoId: 'nvidia-xstock',
      underlyingTicker: 'NVDA',
      defaultPool: '',
    }),
    Object.freeze({
      symbol: 'TSLAx',
      name: 'Tesla xStock',
      mint: 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB',
      decimals: 8,
      coingeckoId: 'tesla-xstock',
      underlyingTicker: 'TSLA',
      defaultPool: '',
    }),
    Object.freeze({
      symbol: 'GLDx',
      name: 'SPDR Gold xStock',
      mint: 'Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re',
      decimals: 8,
      coingeckoId: 'gold-xstock',
      underlyingTicker: 'GLD',
      defaultPool: '',
    }),
    Object.freeze({
      symbol: 'AAPLx',
      name: 'Apple xStock',
      mint: 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp',
      decimals: 8,
      coingeckoId: 'apple-xstock',
      underlyingTicker: 'AAPL',
      defaultPool: '',
    }),
  ]),
  BLUECHIP_SOLANA: Object.freeze([
    Object.freeze({
      symbol: 'JUP',
      name: 'Jupiter',
      mint: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
      decimals: 6,
      coingeckoId: 'jupiter-exchange-solana',
    }),
    Object.freeze({
      symbol: 'RAY',
      name: 'Raydium',
      mint: '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R',
      decimals: 6,
      coingeckoId: 'raydium',
    }),
    Object.freeze({
      symbol: 'JTO',
      name: 'Jito',
      mint: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
      decimals: 9,
      coingeckoId: 'jito-governance-token',
    }),
    Object.freeze({
      symbol: 'PYTH',
      name: 'Pyth Network',
      mint: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
      decimals: 6,
      coingeckoId: 'pyth-network',
    }),
    Object.freeze({
      symbol: 'BONK',
      name: 'Bonk',
      mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
      decimals: 5,
      coingeckoId: 'bonk',
    }),
  ]),
});

export const AGENTS = Object.freeze([
  Object.freeze({
    id: 'rwa-gap-hunter',
    name: 'RWA Gap Hunter',
    shortName: 'RWA Gap',
    strategy: 'Mean-reverts Solana xStocks (NVDAx, TSLAx, GLDx, AAPLx) DEX pricing gaps vs CoinGecko reference prices',
    horizonMinutes: 240,
    initialWeight: 0.36,
    accent: '#10B981',
  }),
  Object.freeze({
    id: 'smart-money-shadow',
    name: 'Smart-Money Shadow',
    shortName: 'Smart-Money',
    strategy: 'Screens Solana pools via Megafilter safety checks, then audits top traders PnL to follow verified whales',
    horizonMinutes: 60,
    initialWeight: 0.34,
    accent: '#38BDF8',
  }),
  Object.freeze({
    id: 'narrative-contrarian',
    name: 'Narrative Contrarian',
    shortName: 'Contrarian',
    strategy: 'Fades crowded derivatives funding and narrative heat when on-chain pool orderflow diverges',
    horizonMinutes: 60,
    initialWeight: 0.30,
    accent: '#F59E0B',
  }),
]);

export const AGENT_MAP = Object.freeze(
  Object.fromEntries(AGENTS.map((a) => [a.id, a]))
);

export const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaBase58(value) {
  return typeof value === 'string' && BASE58_RE.test(value.trim());
}

export async function sha256Hex(input) {
  const bytes =
    typeof input === 'string'
      ? new TextEncoder().encode(input)
      : input instanceof Uint8Array
      ? input
      : new TextEncoder().encode(JSON.stringify(input));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// Preserve the original eight-decimal wire format except for sub-satoshi prices.
export function proofPrice(value) {
  const n = Number(value);
  return n > 0 && n < 1e-8 ? Number(n.toPrecision(12)) : Number(n.toFixed(8));
}

export function formatFixedSafe(value, digits = 4) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  return n.toFixed(digits);
}

export function estimateSwapUsdValue(swap, call = null) {
  if (!swap || typeof swap !== 'object') return 0;
  const outUi = Number(swap.estimatedOutUi);
  if (String(swap.outputSymbol || '').toUpperCase() === 'USDC' && Number.isFinite(outUi) && outUi > 0) {
    return Number(outUi.toFixed(2));
  }
  const jupUsd = Number(swap.quote?.swapUsdValue);
  if (Number.isFinite(jupUsd) && jupUsd > 0) {
    return Number(jupUsd.toFixed(2));
  }
  const entryPrice = Number(call?.entryPriceUsd);
  if (Number.isFinite(outUi) && outUi > 0 && Number.isFinite(entryPrice) && entryPrice > 0) {
    return Number((outUi * entryPrice).toFixed(2));
  }
  const solIn = Number(swap.inputAmountSol);
  const solPrice = Number(call?.solPriceUsd);
  if (Number.isFinite(solIn) && solIn > 0 && Number.isFinite(solPrice) && solPrice > 0) {
    return Number((solIn * solPrice).toFixed(2));
  }
  return 0;
}

/**
 * Deterministic canonical commitment payload & Memo text.
 * Format: PROOFCALL|v1|COMMIT|<callId>|<agentShort>|<sym>|<dir>|<entry>|<conf>|<sha16>
 * Supports v2 canonical object (including poolAddress & thesis) while maintaining
 * 100% backward verification for previously stamped v1 calls.
 */
export async function buildCommitmentProofPayload(callDraft) {
  const useV1 = callDraft?.canonicalCommitObject?.v === 1;

  const canonicalObject = useV1
    ? {
        v: 1,
        id: callDraft.id,
        agentId: callDraft.agentId,
        symbol: callDraft.symbol,
        mint: callDraft.mint,
        direction: callDraft.direction,
        horizonMinutes: callDraft.horizonMinutes,
        confidence: Number(Number(callDraft.confidence).toFixed(4)),
        entryPriceUsd: proofPrice(callDraft.entryPriceUsd),
        gapBps: Math.round(Number(callDraft.gapBps || 0)),
        createdAt: callDraft.createdAt,
        expiresAt: callDraft.expiresAt,
        steps: (callDraft.steps || []).map((s) => ({
          step: s.step,
          endpoint: s.endpoint,
          status: s.status,
          fetchedAt: s.fetchedAt,
        })),
      }
    : {
        v: 2,
        id: callDraft.id,
        agentId: callDraft.agentId,
        symbol: callDraft.symbol,
        mint: callDraft.mint,
        poolAddress: callDraft.poolAddress || null,
        direction: callDraft.direction,
        horizonMinutes: callDraft.horizonMinutes,
        confidence: Number(Number(callDraft.confidence).toFixed(4)),
        entryPriceUsd: proofPrice(callDraft.entryPriceUsd),
        gapBps: Math.round(Number(callDraft.gapBps || 0)),
        thesis: String(callDraft.thesis || ''),
        createdAt: callDraft.createdAt,
        expiresAt: callDraft.expiresAt,
        steps: (callDraft.steps || []).map((s) => ({
          step: s.step,
          endpoint: s.endpoint,
          status: s.status,
          fetchedAt: s.fetchedAt,
        })),
      };
  const evidenceHash = await sha256Hex(JSON.stringify(canonicalObject));
  const shortHash = evidenceHash.slice(0, 16);
  const agentTag = String(callDraft.agentId || 'agent').slice(0, 12);
  const entryStr = callDraft.entryPriceUsd > 0 && callDraft.entryPriceUsd < 1e-8 ? String(proofPrice(callDraft.entryPriceUsd)) : formatFixedSafe(callDraft.entryPriceUsd, callDraft.entryPriceUsd < 1 ? 6 : 2);
  const confStr = formatFixedSafe(callDraft.confidence, 2);
  const memo = `PROOFCALL|v1|COMMIT|${callDraft.id}|${agentTag}|${callDraft.symbol}|${callDraft.direction}|${entryStr}|${confStr}|${shortHash}`;
  return {
    canonicalObject,
    evidenceHash,
    shortHash,
    memo,
  };
}

/**
 * Deterministic canonical resolution Memo text.
 * Format: PROOFCALL|v1|RESOLVE|<callId>|<outcome>|<exit>|<brier>|<sha16>
 */
export async function buildResolveProofPayload(call, resolution) {
  const canonicalObject = {
    v: 1,
    callId: call.id,
    commitHash: call.evidenceHash,
    outcome: resolution.outcome,
    exitPriceUsd: proofPrice(resolution.exitPriceUsd),
    returnBps: Math.round(Number(resolution.returnBps || 0)),
    brierScore: Number(Number(resolution.brierScore).toFixed(4)),
    resolvedAt: resolution.resolvedAt,
  };
  const resolveHash = await sha256Hex(JSON.stringify(canonicalObject));
  const exitStr = resolution.exitPriceUsd > 0 && resolution.exitPriceUsd < 1e-8 ? String(proofPrice(resolution.exitPriceUsd)) : formatFixedSafe(resolution.exitPriceUsd, resolution.exitPriceUsd < 1 ? 6 : 2);
  const brierStr = formatFixedSafe(resolution.brierScore, 4);
  const memo = `PROOFCALL|v1|RESOLVE|${call.id}|${resolution.outcome}|${exitStr}|${brierStr}|${resolveHash.slice(0, 16)}`;
  return {
    canonicalObject,
    resolveHash,
    memo,
  };
}

export function createInitialCalibrationState() {
  const agents = {};
  for (const agent of AGENTS) {
    agents[agent.id] = {
      agentId: agent.id,
      name: agent.name,
      shortName: agent.shortName,
      strategy: agent.strategy,
      horizonMinutes: agent.horizonMinutes,
      accent: agent.accent,
      weight: agent.initialWeight,
      totalCalls: 0,
      openCalls: 0,
      resolvedCalls: 0,
      wins: 0,
      losses: 0,
      winRate: null,
      avgBrier: null,
      brierSum: 0,
      lastCallAt: null,
      lastResolvedAt: null,
      emaHistory: [
        { ts: new Date().toISOString(), weight: agent.initialWeight, avgBrier: null },
      ],
    };
  }
  return {
    updatedAt: new Date().toISOString(),
    eta: 0.35,
    minWeight: 0.15,
    maxWeight: 0.65,
    agents,
  };
}

export function createInitialArenaState() {
  return {
    name: APP_META.name,
    version: APP_META.version,
    createdAt: new Date().toISOString(),
    lastTickAt: null,
    nextAgentIndex: 0,
    totalTicks: 0,
    totalCalls: 0,
    openCalls: 0,
    resolvedCalls: 0,
    onchainConfirmedCount: 0,
    signedPendingCount: 0,
    dataTier: 'PUBLIC_FALLBACK',
    budgetTelemetry: {
      lastTickSubrequests: 0,
      lastTickKvWrites: 0,
      cronSchedule: BUDGET_LIMITS.cronSchedule,
      dailyKvWritesEstimate: BUDGET_LIMITS.dailyKvWritesEstimate,
      freeKvDailyLimit: BUDGET_LIMITS.freeKvDailyLimit,
      subrequestLimit: BUDGET_LIMITS.maxSubrequestsPerTick,
    },
    devnetSigner: {
      publicKey: null,
      balanceLamports: 0,
      explorerUrl: null,
      faucetNote: 'Solana public RPC requestAirdrop closed (HTTP 410); auto-broadcasts on-chain when funded via faucet.solana.com',
    },
  };
}

export function validateCallRecord(call) {
  const errors = [];
  if (!call || typeof call !== 'object') return { valid: false, errors: ['Call must be an object'] };
  if (!call.id) errors.push('Missing id');
  if (!AGENT_MAP[call.agentId]) errors.push(`Unknown agentId: ${call.agentId}`);
  if (!call.symbol) errors.push('Missing symbol');
  if (!isValidSolanaBase58(call.mint)) errors.push(`Invalid mint: ${call.mint}`);
  if (call.direction !== 'LONG' && call.direction !== 'SHORT') errors.push('Invalid direction');
  if (!Number.isFinite(Number(call.confidence)) || call.confidence < 0.5 || call.confidence > 0.99) {
    errors.push('Confidence must be between 0.50 and 0.99');
  }
  if (!Number.isFinite(Number(call.entryPriceUsd)) || call.entryPriceUsd <= 0) {
    errors.push('entryPriceUsd must be > 0');
  }
  if (!Array.isArray(call.steps) || call.steps.length !== 5) {
    errors.push('Call must contain exactly 5 reasoning steps');
  }
  if (!call.evidenceHash || !/^[a-f0-9]{64}$/.test(call.evidenceHash)) {
    errors.push('Invalid 64-hex SHA-256 evidenceHash');
  }
  return { valid: errors.length === 0, errors };
}

export function errorPayload(code, message, status = 400, details = undefined) {
  return {
    ok: false,
    error: {
      code,
      message,
      status,
      ...(details !== undefined ? { details } : {}),
    },
  };
}
