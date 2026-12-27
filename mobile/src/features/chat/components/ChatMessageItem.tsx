import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { formatChatTimestamp } from "@krikbuzz/shared/lib/chat";
import type { ChatMessageResponse } from "@krikbuzz/shared/types/chat";

import { colors, radius, spacing } from "@/theme/colors";

interface ChatMessageItemProps {
  message: ChatMessageResponse;
  isOwn: boolean;
}

export const ChatMessageItem = React.memo(function ChatMessageItem({
  message,
  isOwn,
}: ChatMessageItemProps) {
  const timeLabel = formatChatTimestamp(message.created_at);

  return (
    <View style={[styles.row, isOwn ? styles.rowOwn : styles.rowOther]}>
      <View style={[styles.bubble, isOwn ? styles.bubbleOwn : styles.bubbleOther]}>
        <View style={styles.metaRow}>
          <Text
            style={[styles.sender, isOwn && styles.senderOwn]}
            numberOfLines={1}
          >
            {isOwn ? "You" : message.user_name}
          </Text>
          {timeLabel ? <Text style={styles.time}>{timeLabel}</Text> : null}
        </View>
        <Text style={styles.body}>{message.message}</Text>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    width: "100%",
  },
  rowOwn: {
    justifyContent: "flex-end",
  },
  rowOther: {
    justifyContent: "flex-start",
  },
  bubble: {
    maxWidth: "85%",
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 3,
  },
  bubbleOwn: {
    backgroundColor: colors.pitchGreenTint,
    borderColor: colors.pitchGreenBright,
    borderBottomRightRadius: 4,
  },
  bubbleOther: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderBottomLeftRadius: 4,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  sender: {
    color: colors.accentStart,
    fontSize: 11,
    fontWeight: "700",
    flexShrink: 1,
  },
  senderOwn: {
    color: colors.pitchGreenText,
  },
  time: {
    color: colors.textMuted,
    fontSize: 10,
    fontFamily: "monospace",
  },
  body: {
    color: colors.text,
    fontSize: 13,
    lineHeight: 19,
  },
});
