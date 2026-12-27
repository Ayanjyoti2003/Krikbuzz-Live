// Pure platform-independent JWT payload expiry utilities (no `atob` required).

const BASE64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeBase64Url(input: string): string | null {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  let bits = 0;
  let value = 0;
  let output = "";

  for (let i = 0; i < normalized.length; i += 1) {
    const idx = BASE64_CHARS.indexOf(normalized[i]);
    if (idx === -1) return null;
    value = (value << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output += String.fromCharCode((value >> bits) & 0xff);
    }
  }
  return output;
}

/** Decode JWT payload `exp` (in epoch ms) for client-side UX expiry detection only.
 *  The backend always remains the sole authority for JWT signature verification. */
export function parseJwtExpiryMs(token: string): number | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const json = decodeBase64Url(parts[1]);
    if (!json) return null;
    const payload = JSON.parse(json) as { exp?: unknown };
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
      return null;
    }
    return payload.exp * 1000;
  } catch {
    return null;
  }
}

export function isJwtExpired(
  token: string,
  nowMs: number = Date.now(),
  skewMs: number = 30_000
): boolean {
  const expMs = parseJwtExpiryMs(token);
  if (expMs === null) return false;
  return nowMs + skewMs >= expMs;
}
