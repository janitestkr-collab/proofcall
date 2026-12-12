/**
 * ProofCall Jupiter Swap v1 Client & Live Solana Mainnet Transaction Simulator
 * Zero npm dependencies (pure ES Modules + Fetch).
 */

import { base58Decode } from './ed25519-memo.mjs';
import {
  CANONICAL_MINTS,
  SOLANA_NETWORKS,
  isValidSolanaBase58,
} from '../contracts/schema.mjs';

const JUPITER_BASE_URLS = Object.freeze([
  'https://api.jup.ag/swap/v1',
  'https://lite-api.jup.ag/swap/v1',
]);

const KNOWN_MINTS = new Map([
  [CANONICAL_MINTS.SOL, { symbol: 'SOL', decimals: 9 }],
  [CANONICAL_MINTS.USDC, { symbol: 'USDC', decimals: 6 }],
  ...CANONICAL_MINTS.RWA_XSTOCKS.map((t) => [t.mint, { symbol: t.symbol, decimals: t.decimals }]),
  ...CANONICAL_MINTS.BLUECHIP_SOLANA.map((t) => [t.mint, { symbol: t.symbol, decimals: t.decimals }]),
]);

function resolveMintInfo(mint, fallbackSymbol = 'TOKEN', fallbackDecimals = 6) {
  const known = KNOWN_MINTS.get(mint);
  if (known) return known;
  return {
    symbol: fallbackSymbol || 'TOKEN',
    decimals: Number.isInteger(fallbackDecimals) ? fallbackDecimals : 6,
  };
}

function buildJupiterHeaders(env = {}, includeJsonContentType = false) {
  const headers = { accept: 'application/json' };
  if (includeJsonContentType) {
    headers['content-type'] = 'application/json';
  }
  const apiKey = typeof env?.JUP_API_KEY === 'string' ? env.JUP_API_KEY.trim() : '';
  if (apiKey) {
    headers['x-api-key'] = apiKey;
  }
  return headers;
}

function extractRouteLabels(quoteData) {
  if (!Array.isArray(quoteData?.routePlan)) return [];
  const labels = [];
  for (const leg of quoteData.routePlan) {
    const label = leg?.swapInfo?.label;
    if (label && !labels.includes(label)) {
      labels.push(label);
    }
  }
  return labels;
}

const jupiterCooldowns = new WeakMap();

// Share a host's reset time between quotes and builds. Only a short delay merits
// one inline retry. A long delay goes back to the caller as Retry-After.
async function requestJupiter(fetchImpl, path, options, timeoutMs, parse) {
  if (!jupiterCooldowns.has(fetchImpl)) jupiterCooldowns.set(fetchImpl, new Map());
  const hosts = jupiterCooldowns.get(fetchImpl);
  let reason = 'No valid route';
  for (let attempt = 0; attempt < 2; attempt++) {
    let retryAt = Infinity;
    for (const baseUrl of JUPITER_BASE_URLS) {
      const resume = hosts.get(baseUrl) || 0;
      if (Date.now() < resume) {
        retryAt = Math.min(retryAt, resume);
        continue;
      }
      try {
        const res = await fetchWithTimeout(fetchImpl, baseUrl + path, options, timeoutMs);
        if (res.status === 429) {
          const value = res.headers.get('Retry-After');
          const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
          const pause = Number.isFinite(ms) && ms > 0 ? ms : 2000;
          const next = Math.max(hosts.get(baseUrl) || 0, Date.now() + pause);
          hosts.set(baseUrl, next);
          retryAt = Math.min(retryAt, next);
          await res.body?.cancel();
          continue;
        }
        if (!res.ok) {
          reason = `HTTP ${res.status}`;
          await res.body?.cancel();
          continue;
        }
        const parsed = parse(await res.json(), baseUrl);
        if (parsed) return parsed;
        reason = 'Incomplete or inconsistent route';
      } catch {
        reason = 'Service unavailable';
      }
    }
    if (!Number.isFinite(retryAt)) break;
    const delay = Math.max(0, retryAt - Date.now());
    if (attempt || delay > 2500) {
      throw Object.assign(new Error('Jupiter is rate limited.'), { retryAfterSec: Math.max(1, Math.ceil(delay / 1000)) });
    }
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
  }
  throw new Error(`Jupiter request failed. ${reason}.`);
}

