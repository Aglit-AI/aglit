export const GOOGLE_LOGIN_BROWSER_SCOPES = ['openid', 'email'] as const;

// GoogleSignIn.configure() forwards this field to the native SDK as
// `additionalScopes`. Native Google Sign-In already provides identity, so login
// must not add Google API scopes here.
export const GOOGLE_LOGIN_NATIVE_ADDITIONAL_SCOPES: readonly string[] = [];

export type GoogleLoginClientConfig = {
  loginWebClientId: string;
  loginIosClientId: string;
  loginAndroidClientId: string;
  workspaceWebClientId: string;
  workspaceIosClientId: string;
  workspaceAndroidClientId: string;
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
  workspaceClientIds: readonly string[]
): string => {
  const normalized = normalizeClientId(value);
  if (!normalized) {
    throw new Error(`Google Sign-In is missing an explicit ${label} login OAuth client ID.`);
  }

  const reusesWorkspaceClient = workspaceClientIds
    .map(normalizeClientId)
    .filter(Boolean)
    .includes(normalized);
  if (reusesWorkspaceClient) {
    throw new Error(
      `Google Sign-In ${label} must use a dedicated login-only OAuth client ID, not a Workspace tools client.`
    );
  }
  return normalized;
};

export const resolveGoogleLoginPolicy = (
  platform: string,
  clients: GoogleLoginClientConfig
): GoogleLoginPolicy => {
  const workspaceClientIds = [
    clients.workspaceWebClientId,
    clients.workspaceIosClientId,
    clients.workspaceAndroidClientId,
  ];
  const configure: GoogleLoginPolicy['configure'] = {
    offlineAccess: false,
    scopes: [...GOOGLE_LOGIN_NATIVE_ADDITIONAL_SCOPES],
  };

  if (platform === 'ios') {
    const loginClientId = requireDedicatedLoginClient(
      'iOS',
      clients.loginIosClientId,
      workspaceClientIds
    );
    configure.iosClientId = loginClientId;
    return { loginClientId, configure };
  }

  if (platform === 'android') {
    const loginClientId = requireDedicatedLoginClient(
      'Android',
      clients.loginAndroidClientId,
      workspaceClientIds
    );
    configure.webClientId = requireDedicatedLoginClient(
      'web',
      clients.loginWebClientId,
      workspaceClientIds
    );
    return { loginClientId, configure };
  }

  const loginClientId = requireDedicatedLoginClient(
    'web',
    clients.loginWebClientId,
    workspaceClientIds
  );
  configure.webClientId = loginClientId;
  return { loginClientId, configure };
};
