import {browserAccountServerOrigin,browserAccountServerHeaders,accountServerFetch} from '../config/browserAccountServer';
import { resolvePublicAccountOrigin } from '../config/publicAccountOrigin';
import { createPublicApiClient } from '@aglit-ai/public-api-client';

import { getRemotePublicApiAuthHeaders } from '../config/api';

const resolvePublicApiBaseUrl = (): string => {
  if (typeof window !== 'undefined' && typeof window.location?.origin === 'string') {
    return resolvePublicAccountOrigin(window.location.origin);
  }
  return '';
};

export const createDesktopPublicApiClient = (openPasskeyPage?: (url: string) => Promise<void>) => {
 const baseUrl=resolvePublicApiBaseUrl(),selected=browserAccountServerOrigin();
 return createPublicApiClient({baseUrl,credentials:selected?'omit':'include',openPasskeyPage,
   ...(selected?{fetch:accountServerFetch(selected)}:{}),
   resolveHeaders:()=>selected?browserAccountServerHeaders(selected):getRemotePublicApiAuthHeaders(),
 });
};
