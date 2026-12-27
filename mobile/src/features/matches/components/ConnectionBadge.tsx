import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ConnectionState } from "@krikbuzz/shared/types/match";

import { colors, radius } from "@/theme/colors";

interface ConnectionBadgeProps {
  connectionState: ConnectionState;
  isSyncingGap?: boolean;
  reconnectAttempt?: number;
  onPressReconnect?: () => void;
}

/**
 * Calm transport-state indicator paired with the single authoritative match
 * LIVE badge in MatchHeader (avoids rendering two competing "LIVE" pills).
 */
export const ConnectionBadge = React.memo(function ConnectionBadge({
  connectionState,
  isSyncingGap = false,
  reconnectAttempt = 0,
  onPressReconnect,
}: ConnectionBadgeProps) {
  let label = "Synced";
  let dotColor: string = colors.live;
  let bgColor = "rgba(255, 255, 255, 0.04)";
  let borderColor: string = colors.border;
  let textColor: string = colors.textMuted;
  let canReconnect = false;

  if (isSyncingGap && connectionState === "connected") {
    label = "Syncing";
    dotColor = colors.accentStart;
    bgColor = "rgba(0, 198, 255, 0.1)";
    borderColor = "rgba(0, 198, 255, 0.35)";
    textColor = colors.accentStart;
  } else if (connectionState === "connecting") {
    label = "Connecting";
    dotColor = colors.accentStart;
    bgColor = "rgba(0, 198, 255, 0.1)";
    borderColor = "rgba(0, 198, 255, 0.35)";
    textColor = colors.accentStart;
  } else if (connectionState === "reconnecting") {
    label =
      reconnectAttempt > 0 ? `Reconnecting (${reconnectAttempt})` : "Reconnecting";
    dotColor = colors.gold;
    bgColor = colors.goldTint;
    borderColor = colors.goldBorder;
    textColor = colors.gold;
    canReconnect = true;
  } else if (connectionState === "disconnected") {
    label = "Offline";
    dotColor = colors.cricketRed;
    bgColor = "rgba(201, 75, 67, 0.14)";
    borderColor = "rgba(201, 75, 67, 0.45)";
    textColor = "#F2A7A2";
    canReconnect = true;
  }

  const content = (
    <View style={[styles.badge, { backgroundColor: bgColor, borderColor }]}>
      <View style={[styles.dot, { backgroundColor: dotColor }]} />
      <Text style={[styles.label, { color: textColor }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );

  if (canReconnect && onPressReconnect) {
    return (
      <Pressable
        onPress={onPressReconnect}
        accessibilityRole="button"
        accessibilityLabel={`${label}. Tap to reconnect`}
        hitSlop={8}
      >
        {content}
      </Pressable>
    );
  }

  return content;
});

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: radius.pill,
    borderWidth: 1,
    flexShrink: 1,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  label: {
    fontSize: 10,
    fontWeight: "600",
    letterSpacing: 0.2,
  },
});
