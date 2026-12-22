import type { DurableObjectNamespace, KVNamespace } from '@cloudflare/workers-types';
import { buildAglitEmailLoginCodeContent } from '@aglit-ai/types';
import { getGmailSendFromEmail, hasGmailSendCredentials, sendGmailRawMessage } from './gmail-send-service';
import { isFixedReviewLoginCode, isFixedReviewLoginEmail } from './review-login-accounts';
import { accountPasskeyId, passkeyRequest } from '../services/passkey-service';

const EMAIL_LOGIN_FROM = 'no-reply@aglit.ai';
const EMAIL_LOGIN_SUBJECT = 'Your Aglit AI sign in code';
const EMAIL_LOGIN_CODE_TTL_SECONDS = 5 * 60;
const EMAIL_LOGIN_CHALLENGE_MAX_ATTEMPTS = 3;
const EMAIL_LOGIN_REQUEST_WINDOW_SECONDS = 5 * 60;
const EMAIL_LOGIN_MAX_REQUESTS_PER_EMAIL_WINDOW = 5;
const EMAIL_LOGIN_MAX_REQUESTS_PER_IP_WINDOW = 20;
// Each request can send mail to an address its owner did not ask for, so one address gets few a day.
const EMAIL_LOGIN_MAX_REQUESTS_PER_EMAIL_DAY = 20;
// A repeat request this soon keeps the code already mailed instead of sending another.
const EMAIL_LOGIN_RESEND_AFTER_SECONDS = 60;
const EMAIL_LOGIN_VERIFY_WINDOW_SECONDS = 5 * 60;
const EMAIL_LOGIN_MAX_VERIFY_ATTEMPTS_PER_IP_WINDOW = 30;
// Three guesses on each of three codes. This also bounds guesses at a fixed review code.
const EMAIL_LOGIN_MAX_VERIFY_ATTEMPTS_PER_EMAIL_WINDOW = 10;
// A review code is fixed, so wrong guesses at it are also bounded per day. Correct sign-ins do not count.
// Mailed codes need no such cap: three guesses per code and the daily request limit already bound them,
// and a per-address guess cap would let anyone lock a person out of email sign-in.
const EMAIL_LOGIN_MAX_WRONG_CODES_PER_DAY = 30;
const EMAIL_LOGIN_DAY_SECONDS = 24 * 60 * 60;
export const X_REQUEST_TOKEN_WINDOW_SECONDS = 5 * 60;
const X_REQUEST_TOKEN_MAX_PER_IP_WINDOW = 20;
const EMAIL_LOGIN_CHALLENGE_PREFIX = 'email-login:challenge:';
const EMAIL_LOGIN_RATE_PREFIX = 'email-login:rate:';
const EMAIL_LOGIN_ADDRESS_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_LOGIN_CODE_RE = /^\d{6}$/;

type EmailLoginChallengeRecord = {
  email: string;
  code?: string;
  codeHash?: string;
  createdAt: number;
  expiresAt: number;
  attempts: number;
};

export type EmailLoginEnv = {
  USER_SESSIONS: KVNamespace;
  PASSKEY_STATE?: DurableObjectNamespace;
  GOOGLE_GMAIL_SEND_FROM_EMAIL?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL?: string;
  GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY?: string;
  GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL?: string;
  AGLIT_EMAIL_LOGIN_SIGNING_KEY?: string;
  AGLIT_APP_REVIEW_LOGIN_EMAILS?: string;
  AGLIT_APP_REVIEW_LOGIN_CODE?: string;
  AGLIT_APP_REVIEW_LOGIN_EXPIRES_AT?: string;
  AGLIT_INVITE_QA_LOGIN_ACCOUNTS?: string;
  ENVIRONMENT?: string;
};

export type EmailLoginSendOptions = {
  refreshTokenOverride?: string | null;
};

type EmailLoginDeliveryResult = { delivery: 'gmail-service-account' };

export class EmailLoginError extends Error {
  status: number;
  body: Record<string, unknown>;

