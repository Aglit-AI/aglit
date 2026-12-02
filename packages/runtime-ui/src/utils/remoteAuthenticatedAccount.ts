import {getPublicAppOrigin} from '../config/service-endpoints';
import {
  getRemotePublicApiAuthHeaders,
  getRemoteUserEmail,
  setRemoteUserEmail,
} from '../config/api';

type RemoteMeResponse = {
  user?: {
    email?: string | null;
  } | null;
};

export type RemoteAuthenticatedAccountState = {
  label: string | null;
  secondaryLabel: string | null;
  includeUserOauth: boolean;
  email: string | null;
};

const normalizeOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export async function fetchRemoteAuthenticatedAccountEmail(
  options: { isCurrent?: () => boolean; onUnauthenticated?: () => void } = {}
): Promise<string | null> {
  if (typeof window === 'undefined') {
    return null;
  }

  const accountAtStart = getRemoteUserEmail();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8_000);
  try {
    const response = await fetch(new URL('/api/users/me?view=identity', getPublicAppOrigin()), {
      method: 'GET',
      headers: {
        ...getRemotePublicApiAuthHeaders(),
        'X-Requested-With': 'XMLHttpRequest',
      },
      credentials: 'include',
      redirect: 'error',
      signal: controller.signal,
    });
    if (!response.ok) {
      if ((response.status === 401 || response.status === 403) &&
          options.isCurrent?.() !== false && getRemoteUserEmail() === accountAtStart) {
        options.onUnauthenticated?.();
      }
      return null;
    }
    const payload = (await response.json()) as RemoteMeResponse;
    const email = payload?.user?.email;
    const authenticatedEmail =
      typeof email === 'string' && email.trim().length > 0 ? email.trim().toLowerCase() : null;
    if (!authenticatedEmail || options.isCurrent?.() === false || getRemoteUserEmail() !== accountAtStart) return null;
    // This principal comes from public account authentication, before endpoint
    // bootstrap. The unsigned device bootstrap cannot choose or replace it.
    setRemoteUserEmail(authenticatedEmail);
    return authenticatedEmail;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

export function buildRemoteAuthenticatedAccountState(params: {
  authenticatedEmail?: unknown;
  fetchedUserEmail?: string | null;
}): RemoteAuthenticatedAccountState {
  const payloadAuthenticatedEmail =
    normalizeOptionalString(params.authenticatedEmail)?.toLowerCase() || null;
  const fetchedUserEmail = normalizeOptionalString(params.fetchedUserEmail)?.toLowerCase() || null;
  const effectiveEmail = payloadAuthenticatedEmail ?? fetchedUserEmail;

  return {
    email: effectiveEmail,
    includeUserOauth: Boolean(fetchedUserEmail) && !payloadAuthenticatedEmail,
    label: effectiveEmail ?? 'Email verified session',
    secondaryLabel: effectiveEmail ? null : 'Email verified session',
  };
}
