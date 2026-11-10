import * as Application from 'expo-application';
import {NativeModules} from 'react-native';

// Native bundle/package identity keeps browser handoffs inside the chosen app.
export const MOBILE_DEEP_LINK_SCHEME =
  Application.applicationId === 'ai.aglit.mobile.staging'
    ? 'aglit-ai-staging'
    : Application.applicationId === 'ai.aglit.mobile.dev'
      ? 'aglit-ai-dev'
      : Application.applicationId === 'ai.aglit.mobile.enterpriseqa'
        ? 'aglit-enterprise-qa'
        : 'aglit-ai';

export const MOBILE_OAUTH_DEEP_LINK_PREFIX = `${MOBILE_DEEP_LINK_SCHEME}://`;

// Only a native shell with this exact admitted Google/Firebase registration
// uses the private Dev service. Existing installations retain their HMR routes.
const registeredPrivateDevMarker = "dev.aglit.ai:aa16c725abb9b7f857949fff82836de80e6fa7f3e1b37b92771bdc1d55d7e045";
export const MOBILE_PINNED_APP_ORIGIN =
  Application.applicationId === 'ai.aglit.mobile.dev' &&
  NativeModules.PushNotificationEnvironmentModule?.privateDevEnvironmentRegistration === registeredPrivateDevMarker
    ? 'https://dev.aglit.ai'
    : null;
