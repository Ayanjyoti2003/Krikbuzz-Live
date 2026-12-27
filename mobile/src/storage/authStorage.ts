import * as SecureStore from "expo-secure-store";
import { isJwtExpired } from "@krikbuzz/shared/lib/jwt";
import type { AuthResponse } from "@krikbuzz/shared/types/predictions";

const AUTH_SESSION_KEY = "krikbuzz_live_auth_v1";

export interface StoredAuthResult {
  session: AuthResponse | null;
  expired: boolean;
}

/**
 * Encrypted Keychain (iOS) / Keystore (Android) session storage via Expo SecureStore.
 * Never stores JWTs in unencrypted AsyncStorage or plain text files.
 */
export async function loadStoredAuth(): Promise<StoredAuthResult> {
  try {
    const raw = await SecureStore.getItemAsync(AUTH_SESSION_KEY);
    if (!raw) return { session: null, expired: false };

    const parsed = JSON.parse(raw) as Partial<AuthResponse>;
    if (
      typeof parsed?.token !== "string" ||
      !parsed.token ||
      !parsed.user ||
      typeof parsed.user.id !== "string" ||
      typeof parsed.user.name !== "string"
    ) {
      await SecureStore.deleteItemAsync(AUTH_SESSION_KEY);
      return { session: null, expired: false };
    }

    if (isJwtExpired(parsed.token)) {
      await SecureStore.deleteItemAsync(AUTH_SESSION_KEY);
      return { session: null, expired: true };
    }

    return { session: parsed as AuthResponse, expired: false };
  } catch {
    return { session: null, expired: false };
  }
}

export async function saveStoredAuth(session: AuthResponse): Promise<void> {
  await SecureStore.setItemAsync(AUTH_SESSION_KEY, JSON.stringify(session));
}

export async function clearStoredAuth(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(AUTH_SESSION_KEY);
  } catch {
    // Ignore missing/unavailable key errors cleanly during sign-out.
  }
}
