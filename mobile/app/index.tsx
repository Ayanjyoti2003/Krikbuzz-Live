import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, router, useFocusEffect } from "expo-router";
import { LinearGradient } from "expo-linear-gradient";
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { GradientButton } from "@/components/GradientButton";
import { MatchCard } from "@/components/MatchCard";
import { MatchFilterBar } from "@/components/MatchFilterBar";
import { ProfileIcon } from "@/components/ProfileIcon";
import { SurfaceCard } from "@/components/SurfaceCard";
import { useMobileAuth } from "@/features/auth";
import { DEMO_MATCH_ID, useMatches } from "@/features/matches";
import {
  filterMatches,
  groupMatchesByStatus,
  pickFeaturedMatch,
  shouldShowFilterBar,
  type MatchFilter,
} from "@/features/matches/homeHelpers";
import { colors, radius, spacing } from "@/theme/colors";

interface QuickAction {
  key: "scorecard" | "predict" | "chat" | "ask";
  label: string;
  sublabel: string;
  tab?: "predict" | "chat" | "ask";
}

const QUICK_ACTIONS: readonly QuickAction[] = [
  { key: "scorecard", label: "Scorecard", sublabel: "Innings" },
  { key: "predict", label: "Predict", sublabel: "Over", tab: "predict" },
  { key: "chat", label: "Chat", sublabel: "Fans", tab: "chat" },
  { key: "ask", label: "Ask", sublabel: "Match", tab: "ask" },
];

