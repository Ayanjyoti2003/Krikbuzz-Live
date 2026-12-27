import React, { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type {
  InningsScorecard,
  InningsSummaryResponse,
  MatchScorecardResponse,
} from "@krikbuzz/shared/types/match";

import { colors, radius, spacing } from "@/theme/colors";

interface InningsReportCardProps {
  scorecard: MatchScorecardResponse;
  inningsSummaries?: Record<string, InningsSummaryResponse>;
  onRequestSummary?: (cycleNumber: number, innings: number) => void;
}

function fmtOpt(value: number | null, digits: number): string {
  return value === null ? "—" : value.toFixed(digits);
}

export const InningsReportCard = React.memo(function InningsReportCard({
  scorecard,
  inningsSummaries,
  onRequestSummary,
}: InningsReportCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [selectedInnings, setSelectedInnings] = useState<number>(
    scorecard.innings
  );

  // Follow the active innings whenever a new innings or simulator cycle begins.
  useEffect(() => {
    setSelectedInnings(scorecard.innings);
  }, [scorecard.cycle_number, scorecard.innings]);

  const cards = scorecard.innings_scorecards;
  const activeCard: InningsScorecard | undefined =
    cards.find((c) => c.innings === selectedInnings) ??
    cards[cards.length - 1];

  const summaryKey = activeCard
    ? `${scorecard.cycle_number}:${activeCard.innings}`
    : null;
  const activeSummary =
    summaryKey && inningsSummaries ? inningsSummaries[summaryKey] : undefined;

  useEffect(() => {
    if (
      expanded &&
      activeCard?.is_completed &&
      onRequestSummary &&
      !activeSummary
    ) {
      onRequestSummary(scorecard.cycle_number, activeCard.innings);
    }
  }, [
    activeCard?.innings,
    activeCard?.is_completed,
    activeSummary,
    expanded,
    onRequestSummary,
    scorecard.cycle_number,
  ]);

  if (!activeCard) return null;

  return (
    <View style={styles.card}>
      <Pressable
        onPress={() => setExpanded((prev) => !prev)}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        style={styles.toggleHeader}
      >
        <View style={styles.toggleLeft}>
          <Text style={styles.title}>Innings Report</Text>
          <Text style={styles.summary}>
            {activeCard.batting_team} · {activeCard.runs}/{activeCard.wickets} (
            {activeCard.overs} ov)
          </Text>
        </View>
        <Text style={styles.chevron}>{expanded ? "Hide" : "Show"}</Text>
      </Pressable>

      {expanded ? (
        <View style={styles.body}>
          {cards.length > 1 ? (
            <View style={styles.inningsTabs}>
              {cards.map((c) => {
                const isSelected = c.innings === activeCard.innings;
                return (
                  <Pressable
                    key={c.innings}
                    onPress={() => setSelectedInnings(c.innings)}
                    style={[
                      styles.inningsTab,
                      isSelected && styles.inningsTabActive,
                    ]}
                  >
                    <Text
                      style={[
                        styles.inningsTabText,
                        isSelected && styles.inningsTabTextActive,
                      ]}
                      numberOfLines={1}
                    >
                      {c.innings === 1 ? "1st" : "2nd"} · {c.batting_team}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          <View style={styles.metaStrip}>
            <Text style={styles.metaItem}>
              CRR <Text style={styles.metaVal}>{activeCard.run_rate.toFixed(2)}</Text>
            </Text>
            {activeCard.target !== null ? (
              <Text style={styles.metaItem}>
                Target <Text style={styles.metaVal}>{activeCard.target}</Text>
              </Text>
            ) : null}
            {activeCard.runs_remaining !== null &&
            activeCard.balls_remaining !== null &&
            !activeCard.is_completed ? (
              <Text style={styles.metaItem}>
                Need{" "}
                <Text style={styles.metaVal}>
                  {activeCard.runs_remaining} off {activeCard.balls_remaining}b
                </Text>
              </Text>
            ) : null}
            {activeCard.required_run_rate !== null ? (
              <Text style={styles.metaItem}>
                RRR{" "}
                <Text style={styles.metaVal}>
                  {activeCard.required_run_rate.toFixed(2)}
                </Text>
              </Text>
            ) : null}
          </View>

          {activeCard.is_completed ? (
            <View style={styles.aiSummaryCard}>
              <View style={styles.aiSummaryHeader}>
                <Text style={styles.aiSummaryHeading}>AI INNINGS SUMMARY</Text>
                {activeSummary?.status === "unavailable" && onRequestSummary ? (
                  <Pressable
                    onPress={() =>
                      onRequestSummary(scorecard.cycle_number, activeCard.innings)
                    }
                    hitSlop={8}
                    accessibilityRole="button"
                  >
                    <Text style={styles.aiRetryText}>Retry</Text>
                  </Pressable>
                ) : null}
              </View>

              {!activeSummary || activeSummary.status === "pending" ? (
                <View style={styles.aiLoadingRow}>
                  <ActivityIndicator size="small" color={colors.gold} />
                  <Text style={styles.aiSummaryMuted}>
                    Generating grounded innings summary…
                  </Text>
                </View>
              ) : activeSummary.status === "ready" &&
                activeSummary.overview &&
                activeSummary.highlights.length === 3 ? (
                <View style={styles.aiSummaryContent}>
                  <Text style={styles.aiSummaryOverview}>
                    {activeSummary.overview}
                  </Text>
                  <View style={styles.aiHighlightsList}>
                    {activeSummary.highlights.map((item, idx) => (
                      <View
                        key={`${summaryKey}-h-${idx}`}
                        style={styles.aiHighlightRow}
                      >
                        <View style={styles.aiHighlightBadge}>
                          <Text style={styles.aiHighlightNum}>{idx + 1}</Text>
                        </View>
                        <Text style={styles.aiHighlightText}>{item}</Text>
                      </View>
                    ))}
                  </View>
                </View>
              ) : (
                <Text style={styles.aiSummaryMuted}>
                  Innings summary unavailable right now.
                </Text>
              )}
            </View>
          ) : null}

          <View style={styles.section}>
            <Text style={styles.sectionLabel}>BATTING</Text>
            <View style={styles.tableHeader}>
              <Text style={styles.thName}>Batter</Text>
              <Text style={styles.thMain}>R</Text>
              <Text style={styles.thCell}>B</Text>
              <Text style={styles.thCell}>4s</Text>
              <Text style={styles.thCell}>6s</Text>
              <Text style={styles.thWide}>SR</Text>
            </View>
            {activeCard.batting.length === 0 ? (
              <Text style={styles.emptyText}>No deliveries recorded yet.</Text>
            ) : (
              activeCard.batting.map((b) => (
                <View key={b.name} style={styles.tableRow}>
                  <View style={styles.nameCol}>
                    <Text
                      style={[
                        styles.playerName,
                        !b.is_out && styles.notOutName,
                      ]}
                      numberOfLines={1}
                    >
                      {b.name}
                      {!b.is_out ? "*" : ""}
                    </Text>
                    <Text style={styles.dismissalText} numberOfLines={1}>
                      {b.dismissal}
                    </Text>
                  </View>
                  <Text style={styles.tdMain}>{b.runs}</Text>
                  <Text style={styles.tdCell}>{b.balls_faced}</Text>
                  <Text style={styles.tdCell}>{b.fours}</Text>
                  <Text style={styles.tdCell}>{b.sixes}</Text>
                  <Text style={styles.tdWide}>{fmtOpt(b.strike_rate, 1)}</Text>
                </View>
              ))
            )}
          </View>

          <View style={styles.extrasRow}>
            <Text style={styles.extrasLabel}>Extras</Text>
            <Text style={styles.extrasValue}>
              {activeCard.extras.total} (wd {activeCard.extras.wides}, nb{" "}
              {activeCard.extras.no_balls}, b {activeCard.extras.byes}, lb{" "}
              {activeCard.extras.leg_byes})
            </Text>
          </View>

          <View style={styles.section}>
            <Text style={styles.sectionLabel}>BOWLING</Text>
            <View style={styles.tableHeader}>
              <Text style={styles.thName}>Bowler</Text>
              <Text style={styles.thMain}>O</Text>
              <Text style={styles.thCell}>M</Text>
              <Text style={styles.thCell}>R</Text>
              <Text style={styles.thCell}>W</Text>
              <Text style={styles.thWide}>ECON</Text>
            </View>
            {activeCard.bowling.length === 0 ? (
              <Text style={styles.emptyText}>No overs bowled yet.</Text>
            ) : (
              activeCard.bowling.map((bw) => (
                <View key={bw.name} style={styles.tableRow}>
                  <Text style={styles.bowlerName} numberOfLines={1}>
                    {bw.name}
                  </Text>
                  <Text style={styles.tdMain}>{bw.overs}</Text>
                  <Text style={styles.tdCell}>{bw.maidens}</Text>
                  <Text style={styles.tdCell}>{bw.runs_conceded}</Text>
                  <Text style={styles.tdWkt}>{bw.wickets}</Text>
                  <Text style={styles.tdWide}>{fmtOpt(bw.economy, 2)}</Text>
                </View>
              ))
            )}
          </View>

          {activeCard.fall_of_wickets.length > 0 ? (
            <View style={styles.section}>
              <Text style={styles.sectionLabel}>FALL OF WICKETS</Text>
              <View style={styles.chipWrap}>
                {activeCard.fall_of_wickets.map((w) => (
                  <View key={w.seq} style={styles.fowChip}>
                    <Text style={styles.fowScore}>
                      {w.score}/{w.wicket_number}
                    </Text>
                    <Text style={styles.fowDetail} numberOfLines={1}>
                      {w.batter} ({w.overs})
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          ) : null}

          {activeCard.partnerships.length > 0 ? (
            <View style={styles.section}>
              <Text style={styles.sectionLabel}>PARTNERSHIPS</Text>
              {activeCard.partnerships.map((p) => (
                <View
                  key={`${activeCard.innings}-p-${p.wicket_number}`}
                  style={[
                    styles.partnershipRow,
                    p.is_current && styles.partnershipCurrent,
                  ]}
                >
                  <Text style={styles.partnershipNames} numberOfLines={1}>
                    {p.wicket_number}w:{" "}
                    {p.batter_1 ?? "—"}
                    {p.batter_2 ? ` & ${p.batter_2}` : ""}
                    {p.is_current ? " (cur)" : ""}
                  </Text>
                  <Text style={styles.partnershipStats}>
                    {p.runs} ({p.balls})
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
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
    fontFamily: "monospace",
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
    gap: 14,
  },
  inningsTabs: {
    flexDirection: "row",
    gap: 6,
  },
  inningsTab: {
    flex: 1,
    paddingVertical: 7,
    paddingHorizontal: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    alignItems: "center",
  },
  inningsTabActive: {
    borderColor: colors.pitchGreenBright,
    backgroundColor: colors.pitchGreenTint,
  },
  inningsTabText: {
    color: colors.textMuted,
    fontSize: 12,
    fontWeight: "600",
  },
  inningsTabTextActive: {
    color: colors.pitchGreenText,
    fontWeight: "700",
  },
  metaStrip: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
    backgroundColor: colors.background,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  metaItem: {
    color: colors.textMuted,
    fontSize: 11,
  },
  metaVal: {
    color: colors.text,
    fontWeight: "700",
    fontFamily: "monospace",
  },
  section: {
    gap: 6,
  },
  sectionLabel: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "700",
    letterSpacing: 0.7,
  },
  tableHeader: {
    flexDirection: "row",
    alignItems: "center",
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    paddingBottom: 4,
  },
  thName: {
    flex: 1,
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "700",
  },
  thMain: {
    width: 34,
    textAlign: "right",
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "700",
  },
  thCell: {
    width: 26,
    textAlign: "right",
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "700",
  },
  thWide: {
    width: 44,
    textAlign: "right",
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "700",
  },
  tableRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  nameCol: {
    flex: 1,
    paddingRight: 6,
  },
  playerName: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  notOutName: {
    color: colors.text,
    fontWeight: "700",
  },
  dismissalText: {
    color: colors.textMuted,
    fontSize: 10,
  },
  bowlerName: {
    flex: 1,
    color: colors.text,
    fontSize: 12,
    fontWeight: "600",
    paddingRight: 6,
  },
  tdMain: {
    width: 34,
    textAlign: "right",
    color: colors.ivory,
    fontSize: 12,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  tdCell: {
    width: 26,
    textAlign: "right",
    color: colors.textSecondary,
    fontSize: 11,
    fontFamily: "monospace",
  },
  tdWkt: {
    width: 26,
    textAlign: "right",
    color: colors.gold,
    fontSize: 11,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  tdWide: {
    width: 44,
    textAlign: "right",
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: "monospace",
  },
  extrasRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    backgroundColor: colors.background,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 7,
    gap: 8,
  },
  extrasLabel: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "700",
  },
  extrasValue: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: "monospace",
    flexShrink: 1,
    textAlign: "right",
  },
  chipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  fowChip: {
    backgroundColor: colors.background,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: "rgba(201, 75, 67, 0.4)",
    paddingHorizontal: 8,
    paddingVertical: 5,
    gap: 1,
  },
  fowScore: {
    color: "#F2A7A2",
    fontSize: 11,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  fowDetail: {
    color: colors.textMuted,
    fontSize: 10,
    maxWidth: 120,
  },
  partnershipRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingVertical: 5,
    paddingHorizontal: 8,
    borderRadius: radius.sm,
    backgroundColor: colors.background,
    gap: 8,
  },
  partnershipCurrent: {
    borderWidth: 1,
    borderColor: colors.pitchGreenBright,
    backgroundColor: colors.pitchGreenTint,
  },
  partnershipNames: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: 12,
  },
  partnershipStats: {
    color: colors.gold,
    fontSize: 12,
    fontWeight: "700",
    fontFamily: "monospace",
  },
  emptyText: {
    color: colors.textMuted,
    fontSize: 12,
    paddingVertical: 4,
  },
  aiSummaryCard: {
    backgroundColor: colors.pitchGreenTint,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.pitchGreenBright,
    padding: 12,
    gap: 8,
  },
  aiSummaryHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  aiSummaryHeading: {
    color: colors.gold,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.75,
  },
  aiRetryText: {
    color: colors.accentStart,
    fontSize: 11,
    fontWeight: "700",
  },
  aiLoadingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 2,
  },
  aiSummaryMuted: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  aiSummaryContent: {
    gap: 8,
  },
  aiSummaryOverview: {
    color: colors.ivory,
    fontSize: 12,
    lineHeight: 18,
    fontWeight: "500",
  },
  aiHighlightsList: {
    gap: 6,
  },
  aiHighlightRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  aiHighlightBadge: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.goldTint,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 1,
    flexShrink: 0,
  },
  aiHighlightNum: {
    color: colors.gold,
    fontSize: 10,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  aiHighlightText: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
});