  constructor(status: number, body: Record<string, unknown>) {
    const message =
      typeof body.message === 'string' && body.message.trim().length > 0
        ? body.message
        : 'Email login error';
    super(message);
    this.status = status;
    this.body = body;
  }
}

export const normalizeEmailAddress = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized || !EMAIL_LOGIN_ADDRESS_RE.test(normalized)) {
    return null;
  }
  return normalized;
};

export const isValidEmailLoginCode = (value: string): boolean => EMAIL_LOGIN_CODE_RE.test(value);

const challengeKeyForEmail = (email: string): string => `${EMAIL_LOGIN_CHALLENGE_PREFIX}${email}`;

const rateLimitKey = (
  scope: 'request_ip' | 'request_email' | 'request_day_email' | 'verify_ip' | 'verify_email' | 'review_email' | 'x_request_token_ip',
  identifier: string,
  windowSeconds: number
): string => {
  const bucket = Math.floor(Date.now() / (windowSeconds * 1000));
  return `${EMAIL_LOGIN_RATE_PREFIX}${scope}:${identifier}:${bucket}`;
};

const incrementRateLimit = async (
  kv: KVNamespace,
  key: string,
  ttlSeconds: number
): Promise<number> => {
  const currentRaw = await kv.get(key, 'text');
  const current = Number.parseInt(currentRaw || '0', 10);
  const next = Number.isFinite(current) && current >= 0 ? current + 1 : 1;
  await kv.put(key, String(next), { expirationTtl: Math.max(1, ttlSeconds * 2) });
  return next;
};

/** Count one Sign in with X start for this client address (best-effort KV counter). */
export const xRequestTokenLimitExceeded = async (env: { USER_SESSIONS: KVNamespace }, clientIp: string): Promise<boolean> =>
  (await incrementRateLimit(env.USER_SESSIONS,
    rateLimitKey('x_request_token_ip', clientIp, X_REQUEST_TOKEN_WINDOW_SECONDS), X_REQUEST_TOKEN_WINDOW_SECONDS)) > X_REQUEST_TOKEN_MAX_PER_IP_WINDOW;

/**
 * Count one request or guess for this email. The account authority serializes the count, so
 * parallel requests cannot all pass. With checkOnly the count is read, not raised. Deployments without it keep the best-effort KV counter.
 */
const emailWindowExceeded = async (
  env: EmailLoginEnv,
  email: string,
  kind: 'request' | 'request_day' | 'verify' | 'review',
  max: number,
  windowSeconds: number,
  checkOnly = false
): Promise<boolean> => {
  if (!env.PASSKEY_STATE) {
    const scope = `${kind}_email` as const;
    if (checkOnly)
      return (Number.parseInt((await env.USER_SESSIONS.get(rateLimitKey(scope, email, windowSeconds), 'text')) || '0', 10) || 0) >= max;
    return (await incrementRateLimit(env.USER_SESSIONS, rateLimitKey(scope, email, windowSeconds), windowSeconds)) > max;
  }
  let result: { allowed?: unknown } | null = null;
  let status = 0;
  try {
    const response = await passkeyRequest(env, accountPasskeyId(email), '/email-login/limit',
      { kind, max, windowMs: windowSeconds * 1000, ...(checkOnly ? { checkOnly } : {}) });
    status = response.status;
    result = response.ok ? (await response.json()) as { allowed?: unknown } : null;
  } catch (error) {
    console.error('[EmailLogin] Account limit check failed', { kind, error: error instanceof Error ? error.message : String(error) });
  }
  if (typeof result?.allowed !== 'boolean') {
    // An uncounted guess is the failure this limit exists to stop.
    console.error('[EmailLogin] Account limit unavailable; refusing the attempt', { kind, status });
    throw new EmailLoginError(503, {
      error: 'Service Unavailable',
      message: 'Sign-in codes are temporarily unavailable. Please try again.',
    });
  }
  return !result.allowed;
};

const generateEmailLoginCode = (): string => {
  const random = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(random).padStart(6, '0');
};

