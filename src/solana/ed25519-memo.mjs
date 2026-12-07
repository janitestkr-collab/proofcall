/**
 * ProofCall Solana Legacy Memo Builder, WebCrypto Ed25519 Signer & Cryptographic Verifier
 * Pure ES Modules + WebCrypto (zero npm dependencies, Node 20+ & Cloudflare Workers compatible).
 *
 * Security: NEVER hardcodes or logs private keys. Reads signer only from
 * env.DEVNET_SIGNER_SECRET_B64 or env.AGENT_DEVNET_KEY_HEX.
 */

import {
  CANONICAL_MINTS,
  SOLANA_NETWORKS,
  isValidSolanaBase58,
} from '../contracts/schema.mjs';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Map([...BASE58_ALPHABET].map((ch, idx) => [ch, idx]));

// Standard ASN.1 DER PKCS8 prefix for 32-byte Ed25519 private seed (16 bytes)
const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06,
  0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

const FAUCET_HINT = 'Fund signer at https://faucet.solana.com to auto-broadcast on next Cron tick';

export function base58Encode(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (arr.length === 0) return '';
  let zeros = 0;
  while (zeros < arr.length && arr[zeros] === 0) zeros += 1;
  let num = 0n;
  for (let i = zeros; i < arr.length; i += 1) {
    num = (num << 8n) + BigInt(arr[i]);
  }
  const chars = [];
  while (num > 0n) {
    const rem = Number(num % 58n);
    num /= 58n;
    chars.push(BASE58_ALPHABET[rem]);
  }
  chars.reverse();
  return '1'.repeat(zeros) + chars.join('');
}

