import { proofPrice } from '../contracts/schema.mjs';
/**
 * ProofCall Brier Score & Exponential Moving Average (EMA) Calibration Engine
 * Pure deterministic scoring with bounded agent weights [0.15, 0.65].
 */
import {
  AGENTS,
  AGENT_MAP,
  createInitialCalibrationState,
} from '../contracts/schema.mjs';

function clamp(min, max, value) {
  return Math.min(max, Math.max(min, value));
}

export function computeBrierScore(probability, outcomeBinary) {
  const rawP = Number(probability);
  const p = clamp(0, 1, Number.isFinite(rawP) ? rawP : 0.5);
  const y = Number(outcomeBinary) ? 1 : 0;
  return Number(((p - y) ** 2).toFixed(6));
}

export function updateEmaWeight(
  currentWeight,
  brierScore,
  eta = 0.35,
  minW = 0.15,
  maxW = 0.65
) {
  const w = Number.isFinite(Number(currentWeight)) ? Number(currentWeight) : 0.33;
  const b = clamp(0, 1, Number(brierScore));
  const next = w * Math.exp(-eta * (b - 0.25));
  return Number(clamp(minW, maxW, next).toFixed(6));
}

export function gradeCallAgainstPrice(call, exitPriceUsd, ohlcvMeta = {}) {
  const entry = Number(call?.entryPriceUsd);
  const exit = Number(exitPriceUsd);
  if (!Number.isFinite(entry) || entry <= 0) {
    throw new Error('Cannot grade call: invalid entryPriceUsd');
  }
  if (!Number.isFinite(exit) || exit <= 0) {
    throw new Error('Cannot grade call: invalid exitPriceUsd');
  }

  if (!['LONG', 'SHORT'].includes(call.direction)) throw new Error('Cannot grade call: invalid direction');
  if (!Number.isFinite(call.confidence) || call.confidence < 0 || call.confidence > 1) {
    throw new Error('Cannot grade call: invalid confidence');
  }
  const returnBps = Math.round(((exit - entry) / entry) * 10000);
  const isLong = call.direction === 'LONG';
  const isWin = isLong ? exit > entry : exit < entry;
  const outcome = isWin ? 'WIN' : 'LOSS';
  const outcomeBinary = isWin ? 1 : 0;
  const brierScore = computeBrierScore(call.confidence, outcomeBinary);
  const resolvedAt = ohlcvMeta.resolvedAt || new Date().toISOString();

  return {
    exitPriceUsd: proofPrice(exit),
    returnBps,
    directionalReturnBps: isLong ? returnBps : -returnBps,
    outcome,
    outcomeBinary,
    brierScore,
    resolvedAt,
    ohlcvSource: ohlcvMeta.ohlcvSource || 'geckoterminal-ohlcv-1m',
    ohlcvCandleTimestamp:
      ohlcvMeta.ohlcvCandleTimestamp ?? ohlcvMeta.candleTimestampSec ?? null,
    poolAddress: ohlcvMeta.poolAddress || call.poolAddress || null,
  };
}

function ensureCalibrationAgent(calibrationState, agentId) {
  if (!calibrationState.agents) {
    calibrationState.agents = createInitialCalibrationState().agents;
  }
  if (!calibrationState.agents[agentId]) {
    const meta = AGENT_MAP[agentId] || {
      id: agentId,
      name: agentId,
      shortName: agentId.slice(0, 12),
      strategy: '',
      horizonMinutes: 60,
      initialWeight: 0.33,
      accent: '#94A3B8',
    };
    calibrationState.agents[agentId] = {
      agentId: meta.id,
      name: meta.name,
      shortName: meta.shortName,
      strategy: meta.strategy,
      horizonMinutes: meta.horizonMinutes,
      accent: meta.accent,
      weight: meta.initialWeight,
      totalCalls: 0,
      openCalls: 0,
      resolvedCalls: 0,
      wins: 0,
      losses: 0,
      winRate: null,
      avgBrier: null,
      brierSum: 0,
      lastCallAt: null,
      lastResolvedAt: null,
      emaHistory: [
        { ts: new Date().toISOString(), weight: meta.initialWeight, avgBrier: null },
      ],
    };
  }
  return calibrationState.agents[agentId];
}

