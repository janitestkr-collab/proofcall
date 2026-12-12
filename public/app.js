/**
 * ProofCall Frontend Controller — Kalshi × Linear 5-Second Arena
 * Pure vanilla ES Module (0 dependencies, KRW 0 cost).
 */

import {
  connectWallet,
  disconnectWallet,
  getConnectedPubkey,
  getWalletState,
  onWalletChange,
  shortenPubkey,
  signAndSendVersionedTx,
  signLegacyTx,
} from '/wallet.js';

const DEFAULT_AGENTS = [
  {
    agentId: 'rwa-gap-hunter',
    name: 'RWA Gap Hunter',
    shortName: 'RWA Gap',
    weight: 0.36,
    avgBrier: null,
    horizonMinutes: 240,
  },
  {
    agentId: 'smart-money-shadow',
    name: 'Smart-Money Shadow',
    shortName: 'Smart-Money',
    weight: 0.34,
    avgBrier: null,
    horizonMinutes: 60,
  },
  {
    agentId: 'narrative-contrarian',
    name: 'Narrative Contrarian',
    shortName: 'Contrarian',
    weight: 0.30,
    avgBrier: null,
    horizonMinutes: 60,
  },
];

const AGENT_NAME_BY_ID = Object.fromEntries(DEFAULT_AGENTS.map((a) => [a.agentId, a.name]));

const state = {
  arena: null,
  calls: [],
  openCalls: [],
  resolvedCalls: [],
  leaderboard: [...DEFAULT_AGENTS],
  attribution: {
    text: 'Data powered by CoinGecko',
    url: 'https://www.coingecko.com/en/api',
  },
  selectedCallId: null,
  loadMessage: '',
  verifySeq: 0,
  selectionSeq: 0,
  focusedAgentId: null,
  historyTab: 'active',
  drawerOpen: false,
  drawerTab: 'proof',
  expandedStep: 1,
  verifyCache: new Map(),
  backCache: new Map(),
  fadeCache: new Map(),
  byoThesisMap: new Map(),
  busy: {
    tick: false,
    back: false,
    fade: false,
    verify: false,
  },
  lightingTimer: null,
  toastTimer: null,
};

// DOM References
const $ = (id) => document.getElementById(id);

const dom = {
  liveStatusText: $('live-status-text'),
  btnWallet: $('btn-wallet'),
  walletBtnLabel: $('wallet-btn-label'),
  walletModeTag: $('wallet-mode-tag'),
  btnRunCycle: $('btn-run-cycle'),
  btnRunCycleLabel: $('btn-run-cycle-label'),
  agentStrip: $('agent-strip'),

  heroDirectionBadge: $('hero-direction-badge'),
  heroHorizonPill: $('hero-horizon-pill'),
  heroConfidencePill: $('hero-confidence-pill'),
  heroAgentLabel: $('hero-agent-label'),
  heroProofBadge: $('hero-proof-badge'),
  heroProofText: $('hero-proof-text'),
  heroSolscanLink: $('hero-solscan-link'),
  heroThesis: $('hero-thesis'),
  statEntryPrice: $('stat-entry-price'),
  statSignalGapLabel: $('stat-signal-gap-label'),
  statSignalGap: $('stat-signal-gap'),
  statMaturityLabel: $('stat-maturity-label'),
  statMaturity: $('stat-maturity'),

  btnBack: $('btn-back'),
  btnBackLabel: $('btn-back-label'),
  btnFade: $('btn-fade'),
  btnFadeLabel: $('btn-fade-label'),
  actionRibbon: $('action-result-ribbon'),

  crowdBackCount: $('crowd-back-count'),
  crowdFadeCount: $('crowd-fade-count'),
  crowdBackPct: $('crowd-back-pct'),
  crowdFadePct: $('crowd-fade-pct'),
  consensusFill: $('consensus-fill'),
  consensusProgressbar: $('consensus-progressbar'),

  chainPills: $('chain-pills'),
  historyList: $('history-list'),
  countActive: $('count-active'),
  countResolved: $('count-resolved'),
  filterChip: $('filter-chip'),
  filterChipText: $('filter-chip-text'),
  btnClearFilter: $('btn-clear-filter'),
  historyCountHint: $('history-count-hint'),

  cgAttribution: $('cg-attribution'),
  dataTierPill: $('data-tier-pill'),
  btnOpenProtocols: $('btn-open-protocols'),

  drawerBackdrop: $('drawer-backdrop'),
  drawer: $('provenance-drawer'),
  drawerTitle: $('drawer-title'),
  drawerSubtitle: $('drawer-subtitle'),
  btnCloseDrawer: $('btn-close-drawer'),

  verifyCard: $('verify-card'),
  btnVerifyNow: $('btn-verify-now'),
  verifyBadges: $('verify-badges'),
  vStatus: $('v-status'),
  vSlotLabel: $('v-slot-label'),
  vSlot: $('v-slot'),
  vBroadcast: $('v-broadcast'),
  vSigner: $('v-signer'),
  vSha256: $('v-sha256'),
  vMemo: $('v-memo'),
  vSolscan: $('v-solscan'),
  drawerStepsList: $('drawer-steps-list'),

  btnDrawerSim: $('btn-drawer-sim'),
  solanaSimBody: $('solana-sim-body'),
  btnDrawerBlinkMeta: $('btn-drawer-blink-meta'),
  solanaBlinkBody: $('solana-blink-body'),

  btnTestX402402: $('btn-test-x402-402'),
  btnTestX402Sandbox: $('btn-test-x402-sandbox'),
  x402StatusLine: $('x402-status-line'),
  x402Output: $('x402-output'),

  btnTestMcp: $('btn-test-mcp'),
  mcpStatusLine: $('mcp-status-line'),
  mcpOutput: $('mcp-output'),
  protoBlinkStatus: $('proto-blink-status'),
  protoBlinkSnippet: $('proto-blink-snippet'),
  btnCopyProtoBlink: $('btn-copy-proto-blink'),
  linkOpenProtoBlink: $('link-open-proto-blink'),

  byoProvider: $('byo-provider'),
  byoKey: $('byo-key'),
  btnByoPolish: $('btn-byo-polish'),
  btnByoReset: $('btn-byo-reset'),
  byoStatus: $('byo-status'),

  toast: $('toast'),
};

/* ---------- Formatting & Safe Helpers ---------- */

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInt(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  return Math.round(num).toLocaleString('en-US');
}

