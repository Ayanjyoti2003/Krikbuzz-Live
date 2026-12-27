import React from "react";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";

import {
  MATCH_FILTERS,
  type MatchFilter,
} from "@/features/matches/homeHelpers";
import { colors, radius } from "@/theme/colors";

interface MatchFilterBarProps {
  selected: MatchFilter;
  onSelect: (filter: MatchFilter) => void;
}

export const MatchFilterBar = React.memo(function MatchFilterBar({
  selected,
  onSelect,
}: MatchFilterBarProps) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.row}
      accessibilityRole="tablist"
    >
      {MATCH_FILTERS.map((item) => {
        const active = selected === item.key;
        return (
          <Pressable
            key={item.key}
            onPress={() => onSelect(item.key)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            style={({ pressed }) => [
              styles.pill,
              active && styles.pillActive,
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.label, active && styles.labelActive]}>
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 2,
  },
  pill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  pillActive: {
    backgroundColor: "rgba(0, 198, 255, 0.14)",
    borderColor: "rgba(0, 198, 255, 0.5)",
  },
  label: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  labelActive: {
    color: colors.accentStart,
    fontWeight: "700",
  },
  pressed: {
    opacity: 0.85,
  },
});