export default function HomeScreen() {
  const { isAuthenticated, sessionNotice, clearSessionNotice } = useMobileAuth();
  const {
    matches,
    isLoading,
    isRefreshing,
    error,
    reload,
    refresh,
    refreshSilently,
  } = useMatches();

  const [selectedFilter, setSelectedFilter] = useState<MatchFilter>("all");
  const hasFocusedOnceRef = useRef(false);

  // Silent focus-return refresh avoids duplicate initial load while keeping
  // scores fresh when navigating back from Match Centre or Profile.
  useFocusEffect(
    useCallback(() => {
      if (hasFocusedOnceRef.current) {
        refreshSilently();
      } else {
        hasFocusedOnceRef.current = true;
      }
    }, [refreshSilently])
  );

  const showFilterBar = shouldShowFilterBar(matches.length);

  // Reset filter safely if match list shrinks back to a single match.
  useEffect(() => {
    if (!showFilterBar && selectedFilter !== "all") {
      setSelectedFilter("all");
    }
  }, [selectedFilter, showFilterBar]);

  const effectiveFilter: MatchFilter = showFilterBar ? selectedFilter : "all";

  const filteredMatches = useMemo(
    () => filterMatches(matches, effectiveFilter),
    [effectiveFilter, matches]
  );

  const featuredMatch = useMemo(
    () => pickFeaturedMatch(filteredMatches, DEMO_MATCH_ID),
    [filteredMatches]
  );

  const groupedOthers = useMemo(
    () => groupMatchesByStatus(filteredMatches, featuredMatch?.id ?? null),
    [featuredMatch?.id, filteredMatches]
  );

  const hasOtherMatches =
    groupedOthers.live.length > 0 ||
    groupedOthers.upcoming.length > 0 ||
    groupedOthers.completed.length > 0;

  const openMatchCentre = useCallback(
    (matchId: string, tab?: "predict" | "chat" | "ask") => {
      if (tab) {
        router.push({ pathname: "/match/[id]", params: { id: matchId, tab } });
      } else {
        router.push({ pathname: "/match/[id]", params: { id: matchId } });
      }
    },
    []
  );

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom", "left", "right"]}>
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={refresh}
            tintColor={colors.accentStart}
            colors={[colors.accentStart]}
          />
        }
      >
        {/* Branded Header */}
        <View style={styles.appHeader}>
          <View style={styles.brandGroup}>
            <LinearGradient
              colors={[colors.pitchGreenBright, colors.pitchGreen]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 1 }}
              style={styles.logoMark}
            >
              <Text style={styles.logoText}>KB</Text>
            </LinearGradient>
            <View>
              <Text style={styles.brandTitle}>
                Krikbuzz <Text style={styles.brandTitleAccent}>Live</Text>
              </Text>
              <Text style={styles.brandSub}>Live Cricket Scores</Text>
            </View>
          </View>

          <Link href="/profile" asChild>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Open profile and settings"
              hitSlop={8}
              style={({ pressed }) => [
                styles.profileBtn,
                isAuthenticated && styles.profileBtnAuth,
                pressed && styles.pressed,
              ]}
            >
              <ProfileIcon
                color={isAuthenticated ? colors.ivory : colors.textSecondary}
                size={24}
              />
            </Pressable>
          </Link>
        </View>

        {/* Session expiry prompt (only when expired) */}
        {sessionNotice && !isAuthenticated ? (
          <View style={styles.noticeBar}>
            <Text style={styles.noticeText} numberOfLines={2}>
              {sessionNotice}
            </Text>
            <View style={styles.noticeActions}>
              <Link href="/login" asChild>
                <Pressable onPress={clearSessionNotice} hitSlop={6}>
                  <Text style={styles.noticeLink}>Sign In</Text>
                </Pressable>
              </Link>
              <Pressable onPress={clearSessionNotice} hitSlop={6}>
                <Text style={styles.noticeDismiss}>Dismiss</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {/* Status Filter Strip (hidden when only 1 match exists) */}
        {showFilterBar ? (
          <MatchFilterBar
            selected={selectedFilter}
            onSelect={setSelectedFilter}
          />
        ) : null}

        {/* Subtle inline refresh warning when cached matches exist */}
        {error && matches.length > 0 ? (
          <View style={styles.inlineWarn}>
            <Text style={styles.inlineWarnText} numberOfLines={2}>
              Couldn&apos;t refresh scores. Showing last update.
            </Text>
            <Pressable onPress={refresh} hitSlop={8}>
              <Text style={styles.noticeLink}>Retry</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Main Content */}
        {isLoading ? (
          <SurfaceCard style={styles.centerBox}>
            <ActivityIndicator color={colors.accentStart} size="small" />
            <Text style={styles.bodyText}>Loading live scores…</Text>
          </SurfaceCard>
        ) : error && matches.length === 0 ? (
          <SurfaceCard style={styles.errorCard}>
            <Text style={styles.errorTitle}>Scores unavailable</Text>
            <Text style={styles.errorBody}>
              Couldn&apos;t reach the live match feed. Check your connection and
              try again.
            </Text>
            <GradientButton
              label="Retry"
              onPress={reload}
              style={{ marginTop: spacing.xs }}
            />
          </SurfaceCard>
        ) : matches.length === 0 ? (
          <SurfaceCard style={styles.centerBox}>
            <Text style={styles.emptyTitle}>No matches live right now</Text>
            <Text style={styles.bodyText}>
              Pull down to check for upcoming or live fixtures.
            </Text>
          </SurfaceCard>
        ) : !featuredMatch ? (
          <SurfaceCard style={styles.centerBox}>
            <Text style={styles.emptyTitle}>No matches in this filter</Text>
            <Text style={styles.bodyText}>
              Try switching back to All to see active cricket fixtures.
            </Text>
            <Pressable
              onPress={() => setSelectedFilter("all")}
              style={styles.resetFilterBtn}
            >
              <Text style={styles.resetFilterText}>Show all matches</Text>
            </Pressable>
          </SurfaceCard>
        ) : (
          <View style={styles.sections}>
            {/* Featured Match Section (neutral heading; single LIVE badge lives in card) */}
            <View style={styles.sectionBlock}>
              <Text style={styles.sectionLabel}>MATCH CENTRE</Text>

              <MatchCard
                match={featuredMatch}
                featured
                onPress={() => openMatchCentre(featuredMatch.id)}
              />
            </View>

            {/* 4-Item Quick-Action Strip */}
            <View style={styles.sectionBlock}>
              <Text style={styles.sectionLabel}>JUMP INTO THIS MATCH</Text>
              <View style={styles.quickRow}>
                {QUICK_ACTIONS.map((action) => {
                  const isScorecard = action.key === "scorecard";
                  const isPredict = action.key === "predict";
                  const isAsk = action.key === "ask";
                  return (
                    <Pressable
                      key={action.key}
                      onPress={() => openMatchCentre(featuredMatch.id, action.tab)}
                      accessibilityRole="button"
                      accessibilityLabel={`${action.label} for ${featuredMatch.team_a} vs ${featuredMatch.team_b}`}
                      style={({ pressed }) => [
                        styles.quickTile,
                        isScorecard && styles.quickTileGreen,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.quickTitle} numberOfLines={1}>
                        {action.label}
                      </Text>
                      <Text
                        style={[
                          styles.quickSub,
                          isScorecard && styles.quickSubGreen,
                          isPredict && styles.quickSubCyan,
                          isAsk && styles.quickSubGold,
                        ]}
                        numberOfLines={1}
                      >
                        {action.sublabel}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {/* Grouped Match Discovery */}
            {groupedOthers.live.length > 0 ? (
              <View style={styles.sectionBlock}>
                <Text style={styles.sectionLabel}>LIVE &amp; INNINGS BREAK</Text>
                <View style={styles.matchList}>
                  {groupedOthers.live.map((m) => (
                    <MatchCard
                      key={m.id}
                      match={m}
                      onPress={() => openMatchCentre(m.id)}
                    />
                  ))}
                </View>
              </View>
            ) : null}

            {groupedOthers.upcoming.length > 0 ? (
              <View style={styles.sectionBlock}>
                <Text style={styles.sectionLabel}>UPCOMING</Text>
                <View style={styles.matchList}>
                  {groupedOthers.upcoming.map((m) => (
                    <MatchCard
                      key={m.id}
                      match={m}
                      onPress={() => openMatchCentre(m.id)}
                    />
                  ))}
                </View>
              </View>
            ) : null}

            {groupedOthers.completed.length > 0 ? (
              <View style={styles.sectionBlock}>
                <Text style={styles.sectionLabel}>RECENT RESULTS</Text>
                <View style={styles.matchList}>
                  {groupedOthers.completed.map((m) => (
                    <MatchCard
                      key={m.id}
                      match={m}
                      onPress={() => openMatchCentre(m.id)}
                    />
                  ))}
                </View>
              </View>
            ) : null}

            {!hasOtherMatches && effectiveFilter === "all" ? (
              <View style={styles.sectionBlock}>
                <Text style={styles.sectionLabel}>OTHER MATCHES</Text>
                <View style={styles.emptyFixtureCard}>
                  <Text style={styles.emptyFixtureTitle}>
                    No other matches scheduled right now
                  </Text>
                  <Text style={styles.emptyFixtureSub}>
                    Pull down anytime to check for new fixtures.
                  </Text>
                </View>
              </View>
            ) : null}
          </View>
        )}

        <Text style={styles.footerHint}>Pull down to refresh scores</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.xl,
    gap: 18,
  },
  pressed: {
    opacity: 0.85,
  },
  appHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    paddingVertical: 4,
  },
  brandGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 11,
  },
  logoMark: {
    width: 38,
    height: 38,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: colors.pitchGreenBright,
    alignItems: "center",
    justifyContent: "center",
  },
  logoText: {
    color: colors.ivory,
    fontSize: 14,
    fontWeight: "900",
    letterSpacing: -0.2,
  },
  brandTitle: {
    color: colors.ivory,
    fontSize: 20,
    fontWeight: "800",
    letterSpacing: -0.3,
  },
  brandTitleAccent: {
    color: colors.gold,
  },
  brandSub: {
    color: colors.textMuted,
    fontSize: 11,
    marginTop: 1,
  },
  profileBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  profileBtnAuth: {
    borderColor: colors.pitchGreenBright,
    backgroundColor: colors.pitchGreenTint,
  },
  noticeBar: {
    backgroundColor: colors.goldTint,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  noticeText: {
    color: colors.ivory,
    fontSize: 12,
    lineHeight: 17,
  },
  noticeActions: {
    flexDirection: "row",
    gap: spacing.md,
  },
  noticeLink: {
    color: colors.accentStart,
    fontSize: 12,
    fontWeight: "700",
  },
  noticeDismiss: {
    color: colors.textMuted,
    fontSize: 12,
  },
  inlineWarn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    backgroundColor: colors.goldTint,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  inlineWarnText: {
    flex: 1,
    color: colors.gold,
    fontSize: 12,
  },
  sections: {
    gap: 18,
  },
  sectionBlock: {
    gap: 8,
  },
  sectionLabel: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.85,
  },
  quickRow: {
    flexDirection: "row",
    gap: 8,
  },
  quickTile: {
    flex: 1,
    minWidth: 0,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 11,
    paddingHorizontal: 6,
    alignItems: "center",
    gap: 2,
  },
  quickTileGreen: {
    backgroundColor: colors.pitchGreenTint,
    borderColor: colors.pitchGreenBright,
  },
  quickTitle: {
    color: colors.text,
    fontSize: 12,
    fontWeight: "700",
  },
  quickSub: {
    color: colors.textSecondary,
    fontSize: 10,
    fontWeight: "600",
  },
  quickSubGreen: {
    color: colors.pitchGreenText,
  },
  quickSubCyan: {
    color: colors.accentStart,
  },
  quickSubGold: {
    color: colors.gold,
  },
  matchList: {
    gap: spacing.sm,
  },
  emptyFixtureCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 14,
    paddingHorizontal: 14,
    gap: 3,
  },
  emptyFixtureTitle: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "600",
  },
  emptyFixtureSub: {
    color: colors.textMuted,
    fontSize: 11,
  },
  centerBox: {
    alignItems: "center",
    paddingVertical: spacing.xl,
    gap: spacing.sm,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "700",
  },
  bodyText: {
    color: colors.textSecondary,
    fontSize: 13,
    textAlign: "center",
  },
  resetFilterBtn: {
    marginTop: 4,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.pill,
    borderWidth: 1,
    borderColor: "rgba(0, 198, 255, 0.4)",
    backgroundColor: "rgba(0, 198, 255, 0.1)",
  },
  resetFilterText: {
    color: colors.accentStart,
    fontSize: 12,
    fontWeight: "700",
  },
  errorCard: {
    borderColor: "rgba(201, 75, 67, 0.45)",
    backgroundColor: "rgba(201, 75, 67, 0.1)",
    gap: 6,
  },
  errorTitle: {
    color: "#F5C0BC",
    fontSize: 15,
    fontWeight: "700",
  },
  errorBody: {
    color: "#F2A7A2",
    fontSize: 13,
    lineHeight: 19,
  },
  footerHint: {
    color: colors.textMuted,
    fontSize: 11,
    textAlign: "center",
    paddingTop: spacing.xs,
  },
});