function formatUsd(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return '—';
  if (num >= 1000) return `$${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (num >= 1) return `$${num.toFixed(2)}`;
  if (num >= 0.1) return `$${num.toFixed(4)}`;
  return `$${num.toFixed(6)}`;
}

function formatHorizon(minutes) {
  const m = Number(minutes);
  if (!Number.isFinite(m) || m <= 0) return '1h Horizon';
  if (m >= 60 && m % 60 === 0) return `${m / 60}h Horizon`;
  return `${m}m Horizon`;
}

function formatConfidence(conf) {
  const n = Number(conf);
  if (!Number.isFinite(n)) return '—% Confidence';
  const pct = n <= 1 ? Math.round(n * 100) : Math.round(n);
  return `${pct}% Confidence`;
}

function formatSignalGap(call) {
  if (!call) return { label: 'Ref Price Gap', text: '—', tone: '' };
  if (call.resolution && Number.isFinite(Number(call.resolution.returnBps))) {
    const bps = Math.round(Number(call.resolution.returnBps));
    const sign = bps >= 0 ? '+' : '';
    return {
      label: 'Realized Return',
      text: `${sign}${bps} bps (${sign}${(bps / 100).toFixed(2)}%)`,
      tone: call.resolution.outcome === 'WIN' ? 'val-pos' : 'val-neg',
    };
  }
  const label = call.agentId === 'rwa-gap-hunter' ? 'Ref Price Gap' : 'Basis / Flow Skew';
  const rawBps = call.gapBps ?? call.signalGapBps ?? call.moveBps ?? call.metrics?.gapBps;
  if (Number.isFinite(Number(rawBps)) && Number(rawBps) !== 0) {
    const bps = Math.round(Number(rawBps));
    const sign = bps >= 0 ? '+' : '';
    // Keep pre-move skew neutral/amber so negative bps on SHORT is not misread as PnL loss
    return {
      label,
      text: `${sign}${bps} bps (${sign}${(bps / 100).toFixed(2)}%)`,
      tone: 'val-amber',
    };
  }
  if (call.signalSummary || call.signalLabel || call.signal?.label) {
    return { label, text: String(call.signalSummary || call.signalLabel || call.signal?.label), tone: '' };
  }
  if (Number.isFinite(Number(call.change24hPct))) {
    const pct = Number(call.change24hPct);
    const sign = pct >= 0 ? '+' : '';
    return { label: '24h Move', text: `${sign}${pct.toFixed(2)}% (24h)`, tone: '' };
  }
  return { label, text: '0 bps (Live)', tone: '' };
}

function formatCountdown(call) {
  if (!call) return { label: 'Expires / Maturity', text: '—', tone: '' };
  if (call.status === 'RESOLVED' || call.resolution) {
    const res = call.resolution || {};
    const outcome = String(res.outcome || 'RESOLVED').toUpperCase();
    const brier = Number.isFinite(Number(res.brierScore)) ? ` · Brier ${Number(res.brierScore).toFixed(3)}` : '';
    return {
      label: 'Graded Outcome',
      text: `${outcome}${brier}`,
      tone: outcome === 'WIN' ? 'val-pos' : outcome === 'LOSS' ? 'val-neg' : 'val-amber',
    };
  }
  if (!call.expiresAt) return { label: 'Expires / Maturity', text: 'Active', tone: '' };
  const diffMs = new Date(call.expiresAt).getTime() - Date.now();
  if (!Number.isFinite(diffMs)) return { label: 'Expires / Maturity', text: 'Active', tone: '' };
  if (diffMs <= 0) {
    return { label: 'Expires / Maturity', text: 'Awaiting minute close', tone: 'val-amber' };
  }
  const totalSec = Math.floor(diffMs / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (v) => String(v).padStart(2, '0');
  const text = h > 0 ? `${h}h ${pad(m)}m ${pad(s)}s` : `${pad(m)}m ${pad(s)}s`;
  return { label: 'Expires / Maturity', text, tone: '' };
}

function getCallThesis(call) {
  if (!call) return 'No active calls yet. Click "Run Live Cycle" to generate a stamped Solana conviction call.';
  if (state.byoThesisMap.has(call.id)) {
    return state.byoThesisMap.get(call.id);
  }
  const raw = call.thesis || call.headline || call.summary || call.rationale;
  if (raw && String(raw).trim()) {
    return String(raw)
      .trim()
      .replace(/with top-0 wallets showing [+-]?\$0 net flow/gi, 'via live Solana pool orderflow')
      .replace(/\s+and\s+0B\/0S\s+1h\s+flow(?=\.)/gi, '')
      .replace(/\s+with\s+0B\/0S\s+live\s+1h\s+pool\s+orderflow(?=\.)/gi, ' via live Solana pool telemetry');
  }
  const dir = call.direction === 'SHORT' ? 'Fade' : 'Back';
  return `${dir} ${call.symbol} on live CoinGecko & Jupiter signal convergence over a ${formatHorizon(call.horizonMinutes).toLowerCase()}.`;
}

function getCallProofInfo(call) {
  const proof = call?.commitProof || call?.onchain || {};
  const onchainStatus = proof.onchainStatus || proof.status || call?.onchainStatus || 'UNKNOWN';
  const signature = proof.signature || proof.txSignature || proof.ed25519Signature || '';
  const slot = proof.slot ?? call?.slot ?? null;
  const shortSig = signature ? `${signature.slice(0, 6)}…${signature.slice(-4)}` : '';
  const isConfirmed =
    onchainStatus === 'CONFIRMED_DEVNET' ||
    onchainStatus === 'CONFIRMED_ONCHAIN' ||
    proof.confirmed === true;
  const solscanUrl =
    isConfirmed
      ? proof.solscanUrl || proof.explorerUrl || (signature ? `https://solscan.io/tx/${encodeURIComponent(signature)}?cluster=devnet` : null)
      : null;

  const check = state.verifyCache.get(call?.id);
  const badgeText = check?.verified
    ? (isConfirmed ? 'Proof verified · Devnet' : 'Proof verified · off-chain')
    : check ? (signature || !check.sha256Match ? 'Proof mismatch' : 'No signature')
    : formatProofStatusLabel(onchainStatus, isConfirmed);
  return {
    onchainStatus,
    isConfirmed,
    signature,
    shortSig,
    slot,
    solscanUrl,
    memo: proof.memoText || proof.memo || call?.commitmentPayload || call?.memo || '',
    signerPublicKey: proof.signerPublicKey || state.arena?.devnetSigner?.publicKey || '',
    evidenceHash: call?.evidenceHash || proof.evidenceHash || '',
    badgeText,
  };
}

function getCrowdCounts(call) {
  const c = call?.crowd || {};
  const back = Number(c.backCount ?? c.backs ?? c.back ?? 0) || 0;
  const fade = Number(c.fadeCount ?? c.fades ?? c.fade ?? 0) || 0;
  const total = back + fade;
  const backPct = total > 0 ? Math.round((back / total) * 100) : 50;
  const fadePct = total > 0 ? 100 - backPct : 50;
  return { back, fade, total, backPct, fadePct };
}

function formatStepSlug(stepObj, idx) {
  const key = String(stepObj?.key || '').toLowerCase().trim();
  const KEY_MAP = {
    'rwas/issuers': 'RWA Issuers',
    'rwas/tickers': 'RWA Tickers',
    'jup/quote': 'Jupiter Quote',
    insights: 'Catalysts',
    'insights/news': 'Narrative',
    derivatives: 'Perp Funding',
    megafilter: 'Pool Screen',
    'pool/depth': 'Pool Depth',
    top_traders: 'Top Traders',
    'wallets/pnl': 'Wallet Flow',
    'pool/orderflow': 'On-Chain Flow',
    conviction: 'Conviction',
  };
  if (key && KEY_MAP[key]) return KEY_MAP[key];

  const ep = String(stepObj?.endpoint || stepObj?.tool || stepObj?.name || stepObj?.label || '').toLowerCase();
  if (ep.includes('rwas/issuers')) return 'RWA Issuers';
  if (ep.includes('rwas/tickers') || ep.includes('rwas/list') || ep.includes('rwas')) return 'RWA Tickers';
  if (ep.includes('megafilter')) return 'Pool Screen';
  if (ep.includes('top_traders') || ep.includes('top-traders') || ep.includes('traders')) return 'Top Traders';
  if (ep.includes('ohlcv')) return '1m OHLCV';
  if (ep.includes('derivatives') || ep.includes('hyperliquid') || ep.includes('metaandasset')) return 'Perp Funding';
  if (ep.includes('trending')) return 'Narrative';
  if (ep.includes('jup') || ep.includes('quote')) return 'Jupiter Quote';
  if (ep.includes('simple/price') || ep.includes('price')) return 'CG Price';
  if (ep.includes('pool') || ep.includes('trades')) return 'On-Chain Flow';
  if (ep.includes('memo') || ep.includes('commit') || ep.includes('devnet')) return 'Ed25519 Memo';
  if (ep.includes('insight') || ep.includes('signal') || ep.includes('audit')) return 'Catalysts';
  if (ep.includes('conviction') || ep.includes('score') || ep.includes('thesis')) return 'Conviction';

  const clean = String(stepObj?.label || stepObj?.name || stepObj?.title || `Step ${idx}`)
    .replace(/^https?:\/\/[^/]+/i, '')
    .replace(/\?.*$/, '')
    .trim();
  return clean.slice(0, 16);
}

function formatHistoryExcerpt(call) {
  const full = getCallThesis(call);
  const stripped = full
    .replace(/^(LONG|SHORT)\s+[A-Za-z0-9._-]+\s*\([^)]+\)\s+at\s+\$[0-9.,]+\s*(?:—\s*|on\s+|via\s+)?/i, '')
    .trim();
  if (!stripped) return full;
  return stripped.charAt(0).toUpperCase() + stripped.slice(1);
}

function formatProofStatusLabel(rawStatus, isConfirmed) {
  if (isConfirmed) return 'Devnet memo · Check proof';
  if (rawStatus === 'SIGNED_AWAITING_DEVNET_FAUCET' || rawStatus === 'SIGNED_OFFCHAIN') {
    return 'Signed off-chain · Check proof';
  }
  if (rawStatus === 'STAMP_ERROR') return 'Stamp unavailable';
  return 'Hash only · Check evidence';
}

