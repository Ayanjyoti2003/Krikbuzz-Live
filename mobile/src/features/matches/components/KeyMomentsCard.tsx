import React, { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { KeyMoment, KeyMomentKind } from "@krikbuzz/shared/types/match";

import { colors, radius, spacing } from "@/theme/colors";

interface KeyMomentsCardProps {
  moments: KeyMoment[];
}

function getKindStyle(kind: KeyMomentKind): {
  bg: string;
  border: string;
  text: string;
  tag: string;
} {
  switch (kind) {
    case "wicket":
      return {
        bg: "rgba(201, 75, 67, 0.18)",
        border: "rgba(201, 75, 67, 0.55)",
        text: "#F2A7A2",
        tag: "W",
      };
    case "six":
      return {
        bg: colors.goldTint,
        border: colors.goldBorder,
        text: colors.gold,
        tag: "6",
      };
    case "four":
      return {
        bg: colors.pitchGreenTint,
        border: colors.pitchGreenBright,
        text: colors.pitchGreenText,
        tag: "4",
      };
    case "team_milestone":
      return {
        bg: colors.goldTint,
        border: colors.goldBorder,
        text: colors.gold,
        tag: "★",
      };
    case "innings_completed":
    case "match_completed":
      return {
        bg: colors.pitchGreen,
        border: colors.pitchGreenBright,
        text: colors.pitchGreenText,
        tag: "END",
      };
    case "end_of_over":
    default:
      return {
        bg: colors.surfaceElevated,
        border: colors.borderStrong,
        text: colors.textSecondary,
        tag: "OV",
      };
  }
}

export const KeyMomentsCard = React.memo(function KeyMomentsCard({
  moments,
}: KeyMomentsCardProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <View style={styles.card}>
      <Pressable
        onPress={() => setExpanded((prev) => !prev)}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        style={styles.toggleHeader}
      >
        <View style={styles.toggleLeft}>
          <Text style={styles.title}>Key Moments</Text>
          <Text style={styles.summary}>
            {moments.length === 0
              ? "No milestones or boundaries yet"
              : `${moments.length} highlight${moments.length === 1 ? "" : "s"}`}
          </Text>
        </View>
        <Text style={styles.chevron}>{expanded ? "Hide" : "Show"}</Text>
      </Pressable>

      {expanded ? (
        <View style={styles.body}>
          {moments.length === 0 ? (
            <Text style={styles.emptyText}>
              Key wickets, boundaries, milestones, and over summaries will appear here.
            </Text>
          ) : (
            moments.map((m) => {
              const badge = getKindStyle(m.kind);
              return (
                <View key={m.id} style={styles.item}>
                  <View
                    style={[
                      styles.badge,
                      { backgroundColor: badge.bg, borderColor: badge.border },
                    ]}
                  >
                    <Text style={[styles.badgeText, { color: badge.text }]}>
                      {badge.tag}
                    </Text>
                  </View>
                  <View style={styles.itemBody}>
                    <View style={styles.itemTop}>
                      <Text style={styles.itemTitle}>{m.title}</Text>
                      <Text style={styles.itemMeta}>
                        {m.innings === 2 ? "2nd · " : ""}
                        {m.over_display} · {m.score}
                      </Text>
                    </View>
                    <Text style={styles.itemDesc}>{m.description}</Text>
                    {m.has_ai_commentary ? (
                      <Text style={styles.aiTag}>Stored AI commentary</Text>
                    ) : null}
                  </View>
                </View>
              );
            })
          )}
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
  },
  toggleHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    padding: spacing.md,
    gap: spacing.sm,
  },
  toggleLeft: {
    flex: 1,
    gap: 2,
  },
  title: {
    color: colors.ivory,
    fontSize: 14,
    fontWeight: "700",
  },
  summary: {
    color: colors.textMuted,
    fontSize: 12,
  },
  chevron: {
    color: colors.gold,
    fontSize: 12,
    fontWeight: "700",
  },
  body: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    padding: spacing.md,
    gap: 10,
  },
  item: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  badge: {
    minWidth: 34,
    height: 28,
    paddingHorizontal: 6,
    borderRadius: radius.sm,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
  },
  badgeText: {
    fontSize: 10,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  itemBody: {
    flex: 1,
    gap: 2,
  },
  itemTop: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  itemTitle: {
    color: colors.text,
    fontSize: 12,
    fontWeight: "700",
  },
  itemMeta: {
    color: colors.textMuted,
    fontSize: 10,
    fontFamily: "monospace",
  },
  itemDesc: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  aiTag: {
    color: colors.gold,
    fontSize: 9,
    fontWeight: "700",
    marginTop: 2,
  },
  emptyText: {
    color: colors.textMuted,
    fontSize: 12,
    lineHeight: 17,
  },
});
