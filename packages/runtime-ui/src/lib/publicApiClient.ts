import { createPublicApiClient } from '@aglit-ai/public-api-client';

import { getRemotePublicApiAuthHeaders } from '../config/api';

const resolvePublicApiBaseUrl = (): string => {
  if (typeof window !== 'undefined' && typeof window.location?.origin === 'string') {
    return window.location.origin;
  }
  return '';
};

export const createDesktopPublicApiClient = () =>
  createPublicApiClient({
    baseUrl: resolvePublicApiBaseUrl(),
    credentials: 'include',
    resolveHeaders: () => getRemotePublicApiAuthHeaders(),
  });
