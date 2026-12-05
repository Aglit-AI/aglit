import { isCloudflareTunnelTransportFailure } from '@aglit-ai/types';

export const TRANSIENT_TUNNEL_STATUS_CODES = new Set([502, 503, 504, 524, 530]);
export const REMOTE_PROXY_IDEMPOTENT_RETRY_DELAYS_MS = [750, 1500, 3000, 5000] as const;
export const REMOTE_ACCESS_REQUEST_HEADER = 'x-aglit-remote-access-request';

export const delay = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms));
};

export const shouldRetryProxyRequest = (method: string, status: number): boolean => {
  const normalizedMethod = method.trim().toUpperCase();
  return (
    (normalizedMethod === 'GET' || normalizedMethod === 'HEAD') &&
    TRANSIENT_TUNNEL_STATUS_CODES.has(status)
  );
};

export const shouldRetryAuthProxyFailure = (status: number, bodyText?: string | null): boolean =>
  TRANSIENT_TUNNEL_STATUS_CODES.has(status) || isCloudflareTunnelTransportFailure(status, bodyText);

// Use provider codes only. Exception messages and causes may contain request data.
const UPSTREAM_FAILURE_CODES = new Set([
  'connection_refused', 'connection_terminated', 'connection_timeout',
  'connection_limit_reached', 'connection_read_timeout', 'connection_write_timeout',
  'destination_unavailable', 'destination_not_found', 'destination_ip_prohibited',
  'destination_ip_unroutable', 'proxy_loop_detected', 'proxy_internal_error',
  'dns_error', 'dns_timeout', 'tls_protocol_error', 'tls_certificate_error',
  'http_request_error', 'http_upgrade_failed', 'http_request_denied',
  'http_protocol_error', 'http_response_incomplete', 'rate_limited',
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EPIPE', 'ETIMEDOUT', 'UND_ERR_SOCKET',
]);

export function remoteProxyFailureCode(error: unknown): string {
  const failure = error as { code?: unknown; message?: unknown; name?: unknown; cause?: unknown } | null;
  let aborted = false;
  for (const value of [failure, failure?.cause]) {
    if (!value || typeof value !== 'object') continue;
    const { code, message, name } = value as { code?: unknown; message?: unknown; name?: unknown };
    if (typeof code === 'string' && UPSTREAM_FAILURE_CODES.has(code)) return code;
    if (typeof message === 'string') {
      const proxyCode = /\bProxyError:\s*([a-z_]+)\b/.exec(message)?.[1];
      if (proxyCode && UPSTREAM_FAILURE_CODES.has(proxyCode)) return proxyCode;
      if (message === 'Network connection lost.') return 'network_connection_lost';
    }
    if (name === 'AbortError') aborted = true;
  }
  return aborted ? 'aborted' : 'unknown';
}
