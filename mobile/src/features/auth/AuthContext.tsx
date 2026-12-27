import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState, type AppStateStatus } from "react-native";
import { isJwtExpired, parseJwtExpiryMs } from "@krikbuzz/shared/lib/jwt";
import type { AuthResponse, AuthUser } from "@krikbuzz/shared/types/predictions";

import { apiClient } from "@/services/api";
import {
  clearStoredAuth,
  loadStoredAuth,
  saveStoredAuth,
} from "@/storage/authStorage";

export interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  isHydrated: boolean;
  isAuthenticated: boolean;
  isLoading: boolean;
  sessionNotice: string | null;
  clearSessionNotice: () => void;
  login: (email: string, password: string) => Promise<AuthResponse>;
  signup: (name: string, email: string, password: string) => Promise<AuthResponse>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
  invalidateSession: (reason?: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<AuthResponse | null>(null);
  const [isHydrated, setIsHydrated] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);

  const authInFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshSession = useCallback(async () => {
    const result = await loadStoredAuth();
    if (!mountedRef.current) return;
    if (result.session) {
      setSession(result.session);
      setSessionNotice(null);
    } else {
      setSession(null);
      if (result.expired) {
        setSessionNotice("Your previous session expired. Please sign in again.");
      }
    }
    setIsHydrated(true);
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const invalidateSession = useCallback(async (reason?: string) => {
    await clearStoredAuth();
    if (!mountedRef.current) return;
    setSession(null);
    setSessionNotice(reason ?? "Your session expired. Please sign in again.");
  }, []);

  // Re-check JWT expiry on schedule and whenever the app returns to foreground.
  useEffect(() => {
    if (!session?.token) return;
    const activeToken = session.token;

    const checkExpiry = () => {
      if (isJwtExpired(activeToken)) {
        void invalidateSession("Your session expired. Please sign in again.");
      }
    };

    const expMs = parseJwtExpiryMs(activeToken);
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (expMs !== null) {
      const waitMs = Math.max(0, expMs - Date.now() - 30_000);
      if (waitMs <= 2_147_483_647) {
        timer = setTimeout(checkExpiry, waitMs);
      }
    }

    const sub = AppState.addEventListener("change", (next: AppStateStatus) => {
      if (next === "active") {
        checkExpiry();
      }
    });

    return () => {
      if (timer !== null) clearTimeout(timer);
      sub.remove();
    };
  }, [invalidateSession, session?.token]);

  const persist = useCallback(async (next: AuthResponse) => {
    await saveStoredAuth(next);
    if (!mountedRef.current) return next;
    setSession(next);
    setSessionNotice(null);
    return next;
  }, []);

  const login = useCallback(
    async (email: string, password: string): Promise<AuthResponse> => {
      if (authInFlightRef.current) {
        throw new Error("Sign in is already in progress.");
      }
      authInFlightRef.current = true;
      setIsLoading(true);
      try {
        const res = await apiClient.loginUser({
          email: email.trim().toLowerCase(),
          password,
        });
        return await persist(res);
      } finally {
        authInFlightRef.current = false;
        if (mountedRef.current) {
          setIsLoading(false);
        }
      }
    },
    [persist]
  );

  const signup = useCallback(
    async (name: string, email: string, password: string): Promise<AuthResponse> => {
      if (authInFlightRef.current) {
        throw new Error("Account creation is already in progress.");
      }
      authInFlightRef.current = true;
      setIsLoading(true);
      try {
        // Never send a client-provided role; backend enforces role="fan".
        const res = await apiClient.signupUser({
          name: name.trim(),
          email: email.trim().toLowerCase(),
          password,
        });
        return await persist(res);
      } finally {
        authInFlightRef.current = false;
        if (mountedRef.current) {
          setIsLoading(false);
        }
      }
    },
    [persist]
  );

  const logout = useCallback(async () => {
    await clearStoredAuth();
    if (!mountedRef.current) return;
    setSession(null);
    setSessionNotice(null);
  }, []);

  const clearSessionNotice = useCallback(() => {
    setSessionNotice(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: session?.user ?? null,
      token: session?.token ?? null,
      isHydrated,
      isAuthenticated: Boolean(session?.token && session?.user),
      isLoading,
      sessionNotice,
      clearSessionNotice,
      login,
      signup,
      logout,
      refreshSession,
      invalidateSession,
    }),
    [
      clearSessionNotice,
      invalidateSession,
      isHydrated,
      isLoading,
      login,
      logout,
      refreshSession,
      session,
      sessionNotice,
      signup,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useMobileAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useMobileAuth must be used inside <AuthProvider>");
  }
  return ctx;
}
