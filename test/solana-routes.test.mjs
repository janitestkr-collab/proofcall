/**
 * ProofCall W2 Verification Suite
 * Independently verifies:
 *   1. Solana Ed25519 signing, Legacy Memo serialization, cryptographic verification & live Devnet RPC
 *   2. Live Jupiter Swap v1 quote + swap + live Solana Mainnet simulateTransaction on NVDAx
 *   3. Solana Actions v2.1.3 (/actions.json, GET/POST call Blink, 2-step links.next /receipt)
 *   4. x402 v2 (HTTP 402 + Base64 PAYMENT-REQUIRED, ?sandbox=1 + PAYMENT-RESPONSE, paid header)
 *   5. Streamable HTTP MCP (/api/mcp: initialize, tools/list, tools/call x3)
 *   6. Unified Worker Router smoke test (src/worker.mjs)
 *
 * Security: loads local Devnet keypair ONLY in memory for testing; NEVER prints any private key material.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  APP_META,
  CANONICAL_MINTS,
  SOLANA_NETWORKS,
  buildCommitmentProofPayload,
  isValidSolanaBase58,
} from '../src/contracts/schema.mjs';
import {
  base64ToBytes,
  bytesToBase64,
  buildUserFadeMemoTx,
  checkDevnetSignerStatus,
  loadDevnetSigner,
  stampMemoOnDevnet,
  verifySignedMemoTx,
} from '../src/solana/ed25519-memo.mjs';
import {
  buildAndSimulateBackSwap,
  getJupiterQuote,
} from '../src/solana/jupiter.mjs';
import {
  SOLANA_ACTIONS_HEADERS,
  handleActionCallGet,
  handleActionCallPost,
  handleActionReceiptPost,
  handleActionsJson,
} from '../src/routes/actions.mjs';
import { handleX402ConvictionFeed } from '../src/routes/x402.mjs';
import { handleMcpRequest } from '../src/routes/mcp.mjs';
import worker from '../src/worker.mjs';

const LOCAL_KEY_PATH = process.env.PROOFCALL_DEVNET_KEY_FILE || '';
const ORIGIN = 'https://proofcall.quiet-ledger-27a12e8884b5.workers.dev';
const NVDAX_MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh';

async function loadTestSignerEnv() {
  if (LOCAL_KEY_PATH && fs.existsSync(LOCAL_KEY_PATH)) {
    const parsed = JSON.parse(fs.readFileSync(LOCAL_KEY_PATH, 'utf8'));
    return {
      source: 'local-key-file',
      expectedPublicKey: parsed.publicKey || null,
      pkcs8Env: { DEVNET_SIGNER_SECRET_B64: parsed.pkcs8Base64 },
      secret64Env: parsed.secret64Base64 ? { DEVNET_SIGNER_SECRET_B64: parsed.secret64Base64 } : null,
      seedHexEnv: parsed.seed32Hex ? { AGENT_DEVNET_KEY_HEX: parsed.seed32Hex } : null,
    };
  }
  const kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', kp.privateKey));
  return {
    source: 'ephemeral-webcrypto',
    expectedPublicKey: null,
    pkcs8Env: { DEVNET_SIGNER_SECRET_B64: bytesToBase64(pkcs8) },
    secret64Env: null,
    seedHexEnv: null,
  };
}

function decodeBase64JsonHeader(headerValue) {
  assert.ok(headerValue && headerValue.length > 0, 'Expected non-empty Base64 header');
  const bytes = base64ToBytes(headerValue);
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function runTests() {
  console.log('=== ProofCall W2 Solana, Jupiter, Actions v2.1.3, x402 v2 & MCP Verification ===');

  // -------------------------------------------------------------------------
  // TEST 1: Ed25519 Sign + Serialize + Verify + Live Devnet RPC
  // -------------------------------------------------------------------------
  console.log('\n[1/6] Testing Ed25519 Memo signing, key formats, verification & live Devnet RPC...');
  const keyInfo = await loadTestSignerEnv();
  const signerPkcs8 = await loadDevnetSigner(keyInfo.pkcs8Env);
  assert.equal(signerPkcs8.configured, true);
  assert.ok(isValidSolanaBase58(signerPkcs8.publicKeyBase58), 'Derived pubkey must be valid Base58');
  if (keyInfo.expectedPublicKey) {
    assert.equal(signerPkcs8.publicKeyBase58, keyInfo.expectedPublicKey, 'PKCS8 pubkey must match key file');
  }
  if (keyInfo.secret64Env) {
    const signer64 = await loadDevnetSigner(keyInfo.secret64Env);
    assert.equal(signer64.publicKeyBase58, signerPkcs8.publicKeyBase58, '64-byte secret must derive identical pubkey');
  }
  if (keyInfo.seedHexEnv) {
    const signerHex = await loadDevnetSigner(keyInfo.seedHexEnv);
    assert.equal(signerHex.publicKeyBase58, signerPkcs8.publicKeyBase58, '32-byte seed hex must derive identical pubkey');
  }

  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + 240 * 60_000).toISOString();
  const mockCallDraft = {
    id: 'pc_test_nvdax_001',
    agentId: 'rwa-gap-hunter',
    agentName: 'RWA Gap Hunter',
    symbol: 'NVDAx',
    mint: NVDAX_MINT,
    decimals: 8,
    direction: 'LONG',
    horizonMinutes: 240,
    confidence: 0.74,
    entryPriceUsd: 136.42,
    gapBps: -38,
    status: 'OPEN',
    createdAt: nowIso,
    expiresAt: expiresIso,
    steps: [
      { step: 1, endpoint: 'coingecko/rwas', status: 'OK', fetchedAt: nowIso },
      { step: 2, endpoint: 'coingecko/tickers', status: 'OK', fetchedAt: nowIso },
      { step: 3, endpoint: 'jupiter/quote', status: 'OK', fetchedAt: nowIso },
      { step: 4, endpoint: 'coingecko/insights', status: 'OK', fetchedAt: nowIso },
      { step: 5, endpoint: 'proofcall/conviction', status: 'OK', fetchedAt: nowIso },
    ],
  };

  const commitPayload = await buildCommitmentProofPayload(mockCallDraft);
  const stampRes = await stampMemoOnDevnet({
    memo: commitPayload.memo,
    env: keyInfo.pkcs8Env,
  });

  assert.equal(stampRes.ed25519Verified, true, 'stampMemoOnDevnet must verify Ed25519 locally');
  assert.ok(Number(stampRes.slot) > 0, `Expected live Devnet slot > 0, got ${stampRes.slot}`);
  assert.ok(isValidSolanaBase58(stampRes.blockhash), 'Expected live Devnet Base58 blockhash');
  assert.ok(typeof stampRes.signature === 'string' && stampRes.signature.length >= 64, 'Expected Base58 signature');
  assert.ok(
    stampRes.onchainStatus === 'CONFIRMED_DEVNET' ||
      stampRes.onchainStatus === 'SIGNED_AWAITING_DEVNET_FAUCET',
    `Unexpected onchainStatus: ${stampRes.onchainStatus}`
  );
  if (stampRes.onchainStatus === 'CONFIRMED_DEVNET') {
    assert.equal(stampRes.txBroadcastOk, true);
    assert.ok(stampRes.solscanUrl.includes(stampRes.signature));
  } else {
    assert.equal(stampRes.solscanUrl, null);
    assert.ok(stampRes.signerExplorerUrl.includes(stampRes.signerPublicKey));
    assert.equal(stampRes.balanceLamports, 0);
  }

  const verifiedTx = await verifySignedMemoTx(stampRes.signedTxBase64);
  assert.equal(verifiedTx.valid, true, 'verifySignedMemoTx must return valid=true');
  assert.equal(verifiedTx.ed25519Verified, true, 'verifySignedMemoTx must cryptographically verify Ed25519');
  assert.equal(verifiedTx.signerPublicKey, signerPkcs8.publicKeyBase58);
  assert.equal(verifiedTx.memo, commitPayload.memo);
  assert.equal(verifiedTx.memoProgramValid, true);

  // Tamper check: flip 1 byte inside message and verify signature fails
  const rawTxBytes = base64ToBytes(stampRes.signedTxBase64);
  rawTxBytes[rawTxBytes.length - 1] ^= 0x01;
  const tamperedCheck = await verifySignedMemoTx(bytesToBase64(rawTxBytes));
  assert.equal(tamperedCheck.ed25519Verified, false, 'Tampered tx must fail Ed25519 verification');

  const signerStatus = await checkDevnetSignerStatus(keyInfo.pkcs8Env);
  assert.equal(signerStatus.configured, true);
  assert.equal(signerStatus.publicKey, signerPkcs8.publicKeyBase58);
  assert.ok(signerStatus.explorerUrl.includes(signerPkcs8.publicKeyBase58));

  const fadeTx = await buildUserFadeMemoTx({
    userPubkeyBase58: SOLANA_NETWORKS.DEMO_SIM_WALLET,
    callId: mockCallDraft.id,
  });
  assert.equal(fadeTx.ok, true);
  assert.equal(fadeTx.unsigned, true);
  assert.ok(fadeTx.memo.startsWith(`PROOFCALL|v1|FADE|${mockCallDraft.id}|`));
  const parsedFade = await verifySignedMemoTx(fadeTx.transaction);
  assert.equal(parsedFade.isUnsigned, true);
  assert.equal(parsedFade.memoProgramValid, true);
  assert.equal(parsedFade.memo, fadeTx.memo);

  console.log(
    `  PASS [1/6]: keySource=${keyInfo.source}, signer=${signerPkcs8.publicKeyBase58}, status=${stampRes.onchainStatus}, slot=${stampRes.slot}, ed25519Verified=true, tamperRejected=true`
  );

  // Assemble full verified mock call for downstream route tests
  const mockCall = {
    ...mockCallDraft,
    evidenceHash: commitPayload.evidenceHash,
    commitmentPayload: commitPayload.memo,
    commitProof: stampRes,
    crowd: { backs: 0, fades: 0, backVolumeUsd: 0, fadeCount: 0, lastActionAt: null },
  };

  // -------------------------------------------------------------------------
  // TEST 2: Live Jupiter Swap v1 Quote + Swap + Live Mainnet simulateTransaction
  // -------------------------------------------------------------------------
  console.log('\n[2/6] Testing live Jupiter Swap v1 + Mainnet simulateTransaction on NVDAx...');
  const quoteOnly = await getJupiterQuote({
    inputMint: CANONICAL_MINTS.SOL,
    outputMint: NVDAX_MINT,
    amountAtomic: 50_000_000,
    slippageBps: 100,
  });
  assert.equal(quoteOnly.ok, true);
  assert.ok(Number(quoteOnly.outAmount) > 0, 'Expected positive NVDAx outAmount');

  const backSim = await buildAndSimulateBackSwap({
    call: mockCall,
    amountSol: 0.05,
  });
  assert.equal(backSim.ok, true);
  assert.equal(backSim.inputSymbol, 'SOL');
  assert.equal(backSim.outputMint, NVDAX_MINT);
  assert.equal(backSim.outputSymbol, 'NVDAx');
  assert.ok(backSim.estimatedOutUi > 0, 'Expected estimatedOutUi > 0');
  assert.ok(typeof backSim.swapTransaction === 'string' && backSim.swapTransaction.length > 100);
  assert.equal(backSim.simulation.ok, true, `Expected Mainnet sim ok=true, got err=${JSON.stringify(backSim.simulation.err)}`);
  assert.equal(backSim.simulation.err, null);
  assert.ok(backSim.simulation.unitsConsumed > 0, 'Expected unitsConsumed > 0');

  console.log(
    `  PASS [2/6]: 0.05 SOL -> ~${backSim.estimatedOutUi} NVDAx via [${backSim.routeLabels.join(' -> ')}], Mainnet sim ok=true, CU=${backSim.simulation.unitsConsumed}`
  );

  // -------------------------------------------------------------------------
  // TEST 3: Solana Actions v2.1.3 + 2-Step links.next Action Chaining
  // -------------------------------------------------------------------------
  console.log('\n[3/6] Testing Solana Actions v2.1.3 + links.next chaining...');
  const actionsJsonRes = handleActionsJson();
  assert.equal(actionsJsonRes.status, 200);
  assert.equal(actionsJsonRes.headers.get('X-Action-Version'), '2.1.3');
  assert.ok(actionsJsonRes.headers.get('X-Blockchain-Ids').includes(SOLANA_NETWORKS.DEVNET_CAIP2));
  assert.ok(actionsJsonRes.headers.get('X-Blockchain-Ids').includes(SOLANA_NETWORKS.MAINNET_CAIP2));
  const actionsRules = await actionsJsonRes.json();
  assert.equal(actionsRules.rules.length, 2);

  const actionGetReq = new Request(`${ORIGIN}/api/actions/call/${mockCall.id}`, { method: 'GET' });
  const actionGetRes = handleActionCallGet(actionGetReq, mockCall, ORIGIN);
  assert.equal(actionGetRes.status, 200);
  assert.equal(actionGetRes.headers.get('X-Action-Version'), '2.1.3');
  const actionGetBody = await actionGetRes.json();
  assert.equal(actionGetBody.type, 'action');
  assert.ok(actionGetBody.description.includes(APP_META.attribution.text));
  assert.ok(actionGetBody.links.actions.length >= 2);

  let crowdHit = null;
  const mockKv = {
    async recordCrowdAction(id, side, usd) {
      crowdHit = { id, side, usd };
    },
  };
  const actionPostReq = new Request(`${ORIGIN}/api/actions/call/${mockCall.id}?side=fade`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ account: SOLANA_NETWORKS.DEMO_SIM_WALLET }),
  });
  const actionPostRes = await handleActionCallPost(actionPostReq, mockCall, ORIGIN, {}, mockKv);
  assert.equal(actionPostRes.status, 200);
  assert.equal(actionPostRes.headers.get('X-Action-Version'), '2.1.3');
  assert.equal(actionPostRes.headers.get('X-Blockchain-Ids'), SOLANA_NETWORKS.DEVNET_CAIP2);
  const actionPostBody = await actionPostRes.json();
  assert.equal(actionPostBody.type, 'transaction');
  assert.ok(base64ToBytes(actionPostBody.transaction).length > 100);
  assert.equal(actionPostBody.links.next.type, 'post');
  assert.ok(actionPostBody.links.next.href.endsWith(`/api/actions/call/${mockCall.id}/receipt?side=fade`));
  assert.deepEqual(crowdHit, { id: mockCall.id, side: 'fade', usd: 0 });

  const actionBackReq = new Request(`${ORIGIN}/api/actions/call/${mockCall.id}?side=back&amount=0.05`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ account: SOLANA_NETWORKS.DEMO_SIM_WALLET }),
  });
  const actionBackRes = await handleActionCallPost(actionBackReq, mockCall, ORIGIN, {}, mockKv);
  assert.equal(actionBackRes.status, 200);
  assert.equal(actionBackRes.headers.get('X-Blockchain-Ids'), SOLANA_NETWORKS.MAINNET_CAIP2);
  const actionBackBody = await actionBackRes.json();
  assert.equal(actionBackBody.type, 'transaction');
  assert.ok(actionBackBody.links.next.href.endsWith(`/api/actions/call/${mockCall.id}/receipt?side=back`));

  const receiptReq = new Request(actionPostBody.links.next.href, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      account: SOLANA_NETWORKS.DEMO_SIM_WALLET,
      signature: stampRes.signature,
    }),
  });
  const receiptRes = await handleActionReceiptPost(receiptReq, mockCall, ORIGIN);
  assert.equal(receiptRes.status, 200);
  assert.equal(receiptRes.headers.get('X-Action-Version'), '2.1.3');
  const receiptBody = await receiptRes.json();
  assert.equal(receiptBody.type, 'completed');
  assert.equal(receiptBody.label, 'Counter-Vow Recorded');

  console.log('  PASS [3/6]: /actions.json, GET action, POST fade tx + links.next -> POST /receipt completed');

  // -------------------------------------------------------------------------
  // TEST 4: x402 v2 Payment Challenge, Sandbox Preview & Paid Header
  // -------------------------------------------------------------------------
  console.log('\n[4/6] Testing x402 v2 402 challenge, sandbox=1 & PAYMENT-SIGNATURE...');
  const x402Ctx = {
    arena: { dataTier: 'PUBLIC_FALLBACK', lastTickAt: nowIso },
    calls: [mockCall],
    calibration: null,
    leaderboard: [{ agentId: 'rwa-gap-hunter', rank: 1, weight: 0.36 }],
    origin: ORIGIN,
    signerPublicKey: signerPkcs8.publicKeyBase58,
  };

  const unpaidRes = await handleX402ConvictionFeed(
    new Request(`${ORIGIN}/api/x402/conviction-feed`, { method: 'POST' }),
    x402Ctx
  );
  assert.equal(unpaidRes.status, 402);
  const paymentRequired = decodeBase64JsonHeader(unpaidRes.headers.get('PAYMENT-REQUIRED'));
  assert.equal(paymentRequired.x402Version, 2);
  assert.equal(paymentRequired.accepts[0].amount, '1000');
  assert.equal(paymentRequired.accepts[0].asset, CANONICAL_MINTS.DEVNET_USDC);
  assert.equal(paymentRequired.accepts[0].network, SOLANA_NETWORKS.DEVNET_CAIP2);
  const unpaidBody = await unpaidRes.json();
  assert.ok(unpaidBody.sandboxHint.includes('?sandbox=1'));

  const sandboxRes = await handleX402ConvictionFeed(
    new Request(`${ORIGIN}/api/x402/conviction-feed?sandbox=1`, { method: 'POST' }),
    x402Ctx
  );
  assert.equal(sandboxRes.status, 200);
  const sandboxPayResp = decodeBase64JsonHeader(sandboxRes.headers.get('PAYMENT-RESPONSE'));
  assert.equal(sandboxPayResp.settled, true);
  assert.equal(sandboxPayResp.mode, 'sandbox');
  const sandboxBody = await sandboxRes.json();
  assert.equal(sandboxBody.ok, true);
  assert.equal(sandboxBody.convictionCalls.length, 1);

  // Bogus/unconfirmed signature must be rejected with HTTP 402
  const bogusRes = await handleX402ConvictionFeed(
    new Request(`${ORIGIN}/api/x402/conviction-feed`, {
      method: 'POST',
      headers: { 'PAYMENT-SIGNATURE': '1'.repeat(88) },
    }),
    {
      ...x402Ctx,
      verifyPaymentFn: async () => ({ verified: false, reason: 'Transaction signature not found on Solana Devnet' }),
    }
  );
  assert.equal(bogusRes.status, 402, 'Unconfirmed PAYMENT-SIGNATURE must return HTTP 402');

  const paidSigHeader = bytesToBase64(
    new TextEncoder().encode(
      JSON.stringify({
        x402Version: 2,
        network: SOLANA_NETWORKS.DEVNET_CAIP2,
        signature: stampRes.signature,
      })
    )
  );
  const paidRes = await handleX402ConvictionFeed(
    new Request(`${ORIGIN}/api/x402/conviction-feed`, {
      method: 'POST',
      headers: { 'PAYMENT-SIGNATURE': paidSigHeader },
    }),
    {
      ...x402Ctx,
      verifyPaymentFn: async ({ signature }) => ({
        verified: signature === stampRes.signature,
        confirmationStatus: 'confirmed',
        slot: stampRes.slot,
      }),
    }
  );
  assert.equal(paidRes.status, 200);
  const paidPayResp = decodeBase64JsonHeader(paidRes.headers.get('PAYMENT-RESPONSE'));
  assert.equal(paidPayResp.settled, true);
  assert.equal(paidPayResp.onchainConfirmed, true);
  assert.equal(paidPayResp.transaction, stampRes.signature);

  console.log('  PASS [4/6]: HTTP 402 + bogus sig rejected (402) + sandbox=1 HTTP 200 + verified PAYMENT-SIGNATURE HTTP 200');

  // -------------------------------------------------------------------------
  // TEST 5: Streamable HTTP MCP Server (`/api/mcp`)
  // -------------------------------------------------------------------------
  console.log('\n[5/6] Testing Streamable HTTP MCP (/api/mcp)...');
  const mcpCtx = {
    arena: { dataTier: 'PUBLIC_FALLBACK', totalCalls: 1 },
    calls: [mockCall],
    calibration: null,
    leaderboard: [{ agentId: 'rwa-gap-hunter', rank: 1, weight: 0.36 }],
    origin: ORIGIN,
  };

  const mcpGetRes = await handleMcpRequest(new Request(`${ORIGIN}/api/mcp`, { method: 'GET' }), mcpCtx);
  assert.equal(mcpGetRes.status, 200);
  const mcpMeta = await mcpGetRes.json();
  assert.equal(mcpMeta.name, 'proofcall-mcp');
  assert.equal(mcpMeta.protocolVersion, '2025-03-26');
  assert.equal(mcpMeta.tools.length, 3);

  async function mcpRpc(id, method, params = {}) {
    const r = await handleMcpRequest(
      new Request(`${ORIGIN}/api/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      }),
      mcpCtx
    );
    assert.equal(r.status, 200);
    return r.json();
  }

  const initResp = await mcpRpc(1, 'initialize', { protocolVersion: '2025-03-26' });
  assert.equal(initResp.result.protocolVersion, '2025-03-26');
  assert.equal(initResp.result.serverInfo.name, 'proofcall-mcp');

  const listResp = await mcpRpc(2, 'tools/list');
  assert.deepEqual(
    listResp.result.tools.map((t) => t.name),
    ['get_live_calls', 'verify_call_proof', 'build_back_or_fade_tx']
  );

  const liveCallsResp = await mcpRpc(3, 'tools/call', {
    name: 'get_live_calls',
    arguments: { status: 'OPEN', limit: 5 },
  });
  assert.equal(liveCallsResp.result.isError, false);
  assert.equal(liveCallsResp.result.structuredContent.count, 1);
  assert.equal(liveCallsResp.result.structuredContent.calls[0].id, mockCall.id);

  const verifyResp = await mcpRpc(4, 'tools/call', {
    name: 'verify_call_proof',
    arguments: { callId: mockCall.id },
  });
  assert.equal(verifyResp.result.isError, false);
  assert.equal(verifyResp.result.structuredContent.ok, true);
  assert.equal(verifyResp.result.structuredContent.verified, true);
  assert.equal(verifyResp.result.structuredContent.sha256Match, true);
  assert.equal(verifyResp.result.structuredContent.memoMatch, true);
  assert.equal(verifyResp.result.structuredContent.ed25519Verified, true);

  // Tamper check on thesis: must flip sha256Match/verified/ok to false
  const tamperedCall = { ...mockCall, thesis: 'TAMPERED POST-MOVE THESIS' };
  const tamperedVerifyRes = await handleMcpRequest(
    new Request(`${ORIGIN}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 41,
        method: 'tools/call',
        params: { name: 'verify_call_proof', arguments: { callId: tamperedCall.id } },
      }),
    }),
    { ...mcpCtx, calls: [tamperedCall] }
  );
  const tamperedVerifyBody = await tamperedVerifyRes.json();
  assert.equal(tamperedVerifyBody.result.structuredContent.sha256Match, false);
  assert.equal(tamperedVerifyBody.result.structuredContent.verified, false);
  assert.equal(tamperedVerifyBody.result.structuredContent.ok, false);

  const fadeToolResp = await mcpRpc(5, 'tools/call', {
    name: 'build_back_or_fade_tx',
    arguments: { callId: mockCall.id, side: 'fade' },
  });
  assert.equal(fadeToolResp.result.isError, false);
  assert.equal(fadeToolResp.result.structuredContent.ok, true);
  assert.ok(fadeToolResp.result.structuredContent.dialToUrl.includes('https://dial.to/?action='));

  const backToolResp = await mcpRpc(6, 'tools/call', {
    name: 'build_back_or_fade_tx',
    arguments: { callId: mockCall.id, side: 'back', amountSol: 0.05 },
  });
  assert.equal(backToolResp.result.isError, false);
  assert.equal(backToolResp.result.structuredContent.simulation.ok, true);
  assert.ok(backToolResp.result.structuredContent.simulation.unitsConsumed > 0);

  console.log('  PASS [5/6]: MCP initialize, tools/list(3), get_live_calls, verify_call_proof, build_back_or_fade_tx(fade+back)');

  // -------------------------------------------------------------------------
  // TEST 6: Unified Cloudflare Worker Router (`src/worker.mjs`)
  // -------------------------------------------------------------------------
  console.log('\n[6/6] Testing unified Worker router (src/worker.mjs)...');
  const healthRes = await worker.fetch(new Request(`${ORIGIN}/api/health`), keyInfo.pkcs8Env);
  assert.equal(healthRes.status, 200);
  const healthBody = await healthRes.json();
  assert.equal(healthBody.ok, true);
  assert.equal(healthBody.devnetSigner.configured, true);
  assert.equal(healthBody.devnetSigner.publicKey, signerPkcs8.publicKeyBase58);

  const wActionsRes = await worker.fetch(new Request(`${ORIGIN}/actions.json`), keyInfo.pkcs8Env);
  assert.equal(wActionsRes.status, 200);
  assert.equal(wActionsRes.headers.get('X-Action-Version'), '2.1.3');

  const wIconRes = await worker.fetch(new Request(`${ORIGIN}/icon.svg`), keyInfo.pkcs8Env);
  assert.equal(wIconRes.status, 200);
  assert.ok(wIconRes.headers.get('content-type').includes('image/svg+xml'));

  const wX402Res = await worker.fetch(
    new Request(`${ORIGIN}/api/x402/conviction-feed`, { method: 'POST' }),
    keyInfo.pkcs8Env
  );
  assert.equal(wX402Res.status, 402);

  const wMcpRes = await worker.fetch(new Request(`${ORIGIN}/api/mcp`), keyInfo.pkcs8Env);
  assert.equal(wMcpRes.status, 200);
  assert.equal((await wMcpRes.json()).name, 'proofcall-mcp');

  console.log('  PASS [6/6]: Worker router /api/health, /actions.json, /icon.svg, /api/x402/conviction-feed, /api/mcp');
  console.log('\nALL W2 TESTS PASSED 100%!');
}

runTests().catch((err) => {
  console.error('\nTEST FAILURE:', err);
  process.exit(1);
});