const hashEmailLoginCode = async (secret: string, email: string, code: string): Promise<string> => {
  const encoder = new TextEncoder();
  const payload = encoder.encode(`${secret}:${email}:${code}`);
  const digest = await crypto.subtle.digest('SHA-256', payload);
  const bytes = new Uint8Array(digest);
  return Array.from(bytes)
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
};

const timingSafeEqualHex = (left: string, right: string): boolean => {
  if (left.length !== right.length) {
    return false;
  }
  let mismatch = 0;
  for (let index = 0; index < left.length; index += 1) {
    mismatch |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return mismatch === 0;
};

const sanitizeHeaderValue = (value: string): string =>
  value.replace(/\r/g, ' ').replace(/\n/g, ' ').trim();

const buildMimeMessage = (payload: {
  from: string;
  to: string;
  subject: string;
  text: string;
  html: string;
}): string => {
  const boundary = `aglit_alt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const headers = [
    `From: ${sanitizeHeaderValue(payload.from)}`,
    `To: ${sanitizeHeaderValue(payload.to)}`,
    `Subject: ${sanitizeHeaderValue(payload.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
  ];

  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    payload.text,
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit',
    '',
    payload.html,
    `--${boundary}--`,
    '',
  ];

  return [...headers, ...parts].join('\r\n');
};

const sendEmailLoginCode = async (
  env: EmailLoginEnv,
  to: string,
  code: string,
  options: EmailLoginSendOptions = {}
): Promise<EmailLoginDeliveryResult> => {
  if (!hasGmailSendCredentials(env)) {
    throw new EmailLoginError(503, { error: 'Email delivery unavailable', message: 'Sign-in email is temporarily unavailable. Please try again later.' });
  }
  const content = buildAglitEmailLoginCodeContent(code, {
    expiresInSeconds: EMAIL_LOGIN_CODE_TTL_SECONDS,
  });
  const raw = buildMimeMessage({
    from: getGmailSendFromEmail(env, EMAIL_LOGIN_FROM),
    to,
    subject: EMAIL_LOGIN_SUBJECT,
    text: content.text,
    html: content.html,
  });

  return sendGmailRawMessage(env, raw, options);
};

const getSigningSecret = (env: EmailLoginEnv): string | null => env.AGLIT_EMAIL_LOGIN_SIGNING_KEY?.trim() || null;

export const requestEmailLoginChallengeCode = async (
  env: EmailLoginEnv,
  email: string,
  clientIp: string,
  options: EmailLoginSendOptions = {}
): Promise<{
  success: true;
  codeSent: true;
  expiresInSeconds: number;
  delivery: 'gmail-service-account' | 'app-review-fixed-code';
}> => {
  const normalizedEmail = normalizeEmailAddress(email);
  if (!normalizedEmail) {
    throw new EmailLoginError(400, {
      error: 'Bad Request',
      message: 'A valid email is required.',
    });
  }

  const signingSecret = getSigningSecret(env);
  const requestIpCount = await incrementRateLimit(
    env.USER_SESSIONS,
    rateLimitKey('request_ip', clientIp, EMAIL_LOGIN_REQUEST_WINDOW_SECONDS),
    EMAIL_LOGIN_REQUEST_WINDOW_SECONDS
  );
  if (requestIpCount > EMAIL_LOGIN_MAX_REQUESTS_PER_IP_WINDOW) {
    throw new EmailLoginError(429, {
      error: 'Too Many Requests',
      message: 'Too many code requests. Please wait before trying again.',
      retryAfterSeconds: EMAIL_LOGIN_REQUEST_WINDOW_SECONDS,
    });
  }

  if (await emailWindowExceeded(env, normalizedEmail, 'request',
    EMAIL_LOGIN_MAX_REQUESTS_PER_EMAIL_WINDOW, EMAIL_LOGIN_REQUEST_WINDOW_SECONDS)) {
    throw new EmailLoginError(429, {
      error: 'Too Many Requests',
      message: 'Too many code requests for this email. Please wait before trying again.',
      retryAfterSeconds: EMAIL_LOGIN_REQUEST_WINDOW_SECONDS,
    });
  }

  if (isFixedReviewLoginEmail(env, normalizedEmail)) {
    return {
      success: true,
      codeSent: true,
      expiresInSeconds: 24 * 60 * 60,
      delivery: 'app-review-fixed-code',
    };
  }

  const now = Date.now();
  const liveRaw = await env.USER_SESSIONS.get(challengeKeyForEmail(normalizedEmail), 'text');
  if (liveRaw) {
    let live: Partial<EmailLoginChallengeRecord> | null = null;
    try { live = JSON.parse(liveRaw) as Partial<EmailLoginChallengeRecord>; } catch { live = null; }
    if (typeof live?.createdAt === 'number' && typeof live.expiresAt === 'number' &&
        now >= live.createdAt && now - live.createdAt < EMAIL_LOGIN_RESEND_AFTER_SECONDS * 1000) {
      return {
        success: true,
        codeSent: true,
        expiresInSeconds: Math.max(1, Math.floor((live.expiresAt - now) / 1000)),
        delivery: 'gmail-service-account',
      };
    }
  }

  if (await emailWindowExceeded(env, normalizedEmail, 'request_day',
    EMAIL_LOGIN_MAX_REQUESTS_PER_EMAIL_DAY, EMAIL_LOGIN_DAY_SECONDS)) {
    console.warn('[EmailLogin] Code request refused', { reason: 'daily_request_limit', status: 429 });
    throw new EmailLoginError(429, {
      error: 'Too Many Requests',
      message: 'Too many code requests for this email today. Please try again tomorrow.',
      retryAfterSeconds: EMAIL_LOGIN_DAY_SECONDS,
    });
  }

  const code = generateEmailLoginCode();
  const expiresAt = now + EMAIL_LOGIN_CODE_TTL_SECONDS * 1000;
  const challenge: EmailLoginChallengeRecord = {
    email: normalizedEmail,
    ...(signingSecret ? { codeHash: await hashEmailLoginCode(signingSecret, normalizedEmail, code) } : { code }),
    createdAt: now,
    expiresAt,
    attempts: 0,
  };

  await env.USER_SESSIONS.put(challengeKeyForEmail(normalizedEmail), JSON.stringify(challenge), {
    expirationTtl: EMAIL_LOGIN_CODE_TTL_SECONDS + 60,
  });

  try {
    const deliveryResult = await sendEmailLoginCode(env, normalizedEmail, code, options);
    return {
      success: true,
      codeSent: true,
      expiresInSeconds: EMAIL_LOGIN_CODE_TTL_SECONDS,
      delivery: deliveryResult.delivery,
    };
  } catch (error) {
    await env.USER_SESSIONS.delete(challengeKeyForEmail(normalizedEmail));
    throw error;
  }
};

export const verifyEmailLoginChallengeCode = async (
  env: EmailLoginEnv,
  email: string,
  code: string,
  clientIp: string
): Promise<void> => {
  const normalizedEmail = normalizeEmailAddress(email);
  const normalizedCode = typeof code === 'string' ? code.trim() : '';

  if (!normalizedEmail) {
    throw new EmailLoginError(400, {
      error: 'Bad Request',
      message: 'A valid email is required.',
    });
  }
  if (!EMAIL_LOGIN_CODE_RE.test(normalizedCode)) {
    throw new EmailLoginError(400, {
      error: 'Bad Request',
      message: 'A valid 6-digit code is required.',
    });
  }

  const verifyIpCount = await incrementRateLimit(
    env.USER_SESSIONS,
    rateLimitKey('verify_ip', clientIp, EMAIL_LOGIN_VERIFY_WINDOW_SECONDS),
    EMAIL_LOGIN_VERIFY_WINDOW_SECONDS
  );
  if (verifyIpCount > EMAIL_LOGIN_MAX_VERIFY_ATTEMPTS_PER_IP_WINDOW) {
    throw new EmailLoginError(429, {
      error: 'Too Many Requests',
      message: 'Too many verification attempts. Please wait before trying again.',
      retryAfterSeconds: EMAIL_LOGIN_VERIFY_WINDOW_SECONDS,
    });
  }

  if (await emailWindowExceeded(env, normalizedEmail, 'verify',
    EMAIL_LOGIN_MAX_VERIFY_ATTEMPTS_PER_EMAIL_WINDOW, EMAIL_LOGIN_VERIFY_WINDOW_SECONDS)) {
    console.warn('[EmailLogin] Verification refused: too many attempts for this email in the window');
    throw new EmailLoginError(429, {
      error: 'Too Many Requests',
      message: 'Too many verification attempts. Please wait before trying again.',
      retryAfterSeconds: EMAIL_LOGIN_VERIFY_WINDOW_SECONDS,
    });
  }

  // Counts a wrong guess at the fixed review code toward its daily cap; a correct code only checks the cap.
  const refuseOverDailyWrongCodes = async (correct: boolean): Promise<void> => {
    if (!(await emailWindowExceeded(env, normalizedEmail, 'review',
      EMAIL_LOGIN_MAX_WRONG_CODES_PER_DAY, EMAIL_LOGIN_DAY_SECONDS, correct))) return;
    console.warn('[EmailLogin] Sign-in refused', { reason: 'daily_wrong_code_limit', status: 429 });
    throw new EmailLoginError(429, {
      error: 'Too Many Requests',
      message: 'Too many verification attempts today. Please try again tomorrow.',
      retryAfterSeconds: EMAIL_LOGIN_DAY_SECONDS,
    });
  };

  if (isFixedReviewLoginEmail(env, normalizedEmail)) {
    const correct = isFixedReviewLoginCode(env, normalizedEmail, normalizedCode);
    await refuseOverDailyWrongCodes(correct);
    if (correct) return;
    console.warn('[EmailLogin] Review sign-in refused', { reason: 'wrong_code', status: 401 });
    throw new EmailLoginError(401, { error: 'Unauthorized', message: 'Invalid or expired verification code.' });
  }

  const signingSecret = getSigningSecret(env);
  const challengeKey = challengeKeyForEmail(normalizedEmail);
  const challengeRaw = await env.USER_SESSIONS.get(challengeKey, 'text');
  if (!challengeRaw) {
    throw new EmailLoginError(401, {
      error: 'Unauthorized',
      message: 'Invalid or expired verification code.',
    });
  }

  let challenge: EmailLoginChallengeRecord;
  try {
    challenge = JSON.parse(challengeRaw) as EmailLoginChallengeRecord;
  } catch {
    await env.USER_SESSIONS.delete(challengeKey);
    throw new EmailLoginError(401, {
      error: 'Unauthorized',
      message: 'Invalid or expired verification code.',
    });
  }

  const now = Date.now();
  if (challenge.expiresAt <= now) {
    await env.USER_SESSIONS.delete(challengeKey);
    throw new EmailLoginError(401, {
      error: 'Unauthorized',
      message: 'Invalid or expired verification code.',
    });
  }

  const storedCode = typeof challenge.code === 'string' ? challenge.code.trim() : '';
  const matches =
    storedCode.length > 0
      ? timingSafeEqualHex(storedCode, normalizedCode)
      : signingSecret && typeof challenge.codeHash === 'string' && challenge.codeHash.trim().length > 0
        ? timingSafeEqualHex(
            await hashEmailLoginCode(signingSecret, normalizedEmail, normalizedCode),
            challenge.codeHash.trim()
          )
        : false;
  if (!matches) {
    challenge.attempts = Number.isFinite(challenge.attempts) ? challenge.attempts + 1 : 1;
    if (challenge.attempts >= EMAIL_LOGIN_CHALLENGE_MAX_ATTEMPTS) {
      await env.USER_SESSIONS.delete(challengeKey);
    } else {
      const remainingTtlSeconds = Math.max(1, Math.floor((challenge.expiresAt - now) / 1000));
      await env.USER_SESSIONS.put(challengeKey, JSON.stringify(challenge), {
        expirationTtl: remainingTtlSeconds,
      });
    }
    throw new EmailLoginError(401, {
      error: 'Unauthorized',
      message: 'Invalid or expired verification code.',
    });
  }

  await env.USER_SESSIONS.delete(challengeKey);
};
