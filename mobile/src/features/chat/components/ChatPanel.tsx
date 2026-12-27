import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "expo-router";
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
import {
  CHAT_LIMITS,
  type ChatMessageResponse,
} from "@krikbuzz/shared/types/chat";
import type { ChatSendErrorDisplay } from "@krikbuzz/shared/lib/chat";

import { colors, radius, spacing } from "@/theme/colors";
import type { SendChatOutcome } from "../useChat";
import { ChatMessageItem } from "./ChatMessageItem";

interface ChatPanelProps {
  messages: ChatMessageResponse[];
  currentUserId: string | null;
  isAuthenticated: boolean;
  isAuthHydrated: boolean;
  isLoading: boolean;
  isSending: boolean;
  loadError: string | null;
  sendError: ChatSendErrorDisplay | null;
  onClearSendError: () => void;
  onSend: (rawMessage: string) => Promise<SendChatOutcome>;
  onRefresh: () => void;
  headerComponent: React.ReactElement;
  refreshControl?: React.ReactElement<RefreshControlProps>;
}

const ItemSeparator = () => <View style={styles.separator} />;

export function ChatPanel({
  messages,
  currentUserId,
  isAuthenticated,
  isAuthHydrated,
  isLoading,
  isSending,
  loadError,
  sendError,
  onClearSendError,
  onSend,
  onRefresh,
  headerComponent,
  refreshControl,
}: ChatPanelProps) {
  const [draft, setDraft] = useState("");
  const listRef = useRef<FlatList<ChatMessageResponse>>(null);
  const prevCountRef = useRef(0);

  const scrollToBottom = useCallback((animated: boolean) => {
    requestAnimationFrame(() => {
      listRef.current?.scrollToEnd({ animated });
    });
  }, []);

  useEffect(() => {
    if (messages.length > prevCountRef.current && messages.length > 0) {
      scrollToBottom(prevCountRef.current > 0);
    }
    prevCountRef.current = messages.length;
  }, [messages.length, scrollToBottom]);

  const handleSubmit = async () => {
    if (isSending || !draft.trim()) return;
    const result = await onSend(draft);
    // Only clear input AFTER server moderation + persistence succeed.
    if (result.ok) {
      setDraft("");
    }
  };

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<ChatMessageResponse>) => (
      <ChatMessageItem
        message={item}
        isOwn={currentUserId !== null && item.user_id === currentUserId}
      />
    ),
    [currentUserId]
  );

  const keyExtractor = useCallback((item: ChatMessageResponse) => item.id, []);

  const listEmpty = isLoading ? (
    <View style={styles.stateBox}>
      <ActivityIndicator color={colors.accentStart} size="small" />
      <Text style={styles.stateBody}>Loading fan chat…</Text>
    </View>
  ) : loadError ? (
    <View style={styles.errorBox}>
      <Text style={styles.errorTitle}>Could not load chat</Text>
      <Text style={styles.errorText}>{loadError}</Text>
      <Pressable onPress={onRefresh} style={styles.retryBtn}>
        <Text style={styles.retryText}>Retry</Text>
      </Pressable>
    </View>
  ) : (
    <View style={styles.stateBox}>
      <Text style={styles.stateTitle}>No messages yet</Text>
      <Text style={styles.stateBody}>
        Be the first fan to share your reaction to this match!
      </Text>
    </View>
  );

  const remaining = CHAT_LIMITS.maxLength - draft.length;

  return (
    <View style={styles.container}>
      <FlatList
        ref={listRef}
        data={messages}
        renderItem={renderItem}
        keyExtractor={keyExtractor}
        ItemSeparatorComponent={ItemSeparator}
        ListHeaderComponent={
          <View style={styles.headerWrap}>
            {headerComponent}
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Fan Chat</Text>
              <Text style={styles.sectionMeta}>
                AI-moderated · max {CHAT_LIMITS.rateLimitCount}/
                {CHAT_LIMITS.rateLimitWindowSeconds}s
              </Text>
            </View>
            {loadError && messages.length > 0 ? (
              <View style={styles.inlineWarn}>
                <Text style={styles.inlineWarnText}>{loadError}</Text>
                <Pressable onPress={onRefresh} hitSlop={6}>
                  <Text style={styles.retryText}>Retry</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={listEmpty}
        contentContainerStyle={styles.listContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={refreshControl}
      />

      <View style={styles.composerWrap}>
        {sendError ? (
          <View
            style={[
              styles.feedbackBox,
              sendError.kind === "moderation" && styles.feedbackModeration,
              sendError.kind === "rate_limit" && styles.feedbackWarn,
            ]}
          >
            <Text style={styles.feedbackText}>{sendError.message}</Text>
            <Pressable onPress={onClearSendError} hitSlop={8}>
              <Text style={styles.dismissText}>Dismiss</Text>
            </Pressable>
          </View>
        ) : null}

        {!isAuthHydrated ? (
          <Text style={styles.authHint}>Checking session…</Text>
        ) : !isAuthenticated ? (
          <View style={styles.authBar}>
            <Text style={styles.authHint}>Sign in to join the conversation.</Text>
            <Link href="/login" asChild>
              <Pressable accessibilityRole="button" style={styles.loginBtn}>
                <Text style={styles.loginBtnText}>Sign In</Text>
              </Pressable>
            </Link>
          </View>
        ) : (
          <View style={styles.inputRow}>
            <View style={styles.inputWrap}>
              <TextInput
                value={draft}
                onChangeText={(text) => {
                  setDraft(text);
                  if (sendError) onClearSendError();
                }}
                placeholder="Say something to fans…"
                placeholderTextColor={colors.textMuted}
                maxLength={CHAT_LIMITS.maxLength}
                editable={!isSending}
                returnKeyType="send"
                onFocus={() => scrollToBottom(true)}
                onSubmitEditing={() => void handleSubmit()}
                style={styles.input}
                accessibilityLabel="Fan chat message"
              />
              {draft.length > 400 ? (
                <Text style={[styles.charCount, remaining < 25 && styles.charLow]}>
                  {remaining}
                </Text>
              ) : null}
            </View>
            <Pressable
              onPress={() => void handleSubmit()}
              disabled={isSending || !draft.trim()}
              accessibilityRole="button"
              accessibilityLabel="Send chat message"
              style={[
                styles.sendBtn,
                (isSending || !draft.trim()) && styles.sendBtnDisabled,
              ]}
            >
              {isSending ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <Text style={styles.sendText}>Send</Text>
              )}
            </Pressable>
          </View>
        )}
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
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: spacing.xs,
    flexWrap: "wrap",
  },
  sectionTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "800",
  },
  sectionMeta: {
    color: colors.textMuted,
    fontSize: 11,
  },
  separator: {
    height: 8,
  },
  stateBox: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    alignItems: "center",
    gap: 6,
  },
  stateTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "700",
  },
  stateBody: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
    textAlign: "center",
  },
  errorBox: {
    backgroundColor: "rgba(201, 75, 67, 0.12)",
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: "rgba(201, 75, 67, 0.42)",
    padding: spacing.md,
    gap: 6,
    alignItems: "flex-start",
  },
  errorTitle: {
    color: "#F5C0BC",
    fontSize: 14,
    fontWeight: "700",
  },
  errorText: {
    color: "#F2A7A2",
    fontSize: 12,
    lineHeight: 17,
  },
  inlineWarn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    backgroundColor: colors.goldTint,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  inlineWarnText: {
    color: colors.gold,
    fontSize: 11,
    flex: 1,
  },
  retryBtn: {
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.accentStart,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  retryText: {
    color: colors.accentStart,
    fontSize: 12,
    fontWeight: "700",
  },
  composerWrap: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    gap: 8,
  },
  feedbackBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 8,
    backgroundColor: "rgba(201, 75, 67, 0.14)",
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: "rgba(201, 75, 67, 0.42)",
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  feedbackModeration: {
    backgroundColor: "rgba(201, 75, 67, 0.18)",
    borderColor: "rgba(201, 75, 67, 0.55)",
  },
  feedbackWarn: {
    backgroundColor: colors.goldTint,
    borderColor: colors.goldBorder,
  },
  feedbackText: {
    color: colors.text,
    fontSize: 12,
    lineHeight: 16,
    flex: 1,
  },
  dismissText: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "700",
  },
  authBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  authHint: {
    color: colors.textSecondary,
    fontSize: 12,
    flex: 1,
  },
  loginBtn: {
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.accentStart,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  loginBtnText: {
    color: colors.accentStart,
    fontSize: 12,
    fontWeight: "700",
  },
  inputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  inputWrap: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    paddingHorizontal: 12,
    minHeight: 44,
  },
  input: {
    flex: 1,
    color: colors.text,
    fontSize: 14,
    paddingVertical: 8,
  },
  charCount: {
    color: colors.textMuted,
    fontSize: 10,
    fontFamily: "monospace",
    marginLeft: 6,
  },
  charLow: {
    color: colors.warning,
  },
  sendBtn: {
    minWidth: 64,
    minHeight: 44,
    borderRadius: radius.md,
    backgroundColor: colors.pitchGreen,
    borderWidth: 1,
    borderColor: colors.pitchGreenBright,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 14,
  },
  sendBtnDisabled: {
    opacity: 0.45,
  },
  sendText: {
    color: "#FFFFFF",
    fontSize: 13,
    fontWeight: "800",
  },
});
