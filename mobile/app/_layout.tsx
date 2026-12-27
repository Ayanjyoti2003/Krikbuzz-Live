import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { LaunchSplashOverlay } from "@/components/LaunchSplashOverlay";
import { SoundSettingsProvider } from "@/features/audio";
import { AuthProvider } from "@/features/auth";
import { NotificationSettingsProvider } from "@/features/notifications";
import { colors } from "@/theme/colors";

void SplashScreen.preventAutoHideAsync().catch(() => {
  // Ignore when splash screen auto-hide is unavailable (e.g., web).
});

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <SoundSettingsProvider>
        <AuthProvider>
          <NotificationSettingsProvider>
            <StatusBar style="light" />
            <Stack
              screenOptions={{
                headerStyle: { backgroundColor: colors.surface },
                headerTintColor: colors.text,
                headerTitleStyle: { fontWeight: "700", fontSize: 16 },
                headerShadowVisible: false,
                contentStyle: { backgroundColor: colors.background },
              }}
            >
              <Stack.Screen name="index" options={{ headerShown: false }} />
              <Stack.Screen
                name="profile"
                options={{ title: "Profile & Settings" }}
              />
              <Stack.Screen
                name="login"
                options={{ title: "Sign In", presentation: "modal" }}
              />
              <Stack.Screen
                name="signup"
                options={{ title: "Create Account", presentation: "modal" }}
              />
              <Stack.Screen
                name="match/[id]"
                options={{ title: "Match Centre" }}
              />
            </Stack>
            <LaunchSplashOverlay />
          </NotificationSettingsProvider>
        </AuthProvider>
      </SoundSettingsProvider>
    </SafeAreaProvider>
  );
}
