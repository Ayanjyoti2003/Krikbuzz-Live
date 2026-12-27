import React from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { LeaderboardEntry } from "@krikbuzz/shared/types/predictions";

import { SurfaceCard } from "@/components/SurfaceCard";
import { colors, radius, spacing } from "@/theme/colors";

interface LeaderboardProps {
  entries: LeaderboardEntry[];
  currentUserId: string | null;
  isLoading: boolean;
  error: string | null;
  onRefresh: () => void;
}

function getRankStyle(rank: number): {
  bg: string;
  border: string;
  text: string;
} {
  if (rank === 1) {
    return {
      bg: "rgba(250, 204, 21, 0.18)",
      border: "rgba(250, 204, 21, 0.55)",
      text: "#FDE047",
    };
  }
  if (rank === 2) {
    return {
      bg: "rgba(203, 213, 225, 0.16)",
      border: "rgba(203, 213, 225, 0.45)",
      text: "#E2E8F0",
    };
  }
  if (rank === 3) {
    return {
      bg: "rgba(217, 119, 6, 0.18)",
      border: "rgba(217, 119, 6, 0.5)",
      text: "#FDBA74",
    };
  }
  return {
    bg: colors.surfaceElevated,
    border: colors.borderStrong,
    text: colors.textSecondary,
  };
}

export const Leaderboard = React.memo(function Leaderboard({
  entries,
  currentUserId,
  isLoading,
  error,
  onRefresh,
}: LeaderboardProps) {
  return (
    <SurfaceCard style={styles.card}>
      <View style={styles.headerRow}>
        <View>
          <Text style={styles.title}>Live Leaderboard</Text>
          <Text style={styles.subtitle}>
            Cumulative prediction points for this match
          </Text>
        </View>
        <Pressable
          onPress={onRefresh}
          accessibilityRole="button"
          accessibilityLabel="Refresh leaderboard"
          hitSlop={8}
        >
          <Text style={styles.refreshText}>Refresh</Text>
        </Pressable>
      </View>

      {isLoading ? (
        <View style={styles.loadingBox}>
          <ActivityIndicator color={colors.accentStart} size="small" />
          <Text style={styles.emptyBody}>Loading rankings…</Text>
        </View>
      ) : error ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={onRefresh} hitSlop={8}>
            <Text style={styles.refreshText}>Try again</Text>
          </Pressable>
        </View>
      ) : entries.length === 0 ? (
        <View style={styles.emptyBox}>
          <Text style={styles.emptyTitle}>No scored predictions yet</Text>
          <Text style={styles.emptyBody}>
            Standings update automatically when an over with predictions completes.
          </Text>
        </View>
      ) : (
        <View style={styles.list}>
          {entries.map((entry) => {
            const isMe = currentUserId !== null && entry.user_id === currentUserId;
            const rankPalette = getRankStyle(entry.rank);
            return (
              <View
                key={entry.user_id}
                style={[styles.row, isMe && styles.rowHighlight]}
              >
                <View
                  style={[
                    styles.rankBadge,
                    {
                      backgroundColor: rankPalette.bg,
                      borderColor: rankPalette.border,
                    },
                  ]}
                >
                  <Text style={[styles.rankText, { color: rankPalette.text }]}>
                    {entry.rank}
                  </Text>
                </View>

                <View style={styles.playerCol}>
                  <View style={styles.nameRow}>
                    <Text style={styles.playerName} numberOfLines={1}>
                      {entry.user_name}
                    </Text>
                    {isMe ? (
                      <Text style={styles.youTag}>YOU</Text>
                    ) : null}
                  </View>
                  <Text style={styles.statsText}>
                    {entry.exact_hits} exact · {entry.predictions_scored} scored
                  </Text>
                </View>

                <View style={styles.pointsCol}>
                  <Text style={styles.pointsValue}>{entry.total_points}</Text>
                  <Text style={styles.pointsUnit}>pts</Text>
                </View>
              </View>
            );
          })}
        </View>
      )}
    </SurfaceCard>
  );
});

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.xs,
  },
  title: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "800",
  },
  subtitle: {
    color: colors.textMuted,
    fontSize: 11,
    marginTop: 2,
  },
  refreshText: {
    color: colors.accentStart,
    fontSize: 12,
    fontWeight: "700",
  },
  loadingBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: spacing.sm,
  },
  emptyBox: {
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 4,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "700",
  },
  emptyBody: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  errorBox: {
    backgroundColor: "rgba(201, 75, 67, 0.12)",
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: "rgba(201, 75, 67, 0.42)",
    padding: 12,
    gap: 6,
  },
  errorText: {
    color: "#F2A7A2",
    fontSize: 12,
  },
  list: {
    gap: 8,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 11,
  },
  rowHighlight: {
    borderColor: colors.pitchGreenBright,
    backgroundColor: colors.pitchGreenTint,
  },
  rankBadge: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  rankText: {
    fontSize: 12,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  playerCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  nameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  playerName: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "700",
    flexShrink: 1,
  },
  youTag: {
    color: colors.gold,
    backgroundColor: colors.goldTint,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    fontSize: 9,
    fontWeight: "800",
    overflow: "hidden",
  },
  statsText: {
    color: colors.textMuted,
    fontSize: 11,
  },
  pointsCol: {
    alignItems: "flex-end",
    flexShrink: 0,
  },
  pointsValue: {
    color: colors.text,
    fontSize: 18,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  pointsUnit: {
    color: colors.textMuted,
    fontSize: 9,
    fontWeight: "700",
    textTransform: "uppercase",
  },
});
