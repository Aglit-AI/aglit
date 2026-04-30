import {
  getRemoteUserAuthHeaders,
  isRemoteDesktopPagePath,
  isRemotePublicChatPagePath,
  isRemoteWorkspacePagePath,
} from '../config/api';

type RemoteMeResponse = {
  user?: {
    email?: string | null;
  } | null;
};

type RemoteAuthMode = 'api_key' | 'email' | 'user' | null;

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
  if (
    pathname.startsWith('/remote-access/') ||
    isRemoteWorkspacePagePath(pathname) ||
    isRemotePublicChatPagePath(pathname) ||
    isRemoteDesktopPagePath(pathname)
  ) {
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
  authMode?: unknown;
  authenticatedEmail?: unknown;
  fetchedUserEmail?: string | null;
  apiKeyName?: unknown;
  apiKeyId?: unknown;
}): RemoteAuthenticatedAccountState {
  const payloadAuthMode: RemoteAuthMode =
    params.authMode === 'api_key' || params.authMode === 'email' || params.authMode === 'user'
      ? params.authMode
      : null;
  const payloadAuthenticatedEmail =
    normalizeOptionalString(params.authenticatedEmail)?.toLowerCase() || null;
  const fetchedUserEmail = normalizeOptionalString(params.fetchedUserEmail)?.toLowerCase() || null;
  const apiKeyName = normalizeOptionalString(params.apiKeyName);
  const apiKeyId = normalizeOptionalString(params.apiKeyId);
  const effectiveEmail = payloadAuthenticatedEmail ?? fetchedUserEmail;

  return {
    email: effectiveEmail,
    includeUserOauth:
      payloadAuthMode === 'user' || (Boolean(fetchedUserEmail) && !payloadAuthenticatedEmail),
    label: effectiveEmail ?? apiKeyName ?? apiKeyId ?? 'API key session',
    secondaryLabel: effectiveEmail
      ? null
      : payloadAuthMode === 'email'
        ? 'Email verified session'
        : 'API key session',
  };
}
