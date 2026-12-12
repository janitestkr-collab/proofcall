/**
 * ProofCall Unified Cloudflare Worker Entrypoint (`fetch` + `scheduled`)
 * Pure ES Modules, zero npm dependencies, free-tier KV & subrequest compliant.
 */

import {
  APP_META,
  AGENT_MAP,
  SOLANA_NETWORKS,
  buildResolveProofPayload,
  errorPayload,
  estimateSwapUsdValue,
} from './contracts/schema.mjs';
import { createCoinGeckoClient } from './clients/coingecko.mjs';
import { createKvStore } from './storage/kv-store.mjs';
import { pickHeroCall, runAutonomousTick } from './cron/tick.mjs';
import { rankAgents } from './engine/brier.mjs';
import {
  buildUserFadeMemoTx,
  checkDevnetSignerStatus,
  loadDevnetSigner,
  stampMemoOnDevnet,
  verifySignedMemoTx,
} from './solana/ed25519-memo.mjs';
import {
  buildAndSimulateBackSwap,
  isValidWallet,
  getJupiterQuote,
} from './solana/jupiter.mjs';
import {
  handleActionCallGet,
  handleActionCallPost,
  handleActionReceiptPost,
  handleActionsJson,
  handleActionsOptions,
} from './routes/actions.mjs';
import { handleX402ConvictionFeed } from './routes/x402.mjs';
import { handleMcpRequest, verifyCallCommitment } from './routes/mcp.mjs';

const API_CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, PAYMENT-SIGNATURE, X-PAYMENT, Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Expose-Headers':
    'PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Action-Version, X-Blockchain-Ids, MCP-Protocol-Version',
});

const FALLBACK_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" width="256" height="256">
  <rect width="256" height="256" rx="48" fill="#090D16"/>
  <rect x="14" y="14" width="228" height="228" rx="38" fill="none" stroke="#10B981" stroke-width="6" stroke-opacity="0.7"/>
  <path d="M58 164 L104 114 L138 142 L198 78" fill="none" stroke="#10B981" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="198" cy="78" r="12" fill="#38BDF8"/>
  <text x="128" y="214" text-anchor="middle" fill="#E2E8F0" font-family="system-ui,sans-serif" font-size="26" font-weight="700" letter-spacing="2">PROOFCALL</text>
