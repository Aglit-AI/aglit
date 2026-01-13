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
export declare const REMOTE_ACCESS_ERRORS: {
  /**
   * Desktop app is unreachable (HTTP 5xx errors or network failures)
   */
  readonly DESKTOP_UNREACHABLE: {
    readonly code: 'desktop_unreachable';
    readonly title: 'Unable to reach your desktop app.';
    readonly message: 'Make sure it is running and try again.';
    readonly hint: 'Disable and then re-enable Anywhere Access if the issue persists.';
  };
  /**
   * Chat initialization failed (usually when serving static chat page fails)
   */
  readonly CHAT_INITIALIZATION_FAILED: {
    readonly code: 'chat_initialization_failed';
    readonly title: 'Unable to reach your desktop app.';
    readonly message: 'Make sure it is running and try again.';
    readonly hint: 'Disable and then re-enable Anywhere Access if the issue persists.';
  };
  /**
   * Cloudflare tunnel is unreachable
   */
  readonly TUNNEL_UNREACHABLE: {
    readonly code: 'tunnel_unreachable';
    readonly title: 'Connecting to desktop agent…';
    readonly message: "We couldn't reach the remote tunnel for this agent.";
    readonly hint: 'Confirm the Aglit desktop app is running and that Anywhere Access is enabled, then retry.';
  };
  /**
   * Anywhere Access is disabled for the agent
   */
  readonly ANYWHERE_ACCESS_DISABLED: {
    readonly code: 'anywhere_access_disabled';
    readonly title: 'Anywhere Access is disabled';
    readonly message: 'This agent does not have Anywhere Access enabled on your desktop app.';
    readonly hint: 'Open the Aglit desktop app, enable Anywhere Access for the agent, then reload this page.';
  };
  /**
   * Agent not found
   */
  readonly AGENT_NOT_FOUND: {
    readonly code: 'agent_not_found';
    readonly title: 'Agent Not Found';
    readonly message: 'The requested agent could not be found.';
    readonly hint: 'Verify the agent exists in your desktop app.';
  };
  /**
   * Authentication required
   */
  readonly AUTH_REQUIRED: {
    readonly code: 'auth_required';
    readonly title: 'Sign in required';
    readonly message: 'Sign in with your Google account to use Anywhere Access.';
    readonly hint: 'The web app needs to verify your identity before it can connect to your desktop agent.';
  };
  /**
   * User not found in registry
   */
  readonly USER_NOT_FOUND: {
    readonly code: 'user_not_found';
    readonly title: 'User not found';
    readonly message: 'We could not find an Aglit account for this Google email.';
    readonly hint: 'Sign in with the same Google account you used in the desktop app.';
  };
};
/**
 * Helper to format a desktop unreachable error message as a single string.
 * Useful for simple error state contexts (like React Native).
 */
export declare function formatDesktopUnreachableError(): string;
