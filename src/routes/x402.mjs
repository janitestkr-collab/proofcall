/**
 * ProofCall x402 v2 Machine-to-Machine Agent Conviction Feed
 * Implements HTTP 402 Payment Required with Base64 PAYMENT-REQUIRED & PAYMENT-RESPONSE headers
 * plus a free judge preview sandbox (`?sandbox=1`). Zero npm dependencies.
 */

import {
  AGENT_MAP,
  APP_META,
  CANONICAL_MINTS,
  SOLANA_NETWORKS,
} from '../contracts/schema.mjs';
import {
  base64ToBytes,
  bytesToBase64,
  verifyDevnetTransactionSignature,
} from '../solana/ed25519-memo.mjs';

const DEFAULT_PAY_TO = '2A8zrw8Yej6ik9A7gK82f9tssTupZ3NMndgzpWdt9ySu';
const BASE58_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,96}$/;

export const X402_CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, PAYMENT-SIGNATURE, X-PAYMENT',
  'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE',
});

function encodeHeaderJson(obj) {
  return bytesToBase64(new TextEncoder().encode(JSON.stringify(obj)));
}

function normalizeOrigin(origin, request) {
  if (typeof origin === 'string' && origin.trim()) {
    return origin.trim().replace(/\/+$/, '');
  }
  try {
    return new URL(request.url).origin;
  } catch {
    return 'https://proofcall.quiet-ledger-27a12e8884b5.workers.dev';
  }
}

function buildPaymentRequiredObject(cleanOrigin, payTo) {
  return {
    x402Version: 2,
    accepts: [
      {
        scheme: 'exact',
        network: SOLANA_NETWORKS.DEVNET_CAIP2,
        asset: CANONICAL_MINTS.DEVNET_USDC,
        amount: '1000',
        payTo,
        maxTimeoutSeconds: 300,
        resource: `${cleanOrigin}/api/x402/conviction-feed`,
        description: 'ProofCall calibrated Solana agent conviction feed (0.001 Devnet USDC)',
      },
    ],
  };
}

function validatePaymentSignatureHeader(rawHeader) {
  const trimmed = String(rawHeader || '').trim();
  if (!trimmed) return { valid: false, reason: 'Empty payment header' };

  // Accept direct Solana Base58 transaction signature
  if (BASE58_SIG_RE.test(trimmed)) {
    return {
      valid: true,
      mode: 'signature-base58',
      network: SOLANA_NETWORKS.DEVNET_CAIP2,
      signature: trimmed,
      payer: null,
    };
  }

  // Decode Base64 JSON x402 v2 payment payload
  try {
    const jsonText = new TextDecoder().decode(base64ToBytes(trimmed));
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object') {
      return { valid: false, reason: 'Decoded payment payload must be a JSON object' };
    }
    const network = parsed.network || parsed.accepted?.network || parsed.payload?.network || '';
    const sig =
      parsed.signature ||
      parsed.txSignature ||
      parsed.payload?.signature ||
      parsed.payload?.transaction ||
      '';

    if (String(network) !== SOLANA_NETWORKS.DEVNET_CAIP2) {
      return {
        valid: false,
        reason: `Unsupported network; expected ${SOLANA_NETWORKS.DEVNET_CAIP2}`,
      };
    }

    if (typeof sig !== 'string' || !BASE58_SIG_RE.test(sig.trim())) {
      return {
        valid: false,
        reason: 'PAYMENT-SIGNATURE JSON must include a valid Solana Base58 transaction signature',
      };
    }

    return {
      valid: true,
      mode: 'x402-v2-header',
      network: String(network),
      signature: sig.trim(),
      payer: parsed.payer || parsed.payload?.payer || null,
    };
  } catch (err) {
    return { valid: false, reason: `Malformed PAYMENT-SIGNATURE header: ${err.message}` };
  }
}

