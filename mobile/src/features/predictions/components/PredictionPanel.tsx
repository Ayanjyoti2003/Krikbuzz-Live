import React, { useEffect, useState } from "react";
import { Link } from "expo-router";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  PREDICTION_BUCKETS,
  classifyPredictionOutcome,
  derivePredictionCandidate,
  findPredictionForOver,
  formatBucketLabel,
  formatOverNumber,
  formatPredictionStatusLabel,
  isCandidateClosed,
} from "@krikbuzz/shared/lib/predictions";
import { formatInningsLabel } from "@krikbuzz/shared/lib/delivery";
import type { BallResponse, MatchResponse } from "@krikbuzz/shared/types/match";
import type {
  AllowedBucket,
  PredictionResponse,
  WsPredictionScoredEvent,
} from "@krikbuzz/shared/types/predictions";

import { GradientButton } from "@/components/GradientButton";
import { SurfaceCard } from "@/components/SurfaceCard";
import { colors, radius, spacing } from "@/theme/colors";
import type { SubmitPredictionOutcome } from "../usePredictions";

interface PredictionPanelProps {
  match: MatchResponse;
  ballsAsc: BallResponse[];
  predictions: PredictionResponse[];
  isAuthenticated: boolean;
  isAuthHydrated: boolean;
  isSubmitting: boolean;
  lastScoredNotice: WsPredictionScoredEvent | null;
  onSubmit: (
    innings: 1 | 2,
    over: number,
    bucket: AllowedBucket
  ) => Promise<SubmitPredictionOutcome>;
}

