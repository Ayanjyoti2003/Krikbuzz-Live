// Shared platform-independent types for Fan Chat & Ask the Match.

export const CHAT_LIMITS = {
  minLength: 1,
  maxLength: 500,
  historyLimit: 50,
  rateLimitCount: 5,
  rateLimitWindowSeconds: 10,
} as const;

export const ASK_LIMITS = {
  minLength: 2,
  maxLength: 500,
} as const;

export interface ChatCreateRequest {
  message: string;
}

export interface ChatMessageResponse {
  id: string;
  match_id: string;
  user_id: string;
  user_name: string;
  message: string;
  created_at: string;
}

export interface ChatListResponse {
  messages: ChatMessageResponse[];
}

export interface WsChatEvent extends ChatMessageResponse {
  type: "chat";
}

export interface AskRequest {
  question: string;
}

export interface AskResponse {
  answer: string;
}

export type AskEntryStatus = "pending" | "answered" | "error";

export interface AskEntry {
  id: string;
  question: string;
  answer: string | null;
  error: string | null;
  status: AskEntryStatus;
  createdAt: string;
}
