import { ApiError, createApiClient } from "@krikbuzz/shared/api/client";
import { API_BASE_URL } from "@/services/config";

export { ApiError };

export const apiClient = createApiClient(API_BASE_URL, {
  timeoutMs: 12_000,
});

/**
 * Helper for protected mobile API calls: automatically notifies the auth
 * context to clear expired sessions when the backend responds with HTTP 401.
 */
export async function runAuthenticatedRequest<T>(
  token: string | null,
  fn: (activeToken: string) => Promise<T>,
  onUnauthorized: (reason?: string) => void | Promise<void>
): Promise<T> {
  if (!token) {
    throw new ApiError("Please sign in to continue.", 401);
  }
  try {
    return await fn(token);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      await onUnauthorized("Your session expired. Please sign in again.");
    }
    throw err;
  }
}
