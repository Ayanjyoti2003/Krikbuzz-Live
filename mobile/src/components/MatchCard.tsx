import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import type { MatchResponse } from "@krikbuzz/shared/types/match";
import {
  formatInningsLabel,
  formatStatusLabel,
  getTeamInitials,
} from "@krikbuzz/shared/lib/delivery";

import {
  buildMatchSituationSummary,
  getMatchCreaseText,
} from "@/features/matches/homeHelpers";
import { colors, radius, spacing } from "@/theme/colors";

interface MatchCardProps {
  match: MatchResponse;
  featured?: boolean;
  onPress: () => void;
}

/** Compact geometric bat glyph for the authoritative striker line. */
function SmallBatIcon() {
  return (
    <View style={styles.batIcon} accessible={false}>
      <View style={styles.batHandle} />
      <View style={styles.batBlade} />
    </View>
  );
}

interface TeamScoreRowProps {
  name: string;
  score: string;
  overs: string;
  isActive: boolean;
  featured: boolean;
}

function TeamScoreRow({
  name,
  score,
  overs,
  isActive,
  featured,
}: TeamScoreRowProps) {
  const initials = getTeamInitials(name);

  return (
    <View style={styles.teamRow}>
      <View style={[styles.crest, isActive && styles.crestActive]}>
        <Text style={[styles.crestText, isActive && styles.crestTextActive]}>
          {initials}
        </Text>
      </View>

      <Text
        style={[
          styles.teamName,
          featured && styles.teamNameFeatured,
          !isActive && styles.teamNameMuted,
        ]}
        numberOfLines={1}
      >
        {name}
      </Text>

      <View style={styles.scoreWrap}>
        {score ? (
          <Text
            style={[
              styles.scoreText,
              featured && isActive && styles.scoreTextFeatured,
              !isActive && styles.scoreTextMuted,
            ]}
          >
            {score}
          </Text>
        ) : null}
        {overs ? (
          <Text
            style={[
              styles.oversText,
              isActive && styles.oversTextActive,
            ]}
          >
            {overs}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

export const MatchCard = React.memo(function MatchCard({
  match,
  featured = false,
  onPress,
}: MatchCardProps) {
  const isLive = match.status === "live";
  const isScheduled = match.status === "scheduled";
  const isSecondInnings = match.innings === 2;

  const situation = buildMatchSituationSummary(match);
  const creaseText = featured ? getMatchCreaseText(match) : null;

  const firstInnScore =
    match.first_innings_runs !== null && match.first_innings_wickets !== null
      ? `${match.first_innings_runs}/${match.first_innings_wickets}`
      : "—";
  const firstInnOvers = match.first_innings_overs
    ? `(${match.first_innings_overs})`
    : "";

  const currentScore = isScheduled ? "—" : `${match.runs}/${match.wickets}`;
  const currentOvers = isScheduled ? "" : `(${match.overs})`;

  const topRow: TeamScoreRowProps = isSecondInnings
    ? {
        name: match.bowling_team,
        score: firstInnScore,
        overs: firstInnOvers,
        isActive: false,
        featured,
      }
    : {
        name: match.batting_team,
        score: currentScore,
        overs: currentOvers,
        isActive: isLive,
        featured,
      };

  const bottomRow: TeamScoreRowProps = isSecondInnings
    ? {
        name: match.batting_team,
        score: currentScore,
        overs: currentOvers,
        isActive: isLive || match.status === "completed",
        featured,
      }
    : {
        name: match.bowling_team,
        score: "",
        overs: isScheduled ? "" : "Yet to bat",
        isActive: false,
        featured,
      };

  const metaLabel = isScheduled
    ? `${match.total_overs} ov`
    : `${formatInningsLabel(match.innings)} · ${match.total_overs} ov`;

  const ctaLabel = isLive
    ? "Open Live Match Centre →"
    : match.status === "innings_break"
      ? "Open Match Centre →"
      : match.status === "completed"
        ? "View Scorecard & Summary →"
        : "Open Match Centre →";

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`Open ${match.team_a} vs ${match.team_b}`}
      style={({ pressed }) => [pressed && styles.pressed]}
    >
      <View style={[styles.card, featured && styles.cardFeatured]}>
        {featured ? (
          <LinearGradient
            colors={[colors.pitchGreenBright, colors.gold]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 0 }}
            style={styles.topAccent}
          />
        ) : null}

        <View style={[styles.inner, !featured && styles.innerCompact]}>
          <View style={styles.headerRow}>
            <View
              style={[
                styles.statusPill,
                isLive ? styles.livePill : styles.neutralPill,
              ]}
            >
              {isLive ? <View style={styles.liveDot} /> : null}
              <Text
                style={[
                  styles.statusText,
                  isLive ? styles.liveText : styles.neutralText,
                ]}
              >
                {formatStatusLabel(match.status).toUpperCase()}
              </Text>
            </View>
            <Text style={styles.metaText}>{metaLabel}</Text>
          </View>

          <View style={styles.teamsBlock}>
            <TeamScoreRow {...topRow} />
            <TeamScoreRow {...bottomRow} />
          </View>

          <View style={styles.divider} />

          <View style={styles.situationBlock}>
            <View style={styles.situationTopRow}>
              <Text
                style={[
                  styles.situationText,
                  situation.tone === "chase" && styles.chaseText,
                  situation.tone === "result" && styles.resultText,
                ]}
                numberOfLines={1}
              >
                {situation.primaryText}
              </Text>
              {!featured ? (
                <Text style={styles.compactArrow}>→</Text>
              ) : situation.secondaryText ? (
                <Text style={styles.situationMeta} numberOfLines={1}>
                  {situation.secondaryText}
                </Text>
              ) : null}
            </View>

            {featured && creaseText ? (
              <View style={styles.creaseRow}>
                <SmallBatIcon />
                <Text style={styles.creaseText} numberOfLines={1}>
                  {creaseText}
                </Text>
              </View>
            ) : null}
          </View>

          {featured ? (
            <View style={styles.ctaButton}>
              <Text style={styles.ctaButtonText}>{ctaLabel}</Text>
            </View>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  pressed: {
    opacity: 0.92,
    transform: [{ scale: 0.992 }],
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: "hidden",
  },
  cardFeatured: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.pitchGreenBright,
  },
  topAccent: {
    height: 3,
    width: "100%",
  },
  inner: {
    padding: spacing.md,
    gap: 12,
  },
  innerCompact: {
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 10,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  livePill: {
    backgroundColor: colors.pitchGreen,
    borderColor: colors.pitchGreenBright,
  },
  neutralPill: {
    backgroundColor: colors.background,
    borderColor: colors.borderStrong,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.live,
  },
  statusText: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.65,
  },
  liveText: {
    color: colors.pitchGreenText,
  },
  neutralText: {
    color: colors.textSecondary,
  },
  metaText: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: "600",
  },
  teamsBlock: {
    gap: 9,
  },
  teamRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  crest: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  crestActive: {
    borderColor: "rgba(0, 198, 255, 0.58)",
    backgroundColor: "rgba(0, 198, 255, 0.12)",
  },
  crestText: {
    color: colors.textSecondary,
    fontSize: 10,
    fontWeight: "800",
  },
  crestTextActive: {
    color: colors.accentStart,
  },
  teamName: {
    flex: 1,
    minWidth: 0,
    color: colors.text,
    fontSize: 14,
    fontWeight: "700",
  },
  teamNameFeatured: {
    fontSize: 15,
  },
  teamNameMuted: {
    color: colors.textSecondary,
    fontWeight: "600",
  },
  scoreWrap: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 5,
    flexShrink: 0,
  },
  scoreText: {
    color: colors.ivory,
    fontSize: 17,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  scoreTextFeatured: {
    fontSize: 21,
  },
  scoreTextMuted: {
    color: colors.textSecondary,
    fontSize: 14,
    fontWeight: "700",
  },
  oversText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: "monospace",
  },
  oversTextActive: {
    color: colors.textSecondary,
  },
  divider: {
    height: 1,
    backgroundColor: "rgba(255, 255, 255, 0.07)",
  },
  situationBlock: {
    gap: 6,
  },
  situationTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  situationText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
    flex: 1,
    minWidth: 0,
  },
  chaseText: {
    color: colors.ivory,
  },
  resultText: {
    color: colors.pitchGreenText,
    fontWeight: "700",
  },
  situationMeta: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: "monospace",
    flexShrink: 0,
  },
  compactArrow: {
    color: colors.gold,
    fontSize: 14,
    fontWeight: "800",
    flexShrink: 0,
  },
  creaseRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  batIcon: {
    width: 11,
    height: 13,
    alignItems: "center",
    justifyContent: "center",
    transform: [{ rotate: "32deg" }],
  },
  batHandle: {
    width: 2,
    height: 4,
    backgroundColor: colors.textSecondary,
    borderRadius: 1,
  },
  batBlade: {
    width: 4.5,
    height: 7.5,
    backgroundColor: colors.gold,
    borderRadius: 1.2,
  },
  creaseText: {
    color: colors.text,
    fontSize: 12,
    fontWeight: "600",
    flex: 1,
  },
  ctaButton: {
    marginTop: 2,
    backgroundColor: colors.goldTint,
    borderColor: colors.goldBorder,
    borderWidth: 1,
    borderRadius: radius.md,
    paddingVertical: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  ctaButtonText: {
    color: colors.gold,
    fontSize: 13,
    fontWeight: "800",
    letterSpacing: 0.1,
  },
});
