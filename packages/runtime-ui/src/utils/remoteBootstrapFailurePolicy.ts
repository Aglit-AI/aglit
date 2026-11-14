import { isCloudflareTunnelTransportText } from '@aglit-ai/types';

export type RemoteBootstrapFailurePayload = {
  error?: unknown;
  reason?: unknown;
  message?: unknown;
  code?: unknown;
};

export type RemoteBootstrapFailureDisposition = 'authenticate' | 'device-unavailable' | 'fatal';

export const REMOTE_DEVICE_ENROLLMENT_REQUIRED = 'This computer needs to be re-enrolled.';

export const isRemoteDeviceEnrollmentRequired = (
  payload: RemoteBootstrapFailurePayload | string | null | undefined
): boolean => {
  const values = typeof payload === 'string'
    ? [payload]
    : [payload?.error, payload?.reason, payload?.code, payload?.message];
  return values.some(value => typeof value === 'string' && (
    value === REMOTE_DEVICE_ENROLLMENT_REQUIRED ||
    value.toLowerCase().includes('enrollment_pairing_required')
  ));
};

export type AuthorizedRemoteScope = {
  deviceId: string | null;
};

// A retained shell is only safe for the exact scope that passed remote auth.
// A listed device, route id, or previous employee's authorization is insufficient.
export const isAuthorizedRemoteScope = (
  authorized: AuthorizedRemoteScope | null,
  selected: AuthorizedRemoteScope
): boolean =>
  Boolean(
    authorized?.deviceId &&
    selected.deviceId &&
    authorized.deviceId === selected.deviceId
  );

export const canRenderRemoteAuthenticatedScope = (options: {
  isSwitching: boolean;
  authorizedShell: boolean;
  runtimeReady: boolean;
  authenticated: boolean;
  optimisticContext: boolean;
  authorizedUnavailableScope: boolean;
}): boolean =>
  !options.isSwitching &&
  ((options.authorizedShell && options.runtimeReady) ||
    (options.authenticated && options.runtimeReady) ||
    options.optimisticContext ||
    options.authorizedUnavailableScope);

type BootstrapScope = AuthorizedRemoteScope;

/** Preserve UI readiness during revalidation, never across an employee/workspace change.
 * Requests remain authorized by the backend; failed auth still clears readiness.
 */
export const shouldRetainRemoteBootstrapAuth = (input: {
  authenticated: boolean;
  runtimeAuthReady: boolean;
  hasSessionCredentials: boolean;
  currentScope: BootstrapScope;
  authenticatedScope: BootstrapScope | null;
}): boolean =>
  Boolean(
    input.authenticated &&
    input.runtimeAuthReady &&
    input.hasSessionCredentials &&
    input.currentScope.deviceId &&
    input.authenticatedScope?.deviceId === input.currentScope.deviceId
  );

const TRANSIENT_DEVICE_STATUSES = new Set([404, 408, 425, 429, 502, 503, 504, 524, 530]);
const TRANSIENT_DEVICE_CODES = new Set([
  'device_not_found',
  'device_unavailable',
  'tunnel_unreachable',
]);

const normalizedPayloadCode = (
  payload: RemoteBootstrapFailurePayload | null | undefined
): string => {
  const value =
    typeof payload?.error === 'string'
      ? payload.error
      : typeof payload?.reason === 'string'
        ? payload.reason
        : typeof payload?.code === 'string'
          ? payload.code
          : '';
  return value.trim().toLowerCase();
};

export const isRemoteDeviceUnavailableText = (value: unknown): boolean => {
  if (typeof value !== 'string') {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  return (
    normalized.includes('econnrefused') ||
    normalized.includes('ehostunreach') ||
    normalized.includes('enetunreach') ||
    normalized.includes('enotfound') ||
    normalized.includes('etimedout') ||
    normalized.includes('connection refused') ||
    normalized.includes('failed to fetch') ||
    normalized.includes('networkerror when attempting to fetch resource')
  );
};

/**
 * Classifies only the top-level remote bootstrap/auth response. Protocol-specific
 * failures must remain local to their protocol handler and must never clear the
 * remote application session.
 */
export const classifyRemoteBootstrapFailure = (
  status: number,
  payload: RemoteBootstrapFailurePayload | null | undefined
): RemoteBootstrapFailureDisposition => {
  const code = normalizedPayloadCode(payload);
  if (
    TRANSIENT_DEVICE_CODES.has(code) ||
    TRANSIENT_DEVICE_STATUSES.has(status) ||
    isRemoteDeviceUnavailableText(payload?.error) ||
    isRemoteDeviceUnavailableText(payload?.reason) ||
    isRemoteDeviceUnavailableText(payload?.message) ||
    isCloudflareTunnelTransportText(payload)
  ) {
    return 'device-unavailable';
  }
  if (status === 401 || status === 403) {
    return 'authenticate';
  }
  return 'fatal';
};