function formatRealizedMovePct(call) {
  const res = call?.resolution;
  if (!res) return '';
  let pct = null;
  if (Number.isFinite(Number(res.returnBps))) {
    pct = Number(res.returnBps) / 100;
  } else if (
    Number.isFinite(Number(res.exitPriceUsd)) &&
    Number.isFinite(Number(call.entryPriceUsd)) &&
    Number(call.entryPriceUsd) > 0
  ) {
    pct = ((Number(res.exitPriceUsd) - Number(call.entryPriceUsd)) / Number(call.entryPriceUsd)) * 100;
  }
  if (!Number.isFinite(pct)) return '';
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(2)}%`;
}

function computeNormalizedWeightPcts(agents) {
  if (!Array.isArray(agents) || agents.length === 0) return [];
  const rawWeights = agents.map((a) => {
    const w = Number.isFinite(Number(a.weightShare)) ? Number(a.weightShare) : Number(a.weight);
    return Number.isFinite(w) && w > 0 ? w : 0;
  });
  const total = rawWeights.reduce((sum, v) => sum + v, 0);
  if (total <= 0) {
    const base = Math.floor(100 / agents.length);
    const rem = 100 - base * agents.length;
    return agents.map((_, idx) => base + (idx < rem ? 1 : 0));
  }
  const exact = rawWeights.map((w) => (w / total) * 100);
  const floors = exact.map((v) => Math.floor(v));
  const remaining = 100 - floors.reduce((sum, v) => sum + v, 0);
  const order = exact
    .map((v, idx) => ({ idx, frac: v - floors[idx] }))
    .sort((a, b) => (b.frac !== a.frac ? b.frac - a.frac : a.idx - b.idx));
  for (let i = 0; i < remaining; i += 1) {
    floors[order[i % order.length].idx] += 1;
  }
  return floors;
}

function dedupeOpenCalls(openList) {
  const seenPairs = new Set();
  const deduped = [];
  for (const call of openList) {
    if (!call || !call.id) continue;
    const key = `${call.agentId || ''}::${String(call.symbol || '').toUpperCase()}`;
    if (seenPairs.has(key)) continue;
    seenPairs.add(key);
    deduped.push(call);
  }
  return deduped;
}

function showToast(message) {
  if (!dom.toast) return;
  dom.toast.textContent = message;
  dom.toast.hidden = false;
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => {
    dom.toast.hidden = true;
  }, 3200);
}

function triggerStampAnimation() {
  if (!dom.heroProofBadge) return;
  dom.heroProofBadge.classList.remove('is-stamped');
  void dom.heroProofBadge.offsetWidth;
  dom.heroProofBadge.classList.add('is-stamped');
}

function startStepLighting() {
  stopStepLighting();
  const pills = Array.from(dom.chainPills.querySelectorAll('.step-pill'));
  if (pills.length === 0) return;
  let idx = 0;
  pills[0].classList.add('is-lighting');
  state.lightingTimer = setInterval(() => {
    pills.forEach((p) => p.classList.remove('is-lighting'));
    idx = (idx + 1) % pills.length;
    pills[idx].classList.add('is-lighting');
  }, 150);
}

function stopStepLighting() {
  if (state.lightingTimer) {
    clearInterval(state.lightingTimer);
    state.lightingTimer = null;
  }
  const pills = Array.from(dom.chainPills.querySelectorAll('.step-pill'));
  pills.forEach((p) => p.classList.remove('is-lighting'));
}

/* ---------- State Normalization ---------- */

function isActive(call) {
  return Boolean(call && !call.resolution && call.status === 'OPEN' && Date.parse(call.expiresAt) > Date.now());
}

function canSign(call, d, mode) {
  const account = getConnectedPubkey();
  if (!account || !d || d._account !== account || !isActive(call) || d.callId !== call.id ||
      Date.now() < d._ts || Date.now() - d._ts >= 30000) return false;
  if (mode === 'fade') return d.isDemoWallet === false && Boolean(d.transaction || d.unsignedTransaction);
  const sim = d.simulation;
  return Boolean(d.swapTransaction && sim?.ok && sim.err === null && sim.isDemoWallet === false &&
    sim.walletUsed === account && d.inputAmountLamports === 50000000);
}

function selectCall(id) {
  state.selectionSeq++;
  state.selectedCallId = id || null;
  state.loadMessage = '';
  history.replaceState(null, '', id ? '/call/' + encodeURIComponent(id) : '/');
}

function getSelectedCall() {
  if (state.selectedCallId) {
    const found = state.calls.find((c) => c.id === state.selectedCallId);
    return found || null;
  }
  if (state.focusedAgentId) {
    const agentCall = state.calls.find((c) => c.agentId === state.focusedAgentId);
    return agentCall || null;
  }
  return state.openCalls[0] || state.calls[0] || null;
}

function normalizeLeaderboard(data) {
  let raw = [];
  if (Array.isArray(data?.leaderboard) && data.leaderboard.length > 0) {
    raw = data.leaderboard;
  } else if (data?.calibration?.agents && typeof data.calibration.agents === 'object') {
    raw = Object.values(data.calibration.agents);
  }
  const byId = new Map();
  for (const def of DEFAULT_AGENTS) {
    byId.set(def.agentId, { ...def });
  }
  for (const item of raw) {
    const id = item.agentId || item.id;
    if (!id) continue;
    const base = byId.get(id) || { agentId: id, name: item.name || id, weight: 0.33, avgBrier: null };
    byId.set(id, {
      ...base,
      ...item,
      agentId: id,
      name: item.name || base.name,
    });
  }
  return DEFAULT_AGENTS.map((d) => byId.get(d.agentId));
}

function ingestArenaPayload(data, preferCall = null) {
  if (!data) return;
  if (data.arena) state.arena = data.arena;
  if (data.attribution) state.attribution = data.attribution;

  // Merge calls cleanly preserving newest-first ordering and NEVER wiping historical resolved calls
  const callMap = new Map();
  const hasFullSnapshot = Array.isArray(data.calls);
  const sources = [
    ...(preferCall ? [preferCall] : []),
    ...(data.newCall ? [data.newCall] : []),
    ...(data.heroCall ? [data.heroCall] : []),
    ...(Array.isArray(data.newlyResolvedCalls) ? data.newlyResolvedCalls : []),
    ...(Array.isArray(data.calls) ? data.calls : []),
    ...(Array.isArray(data.openCalls) ? data.openCalls : []),
    ...(Array.isArray(data.resolvedCalls) ? data.resolvedCalls : []),
    ...(!hasFullSnapshot ? state.calls : []),
  ];
  for (const c of sources) {
    if (c && c.id && !callMap.has(c.id)) {
      callMap.set(c.id, c);
    }
  }
  const allCalls = Array.from(callMap.values()).sort((a, b) => {
    const ta = new Date(a.createdAt || 0).getTime();
    const tb = new Date(b.createdAt || 0).getTime();
    return tb - ta;
  });

  for (const old of state.calls) {
    const next = callMap.get(old.id);
    if (!next || next.evidenceHash !== old.evidenceHash || next.status !== old.status ||
        next.commitProof?.signature !== old.commitProof?.signature ||
        next.commitProof?.onchainStatus !== old.commitProof?.onchainStatus) {
      state.verifyCache.delete(old.id);
      state.backCache.delete(old.id);
      state.fadeCache.delete(old.id);
    }
  }
  state.calls = allCalls;
  state.openCalls = dedupeOpenCalls(
    allCalls.filter((c) => c.status !== 'RESOLVED' && !c.resolution)
  );
  state.resolvedCalls = allCalls.filter((c) => c.status === 'RESOLVED' || Boolean(c.resolution));

  state.leaderboard = normalizeLeaderboard(data);

  if (preferCall?.id) {
    state.selectedCallId = preferCall.id;
  } else if (data.newCall?.id) {
    state.selectedCallId = data.newCall.id;
  } else if (!state.selectedCallId || !callMap.has(state.selectedCallId)) {
    state.selectedCallId = data.heroCall?.id || state.openCalls[0]?.id || allCalls[0]?.id || null;
  }
}

/* ---------- Rendering ---------- */

function renderHeaderAndFooter() {
  const count = state.arena?.totalCalls ?? state.calls.length;
  const last = Date.parse(state.arena?.lastTickAt);
  const time = Number.isFinite(last) ? new Date(last).toISOString().slice(5, 16).replace('T', ' ') + ' UTC' : 'No cycle recorded';
  dom.liveStatusText.textContent = `${formatInt(count)} call${count === 1 ? '' : 's'} · ${time}`;

  if (dom.cgAttribution) {
    dom.cgAttribution.textContent = state.attribution?.text || 'Data powered by CoinGecko';
    dom.cgAttribution.href = /^https:\/\/(?:www\.)?coingecko\.com\//i.test(state.attribution?.url)
      ? state.attribution.url : 'https://www.coingecko.com/en/api';
  }

  const tierRaw = String(state.arena?.dataTier || 'PUBLIC_FALLBACK');
  const tierLabel = tierRaw.includes('ANALYST') || tierRaw.includes('PRO')
    ? 'CoinGecko Analyst'
    : 'CoinGecko Public + GeckoTerminal';
  dom.dataTierPill.textContent = tierLabel;
}

function renderWalletUI() {
  const ws = getWalletState();
  const call = getSelectedCall();
  const isShort = call?.direction === 'SHORT';
  if (ws.connected) {
    dom.btnWallet.classList.add('is-connected');
    dom.walletBtnLabel.textContent = `${ws.providerName || 'Wallet'} · ${ws.shortKey}`;
    dom.walletModeTag.textContent = 'Connected';
    dom.btnBackLabel.textContent = isShort
      ? 'Preview SOL to USDC'
      : 'Preview 0.05 SOL';
  } else {
    dom.btnWallet.classList.remove('is-connected');
    dom.walletBtnLabel.textContent = 'Connect Wallet';
    dom.walletModeTag.textContent = 'Demo Sim Mode';
    dom.btnBackLabel.textContent = isShort
      ? 'Simulate USDC hedge'
      : 'Simulate swap';
  }
}

function renderAgentStrip() {
  const pills = Array.from(dom.agentStrip.querySelectorAll('.agent-pill'));
  const normalizedPcts = computeNormalizedWeightPcts(state.leaderboard);
  state.leaderboard.forEach((agent, idx) => {
    const pill = pills.find((el) => el.dataset.agentId === agent.agentId);
    if (!pill) return;
    const isFocused = state.focusedAgentId === agent.agentId;
    pill.classList.toggle('is-focused', isFocused);
    pill.setAttribute('aria-pressed', String(isFocused));

    const nameEl = pill.querySelector('.agent-name');
    const brierEl = pill.querySelector('.metric-brier');
    const weightEl = pill.querySelector('.metric-weight');

    if (nameEl) nameEl.textContent = agent.name;
    const pct = normalizedPcts[idx] ?? 0;
    if (weightEl) {
      weightEl.textContent = `Wt ${pct}%`;
    }
    if (brierEl) {
      brierEl.textContent =
        agent.avgBrier !== null && agent.avgBrier !== undefined && Number.isFinite(Number(agent.avgBrier))
          ? `Brier ${Number(agent.avgBrier).toFixed(3)}`
          : 'Pending';
    }
  });
}

function renderHeroCard() {
  const call = getSelectedCall();
  if (!call) {
    dom.heroDirectionBadge.textContent = 'No call';
    dom.heroDirectionBadge.className = 'dir-badge';
    dom.heroHorizonPill.textContent = 'Horizon pending';
    dom.heroConfidencePill.textContent = 'Confidence pending';
    dom.heroAgentLabel.textContent = state.focusedAgentId ? AGENT_NAME_BY_ID[state.focusedAgentId] : 'ProofCall';
    dom.heroProofText.textContent = 'Waiting for evidence';
    dom.heroSolscanLink.hidden = true;
    dom.heroThesis.textContent = state.loadMessage || 'Run a cycle to see the first prediction for this agent.';
    dom.heroProofBadge.disabled = true;
    renderCrowdConsensus(null);
    renderChainRail(null);
    dom.statEntryPrice.textContent = '—';
    dom.statSignalGap.textContent = '—';
    dom.statSignalGap.className = 'stat-value mono';
    dom.statMaturity.textContent = '—';
    dom.btnDrawerSim.disabled = dom.btnBack.disabled = dom.btnFade.disabled = true;
    dom.actionRibbon.hidden = true;
    return;
  }

  dom.heroProofBadge.disabled = false;

  const isShort = call.direction === 'SHORT';
  dom.heroDirectionBadge.textContent = `${call.direction} ${call.symbol}`;
  dom.heroDirectionBadge.className = `dir-badge ${isShort ? 'dir-short' : 'dir-long'}`;
  dom.heroHorizonPill.textContent = formatHorizon(call.horizonMinutes);
  dom.heroConfidencePill.textContent = formatConfidence(call.confidence);
  dom.heroAgentLabel.textContent = `by ${call.agentName || AGENT_NAME_BY_ID[call.agentId] || call.agentId}`;

  const proof = getCallProofInfo(call);
  dom.heroProofText.textContent = proof.badgeText;
  if (proof.isConfirmed && typeof proof.solscanUrl === 'string' && /^https:\/\/solscan\.io\//i.test(proof.solscanUrl)) {
    dom.heroSolscanLink.href = proof.solscanUrl;
    dom.heroSolscanLink.hidden = false;
  } else {
    dom.heroSolscanLink.hidden = true;
  }

  dom.heroThesis.textContent = getCallThesis(call);

  dom.statEntryPrice.textContent = formatUsd(call.entryPriceUsd);
  const gap = formatSignalGap(call);
  if (dom.statSignalGapLabel) dom.statSignalGapLabel.textContent = gap.label;
  dom.statSignalGap.textContent = gap.text;
  dom.statSignalGap.className = `stat-value mono ${gap.tone}`.trim();

  renderWalletUI();
  updateHeroCountdownOnly();
  renderCrowdConsensus(call);
  renderActionRibbonForCall(call);
  renderChainRail(call);
}

function updateHeroCountdownOnly() {
  const call = getSelectedCall();
  if (!call) return;
  dom.btnBack.disabled = state.busy.back || !isActive(call);
  dom.btnFade.disabled = state.busy.fade || !isActive(call);
  dom.btnDrawerSim.disabled = dom.btnBack.disabled;
  for (const btn of dom.actionRibbon.querySelectorAll('[data-action^="sign-"]')) {
    const mode = btn.dataset.action === 'sign-back' ? 'back' : 'fade';
    const data = (mode === 'back' ? state.backCache : state.fadeCache).get(call.id);
    if (!canSign(call, data, mode)) {
      btn.disabled = true;
      btn.textContent = 'Preview expired';
    }
  }
  const cd = formatCountdown(call);
  dom.statMaturityLabel.textContent = cd.label;
  dom.statMaturity.textContent = cd.text;
  dom.statMaturity.className = `stat-value mono ${cd.tone}`.trim();
}

function renderCrowdConsensus(call) {
  const { back, fade, backPct, fadePct } = getCrowdCounts(call);
  dom.crowdBackCount.textContent = formatInt(back);
  dom.crowdFadeCount.textContent = formatInt(fade);
  dom.crowdBackPct.textContent = back + fade ? `${backPct}%` : '';
  dom.crowdFadePct.textContent = back + fade ? `${fadePct}%` : '';
  dom.consensusFill.style.transform = `scaleX(${(backPct / 100).toFixed(4)})`;
  dom.consensusProgressbar.setAttribute('aria-valuenow', String(backPct));
}

function renderActionRibbonForCall(call) {
  const backRes = state.backCache.get(call.id);
  const fadeRes = state.fadeCache.get(call.id);

  // Show whichever action occurred most recently for this call
  let active = null;
  if (backRes && fadeRes) {
    active = backRes._ts >= fadeRes._ts ? { mode: 'back', data: backRes } : { mode: 'fade', data: fadeRes };
  } else if (backRes) {
    active = { mode: 'back', data: backRes };
  } else if (fadeRes) {
    active = { mode: 'fade', data: fadeRes };
  }

  if (!active) {
    dom.actionRibbon.hidden = true;
    dom.actionRibbon.dataset.mode = '';
    dom.actionRibbon.dataset.state = 'idle';
    return;
  }

  dom.actionRibbon.hidden = false;
  dom.actionRibbon.dataset.mode = active.mode;
  dom.actionRibbon.dataset.state = 'done';

  if (active.mode === 'back') {
    const d = active.data;
    const sim = d.simulation || {};
    const pass = Boolean(sim.ok) && sim.err === null;
    dom.actionRibbon.className = `action-ribbon ${pass ? 'ribbon-emerald' : 'ribbon-amber'}`;
    const cuText = Number.isFinite(Number(sim.unitsConsumed)) ? `${formatInt(sim.unitsConsumed)} CU` : 'CU n/a';
    const inSol = Number.isFinite(Number(d.inputAmountSol)) ? Number(d.inputAmountSol) : 0.05;
    const outSym = d.outputSymbol || d.symbol || call.symbol;
    const isHedge = call.direction === 'SHORT' && outSym === 'USDC';
    const swapLeg = d.estimatedOutUi
      ? `${inSol} SOL → ${escapeHtml(d.estimatedOutUi)} ${escapeHtml(outSym)}${isHedge ? ' (Defensive Hedge)' : ''}`
      : `${inSol} SOL → ${escapeHtml(outSym)}`;
    const route = Array.isArray(d.routeLabels) && d.routeLabels.length > 0 ? `via ${escapeHtml(d.routeLabels.slice(0, 2).join(' → '))}` : '';
    const connected = Boolean(getConnectedPubkey());

    dom.actionRibbon.innerHTML = `
      <div class="ribbon-text mono">
        <span class="ribbon-tag ${pass ? 'tag-emerald' : 'tag-amber'}">${pass ? 'Mainnet Sim PASS' : 'Mainnet Sim Alert'}</span>
        <span>${swapLeg} · ${cuText}${route ? ` · ${route}` : ''}</span>
      </div>
      <div class="ribbon-actions">
        ${connected && canSign(call, d, 'back') ? '<button type="button" class="btn-ribbon btn-ribbon-emerald" data-action="sign-back">Sign &amp; send on Mainnet</button>' : ''}
        <button type="button" class="btn-ribbon" data-action="inspect-solana">Inspect Logs</button>
      </div>
    `;
    return;
  }

  // FADE ribbon
  const f = active.data;
  dom.actionRibbon.className = 'action-ribbon ribbon-crimson';
  const blinkUrl = typeof f.blinkActionUrl === 'string' && /^https?:\/\//i.test(f.blinkActionUrl)
    ? f.blinkActionUrl
    : typeof f.blinkApiUrl === 'string' && /^https?:\/\//i.test(f.blinkApiUrl)
    ? f.blinkApiUrl
    : '';
  const rawDialUrl = f.dialToUrl || (blinkUrl ? `https://dial.to/?action=solana-action:${encodeURIComponent(blinkUrl)}` : '#');
  const dialUrl = typeof rawDialUrl === 'string' && /^https:\/\/dial\.to\//i.test(rawDialUrl) ? rawDialUrl : '#';
  const slotInfo = f.slot ? `Slot ${formatInt(f.slot)}` : 'Devnet Memo';
  const connected = Boolean(getConnectedPubkey());

  dom.actionRibbon.innerHTML = `
    <div class="ribbon-text mono">
      <span class="ribbon-tag tag-crimson">Blink Ready</span>
      <span>Counter-call Blink ready · ${escapeHtml(slotInfo)} · Unsigned memo ready to sign</span>
    </div>
    <div class="ribbon-actions">
      <a class="btn-ribbon btn-ribbon-crimson" href="${escapeHtml(dialUrl)}" target="_blank" rel="noopener noreferrer">Open on dial.to ↗</a>
      <button type="button" class="btn-ribbon" data-action="copy-blink" data-url="${escapeHtml(blinkUrl || dialUrl)}">Copy Blink URL</button>
      ${connected && canSign(call, f, 'fade') ? '<button type="button" class="btn-ribbon" data-action="sign-fade">Sign Challenge</button>' : ''}
    </div>
  `;
}