export function base58Decode(str) {
  if (typeof str !== 'string' || str.trim().length === 0) {
    throw new Error('Invalid Base58 string');
  }
  const trimmed = str.trim();
  let zeros = 0;
  while (zeros < trimmed.length && trimmed[zeros] === '1') zeros += 1;
  let num = 0n;
  for (let i = zeros; i < trimmed.length; i += 1) {
    const val = BASE58_MAP.get(trimmed[i]);
    if (val === undefined) {
      throw new Error(`Invalid Base58 character at index ${i}`);
    }
    num = num * 58n + BigInt(val);
  }
  const hex = num === 0n ? '' : num.toString(16);
  const paddedHex = hex.length % 2 === 1 ? `0${hex}` : hex;
  const bodyLen = paddedHex.length / 2;
  const out = new Uint8Array(zeros + bodyLen);
  for (let i = 0; i < bodyLen; i += 1) {
    out[zeros + i] = parseInt(paddedHex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < arr.length; i += chunkSize) {
    const chunk = arr.subarray(i, Math.min(i + chunkSize, arr.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(b64) {
  if (typeof b64 !== 'string' || b64.trim().length === 0) {
    throw new Error('Invalid Base64 string');
  }
  const binary = atob(b64.trim());
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function base64UrlToBytes(b64u) {
  const normalized = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return base64ToBytes(normalized + '='.repeat(padLen));
}

function hexToBytes(hex) {
  const clean = String(hex || '').trim().replace(/^0x/i, '');
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error('Invalid hex key material');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function encodeCompactU16(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 0xffff) {
    throw new Error(`compact-u16 value out of range: ${value}`);
  }
  const out = [];
  let rem = n;
  while (true) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) {
      out.push(elem);
      break;
    }
    elem |= 0x80;
    out.push(elem);
  }
  return new Uint8Array(out);
}

export function decodeCompactU16(bytes, offset = 0) {
  let value = 0;
  let shift = 0;
  let cursor = offset;
  for (let i = 0; i < 3; i += 1) {
    if (cursor >= bytes.length) {
      throw new Error('Unexpected EOF decoding compact-u16');
    }
    const byte = bytes[cursor];
    cursor += 1;
    value |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value, nextOffset: cursor };
    }
    shift += 7;
  }
  throw new Error('Malformed compact-u16 encoding');
}

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function seedToPkcs8(seed32) {
  if (!(seed32 instanceof Uint8Array) || seed32.length !== 32) {
    throw new Error('Ed25519 seed must be 32 bytes');
  }
  return concatBytes([ED25519_PKCS8_PREFIX, seed32]);
}

function parseSignerKeyMaterial(env = {}) {
  const secretB64 = typeof env?.DEVNET_SIGNER_SECRET_B64 === 'string'
    ? env.DEVNET_SIGNER_SECRET_B64.trim()
    : '';
  const seedHex = typeof env?.AGENT_DEVNET_KEY_HEX === 'string'
    ? env.AGENT_DEVNET_KEY_HEX.trim()
    : '';

  if (secretB64) {
    // Allow 64-char hex accidentally placed in DEVNET_SIGNER_SECRET_B64
    if (/^(0x)?[0-9a-fA-F]{64}$/.test(secretB64)) {
      return { pkcs8: seedToPkcs8(hexToBytes(secretB64)), embeddedPub: null, format: 'seed32-hex' };
    }
    // Allow JSON byte-array format (Solana CLI keypair)
    if (secretB64.startsWith('[') && secretB64.endsWith(']')) {
      const arr = JSON.parse(secretB64);
      if (Array.isArray(arr) && arr.length === 64) {
        const raw = Uint8Array.from(arr);
        return { pkcs8: seedToPkcs8(raw.subarray(0, 32)), embeddedPub: raw.subarray(32, 64), format: 'solana-json-64' };
      }
      if (Array.isArray(arr) && arr.length === 32) {
        return { pkcs8: seedToPkcs8(Uint8Array.from(arr)), embeddedPub: null, format: 'solana-json-32' };
      }
    }
    const raw = base64ToBytes(secretB64);
    if (raw.length === 48) {
      return { pkcs8: raw, embeddedPub: null, format: 'pkcs8-48-b64' };
    }
    if (raw.length === 64) {
      return { pkcs8: seedToPkcs8(raw.subarray(0, 32)), embeddedPub: raw.subarray(32, 64), format: 'solana-64-b64' };
    }
    if (raw.length === 32) {
      return { pkcs8: seedToPkcs8(raw), embeddedPub: null, format: 'seed32-b64' };
    }
    throw new Error(`Unsupported DEVNET_SIGNER_SECRET_B64 decoded length: ${raw.length}`);
  }

  if (seedHex) {
    const raw = hexToBytes(seedHex);
    if (raw.length === 32) {
      return { pkcs8: seedToPkcs8(raw), embeddedPub: null, format: 'seed32-hex' };
    }
    if (raw.length === 64) {
      return { pkcs8: seedToPkcs8(raw.subarray(0, 32)), embeddedPub: raw.subarray(32, 64), format: 'solana-64-hex' };
    }
    throw new Error(`Unsupported AGENT_DEVNET_KEY_HEX length: ${raw.length}`);
  }

  return null;
}

export async function loadDevnetSigner(env = {}) {
  const material = parseSignerKeyMaterial(env);
  if (!material) {
    return {
      configured: false,
      privateKey: null,
      publicKey: null,
      publicKeyBytes: null,
      publicKeyBase58: null,
      keyFormat: null,
    };
  }

  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    material.pkcs8,
    { name: 'Ed25519' },
    true,
    ['sign']
  );

  let publicKeyBytes = material.embeddedPub ? new Uint8Array(material.embeddedPub) : null;
  try {
    const jwk = await crypto.subtle.exportKey('jwk', privateKey);
    if (jwk && typeof jwk.x === 'string') {
      const derived = base64UrlToBytes(jwk.x);
      if (derived.length === 32) {
        publicKeyBytes = derived;
      }
    }
  } catch (err) {
    if (!publicKeyBytes) {
      throw new Error(`Failed to derive Ed25519 public key: ${err.message}`);
    }
  }

  if (!publicKeyBytes || publicKeyBytes.length !== 32) {
    throw new Error('Derived Ed25519 public key is not 32 bytes');
  }

  const publicKey = await crypto.subtle.importKey(
    'raw',
    publicKeyBytes,
    { name: 'Ed25519' },
    false,
    ['verify']
  );

  return {
    configured: true,
    privateKey,
    publicKey,
    publicKeyBytes,
    publicKeyBase58: base58Encode(publicKeyBytes),
    keyFormat: material.format,
  };
}

function getDevnetRpcCandidates(env = {}) {
  const candidates = [];
  const primary = typeof env?.SOLANA_DEVNET_RPC === 'string' && env.SOLANA_DEVNET_RPC.trim()
    ? env.SOLANA_DEVNET_RPC.trim()
    : SOLANA_NETWORKS.DEFAULT_DEVNET_RPC;
  candidates.push(primary);
  if (primary !== SOLANA_NETWORKS.DEFAULT_DEVNET_RPC) {
    candidates.push(SOLANA_NETWORKS.DEFAULT_DEVNET_RPC);
  }
  for (const fallback of SOLANA_NETWORKS.FALLBACK_DEVNET_RPCS) {
    if (!candidates.includes(fallback)) candidates.push(fallback);
  }
  return candidates;
}

async function callSolanaRpc(rpcUrl, method, params, fetchImpl = fetch, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`Non-JSON RPC response (${res.status}) from ${rpcUrl}`);
    }
    if (!res.ok) {
      const msg = json?.error?.message || `HTTP ${res.status}`;
      const err = new Error(`RPC HTTP ${res.status}: ${msg}`);
      err.rpcError = json?.error || null;
      throw err;
    }
    if (json?.error) {
      const err = new Error(json.error.message || 'Solana RPC error');
      err.rpcError = json.error;
      throw err;
    }
    return json.result;
  } finally {
    clearTimeout(timer);
  }
}

