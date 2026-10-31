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