function renderChainRail(call) {
  const steps = Array.isArray(call?.steps) && call.steps.length > 0
    ? call.steps
    : [];
  if (!steps.length) {
    dom.chainPills.textContent = 'No evidence steps recorded.';
    return;
  }

  const html = steps
    .map((s, idx) => {
      const num = idx + 1;
      const slug = formatStepSlug(s, num);
      const isFallback = String(s.status || '').toUpperCase() === 'FALLBACK';
      const icon = isFallback ? '~' : s.status === 'OK' ? '✓' : '…';
      const baseTitle = s.title || s.endpoint || slug;
      const pillTitle = isFallback ? `${baseTitle} (Public-tier fallback)` : baseTitle;
      const pill = `<button class="step-pill ${isFallback ? 'is-fallback' : ''}" type="button" data-step="${num}" title="${escapeHtml(pillTitle)}"><span class="step-slug">${num}. ${escapeHtml(slug)}</span><span class="step-check">${icon}</span></button>`;
      return idx < steps.length - 1 ? `${pill}<span class="chain-arrow" aria-hidden="true">→</span>` : pill;
    })
    .join('');

  dom.chainPills.innerHTML = html;
}

function renderHistoryPanel() {
  const agentFilter = state.focusedAgentId;
  const openFiltered = agentFilter
    ? state.openCalls.filter((c) => c.agentId === agentFilter)
    : state.openCalls;
  const resolvedFiltered = agentFilter
    ? state.resolvedCalls.filter((c) => c.agentId === agentFilter)
    : state.resolvedCalls;

  dom.countActive.textContent = String(openFiltered.length);
  dom.countResolved.textContent = String(resolvedFiltered.length);

  if (agentFilter) {
    dom.filterChip.hidden = false;
    dom.filterChipText.textContent = AGENT_NAME_BY_ID[agentFilter] || agentFilter;
  } else {
    dom.filterChip.hidden = true;
  }

  const baseRows = state.historyTab === 'resolved' ? resolvedFiltered : openFiltered;
  const selectedId = getSelectedCall()?.id;
  const rows = selectedId
    ? [...baseRows].sort((a, b) => (a.id === selectedId ? -1 : b.id === selectedId ? 1 : 0))
    : baseRows;

  if (dom.historyCountHint) {
    if (rows.length === 0) {
      dom.historyCountHint.textContent = 'Click any call to focus · Verify Proof for live check';
    } else if (state.historyTab === 'resolved') {
      dom.historyCountHint.textContent = `${rows.length} graded call${rows.length === 1 ? '' : 's'} · Scroll list · Lower Brier = better`;
    } else {
      dom.historyCountHint.textContent = `${rows.length} active pair${rows.length === 1 ? '' : 's'} · Click to focus${rows.length > 4 ? ' · Scroll list' : ''}`;
    }
  }

  if (rows.length === 0) {
    dom.historyList.innerHTML = `<div class="history-empty">${
      state.historyTab === 'resolved'
        ? 'No scores yet. Grading waits for the close of the expiry minute.'
        : 'No active calls for this filter.'
    }</div>`;
    return;
  }

  const isResolvedTab = state.historyTab === 'resolved';
  dom.historyList.innerHTML = rows
    .map((call) => {
      const isShort = call.direction === 'SHORT';
      const proof = getCallProofInfo(call);
      const isSelected = call.id === selectedId;
      const agentName = call.agentName || AGENT_NAME_BY_ID[call.agentId] || call.agentId;
      const proofLabel = state.verifyCache.get(call.id)?.verified ? 'Verified ✓'
      : proof.isConfirmed ? 'Devnet' : proof.signature ? 'Signed' : 'Hash only';

      let metricHtml = `<span class="row-metric mono">${escapeHtml(formatUsd(call.entryPriceUsd))}</span>`;
      if (isResolvedTab && call.resolution) {
        const isHit = String(call.resolution.outcome || '').toUpperCase() === 'WIN';
        const moveText = formatRealizedMovePct(call);
        const brierText = `Brier ${Number(call.resolution.brierScore ?? 0).toFixed(3)}`;
        metricHtml = `
          <span class="row-metric row-metric-resolved mono">
            <span class="outcome-pill ${isHit ? 'outcome-hit' : 'outcome-miss'}">${isHit ? 'HIT' : 'MISS'}</span>
            ${moveText ? `<span class="metric-move ${isHit ? 'val-pos' : 'val-neg'}">${escapeHtml(moveText)}</span>` : ''}
            <span class="metric-brier-val">${escapeHtml(brierText)}</span>
          </span>
        `;
      }

      return `
        <div class="history-row ${isResolvedTab ? 'is-resolved' : ''} ${isSelected ? 'is-selected' : ''}" data-call-id="${escapeHtml(call.id)}" role="button" tabindex="0">
          <span class="row-dir ${isShort ? 'dir-short' : 'dir-long'}">${escapeHtml(call.direction)} ${escapeHtml(call.symbol)}</span>
          <span class="row-agent">${escapeHtml(agentName)}</span>
          <span class="row-thesis">${escapeHtml(formatHistoryExcerpt(call))}</span>
          ${metricHtml}
          <span class="row-proof mono">${escapeHtml(proofLabel)}</span>
          <button class="btn-row-verify" type="button" data-verify-call="${escapeHtml(call.id)}">Verify Proof</button>
        </div>
      `;
    })
    .join('');
}

