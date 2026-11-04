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
