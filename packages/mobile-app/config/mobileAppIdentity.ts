import * as Application from 'expo-application';

// Native bundle/package identity keeps browser handoffs inside the chosen app.
export const MOBILE_DEEP_LINK_SCHEME =
  Application.applicationId === 'ai.aglit.mobile.staging'
    ? 'aglit-ai-staging'
    : Application.applicationId === 'ai.aglit.mobile.dev'
      ? 'aglit-ai-dev'
      : 'aglit-ai';

export const MOBILE_OAUTH_DEEP_LINK_PREFIX = `${MOBILE_DEEP_LINK_SCHEME}://`;

// The new Dev native shell pins the private Dev service. Older installed shells
// keep their existing OAuth registration and routing when they receive HMR.
export const MOBILE_PINNED_APP_ORIGIN =
  Application.applicationId === 'ai.aglit.mobile.dev' &&
  /^\d+$/.test(Application.nativeBuildVersion ?? '') &&
  Number(Application.nativeBuildVersion) >= 22
    ? 'https://dev.aglit.ai'
    : null;
