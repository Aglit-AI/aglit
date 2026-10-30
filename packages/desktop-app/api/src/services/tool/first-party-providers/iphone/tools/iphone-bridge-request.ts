import { hostPhoneBridgeConfiguration } from '../../../../devices/host-phone-bridge';

export const normalizeBridgeUrl = (value: unknown): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(
      'No host iOS bridge is configured for this managed device. Provide bridge_url or configure an exact deviceId registry entry.'
    );
  }
  return value.trim().replace(/\/$/, '');
};

export const appendQueryParam = (url: string, key: string, value: string): string => {
  try {
    const parsed = new URL(url);
    parsed.searchParams.set(key, value);
    return parsed.toString();
  } catch {
    return url;
  }
};

export const prepareDevClientUrl = (url: string): string => {
  let prepared = appendQueryParam(url, 'disableOnboarding', '1');
  prepared = appendQueryParam(prepared, 'lazy', 'false');
  return prepared;
};

export type BridgeDevice = {
  udid?: string;
  name?: string | null;
  productType?: string | null;
  productVersion?: string | null;
  [key: string]: unknown;
};

export type BridgePayload = {
  ok?: boolean;
  success?: boolean;
  error?: string;
  devices?: BridgeDevice[];
  configuredDevices?: BridgeDevice[];
  deviceDiagnostics?: unknown;
  pngBase64?: string;
  outputPath?: string;
  [key: string]: unknown;
};

// Physical-device WDA setup can legitimately spend tens of seconds mounting the
// developer image and starting XCTest. Keep the HTTP request alive long enough
// for that single low-level action; callers still receive the normal soft-timeout
// execution id and must wait before issuing another device action.
const DEFAULT_REQUEST_TIMEOUT_MS = 120000;

export const getBridgeToken = (): string => hostPhoneBridgeConfiguration().token;
export const getConfiguredBridgeUrl = (): string | undefined => hostPhoneBridgeConfiguration().bridgeUrl;

export async function requestIphoneBridge(
  bridgeUrl: string,
  method: 'GET' | 'POST',
  pathname: string,
  body?: Record<string, unknown>,
  options: { timeoutMs?: number } = {}
): Promise<BridgePayload> {
  const token = getBridgeToken();
  const timeoutMs =
    typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
      ? Math.max(1000, options.timeoutMs)
      : DEFAULT_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const ambiguousInput = pathname === '/mobile-action' && body?.action !== 'source';
  const timeoutMessage =
    `Host iOS bridge ${method} ${pathname} timed out after ${timeoutMs}ms` +
    (ambiguousInput
      ? '. Input outcome is unknown and was not replayed. Inspect the physical device before issuing more input.'
      : '');
  let response: Response;
  try {
    response = await fetch(`${bridgeUrl}${pathname}`, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timeout);
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(timeoutMessage);
    }
    throw error;
  }
  try {
    const text = await response.text();
    let payload: BridgePayload;
    try {
      payload = JSON.parse(text) as BridgePayload;
    } catch {
      payload = { ok: false, error: text };
    }
    if (!response.ok) {
      throw new Error(payload.error || `Host iOS bridge returned HTTP ${response.status}`);
    }
    return payload;
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw new Error(timeoutMessage);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
