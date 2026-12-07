# ProofCall — Superteam Earn Submission Checklist (Long Tail AI Agents)

**Project:** ProofCall — 24/7 Autonomous Pre-Move Solana Prediction Arena  
**Live URL:** [https://proofcall.quiet-ledger-27a12e8884b5.workers.dev](https://proofcall.quiet-ledger-27a12e8884b5.workers.dev)

---

## 1. Cost ₩0 & Infrastructure Hygiene
- [x] **Zero npm dependencies:** `package.json` keeps `"dependencies": {}` and `"devDependencies": {}` (pure vanilla HTML/CSS/ES Modules + Web Crypto API).
- [x] **Cloudflare Workers Free Tier:** `wrangler.jsonc` runs `*/15 * * * *` (96 ticks/day), capped at `<= 3` KV writes/tick (~288 writes/day vs 1,000 daily free quota) and `<= 22` subrequests/tick.
- [x] **Zero paid API keys required:** Operates end-to-end on CoinGecko Public / GeckoTerminal fallback (+ DexScreener/Hyperliquid 429 resilience), keyless Jupiter Swap v1, and free public Solana RPCs (`https://solana-rpc.publicnode.com`, `https://solana-devnet.gateway.tatum.io` / `https://api.devnet.solana.com`), with seamless upgrade when optional keys are added via `wrangler secret put`.
- [x] **Zero paid LLM dependency:** Deterministic 5-step signal & thesis engine; optional BYO Narrator in UI runs 100% client-side in browser memory only.

## 2. Official Attribution & Compliance
- [x] **CoinGecko Attribution in UI Footer:** Visible `Data powered by CoinGecko` linked to `https://www.coingecko.com/en/api` in `public/index.html` and hydrated via `/api/arena`.
- [x] **CoinGecko Attribution in README:** Explicit attribution and 6-endpoint Analyst + Public fallback table in `README.md`.
- [x] **Honest On-Chain Proof Status:** Displays `Pre-Move Tx <shortSig> · Slot <slot> ✓` + Solscan link ONLY when `commitProof.onchainStatus === "CONFIRMED_DEVNET"`; honestly displays `Ed25519 Signed · Slot <slot>` (and hides Solscan link) when `SIGNED_AWAITING_DEVNET_FAUCET`.
- [x] **No Hardcoded Secrets or Local Paths:** Verified no private keys, API keys, personal emails, or hardcoded local Windows machine paths exist in `src/*`, `public/*`, `test/*`, `wrangler.jsonc`, or docs (`.env.example` documents placeholders only).

## 3. Core Autonomous & Solana Capabilities
- [x] **24/7 Autonomous Cron Loop:** `*/15 * * * *` Cron + manual `POST /api/tick` runs 3 specialized agents (`rwa-gap-hunter`, `smart-money-shadow`, `narrative-contrarian`) with 5-step provenance trails.
- [x] **Pre-Move Cryptographic Proof & Live Verification:** `GET /api/calls/:id/verify` verifies `SHA-256` evidence hash (including thesis & poolAddress on v2 commitments), `Ed25519` signature, and `PROOFCALL|v1|COMMIT|...` Memo.
- [x] **Brier Score Calibration Loop:** Automated CoinGecko OHLCV maturity grading updates agent Brier scores and normalized ensemble weights.
- [x] **Jupiter Swap v1 Mainnet Dry-Run (`BACK`):** `POST /api/calls/:id/back` returns a real Jupiter v1 quote + Mainnet `simulateTransaction` result (`err: null`, `unitsConsumed`) in zero-wallet Demo Sim Mode, plus Phantom/Solflare signing when connected.
- [x] **Solana Blinks / Actions v2.1.3 (`FADE` & `BACK`):** `POST /api/calls/:id/fade` & `GET/POST /api/actions/call/:id` generate shareable `dial.to` Counter-Vow Blinks with cluster-accurate `X-Blockchain-Ids` and 2-step `links.next` `/receipt` chaining.
- [x] **x402 v2 & MCP Machine Interfaces:** Live `GET/POST /api/x402/conviction-feed` (`402 PAYMENT-REQUIRED`, Devnet RPC tx verification rejecting unconfirmed signatures + `?sandbox=1` `200`) and `POST /api/mcp` (`JSON-RPC 2.0` `tools/list` / `tools/call`) interactively verifiable inside the UI Drawer.

## 4. Kalshi × Linear 5-Second UI/UX & Visual E2E Evidence
- [x] **5-Second Hierarchy Above the Fold (`1440×900` & `1280×800`):** Header + 3 Agent Score Pills + Single Hero Call Card + 5-Step Tool-Chain Rail + Recent Calls Strip + Minimal Footer, with zero text walls, zero raw JSON on main screen, zero horizontal overflow, and zero bounding-box overlaps.
- [x] **Visual E2E Screenshots Generated & Inspected (`> 20KB` each, 0 console/page errors):**
  - [x] `docs/screenshots/01-hero-arena.png` — Landing Hero Arena + 3 agent pills + 5-step rail
  - [x] `docs/screenshots/02-live-cycle-back-sim.png` — Live `BACK` Jupiter Mainnet `simulateTransaction` PASS ribbon
  - [x] `docs/screenshots/03-provenance-drawer.png` — Right Provenance Slide Drawer with live SHA-256 & Ed25519 verify badges
  - [x] `docs/screenshots/04-fade-blink-x402.png` — `FADE` Solana Blink `dial.to` confirmation + live x402 Sandbox (200) & MCP `tools/list` output
- [x] **Broadcast-Quality 150s Live Demo Video (`docs/demo-proofcall.mp4`):**
  - [x] `1920×1080` 30fps CFR H.264 (`yuv420p`) + AAC `48kHz 192kbps`, **`149.952s`** (`25.96 MB`, `+faststart`, YouTube/Loom ready)
  - [x] Audio Master: **`-14.0 LUFS`** integrated loudness, **`-1.6 dB`** peak, `0` 3s+ silence gaps, Edge Neural TTS (`en-US-AndrewMultilingualNeural`) + ducked BGM + 11 subtle SFX + high-contrast burned ASS subtitles
  - [x] Automated QA **`10/10 PASS`** + **14-frame direct visual inspection (`0` defects)** documented in `docs/video-qa-proofcall.md` (manifest: `docs/video-manifest-proofcall.json`)

## 5. Verification Commands (Pre-Submission Gate)
```bash
# 1. Deterministic engine & Brier tests
npm run test:engine

# 2. Solana Memo, Jupiter v1, Actions v2.1.3, x402 v2 & MCP tests
npm run test:solana

# 3. Combined unit/contract test suite
npm test

# 4. Live deployment Chrome CDP visual & layout audit (generates docs/screenshots/01..04)
node test/e2e-visual.mjs --url https://proofcall.quiet-ledger-27a12e8884b5.workers.dev
```
