import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { SoundSettingsProvider } from "@/features/audio";
import { AuthProvider } from "@/features/auth";
import { NotificationSettingsProvider } from "@/features/notifications";
import { colors } from "@/theme/colors";

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <SoundSettingsProvider>
        <NotificationSettingsProvider>
          <AuthProvider>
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
          </AuthProvider>
        </NotificationSettingsProvider>
      </SoundSettingsProvider>
    </SafeAreaProvider>
  );
}
