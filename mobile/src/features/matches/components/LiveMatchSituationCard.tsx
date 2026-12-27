import React, { useMemo } from "react";
import { StyleSheet, Text, View } from "react-native";
import { selectLiveMatchSituation } from "@krikbuzz/shared/lib/scorecard";
import type {
  CreaseBatter,
  MatchScorecardResponse,
} from "@krikbuzz/shared/types/match";

import { CricketBallIcon } from "@/components/CricketBallIcon";
import { colors, radius, spacing } from "@/theme/colors";

interface LiveMatchSituationCardProps {
  scorecard: MatchScorecardResponse | null;
}

/** Minimal geometric cricket bat icon (zero extra icon-package dependency). */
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

function fmtStrikeRate(sr: number | null): string {
  return sr === null ? "—" : sr.toFixed(1);
}

function BatterPanel({
  batter,
  isStrikerSlot,
}: {
  batter: CreaseBatter | null;
  isStrikerSlot: boolean;
}) {
  return (
    <View
      style={[
        styles.batterPanel,
        isStrikerSlot && batter ? styles.strikerPanel : styles.nonStrikerPanel,
      ]}
      accessibilityRole="text"
      accessibilityLabel={
        batter
          ? `${isStrikerSlot ? "Striker" : "Non-striker"} ${batter.name}, ${batter.runs} runs off ${batter.balls_faced} balls`
          : `${isStrikerSlot ? "Striker" : "Non-striker"} unavailable`
      }
    >
      <View style={styles.batterNameRow}>
        {isStrikerSlot && batter ? <BatIcon /> : null}
        <Text
          style={[
            styles.batterName,
            isStrikerSlot && batter && styles.strikerName,
          ]}
          numberOfLines={1}
        >
          {batter ? batter.name : "—"}
        </Text>
      </View>

      <View
        style={[
          styles.roleTag,
          isStrikerSlot && batter ? styles.strikerTag : styles.nonStrikerTag,
        ]}
      >
        <Text
          style={[
            styles.roleTagText,
            isStrikerSlot && batter
              ? styles.strikerTagText
              : styles.nonStrikerTagText,
          ]}
        >
          {isStrikerSlot ? "STRIKER" : "NON-STRIKER"}
        </Text>
      </View>

      {batter ? (
        <>
          <Text style={styles.batterScore} numberOfLines={1}>
            {batter.runs}
            {!batter.is_out ? "*" : ""}{" "}
            <Text style={styles.batterBalls}>({batter.balls_faced})</Text>
          </Text>
          <Text style={styles.batterMeta} numberOfLines={1}>
            4s {batter.fours} · 6s {batter.sixes} · SR{" "}
            {fmtStrikeRate(batter.strike_rate)}
          </Text>
        </>
      ) : (
        <>
          <Text style={styles.batterScore}>—</Text>
          <Text style={styles.batterMeta}>—</Text>
        </>
      )}
    </View>
  );
}

/**
 * Compact Live Match Situation card placed immediately below the main scoreboard.
 * Displays strictly authoritative backend/scorecard striker, non-striker,
 * unbroken partnership, and current bowler figures with zero frontend strike math.
 */
