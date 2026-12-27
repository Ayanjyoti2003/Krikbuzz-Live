import { ASK_LIMITS, type AskEntry } from "../types/chat";

export const SUGGESTED_ASK_QUESTIONS: readonly string[] = [
  "What is the current score?",
  "Who is the top scorer?",
  "What happened in the last six deliveries?",
  "What is the current run rate?",
  "Which bowler has taken the most wickets?",
  "How many runs are required to win?",
];

export function validateAskQuestion(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < ASK_LIMITS.minLength) {
    return `Please enter at least ${ASK_LIMITS.minLength} characters.`;
  }
  if (trimmed.length > ASK_LIMITS.maxLength) {
    return `Question must be ${ASK_LIMITS.maxLength} characters or fewer.`;
  }
  return null;
}

export function createPendingAskEntry(
  id: string,
  question: string,
  createdAt: string = new Date().toISOString()
): AskEntry {
  return {
    id,
    question: question.trim(),
    answer: null,
    error: null,
    status: "pending",
    createdAt,
  };
}

export function resolveAskEntry(
  entries: AskEntry[],
  id: string,
  answer: string
): AskEntry[] {
  return entries.map((entry) =>
    entry.id === id
      ? { ...entry, answer, error: null, status: "answered" }
      : entry
  );
}

export function failAskEntry(
  entries: AskEntry[],
  id: string,
  error: string
): AskEntry[] {
  return entries.map((entry) =>
    entry.id === id
      ? { ...entry, answer: null, error, status: "error" }
      : entry
  );
}

export function retryAskEntry(entries: AskEntry[], id: string): AskEntry[] {
  return entries.map((entry) =>
    entry.id === id
      ? { ...entry, answer: null, error: null, status: "pending" }
      : entry
  );
}

export interface AskErrorDisplay {
  kind: "auth" | "validation" | "rate_limit" | "unavailable" | "network" | "error";
  message: string;
}

export function classifyAskError(
  status: number | undefined,
  rawDetail: string | undefined
): AskErrorDisplay {
  if (status === 401) {
    return {
      kind: "auth",
      message: "Please sign in to ask questions about this match.",
    };
  }
  if (status === 422 || status === 400) {
    return {
      kind: "validation",
      message:
        rawDetail ||
        `Please enter a valid question (${ASK_LIMITS.minLength}–${ASK_LIMITS.maxLength} characters).`,
    };
  }
  if (status === 429) {
    return {
      kind: "rate_limit",
      message: "Too many questions right now. Please wait a moment and try again.",
    };
  }
  if (status === 503) {
    return {
      kind: "unavailable",
      message:
        "The match assistant is temporarily unavailable. Please try again shortly.",
    };
  }
  if (status === 0) {
    return {
      kind: "network",
      message:
        rawDetail ||
        "Network error or request timed out. Please check your connection and retry.",
    };
  }
  return {
    kind: "error",
    message:
      rawDetail || "Unable to get an answer right now. Please try again.",
  };
}
