import {
  createPublicApiClient,
  type PublicApiRouteInput,
  type PublicApiRoutePath,
} from '@aglit-ai/public-api-client';
import { spawn } from 'node:child_process';
import { getPublicApiBaseUrl } from '../config/remote-config';
import type { UserOAuthSession } from '../services/core/oauth-storage-schema';

export const createDesktopPublicApiClient = (baseUrl = getPublicApiBaseUrl()) =>
  createPublicApiClient({
    baseUrl,
    openPasskeyPage: async url => {
      const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'rundll32' : 'xdg-open';
      const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
      await new Promise<void>((resolve, reject) => {
        const child = spawn(command, args, { stdio: 'ignore', windowsHide: true });
        child.once('error', reject);
        child.once('exit', code => code === 0 ? resolve() : reject(new Error('Unable to open passkey verification.')));
      });
    },
  });

export const resolveDesktopPublicApiUrl = <Path extends PublicApiRoutePath>(
  path: Path,
  input: PublicApiRouteInput<Path>
): string => createDesktopPublicApiClient().resolveUrl(path, input);

type PublicApiRefreshProvider = PublicApiRouteInput<'/users/refresh-token'>['provider'];

export function accountSessionRefreshHeaders(session: UserOAuthSession): Record<string, string> | undefined {
  const sessionId = session.publicApiSession?.sessionId?.trim();
  if (!sessionId || !session.session.isActive || !(Date.parse(session.session.expiresAt) > Date.now()) ||
      (session.publicApiSession?.origin && session.publicApiSession.origin !== new URL(getPublicApiBaseUrl()).origin)) {
    return undefined;
  }
  return { 'x-aglit-public-chat-session': sessionId };
}

export function applyAccountSessionRenewal(
  session: UserOAuthSession,
  response: { sessionId?: string; csrfToken?: string; sessionExpiresAt?: string },
): Partial<UserOAuthSession> {
  const { sessionId, csrfToken, sessionExpiresAt } = response;
  if (!session.publicApiSession || typeof sessionId !== 'string' || !sessionId.trim() ||
      typeof csrfToken !== 'string' || !csrfToken.trim() || typeof sessionExpiresAt !== 'string' ||
      !(Date.parse(sessionExpiresAt) > Date.now())) return {};
  return {
    publicApiSession: { ...session.publicApiSession, sessionId, csrfToken },
    session: { ...session.session, expiresAt: new Date(sessionExpiresAt).toISOString() },
  };
}

export const normalizePublicApiRefreshProvider = (
  provider?: string | null
): PublicApiRefreshProvider => {
  if (
    provider === 'google' ||
    provider === 'apple' ||
    provider === 'facebook' ||
    provider === 'x' ||
    provider === 'microsoft'
  ) {
    return provider;
  }
  return provider ? undefined : 'google';
};

export const createBearerAuthHeaders = (accessToken?: string | null): HeadersInit | undefined => {
  const normalized =
    typeof accessToken === 'string' && accessToken.trim().length > 0 ? accessToken.trim() : '';
  if (!normalized) {
    return undefined;
  }
  if(normalized.startsWith('aglit-session-v1.')){
    const data=JSON.parse(Buffer.from(normalized.slice('aglit-session-v1.'.length),'base64url').toString('utf8'));
    if(Object.keys(data).sort().join(',')!=='csrf,expiresAt,origin,session'||data.origin!==new URL(getPublicApiBaseUrl()).origin||typeof data.session!=='string'||typeof data.csrf!=='string'||!data.session||!data.csrf||data.session.length>8192||data.csrf.length>8192||typeof data.expiresAt!=='string'||!Number.isFinite(Date.parse(data.expiresAt))||Date.parse(data.expiresAt)<=Date.now())throw Error('Account session origin or expiry mismatch');
    return {'x-aglit-public-chat-session':data.session,'X-AGLIT-CSRF':data.csrf};
  }

  return {
    Authorization: normalized.startsWith('Bearer ') ? normalized : `Bearer ${normalized}`,
  };
};

export const normalizeRequestScopedAccessToken = (value: string | null | undefined): string | null => {
  const token = typeof value === 'string' ? value.trim().replace(/^Bearer\s+/i, '') : '';
  return token || null;
};
