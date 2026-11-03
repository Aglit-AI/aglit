/**
 * Fetch wrapper that automatically handles 401 errors by redirecting to login
 *
 * When visiting https://console.aglit.ai/, if we get a "Failed to load resource: the server
 * responded with a status of 401 ()" error, this will automatically redirect to aglit.ai
 * to re-authenticate.
 *
 * This is set up globally in main.tsx via setupGlobalFetchInterceptor(), which means
 * ALL fetch calls throughout the app will automatically handle 401 errors.
 *
 * IMPORTANT: Does NOT redirect for "setup required" errors where user is OAuth-authenticated
 * but needs to complete 2FA/encryption setup. These are identified by specific error codes.
 */

import { redirectToLogin } from '../hooks/useAuth';
import { DOMAIN_NAME, isLocalWebAppHost } from '../config';
import { isRemoteSessionSetupRequiredReason } from '@aglit-ai/public-api-client';

/**
 * Read a cookie value by name
 */
const readCookie = (name: string): string | null => {
  if (typeof document === 'undefined') {
    return null;
  }
  const cookies = document.cookie.split(';');
  for (const cookie of cookies) {
    const [cookieName, cookieValue] = cookie.trim().split('=');
    if (cookieName === name) {
      return decodeURIComponent(cookieValue);
    }
  }
  return null;
};

/**
 * Clear all Aglit-related cookies
 * This should be called on logout to ensure complete cleanup
 */
