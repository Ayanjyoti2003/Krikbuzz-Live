import React from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  formatDismissal,
  formatExtraType,
  getDeliveryVisual,
  type DeliveryTone,
} from "@krikbuzz/shared/lib/delivery";
import type { BallResponse } from "@krikbuzz/shared/types/match";

import { colors, radius, spacing } from "@/theme/colors";

interface BallFeedItemProps {
  ball: BallResponse;
}

function getBadgeStyle(tone: DeliveryTone): {
  bg: string;
  border: string;
  text: string;
} {
  switch (tone) {
    case "wicket":
      return {
        bg: "rgba(201, 75, 67, 0.2)",
        border: "rgba(201, 75, 67, 0.55)",
        text: "#F2A7A2",
      };
    case "six":
      return {
        bg: colors.goldTint,
        border: colors.goldBorder,
        text: colors.gold,
      };
    case "four":
      return {
        bg: colors.pitchGreenTint,
        border: colors.pitchGreenBright,
        text: colors.pitchGreenText,
      };
    case "wide":
    case "no_ball":
      return {
        bg: "rgba(213, 169, 95, 0.14)",
        border: "rgba(213, 169, 95, 0.45)",
        text: colors.gold,
      };
    case "bye":
      return {
        bg: "rgba(148, 163, 184, 0.14)",
        border: "rgba(148, 163, 184, 0.4)",
        text: "#CBD5E1",
      };
    case "runs":
      return {
        bg: colors.surfaceElevated,
        border: colors.borderStrong,
        text: colors.text,
      };
    case "dot":
    default:
      return {
        bg: colors.background,
        border: colors.border,
        text: colors.textMuted,
      };
  }
}

export const BallFeedItem = React.memo(function BallFeedItem({
  ball,
}: BallFeedItemProps) {
  const visual = getDeliveryVisual(ball);
  const badge = getBadgeStyle(visual.tone);
  const commentaryText = ball.ai_commentary ?? ball.commentary;
  const extraLabel = formatExtraType(ball.extra_type);

  return (
    <View
      style={[
        styles.row,
        ball.is_wicket && styles.wicketRow,
        !ball.is_wicket && ball.batter_runs >= 4 && styles.boundaryRow,
      ]}
    >
      <View style={styles.leftCol}>
        <Text style={styles.overText}>{ball.over_display}</Text>
        <View
          style={[
            styles.badge,
            { backgroundColor: badge.bg, borderColor: badge.border },
          ]}
        >
          <Text style={[styles.badgeText, { color: badge.text }]}>
            {visual.label}
          </Text>
        </View>
      </View>

      <View style={styles.body}>
        <View style={styles.topLine}>
          <Text style={styles.matchup} numberOfLines={1}>
            {ball.bowler} to {ball.batter}
          </Text>
          <Text style={styles.seqTag}>#{ball.seq}</Text>
        </View>

        <View style={styles.chipsRow}>
          <Text style={styles.runsSummary}>
            {ball.total_runs} run{ball.total_runs === 1 ? "" : "s"}
          </Text>
          {extraLabel ? (
            <View style={styles.extraChip}>
              <Text style={styles.extraChipText}>
                {extraLabel}
                {ball.extras > 0 ? ` +${ball.extras}` : ""}
              </Text>
            </View>
          ) : null}
          {!ball.is_legal_delivery ? (
            <Text style={styles.illegalHint}>Re-bowl</Text>
          ) : null}
          {ball.is_wicket ? (
            <View style={styles.wicketChip}>
              <Text style={styles.wicketChipText}>
                {formatDismissal(ball.dismissal_type)}
              </Text>
            </View>
          ) : null}
        </View>

        {commentaryText ? (
          <View style={styles.commentaryWrap}>
            <Text style={styles.commentaryText}>{commentaryText}</Text>
            {ball.commentary_source === "groq" ? (
              <Text style={styles.aiTag}>AI</Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    gap: spacing.sm,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
  },
  wicketRow: {
    borderColor: "rgba(201, 75, 67, 0.45)",
    backgroundColor: "rgba(201, 75, 67, 0.08)",
  },
  boundaryRow: {
    borderColor: colors.pitchGreenBright,
  },
  leftCol: {
    width: 46,
    alignItems: "center",
    gap: 5,
    flexShrink: 0,
  },
  overText: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: "700",
    fontFamily: "monospace",
  },
  badge: {
    minWidth: 38,
    paddingHorizontal: 6,
    height: 30,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 11,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  body: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  topLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  matchup: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "700",
    flex: 1,
  },
  seqTag: {
    color: colors.textMuted,
    fontSize: 10,
    fontFamily: "monospace",
  },
  chipsRow: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 6,
  },
  runsSummary: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  extraChip: {
    backgroundColor: colors.goldTint,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  extraChipText: {
    color: colors.gold,
    fontSize: 10,
    fontWeight: "700",
  },
  illegalHint: {
    color: colors.textMuted,
    fontSize: 10,
    fontStyle: "italic",
  },
  wicketChip: {
    backgroundColor: "rgba(201, 75, 67, 0.18)",
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  wicketChipText: {
    color: "#F2A7A2",
    fontSize: 10,
    fontWeight: "700",
  },
  commentaryWrap: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
    marginTop: 2,
  },
  commentaryText: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  aiTag: {
    color: colors.gold,
    backgroundColor: colors.goldTint,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.4,
    overflow: "hidden",
  },
});
