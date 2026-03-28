import {
  createPublicApiClient,
  type PublicApiRouteInput,
  type PublicApiRoutePath,
} from '@aglit-ai/public-api-client';
import { getManagementApiBaseUrl } from '../config/remote-config';

export const createDesktopPublicApiClient = (baseUrl = getManagementApiBaseUrl()) =>
  createPublicApiClient({
    baseUrl,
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
