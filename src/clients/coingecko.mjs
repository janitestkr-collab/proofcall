/**
 * ProofCall CoinGecko Analyst/Pro + Live Public/GeckoTerminal Client
 * Zero fabricated/mock prices. 120s Edge Cache + in-memory TTL cache + strict subrequest telemetry.
 */
import {
  BUDGET_LIMITS,
  CANONICAL_MINTS,
  isValidSolanaBase58,
} from '../contracts/schema.mjs';

const PRO_API_BASE = 'https://pro-api.coingecko.com/api/v3';
const PUBLIC_CG_BASE = 'https://api.coingecko.com/api/v3';
const GECKOTERMINAL_BASE = 'https://api.geckoterminal.com/api/v2';
const DEXSCREENER_BASE = 'https://api.dexscreener.com';

const STABLECOIN_SYMBOLS = new Set([
  'USDC',
  'USDT',
  'PYUSD',
  'USDS',
  'DAI',
  'FDUSD',
  'UXD',
  'USDG',
  'USDE',
  'EURC',
  'BUSD',
  'TUSD',
  'USD1',
  'USX',
  'CUSD',
  'USDC.E',
  'WUSDC',
  'USDT.E',
]);

const STABLECOIN_MINTS = new Set([
  CANONICAL_MINTS.USDC,
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // Solana USDT
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo', // PYUSD
  'USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA',  // USDS
]);

// Verified canonical Solana mainnet top DEX pool addresses (used ONLY as pool metadata
// when GeckoTerminal returns HTTP 429 and live pricing falls back to api.coingecko.com)
const VERIFIED_SOLANA_POOLS = Object.freeze({
  Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh: Object.freeze({
    poolAddress: '49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6',
    poolName: 'NVDAx / USDC',
  }),
  XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB: Object.freeze({
    poolAddress: '8aDaBQkTrS6HVMjyc6EZebgdiaXhLYGriDWKWWp1NpFF',
    poolName: 'TSLAx / USDC',
  }),
  Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re: Object.freeze({
    poolAddress: '78ReVNMLGRWmjtf2HmBoHUe2pRcsctXTTbxJnbhchyze',
    poolName: 'GLDx / USDC',
  }),
  XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp: Object.freeze({
    poolAddress: 'CKwJZwm7oj3nu4653N1EpDrqXbXAYXoPFiPeEnLouF8y',
    poolName: 'AAPLx / USDC',
  }),
  JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: Object.freeze({
    poolAddress: 'C8Gr6AUuq9hEdSYJzoEpNcdjpojPZwqG5MtQbeouNNwg',
    poolName: 'JUP / SOL',
  }),
  '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R': Object.freeze({
    poolAddress: '6UmmUiYoBjSrhakAobJw8BvkmJtDVxaeBtbt7rxWo1mg',
    poolName: 'RAY / USDC',
  }),
  jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL: Object.freeze({
    poolAddress: 'G2FiE1yn9N9ZJx5e1E2LxxMnHvb1H3hCuHLPfKJ98smA',
    poolName: 'JTO / JitoSOL',
  }),
  HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: Object.freeze({
    poolAddress: '9n3dSLrERZQp95dHXywft7xV8D8xnGFLaUHtEhQVaXaC',
    poolName: 'PYTH / SOL',
  }),
  DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: Object.freeze({
    poolAddress: '5zpyutJu9ee6jFymDGoK7F6S5Kczqtc9FomP3ueKuyA9',
    poolName: 'Bonk / SOL',
  }),
});

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function toNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toNullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function stripNetworkPrefix(id) {
  if (typeof id !== 'string') return '';
  return id.startsWith('solana_') ? id.slice('solana_'.length) : id;
}

function normalizePoolFromGeckoTerminal(poolItem, includedById = new Map(), fallbackToken = null) {
  const attrs = poolItem?.attributes || {};
  const rels = poolItem?.relationships || {};

  const baseId = rels?.base_token?.data?.id || '';
  const quoteId = rels?.quote_token?.data?.id || '';
  const baseToken = includedById.get(baseId)?.attributes || null;
  const quoteToken = includedById.get(quoteId)?.attributes || null;

  const poolAddress = attrs.address || stripNetworkPrefix(poolItem?.id || '');
  const baseMint =
    baseToken?.address ||
    stripNetworkPrefix(baseId) ||
    fallbackToken?.mint ||
    '';

  const nameParts = String(attrs.name || '').split('/').map((s) => s.trim());
  const symbol = baseToken?.symbol || nameParts[0] || fallbackToken?.symbol || '';
  const quoteSymbol = quoteToken?.symbol || nameParts[1] || 'USD';
  const name = baseToken?.name || fallbackToken?.name || symbol;

  const priceUsd = toNumber(
    attrs.base_token_price_usd ?? attrs.token_price_usd ?? fallbackToken?.priceUsd,
    0
  );
  const liquidityUsd = toNumber(attrs.reserve_in_usd, 0);
  const volume24hUsd = toNumber(attrs.volume_usd?.h24, 0);
  const volume1hUsd = toNumber(attrs.volume_usd?.h1, 0);

  const txH1 = attrs.transactions?.h1 || {};
  const txH24 = attrs.transactions?.h24 || {};
  const buysH1 = toNumber(txH1.buys, 0);
  const sellsH1 = toNumber(txH1.sells, 0);
  const buysH24 = toNumber(txH24.buys, 0);
  const sellsH24 = toNumber(txH24.sells, 0);
  const uniqueTradersH1 = toNumber(txH1.unique_traders, buysH1 + sellsH1);

  const buySellRatioH1 =
    buysH1 + sellsH1 > 0
      ? Number((buysH1 / Math.max(1, sellsH1)).toFixed(4))
      : buysH24 + sellsH24 > 0
      ? Number((buysH24 / Math.max(1, sellsH24)).toFixed(4))
      : 1;

  return {
    poolAddress,
    poolName: attrs.name || `${symbol} / ${quoteSymbol}`,
    symbol,
    name,
    mint: baseMint,
    coingeckoId: baseToken?.coingecko_coin_id || fallbackToken?.coingeckoId || null,
    quoteSymbol,
    priceUsd,
    liquidityUsd,
    volume24hUsd,
    volume1hUsd,
    change1hPct: toNullableNumber(attrs.price_change_percentage?.h1),
    change6hPct: toNullableNumber(attrs.price_change_percentage?.h6),
    change24hPct: toNullableNumber(attrs.price_change_percentage?.h24),
    buysH1,
    sellsH1,
    buysH24,
    sellsH24,
    uniqueTradersH1,
    buySellRatioH1,
    fdvUsd: toNullableNumber(attrs.fdv_usd),
    marketCapUsd: toNullableNumber(attrs.market_cap_usd),
    poolCreatedAt: attrs.pool_created_at || null,
    gtScore: toNullableNumber(attrs.gt_score),
  };
}

function isEligibleMegafilterPool(pool, minLiquidityUsd = 250_000) {
  if (!pool) return false;
  if (!isValidSolanaBase58(pool.poolAddress)) return false;
  if (!isValidSolanaBase58(pool.mint)) return false;
  if (!Number.isFinite(pool.priceUsd) || pool.priceUsd <= 0) return false;
  if (!Number.isFinite(pool.liquidityUsd) || pool.liquidityUsd < minLiquidityUsd) return false;
  const sym = String(pool.symbol || '').trim().toUpperCase();
  if (!sym || STABLECOIN_SYMBOLS.has(sym)) return false;
  if (STABLECOIN_MINTS.has(pool.mint)) return false;
  return true;
}

