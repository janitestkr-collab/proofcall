/**
 * ProofCall Zero-Dependency Solana Wallet Adapter
 * Supports Phantom, Solflare, and Wallet Standard providers,
 * cleanly falling back to Zero-Wallet Demo Simulation Mode with zero console errors.
 */

const SOLANA_MAINNET_CHAIN = 'solana:mainnet';
const SOLANA_DEVNET_CHAIN = 'solana:devnet';

const standardWallets = [];
const listeners = new Set();

const state = {
  connected: false,
  providerId: null,
  providerName: null,
  publicKey: null,
  provider: null,
  standardWallet: null,
  standardAccount: null,
};

function notify() {
  const snapshot = getWalletState();
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch {
      // Never propagate UI listener faults
    }
  }
}

export function shortenPubkey(pubkey) {
  if (!pubkey || typeof pubkey !== 'string') return '';
  if (pubkey.length <= 12) return pubkey;
  return `${pubkey.slice(0, 4)}…${pubkey.slice(-4)}`;
}

export function base64ToBytes(base64) {
  const clean = String(base64 || '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToBase64(bytes) {
  let binary = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 1) {
    binary += String.fromCharCode(arr[i]);
  }
  return btoa(binary);
}

// Register Wallet Standard Solana wallets (Phantom, Solflare, Backpack, etc.)
function initWalletStandardDiscovery() {
  if (typeof window === 'undefined') return;
  const register = (...wallets) => {
    for (const wallet of wallets) {
      if (!wallet || !wallet.features) continue;
      const hasSolana =
        Boolean(wallet.features['solana:signAndSendTransaction']) ||
        Boolean(wallet.features['solana:signTransaction']) ||
        (Array.isArray(wallet.chains) && wallet.chains.some((c) => String(c).startsWith('solana:')));
      if (!hasSolana) continue;
      if (!standardWallets.some((w) => w.name === wallet.name)) {
        standardWallets.push(wallet);
      }
    }
  };

  try {
    window.addEventListener('wallet-standard:register-wallet', (event) => {
      if (event && typeof event.detail === 'function') {
        event.detail({ register });
      }
    });
    window.dispatchEvent(
      new CustomEvent('wallet-standard:app-ready', {
        detail: { register },
      })
    );
  } catch {
    // Safe no-op in restricted browser contexts
  }
}

initWalletStandardDiscovery();

function findInjectedProviders() {
  const found = [];
  if (typeof window === 'undefined') return found;

  const phantom = window.phantom?.solana || (window.solana?.isPhantom ? window.solana : null);
  if (phantom) {
    found.push({ id: 'phantom', name: 'Phantom', type: 'injected', provider: phantom });
  }

  const solflare = window.solflare?.isSolflare ? window.solflare : window.solflare || null;
  if (solflare) {
    found.push({ id: 'solflare', name: 'Solflare', type: 'injected', provider: solflare });
  }

  for (const sw of standardWallets) {
    const id = String(sw.name || 'standard').toLowerCase().replace(/\s+/g, '-');
    found.push({ id, name: sw.name || 'Solana Wallet', type: 'standard', standardWallet: sw });
  }

  return found;
}

export function detectWallets() {
  const providers = findInjectedProviders();
  const seen = new Set();
  const list = [];
  for (const item of providers) {
    const key = item.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ id: item.id, name: item.name, type: item.type });
  }
  return list;
}

export function getConnectedPubkey() {
  return state.connected ? state.publicKey : null;
}

export function getWalletState() {
  return {
    connected: state.connected,
    providerId: state.providerId,
    providerName: state.providerName,
    publicKey: state.publicKey,
    shortKey: shortenPubkey(state.publicKey),
    mode: state.connected ? 'WALLET' : 'DEMO_SIM',
    availableWallets: detectWallets(),
  };
}

export function onWalletChange(callback) {
  if (typeof callback === 'function') {
    listeners.add(callback);
  }
  return () => listeners.delete(callback);
}

