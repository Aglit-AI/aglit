export const shouldRetrySecureMediaStatus = (status: number): boolean =>
  status === 408 || status === 425 || status === 429 || status >= 500;

/** A newly announced proof may precede its availability on the owning device. */
export const shouldRetrySecureImageStatus = (status: number, source: string): boolean =>
  shouldRetrySecureMediaStatus(status) ||
  (status === 404 && source.includes('/session-assets/'));
