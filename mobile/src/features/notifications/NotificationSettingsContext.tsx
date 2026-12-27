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

import { useMobileAuth } from "@/features/auth";
import { apiClient } from "@/services/api";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_PREFS_STORAGE_KEY,
  buildPushSyncKey,
  extractMatchIdFromNotificationData,
  parseStoredNotificationPrefs,
  shouldSyncPushToken,
  type NotificationPermissionState,
  type NotificationPreferences,
  type NotificationRegistrationResult,
  type NotificationRegistrationStatus,
} from "./notificationCore";
import {
  configureForegroundNotificationHandler,
  getCurrentNotificationPermission,
  getPushPlatform,
  registerDeviceForMatchNotifications,
  subscribeToNotifications,
  subscribeToPushTokenRefresh,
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
  isSyncedWithBackend: boolean;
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
  const { user, token: authToken, isHydrated: isAuthHydrated } = useMobileAuth();

  const [prefs, setPrefs] = useState<NotificationPreferences>(
    DEFAULT_NOTIFICATION_PREFERENCES
  );
  const [permission, setPermission] =
    useState<NotificationPermissionState>("undetermined");
  const [status, setStatus] = useState<NotificationUiStatus>("idle");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [hasPushToken, setHasPushToken] = useState(false);
  const [isSyncedWithBackend, setIsSyncedWithBackend] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);

  // Kept in memory only; never logged or displayed.
  const pushTokenRef = useRef<string | null>(null);
  const enabledRef = useRef(prefs.enabled);
  const syncedOnMountRef = useRef(false);
  const lastBackendSyncKeyRef = useRef<string | null>(null);
  const prevAuthTokenRef = useRef<string | null>(null);
  const authUserIdRef = useRef<string | null>(null);
  const authTokenRef = useRef<string | null>(null);

  useEffect(() => {
    enabledRef.current = prefs.enabled;
  }, [prefs.enabled]);

  useEffect(() => {
    authUserIdRef.current = user?.id ?? null;
    authTokenRef.current = authToken ?? null;
  }, [authToken, user?.id]);

  const persistPrefs = useCallback((next: NotificationPreferences) => {
    void SecureStore.setItemAsync(
      NOTIFICATION_PREFS_STORAGE_KEY,
      JSON.stringify(next)
    ).catch(() => {
      // Non-fatal preference persistence failure.
    });
  }, []);

  const syncTokenToBackend = useCallback(
    async (
      userId: string,
      jwtToken: string,
      expoPushToken: string,
      enabled: boolean
    ): Promise<boolean> => {
      const platform = getPushPlatform();
      if (!platform) return false;
      const tuple = { userId, token: expoPushToken, enabled };
      if (!shouldSyncPushToken(lastBackendSyncKeyRef.current, tuple)) {
        return true;
      }
      try {
        await apiClient.registerPushToken(
          { token: expoPushToken, platform, enabled },
          jwtToken
        );
        lastBackendSyncKeyRef.current = buildPushSyncKey(tuple);
        setIsSyncedWithBackend(true);
        return true;
      } catch {
        setIsSyncedWithBackend(false);
        return false;
      }
    },
    []
  );

  // Configure foreground behavior and listeners once per app mount.
  useEffect(() => {
    configureForegroundNotificationHandler(() => enabledRef.current);

    const unsubscribeNotifications = subscribeToNotifications({
      onReceived: () => {
        // Foreground presentation is handled by setNotificationHandler above.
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

    const unsubscribeTokenRefresh = subscribeToPushTokenRefresh(() => {
      if (!enabledRef.current) return;
      void (async () => {
        const result = await registerDeviceForMatchNotifications({
          requestPermission: false,
        });
        if (result.status !== "registered" || !result.token) return;
        pushTokenRef.current = result.token;
        setHasPushToken(true);
        lastBackendSyncKeyRef.current = null;

        const currentUserId = authUserIdRef.current;
        const currentJwt = authTokenRef.current;
        if (currentUserId && currentJwt) {
          await syncTokenToBackend(
            currentUserId,
            currentJwt,
            result.token,
            enabledRef.current
          );
        }
      })();
    });

    return () => {
      unsubscribeNotifications();
      unsubscribeTokenRefresh();
    };
  }, [syncTokenToBackend]);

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
          setStatusMessage(
            result.status === "registered"
              ? "Enabled on this device."
              : result.message
          );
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

  // Keep backend registration aligned with authentication transitions.
  useEffect(() => {
    if (!isAuthHydrated) return;

    const prevToken = prevAuthTokenRef.current;
    prevAuthTokenRef.current = authToken;

    // On sign-out, remove the device token from the previous account (best effort).
    if (prevToken && !authToken) {
      lastBackendSyncKeyRef.current = null;
      setIsSyncedWithBackend(false);
      const deviceToken = pushTokenRef.current;
      if (deviceToken) {
        void apiClient.removePushToken(deviceToken, prevToken).catch(() => {
          // Non-fatal cleanup error; never blocks sign-out.
        });
      }
      return;
    }

    // When signed in with an enabled device token, register/sync once.
    if (user?.id && authToken && isLoaded && prefs.enabled && pushTokenRef.current) {
      void (async () => {
        const synced = await syncTokenToBackend(
          user.id,
          authToken,
          pushTokenRef.current!,
          true
        );
        if (synced) {
          setStatusMessage(
            "Enabled for your account (wickets, innings breaks, and match results)."
          );
        }
      })();
    } else if (user?.id && authToken && isLoaded && prefs.enabled && !pushTokenRef.current && permission === "granted") {
      void (async () => {
        const result = await registerDeviceForMatchNotifications({
          requestPermission: false,
        });
        if (result.status !== "registered" || !result.token) return;
        pushTokenRef.current = result.token;
        setHasPushToken(true);
        const synced = await syncTokenToBackend(
          user.id,
          authToken,
          result.token,
          true
        );
        if (synced) {
          setStatusMessage(
            "Enabled for your account (wickets, innings breaks, and match results)."
          );
        }
      })();
    } else if (!authToken && prefs.enabled && hasPushToken) {
      setIsSyncedWithBackend(false);
      setStatusMessage(
        "Enabled on this device. Sign in to receive live match alerts."
      );
    }
  }, [
    authToken,
    hasPushToken,
    isAuthHydrated,
    isLoaded,
    permission,
    prefs.enabled,
    syncTokenToBackend,
    user?.id,
  ]);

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

        if (user?.id && authToken) {
          const synced = await syncTokenToBackend(
            user.id,
            authToken,
            result.token,
            true
          );
          setStatusMessage(
            synced
              ? "Enabled for your account (wickets, innings breaks, and match results)."
              : "Enabled on this device, but server sync failed. We'll retry automatically."
          );
        } else {
          setIsSyncedWithBackend(false);
          setStatusMessage(
            "Enabled on this device. Sign in to receive live match alerts."
          );
        }
      } else {
        pushTokenRef.current = null;
        setHasPushToken(false);
        setIsSyncedWithBackend(false);
        const nextPrefs: NotificationPreferences = {
          enabled: false,
          permissionRequested: nextPermissionRequested,
        };
        setPrefs(nextPrefs);
        enabledRef.current = false;
        persistPrefs(nextPrefs);
        setStatusMessage(result.message);
      }

      return result;
    } finally {
      setIsBusy(false);
    }
  }, [authToken, persistPrefs, prefs.permissionRequested, syncTokenToBackend, user?.id]);

  const disableMatchNotifications = useCallback(() => {
    setStatus("disabled");
    setStatusMessage(null);
    setIsSyncedWithBackend(false);
    lastBackendSyncKeyRef.current = null;
    setPrefs((prev) => {
      const next: NotificationPreferences = {
        enabled: false,
        permissionRequested: prev.permissionRequested,
      };
      enabledRef.current = false;
      persistPrefs(next);
      return next;
    });

    if (authToken) {
      void apiClient.updatePushPreferences(false, authToken).catch(() => {
        // Non-fatal preference sync failure.
      });
    }
  }, [authToken, persistPrefs]);

  const value = useMemo<NotificationSettingsContextValue>(
    () => ({
      enabled: prefs.enabled,
      permission,
      permissionRequested: prefs.permissionRequested,
      status,
      statusMessage,
      hasPushToken,
      isSyncedWithBackend,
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
      isSyncedWithBackend,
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