</svg>`;

// Local fallback store when running outside Cloudflare Workers (no PROOFCALL_KV binding)
const fallbackInMemoryStore = createKvStore(null);

function getKvStore(env) {
  if (env?.PROOFCALL_KV && typeof env.PROOFCALL_KV.get === 'function') {
    return createKvStore(env.PROOFCALL_KV);
  }
  return fallbackInMemoryStore;
}

function getRequestOrigin(request, env) {
  try {
    const parsed = new URL(request.url);
    if (parsed.origin && parsed.origin !== 'null') {
      return parsed.origin.replace(/\/+$/, '');
    }
  } catch {
    // Fallback to configured PUBLIC_ORIGIN
  }
  const envOrigin = typeof env?.PUBLIC_ORIGIN === 'string' ? env.PUBLIC_ORIGIN.trim() : '';
  return (envOrigin || 'https://proofcall.quiet-ledger-27a12e8884b5.workers.dev').replace(/\/+$/, '');
}

const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob: https:; connect-src 'self' https://api.openai.com https://generativelanguage.googleapis.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
});

function withSecurityHeaders(response) {
  if (!response) return response;
  const headers = new Headers(response.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(k)) headers.set(k, v);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function safeDecodeParam(raw) {
  try {
    return decodeURIComponent(String(raw ?? ''));
  } catch {
    return null;
  }
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...SECURITY_HEADERS,
      ...API_CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function createStampMemoAdapter(env) {
  let cachedStatus = null;

  const stampFn = async (opts) => {
    const memo = typeof opts === 'string' ? opts : (opts?.memo || opts?.memoText);
    return stampMemoOnDevnet({ memo, env: opts?.env || env });
  };

  stampFn.tryBroadcastIfFunded = async ({ memoText, env: callEnv }) => {
    const effectiveEnv = callEnv || env;
    if (!cachedStatus) {
      cachedStatus = await checkDevnetSignerStatus(effectiveEnv);
    }
    if (!cachedStatus.configured || (cachedStatus.balanceLamports || 0) < 5000) {
      return {
        signerPublicKey: cachedStatus.publicKey,
        signerExplorerUrl: cachedStatus.explorerUrl,
        balanceLamports: cachedStatus.balanceLamports || 0,
        onchainStatus: 'SIGNED_AWAITING_DEVNET_FAUCET',
        confirmed: false,
      };
    }
    return stampMemoOnDevnet({ memo: memoText, env: effectiveEnv });
  };

  return stampFn;
}

function createJupiterQuoteAdapter(env) {
  return async (params) =>
    getJupiterQuote({
      inputMint: params.inputMint,
      outputMint: params.outputMint,
      amountAtomic: params.amountAtomic ?? params.amount,
      slippageBps: params.slippageBps ?? 100,
      env,
    });
}

// Serialize KV read/modify/write sequences within this isolate. Concurrent calls for
// the same agent share one result, while a different agent receives a retryable error.
const activeTicks = new WeakMap();
async function executeAutonomousTick(env, kvStore, { agentId = null, forceNewCall = true } = {}) {
  const scope = env.PROOFCALL_KV || kvStore;
  const active = activeTicks.get(scope);
  if (active) {
    if (active.agentId === agentId && active.forceNewCall === forceNewCall) return active.promise;
    throw Object.assign(new Error('Another cycle is running.'), { code: 'CYCLE_BUSY' });
  }
  const promise = performTick(env, kvStore, agentId, forceNewCall);
  activeTicks.set(scope, { promise, agentId, forceNewCall });
  try {
    return await promise;
  } finally {
    activeTicks.delete(scope);
  }
}

async function performTick(env, kvStore, agentId, forceNewCall) {
  const cgClient = createCoinGeckoClient({ env });
  return runAutonomousTick({
    env,
    kvStore,
    cgClient,
    stampMemoFn: createStampMemoAdapter(env),
    jupiterQuoteFn: createJupiterQuoteAdapter(env),
    agentId,
    forceNewCall,
  });
}

async function runScheduledTick(env) {
  const kvStore = getKvStore(env);
  try {
    return await executeAutonomousTick(env, kvStore, { forceNewCall: false });
  } catch (err) {
    console.error('[ProofCall scheduled tick error]', err?.message || err);
    return { ok: false, error: err?.message || 'Scheduled tick failed' };
  }
}

async function safeParseJsonBody(request) {
  const text = await request.text();
  if (!text.trim()) return {};
  let parsed;
  if (text.length <= 16384) {
    try { parsed = JSON.parse(text); } catch { /* handled below */ }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('Expected a JSON object.'), { statusCode: 400 });
  }
  return parsed;
}

async function buildFullCallVerification(call, env, includeLiveSigner = true, fallbackSignerMeta = null) {
  const commitCheck = await verifyCallCommitment(call);

  let resolveVerification = null;
  if (call.status === 'RESOLVED' && call.resolution) {
    const recomputedResolve = await buildResolveProofPayload(call, call.resolution);
    const resolveProof = call.resolveProof || {};
    let resolveTxCheck = null;
    if (resolveProof.signedTxBase64) {
      resolveTxCheck = await verifySignedMemoTx(resolveProof.signedTxBase64);
    }
    resolveVerification = {
      resolveHashMatch: recomputedResolve.resolveHash === call.resolution.resolveHash,
      memoMatch: Boolean(resolveTxCheck?.valid && resolveTxCheck.memo === recomputedResolve.memo),
      candleTimestampSec: call.resolution.ohlcvCandleTimestamp ?? null,
      source: call.resolution.ohlcvSource ?? null,
      expectedResolveMemo: recomputedResolve.memo,
      onchainStatus: resolveProof.onchainStatus || 'UNKNOWN',
      ed25519Verified: Boolean(resolveTxCheck?.ed25519Verified),
      solscanUrl: resolveProof.solscanUrl || resolveProof.explorerUrl || null,
      txVerification: resolveTxCheck,
    };
  }

  let liveDevnetSigner = null;
  if (includeLiveSigner) {
    try {
      liveDevnetSigner = await checkDevnetSignerStatus(env, fetch, fallbackSignerMeta);
    } catch {
      liveDevnetSigner = { configured: false };
    }
  }

  return {
    ...commitCheck,
    resolveVerification,
    ...(liveDevnetSigner ? { liveDevnetSigner } : {}),
  };
}

async function handleFetch(request, env = {}, ctx = null) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();
    const origin = getRequestOrigin(request, env);

    // -----------------------------------------------------------------------
    // 1. Solana Actions v2.1.3 (Dialect Blinks)
    // -----------------------------------------------------------------------
    if (pathname === '/actions.json') {
      if (method === 'OPTIONS') return handleActionsOptions();
      if (method === 'GET') return handleActionsJson();
      return jsonResponse(errorPayload('METHOD_NOT_ALLOWED', 'Expected GET or OPTIONS', 405), 405);
    }

    const receiptMatch = pathname.match(/^\/api\/actions\/call\/([^/]+)\/receipt$/);
    if (receiptMatch) {
      if (method === 'OPTIONS') return handleActionsOptions();
      if (method !== 'POST') {
        return jsonResponse(errorPayload('METHOD_NOT_ALLOWED', 'Expected POST for Action receipt', 405), 405);
      }
      const callId = safeDecodeParam(receiptMatch[1]);
      if (!callId) {
        return jsonResponse(errorPayload('INVALID_PARAM', 'Malformed callId path parameter', 400), 400);
      }
      const kvStore = getKvStore(env);
      const { calls } = await kvStore.loadAll();
      const call = calls.find((c) => c.id === callId) || { id: callId, symbol: 'Solana' };
      return handleActionReceiptPost(request, call, origin);
    }

    const actionCallMatch = pathname.match(/^\/api\/actions\/call\/([^/]+)$/);
    if (actionCallMatch) {
      if (method === 'OPTIONS') return handleActionsOptions();
      const callId = safeDecodeParam(actionCallMatch[1]);
      if (!callId) {
        return jsonResponse(errorPayload('INVALID_PARAM', 'Malformed callId path parameter', 400), 400);
      }
      const kvStore = getKvStore(env);
      const { calls } = await kvStore.loadAll();
      const call = calls.find((c) => c.id === callId) || null;
      if (method === 'GET') {
        return handleActionCallGet(request, call, origin);
      }
      if (method === 'POST') {
        return handleActionCallPost(request, call, origin, env, kvStore);
      }
      return jsonResponse(errorPayload('METHOD_NOT_ALLOWED', 'Expected GET, POST, or OPTIONS', 405), 405);
    }

    // -----------------------------------------------------------------------
    // 2. x402 v2 Machine-to-Machine Conviction Feed
    // -----------------------------------------------------------------------
    if (pathname === '/api/x402/conviction-feed') {
      if (method === 'OPTIONS') {
        return handleX402ConvictionFeed(request, { env, origin });
      }
      const kvStore = getKvStore(env);
      const { arena, calls, calibration } = await kvStore.loadAll();
      const leaderboard = rankAgents(calibration);
      let signerPublicKey = arena?.devnetSigner?.publicKey || null;
      if (!signerPublicKey) {
        try {
          const signer = await loadDevnetSigner(env);
          signerPublicKey = signer.publicKeyBase58;
        } catch {
          signerPublicKey = null;
        }
      }
      return handleX402ConvictionFeed(request, {
        arena,
        calls,
        calibration,
        leaderboard,
        env,
        origin,
        signerPublicKey,
      });
    }

    // -----------------------------------------------------------------------
    // 3. Streamable HTTP MCP Server (`/api/mcp`)
    // -----------------------------------------------------------------------
    if (pathname === '/api/mcp') {
      if (method === 'OPTIONS' || method === 'GET') {
        return handleMcpRequest(request, { env, origin });
      }
      const kvStore = getKvStore(env);
      const { arena, calls, calibration } = await kvStore.loadAll();
      const leaderboard = rankAgents(calibration);
      return handleMcpRequest(request, {
        arena,
        calls,
        calibration,
        leaderboard,
        env,
        origin,
        verifyCallFn: async (call) => buildFullCallVerification(call, env, true, arena?.devnetSigner),
        backSwapFn: async ({ call, amountSol, userPublicKey }) => {
          const swap = await buildAndSimulateBackSwap({
            call,
            amountSol: amountSol ?? 0.05,
            userPublicKey: userPublicKey || null,
            env,
          });
          try {
            const approxUsd = estimateSwapUsdValue(swap, call);
            await kvStore.recordCrowdAction(call.id, 'back', approxUsd);
          } catch {
            // Non-blocking
          }
          return swap;
        },
        fadeMemoFn: async ({ call, userPublicKey }) => {
          const fade = await buildUserFadeMemoTx({
            userPubkeyBase58: userPublicKey,
            callId: call.id,
            env,
          });
          try {
            await kvStore.recordCrowdAction(call.id, 'fade', 0);
          } catch {
            // Non-blocking
          }
          return fade;
        },
      });
    }

    // -----------------------------------------------------------------------
    // 4. Generic CORS preflight for all other `/api/*` endpoints
    // -----------------------------------------------------------------------
    if (pathname.startsWith('/api/') && method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: API_CORS_HEADERS });
    }

    // -----------------------------------------------------------------------
    // 5. Core ProofCall REST API
    // -----------------------------------------------------------------------
    try {
      if (pathname === '/api/health' && method === 'GET') {
        const kvStore = getKvStore(env);
        const { arena, calls } = await kvStore.loadAll();
        let signerInfo = { configured: false, publicKey: null, explorerUrl: null };
        try {
          const loaded = await loadDevnetSigner(env);
          signerInfo = {
            configured: loaded.configured,
            publicKey: loaded.publicKeyBase58,
            explorerUrl: loaded.publicKeyBase58
              ? `https://solscan.io/account/${loaded.publicKeyBase58}?cluster=devnet`
              : null,
          };
        } catch (err) {
          signerInfo = { configured: false, error: err.message };
        }
        return jsonResponse({
          ok: true,
          name: APP_META.name,
          version: APP_META.version,
          tagline: APP_META.tagline,
          timestamp: new Date().toISOString(),
          kvBound: Boolean(env?.PROOFCALL_KV),
          dataTier: arena?.dataTier || 'PUBLIC_FALLBACK',
          totalCalls: calls.length,
          lastTickAt: arena?.lastTickAt || null,
          devnetSigner: signerInfo,
          endpoints: {
            arena: '/api/arena',
            calls: '/api/calls',
            tick: '/api/tick',
            actions: '/actions.json',
            x402: '/api/x402/conviction-feed',
            mcp: '/api/mcp',
          },
          attribution: APP_META.attribution,
        });
      }

      if (pathname === '/api/arena' && method === 'GET') {
        const kvStore = getKvStore(env);
        let { arena, calls, calibration } = await kvStore.loadAll();
        let leaderboard;
        let heroCall;
        let bootstrapped = false;

        if (!Array.isArray(calls) || calls.length === 0) {
          const tickResult = await executeAutonomousTick(env, kvStore, { forceNewCall: true });
          arena = tickResult.arena;
          calls = tickResult.calls;
          calibration = tickResult.calibration;
          leaderboard = tickResult.leaderboard;
          heroCall = tickResult.heroCall;
          bootstrapped = true;
        } else {
          leaderboard = rankAgents(calibration);
          heroCall = pickHeroCall(calls);
        }

        if (!arena?.devnetSigner?.publicKey) {
          try {
            const loaded = await loadDevnetSigner(env);
            if (loaded.configured) {
              arena.devnetSigner = {
                ...(arena.devnetSigner || {}),
                publicKey: loaded.publicKeyBase58,
                explorerUrl: `https://solscan.io/account/${loaded.publicKeyBase58}?cluster=devnet`,
              };
            }
          } catch {
            // Non-blocking
          }
        }

        return jsonResponse({
          ok: true,
          bootstrapped,
          arena,
          calls,
          calibration,
          leaderboard,
          heroCall,
          attribution: APP_META.attribution,
        });
      }

      if (pathname === '/api/calls' && method === 'GET') {
        const kvStore = getKvStore(env);
        const { calls } = await kvStore.loadAll();
        const statusFilter = (url.searchParams.get('status') || '').toUpperCase();
        const agentFilter = (url.searchParams.get('agentId') || '').trim();
        const limitParam = Number(url.searchParams.get('limit') || 60);
        const limit = Number.isFinite(limitParam) && limitParam > 0 ? Math.min(60, Math.round(limitParam)) : 60;

        let filtered = calls;
        if (statusFilter === 'OPEN' || statusFilter === 'RESOLVED') {
          filtered = filtered.filter((c) => c.status === statusFilter);
        }
        if (agentFilter) {
          filtered = filtered.filter((c) => c.agentId === agentFilter);
        }

        return jsonResponse({
          ok: true,
          total: calls.length,
          count: filtered.slice(0, limit).length,
          calls: filtered.slice(0, limit),
          attribution: APP_META.attribution,
        });
      }

      if (pathname === '/api/tick' && method === 'POST') {
        const kvStore = getKvStore(env);
        const body = await safeParseJsonBody(request);
        const rawAgent = body?.agentId ?? url.searchParams.get('agentId') ?? '';
        if (typeof rawAgent !== 'string' || (rawAgent.trim() && !Object.hasOwn(AGENT_MAP, rawAgent.trim()))) {
          return jsonResponse(errorPayload('INVALID_AGENT', 'Choose an available agent.', 400), 400);
        }
        const agentId = rawAgent.trim() || null;
        const rawForce = body?.forceNewCall ?? url.searchParams.get('forceNewCall');
      if (rawForce != null && ![false, true, 'false', 'true', '0', '1', 0, 1].includes(rawForce)) {
          return jsonResponse(errorPayload('INVALID_FLAG', 'forceNewCall must be a boolean.', 400), 400);
        }
        const forceNewCall =
          rawForce === false || rawForce === 0 || rawForce === 'false' || rawForce === '0' ? false : true;

        const tickResult = await executeAutonomousTick(env, kvStore, {
          agentId,
          forceNewCall,
        });
        return jsonResponse({
          ok: true,
          ...tickResult,
          attribution: APP_META.attribution,
        });
      }

      const verifyMatch = pathname.match(/^\/api\/calls\/([^/]+)\/verify$/);
      if (verifyMatch && method === 'GET') {
        const callId = safeDecodeParam(verifyMatch[1]);
        if (!callId) {
          return jsonResponse(errorPayload('INVALID_PARAM', 'Malformed callId path parameter', 400), 400);
        }
        const kvStore = getKvStore(env);
        const { arena, calls } = await kvStore.loadAll();
        const call = calls.find((c) => c.id === callId);
        if (!call) {
          return jsonResponse(errorPayload('CALL_NOT_FOUND', `Call not found: ${callId}`, 404), 404);
        }
        const audit = await buildFullCallVerification(call, env, true, arena?.devnetSigner);
        return jsonResponse(audit);
      }

      const backMatch = pathname.match(/^\/api\/calls\/([^/]+)\/back$/);
      if (backMatch && method === 'POST') {
        const callId = safeDecodeParam(backMatch[1]);
        if (!callId) {
          return jsonResponse(errorPayload('INVALID_PARAM', 'Malformed callId path parameter', 400), 400);
        }
        const kvStore = getKvStore(env);
        const { calls } = await kvStore.loadAll();
        const call = calls.find((c) => c.id === callId);
        if (!call) {
          return jsonResponse(errorPayload('CALL_NOT_FOUND', `Call not found: ${callId}`, 404), 404);
        }

        const body = await safeParseJsonBody(request);
      const amountSol = Object.hasOwn(body, 'amountSol') ? body.amountSol : url.searchParams.get('amountSol') ?? 0.05;
        const userPublicKey = body.userPublicKey ?? null;
        if (userPublicKey !== null && !isValidWallet(userPublicKey)) {
          return jsonResponse(
            errorPayload('INVALID_WALLET', 'userPublicKey must be a valid Solana Base58 address', 400),
            400
          );
        }

        const swap = await buildAndSimulateBackSwap({
          call,
          amountSol,
          userPublicKey,
          slippageBps: Object.hasOwn(body, 'slippageBps') ? body.slippageBps : 100,
          env,
        });

        const approxUsd = estimateSwapUsdValue(swap, call);
        const updatedCall = await kvStore.recordCrowdAction(call.id, 'back', approxUsd);

        return jsonResponse({
          ok: true,
          callId: call.id,
          symbol: call.symbol,
          direction: call.direction,
          ...swap,
          crowd: updatedCall?.crowd || call.crowd,
          attribution: APP_META.attribution,
        });
      }

      const fadeMatch = pathname.match(/^\/api\/calls\/([^/]+)\/fade$/);
      if (fadeMatch && method === 'POST') {
        const callId = safeDecodeParam(fadeMatch[1]);
        if (!callId) {
          return jsonResponse(errorPayload('INVALID_PARAM', 'Malformed callId path parameter', 400), 400);
        }
        const kvStore = getKvStore(env);
        const { calls } = await kvStore.loadAll();
        const call = calls.find((c) => c.id === callId);
        if (!call) {
          return jsonResponse(errorPayload('CALL_NOT_FOUND', `Call not found: ${callId}`, 404), 404);
        }

        const body = await safeParseJsonBody(request);
        const rawWallet = body.userPublicKey ?? null;
        if (rawWallet !== null && !isValidWallet(rawWallet)) {
          return jsonResponse(
            errorPayload('INVALID_WALLET', 'userPublicKey must be a valid Solana Base58 address', 400),
            400
          );
        }

        const isDemoWallet = !rawWallet;
        const userPubkeyBase58 = rawWallet || SOLANA_NETWORKS.DEMO_SIM_WALLET;
        const fade = await buildUserFadeMemoTx({
          userPubkeyBase58,
          callId: call.id,
          env,
        });

        const updatedCall = await kvStore.recordCrowdAction(call.id, 'fade', 0);
        const actionApiUrl = `${origin}/api/actions/call/${encodeURIComponent(call.id)}`;
        const dialToUrl = `https://dial.to/?action=${encodeURIComponent(`solana-action:${actionApiUrl}`)}`;

        return jsonResponse({
          ok: true,
          callId: call.id,
          symbol: call.symbol,
          direction: call.direction,
          ...fade,
          isDemoWallet,
          blinkApiUrl: actionApiUrl,
          blinkActionUrl: `${actionApiUrl}?side=fade`,
          dialToUrl,
          crowd: updatedCall?.crowd || call.crowd,
          attribution: APP_META.attribution,
        });
      }

      const callDetailMatch = pathname.match(/^\/api\/calls\/([^/]+)$/);
      if (callDetailMatch && method === 'GET') {
        const callId = safeDecodeParam(callDetailMatch[1]);
        if (!callId) {
          return jsonResponse(errorPayload('INVALID_PARAM', 'Malformed callId path parameter', 400), 400);
        }
        const kvStore = getKvStore(env);
        const { calls } = await kvStore.loadAll();
        const call = calls.find((c) => c.id === callId);
        if (!call) {
          return jsonResponse(errorPayload('CALL_NOT_FOUND', `Call not found: ${callId}`, 404), 404);
        }
        return jsonResponse({
          ok: true,
          call,
          attribution: APP_META.attribution,
        });
      }

      if (pathname.startsWith('/api/')) {
        return jsonResponse(
          errorPayload('NOT_FOUND', `Unknown API route: ${method} ${pathname}`, 404),
          404
        );
      }
    } catch (err) {
      if (err?.statusCode === 400) {
        return jsonResponse(errorPayload('INVALID_REQUEST', err.message, 400), 400);
    }
    if (err?.code === 'CYCLE_BUSY') {
        return jsonResponse(errorPayload('CYCLE_BUSY', 'Another cycle is running. Retry in a moment.', 429), 429, { 'Retry-After': '5' });
      }
      const wait = Math.max(1, Math.ceil(err?.retryAfterSec || 30));
      return jsonResponse(errorPayload('UPSTREAM_UNAVAILABLE', `Market data is unavailable. Retry in ${wait}s.`, 503),
        503, { 'Retry-After': String(wait) });
    }

    // -----------------------------------------------------------------------
    // 6. Static Assets & Blink Icon Fallback
    // -----------------------------------------------------------------------
    if ((pathname === '/icon.svg' || pathname === '/favicon.ico') && method === 'GET') {
      if (pathname === '/icon.svg' && env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
        const assetRes = await env.ASSETS.fetch(request);
        if (assetRes && assetRes.ok) return assetRes;
      }
      return new Response(FALLBACK_ICON_SVG, {
        status: 200,
        headers: {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          'Access-Control-Allow-Origin': '*',
        },
      });
    }

    if (env?.ASSETS && typeof env.ASSETS.fetch === 'function') {
      const assetResponse = await env.ASSETS.fetch(request);
      if (assetResponse.status === 404 && pathname.startsWith('/call/')) {
        const indexReq = new Request(new URL('/', request.url), { method: 'GET' });
        return env.ASSETS.fetch(indexReq);
      }
      return assetResponse;
    }

    return jsonResponse({
      ok: true,
      name: APP_META.name,
      version: APP_META.version,
      tagline: APP_META.tagline,
      endpoints: ['/api/health', '/api/arena', '/api/calls', '/actions.json', '/api/x402/conviction-feed', '/api/mcp'],
      attribution: APP_META.attribution,
    });
}

export default {
  async fetch(request, env = {}, ctx = null) {
    const isHead = request.method.toUpperCase() === 'HEAD';
    const effReq = isHead ? new Request(request.url, { method: 'GET', headers: request.headers }) : request;
    const res = withSecurityHeaders(await handleFetch(effReq, env, ctx));
    if (!isHead || !res) return res;
    return new Response(null, { status: res.status, statusText: res.statusText, headers: res.headers });
  },

  async scheduled(event, env, ctx) {
    const promise = runScheduledTick(env);
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(promise);
    } else {
      await promise;
    }
  },
};
