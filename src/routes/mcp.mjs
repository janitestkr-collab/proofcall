/**
 * ProofCall Streamable HTTP MCP Server (`/api/mcp`, JSON-RPC 2.0, Protocol 2025-03-26)
 * Exposes 3 agent-callable tools:
 *   1. get_live_calls
 *   2. verify_call_proof
 *   3. build_back_or_fade_tx
 * Zero npm dependencies.
 */

import {
  APP_META,
  SOLANA_NETWORKS,
  buildCommitmentProofPayload,
  isValidSolanaBase58,
} from '../contracts/schema.mjs';
import {
  buildUserFadeMemoTx,
  verifySignedMemoTx,
} from '../solana/ed25519-memo.mjs';
import { buildAndSimulateBackSwap } from '../solana/jupiter.mjs';

export const MCP_PROTOCOL_VERSION = '2025-03-26';

export const MCP_CORS_HEADERS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Expose-Headers': 'MCP-Protocol-Version',
  'MCP-Protocol-Version': MCP_PROTOCOL_VERSION,
});

export const MCP_TOOLS = Object.freeze([
  Object.freeze({
    name: 'get_live_calls',
    description:
      'Retrieve active and resolved ProofCall Solana prediction calls alongside the Brier-calibrated agent leaderboard.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          enum: ['ALL', 'OPEN', 'RESOLVED'],
          description: 'Filter calls by lifecycle status (default ALL)',
        },
        agentId: {
          type: 'string',
          description: 'Optional agent ID filter (rwa-gap-hunter, smart-money-shadow, narrative-contrarian)',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 60,
          description: 'Maximum calls to return (default 20)',
        },
      },
      additionalProperties: false,
    },
  }),
  Object.freeze({
    name: 'verify_call_proof',
    description:
      'Independently recompute the SHA-256 pre-move commitment hash and cryptographically verify the Ed25519 Solana Memo transaction signature for a call.',
    inputSchema: {
      type: 'object',
      properties: {
        callId: {
          type: 'string',
          description: 'Unique ProofCall prediction call ID',
        },
      },
      required: ['callId'],
      additionalProperties: false,
    },
  }),
  Object.freeze({
    name: 'build_back_or_fade_tx',
    description:
      'Build a real Jupiter Swap v1 transaction with live Mainnet simulateTransaction dry-run (side=back) or a Solana Devnet Counter-Vow Memo transaction with Blink URL (side=fade).',
    inputSchema: {
      type: 'object',
      properties: {
        callId: {
          type: 'string',
          description: 'Unique ProofCall prediction call ID',
        },
        side: {
          type: 'string',
          enum: ['back', 'fade'],
          description: 'Choose back (Jupiter Mainnet swap) or fade (Devnet Counter-Vow Memo)',
        },
        amountSol: {
          type: 'number',
          minimum: 0.005,
          maximum: 2.0,
          description: 'SOL amount for back swap (default 0.05)',
        },
        userPublicKey: {
          type: 'string',
          description: 'Optional Solana Base58 wallet public key',
        },
      },
      required: ['callId', 'side'],
      additionalProperties: false,
    },
  }),
]);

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

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...MCP_CORS_HEADERS,
    },
  });
}

function rpcSuccess(id, result) {
  return jsonResponse({ jsonrpc: '2.0', id, result }, 200);
}

function rpcError(id, code, message, data = undefined, httpStatus = 200) {
  return jsonResponse(
    {
      jsonrpc: '2.0',
      id: id ?? null,
      error: {
        code,
        message,
        ...(data !== undefined ? { data } : {}),
      },
    },
    httpStatus
  );
}

/**
 * Reusable SHA-256 commitment + Ed25519 Solana Memo verification helper.
 */