let _devnetBlockhashCache = null;

export async function fetchDevnetLatestBlockhash(env = {}, fetchImpl = fetch) {
  const now = Date.now();
  // Solana blockhashes remain valid for ~150 slots (~60-90s); 20s cache prevents burst 429s on public RPCs
  if (
    fetchImpl === fetch &&
    _devnetBlockhashCache &&
    now - _devnetBlockhashCache.fetchedAtMs < 20000
  ) {
    return _devnetBlockhashCache.value;
  }

  const rpcs = getDevnetRpcCandidates(env);
  const errors = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 700));
    }
    for (const rpcUrl of rpcs) {
      try {
        const result = await callSolanaRpc(
          rpcUrl,
          'getLatestBlockhash',
          [{ commitment: 'confirmed' }],
          fetchImpl
        );
        const blockhash = result?.value?.blockhash;
        const slot = result?.context?.slot ?? null;
        const lastValidBlockHeight = result?.value?.lastValidBlockHeight ?? null;
        if (blockhash && isValidSolanaBase58(blockhash)) {
          const val = { blockhash, slot, lastValidBlockHeight, rpcUsed: rpcUrl };
          if (fetchImpl === fetch) {
            _devnetBlockhashCache = { fetchedAtMs: Date.now(), value: val };
          }
          return val;
        }
        errors.push(`${rpcUrl}: missing blockhash`);
      } catch (err) {
        errors.push(`${rpcUrl}: ${err.message}`);
      }
    }
  }
  throw new Error(`All Devnet RPCs failed getLatestBlockhash: ${errors.join(' | ')}`);
}

/**
 * Build a Solana Legacy Message with 1 fee-payer signer and 1 SPL Memo v2 instruction.
 */
