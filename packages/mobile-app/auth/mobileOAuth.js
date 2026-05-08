import * as Linking from 'expo-linking';

import {
  FACEBOOK_APP_ID,
  FACEBOOK_NATIVE_STATE_MARKER,
  FACEBOOK_OAUTH_REDIRECT_URI,
  GOOGLE_NATIVE_STATE_MARKER,
  GOOGLE_OAUTH_REDIRECT_URI,
  GOOGLE_WEB_CLIENT_ID,
} from '../config/mobileRuntimeConfig';

const AGLIT_DEEP_LINK_PREFIXES = ['aglit-ai://'];
const readQueryParam = value => {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return typeof value[0] === 'string' ? value[0] : undefined;
  }
  return undefined;
};
export const parseGoogleOAuthDeepLink = url => {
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
export const parseFacebookOAuthDeepLink = url => {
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
export const parseXOAuthDeepLink = url => {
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
const createNativeOAuthState = marker => {
  const nonce =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `${nonce}${marker}`;
};
export const createNativeGoogleOAuthState = () =>
  createNativeOAuthState(GOOGLE_NATIVE_STATE_MARKER);
export const createNativeFacebookOAuthState = () =>
  createNativeOAuthState(FACEBOOK_NATIVE_STATE_MARKER);
export const buildNativeGoogleOAuthAuthorizeUrl = state => {
  const params = new URLSearchParams({
    client_id: GOOGLE_WEB_CLIENT_ID,
    redirect_uri: GOOGLE_OAUTH_REDIRECT_URI,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
};
export const buildNativeFacebookOAuthAuthorizeUrl = state => {
  const params = new URLSearchParams({
    client_id: FACEBOOK_APP_ID,
    redirect_uri: FACEBOOK_OAUTH_REDIRECT_URI,
    response_type: 'code',
    scope: 'email,public_profile',
    state,
  });
  return `https://www.facebook.com/v22.0/dialog/oauth?${params.toString()}`;
};
