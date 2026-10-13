const EMAIL_EXACT_PATTERN_RE = /^[^\s@]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const EMAIL_DOMAIN_WILDCARD_PATTERN_RE = /^\*@[a-z0-9.-]+\.[a-z]{2,}$/i;
export const trimOptionalString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};
export const hasRuntimeAuthBootstrapMaterial = (
  payload: Record<string, unknown>,
  suppliedSession?: { sessionToken?: string | null; authenticatedEmail?: string | null }
): boolean =>
  Boolean(
    ((trimOptionalString(payload.sessionToken) ?? trimOptionalString(suppliedSession?.sessionToken)) &&
      (trimOptionalString(payload.remoteSessionId) ?? trimOptionalString(payload.sessionId)) &&
      (trimOptionalString(payload.authenticatedEmail) ?? trimOptionalString(suppliedSession?.authenticatedEmail)) &&
      trimOptionalString(payload.serverEncryptionPublicKey))
  );
export const maskEmailForLog = (value: unknown): string | null => {
  const normalized = trimOptionalString(value)?.toLowerCase();
  if (!normalized) {
    return null;
  }
  const atIndex = normalized.indexOf('@');
  if (atIndex <= 0) {
    return `${normalized.slice(0, 2)}***`;
  }
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  return `${local.slice(0, 2)}***@${domain}`;
};
export const emailDomainForLog = (value: unknown): string | null => {
  const normalized = trimOptionalString(value)?.toLowerCase();
  if (!normalized) {
    return null;
  }
  const atIndex = normalized.indexOf('@');
  return atIndex >= 0 ? normalized.slice(atIndex + 1) || null : null;
};
export const normalizeRemoteAccessAllowedEmailPatterns = (value: unknown): string[] => {
  const unique = new Set<string>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry !== 'string') {
        continue;
      }
      const normalized = entry.trim().toLowerCase();
      if (!normalized) {
        continue;
      }
      if (
        !EMAIL_EXACT_PATTERN_RE.test(normalized) &&
        !EMAIL_DOMAIN_WILDCARD_PATTERN_RE.test(normalized)
      ) {
        continue;
      }
      unique.add(normalized);
    }
  }

  return Array.from(unique);
};

export const isAllowedEmailForPatterns = (
  email: string | null | undefined,
  patterns: string[]
): boolean => {
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedEmail) {
    return false;
  }
  if (patterns.length === 0) {
    return false;
  }
  for (const pattern of patterns) {
    const normalizedPattern = pattern.trim().toLowerCase();
    if (!normalizedPattern) {
      continue;
    }
    if (normalizedPattern.startsWith('*@')) {
      const domain = normalizedPattern.slice(2);
      if (domain && normalizedEmail.endsWith(`@${domain}`)) {
        return true;
      }
      continue;
    }
    if (normalizedEmail === normalizedPattern) {
      return true;
    }
  }
  return false;
};

export const buildWorkspaceBootstrapAuthFallback = (params: {
  hasRemoteSession: boolean;
  signedInEmail?: string | null;
  remoteAccessAllowedEmailPatterns?: unknown;
  companyId?: string | null;
}): {
  authenticated: boolean;
  requiresApiKey: boolean;
  requiresEmail: boolean;
  authMode: 'email' | 'user';
  allowedEmailPatterns: string[];
  authenticatedEmail: string | null;
} => {
  const signedInEmail = trimOptionalString(params.signedInEmail) ?? null;
  const allowedEmailPatterns = normalizeRemoteAccessAllowedEmailPatterns(
    params.remoteAccessAllowedEmailPatterns
  );
  const emailAuthenticated = isAllowedEmailForPatterns(signedInEmail, allowedEmailPatterns);
  const authenticated = params.hasRemoteSession || emailAuthenticated;

  return {
    authenticated,
    requiresApiKey: false,
    requiresEmail: !authenticated,
    authMode: signedInEmail ? 'user' : 'email',
    allowedEmailPatterns,
    authenticatedEmail: emailAuthenticated ? signedInEmail : null,
  };
};