export const PredictionPanel = React.memo(function PredictionPanel({
  match,
  ballsAsc,
  predictions,
  isAuthenticated,
  isAuthHydrated,
  isSubmitting,
  lastScoredNotice,
  onSubmit,
}: PredictionPanelProps) {
  const [selectedBucket, setSelectedBucket] = useState<AllowedBucket | null>(null);
  const [feedback, setFeedback] = useState<{
    tone: "success" | "warn" | "error";
    text: string;
  } | null>(null);

  const candidate = derivePredictionCandidate(match, ballsAsc);
  const closed = isCandidateClosed(match, ballsAsc, candidate);

  const existingForCandidate = candidate
    ? findPredictionForOver(
        predictions,
        match.cycle_number,
        candidate.innings,
        candidate.over
      )
    : null;

  const existingForLockedActive =
    candidate && candidate.lockedActiveOver !== null
      ? findPredictionForOver(
          predictions,
          match.cycle_number,
          candidate.innings,
          candidate.lockedActiveOver
        )
      : null;

  const targetKey = candidate
    ? `${match.cycle_number}:${candidate.innings}:${candidate.over}`
    : "none";

  // Clear stale selection/feedback when moving to a new eligible over.
  useEffect(() => {
    setSelectedBucket(null);
    setFeedback(null);
  }, [targetKey]);

  const handleSubmit = async () => {
    if (!candidate || closed || existingForCandidate || !selectedBucket || isSubmitting) {
      return;
    }
    setFeedback(null);
    const result = await onSubmit(candidate.innings, candidate.over, selectedBucket);
    if (result.ok) {
      setFeedback({
        tone: "success",
        text: `Locked in ${formatBucketLabel(selectedBucket)} for ${formatInningsLabel(candidate.innings)}, ${formatOverNumber(candidate.over)}.`,
      });
      setSelectedBucket(null);
    } else if (result.status === 409) {
      setFeedback({
        tone: "warn",
        text: result.error ?? "Prediction window closed. State refreshed.",
      });
    } else {
      setFeedback({
        tone: "error",
        text: result.error ?? "Could not submit prediction.",
      });
    }
  };

  const canSubmit =
    isAuthenticated &&
    Boolean(candidate) &&
    !closed &&
    !existingForCandidate &&
    Boolean(selectedBucket) &&
    !isSubmitting;

  const activeOutcome = existingForLockedActive
    ? classifyPredictionOutcome(existingForLockedActive)
    : null;

  return (
    <SurfaceCard elevated style={styles.card}>
      <View style={styles.headerRow}>
        <View style={styles.headerLeft}>
          <Text style={styles.title}>Predict Next Over</Text>
          {candidate ? (
            <Text style={styles.subtitle}>
              {formatInningsLabel(candidate.innings)} ·{" "}
              {formatOverNumber(candidate.over)}
            </Text>
          ) : (
            <Text style={styles.subtitle}>Predictions closed</Text>
          )}
        </View>
        <View style={styles.pointsBadge}>
          <Text style={styles.pointsBadgeText}>10 / 3 / 0 pts</Text>
        </View>
      </View>

      <Text style={styles.ruleText}>
        Exact bucket: <Text style={styles.ruleBold}>10 pts</Text> · Adjacent:{" "}
        <Text style={styles.ruleBold}>3 pts</Text> · Miss:{" "}
        <Text style={styles.ruleBold}>0 pts</Text>
      </Text>

      {/* Active in-progress over status (if user picked it before it locked) */}
      {existingForLockedActive ? (
        <View style={styles.lockedBanner}>
          <Text style={styles.lockedBannerTitle}>
            {formatOverNumber(existingForLockedActive.over)}:{" "}
            {formatPredictionStatusLabel(existingForLockedActive)}
          </Text>
          <Text style={styles.lockedBannerText}>
            Your pick: {formatBucketLabel(existingForLockedActive.bucket)}
            {existingForLockedActive.actual_runs !== null
              ? ` · Actual: ${existingForLockedActive.actual_runs} runs`
              : " · Waiting for over completion"}
            {activeOutcome === "exact" ? " (Exact!)" : ""}
          </Text>
        </View>
      ) : null}

      {/* Recent scored over toast */}
      {lastScoredNotice &&
      lastScoredNotice.cycle_number === match.cycle_number ? (
        <View style={styles.scoredToast}>
          <Text style={styles.scoredToastText}>
            {formatInningsLabel(lastScoredNotice.innings)},{" "}
            {formatOverNumber(lastScoredNotice.over)} scored:{" "}
            <Text style={styles.ruleBold}>
              {lastScoredNotice.actual_runs} runs
            </Text>{" "}
            ({formatBucketLabel(lastScoredNotice.actual_bucket)})
          </Text>
        </View>
      ) : null}

      {/* Main state area */}
      {!candidate ? (
        <View style={styles.closedBox}>
          <Text style={styles.closedTitle}>No eligible over right now</Text>
          <Text style={styles.closedBody}>
            {match.status === "completed" || match.result
              ? "This match has finished. Predictions will open when a new match begins."
              : "Predictions are currently closed for this match state."}
          </Text>
        </View>
      ) : existingForCandidate ? (
        <View
          style={[
            styles.submittedBox,
            existingForCandidate.status === "locked" && styles.submittedLocked,
            existingForCandidate.status === "scored" && styles.submittedScored,
          ]}
        >
          <Text style={styles.submittedLabel}>
            {formatPredictionStatusLabel(existingForCandidate).toUpperCase()}
          </Text>
          <Text style={styles.submittedMain}>
            {formatBucketLabel(existingForCandidate.bucket)} for{" "}
            {formatInningsLabel(existingForCandidate.innings)},{" "}
            {formatOverNumber(existingForCandidate.over)}
          </Text>
          <Text style={styles.submittedHint}>
            {existingForCandidate.status === "pending"
              ? "Your pick locks automatically when the first ball (including a wide or no-ball) is bowled."
              : existingForCandidate.status === "locked"
                ? "Over is in progress. Points will be awarded once 6 legal deliveries complete."
                : existingForCandidate.actual_runs !== null
                  ? `Actual: ${existingForCandidate.actual_runs} runs (${formatBucketLabel(existingForCandidate.actual_bucket ?? "")})`
                  : "Over scored."}
          </Text>
        </View>
      ) : closed ? (
        <View style={styles.closedBox}>
          <Text style={styles.closedTitle}>
            {formatOverNumber(candidate.over)} is closed
          </Text>
          <Text style={styles.closedBody}>
            {candidate.reason ??
              "This over has already started. Watch for the next eligible over."}
          </Text>
        </View>
      ) : (
        <View style={styles.pickerWrap}>
          {candidate.reason ? (
            <Text style={styles.infoHint}>{candidate.reason}</Text>
          ) : null}

          <View style={styles.bucketRow}>
            {PREDICTION_BUCKETS.map((option) => {
              const active = selectedBucket === option.value;
              const disabled = !isAuthenticated || isSubmitting;
              return (
                <Pressable
                  key={option.value}
                  onPress={() => {
                    if (!disabled) setSelectedBucket(option.value);
                  }}
                  disabled={disabled}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active, disabled }}
                  accessibilityLabel={`${option.label}, ${option.hint}`}
                  style={[
                    styles.bucketCard,
                    active && styles.bucketCardSelected,
                    disabled && styles.bucketCardDisabled,
                  ]}
                >
                  <Text
                    style={[
                      styles.bucketValue,
                      active && styles.bucketValueSelected,
                    ]}
                  >
                    {option.value}
                  </Text>
                  <Text style={styles.bucketHint}>{option.hint}</Text>
                </Pressable>
              );
            })}
          </View>

          {!isAuthHydrated ? (
            <Text style={styles.infoHint}>Checking session…</Text>
          ) : !isAuthenticated ? (
            <View style={styles.authPrompt}>
              <Text style={styles.authPromptText}>
                Sign in to lock in your prediction for{" "}
                {formatOverNumber(candidate.over)}.
              </Text>
              <Link href="/login" asChild>
                <Pressable
                  accessibilityRole="button"
                  style={styles.loginBtn}
                >
                  <Text style={styles.loginBtnText}>Sign In to Predict</Text>
                </Pressable>
              </Link>
            </View>
          ) : (
            <GradientButton
              label={
                isSubmitting
                  ? "Submitting prediction…"
                  : selectedBucket
                    ? `Lock In ${selectedBucket} (${formatOverNumber(candidate.over)})`
                    : "Select a run bucket"
              }
              disabled={!canSubmit}
              onPress={() => void handleSubmit()}
            />
          )}
        </View>
      )}

      {feedback ? (
        <View
          style={[
            styles.feedbackBox,
            feedback.tone === "success" && styles.feedbackSuccess,
            feedback.tone === "warn" && styles.feedbackWarn,
            feedback.tone === "error" && styles.feedbackError,
          ]}
        >
          <Text
            style={[
              styles.feedbackText,
              feedback.tone === "success" && styles.feedbackSuccessText,
              feedback.tone === "warn" && styles.feedbackWarnText,
              feedback.tone === "error" && styles.feedbackErrorText,
            ]}
          >
            {feedback.text}
          </Text>
        </View>
      ) : null}
    </SurfaceCard>
  );
});

