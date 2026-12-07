/**
 * ProofCall Aggregate KV Store (Strictly 3 KV Keys: state:arena, state:calls, state:calibration)
 * Enforces <= 3 KV writes per Cron tick and clean in-memory fallback for local Node tests.
 */
import {
  AGENTS,
  BUDGET_LIMITS,
  KV_KEYS,
  createInitialArenaState,
  createInitialCalibrationState,
} from '../contracts/schema.mjs';

const ALLOWED_KEYS = new Set(Object.values(KV_KEYS));

function deepClone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export function createKvStore(kvBinding = null) {
  const memoryMap = new Map();
  let writeCount = 0;

  function getWriteCount() {
    return writeCount;
  }

  function resetWriteCount() {
    writeCount = 0;
  }

  async function readKey(key) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new Error(`Disallowed KV key access: ${key}`);
    }
    if (kvBinding && typeof kvBinding.get === 'function') {
      const raw = await kvBinding.get(key, 'json');
      if (typeof raw === 'string') {
        try {
          return JSON.parse(raw);
        } catch {
          return null;
        }
      }
      return raw ?? null;
    }
    if (!memoryMap.has(key)) return null;
    return deepClone(memoryMap.get(key));
  }

  async function writeKey(key, value) {
    if (!ALLOWED_KEYS.has(key)) {
      throw new Error(`Disallowed KV key write: ${key}`);
    }
    const serialized = JSON.stringify(value);
    if (kvBinding && typeof kvBinding.put === 'function') {
      await kvBinding.put(key, serialized);
    } else {
      memoryMap.set(key, JSON.parse(serialized));
    }
    writeCount += 1;
  }

  async function loadAll() {
    const [rawArena, rawCalls, rawCalibration] = await Promise.all([
      readKey(KV_KEYS.ARENA),
      readKey(KV_KEYS.CALLS),
      readKey(KV_KEYS.CALIBRATION),
    ]);

    const arena =
      rawArena && typeof rawArena === 'object' ? rawArena : createInitialArenaState();
    const calls = Array.isArray(rawCalls) ? rawCalls : [];

    const initialCal = createInitialCalibrationState();
    let calibration;
    if (rawCalibration && typeof rawCalibration === 'object' && rawCalibration.agents) {
      calibration = rawCalibration;
      for (const agent of AGENTS) {
        if (!calibration.agents[agent.id]) {
          calibration.agents[agent.id] = initialCal.agents[agent.id];
        }
      }
    } else {
      calibration = initialCal;
    }

    return { arena, calls, calibration };
  }

  async function saveTick({ arena, calls, calibration }) {
    const trimmedCalls = Array.isArray(calls)
      ? calls.slice(0, BUDGET_LIMITS.maxCallsStored)
      : [];

    await Promise.all([
      writeKey(KV_KEYS.ARENA, arena),
      writeKey(KV_KEYS.CALLS, trimmedCalls),
      writeKey(KV_KEYS.CALIBRATION, calibration),
    ]);

    return {
      writes: 3,
      callsStored: trimmedCalls.length,
    };
  }

  async function recordCrowdAction(callId, side, amountUsd = 0) {
    const rawCalls = await readKey(KV_KEYS.CALLS);
    const calls = Array.isArray(rawCalls) ? rawCalls : [];
    const target = calls.find((c) => c && c.id === callId);
    if (!target) {
      return null;
    }

    const normalizedSide = String(side || '').trim().toUpperCase();
    if (normalizedSide !== 'BACK' && normalizedSide !== 'FADE') {
      throw new Error(`Invalid crowd action side: ${side}`);
    }

    if (!target.crowd || typeof target.crowd !== 'object') {
      target.crowd = {
        backs: 0,
        fades: 0,
        backVolumeUsd: 0,
        fadeCount: 0,
        lastActionAt: null,
      };
    }

    const numericUsd = Math.max(0, Number(amountUsd) || 0);
    if (normalizedSide === 'BACK') {
      target.crowd.backs = (target.crowd.backs || 0) + 1;
      target.crowd.backVolumeUsd = Number(
        ((target.crowd.backVolumeUsd || 0) + numericUsd).toFixed(2)
      );
    } else {
      target.crowd.fades = (target.crowd.fades || 0) + 1;
      target.crowd.fadeCount = (target.crowd.fadeCount || 0) + 1;
    }
    target.crowd.lastActionAt = new Date().toISOString();

    await writeKey(KV_KEYS.CALLS, calls.slice(0, BUDGET_LIMITS.maxCallsStored));
    return deepClone(target);
  }

  return {
    loadAll,
    saveTick,
    recordCrowdAction,
    getWriteCount,
    resetWriteCount,
  };
}
