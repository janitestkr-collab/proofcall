/**
 * ProofCall Solana Actions v2.1.3 (Dialect Blinks) + 2-Step Action Chaining (`links.next`)
 * Zero npm dependencies.
 */

import {
  AGENT_MAP,
  APP_META,
  SOLANA_NETWORKS,
  estimateSwapUsdValue,
  formatFixedSafe,
  isValidSolanaBase58,
} from '../contracts/schema.mjs';
import { buildUserFadeMemoTx } from '../solana/ed25519-memo.mjs';
import { buildAndSimulateBackSwap } from '../solana/jupiter.mjs';

export const SOLANA_ACTIONS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, Content-Encoding, Accept-Encoding, Accept-Version, X-Action-Version, X-Blockchain-Ids',
  'Access-Control-Expose-Headers': 'X-Action-Version, X-Blockchain-Ids',
  'X-Action-Version': '2.1.3',
  'X-Blockchain-Ids': `${SOLANA_NETWORKS.DEVNET_CAIP2},${SOLANA_NETWORKS.MAINNET_CAIP2}`,
});

function actionJsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...SOLANA_ACTIONS_HEADERS,
      ...extraHeaders,
    },
  });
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

export function handleActionsOptions() {
  return new Response(null, {
    status: 204,
    headers: SOLANA_ACTIONS_HEADERS,
  });
}

export function handleActionsJson() {
  return actionJsonResponse({
    rules: [
      { pathPattern: '/api/actions/**', apiPath: '/api/actions/**' },
      { pathPattern: '/call/*', apiPath: '/api/actions/call/*' },
    ],
  });
}

export function handleActionCallGet(request, call, origin) {
  if (!call) {
    return actionJsonResponse({ message: 'Prediction call not found' }, 404);
  }
  const cleanOrigin = normalizeOrigin(origin, request);
  const agentName = call.agentName || AGENT_MAP[call.agentId]?.name || call.agentId;
  const confPct = Math.round(Number(call.confidence || 0) * 100);
  const entryFormatted = formatFixedSafe(call.entryPriceUsd, Number(call.entryPriceUsd) < 1 ? 6 : 2);
  const hashPrefix = String(call.evidenceHash || '').slice(0, 16) || 'unhashed';
  const encodedId = encodeURIComponent(call.id);

  return actionJsonResponse({
    type: 'action',
    icon: `${cleanOrigin}/icon.svg`,
    title: `ProofCall: ${call.direction} ${call.symbol} (${confPct}% conf)`,
    description:
      `${agentName} called ${call.direction} ${call.symbol} at $${entryFormatted} ` +
      `(${confPct}% confidence, ${call.horizonMinutes || 60}m horizon). ` +
      `Pre-move SHA-256: ${hashPrefix}. ${APP_META.attribution.text}.`,
    label: `Fade or Back ${call.symbol}`,
    links: {
      actions: [
        {
          type: 'transaction',
          label: 'FADE (Devnet Counter-Vow)',
          href: `/api/actions/call/${encodedId}?side=fade`,
        },
        {
          type: 'transaction',
          label: 'BACK 0.05 SOL (Jupiter)',
          href: `/api/actions/call/${encodedId}?side=back&amount=0.05`,
        },
        {
          type: 'transaction',
          label: 'BACK Custom SOL (Jupiter)',
          href: `/api/actions/call/${encodedId}?side=back&amount={amount}`,
          parameters: [
            {
              name: 'amount',
              label: 'SOL amount (0.005 - 2.0)',
              required: true,
            },
          ],
        },
      ],
    },
  });
}