function buildConvictionFeedPayload({ arena, calls, calibration, leaderboard, cleanOrigin, mode, settlement }) {
  const allCalls = Array.isArray(calls) ? calls : [];
  const openCalls = allCalls.filter((c) => !c.status || c.status === 'OPEN' || c.status === 'ACTIVE');
  const resolvedCalls = allCalls.filter((c) => c.status === 'RESOLVED');

  const agentWeights = {};
  if (calibration?.agents && typeof calibration.agents === 'object') {
    for (const [id, st] of Object.entries(calibration.agents)) {
      agentWeights[id] = {
        agentId: id,
        name: st.name || AGENT_MAP[id]?.name || id,
        weight: Number(st.weight ?? AGENT_MAP[id]?.initialWeight ?? 0.33),
        avgBrier: st.avgBrier ?? null,
        winRate: st.winRate ?? null,
        resolvedCalls: st.resolvedCalls ?? 0,
      };
    }
  } else {
    for (const [id, agent] of Object.entries(AGENT_MAP)) {
      agentWeights[id] = {
        agentId: id,
        name: agent.name,
        weight: agent.initialWeight,
        avgBrier: null,
        winRate: null,
        resolvedCalls: 0,
      };
    }
  }

  return {
    ok: true,
    protocol: 'x402',
    x402Version: 2,
    mode,
    settlement,
    generatedAt: new Date().toISOString(),
    network: SOLANA_NETWORKS.DEVNET_CAIP2,
    attribution: APP_META.attribution,
    arenaSummary: {
      totalCalls: allCalls.length,
      openCalls: openCalls.length,
      resolvedCalls: resolvedCalls.length,
      dataTier: arena?.dataTier || 'PUBLIC_FALLBACK',
      lastTickAt: arena?.lastTickAt || null,
    },
    brierWeights: agentWeights,
    leaderboard: Array.isArray(leaderboard) ? leaderboard : [],
    convictionCalls: openCalls.map((call) => {
      const weight = agentWeights[call.agentId]?.weight ?? 0.33;
      const confidence = Number(call.confidence || 0.5);
      return {
        id: call.id,
        agentId: call.agentId,
        agentName: call.agentName || AGENT_MAP[call.agentId]?.name || call.agentId,
        symbol: call.symbol,
        mint: call.mint,
        direction: call.direction,
        confidence,
        brierWeight: weight,
        weightedConviction: Number((confidence * weight).toFixed(4)),
        entryPriceUsd: call.entryPriceUsd,
        gapBps: call.gapBps ?? 0,
        horizonMinutes: call.horizonMinutes,
        createdAt: call.createdAt,
        expiresAt: call.expiresAt,
        evidenceHash: call.evidenceHash,
        memo: call.commitmentPayload || call.memo || call.commitProof?.memoText || call.onchain?.memo || null,
        onchainStatus: call.commitProof?.onchainStatus || call.onchain?.onchainStatus || call.onchainStatus || null,
        signature: call.commitProof?.signature || call.onchain?.signature || call.signature || null,
        verifyUrl: `${cleanOrigin}/api/calls/${encodeURIComponent(call.id)}/verify`,
      };
    }),
  };
}

