import React from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import {
  getDeliveryVisual,
  selectCurrentOver,
  type DeliveryTone,
} from "@krikbuzz/shared/lib/delivery";
import type { BallResponse, MatchResponse } from "@krikbuzz/shared/types/match";

import { colors, radius, spacing } from "@/theme/colors";

interface CurrentOverStripProps {
  match: MatchResponse;
  ballsAsc: BallResponse[];
}

function getToneColors(tone: DeliveryTone): {
  bg: string;
  border: string;
  text: string;
} {
  switch (tone) {
    case "wicket":
      return {
        bg: "rgba(201, 75, 67, 0.2)",
        border: "rgba(201, 75, 67, 0.6)",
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
        bg: "rgba(148, 163, 184, 0.16)",
        border: "rgba(148, 163, 184, 0.45)",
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

export const CurrentOverStrip = React.memo(function CurrentOverStrip({
  match,
  ballsAsc,
}: CurrentOverStripProps) {
  const over = selectCurrentOver(match, ballsAsc);

  if (!over) {
    return (
      <View style={styles.container}>
        <View style={styles.headerRow}>
          <Text style={styles.title}>Current Over</Text>
          <Text style={styles.meta}>Waiting for first delivery</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>
          Over {over.overNumber + 1}
          {over.isCompleted ? " (Complete)" : ""}
        </Text>
        <Text style={styles.meta}>
          {over.runsInOver} run{over.runsInOver === 1 ? "" : "s"}
          {over.wicketsInOver > 0
            ? ` · ${over.wicketsInOver} wkt${over.wicketsInOver === 1 ? "" : "s"}`
            : ""}
          {` · ${over.legalDeliveries}/6 legal`}
        </Text>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.strip}
      >
        {over.deliveries.map((ball) => {
          const visual = getDeliveryVisual(ball);
          const palette = getToneColors(visual.tone);
          return (
            <View
              key={ball.seq}
              accessibilityLabel={`Over ${ball.over_display}: ${visual.ariaLabel}`}
              style={styles.pillSlot}
            >
              <View
                style={[
                  styles.pill,
                  {
                    backgroundColor: palette.bg,
                    borderColor: palette.border,
                  },
                ]}
              >
                <Text style={[styles.pillText, { color: palette.text }]}>
                  {visual.label}
                </Text>
              </View>
              <Text style={styles.slotCaption}>
                {ball.is_legal_delivery ? ball.over_display : "ext"}
              </Text>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.xs,
    flexWrap: "wrap",
  },
  title: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "700",
  },
  meta: {
    color: colors.textMuted,
    fontSize: 12,
    fontFamily: "monospace",
  },
  strip: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingVertical: 2,
  },
  pillSlot: {
    alignItems: "center",
    gap: 3,
  },
  pill: {
    minWidth: 38,
    height: 36,
    paddingHorizontal: 8,
    borderRadius: radius.pill,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  pillText: {
    fontSize: 12,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  slotCaption: {
    color: colors.textMuted,
    fontSize: 9,
    fontFamily: "monospace",
  },
});