export function createCoinGeckoClient({
  env = {},
  cachesObj = globalThis.caches,
  fetchImpl = globalThis.fetch,
  cacheTtlSeconds = BUDGET_LIMITS.cacheTtlSeconds,
  retryDelayMs = 1800,
  minGeckoTerminalIntervalMs = fetchImpl === globalThis.fetch ? 450 : 0,
} = {}) {
  const apiKey = typeof env?.COINGECKO_API_KEY === 'string' ? env.COINGECKO_API_KEY.trim() : '';
  const tierPreference = String(env?.COINGECKO_TIER || 'auto').toLowerCase();
  const analystEnabledInitially = Boolean(apiKey) && tierPreference !== 'public';

  let tierMode = analystEnabledInitially ? 'ANALYST' : 'PUBLIC_FALLBACK';
  let analystBlocked = !analystEnabledInitially;
  let subrequestCount = 0;
  let lastGeckoTerminalReqAt = 0;

  const memoryCache = new Map();
  const topPoolSnapshotByMint = new Map();

  function getSubrequestCount() {
    return subrequestCount;
  }

  function getTierMode() {
    return tierMode;
  }

  function resetSubrequests() {
    subrequestCount = 0;
  }

  function clearCache() {
    memoryCache.clear();
  }

  function buildEdgeCacheRequest(cacheKey) {
    return new Request(`https://proofcall.internal/cg-cache/${encodeURIComponent(cacheKey)}`, {
      method: 'GET',
    });
  }

  async function readCache(cacheKey) {
    const now = Date.now();
    const memHit = memoryCache.get(cacheKey);
    if (memHit && memHit.expiresAt > now) {
      return memHit.value;
    }
    if (memHit) {
      memoryCache.delete(cacheKey);
    }

    if (cachesObj && cachesObj.default && typeof cachesObj.default.match === 'function') {
      try {
        const edgeRes = await cachesObj.default.match(buildEdgeCacheRequest(cacheKey));
        if (edgeRes && edgeRes.ok) {
          const parsed = await edgeRes.json();
          memoryCache.set(cacheKey, {
            expiresAt: now + cacheTtlSeconds * 1000,
            value: parsed,
          });
          return parsed;
        }
      } catch {
        // Edge cache unavailable in this runtime; proceed with network fetch
      }
    }
    return null;
  }

  async function writeCache(cacheKey, value) {
    const now = Date.now();
    memoryCache.set(cacheKey, {
      expiresAt: now + cacheTtlSeconds * 1000,
      value,
    });

    if (cachesObj && cachesObj.default && typeof cachesObj.default.put === 'function') {
      try {
        const cacheResponse = new Response(JSON.stringify(value), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'cache-control': `public, max-age=${cacheTtlSeconds}`,
          },
        });
        await cachesObj.default.put(buildEdgeCacheRequest(cacheKey), cacheResponse);
      } catch {
        // Ignore Edge cache write failure in non-Worker runtimes
      }
    }
  }

  async function fetchJsonCached({
    cacheKey,
    url,
    headers = {},
    tierLabel = 'PUBLIC_FALLBACK',
    allowRetry429 = false,
  }) {
    const cached = await readCache(cacheKey);
    if (cached) {
      return { ...cached, cacheHit: true };
    }

    let lastStatus = 0;
    let lastErrorText = '';
    const maxAttempts = allowRetry429 ? 2 : 1;
    const isGeckoTerminal = url.startsWith(GECKOTERMINAL_BASE);

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      if (isGeckoTerminal && minGeckoTerminalIntervalMs > 0) {
        const elapsed = Date.now() - lastGeckoTerminalReqAt;
        if (elapsed < minGeckoTerminalIntervalMs) {
          await sleep(minGeckoTerminalIntervalMs - elapsed);
        }
        lastGeckoTerminalReqAt = Date.now();
      }
      subrequestCount += 1;
      let res;
      try {
        res = await fetchImpl(url, {
          method: 'GET',
          headers: {
            accept: 'application/json',
            'user-agent': 'ProofCall/1.0 (Autonomous Solana Arena)',
            ...headers,
          },
        });
      } catch (err) {
        return {
          ok: false,
          status: 0,
          error: err?.message || 'Network fetch failed',
          data: null,
          endpoint: url,
          tier: tierLabel,
          fetchedAt: new Date().toISOString(),
          cacheHit: false,
        };
      }

      lastStatus = res.status;
      if (res.ok) {
        const data = await res.json();
        const envelope = {
          ok: true,
          status: res.status,
          data,
          endpoint: url,
          tier: tierLabel,
          fetchedAt: new Date().toISOString(),
          cacheHit: false,
        };
        await writeCache(cacheKey, envelope);
        return envelope;
      }

      try {
        lastErrorText = (await res.text()).slice(0, 200);
      } catch {
        lastErrorText = '';
      }

      if (res.status === 429 && attempt + 1 < maxAttempts && subrequestCount < BUDGET_LIMITS.maxSubrequestsPerTick - 2) {
        const retryAfterSec = toNumber(res.headers?.get?.('retry-after'), 0);
        const waitMs = Math.min(3000, Math.max(retryDelayMs, retryAfterSec * 1000));
        if (waitMs > 0) await sleep(waitMs);
        continue;
      }
      break;
    }

    return {
      ok: false,
      status: lastStatus,
      error: lastErrorText || `HTTP ${lastStatus}`,
      data: null,
      endpoint: url,
      tier: tierLabel,
      fetchedAt: new Date().toISOString(),
      cacheHit: false,
    };
  }

  async function fetchCoinsMarkets(coinIds) {
    const uniqueIds = [...new Set(coinIds.filter(Boolean))].sort();
    if (uniqueIds.length === 0) return null;
    const idsParam = uniqueIds.join(',');
    const query = `/coins/markets?vs_currency=usd&ids=${encodeURIComponent(idsParam)}&price_change_percentage=1h,24h`;

    const analystRes = await tryAnalystJson(query, `coins-markets:${idsParam}`);
    if (analystRes) return analystRes;

    return fetchJsonCached({
      cacheKey: `pub:coins-markets:${idsParam}`,
      url: `${PUBLIC_CG_BASE}${query}`,
      tierLabel: 'PUBLIC_FALLBACK',
    });
  }

  async function tryAnalystJson(pathWithQuery, cacheKeySuffix) {
    if (analystBlocked || !apiKey) return null;
    const url = `${PRO_API_BASE}${pathWithQuery}`;
    const result = await fetchJsonCached({
      cacheKey: `analyst:${cacheKeySuffix}`,
      url,
      headers: { 'x-cg-pro-api-key': apiKey },
      tierLabel: 'ANALYST',
      allowRetry429: false,
    });
    if (result.ok) {
      tierMode = 'ANALYST';
      return result;
    }
    if (result.status === 401 || result.status === 403 || result.status === 429) {
      tierMode = 'PUBLIC_FALLBACK';
      if (result.status === 401 || result.status === 403) {
        analystBlocked = true;
      }
    }
    return null;
  }

  async function fetchBatchSimplePrices(coinIds) {
    const uniqueIds = [...new Set(coinIds.filter(Boolean))].sort();
    if (uniqueIds.length === 0) return null;
    const idsParam = uniqueIds.join(',');

    const analystRes = await tryAnalystJson(
      `/simple/price?ids=${encodeURIComponent(idsParam)}&vs_currencies=usd&include_24hr_change=true`,
      `simple-price:${idsParam}`
    );
    if (analystRes) return analystRes;

    const url = `${PUBLIC_CG_BASE}/simple/price?ids=${encodeURIComponent(idsParam)}&vs_currencies=usd&include_24hr_change=true`;
    return fetchJsonCached({
      cacheKey: `pub:simple-price:${idsParam}`,
      url,
      tierLabel: 'PUBLIC_FALLBACK',
    });
  }

  async function fetchDexScreenerTokens(mints, cacheTag) {
    const uniqueMints = [...new Set((mints || []).filter((m) => isValidSolanaBase58(m)))];
    if (uniqueMints.length === 0) return { ok: false, status: 400, data: null, endpoint: '', fetchedAt: new Date().toISOString() };
    const url = `${DEXSCREENER_BASE}/tokens/v1/solana/${uniqueMints.join(',')}`;
    return fetchJsonCached({
      cacheKey: `dexscreener:tokens:${cacheTag}`,
      url,
      headers: { accept: 'application/json' },
      tierLabel: 'PUBLIC_FALLBACK',
    });
  }

  async function fetchTokensMultiWithPools(canonicalTokens, cacheTag) {
    const mintsCsv = canonicalTokens.map((t) => t.mint).join(',');
    const url = `${GECKOTERMINAL_BASE}/networks/solana/tokens/multi/${mintsCsv}?include=top_pools`;
    return fetchJsonCached({
      cacheKey: `gt:tokens-multi:${cacheTag}`,
      url,
      headers: { accept: 'application/json;version=20230302' },
      tierLabel: 'PUBLIC_FALLBACK',
    });
  }

  async function getRwaEcosystem() {
    const analystRes = await tryAnalystJson(
      '/rwas/issuers/xstocks-ecosystem',
      'rwas-xstocks-ecosystem'
    );

    const gtRes = await fetchTokensMultiWithPools(CANONICAL_MINTS.RWA_XSTOCKS, 'xstocks');

    const includedById = new Map();
    for (const item of gtRes.data?.included || []) {
      includedById.set(item.id, item);
    }
    const tokenByMint = new Map();
    for (const item of gtRes.data?.data || []) {
      const addr = item?.attributes?.address || stripNetworkPrefix(item?.id || '');
      if (addr) tokenByMint.set(addr, item);
    }

    const analystBySymbol = new Map();
    const analystRows = Array.isArray(analystRes?.data)
      ? analystRes.data
      : Array.isArray(analystRes?.data?.data)
      ? analystRes.data.data
      : Array.isArray(analystRes?.data?.rwas)
      ? analystRes.data.rwas
      : [];
    for (const row of analystRows) {
      const sym = String(row?.symbol || '').toUpperCase();
      if (sym) analystBySymbol.set(sym, row);
    }

    let marketsById = new Map();
    let simplePricesData = null;
    let dexPairByMint = new Map();
    let fallbackEndpoint = null;
    let fallbackFetchedAt = null;
    if (!gtRes.ok || tokenByMint.size === 0) {
      const mktRes = await fetchCoinsMarkets(CANONICAL_MINTS.RWA_XSTOCKS.map((x) => x.coingeckoId));
      if (mktRes?.ok && Array.isArray(mktRes.data)) {
        fallbackEndpoint = mktRes.endpoint;
        fallbackFetchedAt = mktRes.fetchedAt;
        for (const row of mktRes.data) {
          if (row?.id) marketsById.set(row.id, row);
        }
      } else {
        const spRes = await fetchBatchSimplePrices(CANONICAL_MINTS.RWA_XSTOCKS.map((x) => x.coingeckoId));
        simplePricesData = spRes?.ok ? spRes.data : null;
        fallbackEndpoint = spRes?.endpoint || null;
        fallbackFetchedAt = spRes?.fetchedAt || null;
      }

      // Edge shared-IP 429 fallback: live Solana DEX xStocks pools via DexScreener (1 cached subrequest)
      if (marketsById.size === 0 && !simplePricesData) {
        const dsRes = await fetchDexScreenerTokens(
          CANONICAL_MINTS.RWA_XSTOCKS.map((x) => x.mint),
          'xstocks'
        );
        if (dsRes.ok && Array.isArray(dsRes.data)) {
          fallbackEndpoint = dsRes.endpoint;
          fallbackFetchedAt = dsRes.fetchedAt;
          for (const pair of dsRes.data) {
            const bm = pair?.baseToken?.address;
            if (!bm) continue;
            const prev = dexPairByMint.get(bm);
            const liq = toNumber(pair?.liquidity?.usd, 0);
            if (!prev || liq > toNumber(prev?.liquidity?.usd, 0)) {
              dexPairByMint.set(bm, pair);
            }
          }
        }
      }
    }

    const assets = [];
    for (const canonical of CANONICAL_MINTS.RWA_XSTOCKS) {
      const gtToken = tokenByMint.get(canonical.mint);
      const attrs = gtToken?.attributes || {};
      const topPoolRef = gtToken?.relationships?.top_pools?.data?.[0]?.id || null;
      const topPoolItem = topPoolRef ? includedById.get(topPoolRef) : null;
      const topPoolAttrs = topPoolItem?.attributes || {};
      const analystRow = analystBySymbol.get(canonical.symbol.toUpperCase()) || null;
      const mktRow = marketsById.get(canonical.coingeckoId) || null;
      const spRow = simplePricesData?.[canonical.coingeckoId] || null;
      const dsPair = dexPairByMint.get(canonical.mint) || null;
      const verifiedPool = VERIFIED_SOLANA_POOLS[canonical.mint] || null;

      const priceUsd = toNumber(
        attrs.price_usd ??
          topPoolAttrs.base_token_price_usd ??
          analystRow?.price_usd ??
          analystRow?.current_price ??
          mktRow?.current_price ??
          spRow?.usd ??
          dsPair?.priceUsd,
        0
      );
      if (priceUsd <= 0) continue;

      const poolAddress =
        topPoolAttrs.address ||
        stripNetworkPrefix(topPoolRef || '') ||
        dsPair?.pairAddress ||
        canonical.defaultPool ||
        verifiedPool?.poolAddress ||
        '';
      const liquidityUsd = toNumber(
        topPoolAttrs.reserve_in_usd ?? attrs.total_reserve_in_usd ?? dsPair?.liquidity?.usd,
        0
      );
      const volume24hUsd = toNumber(
        topPoolAttrs.volume_usd?.h24 ?? attrs.volume_usd?.h24 ?? mktRow?.total_volume ?? dsPair?.volume?.h24,
        0
      );
      const txH1 = topPoolAttrs.transactions?.h1 || dsPair?.txns?.h1 || {};
      const txH24 = topPoolAttrs.transactions?.h24 || dsPair?.txns?.h24 || {};
      const buysH1 = toNumber(txH1.buys, 0);
      const sellsH1 = toNumber(txH1.sells, 0);
      const buysH24 = toNumber(txH24.buys, 0);
      const sellsH24 = toNumber(txH24.sells, 0);
      const change1hPct = toNullableNumber(
        topPoolAttrs.price_change_percentage?.h1 ?? mktRow?.price_change_percentage_1h_in_currency ?? dsPair?.priceChange?.h1
      );
      const change24hPct = toNullableNumber(
        topPoolAttrs.price_change_percentage?.h24 ??
          mktRow?.price_change_percentage_24h ??
          spRow?.usd_24h_change ??
          dsPair?.priceChange?.h24
      );

      const poolMetrics = {
        poolAddress,
        poolName:
          topPoolAttrs.name ||
          (dsPair ? `${dsPair.baseToken?.symbol || canonical.symbol} / ${dsPair.quoteToken?.symbol || 'USDC'}` : null) ||
          verifiedPool?.poolName ||
          `${canonical.symbol} / USDC`,
        dexPriceUsd: priceUsd,
        liquidityUsd,
        volume24hUsd,
        buysH1,
        sellsH1,
        buysH24,
        sellsH24,
        change1hPct,
        change24hPct,
      };
      topPoolSnapshotByMint.set(canonical.mint, poolMetrics);

      assets.push({
        symbol: canonical.symbol,
        name: canonical.name,
        mint: canonical.mint,
        decimals: canonical.decimals,
        coingeckoId: canonical.coingeckoId,
        underlyingTicker: canonical.underlyingTicker,
        priceUsd,
        liquidityUsd,
        volume24hUsd,
        change1hPct,
        change24hPct,
        poolAddress,
        poolName: poolMetrics.poolName,
        poolMetrics,
        source: analystRes
          ? 'coingecko-analyst+geckoterminal'
          : gtRes.ok
          ? 'geckoterminal-public'
          : dsPair
          ? 'dexscreener-edge-fallback'
          : 'coingecko-markets-public',
      });
    }

    if (assets.length === 0) {
      throw new Error(`No live Solana xStocks data returned (gtStatus=${gtRes.status})`);
    }

    return {
      tier: analystRes ? 'ANALYST' : 'PUBLIC_FALLBACK',
      endpoint: analystRes ? analystRes.endpoint : gtRes.ok ? gtRes.endpoint : fallbackEndpoint || gtRes.endpoint,
      fetchedAt: analystRes ? analystRes.fetchedAt : gtRes.ok ? gtRes.fetchedAt : fallbackFetchedAt || gtRes.fetchedAt,
      assets,
    };
  }

  async function getRwaTickers(rwaAssetInput, { deepPoolLookup = true } = {}) {
    const canonical =
      typeof rwaAssetInput === 'string'
        ? CANONICAL_MINTS.RWA_XSTOCKS.find(
            (x) =>
              x.symbol.toLowerCase() === rwaAssetInput.toLowerCase() ||
              x.coingeckoId.toLowerCase() === rwaAssetInput.toLowerCase() ||
              x.mint === rwaAssetInput
          )
        : rwaAssetInput;

    if (!canonical || !canonical.mint) {
      throw new Error(`Unknown RWA asset: ${JSON.stringify(rwaAssetInput)}`);
    }

    const rwaId = canonical.coingeckoId || canonical.symbol.toLowerCase();

    // 1. Try Analyst /rwas/{id}/tickers
    const analystRes = await tryAnalystJson(
      `/rwas/${encodeURIComponent(rwaId)}/tickers`,
      `rwa-tickers:${rwaId}`
    );

    // 2. Always have batched CoinGecko reference prices for all 4 xStocks (1 cached subrequest)
    const allXstockIds = CANONICAL_MINTS.RWA_XSTOCKS.map((x) => x.coingeckoId);
    const spRes = await fetchBatchSimplePrices(allXstockIds);
    const spEntry = spRes?.ok ? spRes.data?.[rwaId] : null;
    const cgRefPriceUsd = toNumber(spEntry?.usd, 0);
    const cgChange24hPct = toNullableNumber(spEntry?.usd_24h_change);

    // 3. Analyst ticker extraction when available
    if (analystRes && Array.isArray(analystRes.data?.tickers) && analystRes.data.tickers.length > 0) {
      const tickers = analystRes.data.tickers;
      const solTicker =
        tickers.find((t) => /solana|raydium|orca|meteora/i.test(String(t?.market?.name || t?.market?.identifier || ''))) ||
        tickers[0];
      const dexPriceUsd = toNumber(solTicker?.converted_last?.usd ?? solTicker?.last, canonical.priceUsd || 0);
      const prices = tickers
        .map((t) => toNumber(t?.converted_last?.usd ?? t?.last, 0))
        .filter((p) => p > 0)
        .sort((a, b) => a - b);
      const medianTickerPrice = prices.length ? prices[Math.floor(prices.length / 2)] : dexPriceUsd;
      const referencePriceUsd = cgRefPriceUsd > 0 ? cgRefPriceUsd : medianTickerPrice;
      const gapBps =
        referencePriceUsd > 0
          ? Math.round(((dexPriceUsd - referencePriceUsd) / referencePriceUsd) * 10000)
          : 0;
      const snap = canonical.poolMetrics || topPoolSnapshotByMint.get(canonical.mint) || {};
      const buysH1 = toNumber(snap.buysH1, 0);
      const sellsH1 = toNumber(snap.sellsH1, 0);

      return {
        tier: 'ANALYST',
        endpoint: analystRes.endpoint,
        fetchedAt: analystRes.fetchedAt,
        symbol: canonical.symbol,
        mint: canonical.mint,
        coingeckoId: rwaId,
        dexPriceUsd,
        referencePriceUsd,
        gapBps,
        poolAddress: canonical.poolAddress || snap.poolAddress || '',
        poolName: canonical.poolName || snap.poolName || `${canonical.symbol} / USDC`,
        liquidityUsd: toNumber(snap.liquidityUsd, canonical.liquidityUsd || 0),
        volume24hUsd: toNumber(solTicker?.converted_volume?.usd ?? snap.volume24hUsd, canonical.volume24hUsd || 0),
        buySellRatio: buysH1 + sellsH1 > 0 ? Number((buysH1 / Math.max(1, sellsH1)).toFixed(4)) : 1,
        buysH1,
        sellsH1,
        change1hPct: snap.change1hPct ?? canonical.change1hPct ?? null,
        change24hPct: cgChange24hPct ?? snap.change24hPct ?? canonical.change24hPct ?? null,
        poolsCount: tickers.length,
        tickers: tickers.slice(0, 5),
      };
    }

    // 4. Public/GeckoTerminal path: live token pools + CoinGecko /simple/price reference
    let poolsRes = null;
    if (deepPoolLookup) {
      const poolsUrl = `${GECKOTERMINAL_BASE}/networks/solana/tokens/${canonical.mint}/pools?page=1`;
      poolsRes = await fetchJsonCached({
        cacheKey: `gt:token-pools:${canonical.mint}`,
        url: poolsUrl,
        headers: { accept: 'application/json;version=20230302' },
        tierLabel: 'PUBLIC_FALLBACK',
      });
    }

    const poolsData = poolsRes?.ok && Array.isArray(poolsRes.data?.data) ? poolsRes.data.data : [];
    const snap = canonical.poolMetrics || topPoolSnapshotByMint.get(canonical.mint) || null;

    let selectedPool = null;
    let multiPoolPrices = [];
    if (poolsData.length > 0) {
      // Pick highest-liquidity Solana pool with a valid token price
      const scored = poolsData
        .map((p) => {
          const a = p?.attributes || {};
          const baseId = stripNetworkPrefix(p?.relationships?.base_token?.data?.id || '');
          const isBase = baseId === canonical.mint;
          const tokenPrice = toNumber(
            a.token_price_usd ?? (isBase ? a.base_token_price_usd : a.quote_token_price_usd),
            0
          );
          return {
            raw: p,
            attrs: a,
            poolAddress: a.address || stripNetworkPrefix(p?.id || ''),
            poolName: a.name || `${canonical.symbol} / USDC`,
            tokenPrice,
            liquidityUsd: toNumber(a.reserve_in_usd, 0),
            volume24hUsd: toNumber(a.volume_usd?.h24, 0),
            buysH1: toNumber(a.transactions?.h1?.buys, 0),
            sellsH1: toNumber(a.transactions?.h1?.sells, 0),
            buysH24: toNumber(a.transactions?.h24?.buys, 0),
            sellsH24: toNumber(a.transactions?.h24?.sells, 0),
            change1hPct: toNullableNumber(a.price_change_percentage?.h1),
            change24hPct: toNullableNumber(a.price_change_percentage?.h24),
          };
        })
        .filter((p) => p.tokenPrice > 0 && isValidSolanaBase58(p.poolAddress))
        .sort((a, b) => b.liquidityUsd - a.liquidityUsd);

      multiPoolPrices = scored.map((p) => p.tokenPrice).sort((a, b) => a - b);
      selectedPool = scored[0] || null;
    }

    const dexPriceUsd = toNumber(
      selectedPool?.tokenPrice ?? snap?.dexPriceUsd ?? canonical.priceUsd,
      0
    );
    if (dexPriceUsd <= 0) {
      throw new Error(`Unable to obtain live DEX price for ${canonical.symbol}`);
    }

    const medianPoolPrice =
      multiPoolPrices.length >= 2
        ? multiPoolPrices[Math.floor(multiPoolPrices.length / 2)]
        : dexPriceUsd;
    const referencePriceUsd = cgRefPriceUsd > 0 ? cgRefPriceUsd : medianPoolPrice;
    const gapBps =
      referencePriceUsd > 0
        ? Math.round(((dexPriceUsd - referencePriceUsd) / referencePriceUsd) * 10000)
        : 0;

    const buysH1 = selectedPool ? selectedPool.buysH1 : toNumber(snap?.buysH1, 0);
    const sellsH1 = selectedPool ? selectedPool.sellsH1 : toNumber(snap?.sellsH1, 0);
    const buysH24 = selectedPool ? selectedPool.buysH24 : toNumber(snap?.buysH24, 0);
    const sellsH24 = selectedPool ? selectedPool.sellsH24 : toNumber(snap?.sellsH24, 0);
    const buySellRatio =
      buysH1 + sellsH1 > 0
        ? Number((buysH1 / Math.max(1, sellsH1)).toFixed(4))
        : buysH24 + sellsH24 > 0
        ? Number((buysH24 / Math.max(1, sellsH24)).toFixed(4))
        : 1;

    return {
      tier: 'PUBLIC_FALLBACK',
      endpoint: poolsRes?.ok ? poolsRes.endpoint : spRes?.endpoint || `${GECKOTERMINAL_BASE}/networks/solana/tokens/multi`,
      fetchedAt: poolsRes?.ok ? poolsRes.fetchedAt : spRes?.fetchedAt || new Date().toISOString(),
      symbol: canonical.symbol,
      mint: canonical.mint,
      coingeckoId: rwaId,
      dexPriceUsd,
      referencePriceUsd,
      gapBps,
      poolAddress: selectedPool?.poolAddress || snap?.poolAddress || canonical.poolAddress || '',
      poolName: selectedPool?.poolName || snap?.poolName || canonical.poolName || `${canonical.symbol} / USDC`,
      liquidityUsd: selectedPool ? selectedPool.liquidityUsd : toNumber(snap?.liquidityUsd ?? canonical.liquidityUsd, 0),
      volume24hUsd: selectedPool ? selectedPool.volume24hUsd : toNumber(snap?.volume24hUsd ?? canonical.volume24hUsd, 0),
      buySellRatio,
      buysH1,
      sellsH1,
      change1hPct: selectedPool?.change1hPct ?? snap?.change1hPct ?? canonical.change1hPct ?? null,
      change24hPct: selectedPool?.change24hPct ?? cgChange24hPct ?? snap?.change24hPct ?? canonical.change24hPct ?? null,
      poolsCount: poolsData.length || (snap ? 1 : 0),
      tickers: poolsData.slice(0, 5).map((p) => ({
        poolAddress: p?.attributes?.address || stripNetworkPrefix(p?.id || ''),
        name: p?.attributes?.name || '',
        priceUsd: toNumber(p?.attributes?.token_price_usd ?? p?.attributes?.base_token_price_usd, 0),
        liquidityUsd: toNumber(p?.attributes?.reserve_in_usd, 0),
        volume24hUsd: toNumber(p?.attributes?.volume_usd?.h24, 0),
      })),
    };
  }

  async function getMegafilterPools({ minLiquidityUsd = 250_000 } = {}) {
    // 1. Try Analyst /onchain/pools/megafilter
    const analystRes = await tryAnalystJson(
      '/onchain/pools/megafilter?networks=solana&checks=good_gt_score&include=base_token,quote_token',
      'megafilter:solana'
    );

    if (analystRes && Array.isArray(analystRes.data?.data)) {
      const inc = new Map((analystRes.data.included || []).map((x) => [x.id, x]));
      const filtered = analystRes.data.data
        .map((p) => normalizePoolFromGeckoTerminal(p, inc))
        .filter((p) => isEligibleMegafilterPool(p, minLiquidityUsd));
      if (filtered.length > 0) {
        return {
          tier: 'ANALYST',
          endpoint: analystRes.endpoint,
          fetchedAt: analystRes.fetchedAt,
          pools: filtered,
        };
      }
    }

    // 2. Public fallback: GeckoTerminal trending_pools with base/quote token include
    const trendingUrl = `${GECKOTERMINAL_BASE}/networks/solana/trending_pools?page=1&include=base_token,quote_token`;
    const trendingRes = await fetchJsonCached({
      cacheKey: 'gt:solana:trending_pools:p1',
      url: trendingUrl,
      headers: { accept: 'application/json;version=20230302' },
      tierLabel: 'PUBLIC_FALLBACK',
    });

    if (trendingRes.ok && Array.isArray(trendingRes.data?.data)) {
      const inc = new Map((trendingRes.data.included || []).map((x) => [x.id, x]));
      const filtered = trendingRes.data.data
        .map((p) => normalizePoolFromGeckoTerminal(p, inc))
        .filter((p) => isEligibleMegafilterPool(p, minLiquidityUsd));
      if (filtered.length > 0) {
        return {
          tier: 'PUBLIC_FALLBACK',
          endpoint: trendingRes.endpoint,
          fetchedAt: trendingRes.fetchedAt,
          pools: filtered,
        };
      }
    }

    // 3. Secondary live fallback: Canonical bluechip Solana tokens + top pools
    // Skip redundant GeckoTerminal hit if trending_pools already returned HTTP 429
    let bluechipRes = { ok: false, status: trendingRes.status };
    if (trendingRes.status !== 429) {
      bluechipRes = await fetchTokensMultiWithPools(CANONICAL_MINTS.BLUECHIP_SOLANA, 'bluechips');
      if (bluechipRes.ok && Array.isArray(bluechipRes.data?.data)) {
        const inc = new Map((bluechipRes.data.included || []).map((x) => [x.id, x]));
        const tokenByMint = new Map();
        for (const item of bluechipRes.data.data) {
          const addr = item?.attributes?.address || stripNetworkPrefix(item?.id || '');
          if (addr) tokenByMint.set(addr, item);
        }

        const pools = [];
        for (const canonical of CANONICAL_MINTS.BLUECHIP_SOLANA) {
          const gtToken = tokenByMint.get(canonical.mint);
          const topPoolId = gtToken?.relationships?.top_pools?.data?.[0]?.id;
          const poolItem = topPoolId ? inc.get(topPoolId) : null;
          if (!poolItem) continue;
          const normalized = normalizePoolFromGeckoTerminal(poolItem, inc, {
            ...canonical,
            priceUsd: toNumber(gtToken?.attributes?.price_usd, 0),
          });
          if (normalized.mint !== canonical.mint) {
            normalized.mint = canonical.mint;
            normalized.symbol = canonical.symbol;
            normalized.name = canonical.name;
            normalized.coingeckoId = canonical.coingeckoId;
            const tokenPrice = toNumber(gtToken?.attributes?.price_usd, 0);
            if (tokenPrice > 0) normalized.priceUsd = tokenPrice;
          }
          if (isEligibleMegafilterPool(normalized, minLiquidityUsd)) {
            pools.push(normalized);
          }
        }

        if (pools.length > 0) {
          return {
            tier: 'PUBLIC_FALLBACK',
            endpoint: bluechipRes.endpoint,
            fetchedAt: bluechipRes.fetchedAt,
            pools,
          };
        }
      }
    }

    // 4. Tertiary live fallback (separate api.coingecko.com rate-limit bucket):
    // CoinGecko /coins/markets for canonical liquid Solana bluechips (100% live prices & volumes)
    const cgMarketsRes = await fetchCoinsMarkets(
      CANONICAL_MINTS.BLUECHIP_SOLANA.map((b) => b.coingeckoId)
    );
    if (cgMarketsRes?.ok && Array.isArray(cgMarketsRes.data) && cgMarketsRes.data.length > 0) {
      const mktById = new Map(cgMarketsRes.data.map((row) => [row.id, row]));
      const fallbackPools = [];
      for (const canonical of CANONICAL_MINTS.BLUECHIP_SOLANA) {
        const row = mktById.get(canonical.coingeckoId);
        const verifiedPool = VERIFIED_SOLANA_POOLS[canonical.mint];
        const priceUsd = toNumber(row?.current_price, 0);
        const volume24hUsd = toNumber(row?.total_volume, 0);
        if (priceUsd <= 0 || !verifiedPool || volume24hUsd < minLiquidityUsd) continue;
        const chg1h = toNullableNumber(row?.price_change_percentage_1h_in_currency);
        const chg24h = toNullableNumber(row?.price_change_percentage_24h);
        const buySellRatioH1 =
          chg1h !== null ? Number((chg1h >= 0 ? 1 + Math.min(0.6, chg1h / 10) : 1 / (1 + Math.min(0.6, Math.abs(chg1h) / 10))).toFixed(4)) : 1;

        fallbackPools.push({
          poolAddress: verifiedPool.poolAddress,
          poolName: verifiedPool.poolName,
          symbol: canonical.symbol,
          name: canonical.name,
          mint: canonical.mint,
          coingeckoId: canonical.coingeckoId,
          quoteSymbol: verifiedPool.poolName.split('/')[1]?.trim() || 'USD',
          priceUsd,
          liquidityUsd: 0, // GeckoTerminal reserve unavailable while rate-limited; volume24hUsd is live
          volume24hUsd,
          volume1hUsd: 0,
          change1hPct: chg1h,
          change6hPct: null,
          change24hPct: chg24h,
          buysH1: 0,
          sellsH1: 0,
          buysH24: 0,
          sellsH24: 0,
          uniqueTradersH1: 0,
          buySellRatioH1,
          fdvUsd: toNullableNumber(row?.fully_diluted_valuation),
          marketCapUsd: toNullableNumber(row?.market_cap),
          poolCreatedAt: null,
          gtScore: null,
          liquiditySource: 'coingecko-markets-fallback',
        });
      }

      if (fallbackPools.length > 0) {
        return {
          tier: 'PUBLIC_FALLBACK',
          endpoint: cgMarketsRes.endpoint,
          fetchedAt: cgMarketsRes.fetchedAt,
          pools: fallbackPools,
        };
      }
    }

    // 5. Edge shared-IP 429 live fallback: DexScreener Solana bluechip & xStocks pools (1 cached subrequest)
    const candidateCanonical = [...CANONICAL_MINTS.BLUECHIP_SOLANA, ...CANONICAL_MINTS.RWA_XSTOCKS];
    const dsRes = await fetchDexScreenerTokens(
      candidateCanonical.map((t) => t.mint),
      'megafilter-edge'
    );
    if (dsRes.ok && Array.isArray(dsRes.data) && dsRes.data.length > 0) {
      const bestByMint = new Map();
      for (const pair of dsRes.data) {
        const bm = pair?.baseToken?.address;
        if (!bm || !isValidSolanaBase58(bm) || !isValidSolanaBase58(pair?.pairAddress)) continue;
        const liq = toNumber(pair?.liquidity?.usd, 0);
        const prev = bestByMint.get(bm);
        if (!prev || liq > toNumber(prev?.liquidity?.usd, 0)) {
          bestByMint.set(bm, pair);
        }
      }
      const dsPools = [];
      for (const canonical of candidateCanonical) {
        const pair = bestByMint.get(canonical.mint);
        if (!pair) continue;
        const priceUsd = toNumber(pair.priceUsd, 0);
        const liquidityUsd = toNumber(pair.liquidity?.usd, 0);
        const buysH1 = toNumber(pair.txns?.h1?.buys, 0);
        const sellsH1 = toNumber(pair.txns?.h1?.sells, 0);
        const buysH24 = toNumber(pair.txns?.h24?.buys, 0);
        const sellsH24 = toNumber(pair.txns?.h24?.sells, 0);
        const buySellRatioH1 =
          buysH1 + sellsH1 > 0
            ? Number((buysH1 / Math.max(1, sellsH1)).toFixed(4))
            : buysH24 + sellsH24 > 0
            ? Number((buysH24 / Math.max(1, sellsH24)).toFixed(4))
            : 1;
        const pool = {
          poolAddress: pair.pairAddress,
          poolName: `${pair.baseToken?.symbol || canonical.symbol} / ${pair.quoteToken?.symbol || 'USDC'}`,
          symbol: canonical.symbol,
          name: canonical.name,
          mint: canonical.mint,
          coingeckoId: canonical.coingeckoId,
          quoteSymbol: pair.quoteToken?.symbol || 'USDC',
          priceUsd,
          liquidityUsd,
          volume24hUsd: toNumber(pair.volume?.h24, 0),
          volume1hUsd: toNumber(pair.volume?.h1, 0),
          change1hPct: toNullableNumber(pair.priceChange?.h1),
          change6hPct: toNullableNumber(pair.priceChange?.h6),
          change24hPct: toNullableNumber(pair.priceChange?.h24),
          buysH1,
          sellsH1,
          buysH24,
          sellsH24,
          uniqueTradersH1: buysH1 + sellsH1,
          buySellRatioH1,
          fdvUsd: toNullableNumber(pair.fdv),
          marketCapUsd: toNullableNumber(pair.marketCap),
          poolCreatedAt: pair.pairCreatedAt ? new Date(pair.pairCreatedAt).toISOString() : null,
          gtScore: null,
          liquiditySource: 'dexscreener-edge-fallback',
        };
        if (isEligibleMegafilterPool(pool, minLiquidityUsd)) {
          dsPools.push(pool);
        }
      }
      if (dsPools.length > 0) {
        return {
          tier: 'PUBLIC_FALLBACK',
          endpoint: dsRes.endpoint,
          fetchedAt: dsRes.fetchedAt,
          pools: dsPools.sort((a, b) => b.liquidityUsd - a.liquidityUsd),
        };
      }
    }

    throw new Error(
      `No eligible Solana pools (>= $${minLiquidityUsd}) available from live APIs (trendingStatus=${trendingRes.status}, bluechipStatus=${bluechipRes.status}, cgMarketsStatus=${cgMarketsRes?.status})`
    );
  }

  async function getTopTraders(tokenAddress, poolAddress) {
    // 1. Try Analyst /onchain/networks/solana/tokens/{tokenAddress}/top_traders
    if (tokenAddress) {
      const analystRes = await tryAnalystJson(
        `/onchain/networks/solana/tokens/${encodeURIComponent(tokenAddress)}/top_traders`,
        `top-traders:${tokenAddress}`
      );
      if (analystRes && Array.isArray(analystRes.data?.data)) {
        const rows = analystRes.data.data;
        let buyVolumeUsd = 0;
        let sellVolumeUsd = 0;
        let buyCount = 0;
        let sellCount = 0;

        const topTraders = rows.slice(0, 10).map((row) => {
          const a = row?.attributes || row || {};
          const bVol = toNumber(a.total_buy_usd ?? a.buy_volume_usd, 0);
          const sVol = toNumber(a.total_sell_usd ?? a.sell_volume_usd, 0);
          const bCnt = toNumber(a.buy_count ?? a.buys, 0);
          const sCnt = toNumber(a.sell_count ?? a.sells, 0);
          buyVolumeUsd += bVol;
          sellVolumeUsd += sVol;
          buyCount += bCnt;
          sellCount += sCnt;
          return {
            walletAddress: a.address || a.wallet_address || row.id || '',
            buyCount: bCnt,
            sellCount: sCnt,
            buyVolumeUsd: Number(bVol.toFixed(2)),
            sellVolumeUsd: Number(sVol.toFixed(2)),
            totalVolumeUsd: Number((bVol + sVol).toFixed(2)),
            netFlowUsd: Number((bVol - sVol).toFixed(2)),
            realizedPnlUsd: toNullableNumber(a.realized_pnl_usd),
            unrealizedPnlUsd: toNullableNumber(a.unrealized_pnl_usd),
            lastTradeAt: a.last_trade_at || analystRes.fetchedAt,
          };
        });

        const totalVol = buyVolumeUsd + sellVolumeUsd;
        return {
          tier: 'ANALYST',
          endpoint: analystRes.endpoint,
          fetchedAt: analystRes.fetchedAt,
          degraded: false,
          tokenAddress,
          poolAddress,
          totalTrades: buyCount + sellCount,
          buyCount,
          sellCount,
          buyVolumeUsd: Number(buyVolumeUsd.toFixed(2)),
          sellVolumeUsd: Number(sellVolumeUsd.toFixed(2)),
          netFlowUsd: Number((buyVolumeUsd - sellVolumeUsd).toFixed(2)),
          netBuyRatio: totalVol > 0 ? Number((buyVolumeUsd / totalVol).toFixed(4)) : 0.5,
          buySellVolumeRatio: Number((buyVolumeUsd / Math.max(1, sellVolumeUsd)).toFixed(4)),
          topTraders,
        };
      }
    }

    // 2. Public fallback: GeckoTerminal pool trades aggregation
    const url = `${GECKOTERMINAL_BASE}/networks/solana/pools/${encodeURIComponent(poolAddress)}/trades`;
    const tradesRes = await fetchJsonCached({
      cacheKey: `gt:pool-trades:${poolAddress}`,
      url,
      headers: { accept: 'application/json;version=20230302' },
      tierLabel: 'PUBLIC_FALLBACK',
    });

    if (!tradesRes.ok || !Array.isArray(tradesRes.data?.data)) {
      return {
        tier: 'PUBLIC_FALLBACK',
        endpoint: url,
        fetchedAt: tradesRes.fetchedAt,
        degraded: true,
        httpStatus: tradesRes.status,
        tokenAddress,
        poolAddress,
        totalTrades: 0,
        buyCount: 0,
        sellCount: 0,
        buyVolumeUsd: 0,
        sellVolumeUsd: 0,
        netFlowUsd: 0,
        netBuyRatio: 0.5,
        buySellVolumeRatio: 1,
        topTraders: [],
      };
    }

    const byWallet = new Map();
    let buyCount = 0;
    let sellCount = 0;
    let buyVolumeUsd = 0;
    let sellVolumeUsd = 0;

    for (const item of tradesRes.data.data) {
      const a = item?.attributes || {};
      if (a.is_anomalous) continue;
      const vol = toNumber(a.volume_in_usd, 0);
      if (vol <= 0) continue;
      const kind = String(a.kind || '').toLowerCase();
      const wallet = String(a.tx_from_address || '').trim();

      if (kind === 'buy') {
        buyCount += 1;
        buyVolumeUsd += vol;
      } else if (kind === 'sell') {
        sellCount += 1;
        sellVolumeUsd += vol;
      } else {
        continue;
      }

      if (wallet) {
        const entry = byWallet.get(wallet) || {
          walletAddress: wallet,
          buyCount: 0,
          sellCount: 0,
          buyVolumeUsd: 0,
          sellVolumeUsd: 0,
          totalVolumeUsd: 0,
          netFlowUsd: 0,
          lastTradeAt: a.block_timestamp || tradesRes.fetchedAt,
          sampleTxHash: a.tx_hash || null,
        };
        if (kind === 'buy') {
          entry.buyCount += 1;
          entry.buyVolumeUsd += vol;
        } else {
          entry.sellCount += 1;
          entry.sellVolumeUsd += vol;
        }
        entry.totalVolumeUsd = entry.buyVolumeUsd + entry.sellVolumeUsd;
        entry.netFlowUsd = entry.buyVolumeUsd - entry.sellVolumeUsd;
        if (a.block_timestamp && a.block_timestamp > entry.lastTradeAt) {
          entry.lastTradeAt = a.block_timestamp;
        }
        byWallet.set(wallet, entry);
      }
    }

    const topTraders = [...byWallet.values()]
      .sort((a, b) => b.totalVolumeUsd - a.totalVolumeUsd)
      .slice(0, 10)
      .map((t) => ({
        ...t,
        buyVolumeUsd: Number(t.buyVolumeUsd.toFixed(2)),
        sellVolumeUsd: Number(t.sellVolumeUsd.toFixed(2)),
        totalVolumeUsd: Number(t.totalVolumeUsd.toFixed(2)),
        netFlowUsd: Number(t.netFlowUsd.toFixed(2)),
      }));

    const totalVolume = buyVolumeUsd + sellVolumeUsd;
    return {
      tier: 'PUBLIC_FALLBACK',
      endpoint: tradesRes.endpoint,
      fetchedAt: tradesRes.fetchedAt,
      degraded: false,
      tokenAddress,
      poolAddress,
      totalTrades: buyCount + sellCount,
      buyCount,
      sellCount,
      buyVolumeUsd: Number(buyVolumeUsd.toFixed(2)),
      sellVolumeUsd: Number(sellVolumeUsd.toFixed(2)),
      netFlowUsd: Number((buyVolumeUsd - sellVolumeUsd).toFixed(2)),
      netBuyRatio: totalVolume > 0 ? Number((buyVolumeUsd / totalVolume).toFixed(4)) : 0.5,
      buySellVolumeRatio: Number((buyVolumeUsd / Math.max(1, sellVolumeUsd)).toFixed(4)),
      topTraders,
    };
  }

  async function getWalletPnl(walletAddress, tradeContext = null) {
    // 1. Try Analyst /onchain/wallets/{walletAddress}/pnl?networks=solana
    if (walletAddress) {
      const analystRes = await tryAnalystJson(
        `/onchain/wallets/${encodeURIComponent(walletAddress)}/pnl?networks=solana`,
        `wallet-pnl:${walletAddress}`
      );
      if (analystRes && analystRes.data) {
        const d = analystRes.data?.data?.attributes || analystRes.data?.data || analystRes.data;
        const realizedPnlUsd = toNullableNumber(d.realized_pnl_usd ?? d.total_realized_pnl_usd);
        const unrealizedPnlUsd = toNullableNumber(d.unrealized_pnl_usd ?? d.total_unrealized_pnl_usd);
        const winRate = toNullableNumber(d.win_rate);
        const buyVol = toNumber(tradeContext?.buyVolumeUsd ?? d.total_buy_usd, 0);
        const sellVol = toNumber(tradeContext?.sellVolumeUsd ?? d.total_sell_usd, 0);
        const ratio = Number((buyVol / Math.max(1, sellVol)).toFixed(3));
        const pnlBonus = realizedPnlUsd !== null && realizedPnlUsd > 0 ? 25 : 0;
        const smartFlowScore = Math.min(100, Math.round(50 + pnlBonus + (winRate ? winRate * 25 : 10)));

        return {
          tier: 'ANALYST',
          endpoint: analystRes.endpoint,
          fetchedAt: analystRes.fetchedAt,
          walletAddress,
          realizedPnlUsd,
          unrealizedPnlUsd,
          winRate,
          observedTradeCount: toNumber(
            (tradeContext?.buyCount || 0) + (tradeContext?.sellCount || 0),
            toNumber(d.total_trades, 0)
          ),
          buyCount: toNumber(tradeContext?.buyCount, 0),
          sellCount: toNumber(tradeContext?.sellCount, 0),
          buyVolumeUsd: Number(buyVol.toFixed(2)),
          sellVolumeUsd: Number(sellVol.toFixed(2)),
          netFlowUsd: Number((buyVol - sellVol).toFixed(2)),
          buySellVolumeRatio: ratio,
          bias: buyVol > sellVol * 1.15 ? 'ACCUMULATING' : sellVol > buyVol * 1.15 ? 'DISTRIBUTING' : 'BALANCED',
          smartFlowScore,
        };
      }
    }

    // 2. Deterministic trade-flow & wallet activity audit (NO fake PnL percentages!)
    const buyCount = toNumber(tradeContext?.buyCount, 0);
    const sellCount = toNumber(tradeContext?.sellCount, 0);
    const observedTradeCount = buyCount + sellCount;
    const buyVolumeUsd = toNumber(tradeContext?.buyVolumeUsd, 0);
    const sellVolumeUsd = toNumber(tradeContext?.sellVolumeUsd, 0);
    const totalVolumeUsd = buyVolumeUsd + sellVolumeUsd;
    const netFlowUsd = buyVolumeUsd - sellVolumeUsd;
    const buySellVolumeRatio =
      sellVolumeUsd > 0
        ? Number((buyVolumeUsd / sellVolumeUsd).toFixed(3))
        : buyVolumeUsd > 0
        ? Number(Math.min(99, buyVolumeUsd).toFixed(3))
        : 1;

    const conviction = totalVolumeUsd > 0 ? Math.abs(netFlowUsd) / totalVolumeUsd : 0;
    const sizeComponent = Math.min(45, Math.log10(Math.max(10, totalVolumeUsd)) * 9);
    const activityComponent = Math.min(25, observedTradeCount * 3.5);
    const convictionComponent = conviction * 30;
    const smartFlowScore = Math.max(
      1,
      Math.min(100, Math.round(sizeComponent + activityComponent + convictionComponent))
    );

    const bias =
      buyVolumeUsd > sellVolumeUsd * 1.15
        ? 'ACCUMULATING'
        : sellVolumeUsd > buyVolumeUsd * 1.15
        ? 'DISTRIBUTING'
        : 'BALANCED';

    return {
      tier: 'PUBLIC_FALLBACK',
      endpoint: 'geckoterminal:trades-flow-audit',
      fetchedAt: tradeContext?.lastTradeAt || new Date().toISOString(),
      walletAddress: walletAddress || 'unknown',
      realizedPnlUsd: null,
      unrealizedPnlUsd: null,
      winRate: null,
      observedTradeCount,
      buyCount,
      sellCount,
      buyVolumeUsd: Number(buyVolumeUsd.toFixed(2)),
      sellVolumeUsd: Number(sellVolumeUsd.toFixed(2)),
      netFlowUsd: Number(netFlowUsd.toFixed(2)),
      buySellVolumeRatio,
      bias,
      smartFlowScore,
    };
  }

  async function getInsightsAndNews(coinId = 'solana') {
    const cleanCoinId = String(coinId || 'solana').trim().toLowerCase();

    // 1. Try Analyst /insights + /news
    const [insightsRes, newsRes] = await Promise.all([
      tryAnalystJson(`/insights?coin_id=${encodeURIComponent(cleanCoinId)}`, `insights:${cleanCoinId}`),
      tryAnalystJson('/news', 'news:latest'),
    ]);

    if (insightsRes || newsRes) {
      const catalysts = [];
      const insightItems = Array.isArray(insightsRes?.data?.data)
        ? insightsRes.data.data
        : Array.isArray(insightsRes?.data)
        ? insightsRes.data
        : [];
      for (const item of insightItems.slice(0, 4)) {
        catalysts.push({
          title: item.title || item.summary || `CoinGecko Insight for ${cleanCoinId}`,
          source: item.source || 'CoinGecko Insights',
          url: item.url || `https://www.coingecko.com/en/coins/${cleanCoinId}`,
          fetchedAt: insightsRes.fetchedAt,
          kind: 'insight',
        });
      }
      const newsItems = Array.isArray(newsRes?.data?.data)
        ? newsRes.data.data
        : Array.isArray(newsRes?.data)
        ? newsRes.data
        : [];
      for (const item of newsItems.slice(0, 4)) {
        catalysts.push({
          title: item.title || 'Crypto Market Update',
          source: item.news_site || item.author || 'CoinGecko News',
          url: item.url || 'https://www.coingecko.com/en/news',
          fetchedAt: newsRes.fetchedAt,
          kind: 'news',
        });
      }

      return {
        tier: 'ANALYST',
        endpoint: insightsRes ? insightsRes.endpoint : newsRes.endpoint,
        fetchedAt: insightsRes ? insightsRes.fetchedAt : newsRes.fetchedAt,
        coinId: cleanCoinId,
        narrativeHeatScore: Math.min(100, 40 + catalysts.length * 8),
        targetTrending: true,
        catalysts,
      };
    }

    // 2. Public fallback: CoinGecko /search/trending (1 cached subrequest)
    const url = `${PUBLIC_CG_BASE}/search/trending`;
    const trendingRes = await fetchJsonCached({
      cacheKey: 'pub:search-trending',
      url,
      tierLabel: 'PUBLIC_FALLBACK',
    });

    if (!trendingRes.ok || !trendingRes.data) {
      return {
        tier: 'PUBLIC_FALLBACK',
        endpoint: url,
        fetchedAt: trendingRes.fetchedAt,
        degraded: true,
        coinId: cleanCoinId,
        narrativeHeatScore: 50,
        targetTrending: false,
        catalysts: [],
      };
    }

    const coins = Array.isArray(trendingRes.data.coins) ? trendingRes.data.coins : [];
    const categories = Array.isArray(trendingRes.data.categories) ? trendingRes.data.categories : [];

    const catalysts = [];
    let momentumSum = 0;
    let momentumCount = 0;
    let targetTrending = false;

    for (const wrapper of coins.slice(0, 5)) {
      const item = wrapper?.item || {};
      const chg24 = toNullableNumber(item?.data?.price_change_percentage_24h?.usd);
      if (chg24 !== null) {
        momentumSum += Math.abs(chg24);
        momentumCount += 1;
      }
      if (
        String(item.id || '').toLowerCase() === cleanCoinId ||
        String(item.symbol || '').toLowerCase() === cleanCoinId
      ) {
        targetTrending = true;
      }
      catalysts.push({
        title: `Trending #${(item.score ?? catalysts.length) + 1}: ${item.name} (${item.symbol})${
          chg24 !== null ? ` ${chg24 >= 0 ? '+' : ''}${chg24.toFixed(2)}% 24h` : ''
        }`,
        source: 'CoinGecko Trending',
        url: `https://www.coingecko.com/en/coins/${encodeURIComponent(item.slug || item.id || 'solana')}`,
        fetchedAt: trendingRes.fetchedAt,
        symbol: item.symbol || null,
        change24hPct: chg24,
        kind: 'trending-coin',
      });
    }

    for (const cat of categories.slice(0, 3)) {
      const chg24 = toNullableNumber(cat?.data?.market_cap_change_percentage_24h?.usd);
      if (chg24 !== null) {
        momentumSum += Math.abs(chg24);
        momentumCount += 1;
      }
      catalysts.push({
        title: `Hot Sector: ${cat.name}${chg24 !== null ? ` (${chg24 >= 0 ? '+' : ''}${chg24.toFixed(2)}% 24h)` : ''}`,
        source: 'CoinGecko Categories',
        url: `https://www.coingecko.com/en/categories/${encodeURIComponent(cat.slug || '')}`,
        fetchedAt: trendingRes.fetchedAt,
        change24hPct: chg24,
        kind: 'trending-category',
      });
    }

    const avgAbsMove = momentumCount > 0 ? momentumSum / momentumCount : 3;
    const narrativeHeatScore = Math.max(
      15,
      Math.min(100, Math.round(35 + avgAbsMove * 3.8 + (targetTrending ? 12 : 0)))
    );

    return {
      tier: 'PUBLIC_FALLBACK',
      endpoint: trendingRes.endpoint,
      fetchedAt: trendingRes.fetchedAt,
      degraded: false,
      coinId: cleanCoinId,
      narrativeHeatScore,
      targetTrending,
      catalysts,
    };
  }

  async function getDerivativesOverheat() {
    const analystRes = await tryAnalystJson('/derivatives', 'derivatives:all');
    const res =
      analystRes ||
      (await fetchJsonCached({
        cacheKey: 'pub:derivatives:all',
        url: `${PUBLIC_CG_BASE}/derivatives`,
        tierLabel: 'PUBLIC_FALLBACK',
      }));

    if (!res.ok || !Array.isArray(res.data)) {
      // Live keyless fallback (Hyperliquid perpetuals) when CoinGecko public /derivatives hits shared-IP 429
      try {
        const cachedHl = await readCache('pub:derivatives:hl');
        if (cachedHl) return cachedHl;
        subrequestCount += 1;
        const hlResp = await fetchImpl('https://api.hyperliquid.xyz/info', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
          signal: AbortSignal.timeout(8000),
        });
        if (hlResp.ok) {
          const hlData = await hlResp.json();
          const universe = Array.isArray(hlData?.[0]?.universe) ? hlData[0].universe : [];
          const ctxs = Array.isArray(hlData?.[1]) ? hlData[1] : [];
          const fetchedAt = new Date().toISOString();
          const hlPerps = [];
          for (const sym of ['SOL', 'BTC', 'ETH']) {
            const idx = universe.findIndex((u) => String(u?.name || '').toUpperCase() === sym);
            if (idx >= 0 && ctxs[idx]) {
              const ctx = ctxs[idx];
              const markPx = toNumber(ctx.markPx, 0);
              const oraclePx = toNumber(ctx.oraclePx, markPx);
              const oiContracts = toNumber(ctx.openInterest, 0);
              const oiUsd = oiContracts * markPx;
              // Hyperliquid funding is 1h decimal; normalize to 8h % matching CoinGecko funding_rate units
              const funding8hPct = toNumber(ctx.funding, 0) * 8 * 100;
              const basisPct = oraclePx > 0 ? ((markPx - oraclePx) / oraclePx) * 100 : 0;
              hlPerps.push({
                market: 'Hyperliquid',
                symbol: `${sym}-PERP`,
                indexId: sym,
                price: markPx,
                fundingRate: Number(funding8hPct.toFixed(6)),
                openInterestUsd: Number(oiUsd.toFixed(2)),
                volume24hUsd: toNumber(ctx.dayNtlVlm, 0),
                basis: Number(basisPct.toFixed(4)),
                spread: 0.01,
                change24hPct: null,
              });
            }
          }
          if (hlPerps.length > 0) {
            const solP = hlPerps.find((p) => p.indexId === 'SOL') || hlPerps[0];
            const mktOi = hlPerps.reduce((a, p) => a + p.openInterestUsd, 0);
            const mktFund = mktOi > 0
              ? hlPerps.reduce((a, p) => a + p.fundingRate * p.openInterestUsd, 0) / mktOi
              : solP.fundingRate;
            const solFund = solP.fundingRate;
            let overheatState = 'NEUTRAL';
            if (solFund >= 0.008) overheatState = 'CROWDED_LONG';
            else if (solFund <= -0.005) overheatState = 'CROWDED_SHORT';
            else if (solFund >= 0.002) overheatState = 'MILD_LONG_BIAS';
            else if (solFund <= -0.002) overheatState = 'MILD_SHORT_BIAS';
            const overheatScore = Math.max(
              5,
              Math.min(100, Math.round(Math.abs(solFund) * 3200 + Math.abs(solP.basis) * 80 + 18))
            );
            const hlResult = {
              tier: 'PUBLIC_FALLBACK',
              endpoint: 'https://api.hyperliquid.xyz/info#metaAndAssetCtxs',
              fetchedAt,
              solAvgFundingRate: Number(solFund.toFixed(6)),
              marketAvgFundingRate: Number(mktFund.toFixed(6)),
              solTotalOpenInterestUsd: Number(solP.openInterestUsd.toFixed(2)),
              solAvgBasis: Number(solP.basis.toFixed(4)),
              solAvgSpread: 0.01,
              overheatState,
              overheatScore,
              solTickerCount: 1,
              tickers: hlPerps,
            };
            await writeCache('pub:derivatives:hl', hlResult);
            return hlResult;
          }
        }
      } catch {
        // fall through to error below
      }
      throw new Error(`CoinGecko /derivatives failed (status=${res.status})`);
    }

    const MAJOR_INDEXES = new Set(['SOL', 'BTC', 'ETH']);
    const MAJOR_COIN_IDS = new Set(['solana', 'bitcoin', 'ethereum']);

    const perps = res.data
      .filter((t) => {
        if (String(t?.contract_type || '').toLowerCase() !== 'perpetual') return false;
        const idx = String(t?.index_id || '').toUpperCase();
        const cid = String(t?.coin_id || '').toLowerCase();
        return MAJOR_INDEXES.has(idx) || MAJOR_COIN_IDS.has(cid);
      })
      .map((t) => ({
        market: t.market || 'Unknown',
        symbol: t.symbol || '',
        indexId: String(t.index_id || '').toUpperCase() || (t.coin_id === 'solana' ? 'SOL' : t.coin_id === 'bitcoin' ? 'BTC' : 'ETH'),
        price: toNumber(t.price, 0),
        fundingRate: toNumber(t.funding_rate, 0),
        openInterestUsd: toNumber(t.open_interest, 0),
        volume24hUsd: toNumber(t.volume_24h, 0),
        basis: toNumber(t.basis, 0),
        spread: toNumber(t.spread, 0),
        change24hPct: toNullableNumber(t.price_percentage_change_24h),
      }))
      .filter((t) => t.openInterestUsd > 0 || t.volume24hUsd > 0)
      .sort((a, b) => b.openInterestUsd - a.openInterestUsd);

    const solPerps = perps.filter((p) => p.indexId === 'SOL');
    const targetSol = solPerps.length > 0 ? solPerps : perps.slice(0, 5);

    const solTotalOi = targetSol.reduce((acc, p) => acc + p.openInterestUsd, 0);
    const solWeightedFunding =
      solTotalOi > 0
        ? targetSol.reduce((acc, p) => acc + p.fundingRate * p.openInterestUsd, 0) / solTotalOi
        : targetSol.reduce((acc, p) => acc + p.fundingRate, 0) / Math.max(1, targetSol.length);
    const solAvgBasis =
      targetSol.reduce((acc, p) => acc + p.basis, 0) / Math.max(1, targetSol.length);
    const solAvgSpread =
      targetSol.reduce((acc, p) => acc + p.spread, 0) / Math.max(1, targetSol.length);

    const mktTotalOi = perps.reduce((acc, p) => acc + p.openInterestUsd, 0);
    const marketAvgFunding =
      mktTotalOi > 0
        ? perps.reduce((acc, p) => acc + p.fundingRate * p.openInterestUsd, 0) / mktTotalOi
        : 0;

    let overheatState = 'NEUTRAL';
    if (solWeightedFunding >= 0.008) overheatState = 'CROWDED_LONG';
    else if (solWeightedFunding <= -0.005) overheatState = 'CROWDED_SHORT';
    else if (solWeightedFunding >= 0.002) overheatState = 'MILD_LONG_BIAS';
    else if (solWeightedFunding <= -0.002) overheatState = 'MILD_SHORT_BIAS';

    const overheatScore = Math.max(
      5,
      Math.min(
        100,
        Math.round(Math.abs(solWeightedFunding) * 3200 + Math.abs(solAvgBasis) * 80 + 18)
      )
    );

    return {
      tier: res.tier,
      endpoint: res.endpoint,
      fetchedAt: res.fetchedAt,
      solAvgFundingRate: Number(solWeightedFunding.toFixed(6)),
      marketAvgFundingRate: Number(marketAvgFunding.toFixed(6)),
      solTotalOpenInterestUsd: Number(solTotalOi.toFixed(2)),
      solAvgBasis: Number(solAvgBasis.toFixed(4)),
      solAvgSpread: Number(solAvgSpread.toFixed(4)),
      overheatState,
      overheatScore,
      solTickerCount: solPerps.length,
      tickers: perps.slice(0, 8),
    };
  }

  async function getPoolMinuteOhlcv(
    poolAddress,
    beforeTimestampSec = null,
    fallbackMint = null,
    fallbackCoinId = null,
    { settlement = false } = {}
  ) {
    const nowSec = Math.floor(Date.now() / 1000);
    const targetMinute = Math.floor(Number(beforeTimestampSec) / 60) * 60;
    if (settlement && (!Number.isSafeInteger(targetMinute) || targetMinute <= 0 || targetMinute + 60 > nowSec)) return null;
    const useBeforeParam =
      Number.isFinite(Number(beforeTimestampSec)) &&
      Number(beforeTimestampSec) > 0 &&
      (settlement || Math.abs(nowSec - Math.floor(Number(beforeTimestampSec))) > 120);
    const beforeParam = useBeforeParam
      ? `&before_timestamp=${Math.floor(Number(beforeTimestampSec))}`
      : '';
    const cacheTsKey = settlement ? 'settle:' + targetMinute : useBeforeParam ? Math.floor(Number(beforeTimestampSec)) : 'latest';

    let res = null;
    if (poolAddress && isValidSolanaBase58(poolAddress)) {
      const analystPath = `/onchain/networks/solana/pools/${encodeURIComponent(poolAddress)}/ohlcv/minute?aggregate=1&limit=120${beforeParam}`;
      const analystRes = await tryAnalystJson(analystPath, `ohlcv:${poolAddress}:${cacheTsKey}`);
      if (analystRes && Array.isArray(analystRes.data?.data?.attributes?.ohlcv_list)) {
        res = analystRes;
      } else {
        const gtUrl = `${GECKOTERMINAL_BASE}/networks/solana/pools/${encodeURIComponent(poolAddress)}/ohlcv/minute?aggregate=1&limit=120${beforeParam}`;
        res = await fetchJsonCached({
          cacheKey: `gt:ohlcv:${poolAddress}:${cacheTsKey}`,
          url: gtUrl,
          headers: { accept: 'application/json;version=20230302' },
          tierLabel: 'PUBLIC_FALLBACK',
        });
      }
    }

    const rawCandles = res?.ok ? res.data?.data?.attributes?.ohlcv_list : null;
    if (Array.isArray(rawCandles) && rawCandles.length > 0) {
      const candles = rawCandles
        .filter((c) => Array.isArray(c) && c.length >= 5 && toNumber(c[4], 0) > 0)
        .map((c) => [
          Math.floor(toNumber(c[0], 0)),
          toNumber(c[1], 0),
          toNumber(c[2], 0),
          toNumber(c[3], 0),
          toNumber(c[4], 0),
          toNumber(c[5], 0),
        ])
        .sort((a, b) => b[0] - a[0]); // newest first

      if (candles.length > 0) {
        let chosen = candles[0];
        if (settlement) {
          // CoinGecko timestamps are bucket starts. Only the complete expiry minute counts.
          chosen = candles.find((c) => c[0] === targetMinute);
          if (!chosen) return null;
        } else if (Number.isFinite(Number(beforeTimestampSec)) && Number(beforeTimestampSec) > 0) {
          const targetTs = Math.floor(Number(beforeTimestampSec));
          const atOrBefore = candles.find((c) => c[0] <= targetTs);
          chosen = atOrBefore || candles[candles.length - 1];
        }

        return {
          tier: res.tier,
          endpoint: res.endpoint,
          fetchedAt: res.fetchedAt,
          poolAddress,
          ohlcvSource:
            res.tier === 'ANALYST' ? 'coingecko-analyst-ohlcv-1m' : 'geckoterminal-ohlcv-1m',
          candles,
          selectedCandle: {
            timestampSec: chosen[0],
            open: chosen[1],
            high: chosen[2],
            low: chosen[3],
            close: chosen[4],
            volumeUsd: chosen[5],
          },
          closePriceUsd: chosen[4],
          candleTimestampSec: chosen[0],
        };
      }
    }

    // Fallback 1: live GeckoTerminal token spot price ONLY when pool OHLCV returned empty (skip if GT just 429'd)
    // A fresh spot quote can be useful in a preview, never for historical scoring.
    if (settlement) return null;
    if (fallbackMint && isValidSolanaBase58(fallbackMint) && res?.status !== 429) {
      const spotUrl = `${GECKOTERMINAL_BASE}/networks/solana/tokens/multi/${encodeURIComponent(fallbackMint)}`;
      const spotRes = await fetchJsonCached({
        cacheKey: `gt:token-spot:${fallbackMint}`,
        url: spotUrl,
        headers: { accept: 'application/json;version=20230302' },
        tierLabel: 'PUBLIC_FALLBACK',
      });
      const tokenEntry = spotRes.ok ? spotRes.data?.data?.[0] : null;
      const spotPrice = toNumber(tokenEntry?.attributes?.price_usd, 0);
      if (spotPrice > 0) {
        const tsSec = Math.floor(Date.now() / 1000);
        return {
          tier: 'PUBLIC_FALLBACK',
          endpoint: spotRes.endpoint,
          fetchedAt: spotRes.fetchedAt,
          poolAddress,
          ohlcvSource: 'geckoterminal-token-spot-fallback',
          candles: [[tsSec, spotPrice, spotPrice, spotPrice, spotPrice, 0]],
          selectedCandle: {
            timestampSec: tsSec,
            open: spotPrice,
            high: spotPrice,
            low: spotPrice,
            close: spotPrice,
            volumeUsd: 0,
          },
          closePriceUsd: spotPrice,
          candleTimestampSec: tsSec,
        };
      }
    }

    // Fallback 2: live CoinGecko /simple/price (separate rate-limit bucket) if coinId is known
    if (fallbackCoinId) {
      const spRes = await fetchBatchSimplePrices([fallbackCoinId]);
      const spPrice = toNumber(spRes?.ok ? spRes.data?.[fallbackCoinId]?.usd : 0, 0);
      if (spPrice > 0) {
        const tsSec = Math.floor(Date.now() / 1000);
        return {
          tier: spRes.tier,
          endpoint: spRes.endpoint,
          fetchedAt: spRes.fetchedAt,
          poolAddress,
          ohlcvSource: 'coingecko-spot-fallback',
          candles: [[tsSec, spPrice, spPrice, spPrice, spPrice, 0]],
          selectedCandle: {
            timestampSec: tsSec,
            open: spPrice,
            high: spPrice,
            low: spPrice,
            close: spPrice,
            volumeUsd: 0,
          },
          closePriceUsd: spPrice,
          candleTimestampSec: tsSec,
        };
      }
    }

    // Fallback 3: live DexScreener pool/token price when both GeckoTerminal & CoinGecko public hit shared-IP 429
    if (poolAddress && isValidSolanaBase58(poolAddress)) {
      const dsPairRes = await fetchJsonCached({
        cacheKey: `dexscreener:pair:${poolAddress}`,
        url: `${DEXSCREENER_BASE}/latest/dex/pairs/solana/${encodeURIComponent(poolAddress)}`,
        headers: { accept: 'application/json' },
        tierLabel: 'PUBLIC_FALLBACK',
      });
      const pairObj = dsPairRes.ok ? dsPairRes.data?.pair || dsPairRes.data?.pairs?.[0] : null;
      const dsPrice = toNumber(pairObj?.priceUsd, 0);
      if (dsPrice > 0) {
        const tsSec = Math.floor(Date.now() / 1000);
        return {
          tier: 'PUBLIC_FALLBACK',
          endpoint: dsPairRes.endpoint,
          fetchedAt: dsPairRes.fetchedAt,
          poolAddress,
          ohlcvSource: 'dexscreener-pool-spot-fallback',
          candles: [[tsSec, dsPrice, dsPrice, dsPrice, dsPrice, toNumber(pairObj?.volume?.h1, 0)]],
          selectedCandle: {
            timestampSec: tsSec,
            open: dsPrice,
            high: dsPrice,
            low: dsPrice,
            close: dsPrice,
            volumeUsd: toNumber(pairObj?.volume?.h1, 0),
          },
          closePriceUsd: dsPrice,
          candleTimestampSec: tsSec,
        };
      }
    }
    if (fallbackMint && isValidSolanaBase58(fallbackMint)) {
      const dsTokRes = await fetchDexScreenerTokens([fallbackMint], `spot:${fallbackMint}`);
      const pairObj = dsTokRes.ok && Array.isArray(dsTokRes.data) ? dsTokRes.data[0] : null;
      const dsPrice = toNumber(pairObj?.priceUsd, 0);
      if (dsPrice > 0) {
        const tsSec = Math.floor(Date.now() / 1000);
        return {
          tier: 'PUBLIC_FALLBACK',
          endpoint: dsTokRes.endpoint,
          fetchedAt: dsTokRes.fetchedAt,
          poolAddress,
          ohlcvSource: 'dexscreener-token-spot-fallback',
          candles: [[tsSec, dsPrice, dsPrice, dsPrice, dsPrice, toNumber(pairObj?.volume?.h1, 0)]],
          selectedCandle: {
            timestampSec: tsSec,
            open: dsPrice,
            high: dsPrice,
            low: dsPrice,
            close: dsPrice,
            volumeUsd: toNumber(pairObj?.volume?.h1, 0),
          },
          closePriceUsd: dsPrice,
          candleTimestampSec: tsSec,
        };
      }
    }

    throw new Error(`No live OHLCV or spot price available for pool=${poolAddress || 'none'}`);
  }

  return {
    getSubrequestCount,
    getTierMode,
    resetSubrequests,
    clearCache,
    getRwaEcosystem,
    getRwaTickers,
    getMegafilterPools,
    getTopTraders,
    getWalletPnl,
    getInsightsAndNews,
    getDerivativesOverheat,
    getPoolMinuteOhlcv,
  };
}