export const LiveMatchSituationCard = React.memo(
  function LiveMatchSituationCard({ scorecard }: LiveMatchSituationCardProps) {
    const situation = useMemo(
      () => selectLiveMatchSituation(scorecard),
      [scorecard]
    );

    if (!situation) return null;

    const showLegacyWarning = !situation.strike_is_authoritative;
    const hasNoBattersYet = !situation.striker && !situation.non_striker;

    return (
      <View style={styles.card}>
        <Text style={styles.headerLabel}>LIVE MATCH SITUATION</Text>

        {showLegacyWarning ? (
          <View style={styles.legacyNote}>
            <Text style={styles.legacyNoteText}>
              Authoritative strike tracking starts with the next delivery.
            </Text>
          </View>
        ) : hasNoBattersYet ? (
          <View style={styles.legacyNote}>
            <Text style={styles.legacyNoteText}>
              Waiting for batters to take guard.
            </Text>
          </View>
        ) : null}

        <View style={styles.battersRow}>
          <BatterPanel batter={situation.striker} isStrikerSlot />
          <BatterPanel batter={situation.non_striker} isStrikerSlot={false} />
        </View>

        <View style={styles.partnershipBar}>
          <View style={styles.partnershipLeft}>
            <Text style={styles.partnershipTitle}>Current partnership</Text>
            <Text style={styles.partnershipSub}>Runs · Balls faced</Text>
          </View>
          <Text style={styles.partnershipValue}>
            {situation.partnership
              ? `${situation.partnership.runs} (${situation.partnership.balls})`
              : "—"}
          </Text>
        </View>

        <View style={styles.bowlerRow}>
          <View style={styles.bowlerLeft}>
            <CricketBallIcon size={18} />
            <View style={styles.bowlerTextCol}>
              <Text style={styles.bowlerName} numberOfLines={1}>
                {situation.bowler ? situation.bowler.name : "—"}
              </Text>
              <Text style={styles.bowlerSub}>Current bowler</Text>
            </View>
          </View>

          <View style={styles.bowlerRight}>
            <Text style={styles.bowlerFigures} numberOfLines={1}>
              {situation.bowler_figures ?? "—"}
            </Text>
            <Text style={styles.bowlerSub}>
              {situation.bowler
                ? `O - M - R - W · Econ ${situation.bowler_economy}`
                : "O - M - R - W"}
            </Text>
          </View>
        </View>
      </View>
    );
  }
);

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 10,
  },
  headerLabel: {
    color: colors.textSecondary,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.7,
  },
  legacyNote: {
    backgroundColor: colors.background,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  legacyNoteText: {
    color: colors.textMuted,
    fontSize: 11,
    lineHeight: 16,
  },
  battersRow: {
    flexDirection: "row",
    gap: spacing.xs,
  },
  batterPanel: {
    flex: 1,
    minWidth: 0,
    borderRadius: radius.md,
    borderWidth: 1,
    padding: 10,
    gap: 5,
  },
  strikerPanel: {
    backgroundColor: colors.pitchGreenTint,
    borderColor: colors.pitchGreenBright,
  },
  nonStrikerPanel: {
    backgroundColor: colors.background,
    borderColor: colors.border,
  },
  batterNameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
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
    backgroundColor: colors.gold,
    borderRadius: 1.5,
  },
  batterName: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "700",
    flexShrink: 1,
  },
  strikerName: {
    color: colors.text,
  },
  roleTag: {
    alignSelf: "flex-start",
    borderRadius: radius.pill,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  strikerTag: {
    backgroundColor: colors.goldTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
  },
  nonStrikerTag: {
    backgroundColor: "transparent",
    paddingHorizontal: 0,
  },
  roleTagText: {
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
  strikerTagText: {
    color: colors.gold,
  },
  nonStrikerTagText: {
    color: colors.textMuted,
  },
  batterScore: {
    color: colors.ivory,
    fontSize: 22,
    fontWeight: "800",
    fontFamily: "monospace",
    letterSpacing: -0.5,
    marginTop: 1,
  },
  batterBalls: {
    color: colors.textSecondary,
    fontSize: 15,
    fontWeight: "600",
  },
  batterMeta: {
    color: colors.textMuted,
    fontSize: 10,
    fontFamily: "monospace",
  },
  partnershipBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: spacing.sm,
  },
  partnershipLeft: {
    gap: 1,
    flexShrink: 1,
  },
  partnershipTitle: {
    color: colors.text,
    fontSize: 12,
    fontWeight: "700",
  },
  partnershipSub: {
    color: colors.textMuted,
    fontSize: 10,
  },
  partnershipValue: {
    color: colors.gold,
    fontSize: 16,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  bowlerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: 9,
    gap: spacing.sm,
  },
  bowlerLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  bowlerTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  bowlerName: {
    color: colors.ivory,
    fontSize: 13,
    fontWeight: "700",
  },
  bowlerRight: {
    alignItems: "flex-end",
    gap: 1,
  },
  bowlerFigures: {
    color: colors.ivory,
    fontSize: 13,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  bowlerSub: {
    color: colors.textMuted,
    fontSize: 10,
  },
});
