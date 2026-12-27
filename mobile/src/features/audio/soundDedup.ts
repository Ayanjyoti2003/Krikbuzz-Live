// Pure, platform-independent audio event classifier and deduplication tracker.
// Ensures no historical sound bursts on initial hydration, reconnect replay,
// background recovery, or tab switching.

import type { BallResponse, MatchResponse, MatchStatus } from "@krikbuzz/shared/types/match";

export type CricketSoundKind =
  | "four"
  | "six"
  | "wicket"
  | "innings_complete"
  | "match_won";

export interface SoundPreferences {
  masterEnabled: boolean;
  sfxEnabled: boolean;
  crowdAmbienceEnabled: boolean;
  hapticsEnabled: boolean;
  sfxVolume: number; // 0..1
  ambienceVolume: number; // 0..1
}

export const DEFAULT_SOUND_PREFERENCES: SoundPreferences = {
  masterEnabled: true,
  sfxEnabled: true,
  crowdAmbienceEnabled: false, // Opt-in — never starts loud crowd audio on launch.
  hapticsEnabled: true,
  sfxVolume: 0.45,
  ambienceVolume: 0.15,
};

export interface SoundTrackerState {
  initialized: boolean;
  baselineSeq: number;
  lastCycle: number;
  lastStatus: MatchStatus | null;
  playedKeys: Set<string>;
}

export const MAX_PLAYED_SOUND_KEYS = 300;

export function createSoundTracker(): SoundTrackerState {
  return {
    initialized: false,
    baselineSeq: 0,
    lastCycle: 0,
    lastStatus: null,
    playedKeys: new Set(),
  };
}

/**
 * Anchor the tracker to the initial REST-hydrated match state so historical
 * deliveries already present on screen never play sounds.
 */
export function anchorSoundTracker(
  tracker: SoundTrackerState,
  match: MatchResponse,
  lastContiguousSeq: number
): SoundTrackerState {
  return {
    initialized: true,
    baselineSeq: Math.max(tracker.baselineSeq, match.last_seq, lastContiguousSeq),
    lastCycle: match.cycle_number,
    lastStatus: match.status,
    playedKeys: new Set(tracker.playedKeys),
  };
}

export function classifyBallSound(ball: BallResponse): CricketSoundKind | null {
  if (ball.is_wicket) return "wicket";
  if (ball.batter_runs === 6) return "six";
  if (ball.batter_runs === 4) return "four";
  return null;
}

function recordKey(set: Set<string>, key: string): Set<string> {
  const next = new Set(set);
  next.add(key);
  if (next.size > MAX_PLAYED_SOUND_KEYS) {
    const first = next.values().next().value;
    if (first !== undefined) next.delete(first);
  }
  return next;
}

export interface SoundEvaluation {
  tracker: SoundTrackerState;
  sound: CricketSoundKind | null;
  key: string | null;
}

/**
 * Decide whether a newly received live ball should trigger a sound effect.
 * Passing `isLive === false` (replay / gap recovery / foreground resume) updates
 * the high-water baseline WITHOUT triggering audio.
 */
export function evaluateBallForSound(
  tracker: SoundTrackerState,
  ball: BallResponse,
  isLive: boolean
): SoundEvaluation {
  if (!tracker.initialized) {
    return {
      tracker: {
        ...tracker,
        baselineSeq: Math.max(tracker.baselineSeq, ball.seq),
        lastCycle: Math.max(tracker.lastCycle, ball.cycle_number),
      },
      sound: null,
      key: null,
    };
  }

  // Always suppress sounds during replay, gap recovery, or sequences <= baseline.
  if (!isLive || ball.seq <= tracker.baselineSeq) {
    return {
      tracker: {
        ...tracker,
        baselineSeq: Math.max(tracker.baselineSeq, ball.seq),
        lastCycle: Math.max(tracker.lastCycle, ball.cycle_number),
      },
      sound: null,
      key: null,
    };
  }

  const kind = classifyBallSound(ball);
  const nextBaseline = Math.max(tracker.baselineSeq, ball.seq);
  if (!kind) {
    return {
      tracker: { ...tracker, baselineSeq: nextBaseline, lastCycle: ball.cycle_number },
      sound: null,
      key: null,
    };
  }

  const key = `ball:${ball.cycle_number}:${ball.seq}:${kind}`;
  if (tracker.playedKeys.has(key)) {
    return {
      tracker: { ...tracker, baselineSeq: nextBaseline, lastCycle: ball.cycle_number },
      sound: null,
      key: null,
    };
  }

  return {
    tracker: {
      ...tracker,
      baselineSeq: nextBaseline,
      lastCycle: ball.cycle_number,
      playedKeys: recordKey(tracker.playedKeys, key),
    },
    sound: kind,
    key,
  };
}

/**
 * Trigger restrained celebratory feedback only on live transitions into
 * `innings_break` or `completed` (never on initial hydration or duplicate events).
 */
export function evaluateStatusForSound(
  tracker: SoundTrackerState,
  match: MatchResponse,
  isLive: boolean
): SoundEvaluation {
  if (!tracker.initialized) {
    return {
      tracker: {
        ...tracker,
        lastCycle: match.cycle_number,
        lastStatus: match.status,
      },
      sound: null,
      key: null,
    };
  }

  const prevStatus = tracker.lastStatus;
  const prevCycle = tracker.lastCycle;
  const nextTrackerBase: SoundTrackerState = {
    ...tracker,
    lastCycle: Math.max(tracker.lastCycle, match.cycle_number),
    lastStatus: match.status,
  };

  if (!isLive || (match.status === prevStatus && match.cycle_number === prevCycle)) {
    return { tracker: nextTrackerBase, sound: null, key: null };
  }

  let kind: CricketSoundKind | null = null;
  if (match.status === "innings_break" && prevStatus === "live") {
    kind = "innings_complete";
  } else if (match.status === "completed" && prevStatus !== "completed") {
    kind = "match_won";
  }

  if (!kind) {
    return { tracker: nextTrackerBase, sound: null, key: null };
  }

  const key = `status:${match.cycle_number}:${kind}`;
  if (tracker.playedKeys.has(key)) {
    return { tracker: nextTrackerBase, sound: null, key: null };
  }

  return {
    tracker: {
      ...nextTrackerBase,
      playedKeys: recordKey(tracker.playedKeys, key),
    },
    sound: kind,
    key,
  };
}

export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, Math.round(value * 100) / 100));
}

export function shouldPlaySfx(prefs: SoundPreferences): boolean {
  return prefs.masterEnabled && prefs.sfxEnabled && prefs.sfxVolume > 0;
}

export function shouldPlayAmbience(
  prefs: SoundPreferences,
  isScreenActive: boolean,
  isAppActive: boolean
): boolean {
  return (
    prefs.masterEnabled &&
    prefs.crowdAmbienceEnabled &&
    prefs.ambienceVolume > 0 &&
    isScreenActive &&
    isAppActive
  );
}
