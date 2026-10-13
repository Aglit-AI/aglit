import { REMOTE_SURFACE_HOST_URL } from './mobileRuntimeConfig';
import { resolveTrustedMobileWebOrigin } from '../utils/mobileWebViewSecurity';

// Only a native build configuration may opt into an HTTP development origin.
export const TRUSTED_MOBILE_WEB_ORIGIN = resolveTrustedMobileWebOrigin(
  REMOTE_SURFACE_HOST_URL,
  typeof __DEV__ !== 'undefined' && __DEV__
);
