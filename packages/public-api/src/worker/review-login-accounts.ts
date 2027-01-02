// Review login is disabled unless private runtime bindings are explicitly configured.
// Reserved identities cannot authenticate as a real mailbox or expand domain access.
export const INVITE_QA_LOGIN_EMAILS = [
  'invite-member@qa.aglit.invalid',
  'invite-other@qa.aglit.invalid',
] as const;

export type ReviewLoginEnv = {
  AGLIT_APP_REVIEW_DEVICE_IDS?: string;
  ENVIRONMENT?: string;
  AGLIT_APP_REVIEW_LOGIN_EMAILS?: string;
  AGLIT_APP_REVIEW_LOGIN_CODE?: string;
  /** ISO date-time after which the review code stops working. Required; set in wrangler.toml. */
  AGLIT_APP_REVIEW_LOGIN_EXPIRES_AT?: string;
  AGLIT_APP_REVIEW_NO_DEVICE_LOGIN_EMAIL?: string;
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

// Keep restrictions in force during code rotation and after expiry.
const configuredReviewEmails = (env: ReviewLoginEnv): string[] => {
  if (env.ENVIRONMENT?.trim().toLowerCase() !== 'production') return [];
  return (env.AGLIT_APP_REVIEW_LOGIN_EMAILS || '').split(',')
    .map(value => value.trim().toLowerCase()).filter(value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
};

const EXPIRY_NOTICE_MS = 14 * 24 * 60 * 60 * 1000;
/** Review sign-in works only until its configured expiry. Log when it is close or past. */
const reviewLoginActive = (env: ReviewLoginEnv): boolean => {
  const expiresAt = Date.parse(env.AGLIT_APP_REVIEW_LOGIN_EXPIRES_AT || '');
  const active = Number.isFinite(expiresAt) && expiresAt > Date.now();
  if (!active) console.warn('[EmailLogin] App review sign-in is off', {
    reason: Number.isFinite(expiresAt) ? 'review_login_expired' : 'review_login_expiry_missing',
    expiresAt: env.AGLIT_APP_REVIEW_LOGIN_EXPIRES_AT,
  });
  else if (expiresAt - Date.now() < EXPIRY_NOTICE_MS)
    console.warn('[EmailLogin] App review sign-in expires soon', { expiresAt: env.AGLIT_APP_REVIEW_LOGIN_EXPIRES_AT });
  return active;
};
const activeReviewEmail = (env: ReviewLoginEnv, email: string): boolean =>
  configuredReviewEmails(env).includes(email) &&
  /^\d{6}$/.test(env.AGLIT_APP_REVIEW_LOGIN_CODE || '') && reviewLoginActive(env);

export const isStoreReviewer = (env: ReviewLoginEnv, email: string): boolean =>
  configuredReviewEmails(env).includes(email.trim().toLowerCase());

export const reviewSessionExpired = (env: ReviewLoginEnv, email: string): boolean =>
  isStoreReviewer(env, email) && !activeReviewEmail(env, email.trim().toLowerCase());

// Not tied to the expiry: a session opened earlier must not gain device access when the code expires.
export const isNoDeviceReviewLoginEmail = (env: ReviewLoginEnv, email: string): boolean => {
  const configured = env.AGLIT_APP_REVIEW_NO_DEVICE_LOGIN_EMAIL?.trim().toLowerCase();
  return Boolean(configured && email === configured && configuredReviewEmails(env).includes(email));
};

// An allowlist narrows the existing team grant. It never grants membership.
export function reviewDeviceScope(env: ReviewLoginEnv, email: string): Set<string> | undefined {
  const account = email.trim().toLowerCase();
  if (!isStoreReviewer(env, account)) return undefined;
  if (!activeReviewEmail(env, account) || isNoDeviceReviewLoginEmail(env, account)) return new Set();
  // A shared store credential must never become a general team browser.
  const ids = (env.AGLIT_APP_REVIEW_DEVICE_IDS ?? '').split(',').map(id => id.trim().toLowerCase());
  const valid = ids.every(id => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id));
  return new Set(valid ? ids : []);
}

export const isInviteQaLoginEmail = (env: ReviewLoginEnv, email: string): boolean =>
  env.ENVIRONMENT?.trim().toLowerCase() === 'production' && configuredQaCode(env, email) !== null;

export const isFixedReviewLoginEmail = (env: ReviewLoginEnv, email: string): boolean =>
  activeReviewEmail(env, email) || isInviteQaLoginEmail(env, email);

export const isFixedReviewLoginCode = (
  env: ReviewLoginEnv,
  email: string,
  code: string
): boolean => {
  if (!isFixedReviewLoginEmail(env, email)) return false;
  const expectedCode = configuredReviewEmails(env).includes(email)
    ? env.AGLIT_APP_REVIEW_LOGIN_CODE : configuredQaCode(env, email);
  if (!expectedCode || code.length !== expectedCode.length) return false;
  let mismatch = 0;
  for (let index = 0; index < code.length; index += 1) {
    mismatch |= code.charCodeAt(index) ^ expectedCode.charCodeAt(index);
  }
  return mismatch === 0;
};
