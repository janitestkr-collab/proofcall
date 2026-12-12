/**
 * ProofCall Autonomous Cron Tick Orchestrator
 * Phase A: Auto-Resolve matured calls via live 1m OHLCV + Brier/EMA update
 * Phase A2: Optional Devnet backfill broadcast once signer wallet is funded
 * Phase B: Run 5-step tool-chaining pipeline for next agent
 * Phase C: Pre-Move Memo commit + aggregate 3-key KV persistence (<= 3 KV writes, <= 22 subrequests)
 */
import {
  AGENTS,
  BUDGET_LIMITS,
  buildResolveProofPayload,
} from '../contracts/schema.mjs';
import { createCoinGeckoClient } from '../clients/coingecko.mjs';
import {
  applyResolutionToCalibration,
  gradeCallAgainstPrice,
  rankAgents,
  recordNewCallInCalibration,
} from '../engine/brier.mjs';
import { runAgentPipeline, selectNextAgentId } from '../engine/agents.mjs';
import { createKvStore } from '../storage/kv-store.mjs';

const COOLDOWN_MS = 15 * 60_000;
const MAX_RESOLVE_PER_TICK = 3;
const MAX_REBROADCAST_PER_TICK = 2;

function isConfirmedProof(proof) {
  if (!proof || typeof proof !== 'object') return false;
  return (
    proof.onchainStatus === 'CONFIRMED_DEVNET' ||
    proof.onchainStatus === 'CONFIRMED_ONCHAIN' ||
    proof.status === 'CONFIRMED_DEVNET' ||
    proof.status === 'CONFIRMED_ONCHAIN' ||
    proof.confirmed === true
  );
}

function isSignedPendingProof(proof) {
  if (!proof || typeof proof !== 'object') return false;
  const st = proof.onchainStatus || proof.status || '';
  return st === 'SIGNED_AWAITING_DEVNET_FAUCET' || st === 'SIGNED_OFFCHAIN';
}

function syncDevnetSignerMeta(arena, proof) {
  if (!proof || typeof proof !== 'object') return;
  const pubKey = proof.signerPublicKey || proof.publicKey || null;
  if (!arena.devnetSigner || typeof arena.devnetSigner !== 'object') {
    arena.devnetSigner = {
      publicKey: null,
      balanceLamports: 0,
      explorerUrl: null,
      faucetNote:
        'Solana public RPC requestAirdrop closed (HTTP 410); auto-broadcasts on-chain when funded via faucet.solana.com',
    };
  }
  if (pubKey) {
    arena.devnetSigner.publicKey = pubKey;
    arena.devnetSigner.explorerUrl =
      proof.signerExplorerUrl || `https://explorer.solana.com/address/${pubKey}?cluster=devnet`;
  }
  if (Number.isFinite(Number(proof.balanceLamports))) {
    arena.devnetSigner.balanceLamports = Number(proof.balanceLamports);
  }
}

