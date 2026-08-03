export type MobileRefreshFailureDisposition = 'invalid_credentials' | 'transient';

const INVALID_REFRESH_CREDENTIAL_STATUSES = new Set([400, 401, 403]);

export const classifyMobileRefreshFailure = (
  status: number | null | undefined
): MobileRefreshFailureDisposition =>
  typeof status === 'number' && INVALID_REFRESH_CREDENTIAL_STATUSES.has(status)
    ? 'invalid_credentials'
    : 'transient';