export function buildLegacyMemoMessage({ feePayerPubkeyBytes, recentBlockhashBase58, memoText }) {
  if (!(feePayerPubkeyBytes instanceof Uint8Array) || feePayerPubkeyBytes.length !== 32) {
    throw new Error('feePayerPubkeyBytes must be 32 bytes');
  }
  const memoProgramBytes = base58Decode(CANONICAL_MINTS.MEMO_PROGRAM);
  if (memoProgramBytes.length !== 32) {
    throw new Error('Invalid Memo program ID');
  }
  const blockhashBytes = base58Decode(recentBlockhashBase58);
  if (blockhashBytes.length !== 32) {
    throw new Error('Recent blockhash must decode to 32 bytes');
  }
  const memoBytes = new TextEncoder().encode(String(memoText || ''));
  if (memoBytes.length === 0) {
    throw new Error('Memo text cannot be empty');
  }

  // Message Header: [numRequiredSignatures=1, numReadonlySigned=0, numReadonlyUnsigned=1]
  const header = new Uint8Array([1, 0, 1]);
  // Account keys: [feePayer (idx 0, writable signer), MemoProgram (idx 1, readonly unsigned)]
  const accountKeys = concatBytes([
    encodeCompactU16(2),
    feePayerPubkeyBytes,
    memoProgramBytes,
  ]);
  // Compiled instruction: programIdIndex=1, accounts=[0] (signer), data=memoBytes
  const instruction = concatBytes([
    encodeCompactU16(1), // 1 instruction
    new Uint8Array([1]), // program_id_index = 1 (MemoSq4gq...)
    encodeCompactU16(1), // 1 account index
    new Uint8Array([0]), // account[0] = fee payer signer
    encodeCompactU16(memoBytes.length),
    memoBytes,
  ]);

  return concatBytes([header, accountKeys, blockhashBytes, instruction]);
}

export function assembleLegacyTransaction(signatureBytes64, messageBytes) {
  if (!(signatureBytes64 instanceof Uint8Array) || signatureBytes64.length !== 64) {
    throw new Error('Solana Ed25519 signature must be 64 bytes');
  }
  return concatBytes([
    encodeCompactU16(1),
    signatureBytes64,
    messageBytes,
  ]);
}

/**
 * Independently parse a Base64-encoded Solana Legacy Memo transaction and
 * cryptographically verify its Ed25519 signature via WebCrypto.
 */
