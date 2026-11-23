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
  // Previously shipped clients may still preflight these aliases. New clients do not send them.
  'X-Aglit-Authorization',
  'X-Aglit-Auth-Mode',
  'X-Aglit-Public-Chat-Session',
  // Conversation context is separate from the account session credential.
  'X-Aglit-Conversation-Session-Id',
  'X-Aglit-Remote-Session',
  'X-Aglit-Session-Owner',
  'X-Aglit-Encrypted',
  'X-Aglit-Bootstrap-Version',
  'X-Aglit-Bootstrap-Nonce',
  'X-Aglit-Client-Instance',
  'X-Aglit-Client-Instance-Id',
  'X-Aglit-Device-Id',
  'X-Aglit-Device-Label',
  'X-Aglit-Runtime-Session-Id',
  'X-Aglit-User-Email',
  'X-Aglit-Workspace-Id',
  'X-Aglit-Request-Version',
  'X-Aglit-Request-Timestamp',
  'X-Aglit-Request-Nonce',
  'X-Aglit-Request-Signature',
  'X-Requested-With',
  'Accept',
  'Cache-Control',
  'X-Api-Key',
  'Mcp-Session-Id',
  'mcp-protocol-version',
  'X-CSRF-Token',
  'x-csrf-token',
] as const;

export const REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE =
  REMOTE_ACCESS_CORS_ALLOWED_HEADERS.join(', ');
