import {MOBILE_OAUTH_DEEP_LINK_PREFIX} from '../config/mobileAppIdentity';
import * as Linking from 'expo-linking';

import {
  FACEBOOK_APP_ID,
  FACEBOOK_NATIVE_STATE_MARKER,
  FACEBOOK_OAUTH_REDIRECT_URI,
  GOOGLE_NATIVE_STATE_MARKER,
  GOOGLE_OAUTH_REDIRECT_URI,
} from '../config/mobileRuntimeConfig';
import { GOOGLE_LOGIN_BROWSER_SCOPES } from './googleLoginPolicy';
import { resolveRuntimeGoogleLoginPolicy } from './googleLoginRuntimePolicy';

const AGLIT_DEEP_LINK_PREFIXES = [MOBILE_OAUTH_DEEP_LINK_PREFIX];

const readQueryParam = (value: unknown): string | undefined => {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return typeof value[0] === 'string' ? value[0] : undefined;
  }
  return undefined;
};

export type GoogleOAuthDeepLinkPayload = {
  authorizationCode: string | null;
  error: string | null;
  state: string | null;
};

export type FacebookOAuthDeepLinkPayload = {
  authorizationCode: string | null;
  error: string | null;
  state: string | null;
};

export type XOAuthDeepLinkPayload = {
  authorizationCode: string | null;
  state: string | null;
  error: string | null;
  oauthToken: string | null;
  oauthVerifier: string | null;
  denied: string | null;
};

export type PendingGoogleBrowserOAuthState = {
  value: string;
  createdAtMs: number;
};

export type PendingFacebookBrowserOAuthState = {
  value: string;
  createdAtMs: number;
};

export type PendingXOAuthRequest =
  | {
      flow: 'oauth1';
      oauthToken: string;
      oauthTokenSecret: string;
      createdAtMs: number;
      apiBaseUrl?: string;
    }
  | {
      flow: 'pkce';
      state: string;
      codeVerifier: string;
      createdAtMs: number;
      apiBaseUrl?: string;
    };

export const parseGoogleOAuthDeepLink = (url: string): GoogleOAuthDeepLinkPayload | null => {
  if (!AGLIT_DEEP_LINK_PREFIXES.some(prefix => url.startsWith(prefix))) {
    return null;
  }

  try {
    const parsed = Linking.parse(url);
    const host = (parsed.hostname || '').toLowerCase();
    const path = (parsed.path || '').replace(/^\/+/, '').toLowerCase();
    const isGoogleOAuthPath =
      (host === 'oauth' && path === 'google/callback') || path === 'oauth/google/callback';

    if (!isGoogleOAuthPath) {
      return null;
    }

    const queryParams = parsed.queryParams ?? {};
    const authorizationCode = readQueryParam(queryParams.code)?.trim() || null;
    const error = readQueryParam(queryParams.error)?.trim() || null;
    const state = readQueryParam(queryParams.state)?.trim() || null;
    return { authorizationCode, error, state };
  } catch (error) {
    console.warn('[auth] Failed to parse Google OAuth deep link', error);
    return null;
  }
};

export const parseFacebookOAuthDeepLink = (url: string): FacebookOAuthDeepLinkPayload | null => {
  if (!AGLIT_DEEP_LINK_PREFIXES.some(prefix => url.startsWith(prefix))) {
    return null;
  }

  try {
    const parsed = Linking.parse(url);
    const host = (parsed.hostname || '').toLowerCase();
    const path = (parsed.path || '').replace(/^\/+/, '').toLowerCase();
    const isFacebookOAuthPath =
      (host === 'oauth' && path === 'facebook/callback') || path === 'oauth/facebook/callback';

    if (!isFacebookOAuthPath) {
      return null;
    }

    const queryParams = parsed.queryParams ?? {};
    const authorizationCode = readQueryParam(queryParams.code)?.trim() || null;
    const error = readQueryParam(queryParams.error)?.trim() || null;
    const state = readQueryParam(queryParams.state)?.trim() || null;
    return { authorizationCode, error, state };
  } catch (error) {
    console.warn('[auth] Failed to parse Facebook OAuth deep link', error);
    return null;
  }
};

export const parseXOAuthDeepLink = (url: string): XOAuthDeepLinkPayload | null => {
  if (!AGLIT_DEEP_LINK_PREFIXES.some(prefix => url.startsWith(prefix))) {
    return null;
  }

  try {
    const parsed = Linking.parse(url);
    const host = (parsed.hostname || '').toLowerCase();
    const path = (parsed.path || '').replace(/^\/+/, '').toLowerCase();
    const isXOAuthPath = (host === 'oauth' && path === 'x/callback') || path === 'oauth/x/callback';

    if (!isXOAuthPath) {
      return null;
    }

    const queryParams = parsed.queryParams ?? {};
    const authorizationCode = readQueryParam(queryParams.code)?.trim() || null;
    const state = readQueryParam(queryParams.state)?.trim() || null;
    const error = readQueryParam(queryParams.error)?.trim() || null;
    const oauthToken = readQueryParam(queryParams.oauth_token)?.trim() || null;
    const oauthVerifier = readQueryParam(queryParams.oauth_verifier)?.trim() || null;
    const denied = readQueryParam(queryParams.denied)?.trim() || null;
    return { authorizationCode, state, error, oauthToken, oauthVerifier, denied };
  } catch (error) {
    console.warn('[auth] Failed to parse X OAuth deep link', error);
    return null;
  }
};

const createNativeOAuthState = (marker: string): string => {
  const nonce =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `${nonce}${marker}`;
};

export const createNativeGoogleOAuthState = (): string =>
  createNativeOAuthState(GOOGLE_NATIVE_STATE_MARKER);

export const createNativeFacebookOAuthState = (): string =>
  createNativeOAuthState(FACEBOOK_NATIVE_STATE_MARKER);

export const buildNativeGoogleOAuthAuthorizeUrl = (state: string): string => {
  const googleLoginPolicy = resolveRuntimeGoogleLoginPolicy('web');
  const params = new URLSearchParams({
    client_id: googleLoginPolicy.loginClientId,
    redirect_uri: GOOGLE_OAUTH_REDIRECT_URI,
    response_type: 'code',
    scope: GOOGLE_LOGIN_BROWSER_SCOPES.join(' '),
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
};

export const buildNativeFacebookOAuthAuthorizeUrl = (state: string): string => {
  const params = new URLSearchParams({
    client_id: FACEBOOK_APP_ID,
    redirect_uri: FACEBOOK_OAUTH_REDIRECT_URI,
    response_type: 'code',
    scope: 'email,public_profile',
    state,
  });
  return `https://www.facebook.com/v22.0/dialog/oauth?${params.toString()}`;
};