const styles = StyleSheet.create({
  card: {
    gap: spacing.sm,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.xs,
    flexWrap: "wrap",
  },
  headerLeft: {
    gap: 2,
    flex: 1,
    minWidth: 160,
  },
  title: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "800",
  },
  subtitle: {
    color: colors.accentStart,
    fontSize: 12,
    fontWeight: "700",
  },
  pointsBadge: {
    backgroundColor: colors.goldTint,
    borderColor: colors.goldBorder,
    borderWidth: 1,
    borderRadius: radius.pill,
    paddingHorizontal: 9,
    paddingVertical: 4,
  },
  pointsBadgeText: {
    color: colors.gold,
    fontSize: 10,
    fontWeight: "700",
    fontFamily: "monospace",
  },
  ruleText: {
    color: colors.textMuted,
    fontSize: 11,
    lineHeight: 16,
  },
  ruleBold: {
    color: colors.textSecondary,
    fontWeight: "700",
  },
  lockedBanner: {
    backgroundColor: colors.goldTint,
    borderColor: colors.goldBorder,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: 10,
    gap: 2,
  },
  lockedBannerTitle: {
    color: colors.gold,
    fontSize: 12,
    fontWeight: "700",
  },
  lockedBannerText: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  scoredToast: {
    backgroundColor: colors.pitchGreenTint,
    borderColor: colors.pitchGreenBright,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  scoredToastText: {
    color: colors.pitchGreenText,
    fontSize: 12,
  },
  pickerWrap: {
    gap: spacing.sm,
  },
  infoHint: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  bucketRow: {
    flexDirection: "row",
    gap: 8,
  },
  bucketCard: {
    flex: 1,
    minHeight: 72,
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 10,
    paddingHorizontal: 6,
    gap: 3,
  },
  bucketCardSelected: {
    backgroundColor: colors.pitchGreenTint,
    borderColor: colors.pitchGreenBright,
  },
  bucketCardDisabled: {
    opacity: 0.55,
  },
  bucketValue: {
    color: colors.ivory,
    fontSize: 17,
    fontWeight: "800",
    fontFamily: "monospace",
  },
  bucketValueSelected: {
    color: colors.gold,
  },
  bucketHint: {
    color: colors.textMuted,
    fontSize: 10,
    fontWeight: "600",
    textAlign: "center",
  },
  authPrompt: {
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: spacing.xs + 2,
  },
  authPromptText: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  loginBtn: {
    alignSelf: "flex-start",
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.accentStart,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  loginBtnText: {
    color: colors.accentStart,
    fontSize: 13,
    fontWeight: "700",
  },
  closedBox: {
    backgroundColor: colors.background,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
    gap: 4,
  },
  closedTitle: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: "700",
  },
  closedBody: {
    color: colors.textMuted,
    fontSize: 12,
    lineHeight: 17,
  },
  submittedBox: {
    backgroundColor: "rgba(0, 198, 255, 0.08)",
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: "rgba(0, 198, 255, 0.35)",
    padding: 12,
    gap: 4,
  },
  submittedLocked: {
    backgroundColor: colors.goldTint,
    borderColor: colors.goldBorder,
  },
  submittedScored: {
    backgroundColor: colors.pitchGreenTint,
    borderColor: colors.pitchGreenBright,
  },
  submittedLabel: {
    color: colors.accentStart,
    fontSize: 10,
    fontWeight: "800",
    letterSpacing: 0.7,
  },
  submittedMain: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "700",
  },
  submittedHint: {
    color: colors.textSecondary,
    fontSize: 12,
    lineHeight: 17,
  },
  feedbackBox: {
    borderRadius: radius.sm,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  feedbackSuccess: {
    backgroundColor: colors.pitchGreenTint,
    borderColor: colors.pitchGreenBright,
  },
  feedbackWarn: {
    backgroundColor: colors.goldTint,
    borderColor: colors.goldBorder,
  },
  feedbackError: {
    backgroundColor: "rgba(201, 75, 67, 0.14)",
    borderColor: "rgba(201, 75, 67, 0.45)",
  },
  feedbackText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: "600",
  },
  feedbackSuccessText: {
    color: colors.pitchGreenText,
  },
  feedbackWarnText: {
    color: colors.gold,
  },
  feedbackErrorText: {
    color: "#F2A7A2",
  },
});
