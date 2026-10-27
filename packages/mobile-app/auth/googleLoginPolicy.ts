export const GOOGLE_LOGIN_BROWSER_SCOPES = ['openid', 'email'] as const;

// GoogleSignIn.configure() forwards this field to the native SDK as
// `additionalScopes`. Native Google Sign-In already provides identity, so login
// must not add Google API scopes here.
export const GOOGLE_LOGIN_NATIVE_ADDITIONAL_SCOPES: readonly string[] = [];

export type GoogleLoginClientConfig = {
  loginWebClientId: string;
  loginIosClientId: string;
  loginAndroidClientId: string;
  toolsWebClientId: string;
  toolsIosClientId: string;
  toolsAndroidClientId: string;
};

export type GoogleLoginPolicy = {
  loginClientId: string;
  configure: {
    offlineAccess: false;
    scopes: string[];
    iosClientId?: string;
    webClientId?: string;
  };
};

const normalizeClientId = (value: string | null | undefined): string => value?.trim() ?? '';

const requireDedicatedLoginClient = (
  label: string,
  value: string,
  toolsClientIds: readonly string[]
): string => {
  const normalized = normalizeClientId(value);
  if (!normalized) {
    throw new Error(`Google Sign-In is missing an explicit ${label} login OAuth client ID.`);
  }

  const reusesToolsClient = toolsClientIds
    .map(normalizeClientId)
    .filter(Boolean)
    .includes(normalized);
  if (reusesToolsClient) {
    throw new Error(
      `Google Sign-In ${label} must use a dedicated login-only OAuth client ID, not a Google tools client.`
    );
  }
  return normalized;
};

export const resolveGoogleLoginPolicy = (
  platform: string,
  clients: GoogleLoginClientConfig
): GoogleLoginPolicy => {
  const toolsClientIds = [
    clients.toolsWebClientId,
    clients.toolsIosClientId,
    clients.toolsAndroidClientId,
  ];
  const configure: GoogleLoginPolicy['configure'] = {
    offlineAccess: false,
    scopes: [...GOOGLE_LOGIN_NATIVE_ADDITIONAL_SCOPES],
  };

  if (platform === 'ios') {
    const loginClientId = requireDedicatedLoginClient(
      'iOS',
      clients.loginIosClientId,
      toolsClientIds
    );
    configure.iosClientId = loginClientId;
    return { loginClientId, configure };
  }

  if (platform === 'android') {
    const loginClientId = requireDedicatedLoginClient(
      'Android',
      clients.loginAndroidClientId,
      toolsClientIds
    );
    // Android requests an ID token for the server's Web OAuth client. The
    // package/certificate Android client remains Google's platform binding.
    configure.webClientId = loginClientId;
    return { loginClientId, configure };
  }

  const loginClientId = requireDedicatedLoginClient(
    'web',
    clients.loginWebClientId,
    toolsClientIds
  );
  configure.webClientId = loginClientId;
  return { loginClientId, configure };
};