export async function verifyCallCommitment(call) {
  const recomputed = await buildCommitmentProofPayload(call);
  const sha256Match = recomputed.evidenceHash === call.evidenceHash;
  const proof = call.commitProof || call.onchain || {};
  const signedTxBase64 = proof.signedTxBase64 || call.signedTxBase64 || null;

  let txVerification = null;
  if (signedTxBase64) {
    txVerification = await verifySignedMemoTx(signedTxBase64);
  }

  // When a signed transaction is present, require decoded tx memo directly (never mask a corrupt tx with stored strings)
  const memoText = signedTxBase64
    ? txVerification?.memo || null
    : call.commitmentPayload || call.memo || proof.memoText || proof.memo || null;
  const memoMatch = Boolean(memoText && memoText === recomputed.memo);
  const ed25519Verified = Boolean(txVerification?.ed25519Verified);
  const signerMatch = Boolean(txVerification?.signerPublicKey &&
    (!proof.signerPublicKey || txVerification.signerPublicKey === proof.signerPublicKey));
  const verified = Boolean(sha256Match && memoMatch && ed25519Verified && txVerification?.valid && signerMatch);

  return {
    ok: verified,
    verified,
    callId: call.id,
    symbol: call.symbol,
    direction: call.direction,
    agentId: call.agentId,
    sha256Match,
    signerMatch,
    storedEvidenceHash: call.evidenceHash,
    recomputedEvidenceHash: recomputed.evidenceHash,
    expectedMemo: recomputed.memo,
    memoFound: memoText,
    memoMatch,
    ed25519Verified,
    onchainStatus: proof.onchainStatus || call.onchainStatus || 'UNKNOWN',
    signerPublicKey: txVerification?.signerPublicKey || proof.signerPublicKey || null,
    signature: txVerification?.signature || proof.signature || null,
    blockhash: txVerification?.blockhash || proof.blockhash || null,
    slot: proof.slot ?? null,
    solscanUrl: proof.solscanUrl || proof.explorerUrl || null,
    signerExplorerUrl: proof.signerExplorerUrl || null,
    txVerification,
    attribution: APP_META.attribution,
  };
}