export async function handleX402ConvictionFeed(
  request,
  {
    arena = null,
    calls = [],
    calibration = null,
    leaderboard = [],
    env = {},
    origin = '',
    signerPublicKey = null,
    verifyPaymentFn = null,
  } = {}
) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: X402_CORS_HEADERS });
  }

  const url = new URL(request.url);
  const cleanOrigin = normalizeOrigin(origin, request);
  const payTo = signerPublicKey || env?.X402_PAY_TO || DEFAULT_PAY_TO;
  const isSandbox = url.searchParams.get('sandbox') === '1' || url.searchParams.get('sandbox') === 'true';

  if (isSandbox) {
    const settlement = {
      x402Version: 2,
      settled: true,
      mode: 'sandbox',
      network: SOLANA_NETWORKS.DEVNET_CAIP2,
      asset: CANONICAL_MINTS.DEVNET_USDC,
      amount: '0',
      payTo,
      timestamp: new Date().toISOString(),
    };
    const feed = buildConvictionFeedPayload({
      arena,
      calls,
      calibration,
      leaderboard,
      cleanOrigin,
      mode: 'sandbox',
      settlement,
    });
    return new Response(JSON.stringify(feed, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'PAYMENT-RESPONSE': encodeHeaderJson(settlement),
        ...X402_CORS_HEADERS,
      },
    });
  }

  const paymentHeader =
    request.headers.get('PAYMENT-SIGNATURE') ||
    request.headers.get('X-PAYMENT') ||
    '';

  if (paymentHeader) {
    const check = validatePaymentSignatureHeader(paymentHeader);
    let rejectReason = check.reason || 'Invalid Payment Signature';
    if (check.valid) {
      const onchainCheck =
        typeof verifyPaymentFn === 'function'
          ? await verifyPaymentFn({ signature: check.signature, network: check.network, payTo, env })
          : await verifyDevnetTransactionSignature(check.signature, env);

      if (onchainCheck?.verified === true) {
        const settlement = {
          x402Version: 2,
          settled: true,
          onchainConfirmed: true,
          confirmationStatus: onchainCheck.confirmationStatus || 'confirmed',
          slot: onchainCheck.slot ?? null,
          mode: check.mode,
          network: check.network,
          asset: CANONICAL_MINTS.DEVNET_USDC,
          amount: '1000',
          payTo,
          transaction: check.signature,
          payer: check.payer,
          timestamp: new Date().toISOString(),
        };
        const feed = buildConvictionFeedPayload({
          arena,
          calls,
          calibration,
          leaderboard,
          cleanOrigin,
          mode: 'paid',
          settlement,
        });
        return new Response(JSON.stringify(feed, null, 2), {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'PAYMENT-RESPONSE': encodeHeaderJson(settlement),
            ...X402_CORS_HEADERS,
          },
        });
      }

      rejectReason =
        onchainCheck?.reason ||
        'Submitted Devnet transaction signature could not be confirmed on-chain';
    }

    const paymentRequired = buildPaymentRequiredObject(cleanOrigin, payTo);
    return new Response(
      JSON.stringify(
        {
          ok: false,
          error: 'Unverified Payment Signature',
          detail: rejectReason,
          ...paymentRequired,
          sandboxHint: 'POST /api/x402/conviction-feed?sandbox=1 for free judge preview',
          attribution: APP_META.attribution,
        },
        null,
        2
      ),
      {
        status: 402,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'PAYMENT-REQUIRED': encodeHeaderJson(paymentRequired),
          ...X402_CORS_HEADERS,
        },
      }
    );
  }

  // Standard x402 v2 Payment Required challenge (GET discovery or unpaid POST)
  const paymentRequired = buildPaymentRequiredObject(cleanOrigin, payTo);
  return new Response(
    JSON.stringify(
      {
        ok: false,
        error: 'Payment Required',
        ...paymentRequired,
        sandboxHint: 'POST /api/x402/conviction-feed?sandbox=1 for free judge preview',
        discovery: {
          endpoint: `${cleanOrigin}/api/x402/conviction-feed`,
          methods: ['GET', 'POST'],
          paymentHeaders: ['PAYMENT-SIGNATURE', 'X-PAYMENT'],
          sandboxUrl: `${cleanOrigin}/api/x402/conviction-feed?sandbox=1`,
          price: '0.001 Devnet USDC (1000 atomic units)',
        },
        attribution: APP_META.attribution,
      },
      null,
      2
    ),
    {
      status: 402,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'PAYMENT-REQUIRED': encodeHeaderJson(paymentRequired),
        ...X402_CORS_HEADERS,
      },
    }
  );
}
