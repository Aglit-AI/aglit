export const shouldRetrySecureMediaStatus = (status: number): boolean =>
  status === 408 || status === 425 || status === 429 || status >= 500;
