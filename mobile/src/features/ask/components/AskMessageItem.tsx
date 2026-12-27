import React from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type { AskEntry } from "@krikbuzz/shared/types/chat";

import { colors, radius, spacing } from "@/theme/colors";

interface AskMessageItemProps {
  entry: AskEntry;
  onRetry: (id: string) => void;
  disableRetry: boolean;
}

export const AskMessageItem = React.memo(function AskMessageItem({
  entry,
  onRetry,
  disableRetry,
}: AskMessageItemProps) {
  return (
    <View style={styles.pair}>
      {/* User Question */}
      <View style={styles.questionRow}>
        <View style={styles.questionBubble}>
          <Text style={styles.roleLabelUser}>YOU ASKED</Text>
          <Text style={styles.questionText}>{entry.question}</Text>
        </View>
      </View>

      {/* AI Grounded Answer */}
      <View style={styles.answerRow}>
        <View
          style={[
            styles.answerBubble,
            entry.status === "error" && styles.answerBubbleError,
          ]}
        >
          <View style={styles.aiHeader}>
            <Text style={styles.roleLabelAi}>AI MATCH ASSISTANT</Text>
            <Text style={styles.groundedTag}>DB-grounded</Text>
          </View>

          {entry.status === "pending" ? (
            <View style={styles.loadingRow}>
              <ActivityIndicator color={colors.accentStart} size="small" />
              <Text style={styles.loadingText}>Checking live match records…</Text>
            </View>
          ) : entry.status === "error" ? (
            <View style={styles.errorWrap}>
              <Text style={styles.errorText}>
                {entry.error ?? "Unable to get an answer right now."}
              </Text>
              <Pressable
                onPress={() => onRetry(entry.id)}
                disabled={disableRetry}
                accessibilityRole="button"
                accessibilityLabel="Retry question"
                style={[styles.retryBtn, disableRetry && styles.retryDisabled]}
              >
                <Text style={styles.retryText}>Retry</Text>
              </Pressable>
            </View>
          ) : (
            <Text style={styles.answerText}>{entry.answer}</Text>
          )}
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  pair: {
    gap: 8,
  },
  questionRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  questionBubble: {
    maxWidth: "86%",
    backgroundColor: colors.pitchGreenTint,
    borderColor: colors.pitchGreenBright,
    borderWidth: 1,
    borderRadius: radius.md,
    borderBottomRightRadius: 4,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 3,
  },
  roleLabelUser: {
    color: colors.pitchGreenText,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  questionText: {
    color: colors.text,
    fontSize: 13,
    lineHeight: 19,
  },
  answerRow: {
    flexDirection: "row",
    justifyContent: "flex-start",
  },
  answerBubble: {
    maxWidth: "92%",
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
    borderWidth: 1,
    borderRadius: radius.md,
    borderBottomLeftRadius: 4,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 5,
  },
  answerBubbleError: {
    borderColor: "rgba(201, 75, 67, 0.45)",
    backgroundColor: "rgba(201, 75, 67, 0.1)",
  },
  aiHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
  },
  roleLabelAi: {
    color: colors.gold,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.6,
  },
  groundedTag: {
    color: colors.textMuted,
    fontSize: 9,
    fontWeight: "700",
    backgroundColor: colors.background,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    overflow: "hidden",
  },
  loadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs + 2,
    paddingVertical: 2,
  },
  loadingText: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  answerText: {
    color: colors.text,
    fontSize: 13,
    lineHeight: 19,
  },
  errorWrap: {
    gap: 8,
    alignItems: "flex-start",
  },
  errorText: {
    color: "#F2A7A2",
    fontSize: 12,
    lineHeight: 17,
  },
  retryBtn: {
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.accentStart,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  retryDisabled: {
    opacity: 0.5,
  },
  retryText: {
    color: colors.accentStart,
    fontSize: 12,
    fontWeight: "700",
  },
});