export function applyResolutionToCalibration(calibrationState, call, resolution) {
  const agent = ensureCalibrationAgent(calibrationState, call.agentId);
  const eta = Number.isFinite(Number(calibrationState.eta)) ? Number(calibrationState.eta) : 0.35;
  const minW = Number.isFinite(Number(calibrationState.minWeight)) ? Number(calibrationState.minWeight) : 0.15;
  const maxW = Number.isFinite(Number(calibrationState.maxWeight)) ? Number(calibrationState.maxWeight) : 0.65;

  agent.resolvedCalls = (agent.resolvedCalls || 0) + 1;
  agent.openCalls = Math.max(0, (agent.openCalls || 0) - 1);
  if (resolution.outcome === 'WIN') {
    agent.wins = (agent.wins || 0) + 1;
  } else {
    agent.losses = (agent.losses || 0) + 1;
  }
  agent.winRate = Number((agent.wins / agent.resolvedCalls).toFixed(4));
  agent.brierSum = Number(((agent.brierSum || 0) + resolution.brierScore).toFixed(6));
  agent.avgBrier = Number((agent.brierSum / agent.resolvedCalls).toFixed(6));
  agent.weight = updateEmaWeight(agent.weight, resolution.brierScore, eta, minW, maxW);
  agent.lastResolvedAt = resolution.resolvedAt || new Date().toISOString();

  if (!Array.isArray(agent.emaHistory)) {
    agent.emaHistory = [];
  }
  agent.emaHistory.push({
    ts: agent.lastResolvedAt,
    weight: agent.weight,
    avgBrier: agent.avgBrier,
    brierScore: resolution.brierScore,
    callId: call.id,
    outcome: resolution.outcome,
  });
  if (agent.emaHistory.length > 24) {
    agent.emaHistory = agent.emaHistory.slice(-24);
  }

  calibrationState.updatedAt = agent.lastResolvedAt;
  return calibrationState;
}

export function recordNewCallInCalibration(calibrationState, call) {
  const agent = ensureCalibrationAgent(calibrationState, call.agentId);
  agent.totalCalls = (agent.totalCalls || 0) + 1;
  agent.openCalls = (agent.openCalls || 0) + 1;
  agent.lastCallAt = call.createdAt || new Date().toISOString();
  calibrationState.updatedAt = agent.lastCallAt;
  return calibrationState;
}

function allocateNormalizedWeightPcts(entries, totalWeight) {
  if (!Array.isArray(entries) || entries.length === 0) return [];
  const safeTotal = Number(totalWeight) > 0 ? Number(totalWeight) : 0;
  if (safeTotal <= 0) {
    const base = Math.floor(100 / entries.length);
    const rem = 100 - base * entries.length;
    return entries.map((_, idx) => base + (idx < rem ? 1 : 0));
  }
  const exact = entries.map((e) => ((Number(e.weight) || 0) / safeTotal) * 100);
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

export function rankAgents(calibrationState) {
  const agentsMap = calibrationState?.agents || createInitialCalibrationState().agents;
  const orderIndex = new Map(AGENTS.map((a, idx) => [a.id, idx]));

  const entries = Object.values(agentsMap).map((a) => ({ ...a }));
  const totalWeight = entries.reduce((sum, a) => sum + (Number(a.weight) || 0), 0) || 1;

  entries.sort((a, b) => {
    const aResolved = (a.resolvedCalls || 0) > 0;
    const bResolved = (b.resolvedCalls || 0) > 0;
    if (aResolved !== bResolved) return aResolved ? -1 : 1;

    if (aResolved && bResolved) {
      const aBrier = Number.isFinite(a.avgBrier) ? a.avgBrier : 1;
      const bBrier = Number.isFinite(b.avgBrier) ? b.avgBrier : 1;
      if (aBrier !== bBrier) return aBrier - bBrier;
    }

    const wDiff = (Number(b.weight) || 0) - (Number(a.weight) || 0);
    if (wDiff !== 0) return wDiff;

    const cDiff = (b.totalCalls || 0) - (a.totalCalls || 0);
    if (cDiff !== 0) return cDiff;

    return (orderIndex.get(a.agentId) ?? 99) - (orderIndex.get(b.agentId) ?? 99);
  });

  const weightPcts = allocateNormalizedWeightPcts(entries, totalWeight);

  return entries.map((entry, idx) => ({
    ...entry,
    rank: idx + 1,
    weightShare: Number(((Number(entry.weight) || 0) / totalWeight).toFixed(4)),
    weightPct: weightPcts[idx],
  }));
}
