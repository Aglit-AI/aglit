import {
  GOOGLE_ANDROID_NATIVE_CLIENT_ID,
  GOOGLE_IOS_CLIENT_ID,
  GOOGLE_LOGIN_ANDROID_CLIENT_ID,
  GOOGLE_LOGIN_IOS_CLIENT_ID,
  GOOGLE_LOGIN_WEB_CLIENT_ID,
  GOOGLE_WEB_CLIENT_ID,
} from '../config/mobileRuntimeConfig';
import {
  resolveGoogleLoginPolicy,
  type GoogleLoginClientConfig,
  type GoogleLoginPolicy,
} from './googleLoginPolicy';

const runtimeGoogleLoginClients: GoogleLoginClientConfig = {
  loginWebClientId: GOOGLE_LOGIN_WEB_CLIENT_ID,
  loginIosClientId: GOOGLE_LOGIN_IOS_CLIENT_ID,
  loginAndroidClientId: GOOGLE_LOGIN_ANDROID_CLIENT_ID,
  workspaceWebClientId: GOOGLE_WEB_CLIENT_ID,
  workspaceIosClientId: GOOGLE_IOS_CLIENT_ID,
  workspaceAndroidClientId: GOOGLE_ANDROID_NATIVE_CLIENT_ID,
};

export const resolveRuntimeGoogleLoginPolicy = (platform: string): GoogleLoginPolicy =>
  resolveGoogleLoginPolicy(platform, runtimeGoogleLoginClients);
