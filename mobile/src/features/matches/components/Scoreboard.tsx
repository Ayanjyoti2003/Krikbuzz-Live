import React from "react";
import { StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import type { MatchResponse } from "@krikbuzz/shared/types/match";

import { colors, radius, spacing } from "@/theme/colors";

interface ScoreboardProps {
  match: MatchResponse;
}

export const Scoreboard = React.memo(function Scoreboard({ match }: ScoreboardProps) {
  const runsNeeded =
    match.target !== null && match.innings === 2
      ? Math.max(0, match.target - match.runs)
      : null;
  const ballsRemaining =
    match.target !== null && match.innings === 2
      ? Math.max(0, match.total_overs * 6 - match.legal_balls)
      : null;

  return (
    <View style={styles.card}>
      <LinearGradient
        colors={[colors.pitchGreenBright, colors.gold]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 0 }}
        style={styles.accentStrip}
      />

      <View style={styles.body}>
        <Text style={styles.battingLabel} numberOfLines={1}>
          {match.batting_team}
        </Text>
        <Text style={styles.bowlingLabel} numberOfLines={1}>
          Bowling: {match.bowling_team}
        </Text>

        <View style={styles.scoreRow}>
          <Text style={styles.scoreText}>
            {match.runs}/{match.wickets}
          </Text>
          <View style={styles.oversBlock}>
            <Text style={styles.oversText}>{match.overs} ov</Text>
            <Text style={styles.totalOversText}>of {match.total_overs}</Text>
          </View>
        </View>

        <View style={styles.metricsRow}>
          <View style={styles.metricBox}>
            <Text style={styles.metricLabel}>CRR</Text>
            <Text style={styles.metricValue}>{match.run_rate.toFixed(2)}</Text>
          </View>
          <View style={styles.metricBox}>
            <Text style={styles.metricLabel}>BALLS</Text>
            <Text style={styles.metricValue}>{match.legal_balls}</Text>
          </View>
          {match.target !== null ? (
            <View style={styles.metricBox}>
              <Text style={styles.metricLabel}>TARGET</Text>
              <Text style={[styles.metricValue, styles.goldValue]}>
                {match.target}
              </Text>
            </View>
          ) : null}
          {match.required_run_rate !== null ? (
            <View style={styles.metricBox}>
              <Text style={styles.metricLabel}>RRR</Text>
              <Text style={[styles.metricValue, styles.accentValue]}>
                {match.required_run_rate.toFixed(2)}
              </Text>
            </View>
          ) : null}
        </View>

        {runsNeeded !== null &&
        ballsRemaining !== null &&
        match.status === "live" ? (
          <View style={styles.chaseBar}>
            <Text style={styles.chaseText}>
              Need <Text style={styles.chaseHighlight}>{runsNeeded}</Text> run
              {runsNeeded === 1 ? "" : "s"} from{" "}
              <Text style={styles.chaseHighlight}>{ballsRemaining}</Text> legal
              ball{ballsRemaining === 1 ? "" : "s"}
            </Text>
          </View>
        ) : null}

        {match.first_innings_runs !== null ? (
          <View style={styles.summaryBar}>
            <Text style={styles.summaryText}>
              1st Innings: {match.first_innings_runs}/
              {match.first_innings_wickets ?? 0}
              {match.first_innings_overs
                ? ` (${match.first_innings_overs} ov)`
                : ""}
            </Text>
          </View>
        ) : null}

        {match.result ? (
          <View style={styles.resultBar}>
            <Text style={styles.resultText}>{match.result}</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.surfaceElevated,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    overflow: "hidden",
  },
  accentStrip: {
    height: 3,
    width: "100%",
  },
  body: {
    padding: spacing.md,
    gap: 6,
  },
  battingLabel: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "800",
  },
  bowlingLabel: {
    color: colors.textMuted,
    fontSize: 12,
  },
  scoreRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 12,
    marginTop: 6,
    flexWrap: "wrap",
  },
  scoreText: {
    color: colors.ivory,
    fontSize: 44,
    fontWeight: "800",
    fontFamily: "monospace",
    letterSpacing: -1,
  },
  oversBlock: {
    gap: 1,
  },
  oversText: {
    color: colors.textSecondary,
    fontSize: 17,
    fontWeight: "700",
    fontFamily: "monospace",
  },
  totalOversText: {
    color: colors.textMuted,
    fontSize: 11,
  },
  metricsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  metricBox: {
    flexGrow: 1,
    minWidth: 70,
    backgroundColor: colors.background,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  metricLabel: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.6,
  },
  metricValue: {
    color: colors.ivory,
    fontSize: 15,
    fontWeight: "800",
    fontFamily: "monospace",
    marginTop: 2,
  },
  goldValue: {
    color: colors.gold,
  },
  accentValue: {
    color: colors.accentStart,
  },
  chaseBar: {
    marginTop: 6,
    backgroundColor: colors.pitchGreenTint,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.pitchGreenBright,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  chaseText: {
    color: colors.ivory,
    fontSize: 12,
    fontWeight: "600",
  },
  chaseHighlight: {
    color: colors.gold,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  summaryBar: {
    marginTop: 4,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: radius.sm,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
  },
  summaryText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontFamily: "monospace",
  },
  resultBar: {
    marginTop: 4,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: radius.sm,
    backgroundColor: colors.pitchGreen,
    borderWidth: 1,
    borderColor: colors.pitchGreenBright,
  },
  resultText: {
    color: colors.pitchGreenText,
    fontSize: 13,
    fontWeight: "700",
  },
});
