import React, { useCallback } from "react";
import {
  FlatList,
  StyleSheet,
  Text,
  View,
  type ListRenderItemInfo,
  type RefreshControlProps,
} from "react-native";
import type { BallResponse } from "@krikbuzz/shared/types/match";

import { colors, radius, spacing } from "@/theme/colors";
import { BallFeedItem } from "./BallFeedItem";

interface BallFeedProps {
  ballsDesc: BallResponse[];
  headerComponent: React.ReactElement;
  footerComponent?: React.ReactElement;
  refreshControl?: React.ReactElement<RefreshControlProps>;
  isSyncingGap?: boolean;
  bufferedCount?: number;
}

const ItemSeparator = () => <View style={styles.separator} />;

export function BallFeed({
  ballsDesc,
  headerComponent,
  footerComponent,
  refreshControl,
  isSyncingGap = false,
  bufferedCount = 0,
}: BallFeedProps) {
  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<BallResponse>) => <BallFeedItem ball={item} />,
    []
  );

  const keyExtractor = useCallback((item: BallResponse) => String(item.seq), []);

  const listEmpty = (
    <View style={styles.emptyCard}>
      <Text style={styles.emptyTitle}>No deliveries yet</Text>
      <Text style={styles.emptyBody}>
        Deliveries and commentary will appear here automatically as soon as the
        first ball is bowled.
      </Text>
    </View>
  );

  return (
    <FlatList
      data={ballsDesc}
      renderItem={renderItem}
      keyExtractor={keyExtractor}
      ItemSeparatorComponent={ItemSeparator}
      ListHeaderComponent={
        <View style={styles.headerWrap}>
          {headerComponent}
          <View style={styles.feedHeadingRow}>
            <Text style={styles.feedHeading}>Ball-by-Ball Commentary</Text>
            {isSyncingGap && bufferedCount > 0 ? (
              <Text style={styles.syncingText}>
                Recovering ({bufferedCount} queued)
              </Text>
            ) : ballsDesc.length > 0 ? (
              <Text style={styles.countText}>{ballsDesc.length} balls</Text>
            ) : null}
          </View>
        </View>
      }
      ListEmptyComponent={listEmpty}
      ListFooterComponent={footerComponent}
      contentContainerStyle={styles.content}
      showsVerticalScrollIndicator={false}
      refreshControl={refreshControl}
      initialNumToRender={12}
      maxToRenderPerBatch={12}
      windowSize={9}
      removeClippedSubviews
    />
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: spacing.md,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
  },
  headerWrap: {
    gap: spacing.md,
    marginBottom: spacing.sm,
  },
  feedHeadingRow: {
    flexDirection: "row",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: spacing.xs,
    marginTop: 2,
  },
  feedHeading: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "800",
  },
  countText: {
    color: colors.textMuted,
    fontSize: 11,
    fontFamily: "monospace",
  },
  syncingText: {
    color: colors.accentStart,
    fontSize: 11,
    fontWeight: "700",
  },
  separator: {
    height: spacing.xs + 2,
  },
  emptyCard: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    alignItems: "center",
    gap: 6,
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "700",
  },
  emptyBody: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
});