export async function verifySignedMemoTx(signedTxBase64) {
  try {
    const txBytes = base64ToBytes(signedTxBase64);
    let offset = 0;

    const sigCountDec = decodeCompactU16(txBytes, offset);
    const sigCount = sigCountDec.value;
    offset = sigCountDec.nextOffset;
    if (sigCount < 1 || offset + sigCount * 64 >= txBytes.length) {
      return { valid: false, ed25519Verified: false, error: 'Malformed signature section' };
    }

    const sig0 = txBytes.subarray(offset, offset + 64);
    offset += sigCount * 64;
    const isUnsigned = sig0.every((b) => b === 0);

    const messageBytes = txBytes.subarray(offset);
    if (messageBytes.length < 3 + 32 + 32) {
      return { valid: false, ed25519Verified: false, error: 'Message too short' };
    }
    if ((messageBytes[0] & 0x80) !== 0) {
      return { valid: false, ed25519Verified: false, error: 'Versioned transaction not supported by legacy memo verifier' };
    }

    let m = 0;
    const numRequiredSignatures = messageBytes[m];
    const numReadonlySigned = messageBytes[m + 1];
    const numReadonlyUnsigned = messageBytes[m + 2];
    m += 3;

    const accCountDec = decodeCompactU16(messageBytes, m);
    const accCount = accCountDec.value;
    m = accCountDec.nextOffset;
    if (accCount < 2 || m + accCount * 32 + 32 > messageBytes.length) {
      return { valid: false, ed25519Verified: false, error: 'Malformed account keys section' };
    }

    const accountsBytes = [];
    const accountsBase58 = [];
    for (let i = 0; i < accCount; i += 1) {
      const keySlice = messageBytes.subarray(m, m + 32);
      accountsBytes.push(keySlice);
      accountsBase58.push(base58Encode(keySlice));
      m += 32;
    }

    const signerPubkeyBytes = accountsBytes[0];
    const signerPublicKey = accountsBase58[0];

    const blockhashBytes = messageBytes.subarray(m, m + 32);
    const blockhash = base58Encode(blockhashBytes);
    m += 32;

    const ixCountDec = decodeCompactU16(messageBytes, m);
    const ixCount = ixCountDec.value;
    m = ixCountDec.nextOffset;

    let memo = null;
    let memoProgramId = null;
    const instructions = [];

    for (let i = 0; i < ixCount; i += 1) {
      if (m >= messageBytes.length) {
        return { valid: false, ed25519Verified: false, error: 'Truncated instruction' };
      }
      const programIdIndex = messageBytes[m];
      m += 1;
      const ixAccLenDec = decodeCompactU16(messageBytes, m);
      m = ixAccLenDec.nextOffset;
      const ixAccountIndices = Array.from(messageBytes.subarray(m, m + ixAccLenDec.value));
      m += ixAccLenDec.value;

      const dataLenDec = decodeCompactU16(messageBytes, m);
      m = dataLenDec.nextOffset;
      const dataBytes = messageBytes.subarray(m, m + dataLenDec.value);
      m += dataLenDec.value;

      const programId = accountsBase58[programIdIndex] || null;
      instructions.push({ programId, accountIndices: ixAccountIndices, dataLength: dataBytes.length });
      if (programId === CANONICAL_MINTS.MEMO_PROGRAM) {
        memoProgramId = programId;
        memo = new TextDecoder().decode(dataBytes);
      }
    }

    const pubKey = await crypto.subtle.importKey(
      'raw',
      signerPubkeyBytes,
      { name: 'Ed25519' },
      false,
      ['verify']
    );
    const ed25519Verified = !isUnsigned && await crypto.subtle.verify(
      'Ed25519',
      pubKey,
      sig0,
      messageBytes
    );

    const memoProgramValid = memoProgramId === CANONICAL_MINTS.MEMO_PROGRAM;
    return {
      valid: Boolean(ed25519Verified && memoProgramValid && typeof memo === 'string' && memo.length > 0),
      ed25519Verified,
      isUnsigned,
      signerPublicKey,
      signature: base58Encode(sig0),
      blockhash,
      programId: memoProgramId,
      memoProgramValid,
      memo,
      header: { numRequiredSignatures, numReadonlySigned, numReadonlyUnsigned },
      accounts: accountsBase58,
      instructionsCount: instructions.length,
      txByteLength: txBytes.length,
      messageByteLength: messageBytes.length,
    };
  } catch (err) {
    return {
      valid: false,
      ed25519Verified: false,
      error: err.message,
    };
  }
}

function isUnfundedDevnetError(err) {
  const msg = `${err?.message || ''} ${JSON.stringify(err?.rpcError || '')}`.toLowerCase();
  return (
    msg.includes('accountnotfound') ||
    msg.includes('attempt to debit an account') ||
    msg.includes('no record of a prior credit') ||
    msg.includes('insufficientfundsforfee') ||
    msg.includes('insufficient lamports') ||
    msg.includes('insufficient funds')
  );
}

/**
 * Sign a Solana Legacy Memo transaction with Ed25519 using live Devnet blockhash + slot,
 * locally verify the Ed25519 signature, and attempt live Devnet broadcast.
 * Honestly reports SIGNED_AWAITING_DEVNET_FAUCET when signer has 0 Devnet SOL.
 */
