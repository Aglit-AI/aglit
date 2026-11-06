import * as Application from 'expo-application';

// Native bundle/package identity keeps browser handoffs inside the chosen app.
export const MOBILE_DEEP_LINK_SCHEME =
  Application.applicationId === 'ai.aglit.mobile.staging'
    ? 'aglit-ai-staging'
    : Application.applicationId === 'ai.aglit.mobile.dev'
      ? 'aglit-ai-dev'
      : 'aglit-ai';

export const MOBILE_OAUTH_DEEP_LINK_PREFIX = `${MOBILE_DEEP_LINK_SCHEME}://`;

// The dedicated Dev app always uses the private Dev service, including after HMR.
export const MOBILE_PINNED_APP_ORIGIN =
  Application.applicationId === 'ai.aglit.mobile.dev' ? 'https://dev.aglit.ai' : null;
