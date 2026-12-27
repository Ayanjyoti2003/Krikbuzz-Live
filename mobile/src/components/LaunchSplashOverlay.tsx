import React, { useEffect, useRef, useState } from "react";
import * as SplashScreen from "expo-splash-screen";
import { Animated, Image, StyleSheet } from "react-native";

import { useMobileAuth } from "@/features/auth";

const SPLASH_IMAGE = require("../../assets/splash-screen.png");
const MIN_DISPLAY_MS = 650;
const FADE_DURATION_MS = 320;
const SPLASH_BG = "#011B0E";

/**
 * Full-screen branded loading overlay bridging the Android 12+ native splash
 * icon to the hydrated app without leaving a blank frame.
 */
export function LaunchSplashOverlay() {
  const { isHydrated } = useMobileAuth();
  const [minElapsed, setMinElapsed] = useState(false);
  const [imageReady, setImageReady] = useState(false);
  const [hidden, setHidden] = useState(false);
  const opacity = useRef(new Animated.Value(1)).current;
  const nativeHiddenRef = useRef(false);

  const hideNativeSplash = () => {
    if (nativeHiddenRef.current) return;
    nativeHiddenRef.current = true;
    void SplashScreen.hideAsync().catch(() => {
      // Ignore if native splash was already hidden.
    });
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      setMinElapsed(true);
    }, MIN_DISPLAY_MS);
    // Safety fallback so native splash never sticks if onLoad doesn't fire.
    const nativeFallback = setTimeout(hideNativeSplash, 1000);
    return () => {
      clearTimeout(timer);
      clearTimeout(nativeFallback);
    };
  }, []);

  useEffect(() => {
    if (!isHydrated || !minElapsed || hidden) return;
    hideNativeSplash();
    Animated.timing(opacity, {
      toValue: 0,
      duration: FADE_DURATION_MS,
      useNativeDriver: true,
    }).start(() => {
      setHidden(true);
    });
  }, [hidden, isHydrated, minElapsed, opacity]);

  if (hidden) return null;

  return (
    <Animated.View
      pointerEvents={isHydrated && minElapsed ? "none" : "auto"}
      style={[styles.container, { opacity }]}
    >
      <Image
        source={SPLASH_IMAGE}
        resizeMode="cover"
        style={styles.image}
        onLoadEnd={() => {
          if (!imageReady) setImageReady(true);
          hideNativeSplash();
        }}
        accessible={false}
      />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: SPLASH_BG,
    zIndex: 999,
  },
  image: {
    width: "100%",
    height: "100%",
  },
});