export const clearAglitCookies = (): void => {
  if (typeof document === 'undefined') {
    return;
  }

  const cookieNames = [
    'aglit_session_id',
    'aglit_csrf_token',
    'aglit_access_token',
    'aglit_refresh_token',
    'aglit_access_token_expires_at',
  ];

  const { hostname } = window.location;
  const domain = hostname === DOMAIN_NAME || hostname.endsWith(`.${DOMAIN_NAME}`) ? `.${DOMAIN_NAME}` : undefined;

  for (const name of cookieNames) {
    // Clear with domain (for production)
    if (domain) {
      document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT; Domain=${domain}; Secure; SameSite=Lax`;
    }
    // Also clear without domain (for localhost and fallback)
    document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  }
};

/**
 * Determine whether we should automatically redirect on 401 responses.
 * Only the authenticated app host (console.aglit.ai or console.aglit.app) should force redirects.
 */
const shouldAutoRedirectOn401 = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const { hostname } = window.location;
  return isLocalWebAppHost(hostname);
};

const isAuthoritativeAuthCheck = (input: RequestInfo | URL): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

  try {
    const pathname = new URL(rawUrl, window.location.origin).pathname.replace(/\/+$/, '') || '/';
    return pathname === '/users/me' || pathname === '/api/users/me';
  } catch {
    return false;
  }
};

/**
 * Custom fetch wrapper that intercepts 401 responses and redirects to login
 * Use this instead of raw fetch() for all authenticated API calls
 */
export async function fetchWithAuth(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const response = await fetch(input, init);

  // Only the consolidated user-session check is authoritative for login state.
  // A scoped API can return 401 because a device, workspace, or stream grant is
  // unavailable; redirecting the whole app for that response creates login loops.
  if (response.status === 401 && isAuthoritativeAuthCheck(input)) {
    console.warn('[fetchWithAuth] Received 401 Unauthorized, redirecting to login');
    redirectToLogin();

    // Still return the response for any code that needs to handle it gracefully
    // But the redirect will happen immediately
  }

  return response;
}

/**
 * Setup global fetch interceptor by replacing window.fetch
 * This ensures ALL fetch calls automatically handle 401 errors
 *
 * Call this once during app initialization
 */
export function setupGlobalFetchInterceptor(): void {
  if (typeof window === 'undefined') {
    return;
  }

  // Store original fetch
  const originalFetch = window.fetch;

  // Safe HTTP methods that don't need CSRF protection
  const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
  const CSRF_REPAIR_PATH = '/api/users/me';
  let authFailureConfirmation: Promise<Response | null> | null = null;

  const confirmAuthoritativeAuthFailure = (): Promise<Response | null> => {
    if (!authFailureConfirmation) {
      authFailureConfirmation = originalFetch('/api/users/me', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: { 'X-Aglit-Auth-Confirmation': '1' },
      })
        .catch(error => {
          console.warn('[fetchWithAuth] Auth failure confirmation could not complete:', error);
          return null;
        })
        .finally(() => {
          authFailureConfirmation = null;
        });
    }
    return authFailureConfirmation;
  };

  const isInvalidCsrfResponse = async (response: Response): Promise<boolean> => {
    if (response.status !== 403) return false;
    try {
      const body = await response.clone().json();
      const code = body?.code ?? body?.reason ?? body?.error?.code ?? body?.error;
      const message = body?.message ?? body?.error?.message;
      return (
        code === 'csrf_invalid' ||
        (typeof message === 'string' && message.toLowerCase().includes('invalid csrf'))
      );
    } catch {
      return false;
    }
  };

  const withCurrentCsrfHeader = (requestInit: RequestInit | undefined): RequestInit => {
    const csrfToken = readCookie('aglit_csrf_token');
    const headers = new Headers(requestInit?.headers || {});
    if (csrfToken) headers.set('X-AGLIT-CSRF', csrfToken);
    return { ...requestInit, headers };
  };

  // Override window.fetch with our wrapper
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    // Automatically inject CSRF token for non-safe methods
    const method = init?.method?.toUpperCase() || 'GET';
    const needsCsrf = !SAFE_METHODS.has(method);

    if (needsCsrf) {
      const csrfToken = readCookie('aglit_csrf_token');

      if (csrfToken) {
        // Clone or create init object to add CSRF header
        const headers = new Headers(init?.headers || {});
        headers.set('X-AGLIT-CSRF', csrfToken);

        init = {
          ...init,
          headers,
        };
      }
    }

    let response = await originalFetch(input, init);

    // CSRF remains deny-by-default on the server. If the readable token cookie
    // drifted from the still-valid HttpOnly session, refresh it through the
    // authenticated /users/me boundary and retry this mutation exactly once.
    if (needsCsrf && (await isInvalidCsrfResponse(response))) {
      const repairResponse = await originalFetch(CSRF_REPAIR_PATH, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
      });
      if (repairResponse.ok) {
        response = await originalFetch(input, withCurrentCsrfHeader(init));
      }
    }

    // Automatically redirect on 401 or 403 for any fetch call
    // 401 = Unauthorized (no valid session)
    // 403 = Forbidden (account deleted or access denied)
    if (response.status === 401 || response.status === 403) {
      const autoRedirect = shouldAutoRedirectOn401();

      if (!autoRedirect) {
        return response;
      }

      // Check the response body for setup-required error codes
      // If it's a setup-required error, don't redirect - let the app handle it
      try {
        const clonedResponse = response.clone();
        const body = await clonedResponse.json();
        const reason = body?.reason || body?.code || body?.error?.code;
        if (
          typeof reason === 'string' &&
          (isRemoteSessionSetupRequiredReason(reason) || reason === 'REMOTE_USER_CHAT_DISABLED')
        ) {
          // This is a setup-required error, don't redirect
          return response;
        }
      } catch {
        // If we can't parse the body, continue with redirect logic
      }

      if (isAuthoritativeAuthCheck(input)) {
        // A single failed bootstrap request is not enough to destroy the current
        // navigation state. Confirm through a fresh, credentialed request; a
        // transport failure or retryable server response keeps the app in place.
        const confirmation = await confirmAuthoritativeAuthFailure();
        if (confirmation?.status === 401 || confirmation?.status === 403) {
          redirectToLogin();
        }
      }
    }

    return response;
  };
}
