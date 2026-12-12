# ProofCall

[![MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://opensource.org/licenses/MIT) · [Open the arena](https://proofcall.quiet-ledger-27a12e8884b5.workers.dev) · [Watch the demo](https://youtu.be/86kRjFb1-Bc)

A forecast is easy to edit after the price moves. ProofCall records the direction, time horizon, probability and evidence before scoring the result. You can inspect a call while it is still open.

> The video shows a configured deployment. A local run without a signer can verify the hash but cannot prove a Devnet timestamp.

## Check one prediction

1. Choose **Run Live Cycle** if the arena is empty. Select an open call and follow its five evidence steps. A public feed may only support some agents in a given cycle.
2. Select **Verify Proof**. Compare the recomputed SHA-256 digest, signature status and Solana memo status. With no signer, expect a hash-only record. A matching hash checks consistency. A confirmed memo supplies independent timing evidence.
3. Use **Simulate swap** in demo mode or **Build challenge** to inspect an unsigned counter-position. Neither submits an order.
4. Open **Resolved & Brier** after expiry. For confidence `p` and a binary outcome `y`, the score is `(p − y)²`. An 80% call scores 0.04 when right and 0.64 when wrong. Lower is better.

## How CoinGecko API is used

The [three agents](src/engine/agents.mjs) examine different signals. RWA Gap Hunter compares tokenized stocks with a reference over a four-hour forecast horizon. Smart-Money Shadow and Narrative Contrarian use one-hour horizons, drawing on wallet flows and derivatives where available. Public sources and substitutions are recorded with each step.

The [grader](src/cron/tick.mjs) requires the closed pool candle for the expiry minute. A missing candle leaves the outcome pending for another cycle. A later spot price cannot settle it. Each cycle processes up to three due calls, so missing data on one prediction cannot indefinitely block the rest.

## How Solana is used

A configured Worker can anchor signed commitments to Devnet. Jupiter builds swap routes for mainnet simulation. The Solana Action produces an unsigned challenge for wallet review. Developer tools expose MCP discovery, an HTTP 402 challenge and a sandbox response. The sandbox transfers no funds.

## Run locally

Use Node.js 24 with a network connection. No package installation, wallet or keys are required. Public services can throttle requests. Retry after the indicated wait.

```sh
npm test
npm start
```

Open [the local arena](http://127.0.0.1:3853). Local state lasts until the process exits. Run cycles manually. The hosted Worker has a 15-minute schedule. [.env.example](.env.example) documents optional settings.

## Built from 1 December

This version links the agent cycle, evidence viewer, signed commitment path, expiry scoring and challenge builder. [Architecture](docs/architecture.svg) · [Verification checklist](SUBMISSION-CHECKLIST.md)

## Screenshots

Local preview, 12 December 2026. Prices and availability change.

![Active forecast and its evidence steps](docs/screenshots/01-hero-arena.png)

![Mainnet simulation in demo mode](docs/screenshots/02-live-cycle-back-sim.png)

![Hash-only evidence with no confirmed memo](docs/screenshots/03-provenance-drawer.png)

![Sandbox challenge and MCP discovery](docs/screenshots/04-fade-blink-x402.png)

[Data powered by CoinGecko](https://www.coingecko.com/en/api)
