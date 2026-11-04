import {
  createPublicApiClient,
  type PublicApiRouteInput,
  type PublicApiRoutePath,
} from '@aglit-ai/public-api-client';
import { spawn } from 'node:child_process';
import { getPublicApiBaseUrl } from '../config/remote-config';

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
  return {
    Authorization: normalized.startsWith('Bearer ') ? normalized : `Bearer ${normalized}`,
  };
};

export const normalizeRequestScopedAccessToken = (value: string | null | undefined): string | null => {
  const token = typeof value === 'string' ? value.trim().replace(/^Bearer\s+/i, '') : '';
  return token || null;
};