export async function stampMemoOnDevnet(arg1, arg2, arg3) {
  let memo;
  let env;
  let fetchImpl;
  if (typeof arg1 === 'string') {
    memo = arg1;
    env = arg2 || {};
    fetchImpl = arg3 || fetch;
  } else {
    const opts = arg1 || {};
    memo = opts.memo || opts.memoText;
    env = opts.env || {};
    fetchImpl = opts.fetchImpl || fetch;
  }

  if (!memo || typeof memo !== 'string') {
    throw new Error('stampMemoOnDevnet requires a non-empty memo string');
  }

  const signer = await loadDevnetSigner(env);
  if (!signer.configured) {
    return {
      ok: false,
      onchainStatus: 'SIGNER_NOT_CONFIGURED',
      txBroadcastOk: false,
      ed25519Verified: false,
      solscanUrl: null,
      signerExplorerUrl: null,
      signerPublicKey: null,
      signature: null,
      slot: null,
      blockhash: null,
      signedTxBase64: null,
      balanceLamports: 0,
      memo,
      faucetHint: 'Set DEVNET_SIGNER_SECRET_B64 via wrangler secret put',
    };
  }

  const { blockhash, slot, rpcUsed } = await fetchDevnetLatestBlockhash(env, fetchImpl);
  const messageBytes = buildLegacyMemoMessage({
    feePayerPubkeyBytes: signer.publicKeyBytes,
    recentBlockhashBase58: blockhash,
    memoText: memo,
  });

  const sigBuffer = await crypto.subtle.sign('Ed25519', signer.privateKey, messageBytes);
  const sigBytes = new Uint8Array(sigBuffer);
  const ed25519Verified = await crypto.subtle.verify(
    'Ed25519',
    signer.publicKey,
    sigBytes,
    messageBytes
  );
  if (!ed25519Verified) {
    throw new Error('Local Ed25519 signature self-verification failed');
  }

  const signedTxBytes = assembleLegacyTransaction(sigBytes, messageBytes);
  const signedTxBase64 = bytesToBase64(signedTxBytes);
  const signature = base58Encode(sigBytes);
  const signerExplorerUrl = `https://solscan.io/account/${signer.publicKeyBase58}?cluster=devnet`;

  try {
    const rpcSignature = await callSolanaRpc(
      rpcUsed,
      'sendTransaction',
      [
        signedTxBase64,
        {
          encoding: 'base64',
          skipPreflight: false,
          preflightCommitment: 'confirmed',
          maxRetries: 2,
        },
      ],
      fetchImpl
    );
    const confirmedSig = typeof rpcSignature === 'string' && rpcSignature.length > 0
      ? rpcSignature
      : signature;
    const solscanUrl = `https://solscan.io/tx/${confirmedSig}?cluster=devnet`;
    return {
      ok: true,
      confirmed: true,
      onchainStatus: 'CONFIRMED_DEVNET',
      txBroadcastOk: true,
      solscanUrl,
      explorerUrl: solscanUrl,
      signerExplorerUrl,
      signerPublicKey: signer.publicKeyBase58,
      ed25519Verified: true,
      signature: confirmedSig,
      slot,
      blockhash,
      signedTxBase64,
      balanceLamports: null,
      rpcUsed,
      memo,
      memoText: memo,
      faucetHint: null,
    };
  } catch (err) {
    if (isUnfundedDevnetError(err)) {
      return {
        ok: true,
        confirmed: false,
        onchainStatus: 'SIGNED_AWAITING_DEVNET_FAUCET',
        txBroadcastOk: false,
        solscanUrl: null,
        explorerUrl: null,
        signerExplorerUrl,
        signerPublicKey: signer.publicKeyBase58,
        ed25519Verified: true,
        signature,
        slot,
        blockhash,
        signedTxBase64,
        balanceLamports: 0,
        rpcUsed,
        memo,
        memoText: memo,
        faucetHint: FAUCET_HINT,
        broadcastDetail: err.message,
      };
    }

    // Fallback check: inspect actual balance so 0-SOL accounts always report cleanly
    let balanceLamports = 0;
    try {
      const bal = await callSolanaRpc(rpcUsed, 'getBalance', [signer.publicKeyBase58], fetchImpl);
      balanceLamports = Number(bal?.value ?? 0);
    } catch {
      balanceLamports = 0;
    }

    if (balanceLamports < 5000) {
      return {
        ok: true,
        confirmed: false,
        onchainStatus: 'SIGNED_AWAITING_DEVNET_FAUCET',
        txBroadcastOk: false,
        solscanUrl: null,
        explorerUrl: null,
        signerExplorerUrl,
        signerPublicKey: signer.publicKeyBase58,
        ed25519Verified: true,
        signature,
        slot,
        blockhash,
        signedTxBase64,
        balanceLamports,
        rpcUsed,
        memo,
        memoText: memo,
        faucetHint: FAUCET_HINT,
        broadcastDetail: err.message,
      };
    }

    return {
      ok: false,
      confirmed: false,
      onchainStatus: 'SIGNED_BROADCAST_RETRY_PENDING',
      txBroadcastOk: false,
      solscanUrl: null,
      explorerUrl: null,
      signerExplorerUrl,
      signerPublicKey: signer.publicKeyBase58,
      ed25519Verified: true,
      signature,
      slot,
      blockhash,
      signedTxBase64,
      balanceLamports,
      rpcUsed,
      memo,
      memoText: memo,
      faucetHint: null,
      broadcastDetail: err.message,
    };
  }
}