function updateDrawerHeader(call) {
  if (state.drawerTab === 'protocols') {
    dom.drawerTitle.textContent = 'Developer Protocols (x402, MCP, Blink)';
    dom.drawerSubtitle.textContent = 'x402 v2 conviction feed · JSON-RPC 2.0 MCP · Solana Actions v2.1.3';
    return;
  }
  if (call) {
    dom.drawerTitle.textContent = `${call.direction} ${call.symbol} · Provenance`;
    dom.drawerSubtitle.textContent = `${call.id} · ${AGENT_NAME_BY_ID[call.agentId] || call.agentId}`;
  } else {
    dom.drawerTitle.textContent = 'Provenance & Protocols';
    dom.drawerSubtitle.textContent = 'Live verification & developer APIs';
  }
}

function renderDrawerProtocols(call) {
  if (!dom.protoBlinkSnippet) return;
  const origin = window.location?.origin && window.location.origin !== 'null'
    ? window.location.origin
    : 'https://proofcall.quiet-ledger-27a12e8884b5.workers.dev';
  const callId = call?.id || 'latest';
  const actionUrl = `${origin}/api/actions/call/${encodeURIComponent(callId)}`;
  const dialUrl = `https://dial.to/?action=${encodeURIComponent(`solana-action:${actionUrl}`)}`;

  if (dom.protoBlinkStatus) {
    dom.protoBlinkStatus.textContent = call
      ? `Active Blink · ${call.direction} ${call.symbol} (${call.id})`
      : 'Ready · GET / POST /api/actions/call/:id';
  }
  dom.protoBlinkSnippet.textContent = [
    `# Solana Actions v2.1.3 Endpoint`,
    `GET  ${actionUrl}`,
    `POST ${actionUrl}?side=fade`,
    `POST ${actionUrl}?side=back&amount=0.05`,
    ``,
    `# Dialect Blink URL`,
    dialUrl,
  ].join('\n');

  if (dom.btnCopyProtoBlink) {
    dom.btnCopyProtoBlink.disabled = !call;
    dom.btnCopyProtoBlink.dataset.url = dialUrl;
  }
  if (dom.linkOpenProtoBlink) {
    dom.linkOpenProtoBlink.hidden = !call;
    dom.linkOpenProtoBlink.href = dialUrl;
  }
}

function renderDrawerContent() {
  const call = getSelectedCall();
  updateDrawerHeader(call);
  renderDrawerProof(call);
  renderDrawerSolana(call);
  renderDrawerProtocols(call);
}

function renderDrawerProof(call) {
  if (!call) {
    dom.verifyCard.hidden = true;
    dom.drawerStepsList.innerHTML = '<div class="history-empty">Select a call to see its evidence.</div>';
    return;
  }

  const proof = getCallProofInfo(call);
  dom.verifyCard.hidden = false;
  const verified = state.verifyCache.get(call.id);

  const statusText = verified?.onchainStatus || proof.onchainStatus;
  const isConfirmedStatus =
    statusText === 'CONFIRMED_DEVNET' ||
    statusText === 'CONFIRMED_ONCHAIN' ||
    proof.isConfirmed;
  const slotVal = verified?.slot ?? proof.slot;
  const signerVal = verified?.signerPublicKey || proof.signerPublicKey || '—';
  const shaVal = verified?.storedEvidenceHash || verified?.recomputedEvidenceHash || proof.evidenceHash || '—';
  const memoVal = verified?.memoFound || verified?.memoDecoded || verified?.expectedMemo || proof.memo || '—';
  const solscan = verified?.solscanUrl || proof.solscanUrl;

  dom.vStatus.textContent = formatProofStatusLabel(statusText, isConfirmedStatus);
  if (dom.vSlotLabel) {
    dom.vSlotLabel.textContent = isConfirmedStatus ? 'Devnet Slot' : 'Ref Devnet Slot';
  }
  dom.vSlot.textContent = slotVal ? formatInt(slotVal) : 'Unavailable';
  if (dom.vBroadcast) {
    dom.vBroadcast.textContent = isConfirmedStatus
      ? 'Broadcast confirmed on Solana Devnet'
      : 'No confirmed broadcast';
  }
  dom.vSigner.textContent = signerVal;
  dom.vSigner.title = signerVal;
  dom.vSha256.textContent = shaVal;
  dom.vSha256.title = shaVal === '—' ? '' : shaVal;
  dom.vMemo.textContent = memoVal;

  if (typeof solscan === 'string' && /^https:\/\/solscan\.io\//i.test(solscan) && isConfirmedStatus) {
    dom.vSolscan.href = solscan;
    dom.vSolscan.hidden = false;
  } else {
    dom.vSolscan.hidden = true;
  }

  if (verified) {
    dom.verifyCard.dataset.verifyState = 'done';
    const shaBadge = verified.sha256Match
      ? '<span class="v-badge v-pass">SHA-256 Match ✓</span>'
      : '<span class="v-badge v-fail">SHA-256 Mismatch ✕</span>';
    const edBadge = verified.ed25519Verified && verified.signerMatch
      ? '<span class="v-badge v-pass">Ed25519 signer matched ✓</span>'
      : proof.signature ? '<span class="v-badge v-fail">Signature or signer mismatch</span>'
      : '<span class="v-badge v-neutral">No signed memo</span>';
    const chainBadge = verified.verified && verified.memoMatch && verified.signerMatch
      ? '<span class="v-badge v-pass">Memo matched ✓</span>'
      : '<span class="v-badge v-neutral">Memo unverified</span>';
    const r = verified.resolveVerification;
    const candle = r?.source === 'OHLCV' || r?.candleTimestampSec
      ? Number(r.candleTimestampSec) * 1000 : NaN;
    const grade = r && Number.isFinite(new Date(candle).getTime()) && candle > 0
      ? `<span class="v-badge ${r.resolveHashMatch ? 'v-neutral' : 'v-fail'}">Grade hash ${r.resolveHashMatch ? 'matched' : 'mismatch'} · candle ${new Date(candle).toISOString().slice(0, 16).replace('T', ' ')} UTC</span>` : '';
    dom.verifyBadges.innerHTML = shaBadge + edBadge + chainBadge + grade;
  } else if (state.busy.verify) {
    dom.verifyCard.dataset.verifyState = 'loading';
    dom.verifyBadges.innerHTML = '<span class="v-badge v-neutral">Verifying SHA-256 &amp; Ed25519 signature live…</span>';
  } else {
    dom.verifyCard.dataset.verifyState = 'idle';
    dom.verifyBadges.innerHTML = '<span class="v-badge v-neutral">Click Verify Proof for live cryptographic check</span>';
  }

  // Render 5-Step Accordion
  const steps = Array.isArray(call.steps) ? call.steps : [];
  dom.drawerStepsList.innerHTML = steps
    .map((s, idx) => {
      const stepNum = idx + 1;
      const expanded = state.expandedStep === stepNum;
      const slug = formatStepSlug(s, stepNum);
      const evidenceObj = s.evidence ?? s.data ?? s.metrics ?? null;
      const evidenceStr = evidenceObj ? JSON.stringify(evidenceObj, null, 2) : '';
      const isFallback = String(s.status || '').toUpperCase() === 'FALLBACK';
      const statusBadge = isFallback ? 'Fallback ~' : `${escapeHtml(String(s.status || 'Pending'))}${s.status === 'OK' ? ' ✓' : ''}`;
      const heading = s.title || s.label || s.name || slug;
      return `
        <div class="step-card ${expanded ? 'is-expanded' : ''}" data-step-card="${stepNum}">
          <button class="step-card-trigger" type="button" data-toggle-step="${stepNum}">
            <span class="step-card-title">${stepNum}. ${escapeHtml(heading)}</span>
            <span class="step-card-status mono ${isFallback ? 'is-fallback' : ''}">${statusBadge}</span>
          </button>
          <div class="step-card-body" ${expanded ? '' : 'hidden'}>
            <div class="step-endpoint mono">${escapeHtml(s.endpoint || slug)}</div>
            <div class="step-ts mono">${escapeHtml(s.fetchedAt || call.createdAt || '')}</div>
            ${s.summary ? `<div class="step-summary">${escapeHtml(s.summary)}</div>` : ''}
            ${evidenceStr ? `<pre class="step-evidence-pre mono">${escapeHtml(evidenceStr)}</pre>` : ''}
          </div>
        </div>
      `;
    })
    .join('');
}

