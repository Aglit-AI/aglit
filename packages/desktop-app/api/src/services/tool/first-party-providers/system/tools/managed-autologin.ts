/** Independent Aglit implementation. No upstream password-manager code or secrets
 * enter tool arguments, returned results, generated scripts, or model messages. */
export type AutologinScope = { userEmail: string; workspaceId: string };
export type AutologinCredential = { username: string; password: string };

export function exactHttpsOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash || url.hostname.endsWith('.')) return null;
    return url.origin;
  } catch { return null; }
}

/** Only saved authenticated human sessions may consume scoped credentials.
 * Task/request metadata and claimed IDs are deliberately not authority. */
export function autologinScope(config: unknown): AutologinScope | null {
  if (!config || typeof config !== 'object') return null;
  const { remoteAuth, workspaceId } = config as Record<string, any>;
  if (!remoteAuth || !['user', 'email'].includes(remoteAuth.authMode) ||
      typeof remoteAuth.userEmail !== 'string' || !remoteAuth.userEmail.trim() ||
      typeof workspaceId !== 'string' || !workspaceId.trim()) return null;
  return { userEmail: remoteAuth.userEmail.trim().toLowerCase(), workspaceId: workspaceId.trim() };
}

/** A generated value does not borrow the stored login secret. Require the same
 * persisted account policy, including both exact provider origins, instead. */
export function allowsGoogleAppPasswordTransfer(payload: unknown, deviceId: string,
  scope: AutologinScope, username: string, now = Date.now()): boolean {
  if (!payload || typeof payload !== 'object') return false;
  const store = payload as Record<string, any>;
  if (store.deviceId !== deviceId || !store.accounts || typeof store.accounts !== 'object') return false;
  return Object.entries(store.accounts).filter(([key, raw]) => {
    if (!raw || typeof raw !== 'object') return false;
    const account = raw as Record<string, any>;
    const login = account.email ?? account.username ?? key;
    const policy = account.autofill;
    return typeof login === 'string' && login.toLowerCase() === username.toLowerCase() &&
      policy?.enabled === true && Array.isArray(policy.userEmails) && policy.userEmails.includes(scope.userEmail) &&
      Array.isArray(policy.workspaceIds) && policy.workspaceIds.includes(scope.workspaceId) &&
      Array.isArray(policy.origins) && ['https://myaccount.google.com', 'https://mail.google.com']
        .every(origin => policy.origins.includes(origin)) &&
      Number.isFinite(Date.parse(policy.expiresAt)) && Date.parse(policy.expiresAt) > now;
  }).length === 1;
}

/** Policies live alongside the existing managed account, provisioned by its owner.
 * Legacy unscoped records and environment credentials never authorize autofill. */
export function selectAutologinCredential(
  payload: unknown, deviceId: string, scope: AutologinScope,
  username: string, origin: string, submit: boolean, now = Date.now()
): AutologinCredential | null {
  if (!payload || typeof payload !== 'object') return null;
  const store = payload as Record<string, any>;
  if (store.deviceId !== deviceId || !store.accounts || typeof store.accounts !== 'object') return null;
  const matches: AutologinCredential[] = [];
  for (const [key, record] of Object.entries(store.accounts)) {
    if (!record || typeof record !== 'object') continue;
    const account = record as Record<string, any>;
    const policy = account.autofill;
    const login = typeof account.email === 'string' ? account.email :
      typeof account.username === 'string' ? account.username : key;
    if (typeof login !== 'string' || login.toLowerCase() !== username.toLowerCase() ||
        !policy || policy.enabled !== true ||
        !Array.isArray(policy.userEmails) || !policy.userEmails.includes(scope.userEmail) ||
        !Array.isArray(policy.workspaceIds) || !policy.workspaceIds.includes(scope.workspaceId) ||
        !Array.isArray(policy.origins) || !policy.origins.includes(origin) ||
        (submit && policy.allowSubmit !== true) ||
        !Number.isFinite(Date.parse(policy.expiresAt)) || Date.parse(policy.expiresAt) <= now) continue;
    // Credentials are origin-bound, rather than borrowed from a different provider.
    const credential = account.providers?.[origin];
    if (!credential || typeof credential.password !== 'string' || !credential.password) continue;
    const providerUsername = credential.email ?? credential.username ?? login;
    if (typeof providerUsername !== 'string' || providerUsername.toLowerCase() !== username.toLowerCase()) continue;
    matches.push({ username: providerUsername, password: credential.password });
  }
  return matches.length === 1 ? matches[0] : null;
}
