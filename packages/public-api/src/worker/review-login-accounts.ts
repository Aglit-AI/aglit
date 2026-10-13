/** Existing store-review credentials; QA credentials are separately secret-configured. */
export const APP_REVIEW_LOGIN_EMAIL = 'app-review@aglit.ai';
export const NO_DEVICE_REVIEW_LOGIN_EMAIL = 'no-device@aglit.ai';
export const REVIEW_LOGIN_CODE = '894567';

// Reserved identities cannot authenticate as a real mailbox or expand domain access.
export const INVITE_QA_LOGIN_EMAILS = [
  'invite-member@qa.aglit.invalid',
  'invite-other@qa.aglit.invalid',
] as const;

type ReviewLoginEnv = {
  ENVIRONMENT?: string;
  /** Private JSON: { issuedAt, expiresAt, accounts: { exactEmail: sixDigitCode } }. */
  AGLIT_INVITE_QA_LOGIN_ACCOUNTS?: string;
};

const configuredQaCode = (env: ReviewLoginEnv, email: string): string | null => {
  if (!INVITE_QA_LOGIN_EMAILS.some(candidate => candidate === email)) return null;
  try {
    const config = JSON.parse(env.AGLIT_INVITE_QA_LOGIN_ACCOUNTS || 'null');
    const now = Date.now();
    if (!config || !Number.isFinite(config.issuedAt) || !Number.isFinite(config.expiresAt) ||
        config.issuedAt > now || config.expiresAt <= now ||
        config.expiresAt <= config.issuedAt ||
        config.expiresAt - config.issuedAt > 24 * 60 * 60 * 1000 ||
        !config.accounts || typeof config.accounts !== 'object' || Array.isArray(config.accounts) ||
        Object.keys(config.accounts).some(key =>
          !INVITE_QA_LOGIN_EMAILS.some(candidate => candidate === key))) return null;
    const code = config.accounts[email];
    return typeof code === 'string' && /^\d{6}$/.test(code) ? code : null;
  } catch {
    return null;
  }
};

export const isInviteQaLoginEmail = (env: ReviewLoginEnv, email: string): boolean =>
  env.ENVIRONMENT?.trim().toLowerCase() === 'production' && configuredQaCode(env, email) !== null;

export const isFixedReviewLoginEmail = (env: ReviewLoginEnv, email: string): boolean =>
  env.ENVIRONMENT?.trim().toLowerCase() === 'production' &&
  (email === APP_REVIEW_LOGIN_EMAIL || email === NO_DEVICE_REVIEW_LOGIN_EMAIL ||
    configuredQaCode(env, email) !== null);

export const isFixedReviewLoginCode = (
  env: ReviewLoginEnv,
  email: string,
  code: string
): boolean => {
  if (!isFixedReviewLoginEmail(env, email)) return false;
  const expectedCode = email === APP_REVIEW_LOGIN_EMAIL || email === NO_DEVICE_REVIEW_LOGIN_EMAIL
    ? REVIEW_LOGIN_CODE : configuredQaCode(env, email);
  if (!expectedCode || code.length !== expectedCode.length) return false;
  let mismatch = 0;
  for (let index = 0; index < code.length; index += 1) {
    mismatch |= code.charCodeAt(index) ^ expectedCode.charCodeAt(index);
  }
  return mismatch === 0;
};