function formatPriceImpactPct(rawVal) {
  const num = Number(rawVal);
  if (!Number.isFinite(num) || num <= 0) return '0.00';
  if (num < 0.0001) return '<0.0001';
  if (num < 0.01) return num.toFixed(4);
  return num.toFixed(2);
}

function renderDrawerSolana(call) {
  if (!call) return;
  const backRes = state.backCache.get(call.id);
  if (backRes) {
    const sim = backRes.simulation || {};
    const outSym = backRes.outputSymbol || backRes.symbol || call.symbol;
    const logsPreview = Array.isArray(sim.logsSample) && sim.logsSample.length > 0
      ? `<pre class="step-evidence-pre mono">${escapeHtml(sim.logsSample.join('\n'))}</pre>`
      : '';
    dom.solanaSimBody.innerHTML = `
      <div><strong>Status:</strong> ${sim.ok && sim.err === null ? 'PASS (err: null)' : `ALERT (${escapeHtml(JSON.stringify(sim.err))})`}</div>
      <div><strong>Compute Units:</strong> ${formatInt(sim.unitsConsumed)} CU · Logs: ${formatInt(sim.logsCount)}</div>
      <div><strong>Quote:</strong> ${escapeHtml(backRes.inputAmountSol)} SOL → ${escapeHtml(backRes.estimatedOutUi || '—')} ${escapeHtml(outSym)} (Impact: ${escapeHtml(formatPriceImpactPct(backRes.priceImpactPct))}%)</div>
      <div><strong>Route:</strong> ${escapeHtml(Array.isArray(backRes.routeLabels) ? backRes.routeLabels.join(' → ') : 'Jupiter v1')}</div>
      <div><strong>Wallet:</strong> ${escapeHtml(shortenPubkey(sim.walletUsed || ''))} ${sim.isDemoWallet ? '(Public Mainnet Demo Wallet)' : '(Connected Wallet)'}</div>
      <div><strong>RPC:</strong> ${escapeHtml(sim.rpcUsed || 'Solana Mainnet')}</div>
      ${logsPreview}
    `;
  } else {
    dom.solanaSimBody.textContent = 'Preview a Jupiter swap on Mainnet. No funds move during simulation.';
  }

  const fadeRes = state.fadeCache.get(call.id);
  if (fadeRes) {
    const dialUrl = /^https:\/\/dial\.to\//i.test(fadeRes.dialToUrl) ? fadeRes.dialToUrl : '#';
    const blinkEp = fadeRes.blinkActionUrl || fadeRes.blinkApiUrl || '—';
    dom.solanaBlinkBody.innerHTML = `
      <div><strong>Memo:</strong> ${escapeHtml(fadeRes.memo || '—')}</div>
      <div><strong>Slot:</strong> ${formatInt(fadeRes.slot)}</div>
      <div><strong>Blink Endpoint:</strong> ${escapeHtml(blinkEp)}</div>
      <div style="margin-top:6px"><a class="inline-ext" href="${escapeHtml(dialUrl)}" target="_blank" rel="noopener noreferrer">Open Counter-Vow on dial.to ↗</a></div>
    `;
  } else {
    dom.solanaBlinkBody.textContent = 'Build a challenge or fetch the action details for this call.';
  }
}

function renderAll() {
  renderHeaderAndFooter();
  renderWalletUI();
  renderAgentStrip();
  renderHeroCard();
  renderHistoryPanel();
  if (state.drawerOpen) {
    renderDrawerContent();
  }
}

/* ---------- Drawer Controls ---------- */

let returnFocus;
function openDrawer(tab = 'proof', stepNum = null) {
  if (!state.drawerOpen) returnFocus = document.activeElement;
  state.drawerOpen = true;
  $('top').inert = true;
  if (stepNum) state.expandedStep = Number(stepNum);
  switchDrawerTab(tab);
  dom.drawerBackdrop.hidden = false;
  dom.drawer.classList.add('open');
  dom.drawer.setAttribute('aria-hidden', 'false');
  dom.btnCloseDrawer.focus();
  renderDrawerContent();

  const call = getSelectedCall();
  if (tab === 'proof' && call) {
    runLiveVerify(call.id);
  }
}

function closeDrawer() {
  state.drawerOpen = false;
  $('top').inert = false;
  (returnFocus?.isConnected ? returnFocus : dom.heroProofBadge).focus();
  dom.drawer.classList.remove('open');
  dom.drawer.setAttribute('aria-hidden', 'true');
  dom.drawerBackdrop.hidden = true;
}

function switchDrawerTab(tab) {
  state.drawerTab = tab;
  const tabs = Array.from(dom.drawer.querySelectorAll('.drawer-tab'));
  tabs.forEach((el) => {
    const active = el.dataset.tab === tab;
    el.classList.toggle('is-active', active);
    el.setAttribute('aria-selected', String(active));
  });

  const panels = {
    proof: $('panel-proof'),
    solana: $('panel-solana'),
    protocols: $('panel-protocols'),
    byo: $('panel-byo'),
  };
  for (const [key, panel] of Object.entries(panels)) {
    if (!panel) continue;
    panel.hidden = key !== tab;
    panel.classList.toggle('is-active', key === tab);
  }
  updateDrawerHeader(getSelectedCall());
}

/* ---------- Live API Actions ---------- */

async function fetchJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    signal: options.signal || AbortSignal.timeout(22000),
    headers: { Accept: 'application/json', ...(options.headers || {}) },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, headers: res.headers, data: json };
}

async function loadArena() {
  dom.btnRunCycle.disabled = true;
  dom.btnRunCycleLabel.textContent = 'Loading calls…';
  state.loadMessage = '';
  try {
    const { ok, data } = await fetchJson('/api/arena');
    if (!ok || !data?.ok) throw Error('Calls unavailable');
    ingestArenaPayload(data);
    if (location.pathname.startsWith('/call/')) {
      let wanted = '';
      try { wanted = decodeURIComponent(location.pathname.slice(6)); } catch { /* malformed link */ }
      const found = state.calls.find(c => c.id === wanted);
      state.selectedCallId = found?.id || '__missing__';
      if (!found) state.loadMessage = 'This call is unavailable. Choose a call below or run a new cycle.';
      if (found?.resolution) document.querySelector('[data-history-tab="resolved"]')?.click();
    }
    renderAll();
    if (getSelectedCall()) triggerStampAnimation();
  } catch {
    state.loadMessage = 'Could not load the arena. Check your connection and retry.';
    renderAll();
    dom.liveStatusText.textContent = 'Arena unavailable';
    dom.historyList.textContent = 'Retry to load call history.';
  } finally {
    dom.btnRunCycleLabel.textContent = state.arena ? 'Run Live Cycle' : 'Retry loading';
    dom.btnRunCycle.disabled = false;
    document.body.dataset.hydrated = 'true';
  }
}

