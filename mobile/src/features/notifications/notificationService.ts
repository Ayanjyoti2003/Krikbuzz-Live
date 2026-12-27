import Constants from "expo-constants";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import {
  MATCH_UPDATES_CHANNEL_ID,
  MATCH_UPDATES_CHANNEL_NAME,
  attachNotificationListeners,
  attachPushTokenRefreshListener,
  buildNotificationBehavior,
  registerForMatchNotifications,
  resolveEasProjectId,
  type NotificationClientDeps,
  type NotificationPermissionSnapshot,
  type NotificationPermissionState,
  type NotificationReceivedPayload,
  type NotificationRegistrationOptions,
  type NotificationRegistrationResult,
  type NotificationTapPayload,
} from "./notificationCore";

function toPermissionSnapshot(
  response: Notifications.NotificationPermissionsStatus
): NotificationPermissionSnapshot {
  const status: NotificationPermissionState =
    response.status === "granted" ||
    response.status === "denied" ||
    response.status === "undetermined"
      ? response.status
      : "unavailable";
  return {
    status,
    canAskAgain:
      typeof response.canAskAgain === "boolean"
        ? response.canAskAgain
        : undefined,
  };
}

function toDataRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function createRuntimeDeps(): NotificationClientDeps {
  return {
    platformOS: Platform.OS,
    isDevice: Device.isDevice,
    getProjectId: () =>
      resolveEasProjectId(Constants.expoConfig, Constants.easConfig),
    setAndroidChannel: async (channelId: string) => {
      await Notifications.setNotificationChannelAsync(channelId, {
        name:
          channelId === MATCH_UPDATES_CHANNEL_ID
            ? MATCH_UPDATES_CHANNEL_NAME
            : channelId,
        description: "Live wickets, innings updates, and match results.",
        importance: Notifications.AndroidImportance.HIGH,
        vibrationPattern: [0, 200, 120, 200],
        lightColor: "#183C32",
      });
    },
    getPermissions: async () =>
      toPermissionSnapshot(await Notifications.getPermissionsAsync()),
    requestPermissions: async () =>
      toPermissionSnapshot(await Notifications.requestPermissionsAsync()),
    getExpoPushToken: async (projectId: string) => {
      const response = await Notifications.getExpoPushTokenAsync({ projectId });
      return response.data;
    },
  };
}

export function configureForegroundNotificationHandler(
  isEnabled: () => boolean
): void {
  try {
    Notifications.setNotificationHandler({
      handleNotification: async () => buildNotificationBehavior(isEnabled()),
    });
  } catch {
    // Gracefully skip on unsupported runtimes (e.g., web or older Expo Go builds).
  }
}

export async function getCurrentNotificationPermission(): Promise<NotificationPermissionSnapshot> {
  if (Platform.OS !== "android" && Platform.OS !== "ios") {
    return { status: "unavailable" };
  }
  try {
    return toPermissionSnapshot(await Notifications.getPermissionsAsync());
  } catch {
    return { status: "unavailable" };
  }
}

export async function registerDeviceForMatchNotifications(
  options: NotificationRegistrationOptions = {}
): Promise<NotificationRegistrationResult> {
  return registerForMatchNotifications(createRuntimeDeps(), options);
}

export function subscribeToNotifications(handlers: {
  onReceived?: (payload: NotificationReceivedPayload) => void;
  onResponse?: (payload: NotificationTapPayload) => void;
}): () => void {
  if (Platform.OS !== "android" && Platform.OS !== "ios") {
    return () => {};
  }

  try {
    return attachNotificationListeners(
      {
        addReceivedListener: (listener) =>
          Notifications.addNotificationReceivedListener((notification) => {
            listener({
              title: notification.request.content.title ?? null,
              body: notification.request.content.body ?? null,
              data: toDataRecord(notification.request.content.data),
            });
          }),
        addResponseListener: (listener) =>
          Notifications.addNotificationResponseReceivedListener((response) => {
            listener({
              data: toDataRecord(response.notification.request.content.data),
            });
          }),
      },
      handlers
    );
  } catch {
    return () => {};
  }
}

export function getPushPlatform(): "android" | "ios" | null {
  if (Platform.OS === "android" || Platform.OS === "ios") {
    return Platform.OS;
  }
  return null;
}

export function subscribeToPushTokenRefresh(onRefresh: () => void): () => void {
  if (Platform.OS !== "android" && Platform.OS !== "ios") {
    return () => {};
  }
  try {
    return attachPushTokenRefreshListener(
      (cb) => Notifications.addPushTokenListener(() => cb()),
      onRefresh
    );
  } catch {
    return () => {};
  }
}