async function fetchWithTimeout(fetchImpl, url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch a live Jupiter Swap v1 quote with automatic fallback from api.jup.ag to lite-api.jup.ag.
 */
export async function getJupiterQuote({
  inputMint,
  outputMint,
  amountAtomic,
  amount,
  slippageBps = 100,
  env = {},
  fetchImpl = fetch,
}) {
  const rawAmount = amountAtomic ?? amount;
  const atomicStr = String(rawAmount);
  if (!['string', 'bigint', 'number'].includes(typeof rawAmount) ||
      (typeof rawAmount === 'number' && !Number.isSafeInteger(rawAmount)) ||
      !/^[1-9]\d{0,19}$/.test(atomicStr) || BigInt(atomicStr) > 18446744073709551615n) {
    throw new Error('Invalid atom count.');
  }
  if (!['string', 'number'].includes(typeof slippageBps) || !/^\d+$/.test(String(slippageBps)) ||
      Number(slippageBps) < 1 || Number(slippageBps) > 10000) throw new Error('Invalid slippage.');
  if (!isValidSolanaBase58(inputMint) || !isValidSolanaBase58(outputMint)) {
    throw new Error('getJupiterQuote requires valid Solana Base58 inputMint and outputMint');
  }

  const params = new URLSearchParams({
    inputMint: inputMint.trim(),
    outputMint: outputMint.trim(),
    amount: atomicStr,
    slippageBps: String(Number(slippageBps)),
  });

  const headers = buildJupiterHeaders(env, false);
  return requestJupiter(fetchImpl, `/quote?${params}`, { method: 'GET', headers }, 10000, (data, baseUrl) => {
    if (data?.inputMint !== inputMint.trim() || data?.outputMint !== outputMint.trim() ||
        String(data?.inAmount) !== atomicStr || !/^[1-9]\d{0,19}$/.test(String(data?.outAmount)) ||
        BigInt(data.outAmount) > 18446744073709551615n || Number(data.slippageBps) !== Number(slippageBps)) return null;
    const impact = data.priceImpactPct;
    return {
      ok: true, quote: data, rawQuote: data, endpoint: `${baseUrl}/quote`, endpointUsed: baseUrl,
      fetchedAt: new Date().toISOString(), inputMint: data.inputMint, outputMint: data.outputMint,
      inAmount: data.inAmount, outAmount: data.outAmount,
      priceImpactPct: impact != null && String(impact).trim() && Number.isFinite(Number(impact)) ? Number(impact) : null,
      routeLabels: extractRouteLabels(data), routePlan: data.routePlan || [],
    };
  });
}

async function requestJupiterSwapTx({ quoteResponse, userPublicKey, env = {}, fetchImpl = fetch }) {
  const headers = buildJupiterHeaders(env, true);
  const body = JSON.stringify({
    quoteResponse,
    userPublicKey,
    wrapAndUnwrapSol: true,
    dynamicComputeUnitLimit: true,
    asLegacyTransaction: false,
  });

  return requestJupiter(fetchImpl, '/swap', { method: 'POST', headers, body }, 12000, (data, baseUrl) => {
    if (typeof data?.swapTransaction !== 'string' || atob(data.swapTransaction).length < 65) return null;
    return {
      swapTransaction: data.swapTransaction,
      lastValidBlockHeight: data.lastValidBlockHeight ?? null,
      prioritizationFeeLamports: data.prioritizationFeeLamports ?? null,
      endpointUsed: baseUrl,
    };
  });
}

async function simulateMainnetTransaction({ swapTransaction, env = {}, fetchImpl = fetch }) {
  const rpcUsed = typeof env?.SOLANA_MAINNET_RPC === 'string' && env.SOLANA_MAINNET_RPC.trim()
    ? env.SOLANA_MAINNET_RPC.trim()
    : SOLANA_NETWORKS.DEFAULT_MAINNET_RPC;

  const res = await fetchWithTimeout(
    fetchImpl,
    rpcUsed,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'simulateTransaction',
        params: [
          swapTransaction,
          {
            encoding: 'base64',
            replaceRecentBlockhash: true,
            sigVerify: false,
          },
        ],
      }),
    },
    12000
  );

  const json = await res.json();
  if (!res.ok || json?.error) {
    return {
      ok: false,
      err: json?.error || `HTTP ${res.status}`,
      unitsConsumed: 0,
      rpcUsed,
      logsCount: 0,
      logsSample: [],
    };
  }

  const val = json?.result?.value || {};
  const logs = Array.isArray(val.logs) ? val.logs : [];
  const err = val.err ?? null;
  return {
    ok: err === null,
    err,
    unitsConsumed: Number(val.unitsConsumed || 0),
    rpcUsed,
    logsCount: logs.length,
    logsSample: logs.slice(0, 6),
  };
}

/**
 * Build a live Mainnet Jupiter Swap v1 transaction to BACK a ProofCall prediction
 * and run a live Mainnet simulateTransaction dry-run.
 */
export function isValidWallet(value) {
  return isValidSolanaBase58(value) && base58Decode(value).length === 32;
}