async function runLiveCycle() {
  if (state.busy.tick || dom.btnRunCycle.disabled) return;
  if (!state.arena) return loadArena();
  const generation = state.selectionSeq;
  state.busy.tick = true;
  dom.btnRunCycle.disabled = true;
  dom.btnRunCycleLabel.textContent = 'Running 5-Step Chain…';
  startStepLighting();

  try {
    const payload = { forceNewCall: true };
    if (state.focusedAgentId) {
      payload.agentId = state.focusedAgentId;
    }
    const { ok, data } = await fetchJson('/api/tick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (ok && data?.ok) {
      const prevId = state.selectedCallId;
      ingestArenaPayload(data, data.newCall || data.heroCall || null);
      if (generation === state.selectionSeq) selectCall(state.selectedCallId);
      else state.selectedCallId = prevId;
      renderAll();
      if (data.newCall && generation === state.selectionSeq) triggerStampAnimation();
      showToast(data.newCall ? `${data.newCall.symbol} · ${getCallProofInfo(data.newCall).badgeText}` : 'Cycle complete. No new call.');
    } else {
      showToast(data?.error?.message || 'Tick returned an error');
    }
  } catch (err) {
    showToast(`Live cycle failed: ${err?.message || 'network error'}`);
  } finally {
    stopStepLighting();
    state.busy.tick = false;
    dom.btnRunCycle.disabled = false;
    dom.btnRunCycleLabel.textContent = 'Run Live Cycle';
  }
}

async function runLiveVerify(callId) {
  if (!callId) return;
  const seq = ++state.verifySeq;
  const stillSelected = () => state.verifySeq === seq && getSelectedCall()?.id === callId;
  state.busy.verify = true;
  state.verifyCache.delete(callId);
  dom.btnVerifyNow.disabled = true;
  dom.verifyCard.dataset.verifyState = 'loading';
  dom.verifyBadges.innerHTML = '<span class="v-badge v-neutral">Checking the evidence hash, signer and memo…</span>';
  try {
    const { ok, data } = await fetchJson(`/api/calls/${encodeURIComponent(callId)}/verify`);
    if (!stillSelected()) return;
    if (!ok || data?.callId !== callId || typeof data.sha256Match !== 'boolean' ||
        data.storedEvidenceHash !== getSelectedCall().evidenceHash) throw Error('Proof unavailable');
    state.verifyCache.set(callId, data);
    renderDrawerProof(getSelectedCall());
  } catch {
    if (!stillSelected()) return;
    dom.verifyCard.dataset.verifyState = 'error';
    dom.verifyBadges.innerHTML = '<span class="v-badge v-fail">Could not check this version. Retry or reload the call.</span>';
  } finally {
    if (state.verifySeq === seq) {
      state.busy.verify = false;
      dom.btnVerifyNow.disabled = false;
      renderHeroCard();
      renderHistoryPanel();
      if (!stillSelected() && state.drawerOpen) renderDrawerProof(getSelectedCall());
    }
  }
}

async function runBackAction() {
  const call = getSelectedCall();
  if (!isActive(call) || state.busy.back) return;
  state.busy.back = true;
  dom.btnBack.disabled = true;
  const origLabel = dom.btnBackLabel.textContent;
  dom.btnBackLabel.textContent = 'Simulating on Mainnet…';

  try {
    const pubkey = getConnectedPubkey();
    const generation = state.selectionSeq;
    const started = Date.now();
    const { ok, data } = await fetchJson(`/api/calls/${encodeURIComponent(call.id)}/back`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        amountSol: 0.05,
        ...(pubkey ? { userPublicKey: pubkey } : {}),
      }),
    });

    if (generation !== state.selectionSeq || getSelectedCall()?.id !== call.id || pubkey !== getConnectedPubkey()) return;
    if (ok && data?.ok && data.callId === call.id) {
      const nextCrowd = data.crowd || data.call?.crowd;
      if (nextCrowd) {
        call.crowd = nextCrowd;
        renderCrowdConsensus(call);
      }
      state.backCache.set(call.id, { ...data, _account: pubkey, _ts: started });
      renderActionRibbonForCall(call);
      renderDrawerSolana(call);
      showToast(
        data.simulation?.ok
          ? `Mainnet simulation PASS (${formatInt(data.simulation.unitsConsumed)} CU)`
          : 'Mainnet quote returned — inspect simulation log'
      );
    } else {
      showToast(data?.error?.message || 'Back simulation failed');
    }
  } catch (err) {
    showToast(`Back request failed: ${err?.message || 'network error'}`);
  } finally {
    state.busy.back = false;
    updateHeroCountdownOnly();
    dom.btnBackLabel.textContent = origLabel;
    renderWalletUI();
  }
}

async function runFadeAction() {
  const call = getSelectedCall();
  if (!isActive(call) || state.busy.fade) return;
  state.busy.fade = true;
  dom.btnFade.disabled = true;
  dom.btnFadeLabel.textContent = 'Building Blink Counter-Vow…';

  try {
    const pubkey = getConnectedPubkey();
    const generation = state.selectionSeq;
    const started = Date.now();
    const { ok, data } = await fetchJson(`/api/calls/${encodeURIComponent(call.id)}/fade`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(pubkey ? { userPublicKey: pubkey } : {}),
    });

    if (generation !== state.selectionSeq || getSelectedCall()?.id !== call.id || pubkey !== getConnectedPubkey()) return;
    if (ok && data?.ok && data.callId === call.id) {
      const nextCrowd = data.crowd || data.call?.crowd;
      if (nextCrowd) {
        call.crowd = nextCrowd;
        renderCrowdConsensus(call);
      }
      state.fadeCache.set(call.id, { ...data, _account: pubkey, _ts: started });
      renderActionRibbonForCall(call);
      renderDrawerSolana(call);
      showToast('Solana Blink challenge ready');
    } else {
      showToast(data?.error?.message || 'Fade action failed');
    }
  } catch (err) {
    showToast(`Fade request failed: ${err?.message || 'network error'}`);
  } finally {
    state.busy.fade = false;
    updateHeroCountdownOnly();
    dom.btnFadeLabel.textContent = 'Build challenge';
  }
}

async function fetchActionMetadata() {
  const call = getSelectedCall();
  if (!call) return;
  dom.btnDrawerBlinkMeta.disabled = true;
  dom.solanaBlinkBody.textContent = 'Fetching GET /api/actions/call/:id…';
  try {
    const { status, data } = await fetchJson(`/api/actions/call/${encodeURIComponent(call.id)}`);
    if (getSelectedCall()?.id !== call.id) return;
    dom.solanaBlinkBody.innerHTML = `<pre class="proto-pre mono" style="border:none;padding:0;background:transparent">HTTP ${status}\n${escapeHtml(JSON.stringify(data, null, 2))}</pre>`;
  } catch (err) {
    if (getSelectedCall()?.id !== call.id) return;
    dom.solanaBlinkBody.textContent = `Error fetching Blink metadata: ${err?.message || 'failed'}`;
  } finally {
    dom.btnDrawerBlinkMeta.disabled = false;
  }
}

async function testX402(sandbox = false) {
  const endpoint = sandbox ? '/api/x402/conviction-feed?sandbox=1' : '/api/x402/conviction-feed';
  dom.btnTestX402402.disabled = true;
  dom.btnTestX402Sandbox.disabled = true;
  if (sandbox) dom.x402StatusLine.dataset.x402Sandbox = 'loading';
  dom.x402StatusLine.textContent = `Calling POST ${endpoint}…`;

  try {
    const { status, headers, data } = await fetchJson(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ limit: 5 }),
    });
    const payReqHeader = headers.get('PAYMENT-REQUIRED') || headers.get('payment-required');
    let decodedHeader = null;
    if (payReqHeader) {
      try {
        decodedHeader = JSON.parse(atob(payReqHeader));
      } catch {
        decodedHeader = payReqHeader;
      }
    }

    const valid = sandbox
      ? status === 200 && data?.mode === 'sandbox' && data?.settlement?.amount === '0' && data?.ok
      : status === 402 && decodedHeader?.x402Version === 2 && decodedHeader?.accepts?.length > 0;
    if (!valid) throw Error(`Unexpected protocol response (HTTP ${status})`);
    dom.x402StatusLine.textContent = `HTTP ${status} · ${sandbox ? 'Sandbox feed received' : 'x402 v2 challenge received'}`;
    if (sandbox) dom.x402StatusLine.dataset.x402Sandbox = 'done';

    const display = {
      httpStatus: status,
      ...(decodedHeader ? { paymentRequiredHeader: decodedHeader } : {}),
      body: data,
    };
    dom.x402Output.textContent = JSON.stringify(display, null, 2);
  } catch (err) {
    dom.x402Output.textContent = '';
    dom.x402StatusLine.textContent = `Request failed: ${err?.message || 'network error'}`;
    if (sandbox) dom.x402StatusLine.dataset.x402Sandbox = 'error';
  } finally {
    dom.btnTestX402402.disabled = false;
    dom.btnTestX402Sandbox.disabled = false;
  }
}

async function testMcpToolsList() {
  dom.btnTestMcp.disabled = true;
  dom.mcpStatusLine.dataset.mcpState = 'loading';
  dom.mcpStatusLine.textContent = 'Calling POST /api/mcp (tools/list)…';

  try {
    const { status, data } = await fetchJson('/api/mcp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      }),
    });
    const toolCount = Array.isArray(data?.result?.tools) ? data.result.tools.length : 0;
    if (status !== 200 || data?.jsonrpc !== '2.0' || data?.error || !toolCount) {
      throw Error(`No tool list returned (HTTP ${status})`);
    }
    dom.mcpStatusLine.textContent = `HTTP ${status} · ${toolCount} MCP tools`;
    dom.mcpStatusLine.dataset.mcpState = 'done';
    dom.mcpOutput.textContent = JSON.stringify(data, null, 2);
  } catch (err) {
    dom.mcpOutput.textContent = '';
    dom.mcpStatusLine.textContent = `MCP call failed: ${err?.message || 'network error'}`;
    dom.mcpStatusLine.dataset.mcpState = 'error';
  } finally {
    dom.btnTestMcp.disabled = false;
  }
}

