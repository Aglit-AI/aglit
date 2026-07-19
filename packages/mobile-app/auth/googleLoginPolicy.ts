export const GOOGLE_LOGIN_SCOPES = ['openid', 'email'] as const;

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

const resolveLoginClient = (
  label: string,
  value: string,
  fallback: string
): string => {
  const normalized = normalizeClientId(value) || normalizeClientId(fallback);
  if (!normalized) {
    const article = /^[aeiou]/i.test(label) ? 'an' : 'a';
    throw new Error(`Google Sign-In is missing ${article} ${label} OAuth client ID.`);
  }
  return normalized;
};

export const resolveGoogleLoginPolicy = (
  platform: string,
  clients: GoogleLoginClientConfig
): GoogleLoginPolicy => {
  const configure: GoogleLoginPolicy['configure'] = {
    offlineAccess: false,
    scopes: [...GOOGLE_LOGIN_SCOPES],
  };

  if (platform === 'ios') {
    const loginClientId = resolveLoginClient(
      'iOS',
      clients.loginIosClientId,
      clients.workspaceIosClientId
    );
    configure.iosClientId = loginClientId;
    return { loginClientId, configure };
  }

  if (platform === 'android') {
    const loginClientId = resolveLoginClient(
      'Android',
      clients.loginAndroidClientId,
      clients.workspaceAndroidClientId
    );
    configure.webClientId = resolveLoginClient(
      'web',
      clients.loginWebClientId,
      clients.workspaceWebClientId
    );
    return { loginClientId, configure };
  }

  const loginClientId = resolveLoginClient(
    'web',
    clients.loginWebClientId,
    clients.workspaceWebClientId
  );
  configure.webClientId = loginClientId;
  return { loginClientId, configure };
};
