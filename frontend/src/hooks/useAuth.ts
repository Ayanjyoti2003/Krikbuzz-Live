"use client";

import { useCallback, useEffect, useState } from "react";

import { loginUser, signupUser } from "@/lib/api";
import {
  clearStoredAuth,
  isJwtExpired,
  loadStoredAuthResult,
  parseJwtExpiryMs,
  saveStoredAuth,
} from "@/lib/auth";
import type { AuthResponse, AuthUser } from "@/types/predictions";

export interface UseAuthState {
  user: AuthUser | null;
  token: string | null;
  isAuthenticated: boolean;
  isHydrated: boolean;
  sessionNotice: string | null;
  clearSessionNotice: () => void;
  login: (email: string, password: string) => Promise<AuthResponse>;
  signup: (name: string, email: string, password: string) => Promise<AuthResponse>;
  logout: () => void;
  invalidateSession: (reason?: string) => void;
}

export function useAuth(): UseAuthState {
  const [session, setSession] = useState<AuthResponse | null>(null);
  const [isHydrated, setIsHydrated] = useState<boolean>(false);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  // Hydrate after mount so SSR and initial client render match identically.
  useEffect(() => {
    const result = loadStoredAuthResult();
    queueMicrotask(() => {
      if (result.session) {
        setSession(result.session);
      } else if (result.expired) {
        setSessionNotice("Your previous session expired. Please sign in again.");
      }
      setIsHydrated(true);
    });
  }, []);

  const invalidateSession = useCallback((reason?: string) => {
    clearStoredAuth();
    setSession(null);
    setSessionNotice(reason ?? "Your session expired. Please sign in again.");
  }, []);

  // Automatically clear an expired session while tab stays open or returns to focus.
  useEffect(() => {
    if (!session?.token) return;
    const token = session.token;

    const checkExpiry = () => {
      if (isJwtExpired(token)) {
        invalidateSession("Your session expired. Please sign in again.");
      }
    };

    const expMs = parseJwtExpiryMs(token);
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (expMs !== null) {
      const waitMs = Math.max(0, expMs - Date.now() - 30_000);
      // Avoid 32-bit setTimeout overflow on very long-lived tokens.
      if (waitMs <= 2_147_483_647) {
        timer = setTimeout(checkExpiry, waitMs);
      }
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        checkExpiry();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [invalidateSession, session?.token]);

  const persist = useCallback((next: AuthResponse) => {
    saveStoredAuth(next);
    setSession(next);
    setSessionNotice(null);
    return next;
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await loginUser({ email: email.trim(), password });
      return persist(res);
    },
    [persist]
  );

  const signup = useCallback(
    async (name: string, email: string, password: string) => {
      const res = await signupUser({
        name: name.trim(),
        email: email.trim(),
        password,
      });
      return persist(res);
    },
    [persist]
  );

  const logout = useCallback(() => {
    clearStoredAuth();
    setSession(null);
    setSessionNotice(null);
  }, []);

  const clearSessionNotice = useCallback(() => {
    setSessionNotice(null);
  }, []);

  return {
    user: session?.user ?? null,
    token: session?.token ?? null,
    isAuthenticated: Boolean(session?.token && session?.user),
    isHydrated,
    sessionNotice,
    clearSessionNotice,
    login,
    signup,
    logout,
    invalidateSession,
  };
}
