import {
  getRemoteUserAuthHeaders,
  isRemoteChatPagePath,
  isRemoteWorkspacePagePath,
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

export async function fetchRemoteAuthenticatedAccountEmail(): Promise<string | null> {
  if (typeof window === 'undefined') {
    return null;
  }

  const pathname = typeof window.location?.pathname === 'string' ? window.location.pathname : '';
  if (isRemoteWorkspacePagePath(pathname) || isRemoteChatPagePath(pathname)) {
    return null;
  }

  try {
    const response = await fetch(`${window.location.origin}/api/users/me`, {
      method: 'GET',
      headers: {
        ...getRemoteUserAuthHeaders(),
        'X-Requested-With': 'XMLHttpRequest',
      },
      credentials: 'include',
    });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as RemoteMeResponse;
    const email = payload?.user?.email;
    return typeof email === 'string' && email.trim().length > 0 ? email.trim().toLowerCase() : null;
  } catch {
    return null;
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
