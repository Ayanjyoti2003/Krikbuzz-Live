export const MATCH_UPDATES_CHANNEL_ID = "match-updates";
export const MATCH_UPDATES_CHANNEL_NAME = "Match Updates";
export const NOTIFICATION_PREFS_STORAGE_KEY =
  "krikbuzz_live_notification_prefs_v1";

export type NotificationPermissionState =
  | "granted"
  | "denied"
  | "undetermined"
  | "unavailable";

export interface NotificationPermissionSnapshot {
  status: NotificationPermissionState;
  canAskAgain?: boolean;
}

export interface NotificationPreferences {
  enabled: boolean;
  permissionRequested: boolean;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  enabled: false,
  permissionRequested: false,
};

export type NotificationRegistrationStatus =
  | "registered"
  | "unsupported_platform"
  | "unsupported_device"
  | "missing_project_id"
  | "permission_denied"
  | "token_error";

export interface NotificationRegistrationResult {
  status: NotificationRegistrationStatus;
  token: string | null;
  permission: NotificationPermissionState;
  canAskAgain?: boolean;
  didRequestPermission: boolean;
  message: string;
}

export interface NotificationRegistrationOptions {
  requestPermission?: boolean;
}

export interface NotificationClientDeps {
  platformOS: string;
  isDevice: boolean;
  getProjectId: () => string | null;
  setAndroidChannel: (channelId: string) => Promise<void>;
  getPermissions: () => Promise<NotificationPermissionSnapshot>;
  requestPermissions: () => Promise<NotificationPermissionSnapshot>;
  getExpoPushToken: (projectId: string) => Promise<string>;
}

export interface NotificationSubscriptionLike {
  remove: () => void;
}

export interface NotificationReceivedPayload {
  title: string | null;
  body: string | null;
  data: Record<string, unknown> | null;
}

export interface NotificationTapPayload {
  data: Record<string, unknown> | null;
}

export interface NotificationListenerDeps {
  addReceivedListener: (
    listener: (payload: NotificationReceivedPayload) => void
  ) => NotificationSubscriptionLike;
  addResponseListener: (
    listener: (payload: NotificationTapPayload) => void
  ) => NotificationSubscriptionLike;
}

export interface NotificationBehaviorConfig {
  shouldShowBanner: boolean;
  shouldShowList: boolean;
  shouldPlaySound: boolean;
  shouldSetBadge: boolean;
}

interface ExpoConfigLike {
  extra?: {
    eas?: {
      projectId?: unknown;
    };
  };
}

interface EasConfigLike {
  projectId?: unknown;
}

const SAFE_MATCH_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export function normalizeNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Resolves the EAS projectId dynamically from Expo Constants metadata.
 * Never falls back to a hardcoded ID.
 */
export function resolveEasProjectId(
  expoConfig: ExpoConfigLike | null | undefined,
  easConfig: EasConfigLike | null | undefined
): string | null {
  const fromEasConfig = normalizeNonEmptyString(easConfig?.projectId);
  if (fromEasConfig) return fromEasConfig;
  return normalizeNonEmptyString(expoConfig?.extra?.eas?.projectId);
}

export function parseStoredNotificationPrefs(
  raw: string | null | undefined
): NotificationPreferences {
  if (!raw) return DEFAULT_NOTIFICATION_PREFERENCES;
  try {
    const parsed = JSON.parse(raw) as Partial<NotificationPreferences>;
    return {
      enabled:
        typeof parsed?.enabled === "boolean"
          ? parsed.enabled
          : DEFAULT_NOTIFICATION_PREFERENCES.enabled,
      permissionRequested:
        typeof parsed?.permissionRequested === "boolean"
          ? parsed.permissionRequested
          : DEFAULT_NOTIFICATION_PREFERENCES.permissionRequested,
    };
  } catch {
    return DEFAULT_NOTIFICATION_PREFERENCES;
  }
}

export function buildNotificationBehavior(
  enabled: boolean
): NotificationBehaviorConfig {
  return {
    shouldShowBanner: enabled,
    shouldShowList: enabled,
    shouldPlaySound: enabled,
    shouldSetBadge: false,
  };
}

export function extractMatchIdFromNotificationData(
  data: Record<string, unknown> | null | undefined
): string | null {
  if (!data || typeof data !== "object") return null;
  const candidate = normalizeNonEmptyString(data.matchId);
  if (!candidate || !SAFE_MATCH_ID_RE.test(candidate)) return null;
  return candidate;
}

export async function ensureMatchUpdatesChannel(
  deps: Pick<NotificationClientDeps, "platformOS" | "setAndroidChannel">
): Promise<boolean> {
  if (deps.platformOS !== "android") return false;
  await deps.setAndroidChannel(MATCH_UPDATES_CHANNEL_ID);
  return true;
}

/**
 * Registers this device for Expo remote push notifications without logging
 * tokens, secrets, or raw provider errors.
 */
