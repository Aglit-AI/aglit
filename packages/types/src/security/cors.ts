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
  'X-Aglit-Public-Chat-Session',
  'x-aglit-public-chat-session',
  'X-Aglit-Remote-Session',
  'X-Aglit-Encrypted',
  'x-aglit-encrypted',
  'X-Aglit-Client-Instance',
  'X-Aglit-Device-Label',
  'X-Aglit-Request-Nonce',
  'x-aglit-request-nonce',
  'X-Aglit-Request-Signature',
  'x-aglit-request-signature',
  'X-Requested-With',
  'x-requested-with',
  'Accept',
  'accept',
  'X-Api-Key',
  'x-api-key',
  'Mcp-Session-Id',
  'mcp-protocol-version',
] as const;

export const REMOTE_ACCESS_CORS_ALLOWED_HEADERS_VALUE =
  REMOTE_ACCESS_CORS_ALLOWED_HEADERS.join(', ');
