import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { router } from "expo-router";
import * as SecureStore from "expo-secure-store";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_PREFS_STORAGE_KEY,
  extractMatchIdFromNotificationData,
  parseStoredNotificationPrefs,
  type NotificationPermissionState,
  type NotificationPreferences,
  type NotificationRegistrationResult,
  type NotificationRegistrationStatus,
} from "./notificationCore";
import {
  configureForegroundNotificationHandler,
  getCurrentNotificationPermission,
  registerDeviceForMatchNotifications,
  subscribeToNotifications,
} from "./notificationService";

export type NotificationUiStatus =
  | "idle"
  | "disabled"
  | "enabling"
  | NotificationRegistrationStatus;

export interface NotificationSettingsContextValue {
  enabled: boolean;
  permission: NotificationPermissionState;
  permissionRequested: boolean;
  status: NotificationUiStatus;
  statusMessage: string | null;
  hasPushToken: boolean;
  isBusy: boolean;
  isLoaded: boolean;
  enableMatchNotifications: () => Promise<NotificationRegistrationResult>;
  disableMatchNotifications: () => void;
}

const NotificationSettingsContext =
  createContext<NotificationSettingsContextValue | null>(null);

export function NotificationSettingsProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [prefs, setPrefs] = useState<NotificationPreferences>(
    DEFAULT_NOTIFICATION_PREFERENCES
  );
  const [permission, setPermission] =
    useState<NotificationPermissionState>("undetermined");
  const [status, setStatus] = useState<NotificationUiStatus>("idle");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [hasPushToken, setHasPushToken] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);

  // Kept in memory only; never logged or displayed.
  const pushTokenRef = useRef<string | null>(null);
  const enabledRef = useRef(prefs.enabled);
  const syncedOnMountRef = useRef(false);

  useEffect(() => {
    enabledRef.current = prefs.enabled;
  }, [prefs.enabled]);

  const persistPrefs = useCallback((next: NotificationPreferences) => {
    void SecureStore.setItemAsync(
      NOTIFICATION_PREFS_STORAGE_KEY,
      JSON.stringify(next)
    ).catch(() => {
      // Non-fatal preference persistence failure.
    });
  }, []);

  // Configure foreground behavior and notification listeners once per app mount.
  useEffect(() => {
    configureForegroundNotificationHandler(() => enabledRef.current);

    const unsubscribe = subscribeToNotifications({
      onReceived: () => {
        // Foreground display behavior is controlled by the notification handler above.
      },
      onResponse: (payload) => {
        const matchId = extractMatchIdFromNotificationData(payload.data);
        if (!matchId) return;
        try {
          router.push({
            pathname: "/match/[id]",
            params: { id: matchId },
          });
        } catch {
          // Ignore navigation errors if the router is not ready yet.
        }
      },
    });

    return () => {
      unsubscribe();
    };
  }, []);

  // Load saved preference and check permission once without prompting.
  useEffect(() => {
    let active = true;

    async function hydrate() {
      let loadedPrefs = DEFAULT_NOTIFICATION_PREFERENCES;
      try {
        const raw = await SecureStore.getItemAsync(
          NOTIFICATION_PREFS_STORAGE_KEY
        );
        loadedPrefs = parseStoredNotificationPrefs(raw);
      } catch {
        loadedPrefs = DEFAULT_NOTIFICATION_PREFERENCES;
      }

      if (!active) return;
      setPrefs(loadedPrefs);
      enabledRef.current = loadedPrefs.enabled;

      const currentPerm = await getCurrentNotificationPermission();
      if (!active) return;
      setPermission(currentPerm.status);

      if (loadedPrefs.enabled && !syncedOnMountRef.current) {
        syncedOnMountRef.current = true;
        if (currentPerm.status === "granted") {
          const result = await registerDeviceForMatchNotifications({
            requestPermission: false,
          });
          if (!active) return;
          pushTokenRef.current = result.token;
          setHasPushToken(Boolean(result.token));
          setPermission(result.permission);
          setStatus(result.status);
          setStatusMessage(result.message);
        } else {
          setStatus("permission_denied");
          setStatusMessage(
            "Notification permission is off. Re-enable it in settings or Android Settings."
          );
        }
      } else {
        setStatus("disabled");
      }

      if (active) setIsLoaded(true);
    }

    void hydrate();
    return () => {
      active = false;
    };
  }, []);

  const enableMatchNotifications = useCallback(async () => {
    setIsBusy(true);
    setStatus("enabling");
    setStatusMessage(null);

    try {
      const result = await registerDeviceForMatchNotifications({
        requestPermission: true,
      });

      setPermission(result.permission);
      setStatus(result.status);
      setStatusMessage(result.message);

      const nextPermissionRequested =
        prefs.permissionRequested || result.didRequestPermission;

      if (result.status === "registered" && result.token) {
        pushTokenRef.current = result.token;
        setHasPushToken(true);
        const nextPrefs: NotificationPreferences = {
          enabled: true,
          permissionRequested: nextPermissionRequested,
        };
        setPrefs(nextPrefs);
        enabledRef.current = true;
        persistPrefs(nextPrefs);
      } else {
        pushTokenRef.current = null;
        setHasPushToken(false);
        const nextPrefs: NotificationPreferences = {
          enabled: false,
          permissionRequested: nextPermissionRequested,
        };
        setPrefs(nextPrefs);
        enabledRef.current = false;
        persistPrefs(nextPrefs);
      }

      return result;
    } finally {
      setIsBusy(false);
    }
  }, [persistPrefs, prefs.permissionRequested]);

  const disableMatchNotifications = useCallback(() => {
    pushTokenRef.current = null;
    setHasPushToken(false);
    setStatus("disabled");
    setStatusMessage(null);
    setPrefs((prev) => {
      const next: NotificationPreferences = {
        enabled: false,
        permissionRequested: prev.permissionRequested,
      };
      enabledRef.current = false;
      persistPrefs(next);
      return next;
    });
  }, [persistPrefs]);

  const value = useMemo<NotificationSettingsContextValue>(
    () => ({
      enabled: prefs.enabled,
      permission,
      permissionRequested: prefs.permissionRequested,
      status,
      statusMessage,
      hasPushToken,
      isBusy,
      isLoaded,
      enableMatchNotifications,
      disableMatchNotifications,
    }),
    [
      disableMatchNotifications,
      enableMatchNotifications,
      hasPushToken,
      isBusy,
      isLoaded,
      permission,
      prefs.enabled,
      prefs.permissionRequested,
      status,
      statusMessage,
    ]
  );

  return (
    <NotificationSettingsContext.Provider value={value}>
      {children}
    </NotificationSettingsContext.Provider>
  );
}

export function useNotificationSettings(): NotificationSettingsContextValue {
  const ctx = useContext(NotificationSettingsContext);
  if (!ctx) {
    throw new Error(
      "useNotificationSettings must be used inside <NotificationSettingsProvider>"
    );
  }
  return ctx;
}
