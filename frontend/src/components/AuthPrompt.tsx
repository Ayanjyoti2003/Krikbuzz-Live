"use client";

import { ApiError } from "@/lib/api";
import { useState, type FormEvent } from "react";

interface AuthPromptProps {
  open: boolean;
  onClose: () => void;
  onLogin: (email: string, password: string) => Promise<unknown>;
  onSignup: (name: string, email: string, password: string) => Promise<unknown>;
  contextMessage?: string;
}

export function AuthPrompt({
  open,
  onClose,
  onLogin,
  onSignup,
  contextMessage,
}: AuthPromptProps) {
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const switchMode = (next: "login" | "signup") => {
    setMode(next);
    setError(null);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (mode === "signup" && name.trim().length < 2) {
      setError("Please enter your name (at least 2 characters).");
      return;
    }
    if (!email.trim()) {
      setError("Please enter your email address.");
      return;
    }
    if (password.length < (mode === "signup" ? 8 : 1)) {
      setError(
        mode === "signup"
          ? "Password must be at least 8 characters."
          : "Please enter your password."
      );
      return;
    }

    setBusy(true);
    try {
      if (mode === "login") {
        await onLogin(email, password);
      } else {
        await onSignup(name, email, password);
      }
      setPassword("");
      onClose();
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 0) {
          setError(
            "Unable to reach the server. Check your connection and confirm the backend is running."
          );
        } else if (err.status === 401 && mode === "login") {
          setError("Invalid email or password. Please double-check and try again.");
        } else if (err.status === 409 && mode === "signup") {
          setError("An account with this email already exists. Try signing in instead.");
        } else {
          setError(err.message);
        }
      } else {
        setError(
          err instanceof Error ? err.message : "Authentication failed. Please try again."
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-dialog-title"
    >
      <div className="w-full max-w-sm rounded-2xl border border-[#2c384b] bg-[#151b23] p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="auth-dialog-title" className="text-base font-bold text-white">
              {mode === "login" ? "Sign in to predict" : "Create fan account"}
            </h2>
            <p className="mt-1 text-xs text-[#8b98a9]">
              {contextMessage ??
                "Sign in to lock next-over predictions and climb the leaderboard."}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign-in dialog"
            className="rounded-lg p-1 text-[#8b98a9] transition hover:bg-[#222c3c] hover:text-white cursor-pointer"
          >
            ✕
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 rounded-lg border border-[#263041] bg-[#11161f] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => switchMode("login")}
            className={`rounded-md py-1.5 font-semibold transition cursor-pointer ${
              mode === "login"
                ? "bg-blue-600 text-white"
                : "text-[#8b98a9] hover:text-white"
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => switchMode("signup")}
            className={`rounded-md py-1.5 font-semibold transition cursor-pointer ${
              mode === "signup"
                ? "bg-blue-600 text-white"
                : "text-[#8b98a9] hover:text-white"
            }`}
          >
            Sign Up
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-3">
          {mode === "signup" && (
            <div>
              <label
                htmlFor="auth-name"
                className="block text-[11px] font-medium uppercase tracking-wider text-[#9aa7b8]"
              >
                Display Name
              </label>
              <input
                id="auth-name"
                type="text"
                autoComplete="name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Virat Fan"
                className="mt-1 w-full rounded-lg border border-[#2b3648] bg-[#0f141c] px-3 py-2 text-sm text-white placeholder-[#556377] focus:border-blue-500 focus:outline-none"
              />
            </div>
          )}

          <div>
            <label
              htmlFor="auth-email"
              className="block text-[11px] font-medium uppercase tracking-wider text-[#9aa7b8]"
            >
              Email
            </label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="fan@example.com"
              className="mt-1 w-full rounded-lg border border-[#2b3648] bg-[#0f141c] px-3 py-2 text-sm text-white placeholder-[#556377] focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="auth-password"
              className="block text-[11px] font-medium uppercase tracking-wider text-[#9aa7b8]"
            >
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === "signup" ? "At least 8 characters" : "Enter password"}
              className="mt-1 w-full rounded-lg border border-[#2b3648] bg-[#0f141c] px-3 py-2 text-sm text-white placeholder-[#556377] focus:border-blue-500 focus:outline-none"
            />
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-xs text-red-200"
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-blue-600 py-2 text-sm font-semibold text-white transition hover:bg-blue-500 disabled:opacity-60 cursor-pointer"
          >
            {busy
              ? mode === "login"
                ? "Signing in…"
                : "Creating account…"
              : mode === "login"
                ? "Sign In"
                : "Create Account"}
          </button>
        </form>
      </div>
    </div>
  );
}
