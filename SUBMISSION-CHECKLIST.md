# ProofCall verification

[Open the arena](https://proofcall.quiet-ledger-27a12e8884b5.workers.dev) · [Watch the demo](https://youtu.be/86kRjFb1-Bc) · [Local setup](README.md)

1. Run a cycle and select an open call. Match its asset, expiry, direction, confidence and evidence across the arena and proof drawer. Reload the call URL.
2. Check the hash, signature and memo separately. A local unsigned call should never claim a confirmed Devnet stamp. A skipped signal can mean an unavailable feed or an existing position.
3. Inspect the simulation in demo mode, then build an unsigned counter-position. No wallet approval or transaction submission is needed.
4. Try the HTTP 402 challenge, sandbox response and MCP tool list in Developer Protocols. The sandbox is a demonstration of the protocol.
5. Check the resolution against the closed minute containing expiry. Keep the call pending if that candle is missing.
6. Run `npm test`. For the optional Chromium check, run `npm run test:e2e -- --url http://127.0.0.1:3853 --out captures` against a running local instance. Choose a separate output directory for screenshots.

The Worker supports configurable public endpoints for [mainnet](https://solana-rpc.publicnode.com), [Devnet](https://api.devnet.solana.com) and an [alternate Devnet service](https://solana-devnet.gateway.tatum.io). Availability and quotas vary. No signer is needed for the local walkthrough.

[Data powered by CoinGecko](https://www.coingecko.com/en/api)