export function pickHeroCall(calls) {
  if (!Array.isArray(calls) || calls.length === 0) return null;
  const openCalls = calls.filter((c) => c && c.status === 'OPEN');
  if (openCalls.length === 0) return calls[0];

  // Prioritize newest OPEN flagship Solana RWA call, on-chain proof, and high confidence
  const scored = openCalls.map((call, idx) => {
    const recencyScore = Math.max(0, 10 - idx) * 2;
    const confScore = Number(call.confidence || 0.5) * 10;
    const proofBonus = isConfirmedProof(call.commitProof) ? 3 : 0;
    const rwaHeroBonus = call.agentId === 'rwa-gap-hunter' ? 6 : 0;
    return { call, score: recencyScore + confScore + proofBonus + rwaHeroBonus };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].call;
}

export async function runAutonomousTick({
  env = {},
  kvStore = null,
  cgClient = null,
  stampMemoFn = null,
  jupiterQuoteFn = null,
  agentId = null,
  forceNewCall = true,
  now = new Date(),
} = {}) {
  const store = kvStore || createKvStore(env?.PROOFCALL_KV || null);
  const client = cgClient || createCoinGeckoClient({ env });

  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = nowDate.toISOString();
  const nowMs = nowDate.getTime();

  const subrequestsBefore = client.getSubrequestCount ? client.getSubrequestCount() : 0;
  const kvWritesBefore = store.getWriteCount ? store.getWriteCount() : 0;

  const { arena, calls, calibration } = await store.loadAll();
  const newlyResolvedCalls = [];
  const resolveErrors = [];
  let rebroadcastCount = 0;
  let newCall = null;
  let skippedReason = null;

  // =========================================================================
  // Phase A — Auto-Resolve matured OPEN calls (up to 3 per tick)
  // =========================================================================
  const expiredOpenCalls = calls
    .filter((c) => c && c.status === 'OPEN' && Number.isFinite(Date.parse(c.expiresAt)) && Math.floor(Date.parse(c.expiresAt) / 60_000) * 60_000 + 60_000 <= nowMs)
    // Rotate failed lookups behind untried calls so a quiet pool cannot starve the queue.
    .sort((a, b) => (a.lastGradeAttemptMs || 0) - (b.lastGradeAttemptMs || 0) ||
      Date.parse(a.expiresAt) - Date.parse(b.expiresAt))
    .slice(0, MAX_RESOLVE_PER_TICK);

  for (const call of expiredOpenCalls) {
    try {
      const expiresSec = Math.floor(Date.parse(call.expiresAt) / 1000);
      const ohlcv = await client.getPoolMinuteOhlcv(
        call.poolAddress,
        expiresSec,
        call.mint,
        call.coingeckoId,
        { settlement: true }
      );
      const requiredMinute = Math.floor(expiresSec / 60) * 60;
      if (!ohlcv || !Number.isFinite(ohlcv.closePriceUsd) || ohlcv.closePriceUsd <= 0 ||
          ohlcv.candleTimestampSec !== requiredMinute ||
          !['coingecko-analyst-ohlcv-1m', 'geckoterminal-ohlcv-1m'].includes(ohlcv.ohlcvSource)) {
        throw new Error('Awaiting the closed expiry-minute candle');
      }

      const resolution = gradeCallAgainstPrice(call, ohlcv.closePriceUsd, {
        resolvedAt: nowIso,
        ohlcvSource: ohlcv.ohlcvSource,
        ohlcvCandleTimestamp: ohlcv.candleTimestampSec,
        poolAddress: call.poolAddress,
      });

      const resolvePayload = await buildResolveProofPayload(call, resolution);

      let resolveProof = {
        memoText: resolvePayload.memo,
        resolveHash: resolvePayload.resolveHash,
        onchainStatus: 'UNSIGNED_LOCAL',
        network: 'solana-devnet',
        signature: null,
        explorerUrl: null,
        stampedAt: nowIso,
      };

      if (typeof stampMemoFn === 'function') {
        try {
          const stamped = await stampMemoFn({
            memoText: resolvePayload.memo,
            env,
            kind: 'RESOLVE',
            callId: call.id,
          });
          if (stamped && typeof stamped === 'object') {
            resolveProof = {
              memoText: resolvePayload.memo,
              resolveHash: resolvePayload.resolveHash,
              ...stamped,
            };
            syncDevnetSignerMeta(arena, stamped);
          }
        } catch (err) {
          resolveProof.error = err?.message || 'Resolve memo stamp failed';
        }
      }

      delete call.lastGradeAttemptMs;
      call.status = 'RESOLVED';
      call.resolution = {
        ...resolution,
        resolveHash: resolvePayload.resolveHash,
        resolveMemo: resolvePayload.memo,
      };
      call.resolveProof = resolveProof;

      applyResolutionToCalibration(calibration, call, resolution);
      newlyResolvedCalls.push(call);
    } catch (err) {
      call.lastGradeAttemptMs = nowMs;
      resolveErrors.push({ callId: call.id, error: 'Expiry-minute candle or grade unavailable. Will retry.' });
    }
  }

  // =========================================================================
  // Phase A2 — Optional Backfill Devnet Broadcasts
  // =========================================================================
  if (stampMemoFn && typeof stampMemoFn.tryBroadcastIfFunded === 'function') {
    const pendingBroadcasts = calls
      .filter((c) => c && c.commitProof?.onchainStatus === 'SIGNED_AWAITING_DEVNET_FAUCET')
      .slice(0, MAX_REBROADCAST_PER_TICK);

    for (const pendingCall of pendingBroadcasts) {
      try {
        const result = await stampMemoFn.tryBroadcastIfFunded({
          call: pendingCall,
          proof: pendingCall.commitProof,
          memoText: pendingCall.commitmentPayload,
          env,
        });
        if (result && typeof result === 'object') {
          syncDevnetSignerMeta(arena, result);
          if (isConfirmedProof(result)) {
            pendingCall.commitProof = {
              ...pendingCall.commitProof,
              ...result,
            };
            rebroadcastCount += 1;
          }
        }
      } catch {
        // Non-fatal backfill error; will retry next tick
      }
    }
  }

  // =========================================================================
  // Phase B — New Autonomous Call Generation
  // =========================================================================
  let chosenAgentId = selectNextAgentId(arena, calibration, agentId);
  let shouldRunAgent = true;

  if (!forceNewCall) {
    const isOnCooldown = (id) => {
      const lastIso = calibration.agents?.[id]?.lastCallAt;
      if (!lastIso) return false;
      const lastMs = Date.parse(lastIso);
      return Number.isFinite(lastMs) && nowMs - lastMs < COOLDOWN_MS;
    };

    if (isOnCooldown(chosenAgentId)) {
      if (agentId) {
        shouldRunAgent = false;
        skippedReason = `COOLDOWN_ACTIVE:${chosenAgentId}`;
      } else {
        const alternative = AGENTS.find((a) => !isOnCooldown(a.id));
        if (alternative) {
          chosenAgentId = alternative.id;
        } else {
          shouldRunAgent = false;
          skippedReason = 'COOLDOWN_ACTIVE:ALL_AGENTS';
        }
      }
    }
  }

  if (shouldRunAgent) {
    const openSymbolsForAgent = new Set(
      calls
        .filter((c) => c && c.status === 'OPEN' && c.agentId === chosenAgentId && c.symbol)
        .map((c) => String(c.symbol).toUpperCase())
    );
    newCall = await runAgentPipeline({
      agentId: chosenAgentId,
      cgClient: client,
      jupiterQuoteFn,
      calibrationState: calibration,
      activeSymbols: openSymbolsForAgent,
      nowIso,
    });

    const usedIdx = AGENTS.findIndex((a) => a.id === chosenAgentId);
    if (usedIdx >= 0) {
      arena.nextAgentIndex = (usedIdx + 1) % AGENTS.length;
    }

    // =======================================================================
    // Phase C — Pre-Move Commit Stamping
    // =======================================================================
    let commitProof = {
      memoText: newCall.commitmentPayload,
      evidenceHash: newCall.evidenceHash,
      onchainStatus: 'UNSIGNED_LOCAL',
      network: 'solana-devnet',
      signature: null,
      explorerUrl: null,
      stampedAt: nowIso,
    };

    if (typeof stampMemoFn === 'function') {
      try {
        const stamped = await stampMemoFn({
          memoText: newCall.commitmentPayload,
          env,
          kind: 'COMMIT',
          callId: newCall.id,
        });
        if (stamped && typeof stamped === 'object') {
          commitProof = {
            memoText: newCall.commitmentPayload,
            evidenceHash: newCall.evidenceHash,
            ...stamped,
          };
          syncDevnetSignerMeta(arena, stamped);
        }
      } catch (err) {
        commitProof.onchainStatus = 'STAMP_ERROR';
        commitProof.error = err?.message || 'Commit memo stamp failed';
      }
    }

    newCall.commitProof = commitProof;
    calls.unshift(newCall);
    recordNewCallInCalibration(calibration, newCall);
  }

  // Trim stored calls before computing stored-window counters, while keeping monotonic totalCalls
  const trimmedCalls = calls.slice(0, BUDGET_LIMITS.maxCallsStored);
  const subrequestsUsed =
    (client.getSubrequestCount ? client.getSubrequestCount() : 0) - subrequestsBefore;

  arena.lastTickAt = nowIso;
  arena.totalTicks = (arena.totalTicks || 0) + 1;
  arena.totalCalls = Math.max(trimmedCalls.length, (arena.totalCalls || 0) + (newCall ? 1 : 0));
  arena.openCalls = trimmedCalls.filter((c) => c && c.status === 'OPEN').length;
  arena.resolvedCalls = trimmedCalls.filter((c) => c && c.status === 'RESOLVED').length;
  arena.onchainConfirmedCount = trimmedCalls.filter((c) => isConfirmedProof(c?.commitProof)).length;
  arena.signedPendingCount = trimmedCalls.filter((c) => isSignedPendingProof(c?.commitProof)).length;
  arena.dataTier = client.getTierMode ? client.getTierMode() : arena.dataTier || 'PUBLIC_FALLBACK';
  arena.budgetTelemetry = {
    ...(arena.budgetTelemetry || {}),
    lastTickSubrequests: subrequestsUsed,
    lastTickKvWrites: BUDGET_LIMITS.maxKvWritesPerTick,
    cronSchedule: BUDGET_LIMITS.cronSchedule,
    dailyKvWritesEstimate: BUDGET_LIMITS.dailyKvWritesEstimate,
    freeKvDailyLimit: BUDGET_LIMITS.freeKvDailyLimit,
    subrequestLimit: BUDGET_LIMITS.maxSubrequestsPerTick,
  };

  await store.saveTick({ arena, calls: trimmedCalls, calibration });

  const kvWritesUsed = (store.getWriteCount ? store.getWriteCount() : 0) - kvWritesBefore;
  const leaderboard = rankAgents(calibration);
  const heroCall = pickHeroCall(trimmedCalls);

  const openCalls = trimmedCalls.filter((c) => c && c.status !== 'RESOLVED' && !c.resolution);
  const allResolvedCalls = trimmedCalls.filter((c) => c && (c.status === 'RESOLVED' || Boolean(c.resolution)));

  const tickSummary = {
    tickAt: nowIso,
    totalTicks: arena.totalTicks,
    selectedAgentId: newCall ? newCall.agentId : null,
    newCallId: newCall ? newCall.id : null,
    resolvedCount: newlyResolvedCalls.length,
    resolvedIds: newlyResolvedCalls.map((c) => c.id),
    resolveErrors,
    rebroadcastCount,
    skippedReason,
    dataTier: arena.dataTier,
    subrequestsUsed,
    kvWritesUsed,
    withinBudget:
      subrequestsUsed <= BUDGET_LIMITS.maxSubrequestsPerTick &&
      kvWritesUsed <= BUDGET_LIMITS.maxKvWritesPerTick,
  };

  return {
    tickSummary,
    arena,
    calls: trimmedCalls,
    openCalls,
    calibration,
    leaderboard,
    newCall,
    newlyResolvedCalls,
    resolvedCalls: allResolvedCalls,
    heroCall,
  };
}
