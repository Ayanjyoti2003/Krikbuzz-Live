// Shared platform-independent authentication input validation matching FastAPI schemas.

export const AUTH_LIMITS = {
  nameMin: 2,
  nameMax: 100,
  passwordMin: 8,
  passwordMax: 128,
} as const;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateDisplayName(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < AUTH_LIMITS.nameMin) {
    return `Name must be at least ${AUTH_LIMITS.nameMin} characters.`;
  }
  if (trimmed.length > AUTH_LIMITS.nameMax) {
    return `Name must be ${AUTH_LIMITS.nameMax} characters or fewer.`;
  }
  return null;
}

export function validateEmail(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return "Email address is required.";
  }
  if (!EMAIL_PATTERN.test(trimmed)) {
    return "Enter a valid email address.";
  }
  return null;
}

export function validateLoginPassword(raw: string): string | null {
  if (!raw) {
    return "Password is required.";
  }
  return null;
}

export function validateSignupPassword(raw: string): string | null {
  if (raw.length < AUTH_LIMITS.passwordMin) {
    return `Password must be at least ${AUTH_LIMITS.passwordMin} characters.`;
  }
  if (raw.length > AUTH_LIMITS.passwordMax) {
    return `Password must be ${AUTH_LIMITS.passwordMax} characters or fewer.`;
  }
  return null;
}
