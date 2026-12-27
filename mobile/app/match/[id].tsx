import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { router, Stack, useLocalSearchParams } from "expo-router";
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from "react-native";
import {
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context";

import { GradientButton } from "@/components/GradientButton";
import { ScreenContainer } from "@/components/ScreenContainer";
import { SurfaceCard } from "@/components/SurfaceCard";
import { AskMatchPanel, useAskMatch } from "@/features/ask";
import { useMatchAudio, useSoundSettings } from "@/features/audio";
import { useMobileAuth } from "@/features/auth";
import { ChatPanel, useChat } from "@/features/chat";
import {
  BallFeed,
  CurrentOverStrip,
  DEMO_MATCH_ID,
  InningsReportCard,
  KeyMomentsCard,
  LiveMatchSituationCard,
  MatchHeader,
  Scoreboard,
  useLiveMatch,
} from "@/features/matches";
import {
  Leaderboard,
  PredictionHistory,
  PredictionPanel,
  usePredictions,
} from "@/features/predictions";
import { colors, radius, spacing } from "@/theme/colors";

type MatchTab = "commentary" | "predict" | "leaderboard" | "chat" | "ask";

const MATCH_TABS: readonly { key: MatchTab; label: string }[] = [
  { key: "commentary", label: "Commentary" },
  { key: "predict", label: "Predict" },
  { key: "leaderboard", label: "Leaderboard" },
  { key: "chat", label: "Chat" },
  { key: "ask", label: "Ask" },
];

function parseInitialTab(raw?: string): MatchTab {
  if (
    raw === "commentary" ||
    raw === "predict" ||
    raw === "leaderboard" ||
    raw === "chat" ||
    raw === "ask"
  ) {
    return raw;
  }
  return "commentary";
}

export default function MatchDetailsScreen() {
  const params = useLocalSearchParams<{ id?: string; tab?: string }>();
  const matchId =
    typeof params.id === "string" && params.id ? params.id : DEMO_MATCH_ID;

  const [activeTab, setActiveTab] = useState<MatchTab>(() =>
    parseInitialTab(typeof params.tab === "string" ? params.tab : undefined)
  );
  const insets = useSafeAreaInsets();
  const { user, token, isAuthenticated, isHydrated, invalidateSession } =
    useMobileAuth();
  const { prefs, updatePrefs } = useSoundSettings();
  const audio = useMatchAudio();

  // Adaptive Android keyboard inset: handles BOTH classic adjustResize AND
  // edge-to-edge Android 15/16 Expo Go windows without double-padding.
  const baseHeightRef = useRef<number>(0);
  const currentHeightRef = useRef<number>(0);
  const [androidKeyboardPad, setAndroidKeyboardPad] = useState(0);

  const handleContainerLayout = useCallback((event: LayoutChangeEvent) => {
    const h = event.nativeEvent.layout.height;
    currentHeightRef.current = h;
    if (h > baseHeightRef.current) {
      baseHeightRef.current = h;
    }
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const showSub = Keyboard.addListener("keyboardDidShow", (event) => {
      const kbHeight = event.endCoordinates.height;
      const alreadyShrunk = Math.max(
        0,
        baseHeightRef.current - currentHeightRef.current
      );
      // Only add the un-resized delta so the composer sits right above the keyboard.
      const needed = Math.max(0, Math.round(kbHeight - alreadyShrunk));
      setAndroidKeyboardPad(needed);
    });
    const hideSub = Keyboard.addListener("keyboardDidHide", () => {
      setAndroidKeyboardPad(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Sync route tab param when navigating via homepage quick-jump shortcuts.
  useEffect(() => {
    if (typeof params.tab === "string") {
      setActiveTab(parseInitialTab(params.tab));
    }
  }, [params.tab]);

  // Break the mutual callback reference between usePredictions and useLiveMatch
  // without recreating either hook or opening a second WebSocket.
  const refreshMatchRef = useRef<() => Promise<void>>(async () => {});
  const onConflictRefreshMatch = useCallback(() => {
    return refreshMatchRef.current();
  }, []);

  const preds = usePredictions({
    matchId,
    token,
    onUnauthorized: invalidateSession,
    onConflictRefreshMatch,
  });

  const chat = useChat({
    matchId,
    token,
    onUnauthorized: invalidateSession,
  });

  const ask = useAskMatch(matchId);

  const handleReconnected = useCallback(() => {
    preds.handleReconnected();
    chat.handleReconnected();
  }, [chat.handleReconnected, preds.handleReconnected]);

  const liveCallbacks = useMemo(
    () => ({
      onInitialHydrated: audio.anchorInitialState,
      onLiveBallApplied: audio.handleLiveBall,
      onLiveStatusChanged: audio.handleLiveStatus,
      onPredictionLocked: preds.handlePredictionLocked,
      onPredictionScored: preds.handlePredictionScored,
      onLeaderboardUpdated: preds.handleLeaderboardUpdated,
      onChatMessage: chat.handleWsChatMessage,
      onReconnected: handleReconnected,
    }),
    [
      audio.anchorInitialState,
      audio.handleLiveBall,
      audio.handleLiveStatus,
      chat.handleWsChatMessage,
      handleReconnected,
      preds.handleLeaderboardUpdated,
      preds.handlePredictionLocked,
      preds.handlePredictionScored,
    ]
  );

  const {
    match,
    scorecard,
    inningsSummaries,
    ballsAsc,
    ballsDesc,
    connectionState,
    isLoading,
    isRefreshing,
    isSyncingGap,
    isSynchronized,
    error,
    lastSeq,
    bufferedCount,
    reconnectAttempt,
    gapRecoveries,
    retryLoad,
    refresh,
    refreshMatchState,
    reconnectNow,
    requestInningsSummary,
  } = useLiveMatch(matchId, liveCallbacks);

  useEffect(() => {
    refreshMatchRef.current = refreshMatchState;
  }, [refreshMatchState]);

  const handleCombinedRefresh = useCallback(() => {
    refresh();
    void preds.refreshAll();
    void chat.refreshHistory();
  }, [chat.refreshHistory, preds.refreshAll, refresh]);

  const showOfflineBanner =
    connectionState === "reconnecting" || connectionState === "disconnected";

  const tabBarElement = useMemo(
    () => (
      <View style={styles.tabBarOuter}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabBar}
          accessibilityRole="tablist"
        >
          {MATCH_TABS.map((tab) => {
            const active = activeTab === tab.key;
            return (
              <Pressable
                key={tab.key}
                onPress={() => setActiveTab(tab.key)}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                style={[styles.tabItem, active && styles.tabItemActive]}
              >
                <Text
                  style={[styles.tabLabel, active && styles.tabLabelActive]}
                  numberOfLines={1}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>
    ),
    [activeTab]
  );

  const headerElement = useMemo(() => {
    if (!match) return <View />;
    return (
      <View style={styles.headerStack}>
        {showOfflineBanner ? (
          <Pressable
            onPress={reconnectNow}
            accessibilityRole="button"
            accessibilityLabel="Connection interrupted. Tap to reconnect now."
            style={[
              styles.banner,
              connectionState === "reconnecting"
                ? styles.bannerWarn
                : styles.bannerDanger,
            ]}
          >
            <Text style={styles.bannerText}>
              {connectionState === "reconnecting"
                ? `Reconnecting to live stream (attempt ${Math.max(1, reconnectAttempt)})… Tap to retry now.`
                : "Live stream paused. Showing last known score. Tap to reconnect."}
            </Text>
          </Pressable>
        ) : null}

        <MatchHeader
          match={match}
          connectionState={connectionState}
          isSyncingGap={isSyncingGap}
          reconnectAttempt={reconnectAttempt}
          onReconnect={reconnectNow}
        />

        <Scoreboard match={match} />

        <LiveMatchSituationCard scorecard={scorecard} />

        <CurrentOverStrip match={match} ballsAsc={ballsAsc} />

        {scorecard ? (
          <InningsReportCard
            scorecard={scorecard}
            inningsSummaries={inningsSummaries}
            onRequestSummary={requestInningsSummary}
          />
        ) : null}

        {scorecard ? <KeyMomentsCard moments={scorecard.key_moments} /> : null}

        {tabBarElement}
      </View>
    );
  }, [
    ballsAsc,
    connectionState,
    inningsSummaries,
    isSyncingGap,
    match,
    reconnectAttempt,
    reconnectNow,
    requestInningsSummary,
    scorecard,
    showOfflineBanner,
    tabBarElement,
  ]);

  const footerElement = useMemo(() => {
    if (!match) return undefined;
    return (
      <View style={styles.footer}>
        <Text style={styles.footerText}>
          Match: {match.id} · Cycle {match.cycle_number} · Seq #{lastSeq}
          {isSynchronized ? " · Synced" : " · Catching up"}
        </Text>
        <Text style={styles.footerSubtext}>
          {gapRecoveries > 0
            ? `${gapRecoveries} gap recover${gapRecoveries === 1 ? "y" : "ies"} · `
            : ""}
          Pull down to refresh
        </Text>
      </View>
    );
  }, [gapRecoveries, isSynchronized, lastSeq, match]);

  const refreshControl = useMemo(
    () => (
      <RefreshControl
        refreshing={isRefreshing}
        onRefresh={handleCombinedRefresh}
        tintColor={colors.accentStart}
        colors={[colors.accentStart]}
      />
    ),
    [handleCombinedRefresh, isRefreshing]
  );

  const headerRight = (
    <Pressable
      onPress={() => updatePrefs({ masterEnabled: !prefs.masterEnabled })}
      accessibilityRole="button"
      accessibilityLabel={
        prefs.masterEnabled ? "Mute match audio" : "Unmute match audio"
      }
      hitSlop={10}
      style={styles.audioToggleBtn}
    >
      <Text
        style={[
          styles.audioToggleText,
          !prefs.masterEnabled && styles.audioToggleMuted,
        ]}
      >
        {prefs.masterEnabled ? "SFX ON" : "MUTED"}
      </Text>
    </Pressable>
  );

  if (isLoading) {
    return (
      <ScreenContainer scroll={false} contentStyle={styles.centered}>
        <Stack.Screen options={{ headerRight: () => headerRight }} />
        <ActivityIndicator color={colors.accentStart} size="large" />
        <Text style={styles.loadingText}>Connecting to live match…</Text>
      </ScreenContainer>
    );
  }

  if (error || !match) {
    return (
      <ScreenContainer scroll={false} contentStyle={styles.centered}>
        <Stack.Screen options={{ headerRight: () => headerRight }} />
        <SurfaceCard style={styles.errorCard}>
          <Text style={styles.errorTitle}>Could not load match</Text>
          <Text style={styles.errorBody}>
            {error ?? "Match data is unavailable."}
          </Text>
          <GradientButton
            label="Retry"
            onPress={retryLoad}
            style={{ marginTop: spacing.sm }}
          />
          <Pressable onPress={() => router.back()} style={styles.backLink}>
            <Text style={styles.backLinkText}>Back to Home</Text>
          </Pressable>
        </SurfaceCard>
      </ScreenContainer>
    );
  }

  const content =
    activeTab === "commentary" ? (
      <BallFeed
        ballsDesc={ballsDesc}
        headerComponent={headerElement}
        footerComponent={footerElement}
        isSyncingGap={isSyncingGap}
        bufferedCount={bufferedCount}
        refreshControl={refreshControl}
      />
    ) : activeTab === "chat" ? (
      <ChatPanel
        messages={chat.messages}
        currentUserId={user?.id ?? null}
        isAuthenticated={isAuthenticated}
        isAuthHydrated={isHydrated}
        isLoading={chat.isLoading}
        isSending={chat.isSending}
        loadError={chat.loadError}
        sendError={chat.sendError}
        onClearSendError={chat.clearSendError}
        onSend={chat.send}
        onRefresh={() => void chat.refreshHistory()}
        headerComponent={headerElement}
        refreshControl={refreshControl}
      />
    ) : activeTab === "ask" ? (
      <AskMatchPanel
        entries={ask.entries}
        isAsking={ask.isAsking}
        validationError={ask.validationError}
        onClearValidationError={ask.clearValidationError}
        onAsk={ask.ask}
        onRetry={ask.retry}
        onClearHistory={ask.clearHistory}
        headerComponent={headerElement}
        refreshControl={refreshControl}
      />
    ) : (
      <ScrollView
        contentContainerStyle={styles.tabScrollContent}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        refreshControl={refreshControl}
      >
        {headerElement}

        {activeTab === "predict" ? (
          <View style={styles.sectionStack}>
            <PredictionPanel
              match={match}
              ballsAsc={ballsAsc}
              predictions={preds.predictions}
              isAuthenticated={isAuthenticated}
              isAuthHydrated={isHydrated}
              isSubmitting={preds.isSubmitting}
              lastScoredNotice={preds.lastScoredNotice}
              onSubmit={preds.submit}
            />
            <PredictionHistory
              predictions={preds.predictions}
              isAuthenticated={isAuthenticated}
              isLoading={preds.predictionsLoading}
              error={preds.predictionsError}
              onRefresh={() => void preds.refreshPredictions()}
            />
          </View>
        ) : (
          <Leaderboard
            entries={preds.leaderboard}
            currentUserId={user?.id ?? null}
            isLoading={preds.leaderboardLoading}
            error={preds.leaderboardError}
            onRefresh={() => void preds.refreshLeaderboard()}
          />
        )}

        {footerElement}
      </ScrollView>
    );

  return (
    <SafeAreaView
      style={styles.safe}
      edges={["bottom", "left", "right"]}
      onLayout={handleContainerLayout}
    >
      <Stack.Screen options={{ headerRight: () => headerRight }} />
      {Platform.OS === "ios" ? (
        <KeyboardAvoidingView
          style={styles.flex}
          behavior="padding"
          keyboardVerticalOffset={insets.top + 44}
        >
          {content}
        </KeyboardAvoidingView>
      ) : (
        <View
          style={[
            styles.flex,
            androidKeyboardPad > 0 && { paddingBottom: androidKeyboardPad },
          ]}
        >
          {content}
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.background,
  },
  flex: {
    flex: 1,
  },
  audioToggleBtn: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: colors.pitchGreenBright,
    backgroundColor: colors.pitchGreenTint,
  },
  audioToggleText: {
    color: colors.pitchGreenText,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.4,
  },
  audioToggleMuted: {
    color: colors.textMuted,
  },
  centered: {
    justifyContent: "center",
    alignItems: "center",
    gap: spacing.sm,
  },
  loadingText: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  headerStack: {
    gap: 12,
  },
  tabScrollContent: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
    gap: spacing.md,
  },
  sectionStack: {
    gap: spacing.md,
  },
  tabBarOuter: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 4,
  },
  tabBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minWidth: "100%",
  },
  tabItem: {
    flexGrow: 1,
    minHeight: 38,
    borderRadius: radius.sm,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 11,
  },
  tabItemActive: {
    backgroundColor: "rgba(0, 198, 255, 0.16)",
    borderWidth: 1,
    borderColor: "rgba(0, 198, 255, 0.45)",
  },
  tabLabel: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: "700",
  },
  tabLabelActive: {
    color: colors.accentStart,
  },
  banner: {
    borderRadius: radius.md,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  bannerWarn: {
    backgroundColor: colors.goldTint,
    borderColor: colors.goldBorder,
  },
  bannerDanger: {
    backgroundColor: "rgba(201, 75, 67, 0.14)",
    borderColor: "rgba(201, 75, 67, 0.45)",
  },
  bannerText: {
    color: colors.text,
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "600",
  },
  errorCard: {
    width: "100%",
    borderColor: "rgba(201, 75, 67, 0.45)",
    backgroundColor: "rgba(201, 75, 67, 0.1)",
    gap: 6,
  },
  errorTitle: {
    color: "#FECACA",
    fontSize: 16,
    fontWeight: "700",
  },
  errorBody: {
    color: "#FCA5A5",
    fontSize: 13,
    lineHeight: 19,
  },
  backLink: {
    alignItems: "center",
    paddingVertical: spacing.sm,
  },
  backLinkText: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: "600",
  },
  footer: {
    alignItems: "center",
    gap: 2,
    paddingTop: spacing.md,
    paddingBottom: spacing.xs,
  },
  footerText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: "monospace",
    textAlign: "center",
  },
  footerSubtext: {
    color: colors.textMuted,
    fontSize: 10,
    textAlign: "center",
  },
});