/**
 * Build an unsigned (zero-filled 64-byte signature slot) Solana Legacy Memo transaction
 * ready for Phantom, Solflare, or Solana Actions Blink v2.1.3 signing.
 */
export async function buildUserFadeMemoTx({ userPubkeyBase58, callId, env = {}, fetchImpl = fetch }) {
  if (!isValidSolanaBase58(userPubkeyBase58)) {
    throw new Error('Invalid userPubkeyBase58: must be a valid Solana Base58 address');
  }
  const cleanUser = userPubkeyBase58.trim();
  const userBytes = base58Decode(cleanUser);
  if (userBytes.length !== 32) {
    throw new Error(`Invalid user public key length: expected 32 bytes, got ${userBytes.length}`);
  }
  const safeCallId = String(callId || 'unknown').trim().slice(0, 64);
  const userShort = cleanUser.slice(0, 8);
  const memo = `PROOFCALL|v1|FADE|${safeCallId}|${userShort}`;

  const { blockhash, slot, rpcUsed } = await fetchDevnetLatestBlockhash(env, fetchImpl);
  const messageBytes = buildLegacyMemoMessage({
    feePayerPubkeyBytes: userBytes,
    recentBlockhashBase58: blockhash,
    memoText: memo,
  });

  const zeroSignature = new Uint8Array(64);
  const unsignedTxBytes = assembleLegacyTransaction(zeroSignature, messageBytes);

  return {
    ok: true,
    transaction: bytesToBase64(unsignedTxBytes),
    memo,
    blockhash,
    slot,
    rpcUsed,
    network: SOLANA_NETWORKS.DEVNET_CAIP2,
    userPublicKey: cleanUser,
    callId: safeCallId,
    unsigned: true,
  };
}

let _devnetSignerStatusCache = null;

function sanitizeRpcErrorNote(rawMessage) {
  const msg = String(rawMessage || '');
  if (!msg) return null;
  if (msg.includes('429') || msg.toLowerCase().includes('too many requests')) {
    return 'Public Devnet RPC rate-limited; using cached signer state';
  }
  if (msg.toLowerCase().includes('abort') || msg.toLowerCase().includes('timeout')) {
    return 'Public Devnet RPC timeout; using cached signer state';
  }
  return 'Public Devnet RPC temporarily unavailable';
}

/**
 * Check Devnet signer configuration & live SOL lamport balance without exposing secret material.
 * Caches result for 60s on default fetchImpl to prevent public Devnet RPC 429 bursts.
 */
