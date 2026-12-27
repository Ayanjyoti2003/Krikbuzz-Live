import React from "react";
import { Link } from "expo-router";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  classifyPredictionOutcome,
  formatBucketLabel,
  formatOverNumber,
  formatPredictionStatusLabel,
} from "@krikbuzz/shared/lib/predictions";
import { formatInningsLabel } from "@krikbuzz/shared/lib/delivery";
import type { PredictionResponse } from "@krikbuzz/shared/types/predictions";

import { SurfaceCard } from "@/components/SurfaceCard";
import { colors, radius, spacing } from "@/theme/colors";

interface PredictionHistoryProps {
  predictions: PredictionResponse[];
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  onRefresh: () => void;
}

function getStatusPalette(pred: PredictionResponse): {
  bg: string;
  border: string;
  text: string;
} {
  if (pred.status === "locked") {
    return {
      bg: colors.goldTint,
      border: colors.goldBorder,
      text: colors.gold,
    };
  }
  if (pred.status === "scored") {
    const outcome = classifyPredictionOutcome(pred);
    if (outcome === "exact") {
      return {
        bg: colors.pitchGreenTint,
        border: colors.pitchGreenBright,
        text: colors.pitchGreenText,
      };
    }
    if (outcome === "close") {
      return {
        bg: "rgba(0, 198, 255, 0.12)",
        border: "rgba(0, 198, 255, 0.38)",
        text: colors.accentStart,
      };
    }
    return {
      bg: "rgba(201, 75, 67, 0.14)",
      border: "rgba(201, 75, 67, 0.42)",
      text: "#F2A7A2",
    };
  }
  return {
    bg: colors.background,
    border: colors.borderStrong,
    text: colors.textSecondary,
  };
}

export const PredictionHistory = React.memo(function PredictionHistory({
  predictions,
  isAuthenticated,
  isLoading,
  error,
  onRefresh,
}: PredictionHistoryProps) {
  return (
    <SurfaceCard style={styles.card}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>Your Prediction History</Text>
        {isAuthenticated ? (
          <Pressable
            onPress={onRefresh}
            accessibilityRole="button"
            accessibilityLabel="Refresh prediction history"
            hitSlop={8}
          >
            <Text style={styles.refreshText}>Refresh</Text>
          </Pressable>
        ) : null}
      </View>

      {!isAuthenticated ? (
        <View style={styles.emptyBox}>
          <Text style={styles.emptyBody}>
            Sign in to view your submitted predictions and earned points.
          </Text>
          <Link href="/login" asChild>
            <Pressable style={styles.linkBtn}>
              <Text style={styles.linkBtnText}>Sign In</Text>
            </Pressable>
          </Link>
        </View>
      ) : isLoading ? (
        <View style={styles.loadingBox}>
          <ActivityIndicator color={colors.accentStart} size="small" />
          <Text style={styles.emptyBody}>Loading predictions…</Text>
        </View>
      ) : error ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={onRefresh} hitSlop={8}>
            <Text style={styles.retryText}>Try again</Text>
          </Pressable>
        </View>
      ) : predictions.length === 0 ? (
        <View style={styles.emptyBox}>
          <Text style={styles.emptyTitle}>No predictions yet</Text>
          <Text style={styles.emptyBody}>
            Lock in your first run bucket above to track results here.
          </Text>
        </View>
      ) : (
        <View style={styles.list}>
          {predictions.map((pred) => {
            const palette = getStatusPalette(pred);
            return (
              <View key={pred.id} style={styles.row}>
                <View style={styles.rowTop}>
                  <Text style={styles.overTitle}>
                    {formatInningsLabel(pred.innings)} ·{" "}
                    {formatOverNumber(pred.over)}
                  </Text>
                  <View
                    style={[
                      styles.statusPill,
                      {
                        backgroundColor: palette.bg,
                        borderColor: palette.border,
                      },
                    ]}
                  >
                    <Text style={[styles.statusText, { color: palette.text }]}>
                      {formatPredictionStatusLabel(pred)}
                    </Text>
                  </View>
                </View>

                <View style={styles.rowMeta}>
                  <Text style={styles.metaText}>
                    Pick:{" "}
                    <Text style={styles.metaBold}>
                      {formatBucketLabel(pred.bucket)}
                    </Text>
                  </Text>
                  {pred.actual_runs !== null ? (
                    <Text style={styles.metaText}>
                      Actual:{" "}
                      <Text style={styles.metaBold}>
                        {pred.actual_runs} runs
                      </Text>
                      {pred.actual_bucket ? ` (${pred.actual_bucket})` : ""}
                    </Text>
                  ) : null}
                  {pred.points_awarded !== null ? (
                    <Text style={styles.pointsText}>
                      +{pred.points_awarded} pts
                    </Text>
                  ) : null}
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
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.xs,
  },
  title: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "800",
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
    gap: 6,
    alignItems: "flex-start",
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
  linkBtn: {
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.accentStart,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  linkBtnText: {
    color: colors.accentStart,
    fontSize: 12,
    fontWeight: "700",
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
  retryText: {
    color: colors.accentStart,
    fontSize: 12,
    fontWeight: "700",
  },
  list: {
    gap: 8,
  },
  row: {
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 11,
    gap: 6,
  },
  rowTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    flexWrap: "wrap",
  },
  overTitle: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "700",
  },
  statusPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  statusText: {
    fontSize: 10,
    fontWeight: "800",
  },
  rowMeta: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 10,
  },
  metaText: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  metaBold: {
    color: colors.text,
    fontWeight: "700",
  },
  pointsText: {
    color: colors.pitchGreenText,
    fontSize: 12,
    fontWeight: "800",
    fontFamily: "monospace",
  },
});
