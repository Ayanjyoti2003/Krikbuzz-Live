import React from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  formatInningsLabel,
  formatStatusLabel,
  getTeamInitials,
} from "@krikbuzz/shared/lib/delivery";
import type { ConnectionState, MatchResponse } from "@krikbuzz/shared/types/match";

import { colors, radius, spacing } from "@/theme/colors";
import { ConnectionBadge } from "./ConnectionBadge";

interface MatchHeaderProps {
  match: MatchResponse;
  connectionState: ConnectionState;
  isSyncingGap: boolean;
  reconnectAttempt: number;
  onReconnect: () => void;
}

export const MatchHeader = React.memo(function MatchHeader({
  match,
  connectionState,
  isSyncingGap,
  reconnectAttempt,
  onReconnect,
}: MatchHeaderProps) {
  const isLive = match.status === "live";

  return (
    <View style={styles.container}>
      <View style={styles.topRow}>
        <View style={styles.metaGroup}>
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
          <Text style={styles.inningsText}>
            {formatInningsLabel(match.innings)} · {match.total_overs} ov
          </Text>
        </View>

        <ConnectionBadge
          connectionState={connectionState}
          isSyncingGap={isSyncingGap}
          reconnectAttempt={reconnectAttempt}
          onPressReconnect={onReconnect}
        />
      </View>

      <View style={styles.teamsRow}>
        <View style={styles.teamSide}>
          <View
            style={[
              styles.teamBadge,
              match.batting_team === match.team_a && styles.teamBadgeActive,
            ]}
          >
            <Text
              style={[
                styles.teamBadgeText,
                match.batting_team === match.team_a && styles.teamBadgeTextActive,
              ]}
            >
              {getTeamInitials(match.team_a)}
            </Text>
          </View>
          <View style={styles.teamTextWrap}>
            <Text style={styles.teamName} numberOfLines={2}>
              {match.team_a}
            </Text>
            <Text
              style={
                match.batting_team === match.team_a
                  ? styles.roleTag
                  : styles.roleTagMuted
              }
            >
              {match.batting_team === match.team_a ? "BATTING" : "BOWLING"}
            </Text>
          </View>
        </View>

        <View style={styles.vsBadge}>
          <Text style={styles.vsText}>VS</Text>
        </View>

        <View style={[styles.teamSide, styles.teamSideRight]}>
          <View style={[styles.teamTextWrap, styles.teamTextRight]}>
            <Text style={[styles.teamName, styles.textRight]} numberOfLines={2}>
              {match.team_b}
            </Text>
            <Text
              style={
                match.batting_team === match.team_b
                  ? styles.roleTag
                  : styles.roleTagMuted
              }
            >
              {match.batting_team === match.team_b ? "BATTING" : "BOWLING"}
            </Text>
          </View>
          <View
            style={[
              styles.teamBadge,
              match.batting_team === match.team_b && styles.teamBadgeActive,
            ]}
          >
            <Text
              style={[
                styles.teamBadgeText,
                match.batting_team === match.team_b && styles.teamBadgeTextActive,
              ]}
            >
              {getTeamInitials(match.team_b)}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 14,
    gap: 12,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.xs,
    flexWrap: "wrap",
  },
  metaGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 1,
    flexWrap: "wrap",
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
  },
  livePill: {
    backgroundColor: colors.pitchGreen,
    borderColor: colors.pitchGreenBright,
  },
  neutralPill: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: colors.live,
  },
  statusText: {
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.7,
  },
  liveText: {
    color: colors.pitchGreenText,
  },
  neutralText: {
    color: colors.textSecondary,
  },
  inningsText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: "600",
  },
  teamsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
  },
  teamSide: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minWidth: 0,
  },
  teamSideRight: {
    justifyContent: "flex-end",
  },
  teamTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  teamTextRight: {
    alignItems: "flex-end",
  },
  teamBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  teamBadgeActive: {
    borderColor: colors.accentStart,
    backgroundColor: "rgba(0, 198, 255, 0.12)",
  },
  teamBadgeText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "800",
  },
  teamBadgeTextActive: {
    color: colors.accentStart,
  },
  teamName: {
    color: colors.text,
    fontSize: 13,
    fontWeight: "700",
    lineHeight: 17,
  },
  textRight: {
    textAlign: "right",
  },
  roleTag: {
    color: colors.accentStart,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.6,
    marginTop: 1,
  },
  roleTagMuted: {
    color: colors.textMuted,
    fontSize: 9,
    fontWeight: "700",
    letterSpacing: 0.6,
    marginTop: 1,
  },
  vsBadge: {
    backgroundColor: colors.background,
    borderRadius: radius.pill,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderWidth: 1,
    borderColor: colors.border,
  },
  vsText: {
    color: colors.textMuted,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.5,
  },
});
