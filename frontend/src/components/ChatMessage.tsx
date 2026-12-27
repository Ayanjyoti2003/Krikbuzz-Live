import { formatChatTimestamp } from "@/lib/chat";
import type { ChatMessageResponse } from "@/types/chat";

interface ChatMessageProps {
  message: ChatMessageResponse;
  isOwnMessage: boolean;
}

export function ChatMessage({ message, isOwnMessage }: ChatMessageProps) {
  const timestamp = formatChatTimestamp(message.created_at);

  return (
    <div
      className={`flex flex-col ${isOwnMessage ? "items-end" : "items-start"}`}
    >
      <div
        className={`max-w-[88%] rounded-xl border px-3 py-2 text-xs sm:text-[13px] ${
          isOwnMessage
            ? "border-blue-500/40 bg-blue-600/20 text-[#edf4ff]"
            : "border-[#2a3648] bg-[#1b2330] text-[#dce5f0]"
        }`}
      >
        <div className="mb-1 flex items-center justify-between gap-3 text-[10px]">
          <span
            className={`font-semibold truncate ${
              isOwnMessage ? "text-blue-200" : "text-cyan-300"
            }`}
          >
            {isOwnMessage ? `${message.user_name} (You)` : message.user_name}
          </span>
          {timestamp && (
            <time
              dateTime={message.created_at}
              className="shrink-0 font-mono text-[#7c8a9d] tabular-nums"
            >
              {timestamp}
            </time>
          )}
        </div>
        <p className="whitespace-pre-wrap break-words leading-relaxed">
          {message.message}
        </p>
      </div>
    </div>
  );
}
