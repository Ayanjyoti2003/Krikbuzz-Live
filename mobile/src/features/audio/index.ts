export {
  DEFAULT_SOUND_PREFERENCES,
  anchorSoundTracker,
  clampVolume,
  classifyBallSound,
  createSoundTracker,
  evaluateBallForSound,
  evaluateStatusForSound,
  shouldPlayAmbience,
  shouldPlaySfx,
  type CricketSoundKind,
  type SoundPreferences,
  type SoundTrackerState,
} from "./soundDedup";
export {
  SoundSettingsProvider,
  useSoundSettings,
  type SoundSettingsContextValue,
} from "./SoundSettingsContext";
export { useMatchAudio } from "./useMatchAudio";
