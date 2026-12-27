import React from "react";
import { Link, router } from "expo-router";
import { Alert, Pressable, StyleSheet, Switch, Text, View } from "react-native";
import { getTeamInitials } from "@krikbuzz/shared/lib/delivery";

import { ScreenContainer } from "@/components/ScreenContainer";
import { SurfaceCard } from "@/components/SurfaceCard";
import { useSoundSettings } from "@/features/audio";
import { useMobileAuth } from "@/features/auth";
import { useNotificationSettings } from "@/features/notifications";
import { API_BASE_URL } from "@/services/config";
import { colors, radius, spacing } from "@/theme/colors";

function adjustVolume(current: number, delta: number): number {
  return Math.max(0, Math.min(1, Math.round((current + delta) * 20) / 20));
}

export default function ProfileSettingsScreen() {
  const { user, isHydrated, isAuthenticated, logout } = useMobileAuth();
  const { prefs, updatePrefs, resetPrefs } = useSoundSettings();
  const {
    enabled: notificationsEnabled,
    permission: notificationPermission,
    permissionRequested: notificationPermissionRequested,
    status: notificationStatus,
    statusMessage: notificationStatusMessage,
    isBusy: notificationBusy,
    isLoaded: notificationLoaded,
    enableMatchNotifications,
    disableMatchNotifications,
  } = useNotificationSettings();

  const handleToggleNotifications = (nextValue: boolean) => {
    if (!nextValue) {
      disableMatchNotifications();
      return;
    }

    // Avoid repeated custom dialogs when permission is already granted or already asked.
    if (notificationPermission === "granted" || notificationPermissionRequested) {
      void enableMatchNotifications();
      return;
    }

    Alert.alert(
      "Enable Match Notifications?",
      "When enabled, Krikbuzz Live will request Android notification permission to alert you about wickets, innings breaks, and match results. You can turn this off anytime.",
      [
        { text: "Not Now", style: "cancel" },
        {
          text: "Continue",
          onPress: () => {
            void enableMatchNotifications();
          },
        },
      ]
    );
  };

  const handleConfirmLogout = () => {
    Alert.alert(
      "Sign out of Krikbuzz Live?",
      "Your saved session will be removed from this device. You can still browse live scores.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Sign Out",
          style: "destructive",
          onPress: () => {
            void logout().then(() => {
              router.replace("/");
            });
          },
        },
      ]
    );
  };

  return (
    <ScreenContainer>
      {/* Account Section */}
      <SurfaceCard elevated style={styles.section}>
        <Text style={styles.sectionLabel}>ACCOUNT</Text>

        {!isHydrated ? (
          <Text style={styles.mutedText}>Checking session…</Text>
        ) : isAuthenticated && user ? (
          <View style={styles.accountBody}>
            <View style={styles.avatarRow}>
              <View style={styles.avatar}>
                <Text style={styles.avatarText}>{getTeamInitials(user.name)}</Text>
              </View>
              <View style={styles.accountInfo}>
                <Text style={styles.userName}>{user.name}</Text>
                <Text style={styles.userEmail}>{user.email}</Text>
                <Text style={styles.rolePill}>{user.role.toUpperCase()}</Text>
              </View>
            </View>

            <Pressable
              onPress={handleConfirmLogout}
              accessibilityRole="button"
              accessibilityLabel="Sign out"
              style={({ pressed }) => [
                styles.logoutBtn,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.logoutText}>Sign Out</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.signedOutBody}>
            <Text style={styles.bodyText}>
              Sign in to submit over predictions, track your leaderboard rank,
              and join AI-moderated fan chat.
            </Text>
            <View style={styles.authRow}>
              <Link href="/login" asChild>
                <Pressable style={styles.primaryBtn}>
                  <Text style={styles.primaryBtnText}>Sign In</Text>
                </Pressable>
              </Link>
              <Link href="/signup" asChild>
                <Pressable style={styles.outlineBtn}>
                  <Text style={styles.outlineBtnText}>Create Account</Text>
                </Pressable>
              </Link>
            </View>
          </View>
        )}
      </SurfaceCard>

      {/* Sound & Feedback Section */}
      <SurfaceCard style={styles.section}>
        <View style={styles.labelRow}>
          <Text style={styles.sectionLabel}>CRICKET SOUND &amp; FEEDBACK</Text>
          <Pressable onPress={resetPrefs} hitSlop={8}>
            <Text style={styles.resetText}>Reset</Text>
          </Pressable>
        </View>

        <View style={styles.settingRow}>
          <View style={styles.settingText}>
            <Text style={styles.settingTitle}>Master Sound</Text>
            <Text style={styles.settingSub}>
              Enable or mute all match audio and feedback
            </Text>
          </View>
          <Switch
            value={prefs.masterEnabled}
            onValueChange={(value) => updatePrefs({ masterEnabled: value })}
            trackColor={{ false: colors.borderStrong, true: colors.pitchGreenBright }}
            thumbColor={colors.ivory}
          />
        </View>

        <View style={styles.divider} />

        <View style={styles.settingRow}>
          <View style={styles.settingText}>
            <Text style={styles.settingTitle}>Event Sound Effects</Text>
            <Text style={styles.settingSub}>
              Restrained alerts for 4s, 6s, wickets, innings &amp; win
            </Text>
          </View>
          <Switch
            value={prefs.sfxEnabled}
            disabled={!prefs.masterEnabled}
            onValueChange={(value) => updatePrefs({ sfxEnabled: value })}
            trackColor={{ false: colors.borderStrong, true: colors.pitchGreenBright }}
            thumbColor={colors.ivory}
          />
        </View>

        <View style={styles.volumeRow}>
          <Text style={styles.volumeLabel}>Effects Volume</Text>
          <View style={styles.stepper}>
            <Pressable
              onPress={() =>
                updatePrefs({ sfxVolume: adjustVolume(prefs.sfxVolume, -0.1) })
              }
              disabled={!prefs.masterEnabled || !prefs.sfxEnabled}
              style={styles.stepBtn}
              accessibilityLabel="Decrease effects volume"
            >
              <Text style={styles.stepText}>−</Text>
            </Pressable>
            <Text style={styles.volumeValue}>
              {Math.round(prefs.sfxVolume * 100)}%
            </Text>
            <Pressable
              onPress={() =>
                updatePrefs({ sfxVolume: adjustVolume(prefs.sfxVolume, 0.1) })
              }
              disabled={!prefs.masterEnabled || !prefs.sfxEnabled}
              style={styles.stepBtn}
              accessibilityLabel="Increase effects volume"
            >
              <Text style={styles.stepText}>+</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.divider} />

        <View style={styles.settingRow}>
          <View style={styles.settingText}>
            <Text style={styles.settingTitle}>Crowd Ambience (Opt-in)</Text>
            <Text style={styles.settingSub}>
              Soft stadium murmur inside live match screen only
            </Text>
          </View>
          <Switch
            value={prefs.crowdAmbienceEnabled}
            disabled={!prefs.masterEnabled}
            onValueChange={(value) =>
              updatePrefs({ crowdAmbienceEnabled: value })
            }
            trackColor={{ false: colors.borderStrong, true: colors.pitchGreenBright }}
            thumbColor={colors.ivory}
          />
        </View>

        <View style={styles.volumeRow}>
          <Text style={styles.volumeLabel}>Ambience Volume</Text>
          <View style={styles.stepper}>
            <Pressable
              onPress={() =>
                updatePrefs({
                  ambienceVolume: adjustVolume(prefs.ambienceVolume, -0.05),
                })
              }
              disabled={!prefs.masterEnabled || !prefs.crowdAmbienceEnabled}
              style={styles.stepBtn}
              accessibilityLabel="Decrease ambience volume"
            >
              <Text style={styles.stepText}>−</Text>
            </Pressable>
            <Text style={styles.volumeValue}>
              {Math.round(prefs.ambienceVolume * 100)}%
            </Text>
            <Pressable
              onPress={() =>
                updatePrefs({
                  ambienceVolume: adjustVolume(prefs.ambienceVolume, 0.05),
                })
              }
              disabled={!prefs.masterEnabled || !prefs.crowdAmbienceEnabled}
              style={styles.stepBtn}
              accessibilityLabel="Increase ambience volume"
            >
              <Text style={styles.stepText}>+</Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.divider} />

        <View style={styles.settingRow}>
          <View style={styles.settingText}>
            <Text style={styles.settingTitle}>Haptic Feedback</Text>
            <Text style={styles.settingSub}>
              Subtle vibration on boundaries and wickets
            </Text>
          </View>
          <Switch
            value={prefs.hapticsEnabled}
            disabled={!prefs.masterEnabled}
            onValueChange={(value) => updatePrefs({ hapticsEnabled: value })}
            trackColor={{ false: colors.borderStrong, true: colors.pitchGreenBright }}
            thumbColor={colors.ivory}
          />
        </View>
      </SurfaceCard>

      {/* Notifications Section */}
      <SurfaceCard style={styles.section}>
        <Text style={styles.sectionLabel}>NOTIFICATIONS</Text>

        <View style={styles.settingRow}>
          <View style={styles.settingText}>
            <Text style={styles.settingTitle}>Match Notifications</Text>
            <Text style={styles.settingSub}>
              Wickets, innings breaks, and results. Enabling asks for
              notification permission.
            </Text>
          </View>
          <Switch
            value={notificationsEnabled}
            disabled={!notificationLoaded || notificationBusy}
            onValueChange={handleToggleNotifications}
            accessibilityLabel="Match Notifications"
            trackColor={{
              false: colors.borderStrong,
              true: colors.pitchGreenBright,
            }}
            thumbColor={colors.ivory}
          />
        </View>

        {notificationStatusMessage ? (
          <Text
            style={[
              styles.notificationNote,
              notificationStatus === "registered"
                ? styles.notificationNoteSuccess
                : notificationStatus === "permission_denied" ||
                    notificationStatus === "token_error"
                  ? styles.notificationNoteWarning
                  : styles.mutedText,
            ]}
          >
            {notificationStatusMessage}
          </Text>
        ) : null}
      </SurfaceCard>

      {/* Connection info */}
      <SurfaceCard style={styles.section}>
        <Text style={styles.sectionLabel}>APP INFO</Text>
        <Text style={styles.infoText}>Backend: {API_BASE_URL}</Text>
        <Text style={styles.mutedText}>
          Session tokens are encrypted with Expo SecureStore. Sound preferences
          default to conservative volume and pause automatically in background.
        </Text>
      </SurfaceCard>
    </ScreenContainer>
  );
}