export async function registerForMatchNotifications(
  deps: NotificationClientDeps,
  options: NotificationRegistrationOptions = {}
): Promise<NotificationRegistrationResult> {
  const allowPrompt = options.requestPermission !== false;

  if (deps.platformOS !== "android" && deps.platformOS !== "ios") {
    return {
      status: "unsupported_platform",
      token: null,
      permission: "unavailable",
      didRequestPermission: false,
      message: "Push notifications are only available on Android and iOS.",
    };
  }

  if (!deps.isDevice) {
    return {
      status: "unsupported_device",
      token: null,
      permission: "unavailable",
      didRequestPermission: false,
      message:
        "Push notifications require a physical device (not an emulator or simulator).",
    };
  }

  const projectId = normalizeNonEmptyString(deps.getProjectId());
  if (!projectId) {
    return {
      status: "missing_project_id",
      token: null,
      permission: "unavailable",
      didRequestPermission: false,
      message: "EAS project ID is missing from app configuration.",
    };
  }

  try {
    // On Android 13+, create the notification channel before requesting POST_NOTIFICATIONS.
    await ensureMatchUpdatesChannel(deps);
  } catch {
    return {
      status: "token_error",
      token: null,
      permission: "unavailable",
      didRequestPermission: false,
      message:
        "Unable to set up the Android notification channel. A development build may be required.",
    };
  }

  let existing: NotificationPermissionSnapshot;
  try {
    existing = await deps.getPermissions();
  } catch {
    return {
      status: "token_error",
      token: null,
      permission: "unavailable",
      didRequestPermission: false,
      message: "Unable to check notification permissions right now.",
    };
  }

  let permission: NotificationPermissionState = existing.status;
  let canAskAgain = existing.canAskAgain;
  let didRequestPermission = false;

  if (permission !== "granted") {
    if (!allowPrompt) {
      return {
        status: "permission_denied",
        token: null,
        permission,
        canAskAgain,
        didRequestPermission: false,
        message: "Notification permission is not currently granted.",
      };
    }

    if (permission === "denied" && canAskAgain === false) {
      return {
        status: "permission_denied",
        token: null,
        permission,
        canAskAgain: false,
        didRequestPermission: false,
        message:
          "Notifications are blocked in Android Settings. Enable them there to receive alerts.",
      };
    }

    try {
      didRequestPermission = true;
      const requested = await deps.requestPermissions();
      permission = requested.status;
      canAskAgain = requested.canAskAgain;
    } catch {
      return {
        status: "token_error",
        token: null,
        permission: "unavailable",
        didRequestPermission,
        message: "Unable to request notification permission right now.",
      };
    }

    if (permission !== "granted") {
      return {
        status: "permission_denied",
        token: null,
        permission,
        canAskAgain,
        didRequestPermission,
        message:
          canAskAgain === false
            ? "Notifications are blocked in Android Settings. Enable them there to receive alerts."
            : "Notification permission was declined.",
      };
    }
  }

  try {
    const token = normalizeNonEmptyString(
      await deps.getExpoPushToken(projectId)
    );
    if (!token) {
      return {
        status: "token_error",
        token: null,
        permission: "granted",
        canAskAgain,
        didRequestPermission,
        message: "Unable to retrieve a push notification token right now.",
      };
    }

    return {
      status: "registered",
      token,
      permission: "granted",
      canAskAgain,
      didRequestPermission,
      message:
        "Enabled on this device. Live push delivery will activate once backend dispatch is connected.",
    };
  } catch {
    return {
      status: "token_error",
      token: null,
      permission: "granted",
      canAskAgain,
      didRequestPermission,
      message:
        "Could not register for remote push notifications. Use an EAS development build on a physical device.",
    };
  }
}

export function attachNotificationListeners(
  deps: NotificationListenerDeps,
  handlers: {
    onReceived?: (payload: NotificationReceivedPayload) => void;
    onResponse?: (payload: NotificationTapPayload) => void;
  }
): () => void {
  const subscriptions: NotificationSubscriptionLike[] = [];

  if (handlers.onReceived) {
    subscriptions.push(deps.addReceivedListener(handlers.onReceived));
  }
  if (handlers.onResponse) {
    subscriptions.push(deps.addResponseListener(handlers.onResponse));
  }

  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    for (const sub of subscriptions) {
      try {
        sub.remove();
      } catch {
        // Ignore teardown errors during unmount.
      }
    }
  };
}

export interface PushSyncTuple {
  userId: string;
  token: string;
  enabled: boolean;
}

/**
 * Computes a stable deduplication key so identical token registrations are not
 * re-sent to the backend on every render or focus event.
 */
export function buildPushSyncKey(tuple: PushSyncTuple | null): string | null {
  if (!tuple) return null;
  const userId = normalizeNonEmptyString(tuple.userId);
  const token = normalizeNonEmptyString(tuple.token);
  if (!userId || !token) return null;
  return `${userId}:${tuple.enabled ? "1" : "0"}:${token}`;
}

export function shouldSyncPushToken(
  lastSyncedKey: string | null,
  next: PushSyncTuple | null
): boolean {
  const nextKey = buildPushSyncKey(next);
  if (!nextKey) return false;
  return nextKey !== lastSyncedKey;
}

export function attachPushTokenRefreshListener(
  addTokenListener: (cb: () => void) => NotificationSubscriptionLike,
  onRefresh: () => void
): () => void {
  const sub = addTokenListener(onRefresh);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    try {
      sub.remove();
    } catch {
      // Ignore teardown errors during unmount.
    }
  };
}
