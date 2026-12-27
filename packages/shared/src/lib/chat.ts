import { CHAT_LIMITS, type ChatMessageResponse, type WsChatEvent } from "../types/chat";

export function validateChatMessage(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < CHAT_LIMITS.minLength) {
    return "Please enter a message before sending.";
  }
  if (trimmed.length > CHAT_LIMITS.maxLength) {
    return `Message must be ${CHAT_LIMITS.maxLength} characters or fewer.`;
  }
  return null;
}

export function wsEventToChatMessage(event: WsChatEvent): ChatMessageResponse {
  return {
    id: event.id,
    match_id: event.match_id,
    user_id: event.user_id,
    user_name: event.user_name,
    message: event.message,
    created_at: event.created_at,
  };
}

function compareChatMessages(
  a: ChatMessageResponse,
  b: ChatMessageResponse
): number {
  const ta = Date.parse(a.created_at);
  const tb = Date.parse(b.created_at);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) {
    return ta - tb;
  }
  return a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);
}

export function mergeChatMessage(
  existing: ChatMessageResponse[],
  incoming: ChatMessageResponse
): ChatMessageResponse[] {
  if (existing.some((m) => m.id === incoming.id)) {
    return existing;
  }
  const next = [...existing, incoming];
  next.sort(compareChatMessages);
  return next;
}

export function mergeChatHistory(
  existing: ChatMessageResponse[],
  history: ChatMessageResponse[]
): ChatMessageResponse[] {
  const byId = new Map<string, ChatMessageResponse>();
  for (const msg of existing) byId.set(msg.id, msg);
  let changed = false;
  for (const msg of history) {
    const prev = byId.get(msg.id);
    if (!prev) {
      byId.set(msg.id, msg);
      changed = true;
    }
  }
  if (!changed && existing.length === byId.size) {
    return existing;
  }
  const merged = Array.from(byId.values());
  merged.sort(compareChatMessages);
  return merged;
}

export interface ChatSendErrorDisplay {
  kind: "auth" | "moderation" | "rate_limit" | "unavailable" | "network" | "error";
  message: string;
}

export function classifyChatSendError(
  status: number | undefined,
  rawDetail: string | undefined
): ChatSendErrorDisplay {
  if (status === 401) {
    return {
      kind: "auth",
      message: "Your session expired. Please sign in again to post in fan chat.",
    };
  }
  if (status === 422) {
    const isModeration =
      typeof rawDetail === "string" &&
      rawDetail.toLowerCase().includes("moderation");
    if (isModeration) {
      return {
        kind: "moderation",
        message:
          "Your message was blocked by chat moderation and was not posted. Please keep chat respectful.",
      };
    }
    return {
      kind: "error",
      message: rawDetail || "Please enter a valid message (1–500 characters).",
    };
  }
  if (status === 429) {
    return {
      kind: "rate_limit",
      message: `Slow down — you can send up to ${CHAT_LIMITS.rateLimitCount} messages every ${CHAT_LIMITS.rateLimitWindowSeconds} seconds.`,
    };
  }
  if (status === 503) {
    return {
      kind: "unavailable",
      message:
        "Chat moderation is temporarily unavailable, so your message was not sent. Please try again shortly.",
    };
  }
  if (status === 0) {
    return {
      kind: "network",
      message:
        rawDetail ||
        "Network error or request timed out. Your message was not posted.",
    };
  }
  return {
    kind: "error",
    message: rawDetail || "Unable to send your message right now. Please try again.",
  };
}

export function formatChatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}