function attachInjectedEvents(provider) {
  if (!provider || typeof provider.on !== 'function') return;
  try {
    provider.on('disconnect', () => {
      state.connected = false;
      state.providerId = null;
      state.providerName = null;
      state.publicKey = null;
      state.provider = null;
      state.standardWallet = null;
      state.standardAccount = null;
      notify();
    });
    provider.on('accountChanged', (newPubkey) => {
      if (newPubkey && typeof newPubkey.toString === 'function') {
        state.publicKey = newPubkey.toString();
        notify();
      } else if (!newPubkey) {
        state.connected = false;
        state.publicKey = null;
        notify();
      }
    });
  } catch {
    // Ignore providers without event emitters
  }
}

export async function connectWallet(preferredId = null) {
  const candidates = findInjectedProviders();
  if (candidates.length === 0) {
    return {
      ok: false,
      fallbackDemo: true,
      mode: 'DEMO_SIM',
      message: 'No Phantom or Solflare extension found — running in free Demo Sim Mode.',
    };
  }

  // Prefer Wallet Standard when available for raw Uint8Array signing, or match preferredId
  let chosen = null;
  if (preferredId) {
    chosen =
      candidates.find((c) => c.id === preferredId && c.type === 'standard') ||
      candidates.find((c) => c.id === preferredId);
  }
  if (!chosen) {
    chosen =
      candidates.find((c) => c.id === 'phantom' && c.type === 'standard') ||
      candidates.find((c) => c.id === 'phantom') ||
      candidates.find((c) => c.id === 'solflare' && c.type === 'standard') ||
      candidates.find((c) => c.id === 'solflare') ||
      candidates[0];
  }

  try {
    if (chosen.type === 'standard' && chosen.standardWallet) {
      const connectFeature = chosen.standardWallet.features?.['standard:connect'];
      if (!connectFeature || typeof connectFeature.connect !== 'function') {
        throw new Error(`${chosen.name} does not expose standard:connect`);
      }
      const res = await connectFeature.connect();
      const account = res?.accounts?.[0] || chosen.standardWallet.accounts?.[0];
      if (!account || !account.address) {
        throw new Error('Wallet connected without returning a Solana account');
      }
      state.connected = true;
      state.providerId = chosen.id;
      state.providerName = chosen.name;
      state.publicKey = String(account.address);
      state.provider = null;
      state.standardWallet = chosen.standardWallet;
      state.standardAccount = account;
      notify();
      return { ok: true, publicKey: state.publicKey, providerName: state.providerName };
    }

    const provider = chosen.provider;
    const response = await provider.connect();
    const pubkeyObj = response?.publicKey || provider.publicKey;
    const pubkey = pubkeyObj ? pubkeyObj.toString() : null;
    if (!pubkey) {
      throw new Error('Wallet did not return a public key');
    }

    state.connected = true;
    state.providerId = chosen.id;
    state.providerName = chosen.name;
    state.publicKey = pubkey;
    state.provider = provider;
    // Also link matching Wallet Standard entry if registered under the same wallet name
    const matchingStandard = standardWallets.find(
      (sw) => String(sw.name || '').toLowerCase() === chosen.name.toLowerCase()
    );
    state.standardWallet = matchingStandard || null;
    state.standardAccount =
      matchingStandard?.accounts?.find((a) => a.address === pubkey) ||
      matchingStandard?.accounts?.[0] ||
      null;

    attachInjectedEvents(provider);
    notify();
    return { ok: true, publicKey: state.publicKey, providerName: state.providerName };
  } catch (err) {
    const reason = err?.message || 'Wallet connection cancelled';
    return {
      ok: false,
      fallbackDemo: true,
      mode: 'DEMO_SIM',
      message: `${reason} — Demo Sim Mode remains active.`,
    };
  }
}

export async function disconnectWallet() {
  try {
    if (state.standardWallet?.features?.['standard:disconnect']?.disconnect) {
      await state.standardWallet.features['standard:disconnect'].disconnect();
    } else if (state.provider && typeof state.provider.disconnect === 'function') {
      await state.provider.disconnect();
    }
  } catch {
    // Ignore wallet disconnect errors
  }

  state.connected = false;
  state.providerId = null;
  state.providerName = null;
  state.publicKey = null;
  state.provider = null;
  state.standardWallet = null;
  state.standardAccount = null;
  notify();
  return { ok: true, mode: 'DEMO_SIM' };
}

