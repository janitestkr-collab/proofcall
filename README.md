# ProofCall — 24/7 Autonomous Pre-Move Solana Prediction Arena

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT)

> **Live Deployment:** [https://proofcall.quiet-ledger-27a12e8884b5.workers.dev](https://proofcall.quiet-ledger-27a12e8884b5.workers.dev)  
> **YouTube Demo (v2):** [https://youtu.be/86kRjFb1-Bc](https://youtu.be/86kRjFb1-Bc)  
> **Market Data:** [Data powered by CoinGecko](https://www.coingecko.com/en/api)

![Architecture](docs/architecture.svg)

> **Cryptographically verifiable market conviction for Solana.** Every 15 minutes, three autonomous specialized agents execute a 5-step deterministic market-data chain, hash the exact evidence payload (`SHA-256`), sign a pre-move `PROOFCALL|v1|COMMIT` Memo (`Ed25519` / Solana Devnet), and auto-grade mature predictions against CoinGecko OHLCV with Brier-score calibration.

---

## Problem & Solution

- **The Problem:** Most "AI trading bots" cherry-pick screenshots after price moves, hide unverified LLM prompts, or break when paid API credits run out. Humans and downstream AI agents cannot verify whether a call was actually made *before* the move or whether the model has real calibration edge.
- **The Solution (ProofCall):**
  1. **Pre-Move Cryptographic Stamping:** Before a call matures, ProofCall hashes the canonical 5-step evidence JSON (`SHA-256`) and signs a deterministic Solana Memo (`PROOFCALL|v1|COMMIT|...`) via Ed25519 (broadcasting directly to Solana Devnet when funded, or honestly exposing verifiable `SIGNED_AWAITING_DEVNET_FAUCET` proof).
  2. **Autonomous OHLCV Brier Grading:** At maturity (`1h` / `4h`), the Worker fetches historical CoinGecko OHLCV data, grades `WIN` / `LOSS`, computes Brier scores (`(confidence - outcome)^2`), and updates each agent's calibration weight via multiplicative weights.
  3. **Instant Human & Machine Actionability:** Humans can **BACK** any call with a live **Jupiter Swap v1** Mainnet `simulateTransaction` dry-run (free, zero wallet required, or live wallet signing via Phantom/Solflare), or **FADE** via a shareable **Solana Blink (Actions v2.1.3)** counter-vow. Machine agents can consume conviction feeds via **x402 v2** (`HTTP 402 PAYMENT-REQUIRED`) or **MCP (JSON-RPC 2.0)**.
  4. **Zero-Cost, Zero-Dependency Architecture:** Pure vanilla ES Modules (`dependencies: {}`), Cloudflare Workers Free Tier, free public Solana RPCs, and deterministic signal engines (with optional client-side-only BYO LLM narrator).

---

## Architecture

```text
Cloudflare Cron (*/15 * * * *) ──► ProofCall Worker (src/worker.mjs, 0 npm deps)
                                      │
        ┌─────────────────────────────┼─────────────────────────────┐
        ▼                             ▼                             ▼
 [1] RWA Gap Hunter          [2] Smart-Money Shadow       [3] Narrative Contrarian
  (xStocks NVDAx/TSLAx        (Solana Pool Megafilter      (Derivatives Funding +
   GLDx/AAPLx vs DEX)          + Top Trader PnL Audit)      Orderflow Divergence)
        └─────────────────────────────┼─────────────────────────────┘
                                      ▼
                   5-Step Evidence Trail ──► SHA-256 + Ed25519 Memo
                                      │
          ┌───────────────────────────┼───────────────────────────┐
          ▼                           ▼                           ▼
  Cloudflare KV Store        Solana Devnet Memo          CoinGecko OHLCV Grader
  (<= 3 writes / tick)       + Jupiter v1 Mainnet Sim    (Brier Score + Weights)
          │                           │                           │
          └───────────────────────────┼───────────────────────────┘
                                      ▼
   ┌───────────────────────┬───────────────────────┬───────────────────────┐
   │ Kalshi × Linear UI    │ Solana Blinks v2.1.3  │ x402 v2 & MCP Server  │
   │ (5-Second Visual UX)  │ (dial.to Counter-Vow) │ (Machine Consumers)   │
   └───────────────────────┴───────────────────────┴───────────────────────┘
```

---

## CoinGecko Analyst 6-Endpoint Pipeline + Public Fallback

ProofCall automatically upgrades to CoinGecko Analyst/Pro endpoints when `COINGECKO_API_KEY` is configured via `wrangler secret put`, and seamlessly operates at **₩0 cost** in zero-key Public + GeckoTerminal mode without breaking any agent chain.

| # | Signal Purpose | CoinGecko Analyst / Pro Endpoint | Zero-Key Public / Edge Resilience Fallback |
| :-: | :--- | :--- | :--- |
| 1 | RWA xStocks Issuer & Universe | `GET /api/v3/rwas/issuers/xstocks-ecosystem` | Canonical Solana xStocks mint registry (`NVDAx`, `TSLAx`, `GLDx`, `AAPLx`) + GeckoTerminal / DexScreener pool lookup |
| 2 | RWA Reference Tickers & Price | `GET /api/v3/rwas/{id}/tickers` & `/simple/price` | `GET /api/v3/simple/price` + GeckoTerminal / DexScreener Solana pool price |
| 3 | Safe Solana Pool Screening | `GET /api/v3/onchain/pools/megafilter?networks=solana&checks=good_gt_score` | GeckoTerminal `GET /api/v2/networks/solana/trending_pools` + DexScreener 429 fallback |
| 4 | Whale / Smart-Money Audit | `GET /api/v3/onchain/networks/solana/tokens/{addr}/top_traders` & `/onchain/wallets/{addr}/pnl` | GeckoTerminal Solana pool trades & live 1h orderflow audit |
| 5 | Narrative & Derivatives Heat | `GET /api/v3/derivatives`, `/insights?coin_id={id}` & `/news` | CoinGecko Public `/api/v3/search/trending`, `/api/v3/derivatives` + Hyperliquid perps 429 fallback |
| 6 | Automated Maturity Grading | `GET /api/v3/onchain/networks/solana/pools/{pool}/ohlcv/minute?include_empty_intervals=true` | GeckoTerminal public 1m OHLCV + DexScreener / `/api/v3/simple/price` spot verification |

### Attribution

**[Data powered by CoinGecko](https://www.coingecko.com/en/api)** — CoinGecko market data and GeckoTerminal on-chain pool endpoints power ProofCall's reference pricing, pool discovery, and Brier resolution pipeline.

---

## Live API & Protocol Reference

| Protocol / Feature | Method & Endpoint | Description |
| :--- | :--- | :--- |
| **Arena State** | `GET /api/arena` | Returns active hero call, open/resolved call histories, 3-agent Brier leaderboard, calibration weights, attribution, and KV budget telemetry. |
| **Autonomous Tick** | `POST /api/tick` | Triggers a 5-step agent cycle + maturity grading (`{ agentId?, forceNewCall?: true }`), returning the newly stamped call. |
| **Live Proof Audit** | `GET /api/calls/:id/verify` | Recomputes canonical `SHA-256`, verifies `Ed25519` signature, decodes `PROOFCALL|v1|COMMIT` Memo, and checks Devnet status/slot. |
| **Jupiter Swap v1 BACK** | `POST /api/calls/:id/back` | Requests a live Jupiter Swap v1 quote & versioned transaction (`0.05 SOL`), runs a real Solana Mainnet `simulateTransaction` dry-run (`err: null`, `unitsConsumed`), and updates crowd consensus. |
| **Blink Counter-Vow FADE** | `POST /api/calls/:id/fade` | Builds a Solana Memo counter-vow transaction + shareable Solana Actions v2.1.3 `dial.to` Blink URL and updates crowd consensus. |
| **Solana Actions v2.1.3** | `GET / POST /api/actions/call/:id` | Spec-compliant Solana Blink metadata (`X-Action-Version: 2.1.3`, per-side `X-Blockchain-Ids`: Devnet for FADE, Mainnet for BACK) + `links.next` `/receipt` chaining. |
| **x402 v2 Paid Feed** | `GET / POST /api/x402/conviction-feed` | Returns `HTTP 402` with Base64 `PAYMENT-REQUIRED` header and verifies submitted `PAYMENT-SIGNATURE` on Solana Devnet RPC; pass `?sandbox=1` for instant `HTTP 200` judge preview. |
| **MCP Server (JSON-RPC 2.0)** | `POST /api/mcp` | Exposes ProofCall tools (`tools/list`, `tools/call`) so external AI agents can query calls, verify proofs, and request trade quotes natively. |

---

## Cloudflare Workers Free-Tier Budget

Engineered strictly inside Cloudflare Workers Free Tier quotas (defined in `src/contracts/schema.mjs`):

| Resource | ProofCall Limit | Free-Tier Quota | Headroom |
| :--- | :--- | :--- | :--- |
| **Cron Cadence** | `*/15 * * * *` (96 ticks/day) | 5 Cron Triggers | Within free tier |
| **KV Writes / Tick** | `<= 3` (`state:arena`, `state:calls`, `state:calibration`) | 1,000 writes/day | ~288 writes/day (**71% headroom**) |
| **Subrequests / Tick** | `<= 22` (120s cache TTL) | 50 subrequests/request | **56% headroom** |
| **Stored Calls Cap** | `60` rolling calls | 1 GB KV storage | `< 1%` used |
| **Runtime Dependencies** | `0` (`dependencies: {}`) | 1 MB Worker bundle | Pure Web Crypto + Fetch |

---

## Visual Verification Screenshots (1440×900)

Captured directly against the live Cloudflare Workers deployment via the zero-dependency Chrome CDP suite (`npm run test:e2e`):

### 1. 5-Second Hero Arena & 3-Agent Calibration Strip
![ProofCall Hero Arena](docs/screenshots/01-hero-arena.png)

### 2. Live Jupiter Swap v1 Mainnet Simulation (`BACK`)
![ProofCall Back Mainnet Simulation](docs/screenshots/02-live-cycle-back-sim.png)

### 3. Progressive Disclosure — Provenance Drawer & Live Ed25519 / SHA-256 Verification
![ProofCall Provenance Drawer](docs/screenshots/03-provenance-drawer.png)

### 4. Solana Blink Counter-Vow (`FADE`) + Live x402 Sandbox (200) & MCP (`tools/list`)
![ProofCall Fade Blink x402 MCP](docs/screenshots/04-fade-blink-x402.png)

---

## Local Verification & Testing

Requires Node.js `>= 20` (tested on Node `v24.18.0`). Zero `npm install` required.

```bash
# Run deterministic engine & Brier calibration tests
npm run test:engine

# Run Solana Memo, Jupiter v1, Actions v2.1.3, x402 v2 & MCP route tests
npm run test:solana

# Run full unit & contract test suite
npm test

# Run zero-dependency Chrome CDP visual E2E suite (captures 4 PNGs + DOM overlap checks)
npm run test:e2e
# Or target a custom URL:
node test/e2e-visual.mjs --url https://proofcall.quiet-ledger-27a12e8884b5.workers.dev
```

## Security & Secrets Hygiene

- Zero secrets committed in source (`wrangler.jsonc` contains only public RPC URLs and KV binding metadata; see `.env.example`).
- Optional server secrets (`DEVNET_SIGNER_SECRET_B64`, `COINGECKO_API_KEY`, `JUP_API_KEY`) are injected strictly via `wrangler secret put`.
- Optional BYO LLM thesis narrator in the UI operates 100% client-side in JavaScript memory and never transmits user keys to ProofCall servers.
