/**
 * Shared error messages and codes for Anywhere Access (remote chat) functionality.
 * Used across desktop app, web app, mobile app, and Cloudflare workers.
 */

export type RemoteAccessErrorCode =
  | 'chat_initialization_failed'
  | 'desktop_unreachable'
  | 'tunnel_unreachable'
  | 'anywhere_access_disabled'
  | 'agent_not_found'
  | 'auth_required'
  | 'user_not_found';

export type RemoteAccessError = {
  code: RemoteAccessErrorCode;
  title: string;
  message: string;
  hint?: string;
};

/**
 * Common error messages for Anywhere Access connectivity issues.
 * These are used across web, mobile, and worker contexts.
 */
export const REMOTE_ACCESS_ERRORS = {
  /**
   * Desktop app is unreachable (HTTP 5xx errors or network failures)
   */
  DESKTOP_UNREACHABLE: {
    code: 'desktop_unreachable' as const,
    title: 'Unable to reach your desktop app.',
    message: 'Make sure it is running and try again.',
    hint: 'Disable and then re-enable Anywhere Access if the issue persists.',
  },

  /**
   * Chat initialization failed (usually when serving static chat page fails)
   */
  CHAT_INITIALIZATION_FAILED: {
    code: 'chat_initialization_failed' as const,
    title: 'Unable to reach your desktop app.',
    message: 'Make sure it is running and try again.',
    hint: 'Disable and then re-enable Anywhere Access if the issue persists.',
  },

  /**
   * Cloudflare tunnel is unreachable
   */
  TUNNEL_UNREACHABLE: {
    code: 'tunnel_unreachable' as const,
    title: 'Connecting to desktop agent…',
    message: "We couldn't reach the remote tunnel for this agent.",
    hint: 'Confirm the Aglit desktop app is running and that Anywhere Access is enabled, then retry.',
  },

  /**
   * Anywhere Access is disabled for the agent
   */
  ANYWHERE_ACCESS_DISABLED: {
    code: 'anywhere_access_disabled' as const,
    title: 'Anywhere Access is disabled',
    message: 'This agent does not have Anywhere Access enabled on your desktop app.',
    hint: 'Open the Aglit desktop app, enable Anywhere Access for the agent, then reload this page.',
  },

  /**
   * Agent not found
   */
  AGENT_NOT_FOUND: {
    code: 'agent_not_found' as const,
    title: 'Agent Not Found',
    message: 'The requested agent could not be found.',
    hint: 'Verify the agent exists in your desktop app.',
  },

  /**
   * Authentication required
   */
  AUTH_REQUIRED: {
    code: 'auth_required' as const,
    title: 'Sign in required',
    message: 'Sign in with your Google account to use Anywhere Access.',
    hint: 'The web app needs to verify your identity before it can connect to your desktop agent.',
  },

  /**
   * User not found in registry
   */
  USER_NOT_FOUND: {
    code: 'user_not_found' as const,
    title: 'User not found',
    message: 'We could not find an Aglit account for this Google email.',
    hint: 'Sign in with the same Google account you used in the desktop app.',
  },
} as const satisfies Record<string, RemoteAccessError>;

/**
 * Helper to format a desktop unreachable error message as a single string.
 * Useful for simple error state contexts (like React Native).
 */
export function formatDesktopUnreachableError(): string {
  const err = REMOTE_ACCESS_ERRORS.DESKTOP_UNREACHABLE;
  return `${err.title} ${err.message} ${err.hint}`;
}

const CLOUDFLARE_TUNNEL_TRANSPORT_TEXT_RE =
  /error(?:\s+code)?[:\s]+(?:1003|1016|1033|52[0-6]|530)\b|direct ip access not allowed|cloudflare tunnel error/i;

const collectTransportFailureText = (value: unknown, depth = 0): string => {
  if (depth > 3 || value == null) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (typeof value !== 'object') {
    return '';
  }
  const record = value as Record<string, unknown>;
  return [record.error, record.reason, record.message, record.code, record.title, record.hint]
    .map(part => collectTransportFailureText(part, depth + 1))
    .filter(Boolean)
    .join(' ');
};

/**
 * Cloudflare origin/tunnel HTML and plain-text pages (for example `error code: 1003`)
 * are transport failures, not authentication failures.
 */
export const isCloudflareTunnelTransportText = (value: unknown): boolean =>
  CLOUDFLARE_TUNNEL_TRANSPORT_TEXT_RE.test(collectTransportFailureText(value));

export const isCloudflareTunnelTransportFailure = (
  status: number,
  bodyText?: string | null
): boolean => {
  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    status === 524 ||
    status === 530 ||
    (status >= 520 && status <= 527)
  ) {
    return true;
  }
  return isCloudflareTunnelTransportText(bodyText);
};