const styles = StyleSheet.create({
  section: {
    gap: spacing.sm,
  },
  labelRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sectionLabel: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: "800",
    letterSpacing: 0.9,
  },
  resetText: {
    color: colors.gold,
    fontSize: 12,
    fontWeight: "700",
  },
  pressed: {
    opacity: 0.85,
  },
  accountBody: {
    gap: spacing.md,
  },
  avatarRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: colors.pitchGreenTint,
    borderWidth: 1,
    borderColor: colors.pitchGreenBright,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarText: {
    color: colors.ivory,
    fontSize: 16,
    fontWeight: "800",
  },
  accountInfo: {
    flex: 1,
    gap: 2,
  },
  userName: {
    color: colors.ivory,
    fontSize: 16,
    fontWeight: "800",
  },
  userEmail: {
    color: colors.textSecondary,
    fontSize: 12,
  },
  rolePill: {
    alignSelf: "flex-start",
    color: colors.gold,
    fontSize: 9,
    fontWeight: "800",
    letterSpacing: 0.6,
    marginTop: 2,
  },
  logoutBtn: {
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: "rgba(201, 75, 67, 0.5)",
    backgroundColor: "rgba(201, 75, 67, 0.14)",
    paddingVertical: 12,
    alignItems: "center",
  },
  logoutText: {
    color: "#F2A7A2",
    fontSize: 14,
    fontWeight: "700",
  },
  signedOutBody: {
    gap: spacing.md,
  },
  bodyText: {
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 19,
  },
  authRow: {
    flexDirection: "row",
    gap: spacing.sm,
  },
  primaryBtn: {
    flex: 1,
    backgroundColor: colors.pitchGreen,
    borderWidth: 1,
    borderColor: colors.pitchGreenBright,
    borderRadius: radius.md,
    paddingVertical: 12,
    alignItems: "center",
  },
  primaryBtnText: {
    color: colors.ivory,
    fontSize: 14,
    fontWeight: "700",
  },
  outlineBtn: {
    flex: 1,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.goldBorder,
    backgroundColor: colors.goldTint,
    paddingVertical: 12,
    alignItems: "center",
  },
  outlineBtnText: {
    color: colors.gold,
    fontSize: 14,
    fontWeight: "700",
  },
  settingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  settingText: {
    flex: 1,
    gap: 2,
  },
  settingTitle: {
    color: colors.text,
    fontSize: 14,
    fontWeight: "700",
  },
  settingSub: {
    color: colors.textMuted,
    fontSize: 11,
    lineHeight: 15,
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
  },
  volumeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    paddingLeft: 2,
  },
  volumeLabel: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: "600",
  },
  stepper: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  stepBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    alignItems: "center",
    justifyContent: "center",
  },
  stepText: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "700",
  },
  volumeValue: {
    color: colors.text,
    fontSize: 12,
    fontFamily: "monospace",
    minWidth: 38,
    textAlign: "center",
  },
  infoText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontFamily: "monospace",
  },
  mutedText: {
    color: colors.textMuted,
    fontSize: 12,
    lineHeight: 17,
  },
  notificationNote: {
    fontSize: 11,
    lineHeight: 16,
  },
  notificationNoteSuccess: {
    color: colors.pitchGreenText,
  },
  notificationNoteWarning: {
    color: colors.gold,
  },
});