export async function buildAndSimulateBackSwap({
  call,
  amountSol = 0.05,
  userPublicKey = null,
  slippageBps = 100,
  env = {},
  fetchImpl = fetch,
}) {
  if (!call || typeof call !== 'object') {
    throw new Error('buildAndSimulateBackSwap requires a call object');
  }

  const inputMint = CANONICAL_MINTS.SOL;
  const isShort = String(call.direction || '').toUpperCase() === 'SHORT';
  const outputMint = isShort || !call.mint || call.mint === CANONICAL_MINTS.SOL
    ? CANONICAL_MINTS.USDC
    : call.mint;

  const invalid = (field) => Object.assign(new Error(`Invalid ${field}`), { statusCode: 400 });
  if (!['number', 'string'].includes(typeof amountSol) || !/^\d+(\.\d{1,9})?$/.test(String(amountSol)) ||
      Number(amountSol) < 0.005 || Number(amountSol) > 2) throw invalid('amountSol (0.005 to 2 SOL)');
  if (!['number', 'string'].includes(typeof slippageBps) || !/^\d+$/.test(String(slippageBps)) ||
      Number(slippageBps) < 1 || Number(slippageBps) > 10000) throw invalid('slippageBps');
  if (userPublicKey !== null && !isValidWallet(userPublicKey)) throw invalid('userPublicKey');
  const amountAtomic = Math.round(Number(amountSol) * 1e9);
  const inputAmountSol = amountAtomic / 1e9;
  const outMeta = resolveMintInfo(
    outputMint,
    outputMint === CANONICAL_MINTS.USDC ? 'USDC' : call.symbol,
    outputMint === CANONICAL_MINTS.USDC ? 6 : (call.decimals ?? 6)
  );

  const quoteResult = await getJupiterQuote({
    inputMint,
    outputMint,
    amountAtomic,
    slippageBps,
    env,
    fetchImpl,
  });

  const hasValidUserWallet = isValidSolanaBase58(userPublicKey);
  const primaryWallet = hasValidUserWallet
    ? userPublicKey.trim()
    : SOLANA_NETWORKS.DEMO_SIM_WALLET;
  const isDemoWallet = !hasValidUserWallet;

  // Attempt 1 on primary wallet; if simulation fails on transient slot/slippage drift,
  // refresh quote once with wider slippage; only fall back to secondary demo wallet on balance error.
  const attempts = [
    { wallet: primaryWallet, isDemo: isDemoWallet, retrySlippage: slippageBps, refreshQuote: false },
    { wallet: primaryWallet, isDemo: isDemoWallet, retrySlippage: isDemoWallet ? Math.max(250, slippageBps) : slippageBps, refreshQuote: true },
  ];
  if (isDemoWallet) {
    attempts.push({
      wallet: SOLANA_NETWORKS.DEMO_SIM_WALLET_FALLBACK,
      isDemo: true,
      retrySlippage: Math.max(250, slippageBps),
      refreshQuote: true,
    });
  }

  let activeQuote = quoteResult;
  let swapBuilt = null;
  let simResult = null;
  let walletUsed = primaryWallet;
  let usedDemoFlag = isDemoWallet;

  for (let idx = 0; idx < attempts.length; idx += 1) {
    const step = attempts[idx];
    // Only use fallback demo wallet if primary wallet looks unfunded/missing
    if (idx === 2) {
      const errText = JSON.stringify(simResult?.err || '').toLowerCase();
      const looksUnfunded = errText.includes('accountnotfound') || errText.includes('insufficient') || simResult?.err?.InstructionError?.[1]?.Custom === 6024;
      if (!looksUnfunded) break;
    }

    if (step.refreshQuote) {
      try {
        activeQuote = await getJupiterQuote({
          inputMint,
          outputMint,
          amountAtomic,
          slippageBps: step.retrySlippage,
          env,
          fetchImpl,
        });
      } catch {
        // Keep previous quote if refresh fails
      }
    }

    walletUsed = step.wallet;
    usedDemoFlag = step.isDemo;

    swapBuilt = await requestJupiterSwapTx({
      quoteResponse: activeQuote.rawQuote,
      userPublicKey: walletUsed,
      env,
      fetchImpl,
    });

    simResult = await simulateMainnetTransaction({
      swapTransaction: swapBuilt.swapTransaction,
      env,
      fetchImpl,
    });

    if (simResult.ok) {
      break;
    }
  }

  const outAtomicNum = Number(activeQuote.outAmount || 0);
  const estimatedOutUi = Number.isFinite(outAtomicNum)
    ? Number((outAtomicNum / 10 ** outMeta.decimals).toFixed(outMeta.decimals >= 8 ? 6 : 4))
    : 0;

  return {
    ok: true,
    quote: activeQuote.rawQuote,
    swapTransaction: swapBuilt.swapTransaction,
    inputMint,
    inputSymbol: 'SOL',
    inputAmountSol,
    inputAmountLamports: amountAtomic,
    outputSymbol: outMeta.symbol,
    outputMint,
    outputDecimals: outMeta.decimals,
    estimatedOutUi,
    priceImpactPct: activeQuote.priceImpactPct,
    routeLabels: activeQuote.routeLabels,
    jupiterEndpoint: swapBuilt.endpointUsed,
    simulation: {
      ok: simResult.ok,
      err: simResult.err,
      unitsConsumed: simResult.unitsConsumed,
      walletUsed,
      isDemoWallet: usedDemoFlag,
      rpcUsed: simResult.rpcUsed,
      logsCount: simResult.logsCount,
      logsSample: simResult.logsSample,
    },
  };
}
