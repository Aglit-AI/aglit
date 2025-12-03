/**
 * Fetch wrapper that automatically handles 401 errors by redirecting to login
 *
 * When visiting https://app.aglit.ai/, if we get a "Failed to load resource: the server
 * responded with a status of 401 ()" error, this will automatically redirect to aglit.ai
 * to re-authenticate.
 *
 * This is set up globally in main.tsx via setupGlobalFetchInterceptor(), which means
 * ALL fetch calls throughout the app will automatically handle 401 errors.
 */

import { redirectToLogin } from '../hooks/useAuth';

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
  const domain = hostname.endsWith('aglit.ai') ? '.aglit.ai' : undefined;

  console.log('[clearAglitCookies] Clearing cookies with domain:', domain);
  console.log('[clearAglitCookies] Cookies before clearing:', document.cookie);

  for (const name of cookieNames) {
    // Clear with domain (for production)
    if (domain) {
      document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT; Domain=${domain}; Secure; SameSite=Lax`;
    }
    // Also clear without domain (for localhost and fallback)
    document.cookie = `${name}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
  }

  console.log('[clearAglitCookies] Cookies after clearing:', document.cookie);
  console.log('[clearAglitCookies] Cleared all Aglit cookies');
};

/**
 * Determine whether we should automatically redirect on 401 responses.
 * Only the authenticated app host (app.aglit.ai or localhost:6173) should force redirects.
 */
const shouldAutoRedirectOn401 = (): boolean => {
  if (typeof window === 'undefined') {
    return false;
  }

  const { hostname, port } = window.location;
  const isProdAppHost = hostname === 'app.aglit.ai' || hostname.startsWith('app.');
  const isLocalAppHost = (hostname === 'localhost' || hostname === '127.0.0.1') && port === '6173';

  return isProdAppHost || isLocalAppHost;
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

  // If we get a 401 Unauthorized, redirect to login
  if (response.status === 401) {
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

  // Track when the app loaded to allow initial auth check time
  const appLoadTime = Date.now();
  const INITIAL_AUTH_DELAY_MS = 2000; // Wait 2 seconds after load before redirecting on 401

  // Safe HTTP methods that don't need CSRF protection
  const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

  // Override window.fetch with our wrapper
  window.fetch = async function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    // Automatically inject CSRF token for non-safe methods
    const method = init?.method?.toUpperCase() || 'GET';
    const needsCsrf = !SAFE_METHODS.has(method);

    if (needsCsrf) {
      const csrfToken = readCookie('aglit_csrf_token');
      console.log('[Fetch Interceptor] Method:', method, 'Needs CSRF:', needsCsrf);
      console.log(
        '[Fetch Interceptor] CSRF token from cookie:',
        csrfToken ? 'present' : 'NOT FOUND'
      );
      console.log('[Fetch Interceptor] All cookies:', document.cookie);

      if (csrfToken) {
        // Clone or create init object to add CSRF header
        const headers = new Headers(init?.headers || {});
        headers.set('X-AGLIT-CSRF', csrfToken);

        init = {
          ...init,
          headers,
        };
        console.log('[Fetch Interceptor] Added X-AGLIT-CSRF header');
      } else {
        console.warn(
          '[Fetch Interceptor] No CSRF token found in cookies - request will likely fail with 403'
        );
      }
    }

    const response = await originalFetch(input, init);

    // Automatically redirect on 401 or 403 for any fetch call
    // 401 = Unauthorized (no valid session)
    // 403 = Forbidden (account deleted or access denied)
    if (response.status === 401 || response.status === 403) {
      const autoRedirect = shouldAutoRedirectOn401();

      if (!autoRedirect) {
        console.warn(
          `[Global Fetch Interceptor] Received ${response.status} on non-app host, skipping auto redirect`
        );
        return response;
      }

      // Check if this is the /users/me endpoint (initial auth check)
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : (input as Request).url;
      const isAuthCheckEndpoint = url.includes('/users/me') && !url.includes('/users/me/');
      const isUserEndpoint = url.includes('/users/me');

      if (response.status === 403 && isUserEndpoint) {
        // 403 on /users/me/* endpoints indicates account was deleted
        console.warn(
          '[Global Fetch Interceptor] Account no longer exists (403), redirecting to login'
        );
        redirectToLogin();
      } else if (isAuthCheckEndpoint) {
        // For /users/me, always redirect on 401
        // This handles the case where user visits app.aglit.ai without being logged in
        console.warn('[Global Fetch Interceptor] Auth check failed (401), redirecting to login');
        redirectToLogin();
      } else {
        // For other endpoints, check delay to prevent redirect during active auth flow
        const timeSinceLoad = Date.now() - appLoadTime;
        const isWithinInitialDelay = timeSinceLoad < INITIAL_AUTH_DELAY_MS;

        if (!isWithinInitialDelay) {
          console.warn(
            `[Global Fetch Interceptor] Received ${response.status} ${response.statusText}, redirecting to login`
          );
          redirectToLogin();
        }
      }
    }

    return response;
  };

  console.log('[fetchWithAuth] Global fetch interceptor installed');
}