/**
 * Signs and sends a Base64-encoded Solana VersionedTransaction (e.g., Jupiter Swap v1).
 */
export async function signAndSendVersionedTx(base64Tx, options = {}) {
  if (!state.connected || !state.publicKey) {
    return { ok: false, fallbackDemo: true, error: 'Wallet not connected (Demo Sim Mode active).' };
  }
  if (!base64Tx || typeof base64Tx !== 'string') {
    return { ok: false, error: 'Missing base64 transaction payload.' };
  }

  const txBytes = base64ToBytes(base64Tx);
  const chain = options.chain === 'devnet' ? SOLANA_DEVNET_CHAIN : SOLANA_MAINNET_CHAIN;

  try {
    const standardFeature = state.standardWallet?.features?.['solana:signAndSendTransaction'];
    if (standardFeature && state.standardAccount) {
      const results = await standardFeature.signAndSendTransaction({
        transaction: txBytes,
        account: state.standardAccount,
        chain,
      });
      const first = Array.isArray(results) ? results[0] : results;
      const sig = first?.signature
        ? typeof first.signature === 'string'
          ? first.signature
          : bytesToBase64(first.signature)
        : null;
      return { ok: true, signature: sig, providerName: state.providerName };
    }

    if (state.provider && typeof state.provider.signAndSendTransaction === 'function') {
      const res = await state.provider.signAndSendTransaction({
        serialize: () => txBytes,
      });
      return {
        ok: true,
        signature: typeof res === 'string' ? res : res?.signature || null,
        providerName: state.providerName,
      };
    }

    return {
      ok: false,
      error: `${state.providerName || 'Wallet'} does not support raw VersionedTransaction signing in zero-dep mode.`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Transaction signing was rejected.',
    };
  }
}

/**
 * Signs (or signs & sends) a Base64-encoded Solana Legacy Transaction (e.g., Blink Memo Counter-Vow).
 */
export async function signLegacyTx(base64Tx, options = {}) {
  if (!state.connected || !state.publicKey) {
    return { ok: false, fallbackDemo: true, error: 'Wallet not connected (Demo Sim Mode active).' };
  }
  if (!base64Tx || typeof base64Tx !== 'string') {
    return { ok: false, error: 'Missing base64 legacy transaction payload.' };
  }

  const txBytes = base64ToBytes(base64Tx);
  const chain = options.chain === 'mainnet' ? SOLANA_MAINNET_CHAIN : SOLANA_DEVNET_CHAIN;

  try {
    const signFeature = state.standardWallet?.features?.['solana:signTransaction'];
    if (signFeature && state.standardAccount) {
      const results = await signFeature.signTransaction({
        transaction: txBytes,
        account: state.standardAccount,
        chain,
      });
      const first = Array.isArray(results) ? results[0] : results;
      const signedBase64 = first?.signedTransaction
        ? bytesToBase64(first.signedTransaction)
        : null;
      return { ok: true, signedTransaction: signedBase64, providerName: state.providerName };
    }

    const sendFeature = state.standardWallet?.features?.['solana:signAndSendTransaction'];
    if (sendFeature && state.standardAccount) {
      const results = await sendFeature.signAndSendTransaction({
        transaction: txBytes,
        account: state.standardAccount,
        chain,
      });
      const first = Array.isArray(results) ? results[0] : results;
      return {
        ok: true,
        signature: first?.signature ? bytesToBase64(first.signature) : null,
        providerName: state.providerName,
      };
    }

    if (state.provider && typeof state.provider.signTransaction === 'function') {
      const signed = await state.provider.signTransaction({
        serialize: () => txBytes,
        serializeMessage: () => txBytes,
      });
      return {
        ok: true,
        signedTransaction: signed?.serialize ? bytesToBase64(signed.serialize()) : null,
        providerName: state.providerName,
      };
    }

    return {
      ok: false,
      error: `${state.providerName || 'Wallet'} does not expose a compatible legacy transaction signer.`,
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Legacy transaction signing was rejected.',
    };
  }
}
