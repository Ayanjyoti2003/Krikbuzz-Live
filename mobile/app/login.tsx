import { useState } from "react";
import { Link, router } from "expo-router";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  validateEmail,
  validateLoginPassword,
} from "@krikbuzz/shared/lib/authValidation";

import { FormField } from "@/components/FormField";
import { GradientButton } from "@/components/GradientButton";
import { PasswordInput } from "@/components/PasswordInput";
import { ScreenContainer } from "@/components/ScreenContainer";
import { SurfaceCard } from "@/components/SurfaceCard";
import { useMobileAuth } from "@/features/auth";
import { ApiError } from "@/services/api";
import { colors, radius, spacing } from "@/theme/colors";

export default function LoginScreen() {
  const { login, isLoading } = useMobileAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [emailError, setEmailError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async () => {
    if (isLoading) return;
    setFormError(null);

    const eErr = validateEmail(email);
    const pErr = validateLoginPassword(password);
    setEmailError(eErr);
    setPasswordError(pErr);
    if (eErr || pErr) return;

    try {
      await login(email, password);
      setPassword("");
      router.replace("/");
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 401) {
          setFormError("Invalid email or password. Please try again.");
        } else {
          setFormError(err.message);
        }
      } else {
        setFormError(
          err instanceof Error ? err.message : "Unable to sign in right now."
        );
      }
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScreenContainer>
        <View style={styles.header}>
          <Text style={styles.title}>Welcome back</Text>
          <Text style={styles.subtitle}>
            Sign in to predict upcoming overs and join live fan chat.
          </Text>
        </View>

        <SurfaceCard elevated>
          <View style={styles.formStack}>
            <FormField
              label="Email"
              value={email}
              onChangeText={(text) => {
                setEmail(text);
                if (emailError) setEmailError(null);
                if (formError) setFormError(null);
              }}
              error={emailError}
              placeholder="fan@example.com"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
              editable={!isLoading}
            />

            <PasswordInput
              label="Password"
              value={password}
              onChangeText={(text) => {
                setPassword(text);
                if (passwordError) setPasswordError(null);
                if (formError) setFormError(null);
              }}
              error={passwordError}
              placeholder="Enter password"
              textContentType="password"
              editable={!isLoading}
            />

            {formError ? (
              <View accessibilityRole="alert" style={styles.errorBox}>
                <Text style={styles.errorText}>{formError}</Text>
              </View>
            ) : null}

            <GradientButton
              label={isLoading ? "Signing In…" : "Sign In"}
              onPress={() => void handleSubmit()}
              disabled={isLoading}
              style={{ marginTop: spacing.xs }}
            />

            <View style={styles.footerRow}>
              <Text style={styles.footerText}>New to Krikbuzz Live? </Text>
              <Link href="/signup" replace asChild>
                <Pressable disabled={isLoading}>
                  <Text style={styles.linkText}>Create account</Text>
                </Pressable>
              </Link>
            </View>
          </View>
        </SurfaceCard>

        <Pressable onPress={() => router.back()} style={styles.backLink}>
          <Text style={styles.backLinkText}>Back to Match Centre</Text>
        </Pressable>
      </ScreenContainer>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    gap: 6,
    marginTop: spacing.sm,
  },
  title: {
    color: colors.text,
    fontSize: 24,
    fontWeight: "800",
  },
  subtitle: {
    color: colors.textSecondary,
    fontSize: 14,
    lineHeight: 20,
  },
  formStack: {
    gap: spacing.md,
  },
  errorBox: {
    padding: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: "rgba(201, 75, 67, 0.45)",
    backgroundColor: "rgba(201, 75, 67, 0.12)",
  },
  errorText: {
    color: "#F5C0BC",
    fontSize: 13,
    lineHeight: 18,
  },
  footerRow: {
    flexDirection: "row",
    justifyContent: "center",
    marginTop: 4,
  },
  footerText: {
    color: colors.textSecondary,
    fontSize: 13,
  },
  linkText: {
    color: colors.accentStart,
    fontSize: 13,
    fontWeight: "700",
  },
  backLink: {
    alignItems: "center",
    paddingVertical: spacing.sm,
  },
  backLinkText: {
    color: colors.textMuted,
    fontSize: 13,
    fontWeight: "600",
  },
});
