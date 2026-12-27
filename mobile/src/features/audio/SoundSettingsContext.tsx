import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import * as SecureStore from "expo-secure-store";
import {
  DEFAULT_SOUND_PREFERENCES,
  clampVolume,
  type SoundPreferences,
} from "./soundDedup";

const SOUND_PREFS_KEY = "krikbuzz_live_sound_prefs_v1";

export interface SoundSettingsContextValue {
  prefs: SoundPreferences;
  isLoaded: boolean;
  updatePrefs: (patch: Partial<SoundPreferences>) => void;
  resetPrefs: () => void;
}

const SoundSettingsContext = createContext<SoundSettingsContextValue | null>(null);

export function SoundSettingsProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [prefs, setPrefs] = useState<SoundPreferences>(DEFAULT_SOUND_PREFERENCES);
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const raw = await SecureStore.getItemAsync(SOUND_PREFS_KEY);
        if (!active || !raw) return;
        const parsed = JSON.parse(raw) as Partial<SoundPreferences>;
        setPrefs({
          masterEnabled:
            typeof parsed.masterEnabled === "boolean"
              ? parsed.masterEnabled
              : DEFAULT_SOUND_PREFERENCES.masterEnabled,
          sfxEnabled:
            typeof parsed.sfxEnabled === "boolean"
              ? parsed.sfxEnabled
              : DEFAULT_SOUND_PREFERENCES.sfxEnabled,
          crowdAmbienceEnabled:
            typeof parsed.crowdAmbienceEnabled === "boolean"
              ? parsed.crowdAmbienceEnabled
              : DEFAULT_SOUND_PREFERENCES.crowdAmbienceEnabled,
          hapticsEnabled:
            typeof parsed.hapticsEnabled === "boolean"
              ? parsed.hapticsEnabled
              : DEFAULT_SOUND_PREFERENCES.hapticsEnabled,
          sfxVolume:
            typeof parsed.sfxVolume === "number"
              ? clampVolume(parsed.sfxVolume)
              : DEFAULT_SOUND_PREFERENCES.sfxVolume,
          ambienceVolume:
            typeof parsed.ambienceVolume === "number"
              ? clampVolume(parsed.ambienceVolume)
              : DEFAULT_SOUND_PREFERENCES.ambienceVolume,
        });
      } catch {
        // Keep conservative defaults cleanly.
      } finally {
        if (active) setIsLoaded(true);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, []);

  const persist = useCallback((next: SoundPreferences) => {
    void SecureStore.setItemAsync(SOUND_PREFS_KEY, JSON.stringify(next)).catch(
      () => {
        // Non-fatal preference save failure.
      }
    );
  }, []);

  const updatePrefs = useCallback(
    (patch: Partial<SoundPreferences>) => {
      setPrefs((prev) => {
        const next: SoundPreferences = {
          ...prev,
          ...patch,
          sfxVolume:
            patch.sfxVolume !== undefined
              ? clampVolume(patch.sfxVolume)
              : prev.sfxVolume,
          ambienceVolume:
            patch.ambienceVolume !== undefined
              ? clampVolume(patch.ambienceVolume)
              : prev.ambienceVolume,
        };
        persist(next);
        return next;
      });
    },
    [persist]
  );

  const resetPrefs = useCallback(() => {
    setPrefs(DEFAULT_SOUND_PREFERENCES);
    persist(DEFAULT_SOUND_PREFERENCES);
  }, [persist]);

  const value = useMemo(
    () => ({ prefs, isLoaded, updatePrefs, resetPrefs }),
    [isLoaded, prefs, resetPrefs, updatePrefs]
  );

  return (
    <SoundSettingsContext.Provider value={value}>
      {children}
    </SoundSettingsContext.Provider>
  );
}

export function useSoundSettings(): SoundSettingsContextValue {
  const ctx = useContext(SoundSettingsContext);
  if (!ctx) {
    throw new Error("useSoundSettings must be used inside <SoundSettingsProvider>");
  }
  return ctx;
}