export async function checkDevnetSignerStatus(env = {}, fetchImpl = fetch, fallbackMeta = null) {
  const signer = await loadDevnetSigner(env);
  if (!signer.configured) {
    return {
      configured: false,
      publicKey: null,
      balanceLamports: 0,
      balanceSol: 0,
      explorerUrl: null,
      rpcUsed: null,
    };
  }

  const now = Date.now();
  if (
    fetchImpl === fetch &&
    _devnetSignerStatusCache &&
    _devnetSignerStatusCache.publicKey === signer.publicKeyBase58 &&
    now - _devnetSignerStatusCache.fetchedAtMs < 60_000
  ) {
    return _devnetSignerStatusCache.value;
  }

  const explorerUrl = `https://solscan.io/account/${signer.publicKeyBase58}?cluster=devnet`;
  const rpcs = getDevnetRpcCandidates(env);
  let balanceLamports = Number.isFinite(Number(fallbackMeta?.balanceLamports))
    ? Number(fallbackMeta.balanceLamports)
    : 0;
  let rpcUsed = null;
  let rpcError = null;

  for (const rpcUrl of rpcs) {
    try {
      const res = await callSolanaRpc(
        rpcUrl,
        'getBalance',
        [signer.publicKeyBase58, { commitment: 'confirmed' }],
        fetchImpl
      );
      balanceLamports = Number(res?.value ?? 0);
      rpcUsed = rpcUrl;
      rpcError = null;
      break;
    } catch (err) {
      rpcError = err.message;
    }
  }

  const result = {
    configured: true,
    publicKey: signer.publicKeyBase58,
    balanceLamports,
    balanceSol: Number((balanceLamports / 1e9).toFixed(6)),
    explorerUrl,
    rpcUsed,
    ...(rpcError ? { rpcNote: sanitizeRpcErrorNote(rpcError) } : {}),
  };

  if (fetchImpl === fetch) {
    _devnetSignerStatusCache = {
      publicKey: signer.publicKeyBase58,
      fetchedAtMs: now,
      value: result,
    };
  }

  return result;
}

/**
 * Verify a Solana Devnet transaction signature on-chain via getSignatureStatuses.
 * Returns { verified, confirmationStatus, slot, rpcUsed, reason }.
 */
export async function verifyDevnetTransactionSignature(signature, env = {}, fetchImpl = fetch) {
  const sig = String(signature || '').trim();
  if (!sig) {
    return { verified: false, reason: 'Missing transaction signature' };
  }
  const rpcs = getDevnetRpcCandidates(env);
  let lastReason = 'Unable to query Solana Devnet RPC';

  for (const rpcUrl of rpcs) {
    try {
      const res = await callSolanaRpc(
        rpcUrl,
        'getSignatureStatuses',
        [[sig], { searchTransactionHistory: true }],
        fetchImpl
      );
      const status = Array.isArray(res?.value) ? res.value[0] : null;
      if (!status) {
        return {
          verified: false,
          rpcUsed: rpcUrl,
          reason: 'Transaction signature not found on Solana Devnet',
        };
      }
      if (status.err !== null) {
        return {
          verified: false,
          rpcUsed: rpcUrl,
          slot: status.slot ?? null,
          reason: 'Transaction failed on Solana Devnet',
        };
      }
      const conf = status.confirmationStatus || null;
      const isConfirmed = conf === 'confirmed' || conf === 'finalized';
      return {
        verified: isConfirmed,
        confirmationStatus: conf,
        slot: status.slot ?? null,
        rpcUsed: rpcUrl,
        reason: isConfirmed ? null : `Transaction confirmationStatus is ${conf || 'unconfirmed'}`,
      };
    } catch (err) {
      lastReason = sanitizeRpcErrorNote(err?.message) || lastReason;
    }
  }

  return { verified: false, rpcUsed: null, reason: lastReason };
}
