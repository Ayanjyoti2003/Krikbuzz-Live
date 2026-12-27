import React from "react";
import { StyleSheet, Text, View } from "react-native";
import type {
  BowlerScorecardRow,
  CreaseBatter,
  CurrentCreaseState,
} from "@krikbuzz/shared/types/match";

import { colors, radius, spacing } from "@/theme/colors";

interface CreaseCardProps {
  crease: CurrentCreaseState;
  status: string;
}

/** Compact geometric cricket bat icon (zero extra icon-package dependency). */
function BatIcon() {
  return (
    <View
      style={styles.batIcon}
      accessibilityLabel="On strike"
    >
      <View style={styles.batHandle} />
      <View style={styles.batBlade} />
    </View>
  );
}

function fmtRate(value: number | null, digits: number): string {
  return value === null ? "—" : value.toFixed(digits);
}

function BatterRow({ batter }: { batter: CreaseBatter }) {
  return (
    <View
      style={[
        styles.row,
        batter.is_striker && styles.strikerRow,
      ]}
    >
      <View style={styles.nameCell}>
        {batter.is_striker ? <BatIcon /> : <View style={styles.batPlaceholder} />}
        <Text
          style={[
            styles.playerName,
            batter.is_striker && styles.strikerName,
          ]}
          numberOfLines={1}
        >
          {batter.name}
          {batter.is_striker ? "*" : ""}
        </Text>
      </View>
      <Text style={styles.statMain}>{batter.runs}</Text>
      <Text style={styles.statCell}>{batter.balls_faced}</Text>
      <Text style={styles.statCell}>{batter.fours}</Text>
      <Text style={styles.statCell}>{batter.sixes}</Text>
      <Text style={styles.statWide}>{fmtRate(batter.strike_rate, 1)}</Text>
    </View>
  );
}

function BowlerRow({ bowler }: { bowler: BowlerScorecardRow }) {
  return (
    <View style={styles.row}>
      <View style={styles.nameCell}>
        <View style={styles.ballDot} />
        <Text style={styles.playerName} numberOfLines={1}>
          {bowler.name}
        </Text>
      </View>
      <Text style={styles.statMain}>{bowler.overs}</Text>
      <Text style={styles.statCell}>{bowler.maidens}</Text>
      <Text style={styles.statCell}>{bowler.runs_conceded}</Text>
      <Text style={styles.statWkt}>{bowler.wickets}</Text>
      <Text style={styles.statWide}>{fmtRate(bowler.economy, 2)}</Text>
    </View>
  );
}

export const CreaseCard = React.memo(function CreaseCard({
  crease,
  status,
}: CreaseCardProps) {
  if (status !== "live") return null;

  const hasBatters = Boolean(crease.striker || crease.non_striker);
  const hasBowler = Boolean(crease.bowler);

  if (!hasBatters && !hasBowler) {
    return (
      <View style={styles.card}>
        <Text style={styles.sectionTitle}>At the Crease</Text>
        <Text style={styles.mutedNote}>
          {crease.strike_is_authoritative
            ? "Waiting for batters to take guard."
            : "Authoritative strike tracking starts with the next delivery."}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.card}>
      {hasBatters ? (
        <View style={styles.block}>
          <View style={styles.headerRow}>
            <Text style={styles.sectionTitle}>BATTER</Text>
            <Text style={styles.hdrMain}>R</Text>
            <Text style={styles.hdrCell}>B</Text>
            <Text style={styles.hdrCell}>4s</Text>
            <Text style={styles.hdrCell}>6s</Text>
            <Text style={styles.hdrWide}>SR</Text>
          </View>
          {crease.striker ? <BatterRow batter={crease.striker} /> : null}
          {crease.non_striker ? <BatterRow batter={crease.non_striker} /> : null}
        </View>
      ) : (
        <View style={styles.block}>
          <Text style={styles.sectionTitle}>AT THE CREASE</Text>
          <Text style={styles.mutedNote}>
            Authoritative strike tracking starts with the next delivery.
          </Text>
        </View>
      )}

      {hasBowler ? (
        <View style={[styles.block, styles.bowlerBlock]}>
          <View style={styles.headerRow}>
            <Text style={styles.sectionTitle}>BOWLER</Text>
            <Text style={styles.hdrMain}>O</Text>
            <Text style={styles.hdrCell}>M</Text>
            <Text style={styles.hdrCell}>R</Text>
            <Text style={styles.hdrCell}>W</Text>
            <Text style={styles.hdrWide}>ECON</Text>
          </View>
          {crease.bowler ? <BowlerRow bowler={crease.bowler} /> : null}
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
    padding: spacing.md,
    gap: 10,
  },
  block: {
    gap: 5,
  },
  bowlerBlock: {
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 10,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 4,
  },
  sectionTitle: {
    flex: 1,
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.6,
  },
  hdrMain: {
    width: 34,
    textAlign: "right",
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "700",
  },
  hdrCell: {
    width: 28,
    textAlign: "right",
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "700",
  },
  hdrWide: {
    width: 44,
    textAlign: "right",
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "700",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 5,
    paddingHorizontal: 4,
    borderRadius: radius.sm,
  },
  strikerRow: {
    backgroundColor: "rgba(0, 198, 255, 0.08)",
  },
  nameCell: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingRight: 6,
  },
  batIcon: {
    width: 12,
    height: 14,
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "32deg" }],
  },
  batHandle: {
    width: 2,
    height: 5,
    backgroundColor: colors.textSecondary,
    borderRadius: 1,
  },
  batBlade: {
    width: 5,
    height: 8,
    backgroundColor: colors.accentStart,
    borderRadius: 1.5,
  },
  batPlaceholder: {
    width: 12,
  },
  ballDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: "#EF4444",
    marginHorizontal: 2,
  },
  playerName: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "600",
    flexShrink: 1,
  },
  strikerName: {
    color: colors.text,
    fontWeight: "700",
  },
  statMain: {
    width: 34,
    textAlign: "right",
    color: colors.text,
    fontSize: 13,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  statCell: {
    width: 28,
    textAlign: "right",
    color: colors.textSecondary,
    fontSize: 12,
    fontFamily: "monospace",
  },
  statWkt: {
    width: 28,
    textAlign: "right",
    color: colors.accentStart,
    fontSize: 12,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  statWide: {
    width: 44,
    textAlign: "right",
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: "monospace",
  },
  mutedNote: {
    color: colors.textMuted,
    fontSize: 12,
    lineHeight: 17,
  },
});
