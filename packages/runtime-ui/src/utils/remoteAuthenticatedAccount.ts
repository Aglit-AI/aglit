import {getPublicAppOrigin} from '../config/service-endpoints';
import {
  getPublicChatAuthGeneration,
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

type AccountProbeResult = { status: number; email: string | null };
let pendingAccountProbe: { scope: string; result: Promise<AccountProbeResult> } | undefined;

function readRemoteAccountIdentity(
  url: URL, headers: Record<string, string>, scope: string
): Promise<AccountProbeResult> {
  if (pendingAccountProbe?.scope === scope) return pendingAccountProbe.result;
  const result = (async () => {
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { ...headers, 'X-Requested-With': 'XMLHttpRequest' },
        credentials: 'include',
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) return { status: response.status, email: null };
      const payload = (await response.json()) as RemoteMeResponse;
      return { status: response.status, email: normalizeOptionalString(payload?.user?.email)?.toLowerCase() ?? null };
    } catch {
      return { status: 0, email: null };
    }
  })().finally(() => {
    if (pendingAccountProbe?.result === result) pendingAccountProbe = undefined;
  });
  pendingAccountProbe = { scope, result };
  return result;
}

export async function fetchRemoteAuthenticatedAccountEmail(
  options: { isCurrent?: () => boolean; onUnauthenticated?: () => void } = {}
): Promise<string | null> {
  if (typeof window === 'undefined') return null;

  const origin = getPublicAppOrigin();
  const url = new URL('/api/users/me?view=identity', origin);
  const accountAtStart = getRemoteUserEmail();
  const generation = getPublicChatAuthGeneration();
  const headers = getRemotePublicApiAuthHeaders();
  // Employee routing often replaces the initial route while this request is in
  // flight. The new route can wait on it but owns its own account/scope checks.
  const scope = JSON.stringify([origin, generation, accountAtStart, Object.entries(headers).sort()]);
  const { status, email } = await readRemoteAccountIdentity(url, headers, scope);
  if (options.isCurrent?.() === false || getRemoteUserEmail() !== accountAtStart ||
      getPublicChatAuthGeneration() !== generation || getPublicAppOrigin() !== origin) return null;
  if (status === 401 || status === 403) options.onUnauthenticated?.();
  if (!email) return null;
  // A computer's bootstrap cannot choose or replace this verified account.
  setRemoteUserEmail(email);
  return email;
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