export async function handleActionCallPost(request, call, origin, env = {}, kvStore = null) {
  if (!call) {
    return actionJsonResponse({ message: 'Prediction call not found' }, 404);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return actionJsonResponse({ message: 'Invalid JSON request body; expected { account }' }, 400);
  }

  const account = typeof body?.account === 'string' ? body.account.trim() : '';
  if (!isValidSolanaBase58(account)) {
    return actionJsonResponse(
      { message: 'Invalid or missing Solana Base58 account public key' },
      400
    );
  }

  const url = new URL(request.url);
  const rawSide = (url.searchParams.get('side') || body?.side || 'fade').toLowerCase();
  const side = rawSide === 'back' ? 'back' : 'fade';
  const amountParam = url.searchParams.get('amount') ?? body?.amountSol ?? 0.05;
  const cleanOrigin = normalizeOrigin(origin, request);
  const encodedId = encodeURIComponent(call.id);
  const receiptHref = `${cleanOrigin}/api/actions/call/${encodedId}/receipt?side=${side}`;

  try {
    if (side === 'back') {
      const swap = await buildAndSimulateBackSwap({
        call,
        amountSol: Number(amountParam),
        userPublicKey: account,
        env,
      });

      if (kvStore && typeof kvStore.recordCrowdAction === 'function') {
        try {
          const approxUsd = estimateSwapUsdValue(swap, call);
          await kvStore.recordCrowdAction(call.id, 'back', approxUsd);
        } catch {
          // Crowd counter update is non-blocking for Blink signing
        }
      }

      const routeText = swap.routeLabels.length > 0 ? swap.routeLabels.join(' -> ') : 'Jupiter v1';
      return actionJsonResponse(
        {
          type: 'transaction',
          transaction: swap.swapTransaction,
          message: `BACK ${call.symbol}: Swap ${swap.inputAmountSol} SOL -> ~${swap.estimatedOutUi} ${swap.outputSymbol} via ${routeText}`,
          links: {
            next: {
              type: 'post',
              href: receiptHref,
            },
          },
        },
        200,
        { 'X-Blockchain-Ids': SOLANA_NETWORKS.MAINNET_CAIP2 }
      );
    }

    // Default: FADE (Devnet SPL Memo Counter-Vow)
    const fade = await buildUserFadeMemoTx({
      userPubkeyBase58: account,
      callId: call.id,
      env,
    });

    if (kvStore && typeof kvStore.recordCrowdAction === 'function') {
      try {
        await kvStore.recordCrowdAction(call.id, 'fade', 0);
      } catch {
        // Non-blocking
      }
    }

    const agentName = call.agentName || AGENT_MAP[call.agentId]?.name || call.agentId;
    return actionJsonResponse(
      {
        type: 'transaction',
        transaction: fade.transaction,
        message: `FADE ${agentName} on ${call.symbol}: Sign Devnet Counter-Vow (${fade.memo})`,
        links: {
          next: {
            type: 'post',
            href: receiptHref,
          },
        },
      },
      200,
      { 'X-Blockchain-Ids': SOLANA_NETWORKS.DEVNET_CAIP2 }
    );
  } catch (err) {
    return actionJsonResponse(
      { message: `Failed to build ${side} transaction: ${err.message}` },
      502
    );
  }
}

export async function handleActionReceiptPost(request, call, origin) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const url = new URL(request.url);
  const side = (url.searchParams.get('side') || 'fade').toLowerCase() === 'back' ? 'back' : 'fade';
  const cleanOrigin = normalizeOrigin(origin, request);
  const account = typeof body?.account === 'string' ? body.account.trim() : '';
  const signature = typeof body?.signature === 'string' ? body.signature.trim() : '';
  const shortAccount = account ? `${account.slice(0, 6)}...${account.slice(-4)}` : 'wallet';
  const callSymbol = call?.symbol || 'Solana Call';
  const callId = call?.id || 'unknown';

  const sigNote = signature ? ` Tx signature: ${signature}.` : '';
  const chainHeader = side === 'back' ? SOLANA_NETWORKS.MAINNET_CAIP2 : SOLANA_NETWORKS.DEVNET_CAIP2;
  return actionJsonResponse(
    {
      type: 'completed',
      icon: `${cleanOrigin}/icon.svg`,
      title:
        side === 'back'
          ? `ProofCall Back Confirmed — ${callSymbol}`
          : `ProofCall Counter-Vow Recorded — ${callSymbol}`,
      description:
        `${shortAccount} submitted a ${side.toUpperCase()} action on call ${callId}.${sigNote} ` +
        `Pre-move commitment remains auditable at ${cleanOrigin}/api/calls/${encodeURIComponent(callId)}/verify. ` +
        `${APP_META.attribution.text}.`,
      label: side === 'back' ? 'Back Recorded' : 'Counter-Vow Recorded',
    },
    200,
    { 'X-Blockchain-Ids': chainHeader }
  );
}
