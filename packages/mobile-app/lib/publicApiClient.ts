import * as Linking from 'expo-linking';
import type {
  HeadersInput,
  PublicApiHeaderResolver,
  PublicApiRequestPreparer,
} from '@aglit-ai/public-api-client';
import {
  DEFAULT_PUBLIC_API_BASE_URL,
  createPublicApiClient,
} from '@aglit-ai/public-api-client';

export type MobilePublicApiClientOptions = {
  credentials?: RequestCredentials;
  headers?: HeadersInput;
  resolveHeaders?: PublicApiHeaderResolver;
  prepareRequest?: PublicApiRequestPreparer;
};

export const createMobilePublicApiClient = (
  apiBaseUrl: string = DEFAULT_PUBLIC_API_BASE_URL,
  options?: MobilePublicApiClientOptions
) =>
  createPublicApiClient({
    openPasskeyPage: async url => { await Linking.openURL(url); },
    baseUrl: apiBaseUrl.replace(/\/+$/, ''),
    credentials: options?.credentials ?? 'include',
    headers: options?.headers,
    resolveHeaders: options?.resolveHeaders,
    prepareRequest: options?.prepareRequest,
  });
