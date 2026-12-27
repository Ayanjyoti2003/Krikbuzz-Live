import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { setAudioModeAsync, useAudioPlayer, type AudioPlayer } from "expo-audio";
import * as Haptics from "expo-haptics";
import type { BallResponse, MatchResponse } from "@krikbuzz/shared/types/match";

import { useSoundSettings } from "./SoundSettingsContext";
import {
  anchorSoundTracker,
  createSoundTracker,
  evaluateBallForSound,
  evaluateStatusForSound,
  shouldPlayAmbience,
  shouldPlaySfx,
  type CricketSoundKind,
  type SoundTrackerState,
} from "./soundDedup";

const FOUR_SOUND = require("../../../assets/sounds/four.wav");
const SIX_SOUND = require("../../../assets/sounds/six.wav");
const WICKET_SOUND = require("../../../assets/sounds/wicket.wav");
const MILESTONE_SOUND = require("../../../assets/sounds/milestone.wav");
const CROWD_AMBIENCE = require("../../../assets/sounds/crowd_ambience.wav");

/**
 * Match-scoped optional cricket sound & haptic controller.
 * - Anchors sequence baseline on initial REST load (never replays history).
 * - Deduplicates every event key and suppresses sounds during replay/recovery.
 * - Automatically pauses crowd ambience on backgrounding or unmount.
 * - Wraps every playback call safely so audio never blocks the live engine.
 */
export function useMatchAudio() {
  const { prefs } = useSoundSettings();
  const [isAppActive, setIsAppActive] = useState(
    (AppState.currentState ?? "active") === "active"
  );

  const fourPlayer = useAudioPlayer(FOUR_SOUND);
  const sixPlayer = useAudioPlayer(SIX_SOUND);
  const wicketPlayer = useAudioPlayer(WICKET_SOUND);
  const milestonePlayer = useAudioPlayer(MILESTONE_SOUND);
  const crowdPlayer = useAudioPlayer(CROWD_AMBIENCE);

  const trackerRef = useRef<SoundTrackerState>(createSoundTracker());
  const prefsRef = useRef(prefs);

  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);

  // Respect device silent mode on iOS & duck smoothly on Android.
  useEffect(() => {
    void setAudioModeAsync({
      playsInSilentMode: false,
      interruptionMode: "mixWithOthers",
      shouldPlayInBackground: false,
    }).catch(() => {
      // Non-fatal audio mode setup error.
    });
  }, []);

  // Track foreground state so crowd ambience stops immediately in background.
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      setIsAppActive(next === "active");
    });
    return () => {
      sub.remove();
    };
  }, []);

  // Sync crowd ambience loop lifecycle (opt-in only, pauses on unmount/background).
  useEffect(() => {
    try {
      crowdPlayer.loop = true;
      crowdPlayer.volume = prefs.ambienceVolume;
      if (shouldPlayAmbience(prefs, true, isAppActive)) {
        crowdPlayer.play();
      } else {
        crowdPlayer.pause();
      }
    } catch {
      // Non-fatal playback failure.
    }
  }, [crowdPlayer, isAppActive, prefs]);

  useEffect(() => {
    return () => {
      try {
        crowdPlayer.pause();
      } catch {
        // Ignore teardown errors.
      }
    };
  }, [crowdPlayer]);

  const playSoundKind = useCallback(
    (kind: CricketSoundKind) => {
      const currentPrefs = prefsRef.current;
      if (currentPrefs.masterEnabled && currentPrefs.hapticsEnabled) {
        if (kind === "wicket") {
          void Haptics.notificationAsync(
            Haptics.NotificationFeedbackType.Warning
          ).catch(() => {});
        } else if (kind === "six" || kind === "match_won") {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(
            () => {}
          );
        } else if (kind === "four" || kind === "innings_complete") {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(
            () => {}
          );
        }
      }

      if (!shouldPlaySfx(currentPrefs)) return;

      let player: AudioPlayer;
      switch (kind) {
        case "four":
          player = fourPlayer;
          break;
        case "six":
          player = sixPlayer;
          break;
        case "wicket":
          player = wicketPlayer;
          break;
        case "innings_complete":
        case "match_won":
          player = milestonePlayer;
          break;
      }

      try {
        player.volume = currentPrefs.sfxVolume;
        void player.seekTo(0).catch(() => {});
        player.play();
      } catch {
        // Never allow sound errors to interfere with live score updates.
      }
    },
    [fourPlayer, milestonePlayer, sixPlayer, wicketPlayer]
  );

  const anchorInitialState = useCallback(
    (match: MatchResponse, lastContiguousSeq: number) => {
      trackerRef.current = anchorSoundTracker(
        trackerRef.current,
        match,
        lastContiguousSeq
      );
    },
    []
  );

  const handleLiveBall = useCallback(
    (ball: BallResponse, isLive: boolean) => {
      const res = evaluateBallForSound(trackerRef.current, ball, isLive);
      trackerRef.current = res.tracker;
      if (res.sound) {
        playSoundKind(res.sound);
      }
    },
    [playSoundKind]
  );

  const handleLiveStatus = useCallback(
    (match: MatchResponse, isLive: boolean) => {
      const res = evaluateStatusForSound(trackerRef.current, match, isLive);
      trackerRef.current = res.tracker;
      if (res.sound) {
        playSoundKind(res.sound);
      }
    },
    [playSoundKind]
  );

  const resetTracker = useCallback(() => {
    trackerRef.current = createSoundTracker();
  }, []);

  return {
    anchorInitialState,
    handleLiveBall,
    handleLiveStatus,
    resetTracker,
    previewSound: playSoundKind,
  };
}