/* ---------- Optional Client-Side-Only BYO LLM Polish ---------- */

async function polishThesisWithByo() {
  const call = getSelectedCall();
  const apiKey = dom.byoKey.value.trim();
  const provider = dom.byoProvider.value;

  if (!call) return;
  if (!apiKey) {
    dom.byoStatus.textContent = 'Enter a temporary OpenAI or Gemini API key first (kept in browser memory only).';
    return;
  }

  dom.btnByoPolish.disabled = true;
  dom.byoStatus.textContent = `Calling ${provider} directly from browser…`;

  const prompt = `Rewrite this autonomous Solana market thesis into ONE crisp, institutional 1-sentence headline (max 140 chars, preserve exact symbol, direction, price, and numbers): "${call.thesis || getCallThesis(call)}"`;

  try {
    let polished = '';
    if (provider === 'openai') {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          max_tokens: 80,
          temperature: 0.2,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
      polished = json?.choices?.[0]?.message?.content?.trim() || '';
    } else {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error?.message || `HTTP ${res.status}`);
      polished = json?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
    }

    if (!polished) throw new Error('Empty response from provider');
    state.byoThesisMap.set(call.id, polished.replace(/^["']|["']$/g, ''));
    renderHeroCard();
    dom.byoStatus.textContent = `Polished locally via ${provider} (key never touched ProofCall servers).`;
  } catch (err) {
    dom.byoStatus.textContent = `BYO call failed: ${err?.message || 'check key'}`;
  } finally {
    dom.btnByoPolish.disabled = false;
  }
}

/* ---------- Event Listeners ---------- */

function bindEvents() {
  // Wallet connect/disconnect
  dom.btnWallet.addEventListener('click', async () => {
    const ws = getWalletState();
    if (ws.connected) {
      await disconnectWallet();
      showToast('Wallet disconnected — Demo Sim Mode active');
      return;
    }
    const res = await connectWallet();
    if (res.ok) {
      showToast(`Connected ${res.providerName} (${shortenPubkey(res.publicKey)})`);
    } else {
      showToast(res.message || 'Demo Sim Mode active');
    }
  });
  onWalletChange(() => {
    state.selectionSeq++;
    state.backCache.clear();
    state.fadeCache.clear();
    renderWalletUI();
    const call = getSelectedCall();
    if (call) { renderActionRibbonForCall(call); renderDrawerSolana(call); }
  });

  // Run Live Cycle
  dom.btnRunCycle.addEventListener('click', runLiveCycle);

  // 3 Agent Pills click-to-focus
  dom.agentStrip.addEventListener('click', (e) => {
    const pill = e.target.closest('.agent-pill');
    if (!pill) return;
    const agentId = pill.dataset.agentId;
    if (state.focusedAgentId === agentId) {
      state.focusedAgentId = null;
      selectCall(state.openCalls[0]?.id || state.calls[0]?.id);
    } else {
      state.focusedAgentId = agentId;
      const latestForAgent =
        state.openCalls.find((c) => c.agentId === agentId) ||
        state.calls.find((c) => c.agentId === agentId);
      selectCall(latestForAgent?.id);
    }
    renderAll();
  });

  dom.btnClearFilter.addEventListener('click', () => {
    state.focusedAgentId = null;
    selectCall(state.openCalls[0]?.id || state.calls[0]?.id);
    renderAll();
  });

  // Hero Pre-Move Proof Badge -> opens Provenance Drawer
  dom.heroProofBadge.addEventListener('click', () => {
    openDrawer('proof', 1);
  });

  // BACK & FADE buttons
  dom.btnBack.addEventListener('click', runBackAction);
  dom.btnFade.addEventListener('click', runFadeAction);

  // Inline Action Ribbon delegated buttons
  dom.actionRibbon.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    const call = getSelectedCall();
    if (!call) return;

    if (action === 'inspect-solana') {
      openDrawer('solana');
    } else if (action === 'copy-blink') {
      const url = btn.dataset.url || '';
      try {
        await navigator.clipboard.writeText(url);
        showToast('Copied Solana Blink URL');
      } catch {
        showToast('Blink URL ready in Solana Execution tab');
      }
    } else if (action === 'sign-back') {
      const backRes = state.backCache.get(call.id);
      if (!canSign(call, backRes, 'back')) return showToast('Run a fresh simulation for this wallet.');
      state.backCache.delete(call.id);
      renderActionRibbonForCall(call);
      const res = await signAndSendVersionedTx(backRes?.swapTransaction, { chain: 'mainnet' });
      showToast(res.ok ? `Swap sent: ${shortenPubkey(res.signature || '')}` : res.error || 'Signing cancelled');
    } else if (action === 'sign-fade') {
      const fadeRes = state.fadeCache.get(call.id);
      if (!canSign(call, fadeRes, 'fade')) return showToast('Rebuild this challenge for your wallet.');
      state.fadeCache.delete(call.id);
      renderActionRibbonForCall(call);
      const res = await signLegacyTx(fadeRes?.transaction || fadeRes?.unsignedTransaction, { chain: 'devnet' });
      showToast(res.ok ? 'Counter-Vow signed by wallet' : res.error || 'Signing cancelled');
    }
  });

  // 5-Step Tool-Chain Rail -> opens Provenance Drawer focused on clicked step
  dom.chainPills.addEventListener('click', (e) => {
    const pill = e.target.closest('.step-pill');
    if (!pill) return;
    const step = Number(pill.dataset.step) || 1;
    openDrawer('proof', step);
  });

  // History Tabs
  document.querySelectorAll('[data-history-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.historyTab = btn.dataset.historyTab;
      document.querySelectorAll('[data-history-tab]').forEach((b) => {
        const active = b.dataset.historyTab === state.historyTab;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-selected', String(active));
      });
      renderHistoryPanel();
    });
  });

  // History Row selection & Verify Proof button (mouse + keyboard)
  dom.historyList.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target.closest('.history-row');
    if (!row || e.target.closest('[data-verify-call]')) return;
    e.preventDefault();
    const cid = row.dataset.callId;
    if (cid) {
      selectCall(cid);
      renderAll();
      triggerStampAnimation();
    }
  });
  dom.historyList.addEventListener('click', (e) => {
    const verifyBtn = e.target.closest('[data-verify-call]');
    if (verifyBtn) {
      e.stopPropagation();
      const cid = verifyBtn.dataset.verifyCall;
      selectCall(cid);
      renderAll();
      openDrawer('proof', 1);
      return;
    }
    const row = e.target.closest('.history-row');
    if (!row) return;
    const cid = row.dataset.callId;
    if (cid) {
      selectCall(cid);
      renderAll();
      triggerStampAnimation();
    }
  });

  // Footer Developer Protocols button
  dom.btnOpenProtocols.addEventListener('click', () => openDrawer('protocols'));

  // Drawer close / tabs / accordion
  dom.btnCloseDrawer.addEventListener('click', closeDrawer);
  dom.drawerBackdrop.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state.drawerOpen) closeDrawer();
  });

  dom.drawer.querySelectorAll('.drawer-tab').forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      switchDrawerTab(tabBtn.dataset.tab);
      if (tabBtn.dataset.tab === 'proof') {
        const call = getSelectedCall();
        if (call && !state.verifyCache.has(call.id)) {
          runLiveVerify(call.id);
        }
      }
    });
  });

  dom.drawerStepsList.addEventListener('click', (e) => {
    const trigger = e.target.closest('[data-toggle-step]');
    if (!trigger) return;
    const num = Number(trigger.dataset.toggleStep);
    state.expandedStep = state.expandedStep === num ? 0 : num;
    renderDrawerProof(getSelectedCall());
  });

  // Drawer live action buttons
  dom.btnVerifyNow.addEventListener('click', () => {
    const call = getSelectedCall();
    if (call) runLiveVerify(call.id);
  });
  dom.btnDrawerSim.addEventListener('click', runBackAction);
  dom.btnDrawerBlinkMeta.addEventListener('click', fetchActionMetadata);
  dom.btnTestX402402.addEventListener('click', () => testX402(false));
  dom.btnTestX402Sandbox.addEventListener('click', () => testX402(true));
  dom.btnTestMcp.addEventListener('click', testMcpToolsList);
  if (dom.btnCopyProtoBlink) {
    dom.btnCopyProtoBlink.addEventListener('click', async () => {
      const url = dom.btnCopyProtoBlink.dataset.url || '';
      if (!url) return;
      try {
        await navigator.clipboard.writeText(url);
        showToast('Copied Solana Blink URL');
      } catch {
        showToast('Copy failed — select URL from snippet above');
      }
    });
  }

  // BYO Narrator
  dom.btnByoPolish.addEventListener('click', polishThesisWithByo);
  dom.btnByoReset.addEventListener('click', () => {
    const call = getSelectedCall();
    if (call) state.byoThesisMap.delete(call.id);
    renderHeroCard();
    dom.byoStatus.textContent = 'Deterministic thesis restored · 0 external LLM calls.';
  });
}

/* ---------- Boot ---------- */

bindEvents();
renderWalletUI();
loadArena();
setInterval(updateHeroCountdownOnly, 1000);