export async function handleMcpRequest(request, ctx = {}) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
  }

  const cleanOrigin = normalizeOrigin(ctx.origin, request);

  if (request.method === 'GET') {
    return jsonResponse({
      name: 'proofcall-mcp',
      version: APP_META.version,
      protocolVersion: MCP_PROTOCOL_VERSION,
      transport: 'streamable-http',
      endpoint: `${cleanOrigin}/api/mcp`,
      capabilities: {
        tools: { listChanged: false },
      },
      tools: MCP_TOOLS,
      attribution: APP_META.attribution,
    });
  }

  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method Not Allowed' }, 405);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return rpcError(null, -32700, 'Parse error: invalid JSON body', undefined, 400);
  }

  if (!body || typeof body !== 'object' || body.jsonrpc !== '2.0' || typeof body.method !== 'string') {
    return rpcError(body?.id ?? null, -32600, 'Invalid Request: expected JSON-RPC 2.0 payload', undefined, 400);
  }

  const { id, method, params = {} } = body;

  if (method === 'initialize') {
    return rpcSuccess(id ?? null, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {
        tools: { listChanged: false },
      },
      serverInfo: {
        name: 'proofcall-mcp',
        version: APP_META.version,
      },
      instructions:
        'ProofCall MCP server: call get_live_calls for Brier-calibrated Solana predictions, verify_call_proof for independent SHA-256 + Ed25519 verification, or build_back_or_fade_tx for Jupiter Mainnet swap dry-run / Devnet Counter-Vow.',
    });
  }

  if (method === 'notifications/initialized') {
    if (id === undefined || id === null) {
      return new Response(null, { status: 202, headers: MCP_CORS_HEADERS });
    }
    return rpcSuccess(id, { ok: true });
  }

  if (method === 'ping') {
    return rpcSuccess(id ?? null, {});
  }

  if (method === 'tools/list') {
    return rpcSuccess(id ?? null, {
      tools: MCP_TOOLS,
    });
  }

  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const calls = Array.isArray(ctx.calls) ? ctx.calls : [];
    const leaderboard = Array.isArray(ctx.leaderboard) ? ctx.leaderboard : [];

    try {
      if (toolName === 'get_live_calls') {
        const statusFilter = String(args.status || 'ALL').toUpperCase();
        const agentFilter = typeof args.agentId === 'string' && args.agentId.trim()
          ? args.agentId.trim()
          : null;
        const limit = Math.min(60, Math.max(1, Math.round(Number(args.limit || 20))));

        let filtered = calls;
        if (statusFilter === 'OPEN') {
          filtered = filtered.filter((c) => !c.status || c.status === 'OPEN' || c.status === 'ACTIVE');
        } else if (statusFilter === 'RESOLVED') {
          filtered = filtered.filter((c) => c.status === 'RESOLVED');
        }
        if (agentFilter) {
          filtered = filtered.filter((c) => c.agentId === agentFilter);
        }

        const slice = filtered.slice(0, limit);
        const resultPayload = {
          count: slice.length,
          totalCalls: calls.length,
          filter: { status: statusFilter, agentId: agentFilter, limit },
          arena: ctx.arena || null,
          leaderboard,
          calls: slice,
          attribution: APP_META.attribution,
        };

        return rpcSuccess(id ?? null, {
          content: [{ type: 'text', text: JSON.stringify(resultPayload, null, 2) }],
          structuredContent: resultPayload,
          isError: false,
        });
      }

      if (toolName === 'verify_call_proof') {
        const callId = typeof args.callId === 'string' ? args.callId.trim() : '';
        if (!callId) {
          return rpcError(id ?? null, -32602, 'Invalid params: callId is required');
        }
        const call = calls.find((c) => c.id === callId);
        if (!call) {
          const notFound = { ok: false, error: `Call not found: ${callId}` };
          return rpcSuccess(id ?? null, {
            content: [{ type: 'text', text: JSON.stringify(notFound, null, 2) }],
            structuredContent: notFound,
            isError: true,
          });
        }

        const verification = typeof ctx.verifyCallFn === 'function'
          ? await ctx.verifyCallFn(call)
          : await verifyCallCommitment(call);

        return rpcSuccess(id ?? null, {
          content: [{ type: 'text', text: JSON.stringify(verification, null, 2) }],
          structuredContent: verification,
          isError: false,
        });
      }

      if (toolName === 'build_back_or_fade_tx') {
        const callId = typeof args.callId === 'string' ? args.callId.trim() : '';
        const side = String(args.side || '').toLowerCase();
        if (!callId || (side !== 'back' && side !== 'fade')) {
          return rpcError(id ?? null, -32602, 'Invalid params: callId and side ("back"|"fade") are required');
        }

        const call = calls.find((c) => c.id === callId);
        if (!call) {
          const notFound = { ok: false, error: `Call not found: ${callId}` };
          return rpcSuccess(id ?? null, {
            content: [{ type: 'text', text: JSON.stringify(notFound, null, 2) }],
            structuredContent: notFound,
            isError: true,
          });
        }

        let payload;
        if (side === 'back') {
          const swapResult = typeof ctx.backSwapFn === 'function'
            ? await ctx.backSwapFn({
                call,
                amountSol: args.amountSol,
                userPublicKey: args.userPublicKey,
              })
            : await buildAndSimulateBackSwap({
                call,
                amountSol: args.amountSol ?? 0.05,
                userPublicKey: args.userPublicKey || null,
                env: ctx.env || {},
              });
          payload = {
            side: 'back',
            callId: call.id,
            symbol: call.symbol,
            direction: call.direction,
            ...swapResult,
            attribution: APP_META.attribution,
          };
        } else {
          const userPubkey = isValidSolanaBase58(args.userPublicKey)
            ? args.userPublicKey.trim()
            : SOLANA_NETWORKS.DEMO_SIM_WALLET;
          const fadeResult = typeof ctx.fadeMemoFn === 'function'
            ? await ctx.fadeMemoFn({ call, userPublicKey: userPubkey })
            : await buildUserFadeMemoTx({
                userPubkeyBase58: userPubkey,
                callId: call.id,
                env: ctx.env || {},
              });
          const actionApiUrl = `${cleanOrigin}/api/actions/call/${encodeURIComponent(call.id)}`;
          payload = {
            side: 'fade',
            callId: call.id,
            symbol: call.symbol,
            direction: call.direction,
            ...fadeResult,
            blinkApiUrl: actionApiUrl,
            blinkActionUrl: `${actionApiUrl}?side=fade`,
            dialToUrl: `https://dial.to/?action=${encodeURIComponent(`solana-action:${actionApiUrl}`)}`,
            attribution: APP_META.attribution,
          };
        }

        return rpcSuccess(id ?? null, {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
          isError: false,
        });
      }

      return rpcError(id ?? null, -32601, `Unknown tool: ${toolName}`);
    } catch (err) {
      const failure = { ok: false, error: err.message };
      return rpcSuccess(id ?? null, {
        content: [{ type: 'text', text: JSON.stringify(failure, null, 2) }],
        structuredContent: failure,
        isError: true,
      });
    }
  }

  return rpcError(id ?? null, -32601, `Method not found: ${method}`);
}
