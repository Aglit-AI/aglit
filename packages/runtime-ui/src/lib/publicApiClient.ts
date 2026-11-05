import { createPublicApiClient } from '@aglit-ai/public-api-client';

import { getRemotePublicApiAuthHeaders } from '../config/api';

const resolvePublicApiBaseUrl = (): string => {
  if (typeof window !== 'undefined' && typeof window.location?.origin === 'string') {
    return window.location.origin;
  }
  return '';
};

export const createDesktopPublicApiClient = (openPasskeyPage?: (url: string) => Promise<void>) =>
  createPublicApiClient({
    baseUrl: resolvePublicApiBaseUrl(),
    credentials: 'include',
    openPasskeyPage,
    resolveHeaders: () => getRemotePublicApiAuthHeaders(),
  });
