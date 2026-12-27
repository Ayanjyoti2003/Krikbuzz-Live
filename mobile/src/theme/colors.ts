// Restrained cricket-inspired dark theme tokens (Phase 8.5D).
export const colors = {
  // Core dark charcoal surfaces
  background: "#111315",
  surface: "#1B1D1E",
  surfaceElevated: "#232628",
  border: "#2D3133",
  borderStrong: "#3C4144",

  // Typography (warm scoreboard ivory hierarchy)
  ivory: "#E5E1D8",
  text: "#EFECE6",
  textSecondary: "#B7B5AE",
  textMuted: "#878986",

  // Cricket-specific identity accents
  pitchGreen: "#183C32",
  pitchGreenBright: "#2F6E5B",
  pitchGreenTint: "rgba(24, 60, 50, 0.45)",
  pitchGreenText: "#9DE3BE",
  cricketRed: "#C94B43",
  gold: "#D5A95F",
  goldTint: "rgba(213, 169, 95, 0.14)",
  goldBorder: "rgba(213, 169, 95, 0.45)",

  // Secondary interactive accent (retained electric cyan)
  accentStart: "#00C6FF",
  accentEnd: "#0072FF",

  // Semantic states
  live: "#2EBA72",
  liveBg: "#183C32",
  danger: "#C94B43",
  warning: "#D5A95F",
} as const;

export const spacing = {
  xs: 6,
  sm: 10,
  md: 16,
  lg: 20,
  xl: 28,
} as const;

export const radius = {
  sm: 10,
  md: 14,
  lg: 18,
  pill: 999,
} as const;
