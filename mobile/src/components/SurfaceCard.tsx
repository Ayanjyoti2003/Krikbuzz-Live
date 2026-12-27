import React from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";

import { colors, radius, spacing } from "@/theme/colors";

interface SurfaceCardProps {
  children: React.ReactNode;
  elevated?: boolean;
  style?: ViewStyle;
}

export function SurfaceCard({
  children,
  elevated = false,
  style,
}: SurfaceCardProps) {
  return (
    <View
      style={[
        styles.card,
        elevated ? styles.elevated : styles.surface,
        style,
      ]}
    >
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.md,
  },
  surface: {
    backgroundColor: colors.surface,
  },
  elevated: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
  },
});
