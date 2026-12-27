export type PushPlatform = "android" | "ios";

export interface PushTokenRegisterRequest {
  token: string;
  platform: PushPlatform;
  enabled: boolean;
}

export interface PushNotificationStatusResponse {
  registered: boolean;
  enabled: boolean;
  active_devices: number;
}
