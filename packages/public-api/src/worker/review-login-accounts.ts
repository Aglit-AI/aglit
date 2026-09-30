/** Fixed credentials for store review and the empty-account smoke test only. */
export const APP_REVIEW_LOGIN_EMAIL = 'app-review@aglit.ai';
export const NO_DEVICE_REVIEW_LOGIN_EMAIL = 'no-device@aglit.ai';
export const REVIEW_LOGIN_CODE = '894567';

export const isFixedReviewLoginEmail = (env: { ENVIRONMENT?: string }, email: string): boolean =>
  env.ENVIRONMENT?.trim().toLowerCase() === 'production' &&
  (email === APP_REVIEW_LOGIN_EMAIL || email === NO_DEVICE_REVIEW_LOGIN_EMAIL);

export const isFixedReviewLoginCode = (
  env: { ENVIRONMENT?: string },
  email: string,
  code: string
): boolean => {
  if (!isFixedReviewLoginEmail(env, email) || code.length !== REVIEW_LOGIN_CODE.length) {
    return false;
  }
  let mismatch = 0;
  for (let index = 0; index < code.length; index += 1) {
    mismatch |= code.charCodeAt(index) ^ REVIEW_LOGIN_CODE.charCodeAt(index);
  }
  return mismatch === 0;
};
