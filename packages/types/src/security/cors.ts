/**
 * Shared CORS header configuration for remote access endpoints.
 *
 * Keeping these definitions in their own module prevents drift between
 * the desktop app, public API workers, and any other surface that needs
 * to expose/allow the same headers for signed & encrypted requests.
 */
export const REMOTE_ACCESS_CORS_ALLOWED_HEADERS = [
  'Content-Type',
  'Authorization',
  'X-Aglit-Authorization',
  'X-Aglit-Auth-Mode',
  'x-aglit-auth-mode',
  'X-Aglit-Public-Chat-Session',
  'x-aglit-public-chat-session',
  'X-Aglit-Remote-Session',
  'x-aglit-remote-session',
  'X-Aglit-Session-Owner',
  'x-aglit-session-owner',
  'X-Aglit-Encrypted',
  'x-aglit-encrypted',
  'X-Aglit-Client-Instance',
  'x-aglit-client-instance',
  'X-Aglit-Client-Instance-Id',
  'x-aglit-client-instance-id',
  'X-Aglit-Device-Id',
  'x-aglit-device-id',
  'X-Aglit-Device-Label',
  'x-aglit-device-label',
  'X-Aglit-Runtime-Session-Id',
  'x-aglit-runtime-session-id',
  'X-Aglit-User-Email',
  'x-aglit-user-email',
  'X-Aglit-Workspace-Id',
  'x-aglit-workspace-id',
  'X-Aglit-Request-Nonce',
  'x-aglit-request-nonce',
  'X-Aglit-Request-Signature',
  'x-aglit-request-signature',
  'X-Requested-With',
  'x-requested-with',
  'Accept',
  'accept',
  'Cache-Control',
  'cache-control',
  'X-Api-Key',
  'x-api-key',
  'Mcp-Session-Id',
  'mcp-protocol-version',
  'X-CSRF-Token',
  'x-csrf-token',
] as const;

export const REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE =
  REMOTE_ACCESS_CORS_ALLOWED_HEADERS.join(', ');
