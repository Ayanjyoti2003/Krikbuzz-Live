import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ListRenderItemInfo,
  type RefreshControlProps,
} from "react-native";
import { SUGGESTED_ASK_QUESTIONS } from "@krikbuzz/shared/lib/ask";
import { ASK_LIMITS, type AskEntry } from "@krikbuzz/shared/types/chat";

import { colors, radius, spacing } from "@/theme/colors";
import { AskMessageItem } from "./AskMessageItem";

interface AskMatchPanelProps {
  entries: AskEntry[];
  isAsking: boolean;
  validationError: string | null;
  onClearValidationError: () => void;
  onAsk: (rawQuestion: string) => Promise<boolean>;
  onRetry: (entryId: string) => Promise<boolean>;
  onClearHistory: () => void;
  headerComponent: React.ReactElement;
  refreshControl?: React.ReactElement<RefreshControlProps>;
}

const ItemSeparator = () => <View style={styles.separator} />;

export function AskMatchPanel({
  entries,
  isAsking,
  validationError,
  onClearValidationError,
  onAsk,
  onRetry,
  onClearHistory,
  headerComponent,
  refreshControl,
}: AskMatchPanelProps) {
  const [question, setQuestion] = useState("");
  const listRef = useRef<FlatList<AskEntry>>(null);
  const prevCountRef = useRef(0);

  const scrollToBottom = useCallback((animated: boolean) => {
    requestAnimationFrame(() => {
      listRef.current?.scrollToEnd({ animated });
    });
  }, []);

  useEffect(() => {
    if (entries.length > prevCountRef.current && entries.length > 0) {
      scrollToBottom(true);
    }
    prevCountRef.current = entries.length;
  }, [entries.length, scrollToBottom]);

  const handleSubmit = async (raw?: string) => {
    const text = raw ?? question;
    if (isAsking) return;
    const ok = await onAsk(text);
    if (ok && raw === undefined) {
      setQuestion("");
    }
  };

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<AskEntry>) => (
      <AskMessageItem
        entry={item}
        onRetry={(id) => void onRetry(id)}
        disableRetry={isAsking}
      />
    ),
    [isAsking, onRetry]
  );

  const keyExtractor = useCallback((item: AskEntry) => item.id, []);

  const listEmpty = (
    <View style={styles.emptyCard}>
      <Text style={styles.emptyTitle}>Ask anything about this match</Text>
      <Text style={styles.emptyBody}>
        Answers are generated from verified backend match records. AI responses
        are informational and separate from the official live scoreboard.
      </Text>
      <View style={styles.suggestionsWrap}>
        {SUGGESTED_ASK_QUESTIONS.map((suggestion) => (
          <Pressable
            key={suggestion}
            onPress={() => void handleSubmit(suggestion)}
            disabled={isAsking}
            accessibilityRole="button"
            style={[styles.suggestionChip, isAsking && styles.chipDisabled]}
          >
            <Text style={styles.suggestionText}>{suggestion}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );

  return (
    <View style={styles.container}>
      <FlatList
        ref={listRef}
        data={entries}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        ItemSeparatorComponent={ItemSeparator}
        ListHeaderComponent={
          <View style={styles.headerWrap}>
            {headerComponent}
            <View style={styles.sectionHeader}>
              <View style={styles.titleBlock}>
                <Text style={styles.sectionTitle}>Ask the Match</Text>
                <Text style={styles.disclaimer}>
                  AI assistant · Grounded in live database records
                </Text>
              </View>
              {entries.length > 0 ? (
                <Pressable
                  onPress={onClearHistory}
                  accessibilityRole="button"
                  hitSlop={8}
                >
                  <Text style={styles.clearText}>Clear</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        }
        ListEmptyComponent={listEmpty}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={refreshControl}
      />

      <View style={styles.composerWrap}>
        {validationError ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorBannerText}>{validationError}</Text>
          </View>
        ) : null}

        <View style={styles.inputRow}>
          <TextInput
            value={question}
            onChangeText={(text) => {
              setQuestion(text);
              if (validationError) onClearValidationError();
            }}
            placeholder="e.g. Who is the top scorer?"
            placeholderTextColor={colors.textMuted}
            maxLength={ASK_LIMITS.maxLength}
            editable={!isAsking}
            returnKeyType="send"
            onFocus={() => scrollToBottom(true)}
            onSubmitEditing={() => void handleSubmit()}
            style={styles.input}
            accessibilityLabel="Ask a question about the match"
          />
          <Pressable
            onPress={() => void handleSubmit()}
            disabled={isAsking || !question.trim()}
            accessibilityRole="button"
            accessibilityLabel="Submit match question"
            style={[
              styles.askBtn,
              (isAsking || !question.trim()) && styles.askBtnDisabled,
            ]}
          >
            {isAsking ? (
              <ActivityIndicator color="#FFFFFF" size="small" />
            ) : (
              <Text style={styles.askBtnText}>Ask</Text>
            )}
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  listContent: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
    flexGrow: 1,
  },
  headerWrap: {
    gap: spacing.md,
    marginBottom: spacing.sm,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.xs,
  },
  titleBlock: {
    flex: 1,
    gap: 2,
  },
  sectionTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "800",
  },
  disclaimer: {
    color: colors.textMuted,
    fontSize: 11,
  },
  clearText: {
    color: colors.accentStart,
    fontSize: 12,
    fontWeight: "700",
  },
  separator: {
    height: spacing.md,
  },
  emptyCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: 8,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "700",
  },
  emptyBody: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  suggestionsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    marginTop: 4,
  },
  suggestionChip: {
    backgroundColor: colors.background,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  chipDisabled: {
    opacity: 0.5,
  },
  suggestionText: {
    color: colors.accentStart,
    fontSize: 12,
    fontWeight: "600",
  },
  composerWrap: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    gap: 8,
  },
  errorBanner: {
    backgroundColor: "rgba(201, 75, 67, 0.14)",
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: "rgba(201, 75, 67, 0.42)",
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  errorBannerText: {
    color: "#F2A7A2",
    fontSize: 12,
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  input: {
    flex: 1,
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    color: colors.text,
    fontSize: 14,
    paddingHorizontal: 12,
    paddingVertical: 9,
    minHeight: 44,
  },
  askBtn: {
    minWidth: 64,
    minHeight: 44,
    borderRadius: radius.md,
    backgroundColor: colors.goldTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  askBtnDisabled: {
    opacity: 0.45,
  },
  askBtnText: {
    color: colors.gold,
    fontSize: 13,
    fontWeight: "800",
  },
});
