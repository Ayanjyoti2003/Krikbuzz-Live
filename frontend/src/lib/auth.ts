import { isJwtExpired, parseJwtExpiryMs } from "@krikbuzz/shared/lib/jwt";
import type { AuthResponse } from "@/types/predictions";

export { isJwtExpired, parseJwtExpiryMs };

const AUTH_STORAGE_KEY = "krikbuzz_live_auth_v1";

export interface StoredAuthResult {
  session: AuthResponse | null;
  expired: boolean;
}

export function loadStoredAuthResult(): StoredAuthResult {
  if (typeof window === "undefined") {
    return { session: null, expired: false };
  }
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return { session: null, expired: false };
    const parsed = JSON.parse(raw) as Partial<AuthResponse>;
    if (
      typeof parsed?.token !== "string" ||
      !parsed.token ||
      !parsed.user ||
      typeof parsed.user.id !== "string" ||
      typeof parsed.user.name !== "string"
    ) {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
      return { session: null, expired: false };
    }
    if (isJwtExpired(parsed.token)) {
      window.localStorage.removeItem(AUTH_STORAGE_KEY);
      return { session: null, expired: true };
    }
    return { session: parsed as AuthResponse, expired: false };
  } catch {
    return { session: null, expired: false };
  }
}

export function loadStoredAuth(): AuthResponse | null {
  return loadStoredAuthResult().session;
}

export function saveStoredAuth(session: AuthResponse): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota/privacy mode errors cleanly.
  }
}

export function clearStoredAuth(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // Ignore storage errors cleanly.
  }
}
